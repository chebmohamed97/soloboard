# SoloBoard Product Spec

What the app does and the decisions behind it. These files cover their subjects in detail, and take precedence over this one:

- [SPEC-offline-first.md](SPEC-offline-first.md): where tasks are stored, export and import, sync, accounts
- [SPEC-custom-columns.md](SPEC-custom-columns.md): the columns of a project
- [SPEC-encryption.md](SPEC-encryption.md): encryption of synced copies
- [SPEC-shared-encryption.md](SPEC-shared-encryption.md): shared projects, invites and roles
- [SPEC-mcp.md](SPEC-mcp.md): agents

## Product direction

SoloBoard is a fast, simple web app for one person to organize work across projects. It uses a project-board model while keeping the experience focused on an individual's workflow. Next to the projects there is one plain list of private notes, for what is not a task. Avoid features that do not help a person create a project, capture tasks or notes, and move work forward.

Everything personal works without an account. Signing in is only for sync and for shared projects.

## Core concepts

### Project

A project is a named container for tasks and has one board. Projects are listed in a persistent sidebar, which also has the action for creating one. Selecting a project opens its board. The Workspace opens as a list. A person can rename or delete a project.

The Workspace is a project that always exists, for tasks without a project. It cannot be shared. So that it is not taken for a project, it has an inbox icon where projects have their color, and its own row above the projects on Home.

Its page says what it is for: tasks that belong to no project, to be done there or moved to one.

- It opens as a list, with a field on top that is always open and adds to the first open column. The board is one click away, and it has columns like any project.
- Each task in the list has a button that moves it to a project, which can be undone for five seconds. It goes to the same column as it would from the task dialog. The button is there when there is a project that the person can edit. Before a task goes to a shared project, the person confirms that its members will be able to read it.
- Projects keep the chosen view from one to the next. The Workspace does not take it over, or pass its own on.

### Task

A task is a card on a project's board. It has a required title, an optional description and due date, up to 100 sub-tasks, and a status, which is the column it is in. At 100 sub-tasks, the field for a new one gives way to a line that says so.

Clicking a card opens a dialog on the same page, where the task can be read, edited, moved to another column or project, and deleted. Web addresses in the description are links that open in a new tab. Clicking the text beside them edits it.

The dialog grows out of the card or row that was clicked, and shrinks back into it when it closes. The same goes for notes. A task or note opened from search just appears, like a new one. When the card is gone or out of sight, the dialog fades out. Nothing moves for people whose device asks for less motion.

Due dates are calendar days, and follow the device's timezone.

### Board

Each project has its own columns. A new one starts with To do, In progress, Waiting and Done. Waiting covers both work paused by the person and work blocked by someone else.

- A new task goes to the bottom of the first open column, or of the column it is added from.
- The done column is the other way around: the task finished last is on top, and older ones are in a pile below the newest. See [SPEC-custom-columns.md](SPEC-custom-columns.md#finished-tasks).
- Cards can be dragged between columns and within one, and the order is saved. A card can be dropped on a column or anywhere below it, and a placeholder shows where it will land. Dropped anywhere else, it stays where it was.
- The menu of a card moves it to another column, or up and down, and deletes the task. On touch screens, holding the card opens it too. It is not there in projects that can only be viewed.
- The status menu in the task dialog moves a card without dragging. A card moved without a position goes to the bottom, or to the top of the done column.

### Moving a task to another project

The project at the top of the task dialog can be changed. The task moves when it is saved, which can be undone for five seconds.

- It goes to the bottom of the column with the same name, or to the top if that is the done column. If there is none, a finished task goes to the done column, and any other to the first open column. The dialog shows the other project's columns, so another one can be chosen before saving.
- Only projects that the person can edit are offered. When the other project is shared, the dialog says that its members will be able to read the task.
- Between projects in the browser it stays the same task. Shared projects have keys of their own, so a move to or from one creates the task there first and then deletes the original. It gets a new ID, and the person who moved it becomes its creator. If the original was changed in the meantime, the copy is removed again and nothing is moved. If the connection drops halfway, the task can be in both projects but never in none, and the app says so.

### Adding tasks quickly

- **N** opens the dialog for a new task on every page, unless the person is typing or a dialog is open.
- The search box finds projects, tasks and notes. Its last line adds what was typed as a task to the open project, or to the Workspace on other pages and when the project cannot be edited. When nothing is found, Enter adds it.

### Notes

Notes hold what is not a task: ideas, links, things to remember. They are private to the person, stay outside the projects, and can never be shared.

- A note has a title and plain text. Links in the text can be clicked. The title is required.
- Notes stay simple on purpose. There are no images, attachments, formatting, folders, tags, reminders or sharing, and a note is not turned into a task by the app.
- The list shows the title, the first line of the text and when it was last edited, with the latest edit first.
- A note opens as a dialog, like a task, and is saved with **Save changes**, which closes it.
- **Expand** makes an open note fill the page. The sidebar and the top bar stay visible and work. Every note opens small, the app does not remember the size, and changing it neither saves nor loses edits.
- While a note is expanded, going to another page or project closes it. A new task, **N** and tasks from search open on top of it instead, and the note stays as it was.
- Opening another note from search replaces the open one.
- **Escape** closes a note at both sizes. Whatever closes a note asks first when it has unsaved edits.
- Limits: 500 characters for a title, 20,000 for a text, 500 notes, and 1,000,000 characters for all notes together. When the browser's storage is almost full, new notes are refused, so that the room that is left goes to tasks. Existing notes can still be edited.
- A connected agent can read, create and edit notes, unless the person turns that off, and delete them only if allowed. See [SPEC-mcp.md](SPEC-mcp.md#for-notes).

Notes are stored, exported and synced together with personal tasks, see [SPEC-offline-first.md](SPEC-offline-first.md).

### Shared projects

Sharing is per project. The owner invites people by email address, to edit the tasks or only to view them, and only the owner manages the project and its members. Concurrent edits must not silently overwrite each other.

## Pages

- **Home** shows what is overdue or due within a week, and the progress of each project. When there are no projects or tasks yet, it says what SoloBoard is and offers the first steps instead, see "First visit" in [SPEC-offline-first.md](SPEC-offline-first.md).
- **My tasks** lists all open tasks, grouped by project, in the order of each board.
- **Notes** (`/notes`) lists the person's private notes. See [Notes](#notes).
- **Data** (`/data`) is for backup files, sync, the account, agents and deleting data.
- **Install** (`/install`) explains how to install SoloBoard as an app, with the steps for the browser it is open in only. It is linked from the sidebar, but not in the installed app.
  - On iPhone, iPad and in Safari on a Mac, the installed app has its own storage and starts empty. The page says so first and recommends signing in and turning on sync before installing. The same goes for a browser that cannot install apps, because another browser does not have its tasks.
  - Elsewhere the app uses the storage of the browser, so installing comes first, and sync is recommended, so that the tasks are not only there. The button "Install" is shown where the browser offers it, and steps otherwise.
  - Signing in is never required. Browsers rename their menus, so check the steps against their help pages now and then.
- **About** (`/about`) says in short what SoloBoard is for, why it is fast, who can read which tasks, and how agents reach the open tab. It shows one task as the browser stores it and as the server stores it, encrypted. Keep its claims true when storage, encryption, sharing or agent access changes. It is linked from the sidebar.
- **Privacy** (`/privacy`) says what is stored, who can see it and how to delete it. Keep it true when any of that changes. It is linked from the About page. Whoever runs a server can set their name (`OPERATOR_NAME`), an address for questions (`CONTACT_EMAIL`) and which companies they use (`SERVICE_PROVIDERS`). Without them, the page speaks of whoever runs the server.

Whoever runs a server can set the address of a donation page (`SUPPORT_URL`). The app then links to it as "Support SoloBoard" in three places: in the sidebar below About, as a heart in the top bar, and in the last section of the About page. Without an address, none of them is shown. They are plain links that open a new tab: the app loads nothing from the donation service and handles no payments. Supporting is optional, and the app never asks for it with a message or a reminder.

A link to the app that somebody posts elsewhere is shown with a description and a picture (`frontend/public/link-preview.png`). They are the same for every page, so that a link never reveals anything about a project.

## Experience requirements

- The app feels fast and uncomplicated.
- Deleting a project, task or note asks for confirmation, and can be undone for five seconds. Deleting a project deletes its tasks. In shared projects, the server removes them for good about a minute later.
- If a save fails, the app shows an error, keeps the person's edits, and waits for them to retry.
- Closing a task or note with unsaved edits asks whether to save them. Reloading or leaving the page with unsaved edits makes the browser ask first.
- The app is usable on a phone. There the columns are stacked, so that people scroll vertically and not sideways.
- SoloBoard can be installed as an app, see the Install page.
- Fonts are served from the app's own address, so that opening SoloBoard contacts no other company's server for them.

## Not included

- Assignees, and other features for managing a team
- Live push updates
- Advanced issue-tracker features such as sprint planning, custom fields, or reporting

The architecture is described in [AGENTS.md](../AGENTS.md), and running the app in [README.md](../README.md).
