import { partsOf, runners } from './env';
import { backendAnswers, compose } from './stack';

export default async function globalSetup() {
  const all = Array.from({ length: runners }, (_, i) => partsOf(i));
  const answer = async () => (await Promise.all(all.map(parts => backendAnswers(parts.envoyUrl)))).every(Boolean);
  if (await answer()) return;
  // An interrupted run can leave only a backend stopped.
  await compose(['up', '--detach', '--no-recreate', '--no-build', '--wait', ...all.map(parts => parts.backend)]).then(async () => {
    if (!await answer()) throw new Error('A backend does not answer through envoy.');
  }).catch(error => { throw new Error('The test stack is not running. Start it with `bun run up`.', { cause: error }); });
}
