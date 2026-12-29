-- An invite is for one address, and members can edit or only view. See
-- SPEC-shared-encryption.md. Open invites from before name nobody.
DELETE FROM project_invites WHERE used_at IS NULL;

-- The address is emptied when the invite is used.
ALTER TABLE project_invites
  ADD COLUMN email text NOT NULL DEFAULT '',
  ADD COLUMN role text NOT NULL DEFAULT 'editor' CHECK (role IN ('editor','viewer'));
ALTER TABLE project_invites ALTER COLUMN email DROP DEFAULT, ALTER COLUMN role DROP DEFAULT;
CREATE UNIQUE INDEX project_invites_open ON project_invites(owner_id,project_id,email) WHERE used_at IS NULL;

ALTER TABLE project_members ADD COLUMN role text NOT NULL DEFAULT 'editor' CHECK (role IN ('editor','viewer'));
ALTER TABLE project_members ALTER COLUMN role DROP DEFAULT;
