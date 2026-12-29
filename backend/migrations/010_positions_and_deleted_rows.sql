-- A task could be given any position. After the highest possible one, nothing
-- could be added to its column.
UPDATE tasks t SET position=o.n
FROM (SELECT id,row_number() OVER (PARTITION BY owner_id,project_id,column_id ORDER BY position,created_at,id)-1 AS n FROM tasks) o
WHERE t.id=o.id AND t.position<>o.n;
-- For purgeDeleted.
CREATE INDEX tasks_deleted ON tasks(deleted_at) WHERE deleted_at IS NOT NULL;
