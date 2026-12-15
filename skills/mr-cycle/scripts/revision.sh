#!/usr/bin/env bash
# Print a reusable identity for the local MR, including untracked files.
set -euo pipefail
export LC_ALL=C
base=$(bash "$(dirname "$0")/merge-base.sh" "$@")
cd "$(git rev-parse --show-toplevel)"
{
  git rev-parse HEAD
  printf '%s\n' "$base"
  # A staged edit can be hidden by a later edit to the same working file.
  git diff --cached --raw -z --no-abbrev --no-renames HEAD --
  git diff --binary --no-renames --no-ext-diff --no-textconv --no-color "$base" --
  git ls-files -z --others --exclude-standard | while IFS= read -r -d '' path; do
    printf '\0%s\0' "$path"
    git diff --no-index --binary --no-color --no-ext-diff --no-textconv -- /dev/null "$path" || test "$?" -eq 1
  done
} | shasum -a 256 | cut -d' ' -f1
