# End-to-end encryption

Status: **phases 1 to 3 are built**, 2026-12-27. [Adding a computer](#adding-a-computer) is not, see [Phases](#phases).

This file takes precedence over [SPEC.md](SPEC.md), [SPEC-offline-first.md](SPEC-offline-first.md) and [SPEC-custom-columns.md](SPEC-custom-columns.md) where they differ.

## Summary

Online backups and synced copies are encrypted in the browser before they are uploaded. Only the person's own devices have the key, so the server stores documents it cannot open. This is required: backup and sync do not work without it, and there is no switch to turn it off.

The price is one new responsibility. Each account has an **encryption key** that the person must keep. If they lose it together with all their devices, nobody can open their online data. People rarely have to type it, because devices are normally added by scanning a QR code. It is not called a recovery key, because it encrypts the data and is not only for emergencies.

## Decisions

Confirmed on 2026-12-27:

1. **Encryption is required** for everybody who uses online backup or sync, including existing users.
2. **Devices are added by scanning a QR code**, so that people rarely have to type the encryption key.

3. **There is no way around a lost key**: no reset by email, and no copy of the key on the server.
4. **The key is separate from the sign-in password.** Keycloak receives that password, and people who use Google have none.
5. **Shared projects are encrypted in another way**, each with its own key. See [Shared projects](#shared-projects).
6. **Existing online data is deleted, not converted.** The app is in development, see [AGENTS.md](../AGENTS.md). Tasks in browsers are kept and uploaded again, encrypted.

## What is protected

| | Before | With encryption |
|---|---|---|
| Titles, descriptions, sub-tasks, dates, notes, project and column names in backups and synced copies | Readable on the server | Encrypted |
| The same in database dumps made after the update | Readable | Encrypted |
| Shared projects | Readable | Encrypted, see [SPEC-shared-encryption.md](SPEC-shared-encryption.md) |
| Email address, name | Readable | Readable |
| Number of projects and tasks, sizes, days and times of uploads | Readable | Readable |
| Tasks and notes in the browser, and exported files | Not encrypted | Not encrypted |

It protects against a leaked database or dump, and against anyone reading along on the server or at a proxy in front of it. It does not protect against:

- **Changed app code.** The server delivers the app, so whoever controls the server or a proxy in front of it could deliver a version that sends the key away. Every web app has this limit.
- **Somebody using the person's unlocked browser**, or malicious code running in the page.
- **What an agent reads.** If the person connects one, the chosen projects, and the notes unless the person turns that off, pass through the server in readable form while the agent uses them. This is off by default, and does not affect backups, synced copies or the encryption key. See [SPEC-mcp.md](SPEC-mcp.md).
- **Deletion, or an older copy being returned.** The server can still do both. It cannot make up or change content unnoticed.

The app says "Only your devices can read it. The people who run this server cannot." It does not use words like "zero knowledge" or "unbreakable".

## The key

- The first device creates 128 random bits with `crypto.getRandomValues`. This is the account's one key, and the encryption key is the same key written down.
- It is written as 28 characters in seven groups of four, for example `7KQ2-M9XD-4TRB-…`: 26 characters of key and 2 of checksum. It uses Crockford's base 32, which has no I, L, O or U. When typed, I and L are read as 1 and O as 0, and case, spaces and dashes do not matter. The checksum catches typing mistakes without asking the server.
- HKDF-SHA-256 derives two values from it: the AES-256 key that encrypts documents, and a **key ID** of 16 hexadecimal characters. The key ID is not secret. The server stores it, so that a wrong key can be told apart from damaged data.
- 128 random bits cannot be guessed, so no slow password hashing is needed.
- The browser keeps the key in localStorage, together with the account it belongs to. The tasks are there too, unencrypted, so hiding the key better would protect nothing. It also lets any device show the encryption key again.
- The key is never sent to the server in a form it can read, and never logged. Exported files do not contain it. The only URL that ever holds it is the one in the QR code of [Adding a phone](#adding-a-phone), after the `#`, which browsers do not send to a server.

## Encrypted documents

A document is compressed, then encrypted with AES-256-GCM and a new random 12-byte IV:

| Bytes | Content |
|---|---|
| 4 | `SBE1`, which marks the format and its version |
| 12 | IV |
| Rest | Encrypted gzip, ending with the 16-byte tag |

- `SBE1` is authenticated as additional data, so changing it makes opening fail. The copy ID and the revision are not included: the same document is stored as synced copy and as backup, and restoring the server changes copy IDs.
- The key ID is stored next to the document, not in it.
- After decryption, the content goes through exactly the same checks as an imported file.
- This adds 32 bytes. The limits stay at 4 MiB per document and 32 MiB unpacked.
- Only WebCrypto and the existing compression are used, with no new dependency for encryption. WebCrypto needs HTTPS or localhost, which every supported setup has.

## Screens

### Creating the key

It appears when somebody turns on sync and backup and the account has no key yet, after sign-in and after the question about tasks of another account.

1. **Your encryption key.** Shows the key with **Copy** and **Save as a file**, and explains: "This key is personal: don't share it with anyone, including people you share projects with. It encrypts your online tasks and opens them, and your shared projects, on your other devices. Save it now: if you lose it and every browser that has it, nobody can recover them for you."
2. **Continue** registers the key ID with the server, and uploading starts.

There is no step to prove that the key was saved, because every browser that has it can show it again on the Data page. The dialog says so.

Closing the dialog before step 2 leaves nothing behind: the unused key is discarded and sync and backup stay off. If another device registered a key in the meantime, the server keeps the first one. This device discards its own, says so, and asks for the other one.

### Another device

After sign-in, if the account has a key that this browser does not, there are two ways to get it:

- **Scan a QR code** that a device already in use shows, as described in [Adding a phone](#adding-a-phone). Until phase 4, that is for phones and tablets only.
- **Enter the encryption key**: by typing, pasting or opening the saved file. This is also the way between two computers without a phone.

Either is needed once per browser. The existing choices follow, such as **Combine both**, because the synced copy cannot be counted or compared before it is opened.

- A typing mistake: "This is not a complete encryption key. Check it for typing mistakes."
- A valid key that is not this account's: "This key belongs to another account, or was replaced by a newer one."
- **Where do I find it?** explains that every device already in use shows it under **Data → Encryption key**.
- **I have lost it** leads to [Starting over](#starting-over).

The list of backups shows days and counts without the key. Opening, restoring or downloading one asks for it. A downloaded backup is an ordinary readable file, and the app says so.

### Data page

The **Online** section gets a **Encryption key** row, with **Show** and **Change**. The key is hidden until **Show** is selected. While documents are being encrypted with a new key, the row shows the progress. If another device changed the key, it offers **Enter the new key** instead. Next to the sync switch, **Add a device** opens the QR code for a phone.

### Removing the key from a browser

**Clear this browser**, and signing out with **Also remove my tasks from this browser**, also remove the key. So does deleting the account, for the key of that account. Deleting only the online data keeps it, because the account still has it. If the account has online data, the dialog says that the encryption key will be needed to open it again, and offers to show it first. Signing out alone keeps the key. Losing browser storage loses it too, and the device then asks for it as a new device does.

### Starting over

For people who have lost the key and every device that had it. After an explanation and a typed confirmation, the server deletes the synced copy and all backups of the account and registers a new key ID, in one transaction. Tasks in this browser stay and are uploaded with the new key. Shared projects stay online, but the new key opens them only if a browser of this person still has their project keys, or, for projects of others, with an invite link. The dialog says so. On other devices sync turns off and their tasks stay, as when a synced copy is deleted.

The dialog first says that any device still in use can show the key, because that is the better way out.

### Changing the key

For a key that somebody else may have seen, or a lost or stolen device. Nothing online is deleted.

1. **Change your encryption key** shows a new key with **Copy** and **Save as a file**. **Also sign out my other devices** is off by default. Next to it, the dialog says to change the sign-in password too, because whoever knows it can sign in again.
2. **Change key** registers the new key ID. From then on the server accepts only uploads with the new key.
3. This browser encrypts the synced copy again, and then every backup. It keeps the old key until that is done. If it is interrupted, it continues when the app is open and online, and any other device that has both keys can finish it.

A damaged document cannot be encrypted again. It stays as it is, the app says so, and the others go on.

The new key is stored in the browser before the server is asked. If the answer is lost, the dialog says that it is not certain whether the key was changed and keeps showing the same new key. The browser finds out later which one counts.

**On other devices**, sync and backup pause, and a notice asks for the new key. Tasks and changes that were not uploaded stay, and are sent once the key is entered or its code is scanned. There is no question about combining, because it is still the same synced copy. If two devices change the key at the same moment, the first one wins and the other asks for that key.

**Signing out other devices** ends their sign-ins on the server, which refuses them from then on. Their tasks stay in the browser, and signing in there again asks for the password. A person who used the old key can still read what they already downloaded, and tasks on a stolen device remain readable there. Changing the key only protects what is uploaded afterwards and what they had not downloaded.

## Adding devices with a QR code

The phone's own camera app reads the code and opens the link in it, so SoloBoard needs no camera access and no scanner. The code is drawn in the browser and never requested from another service. In both directions the person still signs in on the new device: the key alone gives access to nothing on the server.

### Adding a phone

For a phone, when a computer already has the key.

1. On the computer, **Add a device** explains that whoever scans the code gets the key, and shows it after **Show code**. It is hidden again after two minutes, or when the dialog closes or the tab is hidden.
2. The code holds `https://<site>/#key=<encryption key>`. The phone opens it, and the app takes the key out of the address before doing anything else.
3. The person signs in on the phone. The app compares the key ID with the account's, stores the key, and continues with turning on sync, including **Combine both** if the phone already has tasks.

Rules:

- The address is cleaned before Keycloak is started. Otherwise the sign-in request would carry the full address, with the key, to the server as the place to return to.
- Until sign-in is complete, the key waits in the session storage of that tab. It is dropped if the sign-in is abandoned, like other pending actions.
- A key from a link is only ever compared with the key an account already has. It never becomes the key of an account without one. It replaces a key stored in the browser only if the account's key was changed to it, and only after asking. Otherwise a stranger could send somebody a link with a key the stranger knows.
- If it does not match, the app says "This code belongs to another account, or to an older key" and discards it.
- Hiding the code does not make it invalid, because it holds the real key. Somebody who photographed it still needs to sign in to the account to download anything. The answer to a leaked code is [Changing the key](#changing-the-key).

### Adding a computer

Not built yet (phase 4). For a computer, when a phone already has the key. A computer usually cannot scan, so here it shows the code.

1. The person signs in on the computer and selects **Use another device**. The browser creates a temporary P-256 key pair, whose private half stays in memory, and shows `https://<site>/#pair=<public key>` as a QR code.
2. The phone opens it and asks: "Give your key to a new device? Only allow this if you are looking at the code on your own device." The choices are **Allow** and **Cancel**, with **Cancel** selected.
3. After **Allow**, the phone encrypts the account key for that public key and leaves it on the server.
4. The computer, which asks every two seconds, collects and decrypts it, checks the key ID, and continues with turning on sync.

Rules:

- The account key is encrypted with ECDH on P-256 using a second temporary key pair, HKDF-SHA-256 and AES-256-GCM.
- The server sees only the encrypted key and a pairing ID, which is the SHA-256 hash of the computer's public key. The public key itself travels only through the QR code, so the server can neither read the key nor put another one in its place.
- Both devices must be signed in to the same account. The server hands the encrypted key to that account only, once, and deletes it after ten minutes if nobody collects it.
- The code is valid for ten minutes. Reloading the page creates a new one.
- If the phone's browser is not signed in, it asks for sign-in first and then returns to the question.
- If that browser has no key, the app says so and suggests opening the link in the browser where SoloBoard is normally used, or entering the encryption key on the computer. Phones open scanned links in their default browser, which may be a different one.

## Existing data

**On the server.** The migration deletes all backups and synced copies, and the personal projects that were waiting for the earlier one-time move into the browser or went through it. The calls and the code for that move are gone. Shared projects stay.

**In the browser.** All projects and tasks stay. On its first start after the update, a device that had backup or sync on and has no key:

1. Turns sync off. Tasks and their unsent changes stay.
2. Shows **Needs attention**: "Set up your encryption key to turn sync and backup on again."
3. Continues as if sync and backup were being turned on for the first time. The first device creates the key and uploads its tasks. Every other device gets the key by QR code or encryption key, and then chooses **Combine both**.

Combining this way loses no task, but one that was deleted on only some of the devices can come back.

A backup whose tasks are in no browser any more is lost. Older database dumps stay readable until they are deleted.

## Shared projects

[SPEC-shared-encryption.md](SPEC-shared-encryption.md) describes how they are encrypted: with a random key per project. For people with an encryption key, which the owner always has, the server keeps that project key encrypted with it, so changing or resetting the encryption key also concerns these copies.

## Technical design

### Backend

Migration `007_encryption.sql` deletes the data named above and adds:

- `accounts.key_id`: empty until the account has a key.
- `backups.key_id` and `synced_copies.key_id`: which key a document is encrypted with. Never empty.

Migration `008_key_change.sql` adds `accounts.signed_out_at` and `accounts.kept_session`, for signing out other devices.

| Call | Change |
|---|---|
| `GetEncryption` | New. The account's key ID, and whether the synced copy is still under an older one. `ListBackups` tells the same about backups |
| `SetEncryptionKey` | New. Registers a key ID if the account has the one the caller names, or none, and returns the one it has now. Can sign out all other devices in the same transaction |
| `ReplaceDocument` | New. For changing the key: replaces the content of one backup or the synced copy, if it is still under the key ID the caller names. The content must not become larger. Day, counts and revision stay |
| `ResetEncryption` | New. Starting over, in one transaction, if the current key ID is the one the caller names |
| `PutPairing`, `TakePairing` | New, phase 4. Leave an encrypted key for a new device of the same account, and collect it once |
| `PutSyncedCopy` | Takes a key ID, and stores it with the copy and that day's backup |
| `ListBackups`, `GetBackup`, `GetSyncedCopy` | Return the key ID of the document |
| `GetPersonalData`, `CompleteMove` | Removed |

- Phase 4 adds a `pairings` table in its own migration: account, pairing ID, encrypted key of at most 1 KiB, and expiry. An account has at most five open pairings, and a pairing ID cannot be written twice. Expired rows are deleted when pairings are written.
- An upload that does not start with `SBE1`, or has no key ID, is refused with `InvalidArgument`.
- An upload with a key ID other than the account's is refused with `FailedPrecondition` and the reason `WRONG_KEY`. The browser must check the reason first, because `FailedPrecondition` alone means that the synced copy was deleted.
- These checks lock the account row like other writes, so a key change and an upload cannot cross.
- The server cannot verify that a document really is encrypted. These checks guard against mistakes, and the app is responsible for the rest.
- `ReplaceDocument` carries a whole document, so `infra/Caddyfile` allows it to be large. It shares the upload limit of about one a second. The app waits and continues when it is limited.
- Signing out others stores the time and the session of the device that asked. A token from an earlier sign-in and another session is refused with `Unauthenticated` and the reason `SIGNED_OUT`, on every call. Renewing a token changes neither its session nor its sign-in time, so this holds although Keycloak would go on renewing. A sign-in without a session cannot sign out others.

### Frontend

- `frontend/src/encryption/`: the key and its written form, sealing and opening documents, encrypting them again for a new key, pairing, and the dialogs.
- One small, exactly pinned library, `uqr`, computes the QR code. It is part of the build, like every other script. The code is drawn dark on light in both themes, and has a text description that points to the encryption key as the alternative.
- The sync engine already takes its packing and unpacking functions from outside, so they become compress-and-encrypt and the reverse. Backup and restore use the same two functions. How changes are combined does not change.
- Sync gets one more reason to pause: `key-needed`, when this browser has no key or an outdated one. If an upload is refused for its key, the browser first looks at the synced copy again, because starting over elsewhere also deletes that copy, and sync then turns off. An unchanged copy also reports its key ID, so a device notices a new key without having something to upload.
- The app never accepts an online document that is not encrypted. Otherwise the server could slip in tasks of its own.
- A document that names the right key but does not open is damaged, and is treated as damaged documents are today.
- During a key change, the browser keeps the old key until every document is encrypted with the new one, so that an interruption loses nothing.

### Restoring the server

The key IDs are part of the database dump and return with it. After a restore, every synced copy needs a new `copy_id`. Sync then turns off on every device, and the person turns it on again:

- If the dump is from before the account had a key, the first device registers the key it already has. Nothing has to be written down again.
- If the dump has an older key than the devices, the app asks for that key. Someone who no longer has it can [start over](#starting-over). Nothing is replaced without asking.

## Phases

1. **Encryption.** Built. The key, the document format, the backend changes, creating and entering the key, adding a phone by QR code, starting over, and restarting devices that had backup or sync on.
2. **Wording.** Built. Every explanation of who can read what, in the app and in `README.md`. Goes live with phase 1.
3. **Changing the key.** Built. Also the answer to a leaked QR code.
4. **Adding a computer by QR code.** Not built. Until then, a computer asks for the encryption key.

## Acceptance criteria

The one about giving a key to a computer by QR code applies from phase 4.

- With backup and sync in use, no title, description, sub-task, project name or column name of a personal project appears in the `backups` or `synced_copies` tables, checked after unpacking.
- The encryption key and the document key appear in no request or log, including the sign-in request after scanning a code. They are gone from the address bar and the page's history entry once the app has started.
- Nothing is uploaded before the person has continued past the new encryption key.
- A second device can sync and restore after scanning a code or entering the key, and cannot open anything without it.
- Scanning the code on a computer lets a phone sync without typing the key, whether or not it was signed in before.
- A link with a key does nothing to an account that has no key or a different one. It replaces a stored key only if the account's key was changed to it, and after asking.
- A phone can give its key to a computer only after **Allow**. The server never sees the public key, and the encrypted key can be collected once, by the same account, within ten minutes.
- A typing mistake, another account's key, a replaced key and a damaged document each give their own message, and none changes local tasks or suggests deleting the synced copy when the key is the problem.
- Two devices that create a key at the same moment end up with one.
- A browser with projects, tasks and unsent changes from before the update still has all of them afterwards, with sync on or off, and can turn sync on again.
- Two such devices end up with the tasks of both.
- An online document that is not encrypted is refused, by the server on upload and by the app on download.
- Changing the key can be interrupted at any point and continued without losing a document. Afterwards the old key opens none of them, and a damaged one does not stop the others.
- After a key change, another device keeps its tasks and unsent changes, asks for the new key, and then sends them without a question about combining.
- Signing out other devices ends every sign-in from before except the one that asked, also in tabs that are open. It is possible to sign in again there.
- **Clear this browser** and signing out with removal delete the key from the browser, after the warning.
- Starting over deletes all online documents of that account, and no local task on any device.
- All existing sync tests pass with encryption on.
- Setting up and entering the key work by keyboard and with a screen reader, and nothing requires a camera.

## What this changes in the other specs

- `SPEC-offline-first.md`: end-to-end encryption is no longer left out, turning on backup or sync includes the encryption key, and the explanation no longer says that the operator can read the data. The one-time move of existing users is gone.
- `SPEC-custom-columns.md`: nothing. Columns are inside the encrypted content.
- `README.md`: "Where your data lives".
