import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backend, envoyUrl } from './env';

const directory = fileURLToPath(new URL('..', import.meta.url));

/** Runs docker compose on the test project only. */
export function compose(args: string[], show = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', '-p', 'sbtest-soloboard', '-f', 'docker-compose.yml', ...args], {
      cwd: directory, stdio: ['ignore', show ? 'inherit' : 'pipe', show ? 'inherit' : 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', chunk => { output += chunk; });
    child.stderr?.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`docker compose ${args.join(' ')} failed (${code})\n${output}`)));
  });
}

/** True when a call travels through envoy to the backend and is refused for having no token. */
export async function backendAnswers(envoy = envoyUrl): Promise<boolean> {
  try {
    const response = await fetch(`${envoy}/soloboard.v1.SoloBoard/ListProjects`, {
      method: 'POST', headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' }, body: new Uint8Array(5),
      signal: AbortSignal.timeout(2000),
    });
    return (response.headers.get('grpc-status') ?? (await response.text()).match(/grpc-status:\s*(\d+)/)?.[1]) === '16';
  } catch { return false; }
}

async function waitForBackend(timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (!await backendAnswers()) {
    if (Date.now() > deadline) throw new Error('The test backend does not answer through envoy.');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

let stopped = false;

/** Stops the backend container of this runner. The test fixture starts it again after the test. */
export async function stopBackend() {
  stopped = true;
  await compose(['stop', '-t', '1', backend]);
}

/** Starts the backend and waits until it answers through envoy. */
export async function startBackend() {
  await compose(['start', backend]);
  await waitForBackend();
  stopped = false;
}

/** Also clears the rate limits, which the backend keeps in memory. */
export async function restartBackend() {
  await stopBackend();
  await startBackend();
}

export async function ensureBackend() {
  if (stopped) await startBackend();
}
