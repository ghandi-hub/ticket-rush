#!/usr/bin/env bash
# Deploy TicketRush with rootless Podman (this host).
#
#   infra/scripts/podman-up.sh            # build + start everything
#   infra/scripts/podman-up.sh down       # stop and remove containers
#   infra/scripts/podman-up.sh ps         # status
#
# Requires: podman 5.x, docker compose provider (shipped with docker-ce),
#           and a filled .env.podman (see .env.production.example).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

export DOCKER_HOST="unix:///run/user/$(id -u)/podman/podman.sock"
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.podman.yml --env-file .env.podman -p ticketrush)

case "${1:-up}" in
  up)
    [[ -f .env.podman ]] || { echo "missing .env.podman (copy .env.production.example and fill it)" >&2; exit 1; }
    # Build with podman directly: the docker compose provider delegates to
    # buildkit, which conflicts with podman's own buildx shim on this host.
    podman build -f infra/docker/api.Dockerfile --build-arg SERVICE=api -t ticketrush-api:latest .
    podman build -f infra/docker/api.Dockerfile --build-arg SERVICE=worker -t ticketrush-worker:latest .
    podman build -f infra/docker/api.Dockerfile --build-arg SERVICE=scheduler -t ticketrush-scheduler:latest .
    podman build -f infra/docker/web.Dockerfile -t ticketrush-web:latest .
    # nginx needs Podman's DNS gateway (10.89.0.1) instead of Docker's 127.0.0.11.
    sed 's/127\.0\.0\.11/10.89.0.1/' infra/nginx/nginx.conf > infra/nginx/nginx.podman.conf
    "${COMPOSE[@]}" up -d
    "${COMPOSE[@]}" ps
    cat <<'EOF'

Next, wait for api to become healthy, then run migrations and seed once:

  export DOCKER_HOST=unix:///run/user/$(id -u)/podman/podman.sock
  podman exec ticketrush_api_1 node packages/db/dist/migrate.js
  podman exec ticketrush_api_1 node packages/db/dist/seed.js

Web is served by nginx on http://localhost:8090
EOF
    ;;
  down)  "${COMPOSE[@]}" down ;;
  ps)    "${COMPOSE[@]}" ps ;;
  logs)  "${COMPOSE[@]}" logs -f --tail=100 "${2:-}" ;;
  *)     echo "usage: $0 [up|down|ps|logs <service>]" >&2; exit 1 ;;
esac
