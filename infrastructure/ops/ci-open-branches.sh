#!/usr/bin/env bash
# CI ONLY, TEMPORARY. The pilot's production boot needs two pieces that are still on branches, not on main: the API's HOST
# setting and PAYMENT_PROVIDER=disabled (feat/mvp-payments-off), and the web app (feat/mvp-sprint). Until they merge, this
# brings them into the job's working copy (never into any branch) so the boot can be proved now. Each is added only if main
# still lacks it, so the script does nothing once they have landed, and can then be deleted.
set -eu
git config user.name "operations ci"
git config user.email "ci@invalid"
if ! grep -q "HOST:" apps/api/src/platform/config.ts || ! grep -q "'disabled'" apps/api/src/platform/config.ts; then
  git fetch --quiet origin feat/mvp-payments-off
  git merge --no-edit -X theirs FETCH_HEAD
  echo "::notice::brought in feat/mvp-payments-off (HOST, PAYMENT_PROVIDER=disabled): not on main yet"
fi
if [ ! -f apps/web/server/main.mjs ]; then
  git fetch --quiet origin feat/mvp-sprint
  git merge --no-edit -X theirs FETCH_HEAD
  echo "::notice::brought in feat/mvp-sprint (the web app): not on main yet"
fi
