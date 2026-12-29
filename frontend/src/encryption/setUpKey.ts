import { local } from '../store';
import { updateDevice } from '../store/device';
import { keyFor } from './keyStore';

// Sync needs an encryption key. A browser that has it on without one, because it
// was turned on before there were keys or because the key was removed, stops it
// here. The tasks stay, and a notice offers to go on.
export async function turnOffWithoutKey() {
  const { mode, data: { sync } } = local.snapshot();
  if (mode !== 'stored' || !sync || keyFor(sync.account)) return;
  // First, so that the notice is there even if the page is closed in between.
  updateDevice({ setUpKey: 'sync' });
  // If this cannot be stored, sync says that it is paused instead.
  await local.rewrite(data => data.sync && !keyFor(data.sync.account) ? { projects: data.projects, tasks: data.tasks, notes: data.notes } : null).catch(() => undefined);
}
