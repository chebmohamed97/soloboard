package main

import (
	"context"
	"database/sql"
	"net/url"
	"os"
	"testing"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
)

// Reading everyone's tasks is slow only with many accounts, so nothing else
// would show that a query stopped using an index.
func TestNothingReadsTheTasksOfEveryone(t *testing.T) {
	f := newFixture(t)
	dsn, err := url.Parse(os.Getenv("TEST_DATABASE_URL"))
	f.must(err)
	// PostgreSQL then reads a whole table only when no index fits. Otherwise it
	// always would, because the table is small here.
	settings := dsn.Query()
	settings.Set("enable_seqscan", "off")
	dsn.RawQuery = settings.Encode()
	db, err := sql.Open("pgx", dsn.String())
	f.must(err)
	defer db.Close()
	// The numbers of scans are kept by connection until it reports them.
	db.SetMaxOpenConns(1)
	s := fixture{t, &server{db: db}}
	scans := func() int {
		t.Helper()
		s.exec(`SELECT pg_stat_force_next_flush()`)
		return s.count(`SELECT seq_scan FROM pg_stat_user_tables WHERE relname='tasks'`)
	}
	without := func(what string, do func()) {
		t.Helper()
		before := scans()
		do()
		if n := scans() - before; n != 0 {
			t.Errorf("%s reads all tasks %d times", what, n)
		}
	}

	ann := s.as("Ann")
	var shared *pb.ProjectWithTasks
	without("sharing", func() {
		shared, err = s.ShareLocalProject(ann, localProject())
		f.must(err)
	})
	project := &pb.ProjectRequest{ProjectId: shared.Project.Id}
	var task *pb.Task
	without("creating a task", func() { task = s.task(ann, project.ProjectId, "Dig") })
	without("undoing the deletion of a task", func() {
		deleted, err := s.DeleteTask(ann, &pb.TaskRequest{TaskId: task.Id})
		f.must(err)
		_, err = s.UndoDeleteTask(ann, &pb.UndoDeleteRequest{UndoToken: deleted.UndoToken})
		f.must(err)
	})
	without("undoing the deletion of a project", func() {
		deleted, err := s.DeleteProject(ann, project)
		f.must(err)
		_, err = s.UndoDeleteProject(ann, &pb.UndoDeleteRequest{UndoToken: deleted.UndoToken})
		f.must(err)
	})
	without("forgetting a project", func() {
		_, err := s.StopSharing(ann, project)
		f.must(err)
		_, err = s.ForgetStoppedProject(ann, project)
		f.must(err)
	})
	without("removing deleted projects", func() {
		s.exec(`UPDATE projects SET deleted_at=now()-interval '91 days' WHERE owner_id=$1`, userID(ann))
		f.must(s.purgeDeleted(ann))
	})
	without("deleting an account", func() { f.must(s.deleteStored(ann, userID(ann))) })
}

func TestMigrationForTheIndexKeepsTasks(t *testing.T) {
	f := newFixture(t)
	ann := f.as("Ann")
	shared, err := f.ShareLocalProject(ann, localProject())
	f.must(err)
	deleted := f.task(ann, shared.Project.Id, "Deleted")
	_, err = f.DeleteTask(ann, &pb.TaskRequest{TaskId: deleted.Id})
	f.must(err)
	content := func() (sum string) {
		t.Helper()
		f.must(f.db.QueryRow(`SELECT md5(string_agg(t::text,'' ORDER BY id)) FROM tasks t`).Scan(&sum))
		return sum
	}
	before := content()

	// As the previous version left it.
	f.exec(`DROP INDEX tasks_owner`)
	f.exec(`DELETE FROM schema_migrations WHERE name='migrations/017_find_tasks_by_owner.sql'`)
	for range 2 {
		f.must(migrate(context.Background(), f.db))
	}
	if content() != before {
		t.Error("the migration changed tasks")
	}
	if n := f.count(`SELECT count(*) FROM pg_indexes WHERE tablename='tasks' AND indexname='tasks_owner'`); n != 1 {
		t.Error("the index is missing")
	}
}
