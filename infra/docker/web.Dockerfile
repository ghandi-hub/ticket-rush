# SvelteKit web app (adapter-node) build, docs/18 §1.
ARG NODE_VERSION=22-alpine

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

FROM deps AS build
WORKDIR /app
COPY . .
RUN pnpm --filter @ticketrush/web build

FROM node:${NODE_VERSION} AS runner
RUN apk add --no-cache wget
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
WORKDIR /app

COPY --from=build /app/apps/web/build ./build
COPY --from=build /app/apps/web/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules

RUN addgroup -S -g 1001 app && adduser -S -u 1001 -G app app && chown -R app:app /app
USER app

EXPOSE 3000
CMD ["node", "build/index.js"]
