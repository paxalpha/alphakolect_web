#!/usr/bin/env bash
# Once, when the dev container is made: install and build.
set -euo pipefail
cd "$(dirname "$0")/.."
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# The image's Node is installed for root, so only root can add the pnpm command.
sudo corepack enable
pnpm install --frozen-lockfile
API_ORIGIN=http://127.0.0.1:4000 pnpm build
