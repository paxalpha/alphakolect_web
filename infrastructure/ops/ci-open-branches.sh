#!/usr/bin/env bash
# CI ONLY, TEMPORARY. The pilot's release needs three pieces that are still on branches, not on main: the API's HOST
# setting and PAYMENT_PROVIDER=disabled (feat/p9-payments-off, PR 27), the web app (feat/mvp-sprint, PR 22) and the
# merchant second factor (feat/mvp-merchant-mfa, PR 23). Until they merge, this
# brings them into the job's working copy (never into any branch) so the boot can be proved now. Each is added only if main
# still lacks it, so the script does nothing once they have landed, and can then be deleted.
set -eu
git config user.name "operations ci"
git config user.email "ci@invalid"
if ! grep -q "HOST:" apps/api/src/platform/config.ts || ! grep -q "'disabled'" apps/api/src/platform/config.ts; then
  git fetch --quiet origin feat/p9-payments-off
  git merge --no-edit -X theirs FETCH_HEAD
  echo "::notice::brought in feat/p9-payments-off (HOST, PAYMENT_PROVIDER=disabled): not on main yet"
fi
if [ ! -f apps/web/server/main.mjs ]; then
  git fetch --quiet origin feat/mvp-sprint
  git merge --no-edit -X theirs FETCH_HEAD
  echo "::notice::brought in feat/mvp-sprint (the web app): not on main yet"
fi
if ! ls packages/db/prisma/migrations | grep -q '_merchant_second_factor$'; then
  git fetch --quiet origin feat/mvp-merchant-mfa
  git merge --no-edit -X theirs FETCH_HEAD
  echo "::notice::brought in feat/mvp-merchant-mfa (merchant second factor): not on main yet"
fi
