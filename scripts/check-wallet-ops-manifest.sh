#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
copy="${1:-$root/src/shared/wallet-ops}"

(
  cd -- "$copy"
  actual="$(find . -type f ! -path './MANIFEST.sha256' ! -path './SOURCE' -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)"
  diff -u MANIFEST.sha256 <(printf '%s\n' "$actual")
  if [[ -n "$(find . ! -type f ! -type d -print -quit)" ]]; then
    printf '%s\n' 'The wallet actions copy contains an unsupported file type.' >&2
    exit 1
  fi
)
