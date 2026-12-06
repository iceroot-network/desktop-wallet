#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
config="${1:-$root/.cargo/config.toml}"

target="^[[:blank:]]*\[target\.'cfg\(target_arch = \"aarch64\"\)'\][[:blank:]]*(#.*)?$"
flags="^[[:blank:]]*rustflags[[:blank:]]*=[[:blank:]]*\[[[:blank:]]*\"--cfg\"[[:blank:]]*,[[:blank:]]*'keccak_backend=\"soft\"'[[:blank:]]*,?[[:blank:]]*\][[:blank:]]*(#.*)?$"
if ! sed -nE "/$target/,/^[[:blank:]]*\[/p" "$config" | grep -Ex "$flags" >/dev/null; then
  printf 'Missing portable Keccak rustflags in the aarch64 target table of %s\n' "$config" >&2
  exit 1
fi
