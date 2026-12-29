-- For each owner and member with a recovery key, the key of the project
-- encrypted with it. key_id names the recovery key, not the key of the project.
CREATE TABLE project_keys (
  owner_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  key_id text NOT NULL,
  sealed_key bytea NOT NULL,
  PRIMARY KEY (owner_id,project_id,user_id),
  FOREIGN KEY (owner_id,project_id) REFERENCES projects(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX project_keys_user ON project_keys(user_id);
