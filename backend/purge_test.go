package main

import (
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
)

func TestDeletedRowsAreRemoved(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	project := func(name string) string {
		t.Helper()
		p, err := f.board(ann, name)
		f.must(err)
		return p.Id
	}
	purge := func() { t.Helper(); f.must(f.purgeDeleted(ann)) }
	// longAgo moves the deletions of ann into the past.
	longAgo := func(interval string) {
		t.Helper()
		for _, table := range []string{"tasks", "projects"} {
			f.exec(`UPDATE `+table+` SET deleted_at=deleted_at-$2::interval WHERE owner_id=$1 AND deleted_at IS NOT NULL`, userID(ann), interval)
		}
	}
	tasks := func(project string) int {
		return f.count(`SELECT count(*) FROM tasks WHERE owner_id=$1 AND project_id=$2`, userID(ann), project)
	}
	projects := func(id string) int {
		return f.count(`SELECT count(*) FROM projects WHERE owner_id=$1 AND id=$2`, userID(ann), id)
	}

	kept, deleted := project("Kept"), project("Deleted soon")
	f.member(ann, kept, bob)
	f.task(ann, kept, "Stays")
	// A member uses up the total of the owner.
	f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,deleted_at) SELECT $1||'full'||g,$1,$2,'SBE1','todo',now() FROM generate_series(1,$3::int) g`, userID(ann), kept, maxTotalTasks)
	_, err := f.CreateTask(bob, &pb.CreateTaskRequest{ProjectId: kept, Content: sealedText("x"), KeyId: testKey})
	f.want("over the total", err, codes.ResourceExhausted)
	longAgo("2 minutes")
	purge()
	if n := tasks(kept); n != 1 {
		t.Errorf("%d tasks left, want 1", n)
	}
	f.task(bob, kept, "Fits again")

	// Undo works until then.
	f.task(ann, deleted, "Inside")
	undo, err := f.DeleteProject(ann, &pb.ProjectRequest{ProjectId: deleted})
	f.must(err)
	purge()
	_, err = f.UndoDeleteProject(ann, &pb.UndoDeleteRequest{UndoToken: undo.UndoToken})
	f.must(err)
	if n := tasks(deleted); n != 1 {
		t.Errorf("%d tasks after undoing", n)
	}
	_, err = f.DeleteProject(ann, &pb.ProjectRequest{ProjectId: deleted})
	f.must(err)
	longAgo("2 minutes")
	purge()
	if tasks(deleted) != 0 {
		t.Error("the tasks of the deleted project are still there")
	}

	// What came from a browser cannot be brought back by repeating the request.
	req := localProject()
	shared, err := f.ShareLocalProject(ann, req)
	f.must(err)
	id := shared.Project.Id
	_, err = f.DeleteProject(ann, &pb.ProjectRequest{ProjectId: id})
	f.must(err)
	longAgo("2 minutes")
	purge()
	if n := tasks(id); n != 0 {
		t.Errorf("%d tasks of the shared project left", n)
	}
	if n := f.count(`SELECT count(*) FROM projects WHERE owner_id=$1 AND id=$2 AND content=''`, userID(ann), id); n != 1 {
		t.Error("its content was kept, or the row is gone")
	}
	_, err = f.ShareLocalProject(ann, req)
	f.want("repeat after removing", err, codes.FailedPrecondition)
	longAgo("91 days")
	purge()
	if projects(id) != 0 {
		t.Error("the empty row was kept for good")
	}

	// A project that stopped being shared can still be fetched again.
	stopped, err := f.ShareLocalProject(ann, localProject())
	f.must(err)
	for range 2 {
		out, err := f.StopSharing(ann, &pb.ProjectRequest{ProjectId: stopped.Project.Id})
		f.must(err)
		if len(out.Tasks) != len(stopped.Tasks) {
			t.Errorf("%d tasks came back", len(out.Tasks))
		}
		purge()
	}
}
