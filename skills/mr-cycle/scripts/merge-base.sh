#!/usr/bin/env bash
# Shared default for the diff, code inventory and test pyramid. Never silently compare with HEAD.
set -euo pipefail
if (( $# > 1 )); then
  echo "Expected at most one base ref." >&2
  exit 2
fi
if (( $# )); then
  ref=$(git rev-parse --verify --end-of-options "$1^{commit}")
else
  for candidate in origin/HEAD origin/main main origin/master master; do
    if ref=$(git rev-parse --verify --quiet "$candidate^{commit}"); then break; fi
  done
  if [[ -z "$ref" ]]; then
    echo "No default base found. Pass the target branch or base commit explicitly." >&2
    exit 1
  fi
fi
git merge-base HEAD "$ref"
