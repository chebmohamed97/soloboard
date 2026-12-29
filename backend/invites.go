package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/mail"
	"strings"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

const (
	inviteLifetime   = 7 * 24 * time.Hour
	maxAddressLength = 254
)

// sameAddress makes two spellings of an address equal. Only the case of ASCII
// letters is ignored: other letters can look alike and belong to somebody else.
func sameAddress(address string) string {
	return strings.Map(func(r rune) rune {
		if 'A' <= r && r <= 'Z' {
			return r + 'a' - 'A'
		}
		return r
	}, strings.TrimSpace(address))
}

func validAddress(address string) (string, error) {
	address = sameAddress(address)
	parsed, err := mail.ParseAddress(address)
	if err != nil || parsed.Address != address || len(address) > maxAddressLength {
		return "", invalid("this is not an email address")
	}
	return address, nil
}

func inviteHash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

// CreateInvite returns the token of a link that works once, for one address. It
// replaces the open invite for that address. A member gets a link that only they
// can open, for a browser that does not have the key of the project.
func (s *server) CreateInvite(ctx context.Context, req *pb.CreateInviteRequest) (*pb.Invite, error) {
	address, err := validAddress(req.Email)
	if err != nil {
		return nil, err
	}
	if err = validRole(req.Role); err != nil {
		return nil, err
	}
	owner := userID(ctx)
	if err = s.rememberUser(ctx); err != nil {
		return nil, internal(err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	if address == sameAddress(caller(ctx).email) {
		return nil, explained(codes.FailedPrecondition, reasonOwnAddress, "this is your own address")
	}
	members, err := memberAddresses(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, internal(err)
	}
	if member := members[address]; member != "" {
		return newMemberLink(ctx, tx, owner, req.ProjectId, member)
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM project_invites WHERE owner_id=$1 AND project_id=$2 AND used_at IS NULL AND (email=$3 OR expires_at<=now())`, owner, req.ProjectId, address); err != nil {
		return nil, internal(err)
	}
	var open int
	if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM project_invites WHERE owner_id=$1 AND project_id=$2 AND used_at IS NULL`, owner, req.ProjectId).Scan(&open); err != nil {
		return nil, internal(err)
	}
	if open >= maxOpenInvites {
		return nil, exhausted(reasonInviteLimit, "this project has too many open invites")
	}
	value, expires := token(), time.Now().Add(inviteLifetime)
	_, err = tx.ExecContext(ctx, `INSERT INTO project_invites(token_hash,owner_id,project_id,expires_at,email,role) VALUES($1,$2,$3,$4,$5,$6)`, inviteHash(value), owner, req.ProjectId, expires, address, req.Role)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &pb.Invite{Token: value, ExpiresAt: expires.Format(time.RFC3339)}, nil
}

// newMemberLink stores the link as one that this member has used, so it lets
// nobody else in, and nobody at all once they are not a member any more. It
// replaces their earlier links.
func newMemberLink(ctx context.Context, tx *sql.Tx, owner, projectID, member string) (*pb.Invite, error) {
	value := token()
	_, err := tx.ExecContext(ctx, `DELETE FROM project_invites WHERE owner_id=$1 AND project_id=$2 AND used_by=$3`, owner, projectID, member)
	if err == nil {
		_, err = tx.ExecContext(ctx, `INSERT INTO project_invites(token_hash,owner_id,project_id,expires_at,email,role,used_at,used_by)
			SELECT $1,owner_id,project_id,now(),'',role,now(),user_id FROM project_members WHERE owner_id=$2 AND project_id=$3 AND user_id=$4`, inviteHash(value), owner, projectID, member)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &pb.Invite{Token: value, Member: true}, nil
}

// memberAddresses returns the id of each member by their address.
func memberAddresses(ctx context.Context, q querier, owner, projectID string) (map[string]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT u.email,u.id FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.owner_id=$1 AND m.project_id=$2`, owner, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var address, id string
		if err = rows.Scan(&address, &id); err != nil {
			return nil, err
		}
		out[sameAddress(address)] = id
	}
	return out, rows.Err()
}

func (s *server) ListInvites(ctx context.Context, req *pb.ProjectRequest) (*pb.ListInvitesResponse, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT i.email,i.role,i.expires_at FROM projects p LEFT JOIN project_invites i ON i.owner_id=p.owner_id AND i.project_id=p.id AND i.used_at IS NULL AND i.expires_at>now()
		WHERE p.owner_id=$1 AND p.id=$2 AND p.deleted_at IS NULL AND p.moved_at IS NULL ORDER BY i.expires_at,i.email`, userID(ctx), req.ProjectId)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out, found := &pb.ListInvitesResponse{}, false
	for rows.Next() {
		found = true
		var email, role sql.NullString
		var expires sql.NullTime
		if err = rows.Scan(&email, &role, &expires); err != nil {
			return nil, internal(err)
		}
		if email.Valid {
			out.Invites = append(out.Invites, &pb.OpenInvite{Email: email.String, Role: role.String, ExpiresAt: expires.Time.Format(time.RFC3339)})
		}
	}
	if err = rows.Err(); err != nil {
		return nil, internal(err)
	}
	if !found {
		return nil, missing("project")
	}
	return out, nil
}

func (s *server) CancelInvite(ctx context.Context, req *pb.CancelInviteRequest) (*emptypb.Empty, error) {
	owner := userID(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM project_invites WHERE owner_id=$1 AND project_id=$2 AND email=$3 AND used_at IS NULL`, owner, req.ProjectId, sameAddress(req.Email))
	if err != nil {
		return nil, internal(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, missing("invite")
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}

// AcceptInvite tells somebody with another address nothing about the project,
// nor which address was invited.
func (s *server) AcceptInvite(ctx context.Context, req *pb.AcceptInviteRequest) (*pb.Project, error) {
	user := userID(ctx)
	invalidLink := status.Error(codes.NotFound, "this invite link is invalid or has expired")
	if err := s.rememberUser(ctx); err != nil {
		return nil, internal(err)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockAccount(ctx, tx); err != nil {
		return nil, err
	}
	hash := inviteHash(req.Token)
	var owner, projectID string
	err = tx.QueryRowContext(ctx, `SELECT owner_id,project_id FROM project_invites WHERE token_hash=$1`, hash).Scan(&owner, &projectID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, invalidLink
	}
	if err != nil {
		return nil, internal(err)
	}
	// Locking as the owner: the caller is not a member yet.
	if err = lockProject(ctx, tx, owner, owner, projectID); err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, invalidLink
		}
		return nil, err
	}
	var member bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM project_members WHERE owner_id=$1 AND project_id=$2 AND user_id=$3)`, owner, projectID, user).Scan(&member); err != nil {
		return nil, internal(err)
	}
	// People who already take part do not use up the link, and keep their role.
	if user != owner && !member {
		var email, role string
		err = tx.QueryRowContext(ctx, `SELECT email,role FROM project_invites WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()`, hash).Scan(&email, &role)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, invalidLink
		}
		if err != nil {
			return nil, internal(err)
		}
		if email != sameAddress(caller(ctx).email) {
			return nil, explained(codes.FailedPrecondition, reasonWrongAccount, "this invite is for another email address")
		}
		// The address is not needed any more.
		_, err = tx.ExecContext(ctx, `UPDATE project_invites SET used_at=now(),used_by=$2,email='' WHERE token_hash=$1`, hash, user)
		if err == nil {
			_, err = tx.ExecContext(ctx, `INSERT INTO project_members(owner_id,project_id,user_id,role) VALUES($1,$2,$3,$4)`, owner, projectID, user, role)
		}
		if err != nil {
			return nil, internal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return s.project(ctx, user, owner, projectID)
}
