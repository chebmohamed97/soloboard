import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { keycloakUrl, partsOf } from '../helpers/env';

// Serves the app from the working tree against the test stack. `bun run dev` keeps
// it open for trying things out by hand. The tests start it themselves with `build`:
// a page of the build loads several times faster than the 250 separate files of the dev server.
// `preview` serves that build again, for another runner.
const [, , mode, runner = '0'] = process.argv;
const { appUrl, envoyUrl } = partsOf(Number(runner));
const { hostname, port } = new URL(appUrl);
const run = (...args: string[]) => spawn('bun', ['--bun', '../frontend/node_modules/.bin/vite', ...args, '--config', 'vite.config.ts'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  stdio: 'inherit',
  env: {
    ...process.env,
    // For vite.config.ts.
    TEST_PARALLEL_INDEX: runner,
    SOLOBOARD_PROXY_TARGET: envoyUrl,
    VITE_KEYCLOAK_URL: keycloakUrl,
    VITE_KEYCLOAK_REALM: 'soloboard',
    VITE_KEYCLOAK_CLIENT_ID: 'soloboard-web',
  },
});
const address = ['--host', hostname, '--port', port, '--strictPort'];
let vite: ReturnType<typeof run>;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => vite.kill(signal));
if (mode === 'build') {
  vite = run('build', '--logLevel', 'warn');
  const [code] = await once(vite, 'close');
  if (code !== 0) process.exit(code ?? 1);
  vite = run('preview', ...address);
} else if (mode === 'preview') {
  // Vite would otherwise refuse a second server for the same project.
  vite = run('preview', ...address, '--bypass-lock');
} else vite = run(...address);
vite.on('close', code => process.exit(code ?? 0));
