package main

import (
	"context"
	"log"
	"time"
)

// keepPurging removes deleted rows for as long as the server runs.
func (s *server) keepPurging() {
	for {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		if err := s.purgeDeleted(ctx); err != nil {
			log.Printf("remove deleted tasks and projects: %v", err)
		}
		cancel()
		time.Sleep(purgeInterval)
	}
}

// purgeDeleted removes tasks and projects for good once they can no longer be
// undone. Until then they count towards the limits.
func (s *server) purgeDeleted(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The address in an invite goes with it. A used one has none, and stays for
	// members who open their link again.
	if _, err = tx.ExecContext(ctx, `DELETE FROM project_invites WHERE used_at IS NULL AND expires_at<now()`); err != nil {
		return err
	}
	const old = `deleted_at<now()-make_interval(secs=>$1)`
	for _, step := range []struct {
		query string
		after time.Duration
	}{
		{`DELETE FROM tasks WHERE ` + old, deletedRetention},
		{`DELETE FROM project_keys k USING projects p WHERE p.owner_id=k.owner_id AND p.id=k.project_id
			AND p.` + old, deletedRetention},
		// A project leaves an empty row for a while. Repeating the request that shared it would otherwise bring it back.
		{`UPDATE projects SET content='',undo_token=NULL,undo_expires_at=NULL
			WHERE ` + old + ` AND moved_at IS NULL AND undo_token IS NOT NULL`, deletedRetention},
		{`DELETE FROM projects p WHERE ` + old + ` AND moved_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.owner_id=p.owner_id AND t.project_id=p.id)`, stoppedRetentionDays * 24 * time.Hour},
	} {
		if _, err = tx.ExecContext(ctx, step.query, step.after.Seconds()); err != nil {
			return err
		}
	}
	return tx.Commit()
}
