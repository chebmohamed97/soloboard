package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/emptypb"
)

var (
	keyIDPattern = regexp.MustCompile(`^[0-9a-f]{16}$`)
	// Starts every document that the app has encrypted. The server cannot tell
	// more than that about a document.
	sealedHeader = []byte("SBE1")
)

// For the app: frontend/src/store/exhausted.ts reads them.
const (
	// Tells a wrong key from a deleted copy.
	reasonWrongKey = "WRONG_KEY"
	// Tells a sign-in that another device ended from a token that ran out.
	reasonSignedOut = "SIGNED_OUT"
	// The online data is deleted, but not yet the account at the sign-in service.
	reasonAccountKept = "ACCOUNT_KEPT"
)

func wrongKey() error {
	return explained(codes.FailedPrecondition, reasonWrongKey, "this is not the account's encryption key")
}

func signedOut() error {
	return explained(codes.Unauthenticated, reasonSignedOut, "another device signed this one out")
}

func accountKey(ctx context.Context, q querier, owner string) (keyID string, err error) {
	err = q.QueryRowContext(ctx, `SELECT key_id FROM accounts WHERE id=$1`, owner).Scan(&keyID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", internal(err)
	}
	return keyID, nil
}

// checkKey refuses documents that the account's other devices could not open.
// The caller holds the account lock.
func checkKey(ctx context.Context, tx *sql.Tx, owner, keyID string) error {
	current, err := accountKey(ctx, tx, owner)
	if err != nil {
		return err
	}
	if current != keyID {
		return wrongKey()
	}
	return nil
}

func (s *server) GetEncryption(ctx context.Context, _ *emptypb.Empty) (*pb.Encryption, error) {
	return encryptionOf(ctx, s.db, userID(ctx))
}

func encryptionOf(ctx context.Context, q querier, owner string) (*pb.Encryption, error) {
	out := &pb.Encryption{}
	err := q.QueryRowContext(ctx, `SELECT a.key_id,EXISTS(SELECT 1 FROM synced_copies c WHERE c.owner_id=a.id AND c.key_id<>a.key_id) FROM accounts a WHERE a.id=$1`, owner).Scan(&out.KeyId, &out.SyncedCopyOutdated)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, internal(err)
	}
	return out, nil
}

func (s *server) SetEncryptionKey(ctx context.Context, req *pb.EncryptionKeyRequest) (*pb.Encryption, error) {
	if req.CurrentKeyId != "" && !keyIDPattern.MatchString(req.CurrentKeyId) {
		return nil, invalid("the current key id must be 16 hexadecimal digits")
	}
	who := caller(ctx)
	if req.SignOutOthers && who.session == "" {
		return nil, invalid("this sign-in cannot be told apart from others")
	}
	// Trying again after a lost answer can ask for this as well.
	return s.registerKey(ctx, req.CurrentKeyId, req.KeyId, req.SignOutOthers, func(tx *sql.Tx) error {
		if !req.SignOutOthers {
			return nil
		}
		_, err := tx.ExecContext(ctx, `UPDATE accounts SET signed_out_at=clock_timestamp(),kept_session=$2 WHERE id=$1`, who.id, who.session)
		return err
	})
}

func (s *server) ResetEncryption(ctx context.Context, req *pb.ResetEncryptionRequest) (*pb.Encryption, error) {
	if !keyIDPattern.MatchString(req.CurrentKeyId) {
		return nil, invalid("the current key id must be 16 hexadecimal digits")
	}
	return s.registerKey(ctx, req.CurrentKeyId, req.KeyId, false, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, deleteDocuments, userID(ctx))
		if err == nil {
			// Nothing opens these any more. The browsers that have the project keys save new ones.
			_, err = tx.ExecContext(ctx, `DELETE FROM project_keys WHERE user_id=$1`, userID(ctx))
		}
		return err
	})
}

// ReplaceDocument needs no check for edits in the meantime: since the key was
// replaced, every upload is encrypted with the new one.
func (s *server) ReplaceDocument(ctx context.Context, req *pb.ReplaceDocumentRequest) (*emptypb.Empty, error) {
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
	table, condition, args := "synced_copies", "", []any{owner, req.PreviousKeyId}
	if req.BackupId != "" {
		table, condition, args = "backups", " AND id=$3", append(args, req.BackupId)
	}
	var size int
	err = tx.QueryRowContext(ctx, `SELECT octet_length(document) FROM `+table+` WHERE owner_id=$1 AND key_id=$2`+condition, args...).Scan(&size)
	if errors.Is(err, sql.ErrNoRows) {
		return &emptypb.Empty{}, nil
	}
	if err != nil {
		return nil, internal(err)
	}
	// Encrypting the same content again does not add to it.
	if len(req.Document) > size {
		return nil, invalid("the document must not become larger")
	}
	n := len(args)
	_, err = tx.ExecContext(ctx, fmt.Sprintf(`UPDATE %s SET document=$%d,key_id=$%d WHERE owner_id=$1 AND key_id=$2%s`, table, n+1, n+2, condition), append(args, req.Document, req.KeyId)...)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}

// registerKey replaces the expected key id and returns the one the account has
// afterwards, and does what else belongs to the change, if `repeat` also when
// the key is there already. Of two devices that try at once, the second is told
// about the first.
func (s *server) registerKey(ctx context.Context, expected, keyID string, repeat bool, also func(tx *sql.Tx) error) (*pb.Encryption, error) {
	if !keyIDPattern.MatchString(keyID) {
		return nil, invalid("the key id must be 16 hexadecimal digits")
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
	current, err := accountKey(ctx, tx, owner)
	if err != nil {
		return nil, err
	}
	// Repeating a call that already worked must not delete anything again.
	if current == keyID && !repeat || current != keyID && current != expected {
		return encryptionOf(ctx, tx, owner)
	}
	if _, err = tx.ExecContext(ctx, `UPDATE accounts SET key_id=$2 WHERE id=$1`, owner, keyID); err == nil {
		err = also(tx)
	}
	if err != nil {
		return nil, internal(err)
	}
	out, err := encryptionOf(ctx, tx, owner)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}
