package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"regexp"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

var clientID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// lockAccount serialises writes that count towards an account's limits. It is
// always taken before any project lock. It checks the sign-in once more, because
// the account may have been deleted while the call was waiting.
func lockAccount(ctx context.Context, tx *sql.Tx) error {
	who := caller(ctx)
	var ended bool
	err := tx.QueryRowContext(ctx, `INSERT INTO accounts(id) VALUES($1) ON CONFLICT(id) DO UPDATE SET id=excluded.id RETURNING `+signInEnded, who.id, who.signedInAt, who.session).Scan(&ended)
	if err != nil {
		return internal(err)
	}
	if ended {
		return signedOut()
	}
	return nil
}

func validateSealed(content []byte, keyID string) error {
	if len(content) > maxDocumentBytes {
		return exhausted(reasonTooLarge, "your tasks take up more than 4 MiB and cannot be stored online")
	}
	if !bytes.HasPrefix(content, sealedHeader) || !keyIDPattern.MatchString(keyID) {
		return invalid("the document must be encrypted")
	}
	return nil
}

const deleteSyncedCopy = `DELETE FROM synced_copies WHERE owner_id=$1`

func (s *server) GetSyncedCopy(ctx context.Context, req *pb.GetSyncedCopyRequest) (*pb.SyncedCopy, error) {
	out := &pb.SyncedCopy{State: pb.SyncedCopyState_SYNCED_COPY_STATE_CURRENT}
	var unchanged bool
	if err := s.makeRoom(ctx, `SELECT COALESCE(sum(CASE WHEN copy_id=$2 AND revision=$3 THEN 0 ELSE 2*octet_length(document) END),0),0 FROM synced_copies WHERE owner_id=$1`, userID(ctx), req.CopyId, req.KnownRevision); err != nil {
		return nil, err
	}
	err := s.db.QueryRowContext(ctx, `SELECT copy_id,revision,updated_at,copy_id=$2 AND revision=$3,CASE WHEN copy_id=$2 AND revision=$3 THEN NULL ELSE document END,key_id FROM synced_copies WHERE owner_id=$1`, userID(ctx), req.CopyId, req.KnownRevision).
		Scan(&out.CopyId, &out.Revision, &out.UpdatedAt, &unchanged, &out.Document, &out.KeyId)
	if errors.Is(err, sql.ErrNoRows) {
		return &pb.SyncedCopy{State: pb.SyncedCopyState_SYNCED_COPY_STATE_NONE}, nil
	}
	if err != nil {
		return nil, internal(err)
	}
	if unchanged {
		out.State = pb.SyncedCopyState_SYNCED_COPY_STATE_UNCHANGED
	}
	return out, nil
}

func (s *server) PutSyncedCopy(ctx context.Context, req *pb.PutSyncedCopyRequest) (*pb.PutSyncedCopyResponse, error) {
	if err := validateSealed(req.Document, req.KeyId); err != nil {
		return nil, err
	}
	owner := userID(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockAccount(ctx, tx); err != nil {
		return nil, err
	}
	if err = checkKey(ctx, tx, owner, req.KeyId); err != nil {
		return nil, err
	}
	var copyID string
	var revision int64
	err = tx.QueryRowContext(ctx, `SELECT copy_id,revision FROM synced_copies WHERE owner_id=$1`, owner).Scan(&copyID, &revision)
	exists := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, internal(err)
	}
	switch {
	case req.CopyId == "" && exists:
		return nil, status.Error(codes.Aborted, "this account already has a synced copy")
	case req.CopyId == "":
		copyID, revision = newID(), 0
	case !exists || req.CopyId != copyID:
		return nil, status.Error(codes.FailedPrecondition, "this synced copy was deleted")
	case req.BaseRevision != revision:
		return nil, status.Error(codes.Aborted, "the synced copy was changed by another device")
	}
	out := &pb.PutSyncedCopyResponse{CopyId: copyID, Revision: revision + 1}
	err = tx.QueryRowContext(ctx, `INSERT INTO synced_copies(owner_id,copy_id,revision,updated_at,document,key_id) VALUES($1,$2,$3,clock_timestamp(),$4,$5)
		ON CONFLICT(owner_id) DO UPDATE SET revision=excluded.revision,updated_at=excluded.updated_at,document=excluded.document,key_id=excluded.key_id
		RETURNING updated_at`, owner, out.CopyId, out.Revision, req.Document, req.KeyId).Scan(&out.UpdatedAt)
	if err != nil {
		return nil, internal(err)
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

// DeleteSyncedCopy needs no marker: a device still following the copy sends its
// id, which no later copy will have. It waits for uploads in progress, so that
// one that started earlier is deleted too.
func (s *server) DeleteSyncedCopy(ctx context.Context, _ *emptypb.Empty) (*emptypb.Empty, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockAccount(ctx, tx); err != nil {
		return nil, err
	}
	_, err = tx.ExecContext(ctx, deleteSyncedCopy, userID(ctx))
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}
