package main

import (
	"context"
	"database/sql"
	"errors"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// The roles of members. The owner has none, and may do everything.
const (
	roleEditor = "editor"
	roleViewer = "viewer"
)

func validRole(role string) error {
	if role != roleEditor && role != roleViewer {
		return invalid("the role must be editor or viewer")
	}
	return nil
}

// memberOf matches projects (aliased p) that the user in parameter $n takes part in.
func memberOf(n string) string {
	return `(p.owner_id=` + n + ` OR EXISTS (SELECT 1 FROM project_members m WHERE m.owner_id=p.owner_id AND m.project_id=p.id AND m.user_id=` + n + `))`
}

// projectOwner returns the owner of a project the user owns or is a member of.
// Every other project is reported as missing, so that its existence is not revealed.
func (s *server) projectOwner(ctx context.Context, user, projectID string) (string, error) {
	var owner string
	err := s.db.QueryRowContext(ctx, `SELECT p.owner_id FROM projects p WHERE p.id=$1 AND p.deleted_at IS NULL AND p.moved_at IS NULL AND `+memberOf("$2")+` ORDER BY (p.owner_id=$2) DESC LIMIT 1`, projectID, user).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		return "", missing("project")
	}
	if err != nil {
		return "", internal(err)
	}
	return owner, nil
}

// lockProject serialises writes to a project and then checks that the user may
// still make them, which people who can only view it may not. The check is a
// separate statement so that it sees a removal or a new role that committed
// while this transaction was waiting for the lock.
func lockProject(ctx context.Context, tx *sql.Tx, user, owner, projectID string) error {
	var found bool
	role := roleEditor
	err := tx.QueryRowContext(ctx, `SELECT true FROM projects WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL AND moved_at IS NULL FOR UPDATE`, owner, projectID).Scan(&found)
	if err == nil && user != owner {
		err = tx.QueryRowContext(ctx, `SELECT role FROM project_members WHERE owner_id=$1 AND project_id=$2 AND user_id=$3`, owner, projectID, user).Scan(&role)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return missing("project")
	}
	if err != nil {
		return internal(err)
	}
	if role != roleEditor {
		return status.Error(codes.PermissionDenied, "you can only view this project")
	}
	return nil
}

type lockedTask struct {
	owner, projectID, column string
	version                  int32
}

// lockTask locks the task's project and then the task, in that order everywhere.
func (s *server) lockTask(ctx context.Context, tx *sql.Tx, user, taskID string) (lockedTask, error) {
	var t lockedTask
	err := tx.QueryRowContext(ctx, `SELECT owner_id,project_id FROM tasks WHERE id=$1 AND deleted_at IS NULL`, taskID).Scan(&t.owner, &t.projectID)
	if errors.Is(err, sql.ErrNoRows) {
		return t, missing("task")
	}
	if err != nil {
		return t, internal(err)
	}
	if err = lockProject(ctx, tx, user, t.owner, t.projectID); err != nil {
		if status.Code(err) == codes.NotFound {
			return t, missing("task")
		}
		return t, err
	}
	err = tx.QueryRowContext(ctx, `SELECT column_id,version FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, taskID).Scan(&t.column, &t.version)
	if errors.Is(err, sql.ErrNoRows) {
		return t, missing("task")
	}
	if err != nil {
		return t, internal(err)
	}
	return t, nil
}

// changedElsewhere tells the client to reload before writing again.
func changedElsewhere() error {
	return status.Error(codes.Aborted, "the task was changed by someone else")
}

func (s *server) rememberUser(ctx context.Context) error {
	who := caller(ctx)
	// Not for a call that was still running when the account was deleted.
	_, err := s.db.ExecContext(ctx, `INSERT INTO users(id,email,name) SELECT $1,$4,$5 WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE id=$1 AND `+signInEnded+`)
		ON CONFLICT(id) DO UPDATE SET email=excluded.email,name=excluded.name,updated_at=now()
		WHERE users.email<>excluded.email OR users.name<>excluded.name`, who.id, who.signedInAt, who.session, who.email, who.name)
	return err
}

func (s *server) ListMembers(ctx context.Context, req *pb.ProjectRequest) (*pb.ListMembersResponse, error) {
	user := userID(ctx)
	owner, err := s.projectOwner(ctx, user, req.ProjectId)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT x.user_id,COALESCE(u.name,''),COALESCE(u.email,''),x.user_id=$1,x.role
		FROM (SELECT $1::text AS user_id, '-infinity'::timestamptz AS joined, '' AS role
		      UNION ALL SELECT user_id,created_at,role FROM project_members WHERE owner_id=$1 AND project_id=$2) x
		LEFT JOIN users u ON u.id=x.user_id ORDER BY x.joined,x.user_id`, owner, req.ProjectId)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := &pb.ListMembersResponse{}
	for rows.Next() {
		m := &pb.Member{}
		if err = rows.Scan(&m.UserId, &m.Name, &m.Email, &m.Owner, &m.Role); err != nil {
			return nil, internal(err)
		}
		m.You = m.UserId == user
		// Only the owner, who decides who stays, sees other people's addresses.
		if user != owner && !m.You {
			m.Email = ""
		}
		out.Members = append(out.Members, m)
	}
	if err = rows.Err(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

// RemoveMember lets the owner remove anyone, and members remove themselves.
func (s *server) RemoveMember(ctx context.Context, req *pb.RemoveMemberRequest) (*emptypb.Empty, error) {
	user := userID(ctx)
	owner, err := s.projectOwner(ctx, user, req.ProjectId)
	if err != nil {
		return nil, err
	}
	if user != owner && req.UserId != user {
		return nil, status.Error(codes.PermissionDenied, "only the project owner can remove other people")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	// Locking as the owner: people who can only view may leave.
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM project_members WHERE owner_id=$1 AND project_id=$2 AND user_id=$3`, owner, req.ProjectId, req.UserId)
	if err != nil {
		return nil, internal(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, missing("member")
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM project_keys WHERE owner_id=$1 AND project_id=$2 AND user_id=$3`, owner, req.ProjectId, req.UserId); err != nil {
		return nil, internal(err)
	}
	// They must not be able to return with a link they still hold. Nobody else can use it.
	var address string
	err = tx.QueryRowContext(ctx, `SELECT email FROM users WHERE id=$1`, req.UserId).Scan(&address)
	if err == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM project_invites WHERE owner_id=$1 AND project_id=$2 AND email=$3 AND used_at IS NULL`, owner, req.ProjectId, sameAddress(address))
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, internal(err)
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}

// SetMemberRole applies from the member's next request.
func (s *server) SetMemberRole(ctx context.Context, req *pb.SetMemberRoleRequest) (*emptypb.Empty, error) {
	if err := validRole(req.Role); err != nil {
		return nil, err
	}
	owner := userID(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctx, `UPDATE project_members SET role=$4 WHERE owner_id=$1 AND project_id=$2 AND user_id=$3`, owner, req.ProjectId, req.UserId, req.Role)
	if err != nil {
		return nil, internal(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, missing("member")
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}
