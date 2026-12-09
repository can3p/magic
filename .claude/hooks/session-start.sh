#!/bin/bash
# Prepares a cloud session so the quiet scripts work at once. Idempotent and quiet on success.
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}"

if ! command -v bun >/dev/null 2>&1; then
  echo "session-start: bun not found; install it from https://bun.sh" >&2
  exit 1
fi

bun install --frozen-lockfile >/dev/null
