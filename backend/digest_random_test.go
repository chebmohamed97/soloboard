package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

// openTab keeps the tasks of each project with the digest that came before them,
// like the app does.
type openTab map[string]struct {
	digest string
	tasks  *pb.ListTasksResponse
}

// refresh lists everything, and returns the projects whose digest did not show a
// change of their tasks, and how many digests were the same as before.
func (tab openTab) refresh(s *server, who context.Context) (missed []string, same int, err error) {
	listed, err := s.ListProjects(who, &emptypb.Empty{})
	if err != nil {
		return nil, 0, err
	}
	for _, p := range listed.Projects {
		tasks, err := s.ListTasks(who, &pb.ListTasksRequest{ProjectId: p.Id})
		if err != nil {
			return nil, 0, err
		}
		known, ok := tab[p.Id]
		if ok && p.TasksDigest != "" && known.digest == p.TasksDigest {
			same++
			if !proto.Equal(known.tasks, tasks) {
				missed = append(missed, p.Id)
			}
			continue
		}
		known.digest, known.tasks = p.TasksDigest, tasks
		tab[p.Id] = known
	}
	return missed, same, nil
}

// Every write there is, in random order: an unchanged digest always means unchanged tasks.
func TestDigestShowsEveryChange(t *testing.T) {
	f := newFixture(t)
	f.accounts = &signIns{}
	people := []context.Context{f.as("Ann"), f.as("Bob"), f.as("Cem")}
	tabs := []openTab{{}, {}, {}}
	ids := func() (out []string) {
		for _, who := range people {
			out = append(out, userID(who))
		}
		return out
	}
	f.exec(`DROP TABLE IF EXISTS digest_tasks,digest_projects`)
	t.Cleanup(func() { f.exec(`DROP TABLE IF EXISTS digest_tasks,digest_projects`) })
	f.exec(`CREATE TABLE digest_tasks AS SELECT * FROM tasks WHERE false`)
	f.exec(`CREATE TABLE digest_projects AS SELECT * FROM projects WHERE false`)

	type project struct {
		id      string
		owner   context.Context
		version int32
	}
	personWith := func(id string) context.Context {
		return people[slices.Index(ids(), id)]
	}
	projects := func() (out []project) {
		rows, err := f.db.Query(`SELECT id,owner_id,version FROM projects WHERE owner_id=ANY($1) AND deleted_at IS NULL AND moved_at IS NULL ORDER BY id`, ids())
		f.must(err)
		defer rows.Close()
		for rows.Next() {
			var p project
			var owner string
			f.must(rows.Scan(&p.id, &owner, &p.version))
			p.owner = personWith(owner)
			out = append(out, p)
		}
		f.must(rows.Err())
		return out
	}
	// Something that is not there fails the call, which is fine now and then.
	anyProject := func() project {
		if all := projects(); len(all) > 0 {
			return all[rand.IntN(len(all))]
		}
		return project{id: "none", owner: people[0]}
	}
	// member is somebody in the project other than its owner, or the owner without one.
	member := func(p project) context.Context {
		var id string
		if f.db.QueryRow(`SELECT user_id FROM project_members WHERE project_id=$1 ORDER BY random() LIMIT 1`, p.id).Scan(&id) != nil {
			return p.owner
		}
		return personWith(id)
	}
	writer := func(p project) context.Context {
		if rand.IntN(2) == 0 {
			return member(p)
		}
		return p.owner
	}
	column := func() string { return boardColumns()[rand.IntN(4)].Id }
	anyTask := func() (project, *pb.Task) {
		for range 10 {
			p := anyProject()
			out, err := f.ListTasks(p.owner, &pb.ListTasksRequest{ProjectId: p.id})
			if err == nil && len(out.Tasks) > 0 {
				return p, out.Tasks[rand.IntN(len(out.Tasks))]
			}
		}
		return anyProject(), &pb.Task{Id: "none"}
	}
	text := func() []byte { return sealedText(fmt.Sprint(rand.Uint64())) }
	affected := func(result sql.Result, err error) error {
		if err != nil {
			return err
		}
		if n, _ := result.RowsAffected(); n == 0 {
			return sql.ErrNoRows
		}
		return nil
	}
	// inOne runs all of them in one transaction.
	inOne := func(queries ...string) error {
		tx, err := f.db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		for _, query := range queries {
			if _, err = tx.Exec(query, ids()); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	// join lets somebody accept an invite. It fails for members.
	join := func(p project) error {
		who := people[rand.IntN(3)]
		for who == p.owner {
			who = people[rand.IntN(3)]
		}
		invite, err := f.CreateInvite(p.owner, inviteFor(who, p.id))
		if err == nil && invite.Member {
			return errors.New("a member already")
		}
		if err == nil {
			_, err = f.AcceptInvite(who, &pb.AcceptInviteRequest{Token: invite.Token})
		}
		return err
	}
	withMember := func() (project, context.Context, error) {
		p := anyProject()
		if who := member(p); who != p.owner {
			return p, who, nil
		}
		err := join(p)
		return p, member(p), err
	}
	same := 0
	look := func(after string) {
		t.Helper()
		for i, tab := range tabs {
			missed, unchanged, err := tab.refresh(f.server, people[i])
			f.must(err)
			same += unchanged
			if missed != nil {
				t.Fatalf("the digest did not show a change after %s", after)
			}
		}
	}

	writes := map[string]func() error{
		"CreateTask": func() error {
			p := anyProject()
			_, err := f.CreateTask(writer(p), &pb.CreateTaskRequest{ProjectId: p.id, ColumnId: column(), Content: text(), KeyId: testKey})
			return err
		},
		"UpdateTask": func() error {
			p, task := anyTask()
			req := &pb.UpdateTaskRequest{TaskId: task.Id, Content: text(), KeyId: testKey, Version: task.Version}
			if rand.IntN(2) == 0 {
				req.ColumnId = column()
			}
			_, err := f.UpdateTask(writer(p), req)
			return err
		},
		"MoveTask": func() error {
			p, task := anyTask()
			_, err := f.MoveTask(writer(p), &pb.MoveTaskRequest{TaskId: task.Id, ColumnId: column()})
			return err
		},
		"PlaceTask": func() error {
			p, task := anyTask()
			out, err := f.ListTasks(p.owner, &pb.ListTasksRequest{ProjectId: p.id})
			if err != nil {
				return err
			}
			to, seen := column(), []string{task.Id}
			for _, other := range out.Tasks {
				if other.ColumnId == to && other.Id != task.Id {
					seen = slices.Insert(seen, rand.IntN(len(seen)+1), other.Id)
				}
			}
			_, err = f.PlaceTask(writer(p), &pb.PlaceTaskRequest{TaskId: task.Id, ColumnId: to, SeenIds: seen})
			return err
		},
		"DeleteTask": func() error {
			p, task := anyTask()
			_, err := f.DeleteTask(writer(p), &pb.TaskRequest{TaskId: task.Id})
			return err
		},
		"DeleteFinishedTasks": func() error {
			p := anyProject()
			_, err := f.DeleteFinishedTasks(writer(p), &pb.ProjectRequest{ProjectId: p.id})
			return err
		},
		"UndoDeleteTask": func() error {
			p, task := anyTask()
			who := writer(p)
			out, err := f.DeleteTask(who, &pb.TaskRequest{TaskId: task.Id})
			if err != nil {
				return err
			}
			look("DeleteTask, to be undone")
			_, err = f.UndoDeleteTask(who, &pb.UndoDeleteRequest{UndoToken: out.UndoToken})
			return err
		},
		"UpdateColumns": func() error {
			// Another order, and sometimes without a column whose tasks move.
			p, columns := anyProject(), boardColumns()
			rand.Shuffle(len(columns), func(i, j int) { columns[i], columns[j] = columns[j], columns[i] })
			req := &pb.UpdateColumnsRequest{ProjectId: p.id, Version: p.version, Columns: columns, Content: text(), KeyId: testKey}
			if i := slices.IndexFunc(columns, func(c *pb.Column) bool { return c.Id == "waiting" }); rand.IntN(2) == 0 {
				req.Columns, req.Moves = slices.Delete(columns, i, i+1), map[string]string{"waiting": "todo"}
			}
			_, err := f.UpdateColumns(p.owner, req)
			return err
		},
		"RenameProject": func() error {
			p := anyProject()
			_, err := f.RenameProject(p.owner, &pb.RenameProjectRequest{ProjectId: p.id, Version: p.version, Content: text(), KeyId: testKey})
			return err
		},
		"ShareLocalProject": func() error {
			_, err := f.ShareLocalProject(people[rand.IntN(3)], localProject())
			return err
		},
		"DeleteProject": func() error {
			p := anyProject()
			_, err := f.DeleteProject(p.owner, &pb.ProjectRequest{ProjectId: p.id})
			return err
		},
		"UndoDeleteProject": func() error {
			p := anyProject()
			out, err := f.DeleteProject(p.owner, &pb.ProjectRequest{ProjectId: p.id})
			if err != nil {
				return err
			}
			look("DeleteProject, to be undone")
			_, err = f.UndoDeleteProject(p.owner, &pb.UndoDeleteRequest{UndoToken: out.UndoToken})
			return err
		},
		"StopSharing": func() error {
			p := anyProject()
			if _, err := f.StopSharing(p.owner, &pb.ProjectRequest{ProjectId: p.id}); err != nil {
				return err
			}
			if rand.IntN(2) == 0 {
				return nil
			}
			_, err := f.ForgetStoppedProject(p.owner, &pb.ProjectRequest{ProjectId: p.id})
			return err
		},
		"AcceptInvite": func() error { return join(anyProject()) },
		"SetMemberRole": func() error {
			p, who, err := withMember()
			if err == nil {
				_, err = f.SetMemberRole(p.owner, &pb.SetMemberRoleRequest{ProjectId: p.id, UserId: userID(who), Role: []string{roleEditor, roleEditor, roleViewer}[rand.IntN(3)]})
			}
			return err
		},
		"RemoveMember": func() error {
			p, who, err := withMember()
			if err == nil {
				_, err = f.RemoveMember(p.owner, &pb.RemoveMemberRequest{ProjectId: p.id, UserId: userID(who)})
			}
			return err
		},
		"SaveProjectKey": func() error {
			p := anyProject()
			return f.saveKey(writer(p), p.id, testKey)
		},
		"another name": func() error {
			i := rand.IntN(3)
			who := caller(people[i])
			who.name = fmt.Sprint("Name ", rand.IntN(1000))
			people[i] = context.WithValue(context.Background(), identityKey{}, who)
			return f.rememberUser(people[i])
		},
		"DeleteAccount": func() error {
			i := rand.IntN(3)
			if _, err := f.DeleteAccount(people[i], &emptypb.Empty{}); err != nil {
				return err
			}
			people[i], tabs[i] = f.as("New"), openTab{}
			return nil
		},
		"purge": func() error {
			err := inOne(`UPDATE tasks SET deleted_at=deleted_at-interval '1 year' WHERE owner_id=ANY($1)`, `UPDATE projects SET deleted_at=deleted_at-interval '1 year' WHERE owner_id=ANY($1)`)
			if err != nil {
				return err
			}
			return f.purgeDeleted(context.Background())
		},
		"VACUUM": func() error {
			_, err := f.db.Exec(`VACUUM (FULL, FREEZE) tasks`)
			return err
		},
		"dump": func() error {
			return inOne(`DELETE FROM digest_tasks WHERE $1::text[] IS NOT NULL`, `DELETE FROM digest_projects WHERE $1::text[] IS NOT NULL`,
				`INSERT INTO digest_tasks SELECT * FROM tasks WHERE owner_id=ANY($1)`, `INSERT INTO digest_projects SELECT * FROM projects WHERE owner_id=ANY($1)`)
		},
		// Every task is written again, in the state that the dump has.
		"restore": func() error {
			return inOne(`DELETE FROM tasks WHERE owner_id=ANY($1)`,
				`UPDATE projects p SET columns=d.columns,content=d.content,version=d.version FROM digest_projects d WHERE p.id=d.id AND p.owner_id=d.owner_id AND d.owner_id=ANY($1)`,
				`INSERT INTO tasks SELECT d.* FROM digest_tasks d JOIN projects p ON p.id=d.project_id AND p.owner_id=d.owner_id WHERE d.owner_id=ANY($1)`)
		},
		"other order of commits": func() error {
			// The transaction that starts first commits last, and somebody looks in between.
			p, task := anyTask()
			first, err := f.db.Begin()
			if err != nil {
				return err
			}
			defer first.Rollback()
			if err = affected(first.Exec(`UPDATE tasks SET content=$2,version=version+1,updated_at=now() WHERE id=$1`, task.Id, text())); err != nil {
				return err
			}
			if _, err = f.db.Exec(`UPDATE tasks SET content=$3,version=version+1,updated_at=now() WHERE project_id=$1 AND id<>$2`, p.id, task.Id, text()); err != nil {
				return err
			}
			look("the second of two transactions")
			return first.Commit()
		},
	}
	names := make([]string, 0, len(writes))
	for name := range writes {
		names = append(names, name)
	}
	done, failed := map[string]int{}, map[string]error{}
	var history []string
	for round := range 12 {
		rand.Shuffle(len(names), func(i, j int) { names[i], names[j] = names[j], names[i] })
		// Enough to change, and little enough to stay quick.
		for len(projects()) < 4 {
			_, err := f.ShareLocalProject(people[rand.IntN(3)], localProject())
			f.must(err)
		}
		for i, name := range names {
			// These would leave little to change.
			if gone := []string{"DeleteProject", "StopSharing", "DeleteAccount"}; slices.Contains(gone, name) && name != gone[round%3] {
				continue
			}
			if err := writes[name](); err != nil {
				failed[name] = err
			} else {
				done[name]++
				history = append(history, name)
			}
			// Sometimes several changes come between two refreshes.
			if i%4 != 0 {
				look(strings.Join(history[max(0, len(history)-6):], ", "))
			}
		}
	}
	for _, name := range names {
		if done[name] == 0 {
			t.Errorf("%s never succeeded: %v", name, failed[name])
		}
	}
	if same == 0 {
		t.Error("every digest was different")
	}
	t.Logf("%d unchanged digests, writes: %v", same, done)
}

// The digest comes from before the tasks, so a write in between is seen next time.
func TestDigestDuringWrites(t *testing.T) {
	f, ann, bob, id := columnFixture(t)
	for i := range 4 {
		f.task(ann, id, fmt.Sprint(i))
	}
	tasks, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id})
	f.must(err)
	var writers sync.WaitGroup
	stop := make(chan struct{})
	for _, who := range []context.Context{ann, bob} {
		writers.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
					_, err := f.MoveTask(who, &pb.MoveTaskRequest{TaskId: tasks.Tasks[rand.IntN(4)].Id, ColumnId: boardColumns()[rand.IntN(4)].Id})
					if err != nil {
						t.Error(err)
						return
					}
					// Without pauses, a write falls between nearly all readings, and there is nothing to compare.
					time.Sleep(time.Duration(rand.IntN(50)) * time.Millisecond)
				}
			}
		})
	}
	// Each digest stands for one state only, however often it is seen.
	seen := map[string]*pb.ListTasksResponse{}
	repeated := 0
	for range 200 {
		before := f.digest(ann, id)
		now, err := f.ListTasks(ann, &pb.ListTasksRequest{ProjectId: id})
		f.must(err)
		if f.digest(ann, id) != before {
			continue
		}
		if known := seen[before]; known == nil {
			seen[before] = now
		} else if repeated++; !proto.Equal(known, now) {
			t.Fatal("one digest for different tasks")
		}
	}
	close(stop)
	writers.Wait()
	if len(seen) < 2 {
		t.Errorf("only %d states seen, %d of them again", len(seen), repeated)
	}
	tab := openTab{}
	for range 2 {
		missed, _, err := tab.refresh(f.server, ann)
		f.must(err)
		if missed != nil {
			t.Error("the last state was missed")
		}
	}
}

// When there is any doubt, there is no digest, and the app lists the tasks.
func TestNoDigestWhenInDoubt(t *testing.T) {
	f := newFixture(t)
	ann, bob := f.as("Ann"), f.as("Bob")
	id := newID()
	f.project(ann, id)
	f.project(bob, id)
	f.member(bob, id, ann)
	out, err := f.ListProjects(ann, &emptypb.Empty{})
	f.must(err)
	if len(out.Projects) != 2 || out.Projects[0].TasksDigest != "" || out.Projects[1].TasksDigest != "" {
		t.Errorf("two projects with one id: %v", out.Projects)
	}
	if f.digest(bob, id) == "" {
		t.Error("no digest for the owner of one of them")
	}

	f.exec(`ALTER TABLE tasks RENAME COLUMN updated_at TO updated_later`)
	t.Cleanup(func() { f.exec(`ALTER TABLE tasks RENAME COLUMN updated_later TO updated_at`) })
	out, err = f.ListProjects(bob, &emptypb.Empty{})
	f.must(err)
	if len(out.Projects) != 1 || out.Projects[0].TasksDigest != "" {
		t.Errorf("after a failed query: %v", out.Projects)
	}
}
