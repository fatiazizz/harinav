#!/usr/bin/env bash
# Fails if private or confidential material is tracked (default) or staged (--staged).
# Runs in CI and as an optional local pre-commit hook:
#   ln -s ../../scripts/check-public-files.sh .git/hooks/pre-commit   (then it checks staged files)
set -euo pipefail

if [[ "${1:-}" == "--staged" || "$(basename "$0")" == "pre-commit" ]]; then
  files=$(git diff --cached --name-only --diff-filter=ACMR)
  content() { git show ":$1" 2>/dev/null || true; }
else
  files=$(git ls-files)
  content() { cat -- "$1" 2>/dev/null || true; }
fi

# File names that must never be in the repository.
forbidden='(^|/)(CLAUDE(\.local)?\.md|AGENTS\.md|\.claude/|PROJECT_REQUIREMENTS[^/]*|IMPLEMENTATION_PLAN\.md|DEMO_SCRIPT\.md|CP[0-9]+_REVIEW[^/]*|HariNav-PRIVATE/|test-results/)'
forbidden+='|\.(pdf|docx?|jsonl|bundle|dump|pem|key)$|\.sql\.gz$'
forbidden+='|(^|/)\.env(\.[^/]*)?$'
allowed='(^|/)\.env(\.local)?\.example$'

status=0
while IFS= read -r f; do
  [[ -z "$f" ]] && continue
  if [[ "$f" =~ $forbidden && ! "$f" =~ $allowed ]]; then
    echo "Private or confidential file must not be committed: $f" >&2
    status=1
  fi
done <<< "$files"

# Content that looks like a real secret (OpenAI or Google keys, private keys).
secret='sk-(proj-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
while IFS= read -r f; do
  [[ -z "$f" || "$f" == "scripts/check-public-files.sh" ]] && continue
  if content "$f" | grep -qE "$secret"; then
    echo "Possible secret in: $f" >&2
    status=1
  fi
done <<< "$files"

if [[ $status -eq 0 ]]; then echo "Public-file check passed."; fi
exit $status
