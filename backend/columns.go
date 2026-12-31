package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	pb "github.com/soloboard/soloboard/backend/gen/soloboard/v1"
	"github.com/soloboard/soloboard/backend/internal/domain"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// jsonColumn scans a jsonb column into dest.
type jsonColumn struct{ dest any }

func (c jsonColumn) Scan(value any) error {
	switch data := value.(type) {
	case []byte:
		return json.Unmarshal(data, c.dest)
	case string:
		return json.Unmarshal([]byte(data), c.dest)
	}
	return errors.New("unexpected json column type")
}

func columnsFrom(in []*pb.Column) domain.Columns {
	out := make(domain.Columns, 0, len(in))
	for _, c := range in {
		out = append(out, domain.Column{ID: c.GetId(), Color: c.GetColor(), Done: c.GetDone()})
	}
	return out
}

func validColumns(in []*pb.Column) (domain.Columns, error) {
	columns := columnsFrom(in)
	if err := columns.Validate(); err != nil {
		return nil, invalid(err.Error())
	}
	return columns, nil
}

// columnsOf reads the columns of a project that the caller has locked.
func columnsOf(ctx context.Context, tx *sql.Tx, owner, projectID string) (domain.Columns, error) {
	var columns domain.Columns
	if err := tx.QueryRowContext(ctx, `SELECT columns FROM projects WHERE owner_id=$1 AND id=$2`, owner, projectID).Scan(jsonColumn{&columns}); err != nil {
		return nil, internal(err)
	}
	return columns, nil
}

// needColumn refuses to place a task in a column that the project no longer has.
func needColumn(ctx context.Context, tx *sql.Tx, owner, projectID, column string) error {
	columns, err := columnsOf(ctx, tx, owner, projectID)
	if err != nil {
		return err
	}
	if !columns.Has(column) {
		return columnsChanged()
	}
	return nil
}

// columnsChanged tells the client to reload before writing again.
func columnsChanged() error {
	return status.Error(codes.Aborted, "the columns of this project have changed")
}

// endOf is the position after the last task of a column.
func endOf(ctx context.Context, tx *sql.Tx, owner, projectID, column string) (position int, err error) {
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(max(position)+1,0) FROM tasks WHERE owner_id=$1 AND project_id=$2 AND column_id=$3 AND deleted_at IS NULL`, owner, projectID, column).Scan(&position); err != nil {
		return 0, internal(err)
	}
	return position, nil
}

// UpdateColumns replaces the columns of a project, and its content with their names. Tasks of a deleted column move
// to the end of the one named in Moves; without one, the edit was made before
// they were there and is refused.
func (s *server) UpdateColumns(ctx context.Context, req *pb.UpdateColumnsRequest) (*pb.ProjectWithTasks, error) {
	columns, err := validColumns(req.Columns)
	if err != nil {
		return nil, err
	}
	if err = validProjectContent(req.Content); err != nil {
		return nil, err
	}
	data, err := json.Marshal(columns)
	if err != nil {
		return nil, internal(err)
	}
	owner := userID(ctx)
	if err = s.makeRoomForProject(ctx, owner, req.ProjectId); err != nil {
		return nil, err
	}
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
	current, err := columnsOf(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	for _, c := range current {
		if columns.Has(c.ID) {
			continue
		}
		var used bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM tasks WHERE owner_id=$1 AND project_id=$2 AND column_id=$3 AND deleted_at IS NULL)`, owner, req.ProjectId, c.ID).Scan(&used); err != nil {
			return nil, internal(err)
		}
		if !used {
			continue
		}
		target := req.Moves[c.ID]
		if !columns.Has(target) {
			return nil, columnsChanged()
		}
		end, err := endOf(ctx, tx, owner, req.ProjectId, target)
		if err != nil {
			return nil, err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE tasks t SET column_id=$4,position=$5+o.n,version=version+1,updated_at=now()
			FROM (SELECT id,row_number() OVER (ORDER BY position,created_at,id)-1 AS n FROM tasks WHERE owner_id=$1 AND project_id=$2 AND column_id=$3 AND deleted_at IS NULL) o
			WHERE t.id=o.id`, owner, req.ProjectId, c.ID, target, end); err != nil {
			return nil, internal(err)
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE projects SET columns=$3,content=$4,version=version+1 WHERE owner_id=$1 AND id=$2`, owner, req.ProjectId, string(data), req.Content); err != nil {
		return nil, internal(err)
	}
	out, err := projectWithTasks(ctx, tx, owner, req.ProjectId)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, internal(err)
	}
	return out, nil
}
