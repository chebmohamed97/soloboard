FROM oven/bun:1.5.0-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ARG VITE_SUPPORT_URL
ARG VITE_SITE_URL
ARG VITE_OPERATOR_NAME
ARG VITE_CONTACT_EMAIL
ARG VITE_SERVICE_PROVIDERS
RUN bun run build

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
# The binary's extra permission would stop it from starting with cap_drop: ALL.
RUN setcap -r /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
USER 1000:1000
EXPOSE 8080
