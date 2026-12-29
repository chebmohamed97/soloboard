-- Changing the recovery key can sign out the account's other devices: sign-ins
-- from before signed_out_at are refused, except for the session kept_session.
ALTER TABLE accounts ADD COLUMN signed_out_at timestamptz;
ALTER TABLE accounts ADD COLUMN kept_session text NOT NULL DEFAULT '';
