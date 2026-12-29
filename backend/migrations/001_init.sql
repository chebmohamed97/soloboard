CREATE TABLE IF NOT EXISTS projects (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  color text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  undo_token text,
  undo_expires_at timestamptz
);

CREATE TABLE IF NOT EXISTS tasks (
  id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES projects(id),
  title text NOT NULL CHECK (length(trim(title)) > 0),
  description text NOT NULL DEFAULT '',
  due_date date,
  status smallint NOT NULL DEFAULT 1 CHECK (status BETWEEN 1 AND 4),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  undo_token text,
  undo_expires_at timestamptz
);

CREATE INDEX IF NOT EXISTS tasks_project_board_idx ON tasks(project_id, status, position) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS projects_active_idx ON projects(created_at) WHERE deleted_at IS NULL;

-- Every installation has a permanent inbox project for tasks without a project.
INSERT INTO projects(id,name,color)
VALUES ('workspace','Workspace','#7c79c9')
ON CONFLICT (id) DO NOTHING;
