-- Shared projects no longer have a passcode. Their key is in the invite links,
-- and in project_keys for people with a recovery key. See
-- SPEC-shared-encryption.md.
ALTER TABLE projects
  DROP COLUMN passcode_salt,
  DROP COLUMN sealed_key;
