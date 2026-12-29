-- Only the synced copy is backed up, so an account has one backup per day.
DELETE FROM backups WHERE device_id<>'';
-- Also drops the unique constraint that these columns were part of.
ALTER TABLE backups DROP COLUMN device_id, DROP COLUMN device_label;
ALTER TABLE backups ADD UNIQUE (owner_id, day);
