package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// signIns stands in for Keycloak.
type signIns struct {
	down, failing error
	removed       []string
}

func (s *signIns) prepare(context.Context) (func(context.Context, string) error, error) {
	return func(_ context.Context, user string) error {
		if s.failing == nil {
			s.removed = append(s.removed, user)
		}
		return s.failing
	}, s.down
}

func (f fixture) project(ctx context.Context, id string) {
	f.Helper()
	f.exec(insertProject+`$1,$2,'#7c79c9'`, userID(ctx), id)
}

// member puts the person in the owner's project, as an invite link would.
func (f fixture) member(owner context.Context, project string, person context.Context) {
	f.Helper()
	f.must(f.rememberUser(person))
	f.exec(`INSERT INTO project_members(owner_id,project_id,user_id,role) VALUES($1,$2,$3,'editor')`, userID(owner), project, userID(person))
}

func TestDeleteOnlineData(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	for _, who := range []context.Context{ann, bob} {
		_, err := f.sync(who, dayFromNow(0), document(20))
		f.must(err)
	}
	f.project(ann, "home")
	f.task(ann, "home", "Shared task")

	for range 2 {
		_, err := f.DeleteOnlineData(ann, &emptypb.Empty{})
		f.must(err)
	}
	stored := `SELECT (SELECT count(*) FROM synced_copies WHERE owner_id=$1)+(SELECT count(*) FROM backups WHERE owner_id=$1)`
	if n := f.count(stored, userID(ann)); n != 0 {
		t.Errorf("%d copies are left", n)
	}
	if n := f.count(stored, userID(bob)); n != 2 {
		t.Errorf("another account has %d copies, want 2", n)
	}
	if !f.listed(ann)["home"] || f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1`, userID(ann)) != 1 {
		t.Error("the shared project is gone")
	}
	if n := f.count(`SELECT count(*) FROM accounts WHERE id=$1 AND key_id=$2`, userID(ann), testKey); n != 1 {
		t.Error("the account lost its key")
	}
	// Sync can be turned on again.
	_, err := f.sync(ann, dayFromNow(0), document(20))
	f.must(err)
}

func TestDeleteAccount(t *testing.T) {
	f := newFixture(t)
	service := &signIns{}
	f.accounts = service
	verifier, sign := testSigner(t)
	client := pb.NewSoloBoardClient(serve(t, f.server, refuseSignedOut(f.db, tokenAuthenticator(verifier, testIssuer))))
	ann, bob := f.as("Ann"), f.as("Bob")
	from := func(session string, signedIn time.Time) context.Context {
		return metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+
			sign(map[string]any{"sub": userID(ann), "sid": session, "auth_time": signedIn.Unix()}))
	}
	laptop, phone := from("laptop", time.Now().Add(-time.Hour)), from("phone", time.Now().Add(-time.Hour))

	for _, who := range []context.Context{ann, bob} {
		f.must(f.rememberUser(who))
		_, err := f.sync(who, dayFromNow(0), document(20))
		f.must(err)
		f.project(who, "home")
		f.task(who, "home", "Own task")
	}
	f.project(ann, "garden")
	f.member(ann, "garden", bob)
	f.project(bob, "club")
	f.member(bob, "club", ann)
	for _, project := range []string{"garden", "club"} {
		f.must(f.saveKey(ann, project, testKey))
	}
	f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,created_by) VALUES($1,$2,'club','SBE1','todo',$3)`, newID(), userID(bob), userID(ann))

	left := func() int {
		t.Helper()
		return f.count(`SELECT (SELECT count(*) FROM synced_copies WHERE owner_id=$1)+(SELECT count(*) FROM backups WHERE owner_id=$1)
			+(SELECT count(*) FROM projects WHERE owner_id=$1)+(SELECT count(*) FROM tasks WHERE owner_id=$1)
			+(SELECT count(*) FROM project_members WHERE owner_id=$1 OR user_id=$1)+(SELECT count(*) FROM project_keys WHERE owner_id=$1 OR user_id=$1)+(SELECT count(*) FROM users WHERE id=$1)`, userID(ann))
	}
	before, others := left(), func() int {
		return f.count(`SELECT (SELECT count(*) FROM synced_copies WHERE owner_id=$1)+(SELECT count(*) FROM backups WHERE owner_id=$1)
			+(SELECT count(*) FROM projects WHERE owner_id=$1)+(SELECT count(*) FROM tasks WHERE owner_id=$1)+(SELECT count(*) FROM users WHERE id=$1)`, userID(bob))
	}
	bobs := others()

	service.down = errors.New("down")
	_, err := client.DeleteAccount(laptop, &emptypb.Empty{})
	f.want("without the sign-in service", err, codes.Unavailable)
	if now := left(); now != before {
		t.Errorf("%d of %d rows are left, although nothing should be deleted", now, before)
	}

	service.down, service.failing = nil, errors.New("failing")
	_, err = client.DeleteAccount(laptop, &emptypb.Empty{})
	f.want("when the account stays", err, codes.Unavailable)
	if details := status.Convert(err).Details(); len(details) != 1 || details[0].(*errdetails.ErrorInfo).Reason != reasonAccountKept {
		t.Errorf("when the account stays, it says %v", details)
	}
	if n := left(); n != 0 {
		t.Errorf("%d rows are left", n)
	}
	if now := others(); now != bobs {
		t.Errorf("another account has %d rows, had %d", now, bobs)
	}
	if n := f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1 AND content='SBE1'`, userID(bob)); n != 1 {
		t.Error("the task in the other project is gone")
	}
	f.listed(bob)

	// Every sign-in from before has ended, also of the device that deleted.
	for name, device := range map[string]context.Context{"laptop": laptop, "phone": phone} {
		_, err = client.GetHome(device, &emptypb.Empty{})
		f.want(name, err, codes.Unauthenticated)
	}
	if n := left(); n != 0 {
		t.Errorf("a refused sign-in left %d rows", n)
	}
	service.failing = nil
	_, err = client.DeleteAccount(laptop, &emptypb.Empty{})
	f.must(err)
	if len(service.removed) != 1 || service.removed[0] != userID(ann) {
		t.Errorf("removed %v", service.removed)
	}
}

// A call that was let in before the account was deleted must not bring it back.
func TestCallsDuringAccountDeletion(t *testing.T) {
	f := newFixture(t)
	f.accounts = &signIns{}
	ann, bob := f.as("Ann"), f.as("Bob")
	f.project(bob, "club")
	invite, err := f.CreateInvite(bob, inviteFor(ann, "club"))
	f.must(err)
	_, err = f.DeleteAccount(ann, &emptypb.Empty{})
	f.must(err)

	_, err = f.PutSyncedCopy(ann, &pb.PutSyncedCopyRequest{Day: dayFromNow(0), Document: document(20), KeyId: testKey})
	f.want("sync", err, codes.Unauthenticated)
	_, err = f.board(ann, "Late")
	f.want("a new project", err, codes.Unauthenticated)
	_, err = f.AcceptInvite(ann, &pb.AcceptInviteRequest{Token: invite.Token})
	f.want("joining", err, codes.Unauthenticated)
	f.must(f.rememberUser(ann))
	if n := f.count(`SELECT count(*) FROM users WHERE id=$1`, userID(ann)); n != 0 {
		t.Error("the name and email address are back")
	}
}

// A device that was signed out must not be able to delete the account.
func TestSignedOutDeviceCannotDeleteAccount(t *testing.T) {
	f := newFixture(t)
	service := &signIns{}
	f.accounts = service
	verifier, sign := testSigner(t)
	client := pb.NewSoloBoardClient(serve(t, f.server, refuseSignedOut(f.db, tokenAuthenticator(verifier, testIssuer))))
	ann := f.as("Ann")
	f.exec(`UPDATE accounts SET signed_out_at=now(),kept_session='laptop' WHERE id=$1`, userID(ann))
	phone := metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+
		sign(map[string]any{"sub": userID(ann), "sid": "phone", "auth_time": time.Now().Add(-time.Hour).Unix()}))
	_, err := client.DeleteAccount(phone, &emptypb.Empty{})
	f.want("the phone", err, codes.Unauthenticated)
	if len(service.removed) != 0 {
		t.Error("the account was deleted")
	}
}

func TestKeycloak(t *testing.T) {
	answer := http.StatusNoContent
	var deleted string
	mux := http.NewServeMux()
	mux.HandleFunc("POST /realms/solo/protocol/openid-connect/token", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("grant_type") != "client_credentials" || r.FormValue("client_id") != keycloakClient || r.FormValue("client_secret") != "right" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{"access_token":"service-token"}`))
	})
	mux.HandleFunc("DELETE /admin/realms/solo/users/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer service-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		deleted = r.PathValue("id")
		w.WriteHeader(answer)
	})
	web := httptest.NewServer(mux)
	defer web.Close()

	ctx := context.Background()
	for _, secret := range []string{"", "wrong"} {
		if _, err := newKeycloak(web.URL+"/realms/solo", secret).prepare(ctx); err == nil {
			t.Errorf("the secret %q was accepted", secret)
		}
	}
	remove, err := newKeycloak(web.URL+"/realms/solo", "right").prepare(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for code, ok := range map[int]bool{http.StatusNoContent: true, http.StatusNotFound: true, http.StatusForbidden: false, http.StatusInternalServerError: false} {
		answer = code
		if err = remove(ctx, "a/../b"); (err == nil) != ok {
			t.Errorf("%d: %v", code, err)
		}
		if deleted != "a/../b" {
			t.Errorf("deleted %q", deleted)
		}
	}
}
