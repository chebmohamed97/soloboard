package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// deleteDocuments deletes the synced copy and all backups of the account in $1.
const deleteDocuments = `WITH copies AS (DELETE FROM synced_copies WHERE owner_id=$1) DELETE FROM backups WHERE owner_id=$1`

// DeleteOnlineData needs no marker: a device still following the copy sends its
// id, which no later copy will have.
func (s *server) DeleteOnlineData(ctx context.Context, _ *emptypb.Empty) (*emptypb.Empty, error) {
	if _, err := s.deleteForAccount(ctx, deleteDocuments, userID(ctx)); err != nil {
		return nil, err
	}
	return &emptypb.Empty{}, nil
}

// signInService deletes accounts where people sign in.
type signInService interface {
	// prepare returns what deletes an account, once the service has answered.
	prepare(ctx context.Context) (remove func(ctx context.Context, user string) error, err error)
}

func (s *server) DeleteAccount(ctx context.Context, _ *emptypb.Empty) (*emptypb.Empty, error) {
	// Before anything is deleted, so that an account is not left half deleted
	// when the sign-in service is down.
	remove, err := s.accounts.prepare(ctx)
	if err != nil {
		log.Printf("the sign-in service cannot delete accounts: %v", err)
		return nil, status.Error(codes.Unavailable, "the sign-in service cannot be reached")
	}
	// From here on it is finished also if the browser is closed.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), maxCallTime)
	defer cancel()
	if err = s.deleteStored(ctx, userID(ctx)); err != nil {
		return nil, err
	}
	if err = remove(ctx, userID(ctx)); err != nil {
		log.Printf("delete an account at the sign-in service: %v", err)
		return nil, explained(codes.Unavailable, reasonAccountKept, "the online data is deleted, but not yet the account")
	}
	return &emptypb.Empty{}, nil
}

// deleteStored deletes everything of an account but its random id. That stays in
// accounts, to refuse the sign-ins from before, and as the author of tasks in
// other people's projects.
func (s *server) deleteStored(ctx context.Context, user string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return internal(err)
	}
	defer tx.Rollback()
	for _, query := range []string{
		// Waits for calls in progress, like lockAccount. Without a kept session, no
		// earlier sign-in is accepted any more.
		`INSERT INTO accounts(id,signed_out_at) VALUES($1,clock_timestamp()) ON CONFLICT(id) DO UPDATE SET key_id='',kept_session='',signed_out_at=clock_timestamp()`,
		// Waits for what other members are changing.
		`SELECT 1 FROM projects WHERE owner_id=$1 ORDER BY id FOR UPDATE`,
		deleteDocuments,
		`DELETE FROM tasks WHERE owner_id=$1`,
		// Also deletes their members and invite links.
		`DELETE FROM projects WHERE owner_id=$1`,
		`DELETE FROM project_members WHERE user_id=$1`,
		`DELETE FROM project_keys WHERE user_id=$1`,
		`UPDATE project_invites SET used_by=NULL WHERE used_by=$1`,
	} {
		if _, err = tx.ExecContext(ctx, query, user); err != nil {
			return internal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		return internal(err)
	}
	// Only now, because rememberUser goes by what is committed.
	if _, err = s.db.ExecContext(ctx, `DELETE FROM users WHERE id=$1`, user); err != nil {
		return internal(err)
	}
	return nil
}

// keycloakClient is created by infra/keycloak/configure-realm.sh and may only
// manage the users of the realm.
const keycloakClient = "soloboard-backend"

type keycloak struct {
	issuer, secret string
	http           http.Client
}

func newKeycloak(issuer, secret string) *keycloak {
	return &keycloak{issuer: issuer, secret: secret, http: http.Client{Timeout: 10 * time.Second}}
}

func (k *keycloak) prepare(ctx context.Context) (func(context.Context, string) error, error) {
	if k.secret == "" {
		return nil, errors.New("KEYCLOAK_BACKEND_SECRET is not set")
	}
	form := url.Values{"grant_type": {"client_credentials"}, "client_id": {keycloakClient}, "client_secret": {k.secret}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, k.issuer+"/protocol/openid-connect/token", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := k.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("token request: %s", res.Status)
	}
	var answer struct {
		Token string `json:"access_token"`
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&answer); err != nil {
		return nil, fmt.Errorf("token answer: %w", err)
	}
	return func(ctx context.Context, user string) error { return k.remove(ctx, answer.Token, user) }, nil
}

func (k *keycloak) remove(ctx context.Context, token, user string) error {
	address := strings.Replace(k.issuer, "/realms/", "/admin/realms/", 1) + "/users/" + url.PathEscape(user)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := k.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	// Not found: an earlier attempt worked, but its answer was lost.
	if res.StatusCode != http.StatusNoContent && res.StatusCode != http.StatusNotFound {
		return fmt.Errorf("delete user: %s", res.Status)
	}
	return nil
}
