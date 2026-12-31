package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"github.com/soloboard/soloboard/backend/internal/domain"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

var hexColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

type newTask struct {
	content  []byte
	column   string
	position int
}

func validLocalTasks(in []*pb.LocalTask, columns domain.Columns) ([]newTask, error) {
	if len(in) > maxActiveTasks {
		return nil, exhausted(reasonTaskLimit, "a shared project can have at most 1000 tasks")
	}
	out := make([]newTask, 0, len(in))
	next := map[string]int{}
	for _, item := range in {
		if err := validTaskContent(item.GetContent()); err != nil {
			return nil, err
		}
		column := item.GetColumnId()
		if !columns.Has(column) {
			return nil, invalid("a task is in a column that the project does not have")
		}
		out = append(out, newTask{item.GetContent(), column, next[column]})
		next[column]++
	}
	return out, nil
}

// ShareLocalProject puts a project from the browser online, ready to be shared.
func (s *server) ShareLocalProject(ctx context.Context, req *pb.ShareLocalProjectRequest) (*pb.ProjectWithTasks, error) {
	if !clientID.MatchString(req.RequestId) {
		return nil, invalid("request id must be 1 to 64 letters, digits, dashes or underscores")
	}
	if !keyIDPattern.MatchString(req.KeyId) {
		return nil, invalid("the key id must be 16 hexadecimal digits")
	}
	if err := validOwnCopy(req.AccountKeyId, req.OwnSealedKey); err != nil {
		return nil, err
	}
	if err := validProjectContent(req.Content); err != nil {
		return nil, err
	}
	if !hexColor.MatchString(req.Color) {
		return nil, invalid("project color must use #rrggbb")
	}
	columns, err := validColumns(req.Columns)
	if err != nil {
		return nil, err
	}
	columnsJSON, err := json.Marshal(columns)
	if err != nil {
		return nil, internal(err)
	}
	tasks, err := validLocalTasks(req.Tasks, columns)
	if err != nil {
		return nil, err
	}
	owner := userID(ctx)
	if err = s.rememberUser(ctx); err != nil {
		return nil, internal(err)
	}
	// A repeated request returns the project as it is now. A new one returns what it
	// sent, which the gate for uploads allows for.
	if err = s.makeRoom(ctx, sizeOf+` AND p.owner_id=$1 AND p.share_request_id=$2`, owner, req.RequestId); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockAccount(ctx, tx); err != nil {
		return nil, err
	}
	var id string
	var gone bool
	err = tx.QueryRowContext(ctx, `SELECT id,deleted_at IS NOT NULL OR moved_at IS NOT NULL FROM projects WHERE owner_id=$1 AND share_request_id=$2`, owner, req.RequestId).Scan(&id, &gone)
	if err == nil {
		if gone {
			return nil, status.Error(codes.FailedPrecondition, "this project was already shared and is no longer online")
		}
		return projectWithTasks(ctx, tx, owner, id)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, internal(err)
	}
	if err = checkKey(ctx, tx, owner, req.AccountKeyId); err != nil {
		return nil, err
	}
	if err = checkProjectLimit(ctx, tx, owner); err != nil {
		return nil, err
	}
	var total int
	if err = tx.QueryRowContext(ctx, `SELECT count(*)`+countedTasks, owner).Scan(&total); err != nil {
		return nil, internal(err)
	}
	if total+len(tasks) > maxTotalTasks {
		return nil, exhausted(reasonTaskLimit, "you have reached the limit for tasks stored online")
	}
	id = newID()
	if _, err = tx.ExecContext(ctx, `INSERT INTO projects(owner_id,id,color,share_request_id,columns,content,key_id) VALUES($1,$2,$3,$4,$5,$6,$7)`, owner, id, req.Color, req.RequestId, string(columnsJSON), req.Content, req.KeyId); err != nil {
		return nil, internal(err)
	}
	// Saved together with the project, because no link has its key yet.
	if _, err = tx.ExecContext(ctx, `INSERT INTO project_keys(owner_id,project_id,user_id,key_id,sealed_key) VALUES($1,$2,$1,$3,$4)`, owner, id, req.AccountKeyId, req.OwnSealedKey); err != nil {
		return nil, internal(err)
	}
	for _, t := range tasks {
		if _, err = tx.ExecContext(ctx, `INSERT INTO tasks(id,owner_id,project_id,content,column_id,position,created_by) VALUES($1,$2,$3,$4,$5,$6,$2)`, newID(), owner, id, t.content, t.column, t.position); err != nil {
			return nil, internal(err)
		}
	}
	out, err := projectWithTasks(ctx, tx, owner, id)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

// projectWithTasks also reads moved projects, for an owner who takes theirs back.
func projectWithTasks(ctx context.Context, q querier, owner, id string) (*pb.ProjectWithTasks, error) {
	p, err := scanProject(q.QueryRowContext(ctx, projectSelect+` AND p.owner_id=$1 AND p.id=$2`, owner, id))
	if err != nil {
		return nil, internal(err)
	}
	tasks, err := readTasks(ctx, q, taskSelect+` AND t.owner_id=$1 AND t.project_id=$2 ORDER BY `+boardOrder, owner, id)
	if err != nil {
		return nil, err
	}
	return &pb.ProjectWithTasks{Project: p, Tasks: tasks}, nil
}

// StopSharing gives a project back to its owner and takes it offline. The rows
// stay until the browser has saved them (ForgetStoppedProject), so that repeating
// the call returns the same content.
func (s *server) StopSharing(ctx context.Context, req *pb.ProjectRequest) (*pb.ProjectWithTasks, error) {
	owner := userID(ctx)
	if err := s.makeRoomForProject(ctx, owner, req.ProjectId); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	var stopped bool
	err = tx.QueryRowContext(ctx, `SELECT stopped_sharing FROM projects WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL AND (moved_at IS NULL OR stopped_sharing) FOR UPDATE`, owner, req.ProjectId).Scan(&stopped)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, missing("project")
	}
	if err != nil {
		return nil, internal(err)
	}
	if !stopped {
		_, err = tx.ExecContext(ctx, `DELETE FROM project_members WHERE owner_id=$1 AND project_id=$2`, owner, req.ProjectId)
		if err == nil {
			_, err = tx.ExecContext(ctx, `DELETE FROM project_invites WHERE owner_id=$1 AND project_id=$2`, owner, req.ProjectId)
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `DELETE FROM project_keys WHERE owner_id=$1 AND project_id=$2`, owner, req.ProjectId)
		}
		if err == nil {
			_, err = tx.ExecContext(ctx, `UPDATE projects SET moved_at=now(),stopped_sharing=true WHERE owner_id=$1 AND id=$2`, owner, req.ProjectId)
		}
		if err != nil {
			return nil, internal(err)
		}
	}
	out, err := projectWithTasks(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

// ForgetStoppedProject deletes what StopSharing kept. Only the browser knows that
// it has saved the project, so nothing else deletes it. What stays is the empty
// row of a deleted project, for as long as those stay: repeating the request that
// shared it would otherwise bring it back.
func (s *server) ForgetStoppedProject(ctx context.Context, req *pb.ProjectRequest) (*emptypb.Empty, error) {
	if _, err := s.db.ExecContext(ctx, `WITH gone AS (
		UPDATE projects SET content='',moved_at=NULL,stopped_sharing=false,deleted_at=now(),undo_token=NULL,undo_expires_at=NULL
		WHERE stopped_sharing AND owner_id=$1 AND id=$2 RETURNING owner_id,id)
		DELETE FROM tasks t USING gone g WHERE t.owner_id=g.owner_id AND t.project_id=g.id`, userID(ctx), req.ProjectId); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}
