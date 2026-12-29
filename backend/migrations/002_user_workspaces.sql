-- Existing rows remain intact under a reserved owner until an administrator assigns them.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT 'legacy-unassigned';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT 'legacy-unassigned';
UPDATE tasks t SET owner_id=p.owner_id FROM projects p WHERE t.project_id=p.id AND t.owner_id='legacy-unassigned';

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_project_id_fkey;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_pkey;
ALTER TABLE projects ADD CONSTRAINT projects_pkey PRIMARY KEY (owner_id, id);
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_project_owner_fkey;
ALTER TABLE tasks ADD CONSTRAINT tasks_project_owner_fkey FOREIGN KEY (owner_id, project_id) REFERENCES projects(owner_id, id);
