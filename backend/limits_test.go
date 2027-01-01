package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestUserLimiter(t *testing.T) {
	l, now := newUserLimiter(requestsPerSecond, requestBurst), time.Now()
	for i := 0; i < requestBurst; i++ {
		if !l.allow("a", now) {
			t.Fatalf("request %d refused within the burst", i)
		}
	}
	if l.allow("a", now) {
		t.Error("request beyond the burst allowed")
	}
	if !l.allow("b", now) {
		t.Error("one user's requests limited another")
	}
	if !l.allow("a", now.Add(time.Second)) {
		t.Error("limit did not recover")
	}
	l.allow("b", now.Add(time.Hour))
	if len(l.users) != 1 {
		t.Errorf("idle users kept: %d", len(l.users))
	}
}

func TestCallLimits(t *testing.T) {
	l, now := newCallLimits(), time.Now()
	uploads := []string{pb.SoloBoard_PutSyncedCopy_FullMethodName, pb.SoloBoard_ReplaceDocument_FullMethodName, pb.SoloBoard_ShareLocalProject_FullMethodName}
	for i := 0; i < uploadBurst; i++ {
		if !l.allow("a", uploads[i%len(uploads)], now) {
			t.Fatalf("upload %d refused within the burst", i)
		}
	}
	for _, method := range uploads {
		if l.allow("a", method, now) {
			t.Errorf("%s allowed beyond the burst", method)
		}
	}
	if !l.allow("a", pb.SoloBoard_GetSyncedCopy_FullMethodName, now) {
		t.Error("uploads limited another call")
	}
	// Two devices that each send a change every two seconds, for ten minutes.
	for i := 1; i <= 600; i++ {
		if !l.allow("b", pb.SoloBoard_PutSyncedCopy_FullMethodName, now.Add(time.Duration(i)*time.Second)) {
			t.Fatalf("steady syncing refused after %d seconds", i)
		}
	}
}

func TestExhaustedSaysWhy(t *testing.T) {
	details := status.Convert(exhausted(reasonProjectLimit, "full")).Details()
	if len(details) != 1 {
		t.Fatalf("got %v", details)
	}
	if info, ok := details[0].(*errdetails.ErrorInfo); !ok || info.Reason != "PROJECT_LIMIT" || info.Domain != "soloboard" {
		t.Errorf("got %v", details[0])
	}
}

func TestInternalHidesDetails(t *testing.T) {
	err := internal(errors.New("relation secret_table does not exist"))
	if status.Code(err) != codes.Internal || strings.Contains(err.Error(), "secret_table") {
		t.Errorf("got %v", err)
	}
}

// Needs the same disposable database as TestSharing.
func TestQuotas(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = migrate(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	s, id := &server{db: db}, "quota-"+newID()
	ctx := context.WithValue(context.Background(), identityKey{}, identity{id: id})
	want := func(what string, err error, code codes.Code) {
		t.Helper()
		if status.Code(err) != code {
			t.Errorf("%s: got %v, want %v", what, err, code)
		}
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO accounts(id,key_id) VALUES($1,$2)`, id, testKey)
	exec(insertProject+`$1,'home','#7c79c9'`, id)
	create := func(size int) error {
		_, err := s.CreateTask(ctx, &pb.CreateTaskRequest{ProjectId: "home", Content: document(size), KeyId: testKey})
		return err
	}
	want("largest content", create(maxTaskContent), codes.OK)
	want("larger content", create(maxTaskContent+1), codes.ResourceExhausted)
	_, err = s.ShareLocalProject(ctx, emptyProject(strings.Repeat("x", maxProjectContent)))
	want("long names", err, codes.ResourceExhausted)

	exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id) SELECT $1||g,$1,'home','SBE1','todo' FROM generate_series(1,$2::int) g`, id, maxActiveTasks-1)
	want("task over the project limit", create(20), codes.ResourceExhausted)
	exec(`UPDATE tasks SET deleted_at=now() WHERE owner_id=$1`, id)
	want("task after deleting", create(20), codes.OK)
	exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,deleted_at) SELECT $1||'d'||g,$1,'home','SBE1','todo',now() FROM generate_series(1,$2::int) g`, id, maxTotalTasks)
	want("task over the total limit", create(20), codes.ResourceExhausted)

	exec(insertProject+`$1,'p'||g,'#000' FROM generate_series(1,$2::int) g`, id, maxActiveProjects)
	_, err = s.board(ctx, "x")
	want("project over the limit", err, codes.ResourceExhausted)
}

func TestProjectSize(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	p, err := f.board(ann, "Garden")
	f.must(err)
	create := func(size int) (*pb.Task, error) {
		return f.CreateTask(ann, &pb.CreateTaskRequest{ProjectId: p.Id, Content: document(size), KeyId: testKey})
	}
	update := func(task *pb.Task, size int) (*pb.Task, error) {
		return f.UpdateTask(ann, &pb.UpdateTaskRequest{TaskId: task.Id, Content: document(size), KeyId: testKey, Version: task.Version})
	}
	left := maxProjectTasksBytes
	for ; left > maxTaskContent; left -= maxTaskContent {
		_, err = create(maxTaskContent)
		f.must(err)
	}
	_, err = create(left + 1)
	f.wantReason("a task that does not fit", err, reasonTooLarge)
	last, err := create(left - 100)
	f.must(err)
	last, err = update(last, left)
	f.must(err)
	_, err = update(last, left+1)
	f.wantReason("an edit that does not fit", err, reasonTooLarge)
	if n := f.count(`SELECT sum(octet_length(content)) FROM tasks WHERE project_id=$1`, p.Id); n != maxProjectTasksBytes {
		t.Fatalf("%d bytes in a full project", n)
	}
	other, err := f.board(ann, "Kitchen")
	f.must(err)
	_, err = f.CreateTask(ann, &pb.CreateTaskRequest{ProjectId: other.Id, Content: document(100), KeyId: testKey})
	f.must(err)

	// One from before there was a limit.
	f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id) SELECT $1||g,$2,$1,convert_to('SBE1'||repeat('x',300000),'UTF8'),'todo' FROM generate_series(1,20) g`, p.Id, userID(ann))
	all, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: p.Id})
	f.must(err)
	if len(all.Tasks) < 20 {
		t.Errorf("%d tasks listed", len(all.Tasks))
	}
	last, err = update(last, left)
	f.must(err)
	last, err = update(last, left-1)
	f.must(err)
	_, err = update(last, left)
	f.wantReason("a longer text in a project that is too large", err, reasonTooLarge)
	_, err = f.MoveTask(ann, &pb.MoveTaskRequest{TaskId: last.Id, ColumnId: "done"})
	f.must(err)
	deleted, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: last.Id})
	f.must(err)
	_, err = f.UndoDeleteTask(ann, &pb.UndoDeleteRequest{UndoToken: deleted.UndoToken})
	f.must(err)
	_, err = f.StopSharing(ann, &pb.ProjectRequest{ProjectId: p.Id})
	f.must(err)
}
