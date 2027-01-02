package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"

	"github.com/coreos/go-oidc/v3/oidc"
	"net"
	"os"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"github.com/soloboard/soloboard/backend/internal/domain"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

type server struct {
	pb.UnimplementedSoloBoardServer
	db       *sql.DB
	agents   *agentRelay
	waiters  copyWaiters
	accounts signInService
}

type identityKey struct{}

// identity is the signed-in person as described by their access token.
type identity struct {
	id, name, email string
	// The sign-in that the token comes from, and when it was, in Unix time.
	session    string
	signedInAt int64
}

func caller(ctx context.Context) identity { who, _ := ctx.Value(identityKey{}).(identity); return who }
func userID(ctx context.Context) string   { return caller(ctx).id }

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		conn, err := net.DialTimeout("tcp", "127.0.0.1:50051", 500*time.Millisecond)
		if err != nil {
			os.Exit(1)
		}
		_ = conn.Close()
		return
	}
	dsn := env("DATABASE_URL", "")
	if dsn == "" {
		log.Fatal("DATABASE_URL is required")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		log.Fatal(err)
	}
	db.SetMaxOpenConns(12)
	db.SetMaxIdleConns(4)
	db.SetConnMaxLifetime(30 * time.Minute)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	for {
		if err = db.PingContext(ctx); err == nil {
			break
		}
		if ctx.Err() != nil {
			log.Fatalf("database unavailable: %v", err)
		}
		time.Sleep(time.Second)
	}
	if err = migrate(ctx, db); err != nil {
		log.Fatal(err)
	}
	address := env("GRPC_ADDR", ":50051")
	listener, err := net.Listen("tcp", address)
	if err != nil {
		log.Fatal(err)
	}
	issuer := env("OIDC_ISSUER", "")
	if issuer == "" {
		log.Fatal("OIDC_ISSUER is required")
	}
	var provider *oidc.Provider
	for {
		provider, err = oidc.NewProvider(ctx, issuer)
		if err == nil {
			break
		}
		if ctx.Err() != nil {
			log.Fatalf("initialize OIDC provider: %v", err)
		}
		log.Printf("waiting for OIDC provider: %v", err)
		time.Sleep(time.Second)
	}
	verifier := provider.Verifier(&oidc.Config{ClientID: env("OIDC_CLIENT_ID", "soloboard-web"), SkipIssuerCheck: true})
	agents := newAgentRelay()
	mcpAddress := env("MCP_ADDR", ":50052")
	mcpListener, err := net.Listen("tcp", mcpAddress)
	if err != nil {
		log.Fatal(err)
	}
	go func() { log.Fatal(newMCPServer(agents).Serve(mcpListener)) }()
	log.Printf("SoloBoard MCP listening on %s", mcpAddress)
	service := &server{db: db, agents: agents, waiters: copyWaiters{wait: copyWait}, accounts: newKeycloak(issuer, env("KEYCLOAK_BACKEND_SECRET", ""))}
	go service.keepPurging()
	grpcServer := newGRPCServer(service, refuseSignedOut(db, tokenAuthenticator(verifier, env("OIDC_EXPECTED_ISSUER", issuer))))
	log.Printf("SoloBoard gRPC listening on %s", address)
	if err = grpcServer.Serve(listener); err != nil {
		log.Fatal(err)
	}
}

func migrate(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		return err
	}
	migrationNames := []string{"migrations/001_init.sql", "migrations/002_user_workspaces.sql", "migrations/003_task_subtasks.sql", "migrations/004_project_sharing.sql", "migrations/005_offline_first.sql", "migrations/006_custom_columns.sql", "migrations/007_encryption.sql", "migrations/008_key_change.sql", "migrations/009_backups_of_synced_copy.sql", "migrations/010_positions_and_deleted_rows.sql", "migrations/011_shared_encryption.sql", "migrations/012_invites_and_roles.sql", "migrations/013_project_keys.sql", "migrations/014_no_passcode.sql", "migrations/015_no_backups.sql", "migrations/016_forget_stopped_projects.sql", "migrations/017_find_tasks_by_owner.sql"}
	for _, name := range migrationNames {
		tx, txErr := db.BeginTx(ctx, nil)
		if txErr != nil {
			return txErr
		}
		var applied bool
		if txErr = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name=$1)`, name).Scan(&applied); txErr != nil {
			return txErr
		}
		if !applied {
			migration, readErr := migrationFS.ReadFile(name)
			if readErr != nil {
				return readErr
			}
			if _, txErr = tx.ExecContext(ctx, string(migration)); txErr == nil {
				_, txErr = tx.ExecContext(ctx, `INSERT INTO schema_migrations(name) VALUES($1)`, name)
			}
		}
		if txErr != nil {
			_ = tx.Rollback()
			return fmt.Errorf("migration %s: %w", name, txErr)
		}
		if txErr = tx.Commit(); txErr != nil {
			return txErr
		}
	}
	return nil
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func invalid(message string) error { return status.Error(codes.InvalidArgument, message) }
func missing(kind string) error    { return status.Errorf(codes.NotFound, "%s not found", kind) }

// internal logs the cause and hides it from the client: it can describe the database.
func internal(err error) error {
	log.Printf("internal error: %v", err)
	return status.Error(codes.Internal, "something went wrong")
}

// projectSelect selects projects as seen by the user in $1, including those that
// went back to the owner's browser. Only their owner may be given those.
const projectSelect = `SELECT p.id,p.color,p.created_at,p.owner_id=$1,
	(SELECT count(*) FROM project_members c WHERE c.owner_id=p.owner_id AND c.project_id=p.id),COALESCE(u.name,''),p.columns,p.content,p.version,p.key_id,
	COALESCE((SELECT m.role FROM project_members m WHERE m.owner_id=p.owner_id AND m.project_id=p.id AND m.user_id=$1),''),
	COALESCE(k.key_id,''),k.sealed_key
	FROM projects p LEFT JOIN users u ON u.id=p.owner_id LEFT JOIN project_keys k ON k.owner_id=p.owner_id AND k.project_id=p.id AND k.user_id=$1 WHERE p.deleted_at IS NULL`

const projectQuery = projectSelect + ` AND p.moved_at IS NULL`

const projectOrder = ` ORDER BY p.created_at,p.id`

// querier is a database or a transaction.
type querier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

type row interface{ Scan(...any) error }

func scanProject(r row) (*pb.Project, error) {
	p := &pb.Project{}
	var created time.Time
	if err := r.Scan(&p.Id, &p.Color, &created, &p.Owned, &p.MemberCount, &p.OwnerName, jsonColumn{&p.Columns}, &p.Content, &p.Version, &p.KeyId, &p.Role, &p.OwnKeyId, &p.OwnSealedKey); err != nil {
		return nil, err
	}
	p.CreatedAt = created.Format(time.RFC3339)
	return p, nil
}

func readProjects(ctx context.Context, q querier, query string, args ...any) ([]*pb.Project, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	var out []*pb.Project
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			return nil, internal(err)
		}
		out = append(out, p)
	}
	if err = rows.Err(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

func (s *server) ListProjects(ctx context.Context, _ *emptypb.Empty) (*pb.ListProjectsResponse, error) {
	if err := s.rememberUser(ctx); err != nil {
		return nil, internal(err)
	}
	if err := s.makeRoom(ctx, `SELECT 2*COALESCE(sum(octet_length(p.content)),0),count(*) FROM projects p WHERE p.deleted_at IS NULL AND p.moved_at IS NULL AND `+memberOf("$1"), userID(ctx)); err != nil {
		return nil, err
	}
	projects, err := readProjects(ctx, s.db, projectQuery+` AND `+memberOf("$1")+projectOrder, userID(ctx))
	if err != nil {
		return nil, err
	}
	digests, err := s.tasksDigests(ctx, projects)
	if err != nil {
		// Without a digest, the browser lists the tasks.
		log.Printf("tell which tasks changed: %v", err)
	}
	for _, p := range projects {
		p.TasksDigest = digests[p.Id]
	}
	return &pb.ListProjectsResponse{Projects: projects}, nil
}

// tasksDigests covers everything that ListTasks returns. PostgreSQL gives a row
// another xmin with every change, whichever column it is in. The time is there for
// a restored database, which can count its transactions from an earlier number
// again. The version of the project stands for the order of its columns.
func (s *server) tasksDigests(ctx context.Context, projects []*pb.Project) (map[string]string, error) {
	ids := make([]string, len(projects))
	for i, p := range projects {
		ids[i] = p.Id
	}
	// With a join, or without the ids, PostgreSQL expects far more projects than there
	// are and reads the tasks of everybody.
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,concat_ws(' ',p.key_id,p.version,(SELECT sum(hashtextextended(concat_ws(' ',t.id,t.xmin,t.updated_at,u.name),0))
		FROM tasks t LEFT JOIN users u ON u.id=COALESCE(t.created_by,t.owner_id) WHERE t.project_id=p.id AND t.owner_id=p.owner_id AND t.deleted_at IS NULL))
		FROM projects p WHERE p.deleted_at IS NULL AND p.moved_at IS NULL AND p.id=ANY($2) AND `+memberOf("$1"), userID(ctx), ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	digests := make(map[string]string, len(ids))
	for rows.Next() {
		var id, digest string
		if err = rows.Scan(&id, &digest); err != nil {
			return nil, err
		}
		// Two owners can have a project with the same id. ListTasks picks one of them.
		if _, twice := digests[id]; twice {
			digest = ""
		}
		digests[id] = digest
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return digests, nil
}

// checkProjectLimit refuses another project. The caller holds the account lock.
func checkProjectLimit(ctx context.Context, tx *sql.Tx, owner string) error {
	var active, total, stopped, stoppedTasks int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FILTER (WHERE deleted_at IS NULL AND moved_at IS NULL),count(*) FILTER (WHERE moved_at IS NULL),count(*) FILTER (WHERE stopped_sharing),
		(SELECT count(*) FROM tasks t JOIN projects s ON s.owner_id=t.owner_id AND s.id=t.project_id WHERE t.owner_id=$1 AND s.stopped_sharing)
		FROM projects WHERE owner_id=$1`, owner).Scan(&active, &total, &stopped, &stoppedTasks); err != nil {
		return internal(err)
	}
	if active >= maxActiveProjects || total >= maxTotalProjects {
		return exhausted(reasonProjectLimit, "you have reached the project limit")
	}
	// Kept rows have an allowance of their own. Without one, sharing and stopping
	// in turns could fill the disk.
	if stopped >= maxTotalProjects || stoppedTasks >= maxTotalTasks {
		return exhausted(reasonProjectLimit, "you have stopped sharing too many projects lately")
	}
	return nil
}

func (s *server) project(ctx context.Context, user, owner, id string) (*pb.Project, error) {
	p, err := scanProject(s.db.QueryRowContext(ctx, projectQuery+` AND p.owner_id=$2 AND p.id=$3`, user, owner, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, missing("project")
	}
	if err != nil {
		return nil, internal(err)
	}
	return p, nil
}

// RenameProject replaces the content of a project. The name is in there.
func (s *server) RenameProject(ctx context.Context, req *pb.RenameProjectRequest) (*pb.Project, error) {
	if err := validProjectContent(req.Content); err != nil {
		return nil, err
	}
	owner := userID(ctx)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, owner, owner, req.ProjectId); err != nil {
		return nil, err
	}
	version, err := needProjectKey(ctx, tx, owner, req.ProjectId, req.KeyId)
	if err != nil {
		return nil, err
	}
	if version != req.Version {
		return nil, projectChanged()
	}
	_, err = tx.ExecContext(ctx, `UPDATE projects SET content=$3,version=version+1 WHERE owner_id=$1 AND id=$2`, owner, req.ProjectId, req.Content)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return s.project(ctx, owner, owner, req.ProjectId)
}

func token() string { return newID() + newID() }
func (s *server) DeleteProject(ctx context.Context, req *pb.ProjectRequest) (*pb.DeleteProjectResponse, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	var exists bool
	if err = tx.QueryRowContext(ctx, `SELECT true FROM projects WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL AND moved_at IS NULL FOR UPDATE`, userID(ctx), req.ProjectId).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, missing("project")
	}
	if err != nil {
		return nil, internal(err)
	}
	u := token()
	_, err = tx.ExecContext(ctx, `UPDATE projects SET deleted_at=now(),undo_token=$3,undo_expires_at=now()+interval '5 seconds' WHERE owner_id=$1 AND id=$2`, userID(ctx), req.ProjectId, u)
	if err == nil {
		_, err = tx.ExecContext(ctx, `UPDATE tasks SET deleted_at=now(),undo_token=$3,undo_expires_at=now()+interval '5 seconds' WHERE owner_id=$1 AND project_id=$2 AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM projects p WHERE p.owner_id=$1 AND p.id=tasks.project_id AND p.owner_id=tasks.owner_id)`, userID(ctx), req.ProjectId, u)
	}
	if err != nil {
		return nil, internal(err)
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &pb.DeleteProjectResponse{UndoToken: u}, nil
}

func (s *server) UndoDeleteProject(ctx context.Context, req *pb.UndoDeleteRequest) (*emptypb.Empty, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE projects SET deleted_at=NULL,undo_token=NULL,undo_expires_at=NULL WHERE owner_id=$1 AND undo_token=$2 AND moved_at IS NULL AND undo_expires_at>now()`, userID(ctx), req.UndoToken)
	if err != nil {
		return nil, internal(err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return nil, missing("undo window")
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET deleted_at=NULL,undo_token=NULL,undo_expires_at=NULL WHERE owner_id=$1 AND undo_token=$2 AND deleted_at IS NOT NULL AND undo_expires_at>now() AND EXISTS (SELECT 1 FROM projects p WHERE p.owner_id=$1 AND p.id=tasks.project_id AND p.owner_id=tasks.owner_id)`, userID(ctx), req.UndoToken)
	if err != nil {
		return nil, internal(err)
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}

const taskSelect = `SELECT t.id,t.project_id,t.content,t.column_id,t.position,t.created_at,t.updated_at,t.version,COALESCE(u.name,'')
	FROM tasks t JOIN projects p ON p.id=t.project_id AND p.owner_id=t.owner_id
	LEFT JOIN users u ON u.id=COALESCE(t.created_by,t.owner_id)
	WHERE t.deleted_at IS NULL AND p.deleted_at IS NULL`

const taskQuery = taskSelect + ` AND p.moved_at IS NULL`

// boardOrder sorts the tasks of the project $2 of the owner $1 as its board shows
// them. Without a reference to the task, the inner query runs only once.
const boardOrder = `array_position((SELECT array_agg(c.value->>'id' ORDER BY c.n) FROM projects b,jsonb_array_elements(b.columns) WITH ORDINALITY c(value,n) WHERE b.owner_id=$1 AND b.id=$2),t.column_id),t.position,t.created_at,t.id`

// homeOrder is the same for the tasks of several projects.
const homeOrder = `(SELECT c.n FROM jsonb_array_elements(p.columns) WITH ORDINALITY c(value,n) WHERE c.value->>'id'=t.column_id),t.position,t.created_at,t.id`

func scanTask(r row) (*pb.Task, error) {
	t := &pb.Task{}
	if err := r.Scan(&t.Id, &t.ProjectId, &t.Content, &t.ColumnId, &t.Position, &t.CreatedAt, &t.UpdatedAt, &t.Version, &t.CreatedByName); err != nil {
		return nil, err
	}
	return t, nil
}

func readTasks(ctx context.Context, q querier, query string, args ...any) ([]*pb.Task, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()
	var out []*pb.Task
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, internal(err)
		}
		out = append(out, t)
	}
	if err = rows.Err(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}

func (s *server) ListTasks(ctx context.Context, req *pb.ListTasksRequest) (*pb.ListTasksResponse, error) {
	owner, err := s.projectOwner(ctx, userID(ctx), req.ProjectId)
	if err != nil {
		return nil, err
	}
	if err = s.makeRoomForProject(ctx, owner, req.ProjectId); err != nil {
		return nil, err
	}
	tasks, err := readTasks(ctx, s.db, taskQuery+` AND t.owner_id=$1 AND t.project_id=$2 ORDER BY `+boardOrder, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	return &pb.ListTasksResponse{Tasks: tasks}, nil
}

// countedTasks are those that count towards the limit of the owner in $1. Tasks
// that moved to the owner's browser do not.
const countedTasks = ` FROM tasks t JOIN projects p ON p.owner_id=t.owner_id AND p.id=t.project_id WHERE t.owner_id=$1 AND p.moved_at IS NULL`

// checkProjectSize refuses content that makes a project too large. The content of a
// task may always get smaller, so that a project that is too large already can
// still be tidied up. The caller has locked the project. taskID is empty for a new task.
func checkProjectSize(ctx context.Context, tx *sql.Tx, owner, projectID, taskID string, size int) error {
	var others, before int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(sum(octet_length(content)) FILTER (WHERE id<>$3),0),COALESCE(sum(octet_length(content)) FILTER (WHERE id=$3),0)
		FROM tasks WHERE owner_id=$1 AND project_id=$2 AND deleted_at IS NULL`, owner, projectID, taskID).Scan(&others, &before); err != nil {
		return internal(err)
	}
	if size > before && others+size > maxProjectTasksBytes {
		return exhausted(reasonTooLarge, "the tasks of this project take up too much space")
	}
	return nil
}

func (s *server) CreateTask(ctx context.Context, req *pb.CreateTaskRequest) (*pb.Task, error) {
	if err := validTaskContent(req.Content); err != nil {
		return nil, err
	}
	user := userID(ctx)
	owner, err := s.projectOwner(ctx, user, req.ProjectId)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, user, owner, req.ProjectId); err != nil {
		return nil, err
	}
	if _, err = needProjectKey(ctx, tx, owner, req.ProjectId, req.KeyId); err != nil {
		return nil, err
	}
	var active, total int
	if err = tx.QueryRowContext(ctx, `SELECT count(*) FILTER (WHERE t.project_id=$2 AND t.deleted_at IS NULL),count(*)`+countedTasks, owner, req.ProjectId).Scan(&active, &total); err != nil {
		return nil, internal(err)
	}
	if active >= maxActiveTasks || total >= maxTotalTasks {
		return nil, exhausted(reasonTaskLimit, "this project has reached the task limit")
	}
	if err = checkProjectSize(ctx, tx, owner, req.ProjectId, "", len(req.Content)); err != nil {
		return nil, err
	}
	columns, err := columnsOf(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	column := req.ColumnId
	if column == "" {
		column = columns.FirstOpen()
	}
	if !columns.Has(column) {
		return nil, columnsChanged()
	}
	pos, err := endOf(ctx, tx, owner, req.ProjectId, column)
	if err != nil {
		return nil, err
	}
	id := newID()
	_, err = tx.ExecContext(ctx, `INSERT INTO tasks(id,owner_id,project_id,content,column_id,position,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)`, id, owner, req.ProjectId, req.Content, column, pos, user)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return s.task(ctx, owner, id)
}

// task reads a task the caller has already been allowed to access.
func (s *server) task(ctx context.Context, owner, id string) (*pb.Task, error) {
	t, err := scanTask(s.db.QueryRowContext(ctx, taskQuery+` AND t.owner_id=$1 AND t.id=$2`, owner, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, missing("task")
	}
	if err != nil {
		return nil, internal(err)
	}
	return t, nil
}

func (s *server) UpdateTask(ctx context.Context, req *pb.UpdateTaskRequest) (*pb.Task, error) {
	if err := validTaskContent(req.Content); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	current, err := s.lockTask(ctx, tx, userID(ctx), req.TaskId)
	if err != nil {
		return nil, err
	}
	if _, err = needProjectKey(ctx, tx, current.owner, current.projectID, req.KeyId); err != nil {
		return nil, err
	}
	if current.version != req.Version {
		return nil, changedElsewhere()
	}
	if err = checkProjectSize(ctx, tx, current.owner, current.projectID, req.TaskId, len(req.Content)); err != nil {
		return nil, err
	}
	position := -1
	if req.ColumnId == "" {
		req.ColumnId = current.column
	}
	if current.column != req.ColumnId {
		if err = needColumn(ctx, tx, current.owner, current.projectID, req.ColumnId); err != nil {
			return nil, err
		}
		if position, err = endOf(ctx, tx, current.owner, current.projectID, req.ColumnId); err != nil {
			return nil, err
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET content=$2,column_id=$3,position=CASE WHEN $4 < 0 THEN position ELSE $4 END,version=version+1,updated_at=now() WHERE id=$1`, req.TaskId, req.Content, req.ColumnId, position)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return s.task(ctx, current.owner, req.TaskId)
}

func (s *server) MoveTask(ctx context.Context, req *pb.MoveTaskRequest) (*pb.Task, error) {
	if req.ColumnId == "" {
		return nil, invalid("task column is required")
	}
	// Before the change, which must not be refused once it is saved.
	if err := s.makeRoom(ctx, sizeOf+` AND EXISTS (SELECT 1 FROM tasks o WHERE o.id=$1 AND o.owner_id=p.owner_id AND o.project_id=p.id) AND `+memberOf("$2"), req.TaskId, userID(ctx)); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	current, err := s.lockTask(ctx, tx, userID(ctx), req.TaskId)
	if err != nil {
		return nil, err
	}
	if err = needColumn(ctx, tx, current.owner, current.projectID, req.ColumnId); err != nil {
		return nil, err
	}
	position, err := endOf(ctx, tx, current.owner, current.projectID, req.ColumnId)
	if err != nil {
		return nil, err
	}
	if err = setColumn(ctx, tx, req.TaskId, req.ColumnId, position); err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return s.task(ctx, current.owner, req.TaskId)
}

// Only a change of column is an edit; a new position alone is not.
func setColumn(ctx context.Context, tx *sql.Tx, taskID, column string, position int) error {
	_, err := tx.ExecContext(ctx, `UPDATE tasks SET column_id=$2,position=$3,version=version+CASE WHEN column_id<>$2 THEN 1 ELSE 0 END,updated_at=now() WHERE id=$1`, taskID, column, position)
	return err
}

// PlaceTask puts a task into a column at the place where the person dropped it.
func (s *server) PlaceTask(ctx context.Context, req *pb.PlaceTaskRequest) (*pb.ListTasksResponse, error) {
	if req.ColumnId == "" {
		return nil, invalid("task column is required")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	current, err := s.lockTask(ctx, tx, userID(ctx), req.TaskId)
	if err != nil {
		return nil, err
	}
	if err = needColumn(ctx, tx, current.owner, current.projectID, req.ColumnId); err != nil {
		return nil, err
	}
	tasks, err := readTasks(ctx, tx, strings.Replace(taskQuery, "t.content", "''::bytea", 1)+` AND t.owner_id=$1 AND t.project_id=$2 AND t.column_id=$3 AND t.id<>$4 ORDER BY `+boardOrder, current.owner, current.projectID, req.ColumnId, req.TaskId)
	if err != nil {
		return nil, internal(err)
	}
	others := make([]string, len(tasks))
	for i, t := range tasks {
		others[i] = t.Id
	}
	index := domain.PlaceInColumn(others, req.TaskId, req.SeenIds)
	if err = setColumn(ctx, tx, req.TaskId, req.ColumnId, index); err == nil {
		// Closes gaps and makes room for the task.
		_, err = tx.ExecContext(ctx, `UPDATE tasks SET position=o.n-1,updated_at=now() FROM unnest($1::text[]) WITH ORDINALITY o(id,n) WHERE tasks.id=o.id AND tasks.position<>o.n-1`, slices.Insert(others, index, req.TaskId))
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return s.ListTasks(ctx, &pb.ListTasksRequest{ProjectId: current.projectID})
}

func (s *server) DeleteTask(ctx context.Context, req *pb.TaskRequest) (*pb.DeleteProjectResponse, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	current, err := s.lockTask(ctx, tx, userID(ctx), req.TaskId)
	if err != nil {
		return nil, err
	}
	if req.Version != 0 && current.version != req.Version {
		return nil, changedElsewhere()
	}
	u := token()
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET deleted_at=now(),undo_token=$2,undo_expires_at=now()+interval '5 seconds' WHERE id=$1`, req.TaskId, u)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &pb.DeleteProjectResponse{UndoToken: u}, nil
}

// DeleteFinishedTasks deletes the tasks in the done column of a project.
func (s *server) DeleteFinishedTasks(ctx context.Context, req *pb.ProjectRequest) (*pb.DeleteFinishedTasksResponse, error) {
	user := userID(ctx)
	owner, err := s.projectOwner(ctx, user, req.ProjectId)
	if err != nil {
		return nil, err
	}
	if err = s.makeRoomForProject(ctx, owner, req.ProjectId); err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	if err = lockProject(ctx, tx, user, owner, req.ProjectId); err != nil {
		return nil, err
	}
	columns, err := columnsOf(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	done := ""
	for _, c := range columns {
		if c.Done {
			done = c.ID
		}
	}
	tasks, err := readTasks(ctx, tx, taskQuery+` AND t.owner_id=$1 AND t.project_id=$2 AND t.column_id=$3 ORDER BY `+boardOrder, owner, req.ProjectId, done)
	if err != nil {
		return nil, err
	}
	if len(tasks) == 0 {
		return &pb.DeleteFinishedTasksResponse{}, nil
	}
	u := token()
	_, err = tx.ExecContext(ctx, `UPDATE tasks SET deleted_at=now(),undo_token=$4,undo_expires_at=now()+interval '5 seconds' WHERE owner_id=$1 AND project_id=$2 AND column_id=$3 AND deleted_at IS NULL`, owner, req.ProjectId, done, u)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		return nil, internal(err)
	}
	return &pb.DeleteFinishedTasksResponse{Tasks: tasks, UndoToken: u}, nil
}

func (s *server) UndoDeleteTask(ctx context.Context, req *pb.UndoDeleteRequest) (*emptypb.Empty, error) {
	undo := missing("undo window")
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, internal(err)
	}
	defer tx.Rollback()
	var owner, projectID string
	err = tx.QueryRowContext(ctx, `SELECT owner_id,project_id FROM tasks WHERE undo_token=$1 AND deleted_at IS NOT NULL AND undo_expires_at>now() LIMIT 1`, req.UndoToken).Scan(&owner, &projectID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, undo
	}
	if err != nil {
		return nil, internal(err)
	}
	if err = lockProject(ctx, tx, userID(ctx), owner, projectID); err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, undo
		}
		return nil, err
	}
	columns, err := columnsOf(ctx, tx, owner, projectID)
	if err != nil {
		return nil, err
	}
	// The column may have been deleted in the meantime.
	end, err := endOf(ctx, tx, owner, projectID, columns.FirstOpen())
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(columns))
	for _, c := range columns {
		ids = append(ids, c.ID)
	}
	res, err := tx.ExecContext(ctx, `UPDATE tasks SET deleted_at=NULL,undo_token=NULL,undo_expires_at=NULL,updated_at=now(),
		column_id=CASE WHEN column_id=ANY($4) THEN column_id ELSE $5 END,position=CASE WHEN column_id=ANY($4) THEN position ELSE $6 END
		WHERE owner_id=$1 AND project_id=$2 AND undo_token=$3 AND deleted_at IS NOT NULL AND undo_expires_at>now()`, owner, projectID, req.UndoToken, ids, columns.FirstOpen(), end)
	if err != nil {
		return nil, internal(err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, undo
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return &emptypb.Empty{}, nil
}

func (s *server) GetHome(ctx context.Context, _ *emptypb.Empty) (*pb.HomeResponse, error) {
	projects, err := s.ListProjects(ctx, &emptypb.Empty{})
	if err != nil {
		return nil, err
	}
	if err = s.makeRoom(ctx, sizeOf+` AND p.moved_at IS NULL AND `+memberOf("$1"), userID(ctx)); err != nil {
		return nil, err
	}
	tasks, err := readTasks(ctx, s.db, taskQuery+` AND NOT p.columns @> jsonb_build_array(jsonb_build_object('id',t.column_id,'done',true)) AND `+memberOf("$1")+` ORDER BY t.project_id,`+homeOrder, userID(ctx))
	if err != nil {
		return nil, err
	}
	return &pb.HomeResponse{Projects: projects.Projects, OpenTasks: tasks}, nil
}

func tokenAuthenticator(verifier *oidc.IDTokenVerifier, expectedIssuer string) authenticator {
	limits := newCallLimits()
	return func(ctx context.Context, method string) (context.Context, error) {
		md, _ := metadata.FromIncomingContext(ctx)
		values := md.Get("authorization")
		if len(values) != 1 || !strings.HasPrefix(values[0], "Bearer ") {
			return nil, status.Error(codes.Unauthenticated, "missing bearer token")
		}
		tok := strings.TrimSpace(strings.TrimPrefix(values[0], "Bearer "))
		idToken, err := verifier.Verify(ctx, tok)
		if err != nil || idToken.Issuer != expectedIssuer {
			return nil, status.Error(codes.Unauthenticated, "invalid bearer token")
		}
		if !limits.allow(idToken.Subject, method, time.Now()) {
			return nil, exhausted(reasonRateLimited, "too many requests, try again in a moment")
		}
		var claims struct {
			Name     string `json:"name"`
			Email    string `json:"email"`
			Username string `json:"preferred_username"`
			Session  string `json:"sid"`
			AuthTime int64  `json:"auth_time"`
		}
		if err = idToken.Claims(&claims); err != nil {
			return nil, status.Error(codes.Unauthenticated, "invalid bearer token")
		}
		if claims.Name == "" {
			claims.Name = claims.Username
		}
		who := identity{id: idToken.Subject, name: claims.Name, email: claims.Email, session: claims.Session, signedInAt: claims.AuthTime}
		return context.WithValue(ctx, identityKey{}, who), nil
	}
}

// signInEnded is whether another device has signed out the sign-in in $2 and $3,
// or the account in $1 was deleted since.
const signInEnded = `COALESCE(accounts.signed_out_at>=to_timestamp($2::bigint) AND (accounts.kept_session='' OR accounts.kept_session<>$3),false)`

// refuseSignedOut ends sign-ins that another device has signed out, and those of
// deleted accounts. The sign-in service would go on renewing the tokens of the
// first. Renewing changes neither the session nor the time of a sign-in.
func refuseSignedOut(db *sql.DB, authenticate authenticator) authenticator {
	return func(ctx context.Context, method string) (context.Context, error) {
		ctx, err := authenticate(ctx, method)
		if err != nil {
			return nil, err
		}
		who := caller(ctx)
		var ended, deleted bool
		err = db.QueryRowContext(ctx, `SELECT `+signInEnded+`,kept_session='' FROM accounts WHERE id=$1`, who.id, who.signedInAt, who.session).Scan(&ended, &deleted)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, internal(err)
		}
		// Deleting an account can be repeated until it has worked.
		if ended && !(deleted && method == pb.SoloBoard_DeleteAccount_FullMethodName) {
			return nil, signedOut()
		}
		return ctx, nil
	}
}
