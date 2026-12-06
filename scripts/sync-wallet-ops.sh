#!/usr/bin/env bash
set -euo pipefail

if (( $# != 2 )); then
  printf 'Usage: %s <mobile-wallet path> <commit>\n' "$0" >&2
  exit 2
fi

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
relative=src/shared/wallet-ops
destination="$root/$relative"
source_repo="$1"
commit="$(git -C "$source_repo" rev-parse --verify --end-of-options "$2^{commit}")"
check="$root/scripts/check-wallet-ops-manifest.sh"
mkdir -p -- "$(dirname -- "$destination")"
staging="$(mktemp -d -- "$(dirname -- "$destination")/.wallet-ops.XXXXXXXX")"

cleanup() {
  if [[ -d "$staging/previous" && ! -e "$destination" ]]; then
    mv -- "$staging/previous" "$destination"
  fi
  rm -rf -- "$staging"
}
trap cleanup EXIT

extract() {
  mkdir -- "$2"
  git -C "$source_repo" archive "$1" -- "$relative" | tar -xf - -C "$2"
  if [[ -e "$2/$relative/SOURCE" ]]; then
    printf '%s\n' 'The source wallet actions folder now contains a SOURCE file.' >&2
    return 1
  fi
  "$check" "$2/$relative"
}

if [[ -d "$destination" ]]; then
  "$check" "$destination"
  read -r previous < "$destination/SOURCE"
  if [[ ! "$previous" =~ ^[[:xdigit:]]{40}$ ]]; then
    printf '%s\n' 'The recorded wallet actions commit is invalid.' >&2
    exit 1
  fi
  extract "$previous" "$staging/original"
  if ! diff -qr -x SOURCE -- "$staging/original/$relative" "$destination"; then
    printf '%s\n' 'Sync refused: fix changes to the wallet actions copy in the mobile wallet first.' >&2
    exit 1
  fi
fi

extract "$commit" "$staging/new"
printf '%s\n' "$commit" > "$staging/new/$relative/SOURCE"
if [[ -d "$destination" ]]; then
  mv -- "$destination" "$staging/previous"
fi
mv -- "$staging/new/$relative" "$destination"
