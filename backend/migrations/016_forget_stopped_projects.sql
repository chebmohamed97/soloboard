-- The server now deletes a stopped project when the browser says that it saved
-- it. Browsers that saved one before this never say so, so the old copies go
-- here. Their empty rows stay, like those of other deleted projects.
WITH gone AS (
  UPDATE projects SET content='',moved_at=NULL,stopped_sharing=false,deleted_at=now(),undo_token=NULL,undo_expires_at=NULL
  WHERE stopped_sharing RETURNING owner_id,id)
DELETE FROM tasks t USING gone g WHERE t.owner_id=g.owner_id AND t.project_id=g.id;
