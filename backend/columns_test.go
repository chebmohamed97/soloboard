package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

// boardColumns are the columns a new project starts with.
func boardColumns() []*pb.Column {
	return []*pb.Column{
		{Id: "todo", Color: "gray"},
		{Id: "progress", Color: "orange"},
		{Id: "waiting", Color: "purple"},
		{Id: "done", Color: "green", Done: true},
	}
}

// columnFixture is a project of ann's that bob is a member of.
func columnFixture(t *testing.T) (f fixture, ann, bob context.Context, id string) {
	f = newFixture(t)
	ann, bob = f.as("Ann"), f.as("Bob")
	p, err := f.board(ann, "Garden")
	f.must(err)
	if !slices.Equal(columnsFrom(p.Columns), columnsFrom(boardColumns())) {
		t.Errorf("columns of a new project: %v", p.Columns)
	}
	f.exec(`INSERT INTO project_members(owner_id,project_id,user_id,role) VALUES($1,$2,$3,'editor')`, userID(ann), p.Id, userID(bob))
	return f, ann, bob, p.Id
}

func (f fixture) in(ctx context.Context, project, column, title string) *pb.Task {
	f.Helper()
	t, err := f.CreateTask(ctx, &pb.CreateTaskRequest{ProjectId: project, Content: sealedText(title), ColumnId: column, KeyId: testKey})
	f.must(err)
	return t
}

func layout(tasks []*pb.Task) string {
	var out []string
	for _, t := range tasks {
		out = append(out, fmt.Sprintf("%s %s.%d", plain(t.Content), t.ColumnId, t.Position))
	}
	return strings.Join(out, ", ")
}

func TestUpdateColumns(t *testing.T) {
	f, ann, bob, id := columnFixture(t)
	first := f.in(ann, id, "", "A")
	f.in(bob, id, "progress", "B")
	c := f.in(bob, id, "progress", "C")
	f.in(ann, id, "waiting", "D")
	f.in(ann, id, "done", "E")
	_, err := f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: c.Id, ColumnId: "progress", SeenIds: []string{c.Id, f.taskNamed(ann, id, "B").Id}})
	f.must(err)

	// Two of the columns go, one is new, the order and the done column change.
	after := []*pb.Column{{Id: "done", Color: "green"}, {Id: "todo", Color: "gray"}, {Id: "new", Color: "blue", Done: true}}
	update := func(who context.Context, version int32, columns []*pb.Column, moves map[string]string) (*pb.ProjectWithTasks, error) {
		return f.UpdateColumns(who, &pb.UpdateColumnsRequest{ProjectId: id, Version: version, Columns: columns, Moves: moves, Content: sealedText("Names"), KeyId: testKey})
	}
	moves := map[string]string{"progress": "todo", "waiting": "todo"}
	_, err = update(bob, 1, after, moves)
	f.want("member", err, codes.NotFound)
	_, err = update(f.as("Sam"), 1, after, moves)
	f.want("stranger", err, codes.NotFound)
	_, err = update(ann, 2, after, moves)
	f.want("outdated", err, codes.Aborted)
	_, err = update(ann, 1, after, map[string]string{"progress": "todo"})
	f.want("tasks without a destination", err, codes.Aborted)
	_, err = update(ann, 1, after, map[string]string{"progress": "todo", "waiting": "progress"})
	f.want("deleted destination", err, codes.Aborted)
	_, err = update(ann, 1, nil, moves)
	f.want("no columns", err, codes.InvalidArgument)
	if tasks, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id}); err != nil || layout(tasks.Tasks) != "A todo.0, C progress.0, B progress.1, D waiting.0, E done.0" {
		t.Fatalf("after refused edits: %s %v", layout(tasks.GetTasks()), err)
	}

	out, err := update(ann, 1, after, moves)
	f.must(err)
	if got := layout(out.Tasks); got != "E done.0, A todo.0, C todo.1, B todo.2, D todo.3" {
		t.Errorf("tasks: %s", got)
	}
	if p := out.Project; !p.Owned || p.MemberCount != 1 || len(p.Columns) != 3 || p.Columns[0].Id != "done" || plain(p.Content) != "Names" || p.Version != 2 || !p.Columns[2].Done {
		t.Errorf("project: %v", p)
	}
	for _, task := range out.Tasks {
		if moved := strings.Contains("BCD", plain(task.Content)); (task.Version == 2) != moved {
			t.Errorf("%s has version %d", plain(task.Content), task.Version)
		}
	}
	_, err = update(ann, 1, after, moves)
	f.want("repeated", err, codes.Aborted)

	// The done column is what counts as finished, not its name or id.
	f.in(ann, id, "new", "F")
	home, err := f.GetHome(ann, &emptypb.Empty{})
	f.must(err)
	if got := layout(home.OpenTasks); got != "E done.0, A todo.0, C todo.1, B todo.2, D todo.3" {
		t.Errorf("open tasks: %s", got)
	}

	// Placing a task in a deleted column.
	_, err = f.CreateTask(bob, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("x"), ColumnId: "progress", KeyId: testKey})
	f.want("create", err, codes.Aborted)
	_, err = f.MoveTask(bob, &pb.MoveTaskRequest{TaskId: first.Id, ColumnId: "progress"})
	f.want("move", err, codes.Aborted)
	_, err = f.UpdateTask(bob, &pb.UpdateTaskRequest{TaskId: first.Id, Content: sealedText("x"), ColumnId: "progress", Version: 1, KeyId: testKey})
	f.want("update", err, codes.Aborted)
	_, err = f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: first.Id, ColumnId: "progress"})
	f.want("place", err, codes.Aborted)
	// An old version of the app does not name a column.
	_, err = f.MoveTask(bob, &pb.MoveTaskRequest{TaskId: first.Id})
	f.want("move without a column", err, codes.InvalidArgument)
}

func (f fixture) taskNamed(ctx context.Context, project, title string) *pb.Task {
	f.Helper()
	out, err := f.ListTasks(ctx, &pb.ListTasksRequest{ProjectId: project})
	f.must(err)
	i := slices.IndexFunc(out.Tasks, func(t *pb.Task) bool { return plain(t.Content) == title })
	if i < 0 {
		f.Fatalf("no task %s", title)
	}
	return out.Tasks[i]
}

func TestUndoDeleteAfterColumnChange(t *testing.T) {
	f, ann, _, id := columnFixture(t)
	f.in(ann, id, "progress", "A")
	gone, kept := f.in(ann, id, "waiting", "B"), f.in(ann, id, "done", "C")
	undoGone, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: gone.Id})
	f.must(err)
	undoKept, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: kept.Id})
	f.must(err)
	// Deleted tasks do not need a destination.
	columns := []*pb.Column{boardColumns()[3], boardColumns()[1]}
	_, err = f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: id, Version: 1, Columns: columns, Content: sealedText("Garden"), KeyId: testKey})
	f.must(err)
	for _, undo := range []string{undoGone.UndoToken, undoKept.UndoToken} {
		_, err = f.UndoDeleteTask(ann, &pb.UndoDeleteRequest{UndoToken: undo})
		f.must(err)
	}
	tasks, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id})
	f.must(err)
	if got := layout(tasks.Tasks); got != "C done.0, A progress.0, B progress.1" {
		t.Errorf("restored: %s", got)
	}
}

// A move into a column must not slip in while that column is being deleted.
func TestColumnDeletionRace(t *testing.T) {
	f, ann, bob, id := columnFixture(t)
	task := f.in(ann, id, "todo", "A")
	before, without := boardColumns(), slices.Delete(boardColumns(), 2, 3)
	for round := range int32(20) {
		for i, err := range parallel(2, func(i int) error {
			if i == 0 {
				_, err := f.MoveTask(bob, &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: "waiting"})
				return err
			}
			_, err := f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: id, Version: 1 + 2*round, Content: sealedText("Garden"), KeyId: testKey, Columns: without, Moves: map[string]string{"waiting": "todo"}})
			return err
		}) {
			if i == 1 {
				f.must(err)
			} else if err != nil {
				f.want("move", err, codes.Aborted)
			}
		}
		if got := f.taskNamed(ann, id, "A"); got.ColumnId != "todo" {
			t.Fatalf("the task is in %s", got.ColumnId)
		}
		_, err := f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: id, Version: 2 + 2*round, Content: sealedText("Garden"), KeyId: testKey, Columns: before})
		f.must(err)
	}
}

func TestSharedProjectKeepsColumns(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	req := localProject()
	req.Columns = []*pb.Column{{Id: "b", Color: "teal", Done: true}, {Id: "a", Color: "pink"}}
	req.Tasks = []*pb.LocalTask{{Content: sealedText("A"), ColumnId: "a"}, {Content: sealedText("B"), ColumnId: "b"}, {Content: sealedText("C"), ColumnId: "a"}}
	shared, err := f.ShareLocalProject(ann, req)
	f.must(err)
	back, err := f.StopSharing(ann, &pb.ProjectRequest{ProjectId: shared.Project.Id})
	f.must(err)
	for _, got := range []*pb.ProjectWithTasks{shared, back} {
		if !slices.Equal(columnsFrom(got.Project.Columns), columnsFrom(req.Columns)) || layout(got.Tasks) != "B b.0, A a.0, C a.1" {
			t.Errorf("columns %v, tasks %s", got.Project.Columns, layout(got.Tasks))
		}
	}
}

func TestPlaceTask(t *testing.T) {
	f, ann, bob, id := columnFixture(t)
	a, b, c := f.in(ann, id, "todo", "A"), f.in(ann, id, "todo", "B"), f.in(ann, id, "todo", "C")
	d, e := f.in(ann, id, "progress", "D"), f.in(ann, id, "progress", "E")
	place := func(task *pb.Task, column string, seen ...*pb.Task) string {
		t.Helper()
		var ids []string
		for _, s := range seen {
			ids = append(ids, s.Id)
		}
		out, err := f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: task.Id, ColumnId: column, SeenIds: ids})
		f.must(err)
		return layout(out.Tasks)
	}
	check := func(got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
	check(place(a, "progress", d, a, e), "B todo.1, C todo.2, D progress.0, A progress.1, E progress.2")
	if moved := f.taskNamed(ann, id, "A"); moved.Version != a.Version+1 {
		t.Errorf("a new column left the version at %d", moved.Version)
	}
	// The same again, as after a lost answer.
	check(place(a, "progress", d, a, e), "B todo.1, C todo.2, D progress.0, A progress.1, E progress.2")
	if moved := f.taskNamed(ann, id, "A"); moved.Version != a.Version+1 {
		t.Errorf("a new position changed the version to %d", moved.Version)
	}

	// Ann adds one task and deletes another before Bob sees it.
	f.in(ann, id, "progress", "F")
	_, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: d.Id})
	f.must(err)
	check(place(c, "progress", d, c, a, e), "B todo.1, C progress.0, A progress.1, E progress.2, F progress.3")
	check(place(b, "progress", d, a, e, b), "C progress.0, A progress.1, E progress.2, B progress.3, F progress.4")

	_, err = f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: d.Id, ColumnId: "todo", SeenIds: []string{d.Id}})
	f.want("deleted task", err, codes.NotFound)
	_, err = f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: a.Id, SeenIds: []string{a.Id}})
	f.want("no column", err, codes.InvalidArgument)
}

// Moving a task to another project deletes it here, but not if somebody edited it since it was copied.
func TestDeleteWithVersion(t *testing.T) {
	f, ann, _, id := columnFixture(t)
	task := f.in(ann, id, "todo", "A")
	_, err := f.DeleteTask(ann, &pb.TaskRequest{TaskId: task.Id, Version: task.Version + 1})
	f.want("another version", err, codes.Aborted)
	if f.taskNamed(ann, id, "A").Version != task.Version {
		t.Error("the refused deletion changed the task")
	}
	_, err = f.DeleteTask(ann, &pb.TaskRequest{TaskId: task.Id, Version: task.Version})
	f.must(err)
}

// Reading a project and reading all of them sort with different queries.
func TestBoardOrder(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	// A project of somebody else can have the same id, with its columns in another order.
	other := f.as("Other")
	for run := range 40 {
		id, count := newID(), rand.IntN(12)+1
		for _, owner := range []string{userID(ann), userID(other)} {
			columns := make([]map[string]any, count)
			for i, n := range rand.Perm(count) {
				columns[i] = map[string]any{"id": fmt.Sprintf("c%d", n), "color": "gray", "done": i == count-1}
			}
			stored, err := json.Marshal(columns)
			f.must(err)
			f.exec(`INSERT INTO projects(owner_id,id,color,content,key_id,columns) VALUES($1,$2,'#111111',$3,$4,$5)`, owner, id, sealedText("P"), testKey, string(stored))
			// Few positions and times, so that many are equal. The last two columns do not exist. Every fifth project is empty.
			f.exec(`INSERT INTO tasks(id,owner_id,project_id,content,column_id,position,created_at)
				SELECT md5(random()::text||i),$1,$2,$3,'c'||floor(random()*$4)::int,floor(random()*4)::int,now()-floor(random()*3)*interval '1 minute' FROM generate_series(1,$5::int) i`, owner, id, sealedText("T"), count+2, run%5*25)
		}
		got, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id})
		f.must(err)
		want, err := readTasks(ann, f.db, taskQuery+` AND t.owner_id=$1 AND t.project_id=$2 ORDER BY `+homeOrder, userID(ann), id)
		f.must(err)
		if len(want) != run%5*25 || !slices.EqualFunc(got.Tasks, want, func(a, b *pb.Task) bool { return proto.Equal(a, b) }) {
			t.Fatalf("run %d: %d tasks in another order than the %d expected", run, len(got.Tasks), len(want))
		}
	}
}
