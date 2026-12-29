import { createHash, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { databaseUrl, users, type UserName } from './env';
import { forgetSeededKeys, keyOf, newProjectKey, openTask, projectKeyId, rememberSeededKey, sealContent, type TaskText } from './shared';

/** Runs one SQL statement on the test database and returns its rows. */
export async function sql<T extends pg.QueryResultRow = pg.QueryResultRow>(query: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try { return (await client.query<T>(query, values)).rows; } finally { await client.end(); }
}

/** Empties every table, including ones added by later migrations. */
export async function resetDatabase() {
  forgetSeededKeys();
  const tables = await sql<{ name: string }>(`SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations'`);
  if (tables.length) await sql(`TRUNCATE ${tables.map(t => t.name).join(',')} CASCADE`);
}

export const newId = () => randomBytes(16).toString('hex');

type Subtask = { id: string; title: string; done: boolean };
export type SeedTask = { title: string; description?: string; due?: string; status?: string; subtasks?: Subtask[]; deleted?: boolean; createdBy?: UserName };
export type SeededProject = { id: string; name: string; tasks: { id: string; title: string }[] };

export async function seedUser(name: UserName) {
  const { id, email, name: fullName } = users[name];
  await sql(`INSERT INTO users(id,email,name) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING`, [id, email, fullName]);
}

const columns = [
  { id: 'todo', color: 'gray', done: false }, { id: 'progress', color: 'orange', done: false },
  { id: 'waiting', color: 'purple', done: false }, { id: 'done', color: 'green', done: true },
];
export const columnNames = { todo: 'To do', progress: 'In progress', waiting: 'Waiting', done: 'Done' };

/** Creates an online project, encrypted like the app does it. The owner is a test user, or the id of somebody who has signed in. It gets the default columns. Positions follow the order within each status. */
export async function seedProject(owner: string, project: { id?: string; name: string; color?: string; tasks?: SeedTask[] }): Promise<SeededProject> {
  const known = owner in users, ownerId = known ? users[owner as UserName].id : owner;
  if (known) await seedUser(owner as UserName);
  const id = project.id ?? newId();
  const key = newProjectKey();
  rememberSeededKey(id, key);
  await sql(`INSERT INTO projects(owner_id,id,color,columns,content,key_id) VALUES($1,$2,$3,$4,$5,$6)`,
    [ownerId, id, project.color ?? '#62a786', JSON.stringify(columns), sealContent({ name: project.name, columns: columnNames }, key, 'project'), projectKeyId(key)]);
  const next: Record<string, number> = {};
  const tasks: SeededProject['tasks'] = [];
  for (const task of project.tasks ?? []) {
    const taskId = newId();
    const status = task.status ?? 'todo';
    const position = next[status] ?? 0;
    if (!task.deleted) next[status] = position + 1;
    await sql(`INSERT INTO tasks(owner_id,id,project_id,content,column_id,position,created_by,deleted_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8 THEN now() END)`,
    [ownerId, taskId, id, sealContent({ title: task.title, description: task.description ?? '', ...(task.due ? { due: task.due } : {}), subtasks: task.subtasks ?? [] }, key, 'task'), status, position, task.createdBy ? users[task.createdBy].id : ownerId, task.deleted ?? false]);
    if (!task.deleted) tasks.push({ id: taskId, title: task.title });
  }
  return { id, name: project.name, tasks };
}

export async function seedMember(owner: string, projectId: string, member: UserName, role: 'editor' | 'viewer' = 'editor') {
  await seedUser(member);
  await sql(`INSERT INTO project_members(owner_id,project_id,user_id,role) VALUES($1,$2,$3,$4)`, [owner in users ? users[owner as UserName].id : owner, projectId, users[member].id, role]);
}

export type StoredTask = TaskText & { id: string; column: string; version: number; deleted: boolean };
/** Reads the tasks of an online project from the database, in board order. Give the page of its owner if the app made it. */
export async function onlineTasks(projectId: string, page?: Page): Promise<StoredTask[]> {
  const key = await keyOf(projectId, page);
  const rows = await sql<{ id: string; column_id: string; version: number; content: Buffer; deleted: boolean }>(
    `SELECT id,column_id,version,content,deleted_at IS NOT NULL AS deleted FROM tasks WHERE project_id=$1 ORDER BY array_position(ARRAY['todo','progress','waiting','done'],column_id),position`, [projectId]);
  return rows.map(row => ({ ...openTask(row.content, key), id: row.id, column: row.column_id, version: row.version, deleted: row.deleted }));
}
/** Changes the text of a task like somebody else would. */
export async function changeOnlineTask(projectId: string, taskId: string, change: Partial<TaskText>) {
  const key = await keyOf(projectId);
  const [{ content }] = await sql<{ content: Buffer }>('SELECT content FROM tasks WHERE id=$1', [taskId]);
  await sql('UPDATE tasks SET content=$1, version=version+1, updated_at=now() WHERE id=$2', [sealContent({ ...openTask(content, key), ...change }, key, 'task'), taskId]);
}

/** Creates an unused invite for an address. Returns its token, and the link that also has the key of the project. */
export async function seedInvite(owner: UserName, projectId: string, email: string, role: 'editor' | 'viewer' = 'editor') {
  const token = newId() + newId();
  await sql(`INSERT INTO project_invites(token_hash,owner_id,project_id,expires_at,email,role) VALUES($1,$2,$3,now()+interval '7 days',$4,$5)`,
    [createHash('sha256').update(token).digest('hex'), users[owner].id, projectId, email, role]);
  return { token, link: `/?invite=${token}#project-key=${await keyOf(projectId)}` };
}

/** Two projects of the owner that are online: `shared` has a member, and `invited` has an open invite for carol. */
export async function seedSharedProjects(owner: UserName, member: UserName) {
  const shared = await seedProject(owner, { name: 'Old shared project', color: '#5e9db5', tasks: [
    { title: 'Old shared task' },
    { title: 'Old shared task by the member', createdBy: member },
  ] });
  await seedMember(owner, shared.id, member);
  const invited = await seedProject(owner, { name: 'Old invited project', color: '#d16c7b', tasks: [{ title: 'Old invited task' }] });
  const invite = await seedInvite(owner, invited.id, users.carol.email);
  return { shared, invited, invite };
}
