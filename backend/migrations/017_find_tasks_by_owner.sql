-- For counting the tasks of an account, and for deleting its projects or all of
-- it. Without this, each of them reads the tasks of everyone. The column is
-- there for finding the end of a column, which uses this index too.
CREATE INDEX tasks_owner ON tasks(owner_id,project_id,column_id);
