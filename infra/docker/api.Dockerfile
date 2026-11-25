# Multi-stage build shared by api, worker and scheduler (docs/18 §1).
# The web app has its own Dockerfile because it ships the SvelteKit node server.
#
# Usage from the repo root (SERVICE = api | worker | scheduler):
#   docker build -f infra/docker/api.Dockerfile --build-arg SERVICE=api -t ticketrush-api .
ARG NODE_VERSION=22-alpine

# ---------------------------------------------------------------------------
# deps: install the whole workspace from the lockfile
FROM node:${NODE_VERSION} AS deps
RUN apk add --no-cache libc6-compat openssl && corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/scheduler/package.json apps/scheduler/
COPY packages/db/package.json packages/db/
COPY packages/queue/package.json packages/queue/
COPY packages/shared/package.json packages/shared/
COPY packages/notifications/package.json packages/notifications/
RUN pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------
# prod-deps: same manifest set, production dependencies only
FROM node:${NODE_VERSION} AS prod-deps
RUN apk add --no-cache libc6-compat openssl && corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/scheduler/package.json apps/scheduler/
COPY packages/db/package.json packages/db/
COPY packages/queue/package.json packages/queue/
COPY packages/shared/package.json packages/shared/
COPY packages/notifications/package.json packages/notifications/
RUN pnpm install --frozen-lockfile --prod

# ---------------------------------------------------------------------------
# build: compile workspace packages and the target service
FROM deps AS build
WORKDIR /app
COPY . .
ARG SERVICE=api
RUN pnpm --filter "@ticketrush/${SERVICE}..." build

# ---------------------------------------------------------------------------
# runner: production dependencies plus compiled output only
FROM node:${NODE_VERSION} AS runner
RUN apk add --no-cache openssl wget
ENV NODE_ENV=production
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=prod-deps /app/apps ./apps
COPY --from=prod-deps /app/packages ./packages
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages

RUN addgroup -S -g 1001 app && adduser -S -u 1001 -G app app && chown -R app:app /app
USER app

# Each compose service overrides this with its own entrypoint.
CMD ["node", "apps/api/dist/index.js"]
