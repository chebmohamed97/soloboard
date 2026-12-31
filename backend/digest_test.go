package main

import (
	"context"
	"slices"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

func (f fixture) digest(ctx context.Context, project string) string {
	f.Helper()
	out, err := f.ListProjects(ctx, &emptypb.Empty{})
	f.must(err)
	i := slices.IndexFunc(out.Projects, func(p *pb.Project) bool { return p.Id == project })
	if i < 0 || out.Projects[i].TasksDigest == "" {
		f.Fatalf("no digest for %s", project)
	}
	return out.Projects[i].TasksDigest
}

func TestTasksDigest(t *testing.T) {
	f, ann, bob, id := columnFixture(t)
	other, err := f.board(ann, "Other")
	f.must(err)
	list := func() *pb.ListTasksResponse {
		t.Helper()
		out, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id})
		f.must(err)
		return out
	}
	empty := f.digest(ann, id)
	first, second := f.task(ann, id, "First"), f.task(bob, id, "Second")
	if f.digest(ann, id) == empty {
		t.Error("creating tasks kept the digest")
	}

	// `same` is for changes that ListTasks does not show.
	change := func(what string, same bool, do func()) {
		t.Helper()
		// First, because it stores the name that Bob signed in with.
		digest := f.digest(bob, id)
		tasks, elsewhere := list(), f.digest(ann, other.Id)
		if f.digest(ann, id) != digest {
			t.Errorf("before %s: the digest differs without a change", what)
		}
		do()
		if proto.Equal(tasks, list()) != same {
			t.Errorf("%s: ListTasks returns the same: %v, want %v", what, !same, same)
		}
		if f.digest(ann, id) == digest {
			t.Errorf("%s kept the digest", what)
		}
		if f.digest(ann, other.Id) != elsewhere {
			t.Errorf("%s changed the digest of another project", what)
		}
	}
	row := func(set string, args ...any) func() {
		return func() { f.exec(`UPDATE tasks SET `+set+` WHERE id=$1`, append([]any{first.Id}, args...)...) }
	}
	// Each field alone, as nothing else would show that it is covered.
	change("content", false, row(`content=$2`, sealedText("Changed")))
	change("column", false, row(`column_id='waiting'`))
	change("position", false, row(`position=position+7`))
	change("version", false, row(`version=version+1`))
	change("creation time", false, row(`created_at=created_at-interval '1 day'`))
	change("change time", false, row(`updated_at=updated_at+interval '1 day'`))
	change("creator", false, row(`created_by=$2`, userID(bob)))
	change("name of the creator", false, func() { f.exec(`UPDATE users SET name='Robert' WHERE id=$1`, userID(bob)) })
	change("key", true, func() { f.exec(`UPDATE projects SET key_id='fedcba9876543210' WHERE id=$1`, id) })
	f.exec(`UPDATE projects SET key_id=$2 WHERE id=$1`, id, testKey)

	// The calls that write tasks.
	change("UpdateTask", false, func() {
		now := f.taskNamed(ann, id, "Second")
		_, err := f.UpdateTask(ann, &pb.UpdateTaskRequest{TaskId: second.Id, Content: sealedText("Edited"), KeyId: testKey, Version: now.Version})
		f.must(err)
	})
	change("MoveTask", false, func() {
		_, err := f.MoveTask(ann, &pb.MoveTaskRequest{TaskId: second.Id, ColumnId: "waiting"})
		f.must(err)
	})
	change("PlaceTask", false, func() {
		ids := []string{first.Id, second.Id}
		if tasks := list().Tasks; tasks[0].Id == first.Id {
			slices.Reverse(ids)
		}
		_, err := f.PlaceTask(ann, &pb.PlaceTaskRequest{TaskId: ids[0], ColumnId: "waiting", SeenIds: ids})
		f.must(err)
	})
	var undo string
	change("DeleteTask", false, func() {
		out, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: second.Id})
		f.must(err)
		undo = out.UndoToken
	})
	change("UndoDeleteTask", false, func() {
		_, err := f.UndoDeleteTask(ann, &pb.UndoDeleteRequest{UndoToken: undo})
		f.must(err)
	})
	_, err = f.MoveTask(ann, &pb.MoveTaskRequest{TaskId: second.Id, ColumnId: "done"})
	f.must(err)
	change("order of the columns", false, func() {
		columns := boardColumns()
		slices.Reverse(columns)
		_, err := f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: id, Columns: columns, Content: sealedText("Garden"), KeyId: testKey, Version: int32(f.count(`SELECT version FROM projects WHERE id=$1`, id))})
		f.must(err)
	})
	change("DeleteFinishedTasks", false, func() {
		_, err := f.DeleteFinishedTasks(ann, &pb.ProjectRequest{ProjectId: id})
		f.must(err)
	})
}
