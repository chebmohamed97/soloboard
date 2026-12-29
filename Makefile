.PHONY: up down generate frontend backend

up:
	docker compose up --build

down:
	docker compose down

generate:
	cd shared && bunx --yes @bufbuild/buf generate
	cp shared/agent-tools.json backend/gen/agent-tools.json
	cp shared/agent-tools.json frontend/src/gen/agent-tools.json

frontend:
	cd frontend && bun run build

backend:
	cd backend && go build -o ../bin/soloboard .
