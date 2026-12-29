# SoloBoard

Guidance for anyone, human or agent, working in this repository.

## Vision

SoloBoard is a fast, simple project board for one person working across several projects. Keep the code the same way: small, direct, and without machinery the app does not need yet.

## Current phase: development

The app is not published to users yet. Until this section is removed, prefer the simple change over the careful one:

- **Data on the server can be thrown away.** A migration may drop or reset any of it instead of converting it: backups, synced copies and shared projects too.
- **Data in the browser is kept.** When a format in localStorage changes, convert what is there, and repair it where possible, so that people keep their projects and tasks. Resetting the server must never empty or damage a browser's tasks.
- The API may change without supporting old clients or open tabs.
- No database dump is needed before a change, and no staged rollout, rollback plan or zero-downtime deployment.
- Where a spec asks for conversion of server data, support for old clients or a staged rollout, skip that part.

This covers existing server data and availability only. Security, access checks, tests, and the app's own behaviour are not relaxed: online backup, sync, and not losing edits are product features and must work.

## Where things are documented

- `specs/SPEC.md`: product behaviour and design decisions. Read it before changing what the app does, and keep those decisions there, not in this file.
- `README.md`: running the app locally, and security notes.
- `specs/SPEC-offline-first.md`: how personal tasks are stored in the browser, backed up, synced and shared. It takes precedence over `specs/SPEC.md` where they differ.
- `specs/SPEC-custom-columns.md`: the columns of a project. It takes precedence over both where they differ.
- `specs/SPEC-encryption.md`: end-to-end encryption of backups and synced copies, and the encryption key. It takes precedence over the others where they differ. Its phase 4 is not built yet.
- `specs/SPEC-shared-encryption.md`: encryption of shared projects, invite links, and the roles of members. It takes precedence over the others where they differ.
- `specs/SPEC-mcp.md`: how people's agents use the app over MCP, and what they may do. It takes precedence over the others where they differ. Its phase 6 is not built yet.

## Architecture

| Path | Contents |
|---|---|
| `frontend/` | React and TypeScript app (Vite), with its own `package.json`, Dockerfile, and the Caddyfile that serves the build |
| `backend/` | Go gRPC service and SQL migrations, with its own `go.mod` and Dockerfile |
| `backend/internal/domain/` | Project and task concepts and rules |
| `shared/` | The protobuf contract, the settings for generating code from it, and the list of tools for agents |
| `backend/gen/`, `frontend/src/gen/` | Generated code, kept in the application that uses it |
| `e2e/` | Browser tests and the isolated test stack |
| `infra/` | Envoy, public Caddy proxy, and Keycloak configuration |
| `specs/` | Product behaviour and design decisions |

- Frontend and backend are separate applications in one repo. They share only what is in `shared/`, never implementation code.
- `frontend/src/` is grouped by concept, not by kind of file. Put new code in the folder of the concept it belongs to, with its tests next to it:
  - `domain/`: the project and task types, and rules without React or storage.
  - `projects/`, `tasks/`, `notes/`, `sharing/`, `account/`, `backup/`, `sync/`, `encryption/`, `agents/`: one feature each, with its interface and logic.
  - `store/`: reading and writing, in the browser and on the server.
  - `ui/`: building blocks that know nothing about projects or tasks.
  - `app/`: the shell and the pages, which put the features together. Nothing outside it imports from it, except `main.tsx`.
- The browser speaks gRPC-Web to Envoy, which translates to gRPC for the backend. Do not add a REST API. The one exception is `/mcp`, which agents use and the browser does not.
- Use light domain-driven design: keep business rules explicit in `backend/internal/domain/` and `frontend/src/domain/`, without heavy patterns or ceremony.
- Personal projects, tasks and notes live in the browser. PostgreSQL stores shared projects, online backups and synced copies, and only the backend talks to it.
- Enforce access and limits in the backend. Frontend checks are only a convenience.

## Changing the interface

Before building any visible change to the interface, show the user a mockup of it and wait for their approval.

- Show the planned result as an image or a rendered page, in the app's own style and with realistic content. A description in words is not a mockup.
- Show what matters for the change: before and after, phone width, dark mode, or empty and error states.
- Do not edit the frontend until the user approves. If the plan changes visibly afterwards, show a new mockup first.
- Changes to wording only, and fixes that restore the intended look, need no mockup.

## Working on the code

- `docker compose up --build` runs the full stack at <http://localhost:8088>. `bun run dev` in `frontend/` runs only the frontend against it, without sign-in.
- That stack serves a build, so saving a file does not change it. Run `docker compose up -d --build`. After changing `infra/Caddyfile` or `infra/envoy.yaml`, also run `docker compose restart caddy envoy`.
- This repository is meant to be public, and explains only how to run the app locally. Keep everything about one particular server out of it: its address, how it is reached, which providers it uses, and operations notes.
- Use `bun`, not npm or yarn.
- To change the API, edit `shared/proto/soloboard/v1/soloboard.proto`, or `shared/agent-tools.json` for the tools of agents, and run `make generate`. Never edit generated code by hand.
- To change the schema, add a numbered file in `backend/migrations/` and register it in `migrate()` in `backend/main.go`. Never edit an existing migration.
- Before finishing, run `bunx tsc`, `bun run test` and `bun run build` in `frontend/`, and `go test ./...` in `backend/`. The backend access tests also need `TEST_DATABASE_URL` set to an empty, disposable database.

## Testing signed-in features

Never use Google or a public site for this, and never add a login bypass or test account to the real stack. `e2e/` has an isolated stack with its own Keycloak, test users and mailbox. It needs Docker.

```sh
(cd frontend && bun install)
cd e2e && bun install
bun run up             # about a minute; starts from empty data
bun run dev            # keeps running: the app at http://localhost:18473
bun run down           # when done
```

- Sign in as `alice`, `bob`, `carol` or `dave`, password `test-only-password`.
- Emails sent by the test Keycloak arrive at <http://localhost:18425>, never in a real inbox.
- After a frontend change, reload the page. After changing the backend, `shared/` or `infra/`, run `bun run up` again.
- `bun run test` runs the browser tests. Stop `bun run dev` first, because they use the same port. They empty the test database.
- The ports are fixed, so only one stack can run on a machine, and `up` replaces a running one. Check `docker ps --filter name=sbtest-soloboard` first: another agent may be using it.

The app runs on Vite there, so these tests do not cover the frontend container, `frontend/Caddyfile` or `infra/Caddyfile`.

See `e2e/README.md` for writing tests.

## Security

- The app is made to be publicly reachable. Read "Security notes" in `README.md` before changing `infra/` or the frontend container.
- `infra/Caddyfile` is an allowlist: new top-level pages and public assets must be added.
- Never commit `.env`, credentials, or database dumps.
