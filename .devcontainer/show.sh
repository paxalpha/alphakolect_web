#!/usr/bin/env bash
# The addresses, the invented accounts and their current codes. Only for this workspace's terminal.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f .devcontainer/.preview/accounts.json ]; then
  echo "The preview is still starting, or did not start. Try:  bash .devcontainer/start.sh"
  exit 1
fi
node apps/web/demo/preview-show.mjs
