-- Each project has its own columns, see SPEC-custom-columns.md. The default is
-- the board every project had before, and that new projects start with.
ALTER TABLE projects ADD COLUMN columns jsonb NOT NULL DEFAULT '[
  {"id":"todo","name":"To do","color":"gray","done":false},
  {"id":"progress","name":"In progress","color":"orange","done":false},
  {"id":"waiting","name":"Waiting","color":"purple","done":false},
  {"id":"done","name":"Done","color":"green","done":true}
]';

-- The status becomes the id of a column of the project.
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE tasks ALTER COLUMN status DROP DEFAULT;
ALTER TABLE tasks ALTER COLUMN status TYPE text USING CASE status WHEN 2 THEN 'progress' WHEN 3 THEN 'waiting' WHEN 4 THEN 'done' ELSE 'todo' END;
ALTER TABLE tasks RENAME COLUMN status TO column_id;
