package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"time"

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

type boardDocument struct {
	day             string
	projects, tasks int32
	content         []byte
	keyID           string
}

func (d boardDocument) validate(now time.Time) error {
	day, err := time.Parse(time.DateOnly, d.day)
	if err != nil {
		return invalid("backup day must use YYYY-MM-DD")
	}
	// The device's calendar day can be one off from the server's.
	if away := day.Sub(now.UTC().Truncate(24 * time.Hour)).Abs(); away > 24*time.Hour {
		return invalid("backup day must be today, check this device's clock")
	}
	if d.projects < 0 || d.tasks < 0 {
		return invalid("project and task counts must not be negative")
	}
	return validateSealed(d.content, d.keyID)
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

const backupInfoQuery = `SELECT id,to_char(day,'YYYY-MM-DD'),updated_at,project_count,task_count,octet_length(document),key_id FROM backups WHERE owner_id=$1`

func scanBackupInfo(r row, more ...any) (*pb.BackupInfo, error) {
	b := &pb.BackupInfo{}
	if err := r.Scan(append([]any{&b.Id, &b.Day, &b.UpdatedAt, &b.ProjectCount, &b.TaskCount, &b.SizeBytes, &b.KeyId}, more...)...); err != nil {
		return nil, err
	}
	return b, nil
}

// storeBackup keeps one backup per day, for the latest days that have one. With
// the limit for a document, this also bounds an account's space. The caller
// holds the account lock.
func storeBackup(ctx context.Context, tx *sql.Tx, owner string, doc boardDocument) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO backups(id,owner_id,day,updated_at,project_count,task_count,document,key_id) VALUES($1,$2,$3,clock_timestamp(),$4,$5,$6,$7)
		ON CONFLICT(owner_id,day) DO UPDATE SET updated_at=excluded.updated_at,project_count=excluded.project_count,task_count=excluded.task_count,document=excluded.document,key_id=excluded.key_id`, newID(), owner, doc.day, doc.projects, doc.tasks, doc.content, doc.keyID)
	if err == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM backups WHERE owner_id=$1 AND day NOT IN (SELECT day FROM backups WHERE owner_id=$1 ORDER BY day DESC LIMIT $2)`, owner, maxBackupDays)
	}
	if err != nil {
		return internal(err)
	}
	return nil
}

func (s *server) ListBackups(ctx context.Context, _ *emptypb.Empty) (*pb.ListBackupsResponse, error) {
	rows, err := s.db.QueryContext(ctx, backupInfoQuery+` ORDER BY day DESC`, userID(ctx))
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	out := &pb.ListBackupsResponse{}
	for rows.Next() {
		info, err := scanBackupInfo(rows)
		if err != nil {
			return nil, internal(err)
		}
		out.Backups = append(out.Backups, info)
	}
	if err = rows.Err(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

func (s *server) GetBackup(ctx context.Context, req *pb.BackupRequest) (*pb.Backup, error) {
	out := &pb.Backup{}
	query := strings.Replace(backupInfoQuery, " FROM backups", ",document FROM backups", 1)
	info, err := scanBackupInfo(s.db.QueryRowContext(ctx, query+` AND id=$2`, userID(ctx), req.BackupId), &out.Document)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, missing("backup")
	}
	if err != nil {
		return nil, internal(err)
	}
	out.Info = info
	return out, nil
}

func (s *server) DeleteBackup(ctx context.Context, req *pb.BackupRequest) (*emptypb.Empty, error) {
	n, err := s.deleteForAccount(ctx, `DELETE FROM backups WHERE owner_id=$1 AND id=$2`, userID(ctx), req.BackupId)
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, missing("backup")
	}
	return &emptypb.Empty{}, nil
}

func (s *server) DeleteAllBackups(ctx context.Context, _ *emptypb.Empty) (*emptypb.Empty, error) {
	if _, err := s.deleteForAccount(ctx, `DELETE FROM backups WHERE owner_id=$1`, userID(ctx)); err != nil {
		return nil, err
	}
	return &emptypb.Empty{}, nil
}

// deleteForAccount waits for uploads in progress, so that one that started
// earlier is deleted too.
func (s *server) deleteForAccount(ctx context.Context, query string, args ...any) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, internal(err)
	}
	defer tx.Rollback()
	if err = lockAccount(ctx, tx); err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx, query, args...)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return 0, internal(err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (s *server) GetSyncedCopy(ctx context.Context, req *pb.GetSyncedCopyRequest) (*pb.SyncedCopy, error) {
	out := &pb.SyncedCopy{State: pb.SyncedCopyState_SYNCED_COPY_STATE_CURRENT}
	var unchanged bool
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
	doc := boardDocument{req.Day, req.ProjectCount, req.TaskCount, req.Document, req.KeyId}
	if err := doc.validate(time.Now()); err != nil {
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
	if err = checkKey(ctx, tx, owner, doc.keyID); err != nil {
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
		RETURNING updated_at`, owner, out.CopyId, out.Revision, doc.content, doc.keyID).Scan(&out.UpdatedAt)
	if err != nil {
		return nil, internal(err)
	}
	if err = storeBackup(ctx, tx, owner, doc); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}
