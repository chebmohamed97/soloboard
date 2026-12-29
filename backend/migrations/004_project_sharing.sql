CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The owner is implied by projects.owner_id and is never listed here.
CREATE TABLE IF NOT EXISTS project_members (
  owner_id text NOT NULL,
  project_id text NOT NULL CHECK (project_id <> 'workspace'),
  user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, project_id, user_id),
  FOREIGN KEY (owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);

CREATE TABLE IF NOT EXISTS project_invites (
  token_hash text PRIMARY KEY,
  owner_id text NOT NULL,
  project_id text NOT NULL CHECK (project_id <> 'workspace'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  used_by text,
  FOREIGN KEY (owner_id, project_id) REFERENCES projects(owner_id, id) ON DELETE CASCADE
);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
