import overrides from '../keycloak/realm-overrides.json' with { type: 'json' };

/** How many tests run at the same time. Each runner has its own address of the app, envoy, backend, database and users. */
export const runners = 2;

// The ports and names are repeated in docker-compose.yml. The first runner has the plain ones.
export const partsOf = (runner: number) => ({
  appUrl: `http://localhost:${18473 + runner}`,
  envoyUrl: `http://127.0.0.1:${18481 + runner}`,
  // Where agents connect. The app's address passes /mcp on to it, like the public one does.
  mcpUrl: `http://127.0.0.1:${18452 + runner}`,
  databaseUrl: `postgres://soloboard:test-only-postgres@127.0.0.1:18432/soloboard${runner || ''}`,
  backend: `backend${runner || ''}`,
});

// Playwright numbers its workers. Outside of a test this is the first runner.
const runner = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
if (runner >= runners) throw new Error(`The test stack has parts for ${runners} runners only.`);
export const { appUrl, envoyUrl, mcpUrl, databaseUrl, backend } = partsOf(runner);

// Shared by all runners.
export const keycloakUrl = 'http://localhost:18490/auth';
export const mailUrl = 'http://localhost:18425';

// Every test user has this password. It exists only in the throwaway realm.
export const testPassword = 'test-only-password';

export type UserName = 'alice' | 'bob' | 'carol' | 'dave';
export type TestUser = { id: string; username: string; name: string; email: string };

/** The test users of a runner: alice for the first one, alice1 for the next. The id is what the backend stores as owner_id. */
export const usersOf = (runner: number) => overrides.users.map(user => runner ? {
  ...user, id: `${user.id.slice(0, -2)}${runner}${user.id.slice(-1)}`, username: `${user.username}${runner}`, email: user.email.replace('@', `${runner}@`),
} : user);

export const users = Object.fromEntries(usersOf(runner).map((user, i) =>
  [overrides.users[i].username, { id: user.id, username: user.username, name: `${user.firstName} ${user.lastName}`, email: user.email }],
)) as Record<UserName, TestUser>;
