import { BackupError, buildBackup, parseBackup, type BackupDocument } from '../backup/backup';
import { schemaVersion } from '../store/schema';
import type { SyncState } from '../store/local';
import type { Board } from '../domain/types';

// A synced copy has the content of an export file, plus the latest upload of
// each device. That lets a device whose answer was lost tell that its upload
// arrived. Reading it as a backup ignores the addition.
export type Uploads = NonNullable<SyncState['uploads']>;
type SyncedDocument = BackupDocument & { uploads?: Uploads };

const maxDevices = 30;
const uploadId = /^[A-Za-z0-9_-]{1,64}$/;

export class DocumentError extends Error {
  constructor(readonly reason: 'newer' | 'invalid', message: string) { super(message); }
}

export const withUpload = (uploads: Uploads, device: string, id: string): Uploads => [...uploads.filter(([other]) => other !== device), [device, id] as [string, string]].slice(-maxDevices);

export const writeDocument = (board: Board, uploads: Uploads, now: Date) => JSON.stringify({ ...buildBackup(board, now), uploads } satisfies SyncedDocument);

export function readDocument(text: string): { board: Board; uploads: Uploads } {
  let document: SyncedDocument;
  try { document = JSON.parse(text); } catch { throw new DocumentError('invalid', 'It does not contain valid JSON.'); }
  if (typeof document?.schemaVersion === 'number' && document.schemaVersion > schemaVersion) throw new DocumentError('newer', 'It was made by a newer version of SoloBoard.');
  try {
    const { board } = parseBackup(document);
    const uploads = Array.isArray(document.uploads) ? document.uploads.filter(u => Array.isArray(u) && u.length === 2 && u.every(id => typeof id === 'string' && uploadId.test(id))).slice(-maxDevices) : [];
    return { board, uploads };
  } catch (error) { throw error instanceof BackupError ? new DocumentError('invalid', error.message.replace(/^This backup cannot be used\. /, '')) : error; }
}
