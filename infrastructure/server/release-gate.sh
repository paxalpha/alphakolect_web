#!/usr/bin/env bash
# CI (.github/workflows/releases.yml): may this commit be built into a release that a person installs? Only when it is
# on main, or is the head of a release candidate (a branch named release/...) that contains main's head, and every
# workflow that tests it passed. A pull request's checks run on its merge with main: only a head that already contains
# main is, file for file, what they tested.
#
#   release-gate.sh <commit, all 40 characters>
#
# Needs the repository's branches fetched, GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail

commit=${1:?the commit}
# Every pull request and every push to main runs these. Staging install runs only for changes to what it installs: when
# it ran, it must have passed.
required=('CI' 'Web end to end' 'Operations' 'Releases' 'Upgrade rehearsal')
when_run=('Staging install')

refuse() { echo "::error::NOT BUILT: $*"; exit 1; }

[[ $commit =~ ^[0-9a-f]{40}$ ]] || refuse "give all 40 characters of the commit"
git cat-file -e "$commit^{commit}" 2>/dev/null || refuse "there is no such commit in this repository"
if ! git merge-base --is-ancestor "$commit" origin/main; then
  candidates=$(git for-each-ref --points-at "$commit" --format='%(refname:lstrip=3)' 'refs/remotes/origin/release/*')
  [ -n "$candidates" ] || refuse "that commit is neither on main nor the head of a release/... branch"
  git merge-base --is-ancestor origin/main "$commit" ||
    refuse "the release candidate does not contain main's head: what its checks tested is not what would be built"
fi

# The newest run of each workflow for this commit decides. Runs made by hand (these download builds) are not tests.
runs=$(gh run list --repo "$GITHUB_REPOSITORY" --commit "$commit" --limit 100 \
  --json workflowName,conclusion,event,databaseId \
  --jq 'map(select(.event != "workflow_dispatch")) | group_by(.workflowName) | map(max_by(.databaseId))
    | .[] | "\(.workflowName)\t\(if .conclusion == "" then "not finished" else .conclusion end)"')
result_of() { awk -F '\t' -v name="$1" '$1 == name { print $2 }' <<<"$runs"; }

not_green=()
for workflow in "${required[@]}"; do
  result=$(result_of "$workflow")
  [ "$result" = success ] || not_green+=("$workflow: ${result:-no run}")
done
for workflow in "${when_run[@]}"; do
  result=$(result_of "$workflow")
  [ -z "$result" ] || [ "$result" = success ] || not_green+=("$workflow: $result")
done
[ "${#not_green[@]}" = 0 ] || refuse "not every check of this commit passed: $(printf '%s; ' "${not_green[@]}")"
echo "every check of $commit passed"
