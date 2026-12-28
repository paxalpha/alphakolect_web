#!/usr/bin/env bash
# Walk any commit of the product in CI and bring the pictures back:
#
#   bash apps/web/walk/run-on.sh <branch, tag or commit> [folder for the pictures]
#
# It puts this branch's walk on top of that commit, pushes it to a throwaway walk/run-* branch (which runs only the
# walk), waits, and downloads the words; the pictures stay with the run. Nothing else is changed; delete the walk/run-* branch when done with it.
set -euo pipefail

ref=${1:?usage: run-on.sh <branch, tag or commit> [folder for the pictures]}
root=$(git rev-parse --show-toplevel)
cd "$root"
walk=$(git rev-parse HEAD)
git fetch -q origin
sha=$(git rev-parse -q --verify "origin/$ref^{commit}" || git rev-parse --verify "$ref^{commit}")
branch=walk/run-${sha:0:8}-$(date -u +%m%d%H%M%S)
out=${2:-"$root/apps/web/walk-out/${sha:0:8}"}

holder=$(mktemp -d)
tree=$holder/tree
trap 'git worktree remove --force "$tree" 2>/dev/null || true; git branch -qD "$branch" 2>/dev/null || true' EXIT
git worktree add -q -b "$branch" "$tree" "$sha"
git -C "$tree" checkout -q "$walk" -- apps/web/walk .github/workflows/walk.yml
git -C "$tree" commit -qm "walk: ${sha:0:8} with the walk of ${walk:0:8}"
head=$(git -C "$tree" rev-parse HEAD)
git -C "$tree" push -q origin "$branch"
echo "pushed $branch"

run=
until [ -n "$run" ]; do
  sleep 15
  run=$(gh run list --commit "$head" --json databaseId --jq '.[0].databaseId // empty')
done
echo "run $run: waiting (the queue can be long)"
until [ "$(gh run view "$run" --json status --jq .status)" = completed ]; do sleep 30; done

mkdir -p "$out"
# One folder for each walk, without the pictures.
gh run download "$run" -p 'words-*' -D "$out"
result=$(gh run view "$run" --json conclusion --jq .conclusion)
echo "run $run: $result; words in $out"
for file in "$out"/*/{problems,seed-refused,day,reconciliation,release}.txt; do
  if [ -f "$file" ]; then
    echo "--- ${file#"$out"/}"
    cat "$file"
  fi
done
[ "$result" = success ] && ! compgen -G "$out/*/problems.txt" >/dev/null && ! grep -qs '^FAULT' "$out"/*/release.txt
