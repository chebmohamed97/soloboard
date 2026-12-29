package main

import (
	"context"
	"strings"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/genproto/googleapis/rpc/errdetails"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

// sealedText looks like an encrypted document to the server.
func sealedText(value string) []byte { return append([]byte("SBE1"), value...) }

func plain(content []byte) string { return strings.TrimPrefix(string(content), "SBE1") }

// insertProject continues with the owner, id and color of the projects.
const insertProject = `INSERT INTO projects(columns,content,key_id,owner_id,id,color) SELECT '[
	{"id":"todo","color":"gray","done":false},{"id":"progress","color":"orange","done":false},
	{"id":"waiting","color":"purple","done":false},{"id":"done","color":"green","done":true}]','SBE1','` + testKey + `',`

// emptyProject is one without tasks. Its request can be changed.
func emptyProject(name string) *pb.ShareLocalProjectRequest {
	return &pb.ShareLocalProjectRequest{
		RequestId: newID(), Color: "#12abEF", Columns: boardColumns(), Content: sealedText(name),
		KeyId: testKey, AccountKeyId: testKey, OwnSealedKey: document(sealedKeyBytes),
	}
}

func (s *server) board(ctx context.Context, name string) (*pb.Project, error) {
	out, err := s.ShareLocalProject(ctx, emptyProject(name))
	return out.GetProject(), err
}

func TestProjectKey(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	p, err := f.board(ann, "Garden")
	f.must(err)
	f.member(ann, p.Id, bob)
	task := f.task(ann, p.Id, "Dig")
	const other = "fedcba9876543210"

	// Members could not open what is encrypted with another key.
	_, err = f.CreateTask(bob, &pb.CreateTaskRequest{ProjectId: p.Id, Content: sealedText("x"), KeyId: other})
	f.wantReason("create", err, reasonWrongKey)
	_, err = f.UpdateTask(bob, &pb.UpdateTaskRequest{TaskId: task.Id, Content: sealedText("x"), ColumnId: "todo", Version: 1, KeyId: other})
	f.wantReason("update", err, reasonWrongKey)
	_, err = f.RenameProject(ann, &pb.RenameProjectRequest{ProjectId: p.Id, Content: sealedText("x"), Version: 1, KeyId: other})
	f.wantReason("rename", err, reasonWrongKey)
	_, err = f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: p.Id, Content: sealedText("x"), Version: 1, KeyId: other, Columns: boardColumns()})
	f.wantReason("columns", err, reasonWrongKey)

	for what, content := range map[string][]byte{"readable": []byte("Dig"), "none": nil} {
		_, err = f.CreateTask(ann, &pb.CreateTaskRequest{ProjectId: p.Id, Content: content, KeyId: testKey})
		f.want(what, err, codes.InvalidArgument)
		_, err = f.UpdateTask(ann, &pb.UpdateTaskRequest{TaskId: task.Id, Content: content, ColumnId: "todo", Version: 1, KeyId: testKey})
		f.want(what+" update", err, codes.InvalidArgument)
		_, err = f.RenameProject(ann, &pb.RenameProjectRequest{ProjectId: p.Id, Content: content, Version: 1, KeyId: testKey})
		f.want(what+" name", err, codes.InvalidArgument)
	}
	_, err = f.CreateTask(ann, &pb.CreateTaskRequest{ProjectId: p.Id, Content: document(maxTaskContent + 1), KeyId: testKey})
	f.wantReason("large", err, reasonTooLarge)

	// The name and the columns are in the same document, so they share a version.
	renamed, err := f.RenameProject(ann, &pb.RenameProjectRequest{ProjectId: p.Id, Content: sealedText("Yard"), Version: 1, KeyId: testKey})
	f.must(err)
	if plain(renamed.Content) != "Yard" || renamed.Version != 2 {
		t.Errorf("renamed: %v", renamed)
	}
	_, err = f.RenameProject(ann, &pb.RenameProjectRequest{ProjectId: p.Id, Content: sealedText("Old"), Version: 1, KeyId: testKey})
	f.want("outdated name", err, codes.Aborted)
	_, err = f.UpdateColumns(ann, &pb.UpdateColumnsRequest{ProjectId: p.Id, Content: sealedText("Old"), Version: 1, KeyId: testKey, Columns: boardColumns()})
	f.want("outdated columns", err, codes.Aborted)
}

func (f fixture) wantReason(what string, err error, reason string) {
	f.Helper()
	for _, detail := range status.Convert(err).Details() {
		if info, ok := detail.(*errdetails.ErrorInfo); ok && info.Reason == reason {
			return
		}
	}
	f.Errorf("%s: got %v, want %s", what, err, reason)
}

func (f fixture) saveKey(who context.Context, project, accountKey string) error {
	_, err := f.SaveProjectKey(who, &pb.SaveProjectKeyRequest{ProjectId: project, AccountKeyId: accountKey, SealedKey: document(sealedKeyBytes)})
	return err
}

func TestOwnProjectKeys(t *testing.T) {
	f := newFixture(t)
	ann, bob, sam := f.as("Ann"), f.as("Bob"), f.as("Sam")
	p, err := f.board(ann, "Garden")
	f.must(err)
	f.member(ann, p.Id, bob)
	// People who can only view need the key as well.
	_, err = f.SetMemberRole(ann, &pb.SetMemberRoleRequest{ProjectId: p.Id, UserId: userID(bob), Role: roleViewer})
	f.must(err)
	const next = "fedcba9876543210"
	// Which encryption key the copy of somebody has.
	copyOf := func(who context.Context) string {
		t.Helper()
		out, err := f.ListProjects(who, &emptypb.Empty{})
		f.must(err)
		for _, listed := range out.Projects {
			if listed.Id == p.Id {
				if (listed.OwnKeyId == "") != (len(listed.OwnSealedKey) == 0) {
					t.Errorf("incomplete copy: %v", listed)
				}
				return listed.OwnKeyId
			}
		}
		return "not listed"
	}
	copies := func() int { return f.count(`SELECT count(*) FROM project_keys WHERE project_id=$1`, p.Id) }

	f.want("a stranger", f.saveKey(sam, p.Id, testKey), codes.NotFound)
	f.wantReason("another encryption key", f.saveKey(bob, p.Id, next), reasonWrongKey)
	f.want("no encryption key", f.saveKey(bob, p.Id, ""), codes.InvalidArgument)
	for what, sealed := range map[string][]byte{"readable": make([]byte, sealedKeyBytes), "short": document(sealedKeyBytes - 1), "long": document(sealedKeyBytes + 1)} {
		_, err = f.SaveProjectKey(bob, &pb.SaveProjectKeyRequest{ProjectId: p.Id, AccountKeyId: testKey, SealedKey: sealed})
		f.want(what, err, codes.InvalidArgument)
	}
	// The owner has a copy since sharing.
	if copyOf(bob) != "" || copyOf(ann) != testKey || copies() != 1 {
		t.Errorf("copies at first: %q and %q", copyOf(bob), copyOf(ann))
	}
	f.must(f.saveKey(bob, p.Id, testKey))
	if copyOf(bob) != testKey || copies() != 2 {
		t.Errorf("copies: %q, %d copies", copyOf(bob), copies())
	}

	// After a change of the encryption key, a device that still has the old one changes nothing.
	_, err = f.SetEncryptionKey(bob, &pb.EncryptionKeyRequest{KeyId: next, CurrentKeyId: testKey})
	f.must(err)
	f.must(f.saveKey(bob, p.Id, next))
	f.wantReason("the old encryption key", f.saveKey(bob, p.Id, testKey), reasonWrongKey)
	if copyOf(bob) != next || copies() != 2 {
		t.Errorf("after the change: %q, %d copies", copyOf(bob), copies())
	}

	// Starting over deletes only their own, and any browser can save it again.
	_, err = f.ResetEncryption(bob, &pb.ResetEncryptionRequest{CurrentKeyId: next, KeyId: testKey})
	f.must(err)
	if copyOf(bob) != "" || copyOf(ann) != testKey {
		t.Errorf("after starting over: %q and %q", copyOf(bob), copyOf(ann))
	}
	f.must(f.saveKey(bob, p.Id, testKey))

	_, err = f.RemoveMember(ann, &pb.RemoveMemberRequest{ProjectId: p.Id, UserId: userID(bob)})
	f.must(err)
	f.want("after the removal", f.saveKey(bob, p.Id, testKey), codes.NotFound)
	if copies() != 1 {
		t.Error("the copy of a removed member is still there")
	}
	_, err = f.StopSharing(ann, &pb.ProjectRequest{ProjectId: p.Id})
	f.must(err)
	if copies() != 0 {
		t.Error("the copies of a project that is no longer shared are still there")
	}

	p, err = f.board(ann, "Yard")
	f.must(err)
	_, err = f.DeleteProject(ann, &pb.ProjectRequest{ProjectId: p.Id})
	f.must(err)
	f.exec(`UPDATE projects SET deleted_at=deleted_at-interval '2 minutes' WHERE id=$1`, p.Id)
	f.must(f.purgeDeleted(ann))
	if copies() != 0 {
		t.Error("the copies of a deleted project are still there")
	}
}
