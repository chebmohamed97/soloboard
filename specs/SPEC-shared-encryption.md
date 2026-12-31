# Encryption and roles in shared projects

Status: **accepted**, 2026-12-28, and built that day with a passcode for each project. The passcode was removed on 2026-12-29: people join by invite link only, and the owner needs an encryption key.

This file takes precedence over the other specs where they differ. It builds on [SPEC-encryption.md](SPEC-encryption.md), which covers synced copies.

## Summary

The content of a shared project is encrypted in the browser with a random **project key**, so the server stores tasks it cannot open. People join only by an invite link. An invite is for one email address, and its link contains the project key, so the invited person only opens the link and signs in.

On another device, people get the project key back with their encryption key, which the owner always has, or by opening an invite link again.

Encryption decides who can read the content. The server decides who is a member and what each may do, with a **role** for each member.

## Decisions

Confirmed on 2026-12-28, and 1, 2, 4, 7 and 9 changed on 2026-12-29:

1. **There is no passcode.** The owner needs an [encryption key](SPEC-encryption.md#the-key) to share, and it opens the project on their other devices.
2. **The invite link is the only way to join.** It contains the project key. People still sign in, so that the server knows who is a member.
3. **Every shared project is encrypted.** There is no switch.
4. **The project key is random** and has nothing to do with the encryption key of the owner. So a link says nothing about the encryption key, and changing that key changes nothing for members.
5. **An invite is for one email address.** Only somebody who signs in with it can join. See [Invites](#invites).
6. **Members have a role**, **Can edit** or **Can view**. See [Roles](#roles).
7. **Removing a member does not change the project key.**
8. **People with an encryption key get their project keys back with it.** See [Getting the key back](#getting-the-key-back).
9. **Agents cannot share a project, invite or join.** Apart from that, agents work in shared projects as before, with no extra switch for the owner: the server passes on what they read and write, and does not store or log it. See [Agents](#agents).
10. **Existing shared projects are deleted from the server, not converted**, as [AGENTS.md](../AGENTS.md) allows. Whoever wants to keep one uses **Stop sharing** before the update.

## What is protected

| | Server can read it |
|---|---|
| Titles, descriptions, sub-tasks, due dates, project and column names | No |
| Column ids, their colors and which one is done, project color | Yes |
| Which task is in which column, their order, versions, and times of changes | Yes |
| The size of each task's content, and of the project's names together. Content is compressed but not padded, so a long task can be told from a short one | Yes |
| Who owns, joined, was invited and created what, with names and email addresses | Yes |

It is weaker than the encryption of synced copies in two ways, and the app does not claim otherwise:

- **Whoever sees the whole invite link has the project key**, including the messenger or mail service that carries it. They cannot join with another address, so the key is useful to them only together with the server's data.
- **A removed member knows the project key.** The server refuses them at once, so the same applies to them.

If the key itself must be replaced, the owner stops sharing and shares again. That makes a new key, and the members have to be invited again. Nothing can take back what somebody has already read.

As with synced copies, whoever controls the server could deliver changed app code.

## The key

- The **project key** is 256 random bits, made when the project is shared. HKDF-SHA-256 derives from it the AES-256 key that encrypts, and a **key ID** of 16 hexadecimal characters.
- The server stores the key ID, and for each person with an encryption key the project key encrypted with their account key. It gives that copy only to them. The readable project key never reaches it and is never logged.
- The browser keeps the project key in localStorage, with the account and project it belongs to.
- The project key lies there in readable form, like personal tasks and the encryption key. Whoever can use the browser profile can read it.
- **Clear this browser**, signing out with **Also remove my tasks from this browser**, and deleting the account remove the project keys. So does leaving or losing the project. Signing out alone keeps them.

## Getting the key back

A browser can lose the project key, for example when it deletes the storage of a site that was not visited for a long time. A new device does not have it yet.

- **With the encryption key.** For everyone in the project whose account has an [encryption key](SPEC-encryption.md#the-key), the server keeps the project key encrypted with that person's account key. A browser with the encryption key opens the project without asking.
- **With an invite link**, for members: the one they joined with, or a new one from the owner.

**The owner must have an encryption key to share.** Nobody else can give them the key back. If the account has none, sharing first shows a new one. Sync stays off. The owner's copy of the project key is sent together with the project, and the server refuses to share without a copy for the current encryption key. For members an encryption key is optional.

These copies are separate from the synced copy, so sync has nothing to combine, and exported files do not contain project keys. A copy belongs to one person. It is deleted when they leave, are removed, or delete their account, and with the project. A browser that has both keys uploads the copy if it is missing or belongs to an older encryption key. When the encryption key is changed, the browser that changes it replaces the copies too.

**If the owner has lost the encryption key and every browser that opens the project, they cannot open it any more.** This is accepted: members cannot hand the key back. [Starting over](SPEC-encryption.md#starting-over) gives the account a new key, but does not open the project. If any browser of the owner still has the project key, it uploads a new copy, and the project opens everywhere again. Otherwise the owner can still delete the project, and members who can open it keep working in it.

Projects that were shared before the passcode was removed stay. The browser of an owner without an encryption key asks them to create one.

## Invites

`https://<site>/?invite=<token>#project-key=<project key>`

- The owner enters an email address and a role, and gets a link to send themselves. **The app does not send it**: the link contains the project key, which the server must not see.
- The server keeps the address and the role with the invite. It accepts the link only from somebody signed in with that address. Upper and lower case and spaces around it do not matter. Anything else has to match exactly, also for Gmail addresses with dots or `+`.
- The address can be trusted, because nobody gets into an account before showing that they can read its email, and the address of an account never changes. See `infra/keycloak/configure-realm.sh`. Changing one of these rules breaks this protection.
- Somebody signed in with another address is told so, and can switch accounts. They get nothing of the project, neither its name nor its owner, and are not told which address was invited. The project key from the link is not stored for them. The link stays unused.
- A link works for 7 days, and once. A project can have up to 20 open invites, each for another address. A new one for the same address replaces the earlier one, and the others stay.
- The owner sees the open invites and can cancel them. Their links cannot be shown again, because the server keeps only a hash of the token. Entering the address again makes a new one.
- The owner's own address is refused with the reason.
- **A new link for a member.** Entering the address of a member makes a new link for them, for a browser that cannot open the project. It replaces the links they had. It counts as used from the start, so it is not listed as an open invite, does not expire, and works only for that person and only while they are a member. Their role stays the same.
- The server deletes the address when the invite is used or cancelled, and within a day of its expiry. Only the owner sees it.
- The part after `#` is not sent to a server. The app takes both parts out of the address before anything else, and before Keycloak is started, as it does for [the link that adds a phone](SPEC-encryption.md#adding-a-phone).
- Token and key wait together until sign-in is complete, also when an emailed link opens another tab, and when the person switches accounts. Both are dropped if the invite is dismissed or after an hour, as today.
- After joining, the key is stored only if its key ID is the project's. If it is missing or does not match, the app says that the link is incomplete, and that the person needs the full link or a new one from the owner.
- Members can open the link they joined with again, also after 7 days, for example on another device. Nobody else can.

## Roles

| | Owner | Can edit | Can view |
|---|---|---|---|
| Read the project, see its members, leave | Yes, but cannot leave | Yes | Yes |
| Add, edit, move, finish and delete tasks | Yes | Yes | No |
| Rename, edit columns, invite, change roles, remove, stop sharing, delete | Yes | No | No |

- The owner chooses the role when inviting somebody. The server keeps it with the invite, not in the link, so it cannot be changed by editing the link. **Can edit** is preselected.
- The owner can change the role of a member at any time. It applies from the next request, and needs no new link.
- A member who opens a link with another role keeps the role they have.
- If the owner deletes their account, their shared projects are deleted for every member. The dialog names these projects first, and says to stop sharing the ones to keep.
- Removing a member ends their access at once and cancels an open invite for their address. Other invites stay, because the removed person cannot use them.
- If somebody loses the right to edit while a task is open, saving is refused with a reason, and their text stays in the dialog so that they can copy it.
- Roles apply to a whole project. Everyone with the key can read all of it, so there is no hiding of single tasks. The server cannot read the content, so it cannot allow changing some of the text and not the rest.

## Screens

Mockups of these were approved on 2026-12-28, and of those without the passcode on 2026-12-29.

- **Sharing.** The dialog explains what moves, who can see the project, and that the encryption key opens it on other devices. After **Move online and share**, an owner without an encryption key gets **Your encryption key**, with a new key to copy or save. An owner whose browser does not have it enters it.
- **Inviting.** The share dialog asks for an email address and a role, with **Create link**: "Only somebody who signs in with this address can join. We do not send an email: you get a link to send yourself." Then it shows the link with **Copy**: "Send it to them yourself. They sign in with this address. The link contains the key to the project, so do not post it publicly."
- **Members.** The owner sees a choice of role and **Remove** for each member. Below the members are the open invites, with address, role, expiry and **Cancel**. Members see the roles as text, and neither invites nor other people's addresses.
- **View only.** The project has a **View only** mark next to who shared it. Adding, moving, finishing and editing are not offered, and the project is not in the list for new tasks. Tasks can be opened and read.
- **Joining.** No new step. Before sign-in, the app says to use the address that was invited. The members dialog says: "The server stores this project encrypted, and does not have the key."
- **Wrong account.** "This invite is for another email address", with the address they are signed in with, **Not now** and **Use another account**. Behind it are only their own projects.
- **Locked project.** Without the key, the sidebar shows "Locked project" with a lock. Opening it tells members: "Open your invite link again", and to ask the owner, by name, for a new one if they do not have it. The owner gets **Enter encryption key**. Leaving, and deleting for the owner, still work.
- **New link for a member.** Below the invite form: "If a member cannot open the project any more, enter their address again to get a new link for them." The link is shown as for an invite, with the note that the person is a member already and that what they can do stays the same.
- **Removing the keys from a browser.** **Clear this browser**, and signing out with **Also remove my tasks from this browser**, tell owners that they need their encryption key to open their shared projects again, and members without an encryption key that they need their invite link.
- **Stop sharing** needs the key, because the browser has to decrypt the project to take it back. This is checked before the server is asked.

## Agents

What an agent sends and receives passes through the server, so the key may not be part of it.

- `share_project`, `create_invite_link` and `join_project` are removed, because a link is of no use without the key. The person shares, invites and joins in the app. The permission **Share projects** keeps removing members and stopping sharing.
- An agent can do no more than the person: in a project that they can only view, every change is refused. `list_projects` and `list_members` show the role. Changing a role is left to the app.
- A locked project is listed without its name, and every other call for it is refused with the reason.
- What an agent reads in a chosen project still passes through the server in readable form, as [SPEC-mcp.md](SPEC-mcp.md) describes.

## Technical design

### Encrypted content

There is one encrypted document per task (title, description, due date, sub-tasks) and one per project (its name, the column names by column id, and how many finished tasks are shown if that is not the usual number). Each is JSON in the `SBE1` format of [SPEC-encryption.md](SPEC-encryption.md#encrypted-documents). The additional data also names the kind, project or task, so that one cannot stand in for the other.

The server can still delete tasks, return older ones, or swap the content of two tasks of a project. It cannot make up content without the key.

After decryption, content goes through the same checks as an imported file. A damaged task is shown as damaged and can be deleted. The others keep working.

### Backend

A new migration deletes all online projects with their tasks, members and invites, and replaces the readable columns:

- `projects`: `content` and `key_id` instead of `name`. The names go out of `columns`.
- `tasks`: `content` instead of `title`, `description`, `due_date` and `subtasks`.
- `project_invites`: `email` and `role`, with one open invite per project and address. `project_members`: `role`.
- `project_keys`, new: a person's own copy of a project key, with the ID of the account key it is encrypted with.

| Call | Change |
|---|---|
| `ShareLocalProject` | Takes the key ID, encrypted content, and the owner's own copy of the project key with the ID of their account key. Refused with `WRONG_KEY` if that is not the account's current key |
| `CreateTask`, `UpdateTask` | Take encrypted content and the key ID |
| `UpdateSubtasks` | Removed. Sub-tasks are part of the task's content, and `UpdateTask` changes them |
| `RenameProject`, `UpdateColumns` | Take the project's new content. Both are refused if the project was changed since, which needs a version on the project |
| `SaveProjectKey` | New. The caller's own copy of a project key |
| `CreateInvite` | Takes the email address and the role. For a member it returns a new link for them, marked as such |
| `AcceptInvite` | Refuses another address with `FailedPrecondition` and the reason `WRONG_ACCOUNT` |
| `ListInvites`, `CancelInvite` | New, owner only |
| `SetMemberRole` | New, owner only |
| `ListProjects`, `ListMembers` | Return the role. `ListProjects` also returns the key ID and the caller's own copy |
| `CreateProject` and the online Workspace | Removed. Nothing reaches the server except by sharing |

- A role is `editor` or `viewer`. Every call that changes a project or its tasks, including undo, checks it in the same transaction as the change, and refuses viewers with `PermissionDenied`.
- Moving, placing and deleting tasks stay as they are, because they need only ids and columns.
- A write with a key ID other than the project's is refused with `FailedPrecondition` and the reason `WRONG_KEY`.
- Every change of content needs the version it is based on. Two people who edit different sub-tasks at the same moment can now conflict, where the browser combines the change with the new state and tries again.
- Encrypted content may have up to 320 KiB per task, and 16 KiB for the project's name and column names. That is enough for the longest texts the app allows. Anything larger is refused with `ResourceExhausted` and the reason `TOO_LARGE`.
- The tasks of a project may have up to 4 MiB of encrypted content together, because the project has to fit in the owner's browser again when sharing stops. A new task or a longer text beyond that is refused with `TOO_LARGE` too. A project that is already larger stays readable, and its tasks can still be moved, shortened and deleted.
- The server checks the size of content, the `SBE1` mark, column ids and the number of tasks. The app checks everything else, such as empty titles, dates, and column names that appear twice.
- `ShareLocalProject` carries a whole project, so `infra/Caddyfile` has to allow it to be large.
- The address of the caller comes from their sign-in token, never from the request.

### Frontend

- `store/remote.ts` encrypts and decrypts, so that the rest of the app keeps working with ordinary projects and tasks.
- Read-only means "cannot be reached" for online projects today. That has to be kept apart from "can only view", which still shows the project.
- `encryption/` gets the project key and its storage, next to the account key. `sharing/` gets the dialogs and the link.

## Phases

All are built.

1. **Encryption.** Sharing, the link with the key and locked projects, with the wording in the app, on the About page and in `README.md`.
2. **Invites and roles.** Until then, whoever has the link can join, and every member can edit, as today.
3. **Getting the key back with the encryption key.** Until then, a new device needs the link.
4. **Removing the passcode.**

## Acceptance criteria

- No title, description, sub-task, due date, project name or column name of a shared project is in the database.
- The project key appears in no request, log or agent answer, including the sign-in request after opening a link. It is gone from the address bar and the page's history entry once the app has started.
- Somebody without an account can open a link, register by email, and land in the readable project.
- A second device of a member opens the project after opening the link again, and shows nothing of its content before. If it has the encryption key, it opens the project without asking.
- A project cannot be shared without a copy of its key for the current encryption key of the owner, also when calling the server directly.
- An owner whose browser was cleared gets the project back with the encryption key.
- A new link for a member opens the project in another browser of theirs. It stops working when they are removed, and works for nobody else.
- After the encryption key was changed, the new one brings the project keys back, and the old one does not.
- Somebody signed in with another address cannot join, also when calling the server directly, and the invite stays usable for the right person. The answer of the server and the screen contain nothing of the project.
- Two open invites for different addresses work independently of each other.
- A member can open the link they joined with on a second device, also after 7 days, and gets into the project. Somebody else cannot join with it.
- A link with a missing or wrong key stores nothing, and the app says that the link is incomplete.
- A viewer can read everything and change nothing, also when calling the server directly. A changed role applies from the next request.
- A removed member is refused by the server at once.
- Sharing again after **Stop sharing** uses a new key, and the content encrypted with the old one is deleted from the server. See [SPEC-offline-first.md](SPEC-offline-first.md#shared-projects).
- Stopping sharing returns all content to the owner's browser, and does nothing if the key is missing.
