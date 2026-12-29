package main

import (
	"context"
	"fmt"
	"strings"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/emptypb"
)

func inviteFor(person context.Context, project string) *pb.CreateInviteRequest {
	return &pb.CreateInviteRequest{ProjectId: project, Email: caller(person).email, Role: roleEditor}
}

func TestInvites(t *testing.T) {
	f := newFixture(t)
	ann, bob, cem, sam := f.as("Ann"), f.as("Bob"), f.as("Cem"), f.as("Sam")
	p, err := f.board(ann, "Garden")
	f.must(err)
	invite := func(address, role string) (string, error) {
		out, err := f.CreateInvite(ann, &pb.CreateInviteRequest{ProjectId: p.Id, Email: address, Role: role})
		return out.GetToken(), err
	}
	open := func() string {
		t.Helper()
		out, err := f.ListInvites(ann, &pb.ProjectRequest{ProjectId: p.Id})
		f.must(err)
		var all []string
		for _, i := range out.Invites {
			all = append(all, i.Email+" "+i.Role)
		}
		return strings.Join(all, ", ")
	}
	accept := func(who context.Context, token string) error {
		_, err := f.AcceptInvite(who, &pb.AcceptInviteRequest{Token: token})
		return err
	}

	for _, wrong := range []string{"", "bob", "Bob <bob@example.test>", "bob@example.test, sam@example.test", strings.Repeat("b", 250) + "@example.test"} {
		_, err = invite(wrong, roleEditor)
		f.want("address "+wrong, err, codes.InvalidArgument)
	}
	_, err = invite("bob@example.test", "owner")
	f.want("role", err, codes.InvalidArgument)
	_, err = invite(strings.ToUpper(caller(ann).email), roleEditor)
	f.wantReason("own address", err, reasonOwnAddress)

	// Each address has one open invite, however it is written.
	first, err := invite(caller(bob).email, roleEditor)
	f.must(err)
	forBob, err := invite("  "+strings.ToUpper(caller(bob).email)+" ", roleViewer)
	f.must(err)
	forCem, err := invite(caller(cem).email, roleEditor)
	f.must(err)
	address := func(who context.Context) string { return strings.ToLower(caller(who).email) }
	if got, want := open(), address(bob)+" viewer, "+address(cem)+" editor"; got != want {
		t.Errorf("open invites: %s, want %s", got, want)
	}
	for what, call := range map[string]func(context.Context) error{
		"lists": func(who context.Context) error {
			_, err := f.ListInvites(who, &pb.ProjectRequest{ProjectId: p.Id})
			return err
		},
		"cancels": func(who context.Context) error {
			_, err := f.CancelInvite(who, &pb.CancelInviteRequest{ProjectId: p.Id, Email: address(bob)})
			return err
		},
	} {
		f.want("stranger "+what, call(sam), codes.NotFound)
	}

	// Somebody else learns nothing, and does not use the link up.
	f.want("replaced link", accept(bob, first), codes.NotFound)
	err = accept(sam, forBob)
	f.wantReason("another account", err, reasonWrongAccount)
	if strings.Contains(err.Error(), address(bob)) || strings.Contains(err.Error(), p.Id) {
		t.Errorf("the answer tells too much: %v", err)
	}
	nobody := context.WithValue(context.Background(), identityKey{}, identity{id: "test-nobody" + newID(), name: "No address"})
	f.wantReason("an account without an address", accept(nobody, forBob), reasonWrongAccount)
	joined, err := f.AcceptInvite(bob, &pb.AcceptInviteRequest{Token: forBob})
	f.must(err)
	if joined.Role != roleViewer || joined.Owned {
		t.Errorf("joined: %v", joined)
	}
	if n := f.count(`SELECT count(*) FROM project_invites WHERE project_id=$1 AND email=$2`, p.Id, address(bob)); n != 0 {
		t.Error("the address of a used invite is still stored")
	}
	f.want("used link", accept(sam, forBob), codes.NotFound)
	if got, want := open(), address(cem)+" editor"; got != want {
		t.Errorf("open invites: %s, want %s", got, want)
	}

	// The member can open it again, also much later, and keeps the role.
	_, err = f.SetMemberRole(ann, &pb.SetMemberRoleRequest{ProjectId: p.Id, UserId: userID(bob), Role: roleEditor})
	f.must(err)
	f.exec(`UPDATE project_invites SET expires_at=now()-interval '30 days' WHERE token_hash=$1`, inviteHash(forBob))
	f.must(f.purgeDeleted(ann))
	again, err := f.AcceptInvite(bob, &pb.AcceptInviteRequest{Token: forBob})
	f.must(err)
	if again.Role != roleEditor {
		t.Errorf("role after opening the link again: %q", again.Role)
	}

	// A member who lost the link gets a new one. It replaces the old one, lets
	// nobody else in, and changes no role.
	link, err := f.CreateInvite(ann, &pb.CreateInviteRequest{ProjectId: p.Id, Email: strings.ToUpper(address(bob)), Role: roleViewer})
	f.must(err)
	if !link.Member || link.ExpiresAt != "" {
		t.Errorf("link for a member: %v", link)
	}
	if got, want := open(), address(cem)+" editor"; got != want {
		t.Errorf("open invites with a link for a member: %s, want %s", got, want)
	}
	f.must(f.purgeDeleted(ann))
	f.want("somebody else with the link of a member", accept(sam, link.Token), codes.NotFound)
	again, err = f.AcceptInvite(bob, &pb.AcceptInviteRequest{Token: link.Token})
	f.must(err)
	if again.Id != p.Id || again.Role != roleEditor {
		t.Errorf("opened with the new link: %v", again)
	}
	f.want("the earlier link of a member", accept(bob, forBob), codes.NotFound)

	// Removing somebody leaves the invites of others alone.
	_, err = f.RemoveMember(ann, &pb.RemoveMemberRequest{ProjectId: p.Id, UserId: userID(bob)})
	f.must(err)
	f.want("removed member", accept(bob, link.Token), codes.NotFound)
	_, err = f.CancelInvite(ann, &pb.CancelInviteRequest{ProjectId: p.Id, Email: address(bob)})
	f.want("nothing to cancel", err, codes.NotFound)
	f.must(accept(cem, forCem))

	cancelled, err := invite(address(bob), roleEditor)
	f.must(err)
	_, err = f.CancelInvite(ann, &pb.CancelInviteRequest{ProjectId: p.Id, Email: strings.ToUpper(address(bob))})
	f.must(err)
	f.want("cancelled link", accept(bob, cancelled), codes.NotFound)

	expired, err := invite(address(bob), roleEditor)
	f.must(err)
	f.exec(`UPDATE project_invites SET expires_at=now()-interval '1 second' WHERE token_hash=$1`, inviteHash(expired))
	f.want("expired link", accept(bob, expired), codes.NotFound)
	if open() != "" {
		t.Errorf("open invites: %s", open())
	}
	f.must(f.purgeDeleted(ann))
	if n := f.count(`SELECT count(*) FROM project_invites WHERE email=$1`, address(bob)); n != 0 {
		t.Error("the address of an expired invite is still stored")
	}

	for i := range maxOpenInvites {
		_, err = invite(fmt.Sprintf("guest%d@example.test", i), roleViewer)
		f.must(err)
	}
	_, err = invite("one-more@example.test", roleViewer)
	f.wantReason("too many", err, reasonInviteLimit)
	_, err = invite("guest3@example.test", roleEditor)
	f.must(err)
}

func TestSameAddress(t *testing.T) {
	for in, want := range map[string]string{" Mia.Berg@Example.Test\n": "mia.berg@example.test", "m.ia+x@example.test": "m.ia+x@example.test", "\u212aim@example.test": "\u212aim@example.test"} {
		if got := sameAddress(in); got != want {
			t.Errorf("%q became %q", in, got)
		}
	}
}

func TestViewersChangeNothing(t *testing.T) {
	f := newFixture(t)
	ann, bob, sam := f.as("Ann"), f.as("Bob"), f.as("Sam")
	p, err := f.board(ann, "Garden")
	f.must(err)
	f.member(ann, p.Id, bob)
	task := f.task(ann, p.Id, "Dig")
	theirs := f.task(bob, p.Id, "Plant")
	undo, err := f.DeleteTask(bob, &pb.TaskRequest{TaskId: theirs.Id})
	f.must(err)
	finished, err := f.CreateTask(ann, &pb.CreateTaskRequest{ProjectId: p.Id, Content: sealedText("Finished"), ColumnId: "done", KeyId: testKey})
	f.must(err)

	set := func(who, member context.Context, role string) error {
		_, err := f.SetMemberRole(who, &pb.SetMemberRoleRequest{ProjectId: p.Id, UserId: userID(member), Role: role})
		return err
	}
	f.want("member sets a role", set(bob, bob, roleViewer), codes.NotFound)
	f.want("stranger sets a role", set(sam, bob, roleViewer), codes.NotFound)
	f.want("role of a stranger", set(ann, sam, roleViewer), codes.NotFound)
	f.want("role of the owner", set(ann, ann, roleViewer), codes.NotFound)
	f.want("unknown role", set(ann, bob, "owner"), codes.InvalidArgument)
	f.must(set(ann, bob, roleViewer))

	for what, call := range map[string]func() error{
		"create": func() error {
			_, err := f.CreateTask(bob, &pb.CreateTaskRequest{ProjectId: p.Id, Content: sealedText("x"), KeyId: testKey})
			return err
		},
		"update": func() error {
			_, err := f.UpdateTask(bob, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("x"), Version: 1, KeyId: testKey})
			return err
		},
		"move": func() error {
			_, err := f.MoveTask(bob, &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: "progress"})
			return err
		},
		"place": func() error {
			_, err := f.PlaceTask(bob, &pb.PlaceTaskRequest{TaskId: task.Id, ColumnId: "progress", SeenIds: []string{task.Id}})
			return err
		},
		"delete": func() error { _, err := f.DeleteTask(bob, &pb.TaskRequest{TaskId: task.Id}); return err },
		"delete finished": func() error {
			_, err := f.DeleteFinishedTasks(bob, &pb.ProjectRequest{ProjectId: p.Id})
			return err
		},
		"undo": func() error {
			_, err := f.UndoDeleteTask(bob, &pb.UndoDeleteRequest{UndoToken: undo.UndoToken})
			return err
		},
	} {
		f.want("viewer: "+what, call(), codes.PermissionDenied)
	}
	for what, call := range map[string]func() error{
		"rename": func() error {
			_, err := f.RenameProject(bob, &pb.RenameProjectRequest{ProjectId: p.Id, Content: sealedText("x"), Version: 1, KeyId: testKey})
			return err
		},
		"columns": func() error {
			_, err := f.UpdateColumns(bob, &pb.UpdateColumnsRequest{ProjectId: p.Id, Version: 1, Columns: boardColumns(), Content: sealedText("x"), KeyId: testKey})
			return err
		},
		"invite":  func() error { _, err := f.CreateInvite(bob, inviteFor(sam, p.Id)); return err },
		"invites": func() error { _, err := f.ListInvites(bob, &pb.ProjectRequest{ProjectId: p.Id}); return err },
		"stop":    func() error { _, err := f.StopSharing(bob, &pb.ProjectRequest{ProjectId: p.Id}); return err },
		"delete":  func() error { _, err := f.DeleteProject(bob, &pb.ProjectRequest{ProjectId: p.Id}); return err },
	} {
		f.want("viewer: "+what, call(), codes.NotFound)
	}

	// Reading works.
	list, err := f.ListProjects(bob, &emptypb.Empty{})
	f.must(err)
	if len(list.Projects) != 1 || list.Projects[0].Role != roleViewer {
		t.Errorf("projects of the viewer: %v", list.Projects)
	}
	tasks, err := f.ListTasks(bob, &pb.ListTasksRequest{ProjectId: p.Id})
	f.must(err)
	if len(tasks.Tasks) != 2 || plain(tasks.Tasks[0].Content) != "Dig" || tasks.Tasks[1].Id != finished.Id {
		t.Errorf("tasks of the viewer: %v", tasks.Tasks)
	}
	members, err := f.ListMembers(bob, &pb.ProjectRequest{ProjectId: p.Id})
	f.must(err)
	if members.Members[0].Role != "" || members.Members[1].Role != roleViewer {
		t.Errorf("roles: %v", members.Members)
	}

	f.must(set(ann, bob, roleEditor))
	f.task(bob, p.Id, "May edit again")
	f.must(set(ann, bob, roleViewer))
	_, err = f.RemoveMember(bob, &pb.RemoveMemberRequest{ProjectId: p.Id, UserId: userID(bob)})
	f.must(err)
}
