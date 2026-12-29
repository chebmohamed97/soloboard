# Custom columns

Each project has its own list of columns. This file takes precedence over `SPEC.md` and `SPEC-offline-first.md` where they differ.

## Columns

- A board has 1 to 12 columns, in an order the owner chooses.
- A column has an id, a name, a colour, and may be the board's done column.
- Names are required, up to 50 characters, and unique within the board, ignoring case and surrounding spaces.
- At most one column is the done column. It may have any name and any position.
- At least one column must not be the done column, so a board with one column cannot mark it as done.
- New projects start with To do, In progress, Waiting and Done (the done column). All four can be changed.
- Colours are assigned automatically: the default columns keep theirs, and a new column takes the first palette colour the board does not use yet.

The first column that is not the done column is the **first open column**.

## What the done column means

- Ticking a task moves it to the done column. Unticking it moves it to the first open column.
- Tasks in the done column are finished. They are left out of open counts, My tasks and Up next.
- A board without a done column has no checkboxes, and all its tasks are open.
- Changing which column is done takes effect on every task at once. The editor says how many tasks become finished or open before saving.

No other column has a special meaning. New tasks go to the first open column unless they are added from another column. My tasks follows the board order.

Up next on Home shows open tasks that are overdue or due within 7 days, for every board.

## Finished tasks

Finished tasks add up, so the done column shows only the newest ones, and keeps the others out of the way without deleting them.

- The task finished last is on top. Everything else follows from that: a task added to the done column goes to the top, and moving up and down is as on the screen.
- The newest 5 are shown. The owner can choose 10, 20 or all of them under **Finished tasks to show** in the editor of the columns. The number belongs to the project, so in a shared project it is the same for everyone.
- The others are in a pile below, "12 older tasks", which looks the same however many there are. A click spreads them out, and another one stacks them again. It is closed whenever the board is opened. In the list view it is a line instead.
- A single older task is shown like the others, because a pile would take as much room.
- The sub-tasks of a finished task are closed whenever the board is opened, and its card shows only how many are done. A click on that number opens the list, where they can be ticked, and another one closes it. Cards in other columns always show the list.
- The number next to the name of the column counts all finished tasks, and search finds all of them.
- Which tasks are the newest is a matter of their place, not of dates, so cards can be dragged into and out of the pile. A card dropped on the closed pile becomes the first one in it.
- The stored order is the same as in every other column, with the newest task at the end. Only showing it turns it around, for people and for agents.

## Editing columns

- When creating a project, the columns are shown as one collapsed line that can be opened to change them. Creating a project with the default columns takes no extra steps.
- On an existing project, "Edit columns" on the board opens the same editor: add, rename, reorder, delete, choose the done column, and how many finished tasks it shows. Everything is applied together on Save, or not at all.
- The Workspace can be edited like any project.
- Every action works by keyboard and on a phone.
- Deleting an empty column needs no question. Deleting one that holds tasks asks which remaining column receives them, with the neighbouring column suggested. They are added after the tasks already there. Tasks are never deleted with a column.

## Board layout

- On a wide screen the columns share the width, each at least 240px, and the board scrolls sideways when they do not fit. Columns also have a maximum width, so a board with few columns stays readable.
- On a phone the columns are stacked.

## Shared projects

- Sharing a project, and stopping sharing, keeps its columns.
- Only the owner can edit the columns. Members can move tasks between them.
- An edit based on an outdated list of columns is refused, and the current list is loaded. The same applies to placing a task in a column that has been deleted.
- Undoing the deletion of a task whose column has gone puts it in the first open column.

## Stored data

Browser data, backup files and synced copies move to `schemaVersion` 2:

- A project has `columns`: a list of `{ id, name, color, done }`. `color` is a palette name, not a colour value, so it suits the light and dark themes.
- The done column can have `shown`: 10, 20 or `"all"`. Without it, 5 finished tasks are shown. An unknown value counts as none. It was added later without a new version, because older data is valid as it is.
- A task's `status` is the id of a column in its project. Reading data in which it is not is an error.
- Version 1 data is upgraded by giving every project the default columns, whose ids are the old statuses: `todo`, `progress`, `waiting`, `done`. Tasks do not change.
- Version 1 backups can still be imported. Older versions of the app refuse version 2 data instead of misreading it.

In a shared project, `shown` is encrypted together with the names, so the server does not know it.

PostgreSQL stores the columns with the project, and the column id with the task. Existing rows are converted the same way.

## Combining two copies

- The list of columns is combined as one value. If only one side changed it, that change is kept. If both did, the later edit wins and a notice offers the other list.
- A task whose column is not in the resulting list moves to the first open column, or to the done column if it was finished and the board has one. The same rule is used when importing a backup and when undoing a deletion.
