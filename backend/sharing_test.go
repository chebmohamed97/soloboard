package main

import (
	"context"
	"database/sql"
	"os"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// Needs an empty, disposable database: TEST_DATABASE_URL=postgres://... go test ./backend
func TestSharing(t *testing.T) {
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
	s := &server{db: db}
	as := func(name string) context.Context {
		return context.WithValue(context.Background(), identityKey{}, identity{id: "test-" + name + newID(), name: name, email: name + "@example.test"})
	}
	owner, friend, stranger := as("Olga"), as("Femi"), as("Sam")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(what string, err error, want codes.Code) {
		t.Helper()
		if status.Code(err) != want {
			t.Errorf("%s: got %v, want %v", what, err, want)
		}
	}
	projects := func(ctx context.Context) map[string]*pb.Project {
		t.Helper()
		out, err := s.ListProjects(ctx, &emptypb.Empty{})
		must(err)
		byID := map[string]*pb.Project{}
		for _, p := range out.Projects {
			byID[p.Id] = p
		}
		return byID
	}
	projects(owner)
	projects(friend)
	projects(stranger)
	_, err = db.Exec(`INSERT INTO accounts(id,key_id) VALUES($1,$2) ON CONFLICT (id) DO UPDATE SET key_id=excluded.key_id`, userID(owner), testKey)
	must(err)

	p, err := s.board(owner, "Garden")
	must(err)
	id := p.Id
	if !p.Owned || p.MemberCount != 0 {
		t.Errorf("new project: %+v", p)
	}
	task, err := s.CreateTask(owner, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("Dig"), KeyId: testKey})
	must(err)
	if task.Version != 1 || task.CreatedByName != "Olga" {
		t.Errorf("new task: %+v", task)
	}

	// Everything a person outside the project can try.
	outsider := func(who string, ctx context.Context) {
		t.Helper()
		if projects(ctx)[id] != nil {
			t.Errorf("%s sees the project", who)
		}
		home, err := s.GetHome(ctx, &emptypb.Empty{})
		must(err)
		if len(home.OpenTasks) != 0 {
			t.Errorf("%s sees tasks on home", who)
		}
		_, err = s.ListTasks(ctx, &pb.ListTasksRequest{ProjectId: id})
		refused(who+" list", err, codes.NotFound)
		_, err = s.CreateTask(ctx, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("x"), KeyId: testKey})
		refused(who+" create", err, codes.NotFound)
		_, err = s.UpdateTask(ctx, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("x"), ColumnId: "todo", Version: 1, KeyId: testKey})
		refused(who+" update", err, codes.NotFound)
		_, err = s.MoveTask(ctx, &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: "progress"})
		refused(who+" move", err, codes.NotFound)
		_, err = s.PlaceTask(ctx, &pb.PlaceTaskRequest{TaskId: task.Id, ColumnId: "progress", SeenIds: []string{task.Id}})
		refused(who+" place", err, codes.NotFound)
		_, err = s.DeleteTask(ctx, &pb.TaskRequest{TaskId: task.Id})
		refused(who+" delete", err, codes.NotFound)
		_, err = s.ListMembers(ctx, &pb.ProjectRequest{ProjectId: id})
		refused(who+" members", err, codes.NotFound)
		_, err = s.CreateInvite(ctx, inviteFor(stranger, id))
		refused(who+" invite", err, codes.NotFound)
		_, err = s.RemoveMember(ctx, &pb.RemoveMemberRequest{ProjectId: id, UserId: userID(owner)})
		refused(who+" remove", err, codes.NotFound)
		_, err = s.RenameProject(ctx, &pb.RenameProjectRequest{ProjectId: id, Content: sealedText("x"), Version: 1, KeyId: testKey})
		refused(who+" rename", err, codes.NotFound)
		_, err = s.DeleteProject(ctx, &pb.ProjectRequest{ProjectId: id})
		refused(who+" delete project", err, codes.NotFound)
	}
	outsider("friend before joining", friend)
	outsider("stranger", stranger)

	old, err := s.CreateInvite(owner, inviteFor(friend, id))
	must(err)
	invite, err := s.CreateInvite(owner, inviteFor(friend, id))
	must(err)
	_, err = s.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: old.Token})
	refused("replaced link", err, codes.NotFound)
	_, err = s.AcceptInvite(owner, &pb.AcceptInviteRequest{Token: invite.Token})
	must(err) // does not use the link up
	joined, err := s.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: invite.Token})
	must(err)
	if joined.Owned || joined.OwnerName != "Olga" || joined.MemberCount != 1 {
		t.Errorf("joined project: %+v", joined)
	}
	_, err = s.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: invite.Token})
	must(err) // reloading the link is harmless
	_, err = s.AcceptInvite(stranger, &pb.AcceptInviteRequest{Token: invite.Token})
	refused("used link", err, codes.NotFound)
	outsider("stranger with a used link", stranger)

	expired, err := s.CreateInvite(owner, inviteFor(stranger, id))
	must(err)
	_, err = db.Exec(`UPDATE project_invites SET expires_at=now()-interval '1 second' WHERE token_hash=$1`, inviteHash(expired.Token))
	must(err)
	_, err = s.AcceptInvite(stranger, &pb.AcceptInviteRequest{Token: expired.Token})
	refused("expired link", err, codes.NotFound)

	// Working together.
	theirs, err := s.CreateTask(friend, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("Plant"), KeyId: testKey})
	must(err)
	if theirs.CreatedByName != "Femi" || theirs.Position != 1 {
		t.Errorf("member's task: %+v", theirs)
	}
	list, err := s.ListTasks(owner, &pb.ListTasksRequest{ProjectId: id})
	must(err)
	if len(list.Tasks) != 2 {
		t.Fatalf("owner sees %d tasks", len(list.Tasks))
	}
	_, err = s.PlaceTask(friend, &pb.PlaceTaskRequest{TaskId: theirs.Id, ColumnId: "todo", SeenIds: []string{theirs.Id, task.Id}})
	must(err)
	edited, err := s.UpdateTask(friend, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("Dig deeper"), ColumnId: "todo", Version: 1, KeyId: testKey})
	must(err)
	if edited.Version != 2 || edited.CreatedByName != "Olga" {
		t.Errorf("edited: %+v", edited)
	}
	_, err = s.UpdateTask(owner, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("Stale"), ColumnId: "todo", Version: 1, KeyId: testKey})
	refused("stale update", err, codes.Aborted)
	ticked, err := s.UpdateTask(owner, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("Dig, spade done"), Version: 2, KeyId: testKey})
	must(err)
	if ticked.ColumnId != "todo" || ticked.Position != edited.Position {
		t.Errorf("an edit without a column moved the task: %+v", ticked)
	}
	moved, err := s.MoveTask(owner, &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: "todo"})
	must(err)
	if moved.Version != ticked.Version {
		t.Errorf("same column move changed the version")
	}
	moved, err = s.MoveTask(owner, &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: "progress"})
	must(err)
	if moved.Version != ticked.Version+1 {
		t.Errorf("status change kept the version")
	}
	gone, err := s.DeleteTask(friend, &pb.TaskRequest{TaskId: task.Id})
	must(err)
	_, err = s.UndoDeleteTask(stranger, &pb.UndoDeleteRequest{UndoToken: gone.UndoToken})
	refused("stranger undo", err, codes.NotFound)
	_, err = s.UndoDeleteTask(friend, &pb.UndoDeleteRequest{UndoToken: gone.UndoToken})
	must(err)

	// All finished tasks are deleted together, and come back together.
	count := func() int {
		t.Helper()
		out, err := s.ListTasks(owner, &pb.ListTasksRequest{ProjectId: id})
		must(err)
		return len(out.Tasks)
	}
	for _, column := range []string{"done", "done", "todo"} {
		_, err = s.CreateTask(owner, &pb.CreateTaskRequest{ProjectId: id, Content: sealedText("In " + column), ColumnId: column, KeyId: testKey})
		must(err)
	}
	all := count()
	_, err = s.DeleteFinishedTasks(stranger, &pb.ProjectRequest{ProjectId: id})
	refused("stranger delete finished", err, codes.NotFound)
	finished, err := s.DeleteFinishedTasks(friend, &pb.ProjectRequest{ProjectId: id})
	must(err)
	if len(finished.Tasks) != 2 || count() != all-2 {
		t.Errorf("deleted %v, %d of %d are left", finished.Tasks, count(), all)
	}
	none, err := s.DeleteFinishedTasks(friend, &pb.ProjectRequest{ProjectId: id})
	must(err)
	if len(none.Tasks) != 0 || none.UndoToken != "" {
		t.Errorf("deleted again: %v", none)
	}
	_, err = s.UndoDeleteTask(friend, &pb.UndoDeleteRequest{UndoToken: finished.UndoToken})
	must(err)
	if count() != all {
		t.Errorf("%d of %d came back", count(), all)
	}

	// Members cannot administer.
	_, err = s.CreateInvite(friend, inviteFor(stranger, id))
	refused("member invite", err, codes.NotFound)
	_, err = s.RenameProject(friend, &pb.RenameProjectRequest{ProjectId: id, Content: sealedText("Mine"), Version: 1, KeyId: testKey})
	refused("member rename", err, codes.NotFound)
	_, err = s.DeleteProject(friend, &pb.ProjectRequest{ProjectId: id})
	refused("member delete project", err, codes.NotFound)
	_, err = s.RemoveMember(friend, &pb.RemoveMemberRequest{ProjectId: id, UserId: userID(owner)})
	refused("member removes owner", err, codes.PermissionDenied)

	members, err := s.ListMembers(friend, &pb.ProjectRequest{ProjectId: id})
	must(err)
	if len(members.Members) != 2 || !members.Members[0].Owner || members.Members[0].Email != "" || !members.Members[1].You {
		t.Errorf("member view: %+v", members.Members)
	}
	members, err = s.ListMembers(owner, &pb.ProjectRequest{ProjectId: id})
	must(err)
	if members.Members[1].Email != "Femi@example.test" {
		t.Errorf("owner view: %+v", members.Members)
	}

	// Leaving, rejoining and being removed.
	_, err = s.RemoveMember(friend, &pb.RemoveMemberRequest{ProjectId: id, UserId: userID(friend)})
	must(err)
	outsider("friend after leaving", friend)
	again, err := s.CreateInvite(owner, inviteFor(friend, id))
	must(err)
	_, err = s.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: again.Token})
	must(err)
	_, err = s.RemoveMember(owner, &pb.RemoveMemberRequest{ProjectId: id, UserId: userID(friend)})
	must(err)
	_, err = s.AcceptInvite(friend, &pb.AcceptInviteRequest{Token: again.Token})
	refused("removed member with the used link", err, codes.NotFound)
	outsider("friend after removal", friend)

	// A deleted project disappears for members and cannot be joined.
	last, err := s.CreateInvite(owner, inviteFor(stranger, id))
	must(err)
	_, err = s.DeleteProject(owner, &pb.ProjectRequest{ProjectId: id})
	must(err)
	_, err = s.AcceptInvite(stranger, &pb.AcceptInviteRequest{Token: last.Token})
	refused("link to a deleted project", err, codes.NotFound)
}
