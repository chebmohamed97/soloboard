import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { partsOf, runners, testPassword, usersOf } from '../helpers/env';
import { backendAnswers, compose } from '../helpers/stack';

const all = Array.from({ length: runners }, (_, i) => i);

// Derived on every start, so that the tests always use the real client, token
// and session settings.
function writeRealm() {
  const realm = JSON.parse(readFileSync(new URL('../../infra/keycloak/realm-export.json', import.meta.url), 'utf8'));
  const client = realm.clients.find((c: { clientId: string }) => c.clientId === 'soloboard-web');
  if (!client) throw new Error('infra/keycloak/realm-export.json has no soloboard-web client');
  const addresses = all.map(runner => partsOf(runner).appUrl);
  Object.assign(client, { rootUrl: addresses[0], redirectUris: addresses.map(url => `${url}/*`), webOrigins: addresses });
  realm.users = all.flatMap(usersOf).map(user => ({
    ...user, enabled: true, emailVerified: true,
    credentials: [{ type: 'password', value: testPassword, temporary: false }],
    // Imported users do not get the default roles, and offline tokens need one.
    realmRoles: ['default-roles-soloboard'],
  }));
  const directory = new URL('../.generated/', import.meta.url);
  mkdirSync(directory, { recursive: true });
  writeFileSync(new URL('realm.json', directory), JSON.stringify(realm, null, 2));
}

const down = () => compose(['down', '--volumes', '--remove-orphans', '--rmi', 'local', '--timeout', '2'], true);

const command = process.argv[2];
if (command === 'up') {
  writeRealm();
  await down();
  await compose(['up', '--detach', '--build', '--wait', '--wait-timeout', '240'], true);
  await compose(['run', '--rm', '--no-deps', 'keycloak-config'], true);
  for (const runner of all) if (!await backendAnswers(partsOf(runner).envoyUrl)) throw new Error('The containers are healthy, but the backend does not answer through envoy.');
  console.log('The test stack is ready. Run `bun run test` or `bun run dev`, then `bun run down`.');
} else if (command === 'down') {
  await down();
} else {
  console.error('Usage: bun scripts/stack.ts up|down');
  process.exit(1);
}
