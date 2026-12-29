-- The browser encrypts the content of shared projects, see
-- SPEC-shared-encryption.md. What was stored in readable form is deleted.
DELETE FROM tasks;
DELETE FROM projects;

ALTER TABLE projects
  DROP COLUMN name,
  ALTER COLUMN columns DROP DEFAULT,
  ADD COLUMN content bytea NOT NULL,
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD COLUMN key_id text NOT NULL,
  ADD COLUMN passcode_salt bytea NOT NULL,
  ADD COLUMN sealed_key bytea NOT NULL;

ALTER TABLE tasks
  DROP COLUMN title,
  DROP COLUMN description,
  DROP COLUMN due_date,
  DROP COLUMN subtasks,
  ADD COLUMN content bytea NOT NULL;
