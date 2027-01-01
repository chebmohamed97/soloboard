# SoloBoard Offline-First Spec

Status: **accepted**, 2026-12-26. It takes precedence over [SPEC.md](SPEC.md) where they differ. [SPEC-custom-columns.md](SPEC-custom-columns.md) adds columns to the stored format and describes how they are combined. [SPEC-encryption.md](SPEC-encryption.md) covers the encryption of synced copies, and takes precedence over this file.

## Summary

SoloBoard opens straight into a working board, with no account. Projects, tasks and notes are saved in the browser's localStorage. People can export everything to a file and import it again. Signing up is only needed for syncing between devices, or sharing a project.

| | Before | Now |
|---|---|---|
| First visit | Sign-in screen | Working board |
| Where tasks live | PostgreSQL | This browser |
| Saving | One request per change, can fail | Immediate, in the browser |
| Several devices | Always the same tasks | The same tasks when sync is on |
| Account | Required | Only for sync and sharing |
| Backend | Holds every task | Holds synced copies and shared projects |

## Goals

1. Every personal feature works without an account, and without a connection once the app has been opened in that browser.
2. People can always take their data out, and put it back, as a file.
3. Sync is optional, and signing up happens at that moment.
4. Nobody loses data: existing users keep their tasks, and a failed import changes nothing.

## Not in this release

- Live push updates. Sync checks for changes at intervals.
- Offline editing of shared projects.
- Attachments, or native apps.

## Decisions

Confirmed on 2026-12-26, unless another date is given:

1. **Sync keeps the latest version online, and a backup is a file**, since 2026-12-29. The server used to keep a backup of each of the last seven days as well. Now the person decides when to back up, by exporting a file, and there is one place to look for a backup. The price is that nothing online brings back what was deleted by mistake, and the app says so. Personal tasks sync when the person is signed in, online, and has turned on the switch. Otherwise they stay in the browser.
2. **Shared projects stay.** They live online and need a connection and a sign-in.
3. **The app opens without a connection**, since 2026-12-28, after one visit with a connection. See [Opening without a connection](#opening-without-a-connection).
4. **Sign-up is with Google or an email address and password.** An address must be confirmed by email before anybody gets into its account. Both ways lead to the same account when the address is the same.

## Where data lives

| Data | Location | Account |
|---|---|---|
| Workspace, personal projects and notes | localStorage | No |
| Theme, device settings, encryption key | localStorage | No |
| Export files | Wherever the person saves them | No |
| Synced copy of personal projects and notes, if sync is or was on | Server | Yes |
| Shared projects | Server | Yes |

The browser copy is always the one the app reads and writes. The server changes it only through sync, and only while sync is on.

## Local data

### Format

This is version 1. Version 2 adds columns to projects and is described in [SPEC-custom-columns.md](SPEC-custom-columns.md#stored-data). Version 3 adds the person's notes next to the projects and tasks, here and in backup files. Older documents are upgraded with an empty list:

```ts
notes: { id: string; title: string; text: string; version: number; createdAt: string; updatedAt: string }[];
```

One localStorage key, `soloboard-data`, holds one JSON document:

```ts
type LocalData = {
  schemaVersion: 1;
  revision: number;        // +1 on every write
  updatedAt: string;       // ISO 8601
  projects: Project[];     // id, name, color, createdAt, updatedAt
  tasks: {                 // Task
    id: string; projectId: string; title: string; description: string;
    due?: string;          // YYYY-MM-DD
    status: 'todo' | 'progress' | 'waiting' | 'done';
    order: number; subtasks: { id: string; title: string; done: boolean }[];
    version: number; createdAt: string; updatedAt: string;
    movedAt?: string;      // last time this card itself changed column or place
  }[];
  sync?: {                 // only while sync is on, never exported
    copyId: string;        // which synced copy; changes if it is deleted and recreated
    revision: number;      // the revision this browser last matched
    // Items changed here since then, as they were before. null = created here.
    changed: Originals;    // Record<string, Project | Task | null>
    account?: string;      // whose copy it is
    device?: string;       // random id for this browser's use of the copy
    // Uploads that may have arrived although no answer did, each with what was
    // changed here since. Given up if a deletion does not fit otherwise.
    sending?: { id: string; changed: Originals }[];
    uploads?: [string, string][]; // the latest upload of each device up to `revision`, as [device, upload]
    syncedAt?: string;     // when this browser last matched the copy
    waitingSince?: string; // since when it has had changes to send
  };
};
```

- A single document makes each write all-or-nothing, which importing relies on.
- IDs are random and created in the browser, in the server's current format (32 hex characters). `workspace` stays reserved and always exists.
- `sync.changed` keeps originals of changed items only, because a second full copy would halve the usable space.
- `updatedAt` changes when a title, description, due date or sub-task is edited, `movedAt` when a card is given another column or place. Cards that only shift to make room get a new `order` and nothing else.
- While sync is on, the stored text ends in spaces, about 50 per project, task and note. Deletions may use that room, so they still fit when the storage is full.
- Device settings use a separate key, `soloboard-device`, and are not exported.
- Validation matches the server's limits: project name 200 characters, task title 500, description 20,000, 100 sub-tasks, 100 projects, 1,000 tasks per project. Notes have a title of at most 500 characters and a text of at most 20,000, and there are at most 500 notes with 1,000,000 characters together. That keeps notes from filling the storage that tasks need.

### Writing

- Each change takes a Web Lock, reads the latest document, applies the change, and writes it back. Other tabs update through the `storage` event.
- The screen shows a change as saved only after the write succeeds.
- Task `version` stays, so the existing merge code (`frontend/src/domain/merge.ts`) handles one task being edited in two tabs.
- Deletes are immediate. Undo keeps the deleted items in memory for five seconds. There is no local soft delete.
- Due dates use the device's calendar day, as the frontend already does.

### When storage fails

| Situation | Behaviour |
|---|---|
| Storage full | The change is not saved, edits stay on screen, and the message offers export and deleting finished tasks |
| Nearly full (80% of the measured limit) | Notice on the Data page and in the sidebar |
| Document unreadable | Never overwritten. A recovery screen offers ways to go on, see [Damaged tasks](#damaged-tasks) |
| Written by a newer app version | Read-only, with a prompt to reload |
| Storage unavailable | The board works, with a permanent warning that nothing will be kept |

### Limits of localStorage

- **Size.** Browsers allow roughly 5 MiB per site. That is thousands of ordinary tasks, but fewer than today's server limits permit. Measure the real limit in each supported browser in phase 1.
- **Eviction.** Safari can delete a site's stored data after seven days of browser use without a visit. Clearing browsing data also deletes it.
- **Response.** The app calls `navigator.storage.persist()` after the first task is created, and reminds people to back up. It never describes local data as permanently safe.

All access goes through one storage module, so moving to IndexedDB later would not touch the interface.

## Export and import

### Export

**Data → Export backup** downloads `soloboard-backup-2026-12-26.json`:

```json
{ "format": "soloboard-backup", "schemaVersion": 1, "exportedAt": "…", "data": { "projects": [], "tasks": [] } }
```

The file is readable text and is not encrypted. It holds personal projects and notes only; the dialog says so when the person also has shared ones.

### Import

1. Choose a file. It is checked completely before anything changes.
2. See a preview: export date, number of projects, tasks and notes, and what is in the browser now.
3. Choose how to import:
   - **Add to my tasks** (default). New items are added. If an item exists in both, the more recently edited one is kept. Nothing is removed, but tasks and notes deleted since the backup come back.
   - **Replace everything**. Asks for confirmation and offers to export the current data first.
4. The result is written in one step. **Undo** is available until the page is closed or something else is changed, including by sync.

An import file is untrusted input. Reject files over 10 MB, unknown formats, newer schema versions, duplicate IDs, tasks without a project, IDs that do not match `[A-Za-z0-9_-]{1,64}`, colours that are not `#rrggbb`, and anything over the validation limits. Say what is wrong; never import part of a file. Older schema versions are upgraded first.

## Signing in and out

### Signing up

1. On the Data page, the person selects **Turn on sync**.
2. A short explanation covers what is uploaded, that only the person's own devices can read it, and that the account has the latest version only.
3. They continue with Google, or register with an email address and choose a password from the emailed link, and return to the Data page. The pending action survives the redirect, as invite links already do. If the emailed link opens in another tab, an invite still continues there, but sync has to be selected again.
4. The browser gets the account's [encryption key](SPEC-encryption.md#screens): the first device creates it, and others ask for it.
5. It continues with [Turning it on](#turning-it-on).

Signing in never changes local data by itself. Signing in to accept an invite does not turn on sync.

### Signing out and deleting

- Signing out stops sync and keeps local data. Another device can also do it, when the person [changes the encryption key](SPEC-encryption.md#changing-the-key).
- When signing out, the dialog offers **Also remove my tasks from this browser**, for shared computers, and warns if changes are not uploaded.
- If a different account signs in, sync stays off until the person confirms that this browser's tasks belong in that account.
- Deletion on the server is permanent.

The Data page has one section for deleting, with a choice for each place:

- **Clear this browser** deletes the tasks here. It turns sync off first, so nothing is deleted in the account or on other devices.
- **Delete synced copy** deletes the copy in the account. Sync turns off on every device, each browser keeps its tasks, and shared projects and the account stay.
- **Delete account** deletes the account itself and everything it has online, after typing "delete":
  - Projects the person shares are deleted for every member. The dialog names them and says to stop sharing the ones to keep.
  - The person leaves projects of others. Tasks they added there stay, without their name.
  - Every device is signed out and keeps its tasks. **Also clear this browser** removes them here.
  - The server keeps only the random account ID, to refuse sign-ins from before and as the author of tasks in other people's projects. Registering again with the same address gives a new, empty account.

The dialogs offer to export a backup first. They do not mention backups of the server itself. Whoever schedules those has to add how long deleted data stays in them.

## Sync

### Turning it on

**Sync this device with your account** is a switch on the Data page, set per device and off by default.

- If the account has no synced copy, this browser's tasks become it.
- If there is one and this browser is empty, the synced tasks are downloaded.
- If both have tasks, a preview shows the counts and offers **Combine both** (default) or **Use the synced tasks only**, which first offers to export this browser's tasks.
- If this browser's tasks come from a backup that was imported after damage, they replace the ones in the account. See [Damaged tasks](#damaged-tasks).

Turning it off keeps the tasks here and stops exchanging changes. The synced copy and other devices are unaffected.

### When it runs

- Changes are always saved in the browser first, then sent two seconds after the last one. A single change after at least five quiet seconds is sent after 0.4 seconds.
- The app checks for changes on opening, on returning to the tab, on reconnecting, and every 20 seconds while visible, as shared projects do today.
- On top of that, one visible tab per browser waits for changes: a call that the server answers as soon as another device has changed, replaced or deleted the copy or its key, and after 18 seconds at the latest. An answer with news only makes the app check at once. Waiting never replaces or delays the checks every 20 seconds, so if it does not work, everything goes on as without it.
- After three waits in a row that failed, or whose news turned out to be none, the browser stops waiting. It tries once more when the tab is shown again, on reconnecting, and when the server answers again after an outage. Between failures it pauses for a random time, so that not all browsers come back at once after the server restarts.
- After a download, waiting rests for a time that grows with the size of the copy: one second for each 8 KB, up to 20 seconds. So the first change appears at once, but steady changes on another device do not bring a large copy much more often than the checks do.
- An account can have 5 waiting browsers. They count towards the 12,000 in total of [SPEC-mcp.md](SPEC-mcp.md#limits), and may take up 8,000 of them, so that browsers which wait for agents always find a place.
- Offline changes wait in the browser, survive a reload, and are sent on reconnecting.
- Only one tab syncs at a time, using a Web Lock.

### How changes are combined

The server keeps one synced copy per account with a revision number, and no earlier versions. A copy is at most 4 MiB compressed. A device sends its copy together with the revision it started from. If the server has moved on, it refuses; the device downloads the newer copy, combines the two, and sends again.

| Changes since the last sync | Result |
|---|---|
| Different items, or different fields of one task | Both are kept |
| Sub-tasks of one task | Combined one by one, as `frontend/src/domain/merge.ts` does today |
| Same field on both devices | The later edit wins, and a notice offers the other version |
| Same field, with the task open and unsaved | The existing "someone else changed" notice, reworded for the person's own devices |
| Deleted on one, unchanged on the other | Deleted |
| Deleted on one, edited on the other | The edited item is kept. If its project was deleted, the project returns with it |
| Different fields of one note | Both are kept |
| Same field of one note | Both versions are kept as two notes, because a long text cannot be chosen from a notice. The later one stays the original |
| Cards reordered on both | The later move wins for each card, and the column is renumbered |

"Later" uses the device clocks, so a badly set clock can choose the wrong side. That is why the notice offers the other version.

### Safeguards

- A downloaded copy is checked like an import file and applied in one write.
- If it does not fit in this browser, or comes from a newer app version, sync pauses with an explanation and local editing continues.
- **Clear this browser** turns sync off first, so clearing one browser never deletes tasks on other devices.
- Lost browser storage also loses the sync state. The device then starts again as new and downloads the synced copy instead of sending an empty one.
- Sync is not a backup: a deletion reaches every device. Only an exported file brings back what was deleted.

## Damaged tasks

If the tasks stored in this browser cannot be read, the app changes nothing by itself. It shows a page with these ways to go on:

- **Download the raw data**, to repair it by hand.
- **Use your synced tasks**. This goes back to the latest version in the account, and only to that one. The person signs in and enters the encryption key if needed, sees how many projects, tasks and notes there are and from when, and confirms. Sync is on afterwards. A copy that is damaged too is refused.
- **Import a backup**. The file replaces the damaged tasks.
- **Start empty**.

The last two leave the account alone and turn sync off here, because the damaged browser no longer knows what it had in common with the account.

The backup that was imported is what the person wants to go on with, so it also **replaces the tasks in the account** when sync is turned on again:

- The import says so beforehand.
- Turning on sync asks **Replace the tasks in your account?**, with the date of the backup and the contents of both. If the account was changed after the backup was made, it warns that those changes will be lost.
- **Other options** leads to the usual choice between **Combine both** and **Use the synced tasks only**.
- Other synced devices then follow the account. Changes they have not sent yet are combined by the usual rules, so an item edited there is kept.
- It counts once. Turning sync on, starting empty or using the synced tasks ends it.

While sync is on, importing with **Replace everything** on the Data page changes the account and every synced device in the same way.

## Opening without a connection

A service worker (`frontend/sw.js`) saves the files of the app in the browser on the first visit: the page, scripts, styles, fonts and icon.

- The page always comes from the server first, so a new version opens as soon as it is deployed. The saved copy opens only when the server cannot be reached or answers with an error of its own (5xx).
- Each build replaces the saved copy as a whole, so files of two versions never mix.
- It never handles or saves signing in (`/auth`), API calls or `/mcp`.
- It does nothing else: no push notifications, no background sync, and no saved copy of shared projects. Changes are sent when the app is open and connected.
- Clearing the site data removes it, together with the tasks in that browser.

## Shared projects

- **Share** on a personal project explains that the project moves online, then asks for sign-in if needed.
- The project is uploaded in one transaction. The server assigns new IDs, and the local copy is removed only after the server confirms. A retry must not create a second copy.
- Shared projects appear in the same sidebar with the existing shared icon, with the roles, invites and encryption of [SPEC-shared-encryption.md](SPEC-shared-encryption.md).
- They need a connection and a sign-in. Offline, they are listed as unavailable while everything else works.
- The owner can **Stop sharing**, which copies the project back to this browser and removes it for everyone else, after confirmation.
- After **Stop sharing**, the server keeps its copy only until the browser has the project:
  - The browser saves the project, and then tells the server, which deletes the content at once. Until it is saved, the browser can ask for the project again, also after a reload.
  - The server never deletes the content by itself, because it may have the only copy.
  - The browser remembers that it still has to tell the server, and does so when it is next connected and signed in to that account.
  - If the browser's data is cleared before that, the server is never told. The encrypted content then stays until the account is deleted.
- Shared projects are not part of exports or personal sync. The sync switch does not affect them.
- While sync is on, sharing a project first sends waiting changes, and then removes the personal copy from the synced devices, where the shared one appears instead. If two devices share the same project at the same moment, each creates an online project, and one of them can be deleted.

## Redesigned experience

### First visit

Home opens immediately, and while there are no projects or tasks it shows this instead of the greeting and the lists:

- What SoloBoard is, in one sentence, with a picture of a task. The picture is left out on narrow screens.
- **Create your first task** and **Try a sample project**.
- Three facts: no account is needed, tasks are private, and agents can work on them. Where the browser cannot save anything, the page does not claim that it does.
- "Already use SoloBoard?" with **Sign in** and **import a backup**. Existing users who are signed out would otherwise see an empty board. For somebody who is signed in, **Turn on sync** replaces **Sign in**.

The sample is an ordinary project with seven tasks, some of them due in the coming week. It is added in one step, opens at once, and can be changed, synced and deleted like any other. Nothing in the app treats it differently.

### Sidebar footer

The profile row becomes a status row that opens the Data page, which a chevron at its end shows:

| State | Text |
|---|---|
| No account | Saved in this browser |
| Synced | The person's name, with a green dot on the cloud |
| Changes uploading | The name, with a rising arrow in place of the dot |
| Nothing heard from the server for 2 minutes | The name, with a grey dot |
| Changes waiting for over a minute | Saved here, waiting to upload |
| Signed out with sync on, for any reason | Saved in this browser, with "Signed out, sync is paused" below |
| Offline | Offline, saved here |
| Sync paused while signed in, or uploads failing for a day | Needs attention |
| Write failed | Not saved |

The dot pops in once when an upload is confirmed, and is otherwise still. The arrow finishes its rise first. Hovering, and screen readers, give the state in words. The time of the last sync is only on the Data page.

Above it is the switch for agents, see `SPEC-mcp.md`. Below it is the link to the About page, see `SPEC.md`.

### Data page (`/data`)

1. **This browser**: project, task and note counts, space used, last export.
2. **Backup file**: export and import.
3. **Sync**: sign-up, or account and sign-out, and the **Sync this device with your account** switch with its status. The status does not repeat in words whether the switch is on.
4. **Agents**: see `SPEC-mcp.md`.
5. **Delete data**: this browser, and when signed in also the synced copy and the account. See [Signing out and deleting](#signing-out-and-deleting).

### Backup reminder

People see a bar at the top of every page when all of this is true:

- They have at least 10 tasks.
- 30 days have passed since the last export or import. If there was neither, the days count from the first task.
- Something has changed since the last export, if there was one.
- They have not dismissed the bar in the last 30 days.

It says how old the last backup is and how many tasks have changed since, and offers **Export backup**. Without sync it also offers **Turn on sync**. With sync it explains that sync only keeps the latest version, so it cannot bring back something that was deleted. Each device counts its own exports. It slides in once and then stays on every page, also after a reload, until it is dismissed, or a backup is exported. Turning on sync only changes the text. Undoing an import also undoes its effect on the reminder.

### Other changes

- The greeting drops the name when nobody is signed in.
- Loading skeletons remain only for shared projects and the first sync.
- Export, import, and status messages work by keyboard and are announced to screen readers.

## Technical design

### Frontend

Paths are relative to `frontend/`.

- `src/store/local.ts`: reads, writes, locks, validation, and schema upgrades.
- `src/store/remote.ts`: calls to the server, used only for shared projects.
- `src/store/index.ts`: one interface for both; a project's location decides which is used.
- `src/backup/`: file format, checking, import, the reminder, and the page for damaged tasks.
- `src/sync/`: sending, receiving, and combining. It extends `src/domain/merge.ts` from single tasks to whole boards, as plain functions that can be tested alone.
- `src/app/DataPage.tsx`: the new page.
- `src/main.tsx` renders the app without waiting for Keycloak. A saved session is restored in the background, and an unreachable Keycloak only affects online features.
- `src/app/App.tsx`: puts the pages and dialogs together. Reading and writing data stays in the store.

### Backend

New calls, all requiring sign-in:

| Call | Purpose |
|---|---|
| `GetSyncedCopy` | Return the synced copy, or "unchanged" for the revision the device has |
| `PutSyncedCopy` | Replace it, if the given revision is still current, otherwise refuse |
| `DeleteSyncedCopy` | Delete the synced copy, turning sync off everywhere |
| `DeleteAccount` | Delete everything the account has online, and then the account in Keycloak. Can be repeated if Keycloak did not answer |
| `ShareLocalProject` | Create an online project with its tasks, using a request ID so retries are safe |
| `StopSharing` | Return the project and take it offline. Can be repeated until the content is deleted |
| `ForgetStoppedProject` | Delete the content of a stopped project, once the browser has saved it |

- A new `synced_copies` table stores one compressed and encrypted document per account, with a random copy ID and its revision. The server cannot read it; the browser checks it. Deleting it removes the row; a device that follows a missing or different copy ID stops syncing rather than recreating it.
- Sending the whole copy keeps the server simple and is small for ordinary boards. If measurements show it is too much for large ones, send changed items instead.
- `projects.moved_at` marks projects that **Stop sharing** brought back, until their content is deleted. What stays then is the empty row of a deleted project, for 90 days, so that a repeated request cannot share the project again.
- Requests are limited to 1 MiB today. Raise the gRPC limit to fit a synced copy, and have Caddy keep 1 MiB for every call except `PutSyncedCopy`, `ReplaceDocument` and `ShareLocalProject`. Check the sign-in before reading the message, and limit how many large calls run at once.
- Add lower rate limits for those calls.

### Deployment

- Allow `/data` in `infra/Caddyfile`.
- PostgreSQL holds synced copies and shared projects people rely on, so a server that people rely on needs a backup routine of its own. This repository has none.
- The site serves a production build of the frontend, and Keycloak runs in production mode.
- Google sign-in must be configured on the public realm, and SMTP for email accounts. Without SMTP, self-registration stays off.

## Phases

1. **Local store.** Extract the store, run without an account, handle multiple tabs and storage failures.
2. **Files.** Data page, export, import, reminder.
3. **Accounts and backup.** Optional sign-in and online backups. The backups were later merged into sync, and then removed.
4. **Sync.** The sync switch and combining changes.
5. **Sharing.** Move a project online and back. Until this ships, existing shared projects keep working but new ones cannot be created.

## Acceptance criteria

- A new visitor can create a project and task, reload, and still see them, with no request to Keycloak or the API.
- With the network off, every personal feature works, also after reloading or opening the app again.
- After a deploy, the next visit with a connection opens the new version, and later visits without one do too.
- Changes in one tab appear in another, and simultaneous edits in two tabs do not lose either change.
- Exporting, clearing the browser, and importing with **Replace everything** gives identical projects, tasks, order, sub-tasks, and dates.
- An invalid, oversized, or newer file is refused with a reason, and local data is unchanged.
- When storage is full, the person is told, and their edit is still on screen.
- Signing up from the Data page returns there and completes the first upload without repeating the action.
- One account cannot read, change, or delete another's synced copy.
- A browser with damaged tasks can go on with the latest version in the account, and nothing is replaced before the person confirms.
- After importing a backup into such a browser and turning on sync, the account and the other devices have the content of the backup.
- With sync on for two devices that are both open, a change after a quiet time appears on the other within about a second on a fast connection. Changes that follow soon after can take up to about 20 seconds with a large copy, and so can all changes if waiting does not work.
- With sync off, no personal task is sent to the server.
- Two devices that edit offline and then reconnect end up identical, and every row of the combining table is covered by a test.
- Interrupting a sync at any point and retrying neither loses nor duplicates tasks.
- Clearing or losing one browser's data never deletes tasks on another device.
- Deleting the synced copy leaves every task in every browser.
- After deleting an account, nothing of it but its random ID is on the server, no earlier sign-in is accepted, and its projects are gone for members.
- With the backend stopped, personal projects are unaffected.
- Shared projects are unavailable when signed out or offline, and personal projects still work.

## References

- [MDN: Storage quotas and eviction criteria](https://developer.mozilla.org/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- [web.dev: Persistent storage](https://web.dev/articles/persistent-storage)
- [WebKit bug 209501, on Safari's seven-day limit](https://bugs.webkit.org/show_bug.cgi?id=209501)
