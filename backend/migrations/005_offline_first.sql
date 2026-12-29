-- Rows whose content now lives in the owner's browser. They are kept, but no
-- longer count as existing.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS moved_at timestamptz;
-- Set when the project left through StopSharing, which the owner can repeat.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS stopped_sharing boolean NOT NULL DEFAULT false;
-- Set for projects that came from a browser to be shared. They are online on
-- purpose, so they never count as personal data that still has to move.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS share_request_id text;
CREATE UNIQUE INDEX IF NOT EXISTS projects_share_request ON projects(owner_id, share_request_id) WHERE share_request_id IS NOT NULL;

-- Also locked to serialise writes that count towards an account's limits.
CREATE TABLE IF NOT EXISTS accounts (
  id text PRIMARY KEY,
  moved_at timestamptz,
  moved_snapshot text
);

CREATE TABLE IF NOT EXISTS backups (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  -- Empty for backups of the synced copy.
  device_id text NOT NULL,
  device_label text NOT NULL,
  day date NOT NULL,
  updated_at timestamptz NOT NULL,
  project_count integer NOT NULL,
  task_count integer NOT NULL,
  document bytea NOT NULL,
  UNIQUE (owner_id, device_id, day)
);

CREATE TABLE IF NOT EXISTS synced_copies (
  owner_id text PRIMARY KEY,
  copy_id text NOT NULL,
  revision bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  document bytea NOT NULL
);

-- Documents are already compressed.
ALTER TABLE backups ALTER COLUMN document SET STORAGE EXTERNAL;
ALTER TABLE synced_copies ALTER COLUMN document SET STORAGE EXTERNAL;
