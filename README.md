<img src="assets/icon.svg" width="64" height="64" alt="">

# SoloBoard

SoloBoard is a project board for collecting tasks and moving them through a small, focused workflow, on your own or with a few people on a shared project.

Your tasks live in your browser and need no account. Signing in adds sync between devices, and shared projects.

## Run it locally

You need Docker with Docker Compose. Copy `.env.example` to `.env` and set `POSTGRES_PASSWORD`, `KEYCLOAK_ADMIN_PASSWORD` and `KEYCLOAK_BACKEND_SECRET`.

Before the first start, let Keycloak write to its empty volume:

```sh
docker compose run --rm --no-deps --user root --cap-add CHOWN --cap-add DAC_OVERRIDE --entrypoint chown keycloak -R 1000:0 /opt/keycloak/data/h2
```

Then start everything:

```sh
docker compose up --build
```

Open <http://localhost:8088>. Projects and tasks work without an account.

To sign in, create a user at <http://localhost:8090/auth/admin/>. Log in as `admin` with your `KEYCLOAK_ADMIN_PASSWORD`, choose the `soloboard` realm, and add a user with an email address, a first name and a last name. Then set a password for it under **Credentials**, with **Temporary** off.

To stop it, and keep the data:

```sh
docker compose down
```

## Implemented

- Projects and tasks stored in the browser, usable without an account. After the first visit, the app also opens without a connection.
- Export to a file and import from one, with a preview and undo.
- Agents such as Claude Code can read chosen projects over MCP while SoloBoard is open, without an account. As far as you allow it, they can also work on your notes, change tasks, and create, change, delete and share projects. See [SPEC-mcp.md](specs/SPEC-mcp.md).
- Private notes next to the projects: a title and plain text, at normal size or filling the page.
- Optional sync between devices, off until you turn it on. It keeps the latest version online, and an exported file is the backup.
- Persistent project navigation with create, rename, and confirmed delete flows.
- Each page has its own address (`/`, `/my-tasks`, `/notes`, `/data`, `/install`, `/about`, `/privacy`, `/projects/<id>`), so reload, bookmarks and back/forward work.
- Home overview with what needs attention next (overdue or due within a week) and progress per project. My tasks lists everything open, grouped by project in board order.
- One-click completion with undo, inline "Add task" in every column, keyboard search that also adds tasks (Ctrl/⌘ K), a key for a new task (N), and a light/dark theme that follows the device until you choose one.
- Board and list view of each project.
- Responsive board with 1 to 12 columns of your own per project (To do, In progress, Waiting and Done to start with), task details/editing, sub-tasks, due dates, drag-and-drop or menu-based moves, and persisted within-column ordering.
- Five-second undo after deleting projects and tasks.
- Required title and date validation, save error messages, and retry actions that preserve edits.
- Protobuf/gRPC contract, Go service, PostgreSQL schema, generated clients, gRPC-Web proxy, and the complete Docker Compose stack.
- Optional Keycloak OIDC sign-in, API token verification, and per-user ownership of everything stored online.
- Sign-in is remembered across browser restarts until you sign out, leave the app unused for 30 days, or 90 days have passed. Existing realms need these limits and refresh token rotation set in the admin console, since the realm file is only imported once.
- Shared projects, end-to-end encrypted, with invites by email address, members who can edit or only view, and protection against overwriting each other's edits.

## Where your data lives

- **In the browser.** Projects and tasks are saved in localStorage on that device. Clearing site data removes them, and Safari may clear them after seven days without a visit, so keep a backup.
- **In a file.** The Data page exports everything to a file and imports it again, either adding to what is there or replacing it.
- **Sync.** With sync on, devices on the same account share one copy. Changes made offline are combined on reconnecting. The server keeps only the latest version, so export a file to be able to go back to an earlier one. If the tasks in a browser are ever damaged, it can go on from the synced copy or from such a file.

Synced copies are end-to-end encrypted: the browser encrypts them before uploading, and the server never gets the key. Whoever runs the server can still see names and email addresses, and when and how much was uploaded. Tasks in the browser and exported files are not encrypted. Shared projects are encrypted in another way, see below.

The first device creates an **encryption key** that every other device needs once. Phones can scan it from **Add a device** on the Data page. Nobody can recover a lost key: any device in use can show it again, but without one the online tasks have to be deleted. If somebody else may have seen the key, or a device is lost, **Change** on the Data page replaces it, encrypts what is online again, and can sign out the other devices.

The full design is in [SPEC-offline-first.md](specs/SPEC-offline-first.md) and [SPEC-encryption.md](specs/SPEC-encryption.md).

## Shared projects

Sharing moves a project from the browser to the server, so it needs a connection and an account. **Stop sharing** brings it back to the owner's browser.

The browser encrypts the titles, descriptions, sub-tasks, due dates and names with a random key, which the server never gets in readable form. Whoever runs the server can still see who is a member, which task is in which column, and when something changed.

The owner needs an **encryption key** to share, and it opens the project on their other devices. Members open it on another device with their own encryption key if they have one, or by opening their invite link again. The owner can make a new link for a member at any time. An owner who loses the encryption key and every browser where the project opens cannot open it again.

The owner opens **Share** on a project and enters an email address. The app shows an invite link for that address, and the owner sends it. Only somebody who signs in with the address can join, once and within 7 days. The link contains the key of the project after the `#`, a part that browsers do not send to the server. It is the only way to join.

- Members who **can edit** can add, edit, reorder and delete the project's tasks. Members who **can view** only read them. Both can leave.
- Only the owner can rename or delete the project, invite people, change what members can do, and remove them.
- Workspace (tasks without a project) is always private.

Changes by others appear within about 20 seconds, or when you return to the tab. If two people edit the same field, the second save is stopped with a notice.

The full design is in [SPEC-shared-encryption.md](specs/SPEC-shared-encryption.md).

Run the backend access tests against an empty, disposable database with `TEST_DATABASE_URL=postgres://... go test ./...` in `backend/`.

The protocol is defined in [soloboard.proto](shared/proto/soloboard/v1/soloboard.proto). Regenerate the code for both applications with `make generate`.

## Tests

`bun run test` in `frontend/` runs the unit tests. The browser tests in [e2e](e2e/README.md) use their own isolated stack.

## Security notes

- The frontend container holds only the built app, not its source. Live reload works with `bun run dev`, not in the full stack.
- The containers run without root and without privileges they do not need, and Envoy's admin page is off.
- Images and frontend packages are pinned to exact versions, so security updates have to be applied by hand.
- Each account is limited in request rate, projects, tasks and text length (`backend/limits.go`). Calls that carry a whole board also wait for each other, so that they fit the memory limits in `docker-compose.yml`. An account has one of them at a time, and one that stalls is ended, so that nobody can keep the others waiting. Answers wait for memory too, and hold it until the browser has read them (`backend/answers.go`). Envoy ends a download that has stalled for 40 seconds, or takes more than 5 minutes.
- `/mcp` and the two calls `AwaitAgentCall` and `AnswerAgentCall` work without an account. They pass calls between an agent and an open tab, in memory only, and are limited per access code and per visitor (`backend/limits.go`). The address of the visitor comes from Caddy, which believes what a private address says about it. Never log these calls or their `Authorization` header.
- `KEYCLOAK_BACKEND_SECRET` allows managing every user of the `soloboard` realm, because Keycloak has no narrower permission for deleting accounts. The backend only ever uses it to delete the account of the person who asks. `infra/Caddyfile` does not forward Keycloak's admin API.
- After **Stop sharing**, the server deletes the project's content as soon as the owner's browser confirms that it saved the project. Until then it keeps the encrypted content, without a time limit, because it may be the only copy. A confirmation that got lost is sent again when the browser is next connected and signed in. If that browser's data is cleared first, the content stays until the account is deleted. After the deletion, an empty row without names or tasks stays for 90 days.

## Contributing

Bug reports, ideas and pull requests are welcome.

Found a security problem? Please report it privately with **Report a vulnerability** in the [Security tab](https://github.com/chebmohamed97/soloboard/security), not in a public issue.

- For anything larger than a small fix, open an issue first, so that we can agree on it before you spend time on it. SoloBoard is meant to stay small and simple.
- For a visible change to the interface, include a mockup or a screenshot.
- Read [AGENTS.md](AGENTS.md) before you start. It explains how the code is organised and the rules for changing the API, the database and stored data. The [specs](specs/SPEC.md) describe what the app should do.
- Keep each pull request to one change, and add tests for new behaviour.

Before opening a pull request, run:

```sh
(cd frontend && bun install && bunx tsc && bun run test && bun run build)
(cd backend && go test ./...)
```

Changes to sign-in, sync or sharing also need the browser tests in [e2e](e2e/README.md). Changes to access rules or the database need the backend access tests, which run only with `TEST_DATABASE_URL` set, as described above.

## License

[MIT](LICENSE). By contributing, you agree that your contribution is released under the same license.
