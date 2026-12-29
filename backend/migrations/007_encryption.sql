-- Everything the browsers store here is encrypted from now on, so what could be
-- read is deleted: backups, synced copies, and personal projects that were
-- waiting for the one-time move into a browser or went through it. Projects that
-- somebody shares or stopped sharing stay.
DELETE FROM backups;
DELETE FROM synced_copies;

CREATE TEMPORARY TABLE leftover ON COMMIT DROP AS
  SELECT p.owner_id, p.id FROM projects p
  WHERE NOT p.stopped_sharing AND (p.moved_at IS NOT NULL OR (
    p.share_request_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.owner_id=p.owner_id AND m.project_id=p.id)
    AND NOT EXISTS (SELECT 1 FROM project_invites i WHERE i.owner_id=p.owner_id AND i.project_id=p.id AND i.used_at IS NULL AND i.expires_at>now())));
DELETE FROM tasks t USING leftover l WHERE t.owner_id=l.owner_id AND t.project_id=l.id;
DELETE FROM projects p USING leftover l WHERE p.owner_id=l.owner_id AND p.id=l.id;

ALTER TABLE accounts DROP COLUMN moved_at, DROP COLUMN moved_snapshot;
-- Names the account's recovery key without revealing it. Empty until there is one.
ALTER TABLE accounts ADD COLUMN key_id text NOT NULL DEFAULT '';
-- The key that the document is encrypted with.
ALTER TABLE backups ADD COLUMN key_id text NOT NULL CHECK (key_id<>'');
ALTER TABLE synced_copies ADD COLUMN key_id text NOT NULL CHECK (key_id<>'');
