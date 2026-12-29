package main

import (
	"bytes"
	"context"
	"database/sql"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// The content of shared projects is encrypted by the browser, with a key that
// the server only has in encrypted form. See SPEC-shared-encryption.md.

// Encrypted, a key of 32 bytes has a header, an IV and a tag around it.
const sealedKeyBytes = 4 + 12 + 32 + 16

func isSealedKey(sealed []byte) bool {
	return len(sealed) == sealedKeyBytes && bytes.HasPrefix(sealed, sealedHeader)
}

// validOwnCopy checks somebody's own copy of a project key.
func validOwnCopy(accountKeyID string, sealed []byte) error {
	if !keyIDPattern.MatchString(accountKeyID) || !isSealedKey(sealed) {
		return invalid("the project key must be encrypted with the encryption key")
	}
	return nil
}

func validContent(content []byte, max int) error {
	if len(content) > max {
		return exhausted(reasonTooLarge, "this is too large to be stored online")
	}
	if !bytes.HasPrefix(content, sealedHeader) {
		return invalid("the content must be encrypted")
	}
	return nil
}

func validTaskContent(content []byte) error    { return validContent(content, maxTaskContent) }
func validProjectContent(content []byte) error { return validContent(content, maxProjectContent) }

func wrongProjectKey() error {
	return explained(codes.FailedPrecondition, reasonWrongKey, "this is not the key of the project")
}

// projectChanged tells the client to reload before writing again.
func projectChanged() error {
	return status.Error(codes.Aborted, "the project was changed in the meantime")
}

// needProjectKey refuses content that the members could not open, and returns the
// version of the project. The caller has locked it.
func needProjectKey(ctx context.Context, tx *sql.Tx, owner, projectID, keyID string) (version int32, err error) {
	var current string
	if err = tx.QueryRowContext(ctx, `SELECT key_id,version FROM projects WHERE owner_id=$1 AND id=$2`, owner, projectID).Scan(&current, &version); err != nil {
		return 0, internal(err)
	}
	if current != keyID {
		return 0, wrongProjectKey()
	}
	return version, nil
}

// SaveProjectKey keeps the caller's own copy of a project key, also for people
// who can only view the project.
func (s *server) SaveProjectKey(ctx context.Context, req *pb.SaveProjectKeyRequest) (*emptypb.Empty, error) {
	if err := validOwnCopy(req.AccountKeyId, req.SealedKey); err != nil {
		return nil, err
	}
	user := userID(ctx)
	owner, err := s.projectOwner(ctx, user, req.ProjectId)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	// A copy from before a change of the encryption key must not replace a newer one.
	if err = lockAccount(ctx, tx); err != nil {
		return nil, err
	}
	if err = checkKey(ctx, tx, user, req.AccountKeyId); err != nil {
		return nil, err
	}
	// Waits for a removal in progress. Locking as the owner, because viewers are allowed.
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO project_keys(owner_id,project_id,user_id,key_id,sealed_key)
		SELECT p.owner_id,p.id,$3,$4,$5 FROM projects p WHERE p.owner_id=$1 AND p.id=$2 AND `+memberOf("$3")+`
		ON CONFLICT(owner_id,project_id,user_id) DO UPDATE SET key_id=excluded.key_id,sealed_key=excluded.sealed_key`, owner, req.ProjectId, user, req.AccountKeyId, req.SealedKey)
	if err != nil {
		return nil, internal(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, missing("project")
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}
