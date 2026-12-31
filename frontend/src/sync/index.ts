// Sync between a person's devices. The browser's own copy is the one the app
// reads and writes; the engine exchanges it with one synced copy per account.
//
//   const engine = createSyncEngine({ ...browserEnvironment(), account, store: local, transport });
//   engine.start();                 when `account` is signed in, in every tab. Does nothing while sync is off.
//   engine.stop();                  at sign-out. Create a new engine for another account.
//   engine.status(), subscribe()    a SyncStatus that is the same in all tabs, for useSyncExternalStore.
//   await engine.inspect();         whether a copy exists and how much it holds, before turning sync on.
//   await engine.enable(mode);      how to start, see EnableMode.
//   await engine.disable();         stops exchanging. Tasks stay here and online.
//   await engine.recover();         replaces tasks here that cannot be read with the copy, and turns sync on.
//   await engine.deleteCopy();      deletes the copy, which turns sync off on every device.
//   await engine.syncNow();         sends and checks now.
//   await engine.flush();           resolves once everything changed before the call is sent, or if sync is off.
//   await engine.useOther(clash);   uses the other version of a field both sides changed. Also dismissClashes().
//
// The promises reject with a SyncError, whose `code` says why. Problems in the
// background never reject anything: they appear in the status, and the engine
// tries again by itself. A StoreError can come from disable() and useOther().
//
// The transport (SyncTransport) throws TransportError. Anything else it throws
// counts as 'offline', after which an upload may have arrived or not.
//
// The rules for combining are in sync/combine.ts, as plain functions.
export { combine, combineSynced, useOtherValue, type Clash } from './combine';
export { DocumentError, readDocument } from './document';
export { browserEnvironment, createSyncEngine, SyncError } from './engine';
export type { CopyInfo, EnableMode, PauseReason, SyncEngine, SyncEnvironment, SyncErrorCode, SyncNotices, SyncOptions, SyncPhase, SyncStatus } from './engine';
export { TransportError, type RemoteCopy, type RemoteNews, type SyncTransport, type TransportErrorCode, type Upload } from './transport';
