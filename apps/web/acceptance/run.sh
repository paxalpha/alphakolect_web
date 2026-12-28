#!/usr/bin/env bash
# Acceptance scenarios against the preview that is already running here (a codespace, or the same dev container in CI).
#
#   bash apps/web/acceptance/run.sh            every area
#   bash apps/web/acceptance/run.sh access     one area: the file acceptance/<area>.spec.ts
#
# Each area signs up businesses of its own. Nothing is reset, and no other business is read or changed. Results are in
# apps/web/acceptance-out/<run>/.
set -euo pipefail
cd "$(dirname "$0")/.."
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export ACCEPT_RUN=${ACCEPT_RUN:-$(date -u +%Y%m%d-%H%M%S)}
curl --silent --show-error --fail --output /dev/null http://127.0.0.1:3000/v1/health ||
  { echo "The preview is not running. Start it with:  bash .devcontainer/start.sh"; exit 1; }
pnpm exec playwright install --with-deps chromium
status=0
pnpm exec playwright test -c playwright.acceptance.config.ts "$@" || status=$?
echo
echo "Results: apps/web/acceptance-out/$ACCEPT_RUN"
grep -h '^# ' "acceptance-out/$ACCEPT_RUN"/*.md || true
exit "$status"
