import { backupFileName, buildBackup } from './backup';
import { isoDay } from '../domain/dates';
import { updateDevice } from '../store/device';
import { local } from '../store';

export function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Some browsers only read the address after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Returns the name of the file.
export function exportBackup() {
  const name = backupFileName(isoDay());
  download(name, JSON.stringify(buildBackup(local.snapshot().data), null, 2), 'application/json');
  updateDevice({ lastExportAt: new Date().toISOString() });
  return name;
}

// Exactly what is stored, for data that this version cannot read.
export const downloadRaw = () => download(`soloboard-raw-data-${isoDay()}.txt`, local.raw() ?? '', 'text/plain');
