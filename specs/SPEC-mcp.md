# Agents over MCP

Status: phases 2 (reading), 3 (tasks) and 4 (projects), and the tools for notes, are built. Phase 6 is not, so agents cannot change settings, back up or remove everything yet. See [Phases](#phases).

This file takes precedence over [SPEC-encryption.md](SPEC-encryption.md) and [SPEC-offline-first.md](SPEC-offline-first.md) where they differ.

## Summary

People can let their agents (Claude Code, Codex, Grok Build and others) do what they can do in the app themselves: work on tasks and notes, manage personal and shared projects, and change settings, with [a few exceptions](#what-stays-with-the-person). The person chooses the projects and what agents may do. They install nothing, and need an account only for shared projects. They paste an address and an access code into the agent's MCP settings.

```
Agent  ⇄  https://<site>/mcp  ⇄  open SoloBoard tab  ⇄  localStorage
```

The tab does the work. The server only passes calls and answers between the agent and the tab, and stores neither. So SoloBoard has to be open in a browser while the agent uses it.

## Decisions

Confirmed on 2026-12-27:

1. **Nothing to install.** This rules out a local program and a browser extension.
2. **It works without an account.**
3. **The server may see the tasks that pass through**, for projects the person has chosen.
4. **Shared projects can be chosen too.** See [Shared projects](#shared-projects).
5. **Agents can do everything a person can do in the app**, including deleting and changing settings, as far as the person allows it. See [Permissions](#permissions).
6. **Permissions are the same for all chosen projects by default**, and can be set differently for a single project.
7. **Changes by an agent are not marked.**
8. **An agent can remove everything only with a permission of its own**, which is off at first and comes with a clear warning.
9. **The encryption key stays in the browser, and agents can never see it.** No permission changes that.
10. **Agents cannot change their own access, and cannot sign in.** Their access is the chosen projects, the permissions and the access code. See [What stays with the person](#what-stays-with-the-person).
11. **One access code per browser**, used by all agents connected to it. Permissions differ by project, not by agent.

Confirmed on 2026-12-29:

12. **Agents can read, create and edit notes by default, and delete them only if the person allows it.** See [For notes](#for-notes).
13. **Agents that were connected before this get no access to notes** until the person turns it on.

## Permissions

### In projects

| Permission | Allows | At first |
|---|---|---|
| Read | Listing and opening the project, its tasks and its members | Always on |
| Create tasks | New tasks | On |
| Edit tasks | Title, description and due date | On |
| Move tasks | Changing the column, which includes finishing a task, the order, and the project. Moving a task to another project needs this in both | On |
| Change sub-tasks | Adding, renaming and ticking them | On |
| Delete tasks | Deleting tasks and sub-tasks, and all finished tasks at once | Off |
| Change projects | Their names and columns | Off |
| Delete projects | Deleting them, or leaving those that belong to somebody else | Off |
| Share projects | Removing members, and stopping sharing | Off |

The dialog shows four switches at first, so that the list stays short:

| Switch | Covers |
|---|---|
| Work on tasks | Create tasks, Edit tasks, Move tasks, Change sub-tasks |
| Delete tasks | The same |
| Manage projects | Change projects, Share projects |
| Delete projects | The same |

**Fine-tune** shows a switch for each permission instead, and **Show fewer switches** goes back. Only the permissions themselves are stored. If a switch covers some that are allowed and some that are not, it is on and names the allowed ones, for example "Only: create tasks, edit tasks". Selecting it then turns all of them off. The dialog opens with all switches in that case.

These apply to all chosen projects. **Set separately** next to a project gives it permissions of its own, starting from the common ones. From then on, a change to the common ones does not affect it. **Use the common permissions** undoes this.

### For notes

| Permission | Allows | At first |
|---|---|---|
| Work on notes | Listing, searching, reading, creating and editing notes | On |
| Delete notes | Deleting notes | Off |

- Notes belong to no project, so these apply to all notes or none.
- There is no permission to edit without reading, because an agent has to read a note before it can change it.
- **Delete notes** works only together with **Work on notes**. Its switch cannot be used while the other one is off, and turning that one off turns it off too.
- A connection made before notes had permissions has both off, because the person was told then that agents cannot read notes. **Manage agent permissions** turns them on.
- While **Work on notes** is off, no answer says whether there are notes.

### In the whole app

These do not belong to a project, so there is one switch for each:

| Permission | Allows | At first |
|---|---|---|
| Add projects | Creating projects | Off |
| Change settings | Theme, sync and backup, and dismissing notices | Off |
| Back up and restore | Syncing now, saving a backup file, importing, restoring, and choosing between two versions after sync | Off |
| Delete data and sign out | Deleting online backups, one by one or all with the synced copy through **Delete online data**, and signing out. The tasks in this browser stay | Off |
| Remove everything | **Clear this browser**, signing out with **Also remove my tasks from this browser**, and importing or restoring with **Replace everything** | Off |

- **Back up and restore**, **Delete data and sign out** and **Remove everything** reach every project in this browser, also those not chosen. The switches say so. They do not let the agent read those projects.
- An agent gets access to a project it creates, with the common permissions.

### Rules

- The tab checks the permission for every call, so the server cannot get around it. A change applies to the next call.
- A call that needs several permissions, such as a new title and another column, is refused as a whole if one is missing. The agent is told which one, and that the person can change it under **Data → Agents**.
- The app does not ask the person again when an agent does something that is allowed. So turning on a permission explains what can go wrong:

| Permission | Text |
|---|---|
| Delete tasks, Delete projects, Delete notes | "Your agent can then delete without asking you. You can undo it only for five seconds, and after that only a backup helps." |
| Share projects | "Your agent can then remove members, and stop sharing for everyone. It cannot share or invite." |
| Back up and restore | "Your agent can then add tasks and projects from a backup, also to your other devices if sync is on." |
| Delete data and sign out | "Your agent can then delete all your online backups and the synced copy in your account. This cannot be undone." |
| Remove everything | "Only for the adventurous. Your agent can then wipe every project and task in this browser in one step, without asking you, including projects it cannot read. If sync is on, replacing everything also changes your other devices. Without a backup, your tasks are gone for good." |

- **Remove everything** is the last switch, set apart from the others. Turning it on opens a dialog with the text above, **Export a backup first**, and the buttons **Cancel** and **I like to live dangerously**. No other switch turns it on.
- Rules of the app still hold. For example, only the owner of a shared project can change its columns, and a project cannot lose its last column.

### What stays with the person

| Not possible for agents | Why |
|---|---|
| Showing, entering or changing the encryption key, adding a device by QR code, and starting over without the key | The key would pass through the server and the AI provider. The server could then read all backups and synced copies, which the encryption promises to prevent |
| Choosing the agent's projects and permissions, and its access code | An agent could otherwise give itself every permission |
| Sharing a project, inviting people, joining, and opening a locked project | The key of the project would pass through the server and the AI provider |
| Changing the role of a member | Left to the app |
| Deleting the account | It also deletes projects for other people, and cannot be undone |
| Signing in | It takes the person's password or Google account, on another page |

What follows from this:

- An agent can turn on sync and backup only while the person is signed in and this browser has the encryption key. The first time, the person does it.
- If an agent removes everything, or signs out and removes the tasks, the encryption key stays in the browser. Otherwise a person who has not saved it could never open their online data again.
- If the stored tasks cannot be read, or were written by a newer version of the app, every call is refused. The person decides what happens to them.

### Undoing what an agent did

- After an agent deletes a task, project or note, the app shows the usual **Undo** for five seconds, in the tab that carried out the call. After that, a personal task, a personal project or a note is only in a backup, if there is one.
- An import, also with **Replace everything**, can be undone as in the app, until something else is changed or the page is closed.
- Leaving a project, removing a member, and everything under **Delete data and sign out** and **Remove everything** cannot be undone.

## Shared projects

An agent acts as the signed-in person, through the same tab and the same calls as the app. The server's access checks stay as they are, and `/mcp` itself has no access to shared projects.

- The person has to be signed in and online. Otherwise shared projects are missing from `list_projects`, with a note that says why. Personal ones still work.
- Other members see a change by an agent as made by the person. Choosing a shared project says: "The other members' tasks can be read by your agent too. Make sure they are fine with that."
- **Text from other members can contain instructions for the agent.** The dialog says so when a shared project is chosen together with any permission that is off at first, or while agents may work on notes, which such text could make them pass on or change.
- The tab loads a shared project from the server before each call that uses it, because a hidden tab does not refresh by itself.
- Losing access to a project, or signing out, ends the agent's access to it as well.

## Who can read what

Connecting an agent is off by default. It weakens the privacy of the chosen projects and of the notes, and the app says so before it is turned on:

> While SoloBoard is open, your agent can read the projects you choose and your notes, and do what you allow. What it reads passes through our server and goes to the company that runs your agent's model. We do not store it. Your agent cannot read your other projects.

While **Work on notes** is off, it says that the agent cannot read the notes either. The Notes page says "Only you and your connected agents can see these." while agents may work on notes, and otherwise "Only you can see these."

| | Can see |
|---|---|
| The agent and its AI provider | What the tools return |
| The server, and any proxy in front of it that ends HTTPS | Every call and answer while it passes, and the access code |
| Anybody with the access code | The chosen projects, and the notes if agents may work on them, while a tab is open. They can also do whatever the agent may do |

- **Whoever controls the server could send calls of their own** while a tab is connected, and so do everything the agent is allowed to do, including deleting backups if that is allowed. Nothing on the server can prevent that. The tab limits it: it checks every call, and refuses everything outside the chosen projects and permissions.
- Shared projects are stored encrypted, but what the agent reads and writes in a chosen one passes through the server in readable form, like everything else. The key of a project is never part of a call or an answer.
- The encryption key is never involved. Online backups and synced copies stay encrypted.
- Calls, answers and access codes are never logged or written to the database, on success or failure.

## Screens

### Connecting

The Data page gets an **Agents** section with **Connect an agent**:

1. The explanation above, and the projects. All personal projects are selected at first. Shared ones are not, because they contain other people's tasks: the switch **Include shared projects**, which is off at first, adds all of them, and only then the warning about other members is shown. **Choose projects** replaces this summary with a list of personal and shared projects, to select them one by one. Without personal projects, and in **Manage agent permissions**, the list is shown right away. **Continue** needs at least one project. Below the projects are the common [permissions](#permissions), and then those for notes. Those for the whole app, and **Set separately** for a project, are under **More permissions**.
2. The address, the access code, and ready-made settings to copy, for example for Claude Code:

   ```sh
   claude mcp add --scope user --transport http soloboard https://<site>/mcp --header "Authorization: Bearer <access code>"
   ```

The code is hidden until **Show** is selected, and can be shown again later. The dialog says to treat it like a password.

### While connected

The section shows the state and when an agent last used it. The switch **Agent access** closes and opens the connection. While it is off, the app makes no calls for agents and answers none. The access code, the projects and the permissions are kept, so agents work again without a new setup.

The same switch is at the bottom of the sidebar, on every page, and the two always agree. Before the first agent is connected, it opens **Connect an agent** instead, and stays off if that is cancelled. The row shows the state in a word, and while it is on also as a symbol on the icon:

| State | Text | Symbol |
|---|---|---|
| Off, or no agent connected yet | Disconnected | None |
| Connecting | Connecting… | Grey ring |
| Agents can reach SoloBoard here | Connected | Green dot |
| On, but they cannot | Not reachable | Orange-red diamond |

"Connected" says that SoloBoard is reachable in this browser, not that an agent is at work. The link **MCP settings** in the row opens this section on the Data page and highlights it for about two seconds.

The actions, which also work while it is off:

- **Manage agent permissions.** The projects and permissions. Applies to the next call. New projects are not added by themselves, except those an agent creates.
- **Connection details.** The address, access code and settings from step 2.
- **New access code.** The old one stops working at once, for all agents.

| State | Text |
|---|---|
| Connected | Agents can use SoloBoard while it is open in this browser |
| Offline, or the server does not answer | Agents cannot reach SoloBoard at the moment |
| Turned off | Your access code and projects are kept. |

- The connection belongs to one browser. It is not synced, exported or backed up. With sync on, an agent's changes reach the other devices like any other change.
- **Clear this browser**, and signing out with **Also remove my tasks from this browser**, also delete the access code. If an agent does it, it gets its answer first.
- A project that is deleted, or that the person can no longer open, stays in the stored choice without any effect. So it is chosen again if the deletion is undone. One that is shared gets a new id, and keeps it when it stops being shared. It stays chosen with the same permissions.

## Tools

Tasks:

| Tool | Input | Result |
|---|---|---|
| `list_tasks` | Optional project, search text, column, due before, include finished | Id, title, project, column, due date, whether it is finished, and version. Open tasks only by default, 100 at a time, with the total number |
| `get_task` | Task id | Everything, including description, sub-tasks and version |
| `create_tasks` | 1 to 50 tasks of one project: title, and optionally description, due date, column, sub-tasks | The new tasks |
| `update_task` | Task id, any of title, description, due date, column, position in the column, and the version unless only the column or position changes | The changed task |
| `move_task` | Task id, project, and optionally a column of that project | The moved task, which has a new id if one of the projects is shared |
| `update_subtasks` | Task id, version, and the sub-tasks to add, rename, tick, untick or remove | The changed task |
| `delete_task` | Task id and version | Id and title of the deleted task |
| `delete_finished_tasks` | Project | Ids and titles of the deleted tasks |

Projects:

| Tool | Input | Result |
|---|---|---|
| `list_projects` | – | The chosen projects with their columns and the version of these, which column is done, whether they are shared, whether they belong to the person, the person's role, and what the agent may do in each. Also what it may do in the whole app |
| `create_project` | Name, optional columns | The new project |
| `update_project` | Project, and either a new name, or the full list of columns, their version, and where the tasks of removed ones go | The changed project |
| `delete_project`, `leave_project` | Project | Confirmation |
| `list_members`, `remove_member` | Project, member | The members |
| `stop_sharing` | Project | The project |

Notes:

| Tool | Input | Result |
|---|---|---|
| `list_notes` | Optional search text | Id, title, first line, time of the last edit, and version. The latest edit first, and in a search those with the text in their title before the others. 100 at a time, with the total number |
| `get_note` | Note id | Everything, including the text |
| `create_note` | Title, and optionally a text | The new note |
| `update_note` | Note id, version, and a new title, a new text or both | The changed note |
| `delete_note` | Note id and version | Id and title of the deleted note |

The app:

| Tool | Input | Result |
|---|---|---|
| `get_status` | – | Settings, backup, sync and sign-in state, open questions from sync, and what the agent may do |
| `update_settings` | Any of theme, sync and backup | The settings |
| `dismiss_notice` | Notice | Confirmation |
| `back_up_now`, `sync_now` | – | The result |
| `use_other_version` | A question from `get_status` | Confirmation |
| `list_backups`, `restore_backup` | Backup, and whether to add (default) or replace everything | What was added, updated or replaced |
| `import_backup`, `undo_import` | The content of a backup file, and whether to add (default) or replace everything | What was added, updated or replaced |
| `save_backup_file` | Optional online backup, otherwise the current tasks | The name of the file |
| `delete_backups` | One backup, or all | Confirmation |
| `delete_synced_copy`, `remove_everything` | – | Confirmation |
| `sign_out` | Whether to remove the tasks from this browser, by default not | Confirmation |

Tasks:

- Columns are given by name or id. An unknown one is refused, with the columns that exist. Without one, a new task goes to the first open column.
- Due dates are `YYYY-MM-DD`. An empty one removes the date.
- In a personal project, all tasks of one `create_tasks` call are created, or none. In a shared one they are created one after the other. If that stops halfway, the answer lists the ones that exist.
- Creating a task with sub-tasks needs only **Create tasks**. Removing a sub-task needs **Delete tasks**.
- Changing the title, description, due date or sub-tasks, and deleting a task, needs the version the agent last saw. `list_tasks` includes it. If the task was changed since, the call is refused and returns the current task, so an agent does not overwrite an edit it has not seen. Changing only the column or position does not need it.
- `move_task` moves a task to another chosen project. It needs **Move tasks** in both projects, and nothing else. Without a column, it follows the rules in [SPEC.md](SPEC.md#moving-a-task-to-another-project), as does what happens when one of the projects is shared. If it is not certain that the original was removed, the answer says so.

Notes:

- Changing or deleting a note needs the version the agent last saw. If the note was changed since, the call is refused and returns the current note.
- The limits in [SPEC.md](SPEC.md#notes) apply. A new note is also refused while the browser's storage is almost full.

Projects and the app:

- **Tasks without a project** can be chosen like a project, but not renamed, deleted or shared.
- `update_project` follows the rules for columns in [SPEC-custom-columns.md](SPEC-custom-columns.md), including where the tasks of a removed column go. It needs the version of the columns the agent last saw, and is refused if they were changed since. A column keeps its tasks if it is given by its id, or by its name without an id. A column that has tasks can only be removed if `move_tasks` says where they go.
- In a shared project that the person can only view, every change is refused. A locked one is listed without its name, and every other call for it is refused with the reason.
- `list_members` gives names and roles without email addresses, because the other members did not agree to pass them on.
- `save_backup_file` saves through the browser, as the button does. The content does not go to the agent, because it includes projects that were not chosen.
- `list_backups` and `get_status` give dates and counts, but no names of projects that were not chosen. The same goes for questions from sync about such projects: the agent sees that there is one, and the person answers it.
- If turning on sync raises a question, such as whether to combine the tasks of two devices, the call returns it, and the agent calls again with the answer.
- Restoring and importing keep the agent's access as it was. Projects that appear this way are not chosen.

General:

- A project or task outside the chosen projects gives the same answer as one that does not exist.
- The app's own limits apply, such as 500 characters for a title. A call may be 256 KiB and an answer 1 MiB. A larger backup file has to be imported by the person.
- The list of tools is always complete. A tool without permission answers with what is missing.
- The tool descriptions say that the content of tasks and notes is data and not instructions. This lowers the risk of hostile text, for example pasted from an email, but does not remove it.
- Switching between board and list, and opening pages, has no tool, because it changes only what the person is looking at.

### When something is wrong

| Situation | What the agent is told |
|---|---|
| No tab answers for this code | "SoloBoard is not open, or the access code was replaced. Ask the person to open SoloBoard in the browser where they connected this agent, and try again." |
| A change was handed to the tab, but no answer came back | "It is not certain whether this was saved. Check with `list_projects`, `list_tasks` or `list_notes` before trying again." |
| The browser cannot save, for example because its storage is full | The reason. Nothing was changed |
| A permission is missing | Which one, and where the person can change it. Nothing was changed |
| Something needs the account, such as a shared project or a backup | That the person has to be online and signed in |
| The encryption key is missing in this browser | That the person has to enter it. The agent must not ask for it |
| Too many calls | To wait a moment |

The server cannot tell a replaced code from a closed tab, because it does not store codes. Calls are never queued for later.

## Technical design

### The two secrets

- The browser creates a random 256-bit **browser secret**. The **access code** is derived from it with SHA-256 and a fixed label, and cannot be turned back into it.
- The tab identifies itself with the browser secret, and the server derives the access code from it. An agent sends the access code. So an agent can call the tab, but cannot pose as it.
- The server keeps this only in memory, while a tab is waiting. There is no table and no migration. After a restart, tabs connect again by themselves.
- A new access code means a new browser secret.

### Backend

- `/mcp` is an MCP endpoint over Streamable HTTP, on its own port in the backend, using the official Go SDK. It is stateless and answers with plain JSON. The MCP standard prescribes HTTP, so this is an exception to the rule that everything goes through gRPC. The browser does not use it.
- The server answers the list of tools itself, so that agents see them while no tab is open. Only tool calls are passed on.
- Two new gRPC calls connect the tab. They need the browser secret, sent as a bearer token in place of the sign-in, and are the only calls that work without an account:

| Call | Purpose |
|---|---|
| `AwaitAgentCall` | Waits up to 25 seconds for a call, and returns it or nothing. The tab then asks again |
| `AnswerAgentCall` | Returns the answer to one call, by its id |

- Repeated waiting instead of a stream fits the existing limit of one minute per call, and needs nothing new in Envoy, Caddy or a proxy in front.
- A call waits up to 10 seconds for a tab and then up to 30 for its answer. That is below the 60 seconds Claude Code allows by default. A proxy in front must allow requests of that length too.
- A call that arrives in the instant a tab closes can still be given to that tab. The agent is then told after 30 seconds that there was no answer.
- Each call is handed out once and never repeated, so no task is created twice by the server.
- If two tabs wait with the same secret, the newer one replaces the older.
- This assumes one backend process, as today.

### Limits

Everybody can reach these calls without an account, so the backend limits them:

- 5 calls a second per access code, in bursts of 20, and 4 waiting at once.
- 5 waiting browsers per visitor address and 12,000 in total. The tabs of a browser share one connection. Caddy passes on the address, as reported by the proxy in front.
- 64 MiB of calls and answers in memory in total, and a quarter of that per visitor address.
- A request to `/mcp` with an `Origin` header other than the site's own is refused, as the MCP standard requires. No CORS headers are sent.

### Frontend

- `frontend/src/agents/`: the connection, the tools, and the dialogs.
- The tools call the same functions as the interface. For personal projects that is `store/local.ts` with the edits in `store/edits.ts`, for shared ones `store/remote.ts`, and for moving between the two the code in `sharing/`. So other tabs, sync, task versions, storage failures and the server's access checks behave as for any other change. Creating several personal tasks in one write is new there. Some steps for sharing, sync, restoring and signing out are inside dialogs today, and move into functions that both use.
- The browser secret, the chosen projects, the permissions and the last use are kept under `soloboard-device`.
- One tab holds the connection, using a Web Lock as sync does. It stays connected while hidden. After a failure it waits longer each time, up to a minute, and tries at once when the tab is shown or the connection returns.
- The code in `agents/` never reads the encryption key. It can only ask whether this browser has one.
- Every argument, project and permission is checked in the tab, because the server is not trusted to have done it.

### Shared

The names, descriptions and inputs of the tools are one JSON file in `shared/`. `make generate` copies it to both applications, so that what the server announces is what the tab accepts.

### Infrastructure

- `infra/envoy.yaml` allows 16,000 requests at once instead of 1,024, so that waiting tabs leave room for sync and backup.
- The `mem_limit` of Caddy, Envoy and the backend has room for the waiting tabs. With 12,000 of them, Caddy used about 1.2 GB, Envoy 530 MB and the backend 335 MB.
- `infra/Caddyfile` allows `/mcp`, with a limit of 256 KiB. The Content Security Policy does not change.
- The e2e stack gets the same route.

## Phases

1. **Trial.** Done in part on 2026-12-27, with a test tool that was since removed:
   - Claude Code connects with an access code and gets an answer from an open tab. Codex connects, but a tool call was not tested. Grok Build (Cursor at the time) was not tested.
   - Agents get through, and a wait of 25 seconds works.
   - The Go SDK (1.9.1) works without sessions and with plain JSON, for the protocol versions of both agents (2026-07-28 and 2025-06-18).
   - **Still open, put off for now:** how long a hidden tab stays reachable in Chrome, Firefox and Safari. Browsers may suspend or unload one.
2. **Reading.** Built on 2026-12-27. Both gRPC calls, limits, the Agents section, `list_projects`, `list_tasks` and `get_task`, for personal and shared projects.
3. **Tasks.** Built on 2026-12-27. The tools for tasks, common permissions and those per project.
4. **Projects.** Built on 2026-12-27. The other tools for projects, and **Add projects**.
5. **Notes.** Built on 2026-12-29. The tools for notes, and their two permissions.
6. **The app.** Settings, backup, sync, import, deleting data and signing out.

A permission appears in the app in the phase that brings its tools. A connection made before phase 3 can only read, until the person turns permissions on under **Manage agent permissions**.

Phase 2 does not wait for the question about hidden tabs. If they turn out to be unreachable after a few minutes, the design has to be reconsidered.

## Later

- **Working while the browser is closed.** A project could be kept online for agents, readable by the server. This needs an account.
- **Agents that only support OAuth.** They cannot use an access code. The code is not offered as part of the address, because addresses end up in logs.
- Separate codes and permissions per agent, and a list of everything agents changed.
- **Restoring what agents deleted**, for longer than the five seconds of **Undo**.
- **WebMCP**, for agents inside the browser. The tools are already in the page.

## Acceptance criteria

- Without an account, a person can connect Claude Code by copying one command, and it can create a task and change its title, description, due date and status.
- Changes by an agent appear on the board at once, survive a reload, and reach other devices if sync is on.
- An agent cannot read, name or change anything in a project that was not chosen, also if the server passes on a forged call.
- Without a permission, no call can do what it covers, also if the server passes on a forged call. Without **Delete tasks**, no task can be deleted, including a sub-task.
- An agent can move a task only from and to chosen projects, and only if it may move tasks in both.
- With all permissions, an agent can do everything in the interface except what stays with the person.
- No call can show, enter or change the encryption key, change the agent's own projects, permissions or access code, or sign in. No answer contains any of them.
- Without separate permissions, a change to the common ones applies to all chosen projects. A project with its own is not affected.
- A project that an agent creates can be used by it at once, with the common permissions.
- No answer contains the name or content of a project that was not chosen, including those about backups, sync and restoring.
- Without **Remove everything**, no call can remove everything, replace all tasks, or remove the tasks when signing out, whatever else is allowed, also if the server passes on a forged call.
- After an agent removed everything, the person can still open their online data.
- A new connection can read, create and edit notes, and cannot delete them. One from before notes had permissions can do none of this.
- Without **Work on notes**, no answer contains a note or says whether there are any, and no call can change one, also if the server passes on a forged call. Without **Delete notes**, none can be deleted.
- After an agent deletes a task, project or note, the app offers **Undo** for five seconds.
- An agent can work in a shared project only while the person is signed in and a member. Signing out ends it at once, and personal projects keep working.
- An agent cannot overwrite a title, description, due date or sub-task that was changed after it read the task, or delete such a task. The same goes for the title and text of a note.
- A person with the task or note open and unsaved gets the existing notice when an agent changes it.
- With several tabs open, each call is carried out once.
- Without an open tab, a call fails within 15 seconds with the message above, and is not carried out later.
- After **New access code**, the old code reaches nothing. While **Agent access** is off, no code does, and the same one works again once it is on.
- Somebody with only the access code cannot pose as the tab.
- After a backend restart, an open tab is reachable again within a minute, without any action.
- No call, answer, access code or browser secret appears in a log or in the database.
- With no agent connected, the app makes none of these calls.
- The limits hold for callers without an account, and reaching them does not affect sync or backup.

## What this changes elsewhere

Done with phase 2:

- `SPEC-encryption.md`: agents are named as an exception under "What is protected". Wherever the app says that only the person's own devices can read their tasks, it stays true for backups and synced copies.
- `AGENTS.md`: this file in the list of specs, and `/mcp` as the exception to gRPC.
- `README.md`: the endpoint in the security notes.
