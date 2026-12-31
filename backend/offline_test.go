package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

// fixture needs the same disposable database as TestSharing.
type fixture struct {
	*testing.T
	*server
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(12)
	if err = migrate(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	return fixture{t, &server{db: db, agents: newAgentRelay(), waiters: copyWaiters{wait: copyWait}}}
}

// testKey is the key id of the accounts that as creates.
const testKey = "0123456789abcdef"

func (f fixture) as(name string) context.Context {
	f.Helper()
	ctx := f.withoutKey(name)
	f.exec(`INSERT INTO accounts(id,key_id) VALUES($1,$2)`, userID(ctx), testKey)
	return ctx
}

func (f fixture) withoutKey(name string) context.Context {
	return context.WithValue(context.Background(), identityKey{}, identity{id: "test-" + name + newID(), name: name, email: name + "@example.test"})
}

func (f fixture) must(err error) {
	f.Helper()
	if err != nil {
		f.Fatal(err)
	}
}

func (f fixture) want(what string, err error, code codes.Code) {
	f.Helper()
	if status.Code(err) != code {
		f.Errorf("%s: got %v, want %v", what, err, code)
	}
}

func (f fixture) exec(query string, args ...any) {
	f.Helper()
	_, err := f.db.Exec(query, args...)
	f.must(err)
}

func (f fixture) count(query string, args ...any) (n int) {
	f.Helper()
	f.must(f.db.QueryRow(query, args...).Scan(&n))
	return n
}

func (f fixture) task(ctx context.Context, project, title string) *pb.Task {
	f.Helper()
	t, err := f.CreateTask(ctx, &pb.CreateTaskRequest{ProjectId: project, Content: sealedText(title), KeyId: testKey})
	f.must(err)
	return t
}

func (f fixture) listed(ctx context.Context) map[string]bool {
	f.Helper()
	out, err := f.GetHome(ctx, &emptypb.Empty{})
	f.must(err)
	ids := map[string]bool{}
	for _, p := range out.Projects {
		ids[p.Id] = true
	}
	return ids
}

// document has the size in bytes and starts like an encrypted one.
func document(size int) []byte {
	out := make([]byte, size)
	rand.Read(out)
	copy(out, sealedHeader)
	return out
}

// parallel runs n calls at once and returns their errors.
func parallel(n int, call func(i int) error) []error {
	errs := make([]error, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			<-start
			errs[i] = call(i)
		})
	}
	close(start)
	wg.Wait()
	return errs
}

// sync stores the next revision of the synced copy.
func (f fixture) sync(ctx context.Context, doc []byte) (*pb.PutSyncedCopyResponse, error) {
	f.Helper()
	now, err := f.GetSyncedCopy(ctx, &pb.GetSyncedCopyRequest{})
	f.must(err)
	return f.PutSyncedCopy(ctx, &pb.PutSyncedCopyRequest{CopyId: now.CopyId, BaseRevision: now.Revision, Document: doc, KeyId: testKey})
}

// waits is how many calls wait for a change of the synced copy.
func (f fixture) waits(ctx context.Context) int {
	f.waiters.mu.Lock()
	defer f.waiters.mu.Unlock()
	return len(f.waiters.accounts[userID(ctx)])
}

func TestAwaitSyncedCopy(t *testing.T) {
	f := newFixture(t)
	const none, unchanged, current = pb.SyncedCopyState_SYNCED_COPY_STATE_NONE, pb.SyncedCopyState_SYNCED_COPY_STATE_UNCHANGED, pb.SyncedCopyState_SYNCED_COPY_STATE_CURRENT
	const newKey = "fedcba9876543210"
	ann, bob := f.as("Ann"), f.as("Bob")
	saved, err := f.sync(ann, document(200))
	f.must(err)
	known := &pb.GetSyncedCopyRequest{CopyId: saved.CopyId, KnownRevision: saved.Revision}

	// What a device does not have yet is told at once, without the document.
	for what, req := range map[string]*pb.GetSyncedCopyRequest{"nothing known": {}, "older": {CopyId: saved.CopyId}, "another copy": {CopyId: "other", KnownRevision: saved.Revision}} {
		out, err := f.AwaitSyncedCopy(ann, req)
		f.must(err)
		if out.State != current || out.Revision != saved.Revision || out.CopyId != saved.CopyId || out.Document != nil {
			t.Errorf("%s: %v", what, out)
		}
	}
	if out, err := f.AwaitSyncedCopy(bob, known); err != nil || out.State != none {
		t.Errorf("without a copy: %v, %v", out, err)
	}
	_, err = f.AwaitSyncedCopy(ann, &pb.GetSyncedCopyRequest{CopyId: strings.Repeat("x", 2<<10)})
	f.want("a request that takes up memory", err, codes.InvalidArgument)

	// Everything that changes the copy or its key ends the wait.
	for _, step := range []struct {
		what   string
		change func() error
		state  pb.SyncedCopyState
		keyID  string
	}{
		{"an upload", func() error { _, err := f.sync(ann, document(200)); return err }, current, testKey},
		{"a new key", func() error {
			_, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{CurrentKeyId: testKey, KeyId: newKey})
			return err
		}, unchanged, testKey},
		{"the document under the new key", func() error {
			_, err := f.ReplaceDocument(ann, &pb.ReplaceDocumentRequest{PreviousKeyId: testKey, KeyId: newKey, Document: document(200)})
			return err
		}, unchanged, newKey},
		{"starting over", func() error {
			_, err := f.ResetEncryption(ann, &pb.ResetEncryptionRequest{CurrentKeyId: newKey, KeyId: testKey})
			return err
		}, none, ""},
		{"deleting the copy", func() error { _, err := f.DeleteSyncedCopy(ann, &emptypb.Empty{}); return err }, none, ""},
		{"deleting the account", func() error { return f.deleteStored(context.Background(), userID(ann)) }, none, ""},
	} {
		now, err := f.GetSyncedCopy(ann, &pb.GetSyncedCopyRequest{})
		f.must(err)
		if now.State == none {
			again, err := f.sync(ann, document(200))
			f.must(err)
			now.CopyId, now.Revision = again.CopyId, again.Revision
		}
		type result struct {
			out *pb.SyncedCopy
			err error
		}
		results := make(chan result, 2)
		for range 2 {
			go func() {
				out, err := f.AwaitSyncedCopy(ann, &pb.GetSyncedCopyRequest{CopyId: now.CopyId, KnownRevision: now.Revision})
				results <- result{out, err}
			}()
		}
		waitUntil(t, "both devices wait", func() bool { return f.waits(ann) == 2 })
		if _, err = f.sync(bob, document(50)); err != nil {
			t.Fatal(err)
		}
		if n := f.waits(ann); n != 2 {
			t.Errorf("%s: a change of another account ended a wait, %d left", step.what, n)
		}
		f.must(step.change())
		for range 2 {
			select {
			case got := <-results:
				if got.err != nil || got.out.State != step.state || got.out.KeyId != step.keyID {
					t.Errorf("%s: %v, %v", step.what, got.out, got.err)
				}
			case <-time.After(5 * time.Second):
				t.Fatalf("%s did not end the wait", step.what)
			}
		}
	}
	if n := f.waits(ann); n != 0 {
		t.Errorf("%d waits left", n)
	}
}

func TestAwaitSyncedCopyEnds(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	saved, err := f.sync(ann, document(200))
	f.must(err)
	known := &pb.GetSyncedCopyRequest{CopyId: saved.CopyId, KnownRevision: saved.Revision}

	ctx, cancel := context.WithCancel(ann)
	ended := make(chan error, maxTabsPerAddress)
	for range maxTabsPerAddress {
		go func() { _, err := f.AwaitSyncedCopy(ctx, known); ended <- err }()
	}
	waitUntil(t, "all wait", func() bool { return f.waits(ann) == maxTabsPerAddress })
	// Each looks once before it waits.
	time.Sleep(200 * time.Millisecond)
	if open := f.db.Stats().InUse; open != 0 {
		t.Errorf("waiting holds %d database connections", open)
	}
	_, err = f.AwaitSyncedCopy(ann, known)
	f.want("one wait too many", err, codes.ResourceExhausted)
	// Closing the tabs makes room again.
	cancel()
	for range maxTabsPerAddress {
		f.want("a closed tab", <-ended, codes.Canceled)
	}
	f.waiters.wait = 50 * time.Millisecond
	out, err := f.AwaitSyncedCopy(ann, known)
	if err != nil || out.State != pb.SyncedCopyState_SYNCED_COPY_STATE_UNCHANGED || out.KeyId != testKey {
		t.Errorf("without a change: %v, %v", out, err)
	}
	if f.agents.waiting != 0 || len(f.agents.addresses) != 0 || f.waits(ann) != 0 {
		t.Errorf("left behind: %d, %v", f.agents.waiting, f.agents.addresses)
	}
}

func TestWaitsLeaveRoomForOtherCalls(t *testing.T) {
	f := newFixture(t)
	const accounts = 200
	who := func(ctx context.Context, _ string) (context.Context, error) {
		sent, _ := metadata.FromIncomingContext(ctx)
		return context.WithValue(ctx, identityKey{}, identity{id: sent.Get("user")[0]}), nil
	}
	conn := pb.NewSoloBoardClient(serve(t, f.server, who))
	as := func(i int) context.Context {
		return metadata.AppendToOutgoingContext(context.Background(), "user", fmt.Sprintf("user-%d", i))
	}
	f.exec(`INSERT INTO users(id,email,name) SELECT 'user-'||i,'user-'||i,'' FROM generate_series(0,$1) i ON CONFLICT DO NOTHING`, accounts-1)
	f.exec(`INSERT INTO synced_copies(owner_id,copy_id,revision,document,key_id,updated_at) SELECT 'user-'||i,'copy',1,$2,$3,now() FROM generate_series(0,$1) i ON CONFLICT DO NOTHING`, accounts-1, document(200), testKey)
	const waits = accounts * maxTabsPerAddress
	if waits*usualAnswerBytes <= maxAnswerBytes {
		t.Fatal("too few to show anything")
	}
	waiting, stop := context.WithCancel(context.Background())
	defer stop()
	ended := make(chan error, waits)
	for i := range waits {
		go func() {
			ctx, cancel := context.WithCancel(as(i % accounts))
			defer cancel()
			context.AfterFunc(waiting, cancel)
			_, err := conn.AwaitSyncedCopy(ctx, &pb.GetSyncedCopyRequest{CopyId: "copy", KnownRevision: 1})
			ended <- err
		}()
	}
	waitUntil(t, "all wait", func() bool { f.agents.mu.Lock(); defer f.agents.mu.Unlock(); return f.agents.waiting == waits })
	started := time.Now()
	for i, err := range parallel(accounts, func(i int) error {
		_, err := conn.GetSyncedCopy(as(i), &pb.GetSyncedCopyRequest{CopyId: "copy", KnownRevision: 1})
		return err
	}) {
		if err != nil {
			t.Fatalf("account %d: %v", i, err)
		}
	}
	if took := time.Since(started); took > 3*time.Second {
		t.Errorf("other calls took %v", took)
	}
	if n := len(ended); n != 0 {
		t.Errorf("%d waits ended: %v", n, <-ended)
	}
	stop()
	for range waits {
		f.want("a closed tab", <-ended, codes.Canceled)
	}
	waitUntil(t, "nothing is left", func() bool { f.agents.mu.Lock(); defer f.agents.mu.Unlock(); return f.agents.waiting == 0 })

	// Agents still have places when no more browsers may wait for a copy.
	f.agents.waiting = maxCopyWaits
	_, err := f.AwaitSyncedCopy(f.as("Ann"), &pb.GetSyncedCopyRequest{})
	f.want("a wait over the limit", err, codes.ResourceExhausted)
	f.must(f.agents.enter("192.0.2.1", maxTabs))
}

func TestSyncedCopy(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	put := func(ctx context.Context, copyID string, base int64, doc []byte) (*pb.PutSyncedCopyResponse, error) {
		return f.PutSyncedCopy(ctx, &pb.PutSyncedCopyRequest{CopyId: copyID, BaseRevision: base, Document: doc, KeyId: testKey})
	}
	get := func(ctx context.Context, copyID string, known int64) *pb.SyncedCopy {
		t.Helper()
		out, err := f.GetSyncedCopy(ctx, &pb.GetSyncedCopyRequest{CopyId: copyID, KnownRevision: known})
		f.must(err)
		return out
	}
	const none, unchanged, current = pb.SyncedCopyState_SYNCED_COPY_STATE_NONE, pb.SyncedCopyState_SYNCED_COPY_STATE_UNCHANGED, pb.SyncedCopyState_SYNCED_COPY_STATE_CURRENT

	if got := get(ann, "", 0); got.State != none || got.CopyId != "" {
		t.Errorf("before creating: %v", got)
	}
	_, err := put(ann, "unknown", 0, document(30))
	f.want("a copy that never existed", err, codes.FailedPrecondition)
	for what, req := range map[string]*pb.PutSyncedCopyRequest{
		"empty document":   {KeyId: testKey},
		"plain document":   {KeyId: testKey, Document: []byte(`{"projects":[]}`)},
		"only compressed":  {KeyId: testKey, Document: []byte{0x1f, 0x8b, 0x08, 0, 0}},
		"header cut short": {KeyId: testKey, Document: sealedHeader[:3]},
		"no key id":        {Document: document(30)},
		"odd key id":       {KeyId: "0123456789ABCDEF", Document: document(30)},
	} {
		_, err = f.PutSyncedCopy(ann, req)
		f.want(what, err, codes.InvalidArgument)
	}
	_, err = put(ann, "", 0, document(maxDocumentBytes+1))
	f.want("too large", err, codes.ResourceExhausted)
	if got := get(ann, "", 0); got.State != none {
		t.Error("a refused document was stored")
	}

	one := document(100)
	created, err := put(ann, "", 0, one)
	f.must(err)
	_, err = put(ann, "", 0, document(30))
	f.want("create twice", err, codes.Aborted)
	if got := get(ann, "", 0); got.State != current || got.CopyId != created.CopyId || got.Revision != created.Revision || got.KeyId != testKey || !bytes.Equal(got.Document, one) {
		t.Errorf("new device: %v", got.State)
	}
	if got := get(ann, created.CopyId, created.Revision); got.State != unchanged || len(got.Document) != 0 || got.Revision != created.Revision {
		t.Errorf("known revision: %v", got)
	}
	if got := get(ann, "other", created.Revision); got.State != current || got.CopyId != created.CopyId || len(got.Document) == 0 {
		t.Errorf("known revision of another copy: %v", got.State)
	}

	two := document(120)
	next, err := put(ann, created.CopyId, created.Revision, two)
	f.must(err)
	if next.CopyId != created.CopyId || next.Revision <= created.Revision {
		t.Errorf("next revision: %v after %v", next, created)
	}
	_, err = put(ann, created.CopyId, created.Revision, document(30))
	f.want("outdated base", err, codes.Aborted)
	_, err = put(ann, created.CopyId, next.Revision+1, document(30))
	f.want("base from the future", err, codes.Aborted)
	// Another account.
	if got := get(bob, created.CopyId, 0); got.State != none {
		t.Errorf("another account sees %v", got.State)
	}
	_, err = put(bob, created.CopyId, next.Revision, document(30))
	f.want("other account writes", err, codes.FailedPrecondition)
	_, err = f.DeleteSyncedCopy(bob, &emptypb.Empty{})
	f.must(err)
	if got := get(ann, "", 0); !bytes.Equal(got.Document, two) {
		t.Error("another account changed the copy")
	}

	// Two devices at once: exactly one wins, every time.
	revision := next.Revision
	for range 10 {
		won, docs := -1, [][]byte{document(50), document(50), document(50), document(50)}
		for i, err := range parallel(len(docs), func(i int) error { _, err := put(ann, created.CopyId, revision, docs[i]); return err }) {
			if err == nil {
				if won >= 0 {
					t.Fatal("two writes with the same base were accepted")
				}
				won = i
			} else {
				f.want("losing write", err, codes.Aborted)
			}
		}
		if won < 0 {
			t.Fatal("no write was accepted")
		}
		got := get(ann, "", 0)
		if got.Revision != revision+1 || !bytes.Equal(got.Document, docs[won]) {
			t.Fatal("the stored copy is not the accepted one")
		}
		revision = got.Revision
	}

	// Deleting it stops the devices that follow it, also after a new one exists.
	_, err = f.DeleteSyncedCopy(ann, &emptypb.Empty{})
	f.must(err)
	if got := get(ann, created.CopyId, revision); got.State != none {
		t.Errorf("after deleting: %v", got.State)
	}
	_, err = put(ann, created.CopyId, revision, document(30))
	f.want("write to a deleted copy", err, codes.FailedPrecondition)
	created2 := 0
	for _, err := range parallel(4, func(int) error { _, err := put(ann, "", 0, document(30)); return err }) {
		if err == nil {
			created2++
		} else {
			f.want("parallel create", err, codes.Aborted)
		}
	}
	replaced := get(ann, created.CopyId, revision)
	if created2 != 1 || replaced.State != current || replaced.CopyId == created.CopyId {
		t.Errorf("%d copies created, device with the old id gets %v", created2, replaced.State)
	}
	_, err = put(ann, created.CopyId, replaced.Revision, document(30))
	f.want("write to a replaced copy", err, codes.FailedPrecondition)
}

func localProject() *pb.ShareLocalProjectRequest {
	req := emptyProject("Garden")
	req.Tasks = []*pb.LocalTask{
		{Content: sealedText("Dig"), ColumnId: "todo"},
		{Content: sealedText("Rest"), ColumnId: "done"},
		{Content: sealedText("Plant"), ColumnId: "todo"},
		{Content: sealedText("Rake"), ColumnId: "done"},
	}
	return req
}

func TestShareLocalProject(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	for what, change := range map[string]func(*pb.ShareLocalProjectRequest){
		"request id":     func(r *pb.ShareLocalProjectRequest) { r.RequestId = "" },
		"readable name":  func(r *pb.ShareLocalProjectRequest) { r.Content = []byte("Garden") },
		"key id":         func(r *pb.ShareLocalProjectRequest) { r.KeyId = "" },
		"encryption key": func(r *pb.ShareLocalProjectRequest) { r.AccountKeyId = "" },
		"readable key":   func(r *pb.ShareLocalProjectRequest) { r.OwnSealedKey = make([]byte, sealedKeyBytes) },
		"color":          func(r *pb.ShareLocalProjectRequest) { r.Color = "red" },
		"color suffix":   func(r *pb.ShareLocalProjectRequest) { r.Color = "#123456;" },
		"readable task":  func(r *pb.ShareLocalProjectRequest) { r.Tasks[2].Content = []byte("Plant") },
		"no columns":     func(r *pb.ShareLocalProjectRequest) { r.Columns = nil },
		"column":         func(r *pb.ShareLocalProjectRequest) { r.Tasks[2].ColumnId = "gone" },
	} {
		req := localProject()
		change(req)
		_, err := f.ShareLocalProject(ann, req)
		f.want(what, err, codes.InvalidArgument)
	}
	outdated := localProject()
	outdated.AccountKeyId = "fedcba9876543210"
	_, err := f.ShareLocalProject(ann, outdated)
	f.wantReason("an older encryption key", err, reasonWrongKey)
	_, err = f.ShareLocalProject(f.withoutKey("Kim"), localProject())
	f.wantReason("no encryption key", err, reasonWrongKey)
	many := localProject()
	many.Tasks = nil
	for range maxActiveTasks + 1 {
		many.Tasks = append(many.Tasks, &pb.LocalTask{Content: sealedText("t"), ColumnId: "todo"})
	}
	_, err = f.ShareLocalProject(ann, many)
	f.want("too many tasks", err, codes.ResourceExhausted)
	if n := f.count(`SELECT count(*) FROM projects WHERE owner_id=$1`, userID(ann)); n != 0 {
		t.Fatalf("%d projects after refused requests", n)
	}
	many.Tasks = many.Tasks[1:]
	full, err := f.ShareLocalProject(ann, many)
	f.must(err)
	if len(full.Tasks) != maxActiveTasks {
		t.Errorf("%d tasks in a full project", len(full.Tasks))
	}

	req := localProject()
	shared, err := f.ShareLocalProject(ann, req)
	f.must(err)
	p := shared.Project
	if plain(p.Content) != "Garden" || p.Version != 1 || p.KeyId != testKey || p.OwnKeyId != testKey || string(p.OwnSealedKey) != string(req.OwnSealedKey) || p.Color != "#12abEF" || !p.Owned || p.MemberCount != 0 || p.OwnerName != "Ann" || p.CreatedAt == "" {
		t.Errorf("project: %v", p)
	}
	var order []string
	for _, task := range shared.Tasks {
		order = append(order, fmt.Sprintf("%s %s.%d", plain(task.Content), task.ColumnId, task.Position))
		if task.ProjectId != p.Id || len(task.Id) != 32 || task.Version != 1 || task.CreatedByName != "Ann" {
			t.Errorf("task: %v", task)
		}
	}
	if got := strings.Join(order, ", "); got != "Dig todo.0, Plant todo.1, Rest done.0, Rake done.1" {
		t.Errorf("order: %s", got)
	}
	again, err := f.ShareLocalProject(ann, req)
	f.must(err)
	if !proto.Equal(shared, again) {
		t.Errorf("repeated: %v, want %v", again, shared)
	}
	other, err := f.ShareLocalProject(bob, req)
	f.must(err)
	if other.Project.Id == p.Id || f.listed(bob)[p.Id] {
		t.Error("the same request id reached another account's project")
	}

	req = localProject()
	ids := make([]string, 8)
	for _, err := range parallel(len(ids), func(i int) error {
		out, err := f.ShareLocalProject(ann, req)
		ids[i] = out.GetProject().GetId()
		return err
	}) {
		f.must(err)
	}
	for _, id := range ids {
		if id != ids[0] {
			t.Fatalf("parallel repeats made several projects: %v", ids)
		}
	}
	if n := f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1 AND project_id=$2`, userID(ann), ids[0]); n != 4 {
		t.Errorf("%d tasks after parallel repeats", n)
	}
	_, err = f.DeleteProject(ann, &pb.ProjectRequest{ProjectId: ids[0]})
	f.must(err)
	_, err = f.ShareLocalProject(ann, req)
	f.want("repeat after deleting", err, codes.FailedPrecondition)

	// The project limit, also for parallel requests.
	f.exec(insertProject+`$1,'p'||g,'#000000' FROM generate_series(1,$2::int) g`, userID(bob), maxActiveProjects-3)
	parallel(6, func(i int) error {
		if i%2 == 0 {
			_, err := f.board(bob, "x")
			return err
		}
		_, err := f.ShareLocalProject(bob, localProject())
		return err
	})
	if n := f.count(`SELECT count(*) FROM projects WHERE owner_id=$1`, userID(bob)); n != maxActiveProjects {
		t.Errorf("%d active projects", n)
	}
	_, err = f.StopSharing(bob, &pb.ProjectRequest{ProjectId: other.Project.Id})
	f.must(err)
	replacement, err := f.ShareLocalProject(bob, localProject())
	f.must(err) // moved projects do not count
	f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,deleted_at) SELECT $1||'d'||g,$1,$2,'SBE1','todo',now() FROM generate_series(1,$3::int) g`, userID(bob), replacement.Project.Id, maxTotalTasks)
	f.exec(`UPDATE projects SET deleted_at=now() WHERE owner_id=$1 AND id='p1'`, userID(bob))
	_, err = f.ShareLocalProject(bob, localProject())
	f.want("total tasks", err, codes.ResourceExhausted)
}

func TestStopSharing(t *testing.T) {
	f := newFixture(t)
	owner, friend, stranger := f.as("Olga"), f.as("Femi"), f.as("Sam")
	shared, err := f.ShareLocalProject(owner, localProject())
	f.must(err)
	id := shared.Project.Id
	invite, err := f.CreateInvite(owner, inviteFor(friend, id))
	f.must(err)
	_, err = f.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: invite.Token})
	f.must(err)
	theirs := f.task(friend, id, "From Femi")
	gone := f.task(friend, id, "Deleted")
	undo, err := f.DeleteTask(friend, &pb.TaskRequest{TaskId: gone.Id})
	f.must(err)
	pending, err := f.CreateInvite(owner, inviteFor(stranger, id))
	f.must(err)

	_, err = f.StopSharing(friend, &pb.ProjectRequest{ProjectId: id})
	f.want("member stops sharing", err, codes.NotFound)
	_, err = f.StopSharing(stranger, &pb.ProjectRequest{ProjectId: id})
	f.want("stranger stops sharing", err, codes.NotFound)
	back, err := f.StopSharing(owner, &pb.ProjectRequest{ProjectId: id})
	f.must(err)
	if len(back.Tasks) != 5 || plain(back.Project.Content) != "Garden" || back.Project.MemberCount != 0 || back.Tasks[2].Id != theirs.Id {
		t.Errorf("returned: %v", back)
	}
	for _, who := range []context.Context{owner, friend, stranger} {
		name := caller(who).name
		if f.listed(who)[id] {
			t.Errorf("%s still sees the project", name)
		}
		home, err := f.GetHome(who, &emptypb.Empty{})
		f.must(err)
		if len(home.OpenTasks) != 0 {
			t.Errorf("%s still sees tasks", name)
		}
		for what, call := range map[string]func() error{
			"list tasks": func() error { _, err := f.ListTasks(who, &pb.ListTasksRequest{ProjectId: id}); return err },
			"create task": func() error {
				_, err := f.CreateTask(who, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("x"), KeyId: testKey})
				return err
			},
			"update task": func() error {
				_, err := f.UpdateTask(who, &pb.UpdateTaskRequest{TaskId: theirs.Id, Content: sealedText("x"), ColumnId: "todo", Version: 1, KeyId: testKey})
				return err
			},
			"move task": func() error {
				_, err := f.MoveTask(who, &pb.MoveTaskRequest{TaskId: theirs.Id, ColumnId: "progress"})
				return err
			},
			"place": func() error {
				_, err := f.PlaceTask(who, &pb.PlaceTaskRequest{TaskId: theirs.Id, ColumnId: "progress"})
				return err
			},
			"columns": func() error {
				_, err := f.UpdateColumns(who, &pb.UpdateColumnsRequest{ProjectId: id, Version: 1, Columns: boardColumns(), Content: sealedText("x"), KeyId: testKey})
				return err
			},
			"delete task": func() error { _, err := f.DeleteTask(who, &pb.TaskRequest{TaskId: theirs.Id}); return err },
			"undo": func() error {
				_, err := f.UndoDeleteTask(who, &pb.UndoDeleteRequest{UndoToken: undo.UndoToken})
				return err
			},
			"undo project": func() error {
				_, err := f.UndoDeleteProject(who, &pb.UndoDeleteRequest{UndoToken: undo.UndoToken})
				return err
			},
			"members": func() error { _, err := f.ListMembers(who, &pb.ProjectRequest{ProjectId: id}); return err },
			"remove": func() error {
				_, err := f.RemoveMember(who, &pb.RemoveMemberRequest{ProjectId: id, UserId: userID(friend)})
				return err
			},
			"invite":       func() error { _, err := f.CreateInvite(who, inviteFor(stranger, id)); return err },
			"invites":      func() error { _, err := f.ListInvites(who, &pb.ProjectRequest{ProjectId: id}); return err },
			"used link":    func() error { _, err := f.AcceptInvite(who, &pb.AcceptInviteRequest{Token: invite.Token}); return err },
			"pending link": func() error { _, err := f.AcceptInvite(who, &pb.AcceptInviteRequest{Token: pending.Token}); return err },
			"rename": func() error {
				_, err := f.RenameProject(who, &pb.RenameProjectRequest{ProjectId: id, Content: sealedText("x"), Version: 1, KeyId: testKey})
				return err
			},
			"delete": func() error { _, err := f.DeleteProject(who, &pb.ProjectRequest{ProjectId: id}); return err },
		} {
			f.want(name+": "+what, call(), codes.NotFound)
		}
	}
	_, err = f.StopSharing(friend, &pb.ProjectRequest{ProjectId: id})
	f.want("former member", err, codes.NotFound)
	again, err := f.StopSharing(owner, &pb.ProjectRequest{ProjectId: id})
	f.must(err)
	if !proto.Equal(back, again) {
		t.Errorf("repeated: %v, want %v", again, back)
	}

	// Writes that race with it are either in the returned content or refused.
	shared, err = f.ShareLocalProject(owner, localProject())
	f.must(err)
	req := &pb.ProjectRequest{ProjectId: shared.Project.Id}
	var once sync.Once
	errs := parallel(12, func(i int) error {
		if i == 6 {
			out, err := f.StopSharing(owner, req)
			once.Do(func() { back = out })
			return err
		}
		_, err := f.CreateTask(owner, &pb.CreateTaskRequest{ProjectId: req.ProjectId, Content: sealedText("x"), KeyId: testKey})
		return err
	})
	f.must(errs[6])
	saved := 0
	for _, err := range errs {
		if err == nil {
			saved++
		}
	}
	if len(back.Tasks) != 4+saved-1 {
		t.Errorf("%d tasks returned, %d writes confirmed", len(back.Tasks), saved-1)
	}
}

func TestForgetStoppedProject(t *testing.T) {
	f := newFixture(t)
	owner, friend := f.as("Olga"), f.as("Femi")
	req := localProject()
	shared, err := f.ShareLocalProject(owner, req)
	f.must(err)
	project := &pb.ProjectRequest{ProjectId: shared.Project.Id}
	f.member(owner, project.ProjectId, friend)
	forget := func(who context.Context) {
		f.Helper()
		_, err := f.ForgetStoppedProject(who, project)
		f.must(err)
	}
	tasks := func() int {
		return f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1 AND project_id=$2`, userID(owner), project.ProjectId)
	}

	// Nothing happens to a project that is still shared.
	forget(owner)
	if !f.listed(friend)[project.ProjectId] || tasks() != len(shared.Tasks) {
		t.Fatal("a shared project was deleted")
	}
	_, err = f.StopSharing(owner, project)
	f.must(err)
	// Nor for anybody but the owner.
	forget(friend)
	_, err = f.StopSharing(owner, project)
	f.must(err)

	for range 2 {
		forget(owner)
		if n := tasks(); n != 0 {
			t.Errorf("%d tasks left", n)
		}
		if n := f.count(`SELECT count(*) FROM projects WHERE owner_id=$1 AND id=$2 AND content=''`, userID(owner), project.ProjectId); n != 1 {
			t.Error("the content was kept, or the row is gone")
		}
	}
	_, err = f.StopSharing(owner, project)
	f.want("asking again", err, codes.NotFound)
	_, err = f.ShareLocalProject(owner, req)
	f.want("repeating the request that shared it", err, codes.FailedPrecondition)
}

// Copies from before browsers said that they saved a project go once.
func TestMigrateStoppedProjects(t *testing.T) {
	f := newFixture(t)
	owner := f.as("Olga")
	stopped, err := f.ShareLocalProject(owner, localProject())
	f.must(err)
	shared, err := f.ShareLocalProject(owner, localProject())
	f.must(err)
	_, err = f.StopSharing(owner, &pb.ProjectRequest{ProjectId: stopped.Project.Id})
	f.must(err)
	f.exec(`DELETE FROM schema_migrations WHERE name='migrations/016_forget_stopped_projects.sql'`)
	f.must(migrate(context.Background(), f.db))

	tasks := func(id string) int {
		return f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1 AND project_id=$2`, userID(owner), id)
	}
	if n := tasks(stopped.Project.Id); n != 0 {
		t.Errorf("%d tasks of the stopped project left", n)
	}
	if n := f.count(`SELECT count(*) FROM projects WHERE owner_id=$1 AND id=$2 AND content='' AND deleted_at IS NOT NULL AND NOT stopped_sharing`, userID(owner), stopped.Project.Id); n != 1 {
		t.Error("the content of the stopped project was kept, or the row is gone")
	}
	if !f.listed(owner)[shared.Project.Id] || tasks(shared.Project.Id) != len(shared.Tasks) {
		t.Error("a shared project was changed")
	}
}

func TestStoppedProjectsDoNotCount(t *testing.T) {
	f := newFixture(t)
	ctx := f.as("Olga")
	share := func() (*pb.ProjectWithTasks, error) { return f.ShareLocalProject(ctx, localProject()) }
	stop := func(id string) (*pb.ProjectWithTasks, error) {
		return f.StopSharing(ctx, &pb.ProjectRequest{ProjectId: id})
	}
	fill := func(prefix, project string, tasks int) {
		f.Helper()
		f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,deleted_at) SELECT $1||$2||g,$1,$3,'SBE1','todo',now() FROM generate_series(1,$4::int) g`, userID(ctx), prefix, project, tasks)
	}
	first, err := share()
	f.must(err)
	_, err = stop(first.Project.Id)
	f.must(err)
	fill("a", first.Project.Id, maxTotalTasks-10)

	// Neither the stopped project's tasks nor moved ones use up the total.
	f.exec(insertProject+`$1,'m'||g,'#000' FROM generate_series(1,$2::int) g`, userID(ctx), maxTotalProjects)
	f.exec(`UPDATE projects SET moved_at=now() WHERE owner_id=$1 AND id LIKE 'm%'`, userID(ctx))
	fill("b", "m1", maxTotalTasks)
	second, err := share()
	f.must(err)
	f.task(ctx, second.Project.Id, "x")
	_, err = f.board(ctx, "x")
	f.must(err)

	// Sharing and stopping in turns is bounded all the same, but never traps a project online.
	fill("c", first.Project.Id, 10)
	_, err = share()
	f.want("too much stopped", err, codes.ResourceExhausted)
	_, err = stop(second.Project.Id)
	f.must(err)

	// However old it is, the content stays until the browser says that it has it.
	f.exec(`UPDATE projects SET moved_at=now()-interval '1 year' WHERE owner_id=$1 AND id=$2`, userID(ctx), first.Project.Id)
	f.must(f.purgeDeleted(ctx))
	again, err := stop(first.Project.Id)
	f.must(err)
	if len(again.Tasks) != len(first.Tasks) {
		t.Errorf("%d tasks came back", len(again.Tasks))
	}
	_, err = share()
	f.want("still kept", err, codes.ResourceExhausted)
	_, err = f.ForgetStoppedProject(ctx, &pb.ProjectRequest{ProjectId: first.Project.Id})
	f.must(err)
	_, err = share()
	f.must(err)
	_, err = stop(second.Project.Id)
	f.must(err)
}

func TestEncryptionKey(t *testing.T) {
	f := newFixture(t)
	const laptop, phone = "1111111111111111", "2222222222222222"
	ann, bob := f.withoutKey("Ann"), f.as("Bob")
	key := func(ctx context.Context) string {
		t.Helper()
		out, err := f.GetEncryption(ctx, &emptypb.Empty{})
		f.must(err)
		return out.KeyId
	}
	set := func(id string) string {
		t.Helper()
		out, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{KeyId: id})
		f.must(err)
		return out.KeyId
	}
	reset := func(from, to string) string {
		t.Helper()
		out, err := f.ResetEncryption(ann, &pb.ResetEncryptionRequest{CurrentKeyId: from, KeyId: to})
		f.must(err)
		return out.KeyId
	}
	sync := func(id, copyID string) (*pb.PutSyncedCopyResponse, error) {
		return f.PutSyncedCopy(ann, &pb.PutSyncedCopyRequest{CopyId: copyID, Document: document(30), KeyId: id})
	}
	wantWrongKey := func(what string, err error) {
		t.Helper()
		f.want(what, err, codes.FailedPrecondition)
		if details := status.Convert(err).Details(); len(details) != 1 || details[0].(*errdetails.ErrorInfo).Reason != reasonWrongKey {
			t.Errorf("%s says %v", what, details)
		}
	}

	if got := key(ann); got != "" {
		t.Errorf("a new account has the key %q", got)
	}
	_, err := sync(laptop, "")
	wantWrongKey("sync without a key", err)
	for _, id := range []string{"", "1111", strings.Repeat("g", 16), laptop + "\n"} {
		_, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{KeyId: id})
		f.want("set "+id, err, codes.InvalidArgument)
		_, err = f.ResetEncryption(ann, &pb.ResetEncryptionRequest{CurrentKeyId: laptop, KeyId: id})
		f.want("reset to "+id, err, codes.InvalidArgument)
		_, err = f.ResetEncryption(ann, &pb.ResetEncryptionRequest{CurrentKeyId: id, KeyId: laptop})
		f.want("reset from "+id, err, codes.InvalidArgument)
	}
	if got := reset(laptop, phone); got != "" {
		t.Errorf("starting over without a key registered %q", got)
	}

	// Two devices at once end with one key, and both learn which.
	answers := make([]string, 8)
	for _, err := range parallel(len(answers), func(i int) error {
		out, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{KeyId: strings.Repeat(fmt.Sprint(i), 16)})
		answers[i] = out.GetKeyId()
		return err
	}) {
		f.must(err)
	}
	for _, got := range answers {
		if got != key(ann) {
			t.Errorf("answered %q, the account has %q", got, key(ann))
		}
	}
	reset(key(ann), laptop)
	if got := set(phone); got != laptop || key(ann) != laptop {
		t.Errorf("a second key was answered with %q", got)
	}

	copied, err := sync(laptop, "")
	f.must(err)
	_, err = sync(phone, copied.CopyId)
	wantWrongKey("sync with another key", err)
	_, err = f.sync(bob, document(30))
	f.must(err)

	copies := func(who context.Context) int {
		t.Helper()
		return f.count(`SELECT count(*) FROM synced_copies WHERE owner_id=$1`, userID(who))
	}
	// Starting over needs the key id that the account has now.
	if got := reset(phone, "3333333333333333"); got != laptop || copies(ann) != 1 {
		t.Errorf("an outdated device started over: %q", got)
	}
	if got := reset(laptop, phone); got != phone || key(ann) != phone || copies(ann) != 0 {
		t.Errorf("after starting over: %q, %d copies", got, copies(ann))
	}
	if out, err := f.GetSyncedCopy(ann, &pb.GetSyncedCopyRequest{}); err != nil || out.State != pb.SyncedCopyState_SYNCED_COPY_STATE_NONE {
		t.Errorf("synced copy after starting over: %v, %v", out, err)
	}
	_, err = sync(laptop, copied.CopyId)
	wantWrongKey("a device with the old key", err)
	// Its answer may get lost, so repeating it is harmless.
	_, err = sync(phone, "")
	f.must(err)
	if got := reset(laptop, phone); got != phone || copies(ann) != 1 {
		t.Errorf("repeating it: %q, %d copies", got, copies(ann))
	}
	if key(bob) != testKey || copies(bob) != 1 {
		t.Error("another account changed")
	}
}

func TestChangingTheKey(t *testing.T) {
	f := newFixture(t)
	const second, third = "2222222222222222", "3333333333333333"
	ann, bob := f.as("Ann"), f.as("Bob")
	for _, who := range []context.Context{ann, bob} {
		_, err := f.sync(who, document(30))
		f.must(err)
	}
	change := func(from, to string) *pb.Encryption {
		t.Helper()
		out, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{CurrentKeyId: from, KeyId: to})
		f.must(err)
		return out
	}
	replace := func(from, to string, doc []byte) error {
		_, err := f.ReplaceDocument(ann, &pb.ReplaceDocumentRequest{PreviousKeyId: from, KeyId: to, Document: doc})
		return err
	}
	current := func() *pb.SyncedCopy {
		t.Helper()
		out, err := f.GetSyncedCopy(ann, &pb.GetSyncedCopyRequest{})
		f.must(err)
		return out
	}

	copied := current()
	_, err := f.SetEncryptionKey(ann, &pb.EncryptionKeyRequest{CurrentKeyId: "1", KeyId: second})
	f.want("a malformed current key", err, codes.InvalidArgument)
	if out := change(third, second); out.KeyId != testKey || out.SyncedCopyOutdated {
		t.Errorf("a device with an outdated key changed it: %v", out)
	}
	if out := change(testKey, second); out.KeyId != second || !out.SyncedCopyOutdated {
		t.Errorf("changing the key: %v", out)
	}
	if out := change(testKey, second); out.KeyId != second {
		t.Errorf("repeating it: %v", out)
	}
	sealed := append(bytes.Clone(sealedHeader), "encrypted again"...)
	f.want("under the old key", replace(testKey, testKey, sealed), codes.FailedPrecondition)
	f.want("not encrypted", replace(testKey, second, []byte("{}")), codes.InvalidArgument)
	f.want("larger", replace(testKey, second, document(31)), codes.InvalidArgument)
	f.want("too large", replace(testKey, second, document(maxDocumentBytes+1)), codes.ResourceExhausted)
	// It is not encrypted with this one, so there is nothing to replace.
	f.must(replace(third, second, sealed))
	if got := current(); got.KeyId != testKey || !bytes.Equal(got.Document, copied.Document) {
		t.Errorf("the synced copy changed: %v", got)
	}

	f.must(replace(testKey, second, sealed))
	if got := current(); got.CopyId != copied.CopyId || got.Revision != copied.Revision || got.KeyId != second || !bytes.Equal(got.Document, sealed) {
		t.Errorf("replaced synced copy: %v", got)
	}
	if out, err := f.GetEncryption(ann, &emptypb.Empty{}); err != nil || out.SyncedCopyOutdated {
		t.Errorf("afterwards: %v, %v", out, err)
	}
	// A newer upload is never replaced by what was there before.
	newer := document(20)
	_, err = f.PutSyncedCopy(ann, &pb.PutSyncedCopyRequest{CopyId: copied.CopyId, BaseRevision: copied.Revision, Document: newer, KeyId: second})
	f.must(err)
	f.must(replace(testKey, second, sealed))
	if got := current(); got.Revision != copied.Revision+1 || !bytes.Equal(got.Document, newer) {
		t.Errorf("an old document replaced a newer one: %v", got)
	}
	if other, err := f.GetEncryption(bob, &emptypb.Empty{}); err != nil || other.KeyId != testKey {
		t.Errorf("another account changed: %v, %v", other, err)
	}
}

func TestSigningOutOtherDevices(t *testing.T) {
	f := newFixture(t)
	verifier, sign := testSigner(t)
	conn := serve(t, f.server, refuseSignedOut(f.db, tokenAuthenticator(verifier, testIssuer)))
	client := pb.NewSoloBoardClient(conn)
	ann, bob := "ann"+newID(), "bob"+newID()
	from := func(user, session string, signedIn time.Time) context.Context {
		claims := map[string]any{"sub": user, "auth_time": signedIn.Unix()}
		if session != "" {
			claims["sid"] = session
		}
		return metadata.AppendToOutgoingContext(context.Background(), "authorization", "Bearer "+sign(claims))
	}
	allowed := func(what string, ctx context.Context, want bool) {
		t.Helper()
		_, err := client.ListProjects(ctx, &emptypb.Empty{})
		if want {
			if err != nil {
				t.Errorf("%s: %v", what, err)
			}
			return
		}
		f.want(what, err, codes.Unauthenticated)
		if details := status.Convert(err).Details(); len(details) != 1 || details[0].(*errdetails.ErrorInfo).Reason != reasonSignedOut {
			t.Errorf("%s says %v", what, details)
		}
	}
	change := func(ctx context.Context, current, next string, signOut bool) error {
		_, err := client.SetEncryptionKey(ctx, &pb.EncryptionKeyRequest{CurrentKeyId: current, KeyId: next, SignOutOthers: signOut})
		return err
	}
	hourAgo, later := time.Now().Add(-time.Hour), time.Now().Add(time.Minute)
	laptop, phone := from(ann, "laptop", hourAgo), from(ann, "phone", hourAgo)
	const first, second, third, fourth = "1111111111111111", "2222222222222222", "3333333333333333", "4444444444444444"
	f.must(change(laptop, "", first, false))
	f.must(change(laptop, first, second, false))
	allowed("phone, when nobody was signed out", phone, true)

	f.want("a sign-in without a session", change(from(ann, "", hourAgo), second, third, true), codes.InvalidArgument)
	// Refused as well: it does not have the account's key.
	f.must(change(phone, first, third, true))
	allowed("laptop, after a change that did not happen", laptop, true)

	f.must(change(laptop, second, third, true))
	allowed("laptop", laptop, true)
	allowed("phone", phone, false)
	allowed("a token that says little", from(ann, "", time.Time{}), false)
	allowed("phone, signed in again", from(ann, "phone", later), true)
	allowed("another account", from(bob, "phone", hourAgo), true)

	// Repeated because the answer got lost, now with the wish to sign out others.
	tablet := from(ann, "tablet", later)
	f.exec(`UPDATE accounts SET signed_out_at=NULL,kept_session='' WHERE id=$1`, ann)
	f.must(change(laptop, second, third, false))
	allowed("phone, after a repeat that signs nobody out", phone, true)
	f.must(change(laptop, second, third, true))
	allowed("phone, after a repeat that signs others out", phone, false)
	allowed("tablet, signed in after that", tablet, true)

	// The device that was kept can be signed out later.
	f.exec(`UPDATE accounts SET signed_out_at=signed_out_at-interval '1 minute' WHERE id=$1`, ann)
	f.must(change(from(ann, "phone", time.Now().Add(-time.Second)), third, fourth, true))
	allowed("laptop, signed out from the phone", laptop, false)
}

// Calls the service the way main serves it, with messages at the size limits.
func TestLargeMessages(t *testing.T) {
	f := newFixture(t)
	ctx := f.as("Big")
	conn := serve(t, f.server, func(c context.Context, _ string) (context.Context, error) {
		return context.WithValue(c, identityKey{}, caller(ctx)), nil
	})
	client := pb.NewSoloBoardClient(conn)

	doc := document(maxDocumentBytes)
	_, err := client.PutSyncedCopy(context.Background(), &pb.PutSyncedCopyRequest{Document: doc, KeyId: testKey})
	f.must(err)
	got, err := client.GetSyncedCopy(context.Background(), &pb.GetSyncedCopyRequest{})
	f.must(err)
	if !bytes.Equal(got.Document, doc) {
		t.Error("the largest document came back different")
	}
	_, err = client.PutSyncedCopy(context.Background(), &pb.PutSyncedCopyRequest{Document: document(maxRequestBytes), KeyId: testKey})
	f.want("over the message limit", err, codes.ResourceExhausted)
}

// Applies the migrations from 005 on to a database as the previous version left it.
func TestMigrateExistingData(t *testing.T) {
	f := newFixture(t)
	name := "upgrade_" + newID()
	f.exec(`CREATE DATABASE ` + name)
	defer f.exec(`DROP DATABASE ` + name + ` WITH (FORCE)`)
	dsn, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	f.must(err)
	dsn.Path = "/" + name
	db, err := sql.Open("pgx", dsn.String())
	f.must(err)
	defer db.Close()
	old := fixture{t, &server{db: db}}
	old.exec(`CREATE TABLE schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`)
	apply := func(files ...string) {
		t.Helper()
		for _, file := range files {
			content, err := migrationFS.ReadFile("migrations/" + file + ".sql")
			f.must(err)
			old.exec(string(content))
			old.exec(`INSERT INTO schema_migrations(name) VALUES($1)`, "migrations/"+file+".sql")
		}
	}
	apply("001_init", "002_user_workspaces", "003_task_subtasks", "004_project_sharing")
	ann, bob := f.as("Ann"), f.as("Bob")
	old.exec(`INSERT INTO projects(owner_id,id,name,color) VALUES($1,'workspace','Workspace','#7c79c9'),($1,'home','Home','#62a786'),($1,'team','Team','#62a786')`, userID(ann))
	old.exec(`INSERT INTO project_members(owner_id,project_id,user_id) VALUES($1,'team',$2)`, userID(ann), userID(bob))
	old.exec(`INSERT INTO tasks(id,owner_id,project_id,title) VALUES('t1',$1,'workspace','One'),('t2',$1,'home','Two'),('t3',$1,'team','Three')`, userID(ann))
	old.exec(`UPDATE tasks SET status=4,deleted_at=now() WHERE id='t1'`)
	old.exec(`INSERT INTO tasks(id,owner_id,project_id,title,status) SELECT 's'||g,$1,'team','Status '||g,g FROM generate_series(1,4) g`, userID(ann))
	old.exec(`INSERT INTO tasks(id,owner_id,project_id,title) VALUES('t4',$1,'workspace','Four')`, userID(ann))
	apply("005_offline_first", "006_custom_columns")
	if n := old.count(`SELECT count(*) FROM tasks WHERE (id,column_id) IN (('t1','done'),('t2','todo'),('t3','todo'),('t4','todo'),('s1','todo'),('s2','progress'),('s3','waiting'),('s4','done'))`); n != 8 {
		t.Errorf("%d of 8 tasks are in the right column", n)
	}

	// Only what a browser owns goes when encryption begins.
	project := func(id, more string) {
		t.Helper()
		old.exec(`INSERT INTO projects(owner_id,id,name,color) VALUES($1,$2,$2,'#62a786')`, userID(ann), id)
		old.exec(`UPDATE projects SET `+more+` WHERE owner_id=$1 AND id=$2`, userID(ann), id)
		old.exec(`INSERT INTO tasks(id,owner_id,project_id,title,column_id) VALUES('in '||$2::text,$1,$2,'Task','todo')`, userID(ann), id)
	}
	project("moved", `moved_at=now()`)
	project("moved once shared", `moved_at=now(),share_request_id='r1'`)
	project("stopped", `moved_at=now(),stopped_sharing=true`)
	project("from a browser", `share_request_id='r2'`)
	project("invited", `name='Invited'`)
	project("invited long ago", `name='Invited'`)
	old.exec(`INSERT INTO project_invites(token_hash,owner_id,project_id,expires_at) VALUES('a',$1,'invited',now()+interval '1 day'),('b',$1,'invited long ago',now()-interval '1 day')`, userID(ann))
	old.exec(`INSERT INTO accounts(id,moved_at,moved_snapshot) VALUES($1,now(),'x')`, userID(ann))
	old.exec(`INSERT INTO backups(id,owner_id,device_id,device_label,day,updated_at,project_count,task_count,document) VALUES('b',$1,'d','',current_date,now(),1,1,'x')`, userID(ann))
	old.exec(`INSERT INTO synced_copies(owner_id,copy_id,revision,updated_at,document) VALUES($1,'c',1,now(),'x')`, userID(ann))
	apply("007_encryption", "008_key_change", "009_backups_of_synced_copy", "010_positions_and_deleted_rows")
	if n := old.count(`SELECT count(*) FROM projects`); n != 4 {
		t.Errorf("%d projects left, want 4", n)
	}
	if n := old.count(`SELECT count(*) FROM tasks`); n != 8 {
		t.Errorf("%d tasks left, want 8", n)
	}
	if n := old.count(`SELECT (SELECT count(*) FROM backups)+(SELECT count(*) FROM synced_copies)`); n != 0 {
		t.Errorf("%d documents that anyone could read are left", n)
	}
	if got, err := old.GetEncryption(ann, &emptypb.Empty{}); err != nil || got.KeyId != "" {
		t.Errorf("key after migrating: %v, %v", got, err)
	}
	if n := old.count(`SELECT count(*) FROM tasks WHERE project_id='stopped'`); n != 1 {
		t.Errorf("%d tasks of a project that stopped being shared are left", n)
	}

	// Shared projects start over when their encryption begins.
	for range 2 {
		f.must(migrate(context.Background(), db))
	}
	if n := old.count(`SELECT (SELECT count(*) FROM projects)+(SELECT count(*) FROM tasks)+(SELECT count(*) FROM project_members)+(SELECT count(*) FROM project_invites)`); n != 0 {
		t.Errorf("%d rows of readable projects are left", n)
	}
	if got := old.listed(ann); len(got) != 0 {
		t.Errorf("listed after migrating: %v", got)
	}
}
