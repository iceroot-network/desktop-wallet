#!/usr/bin/env bash
# Devnet run of the desktop wallet in a headless browser, in two parts:
#  - devnet-read: Custom network, chain confirmation, balance, history, blocks and validators of a funded
#    account, a refused chain id, the banners (the node's own answers, no native side).
#  - devnet-send: create, receive, send and restore through the screens with a MOCK of the app's native side
#    (e2e/mockBridge.ts). That part proves the UI and the page's logic ONLY: the mock holds no key, signs
#    nothing and never broadcasts. The build it runs against has VITE_PQ_SIGNING=1.
# The native side (a real plugin, the real capability file, a valid transfer on the devnet) is proven by
# src-tauri/tests/native_flow.rs; this script ALWAYS runs it, live test included, and fails when it did not run:
# E2E_NATIVE_PHRASE_FILE must name the public fixture phrase (with E2E_NATIVE_INDEX, its funded address index,
# default 2; the address that index must give is read from E2E_WALLETS, or E2E_NATIVE_ADDRESS). That test SENDS one
# valid transfer. A run without it is "not run" (exit 2), never a pass, unless E2E_SKIP_NATIVE=1 is set on purpose,
# which prints that the native proof is missing and exits 2 at the end whatever the browser run said.
#
#   scripts/e2e-devnet.sh RELAY [INDEXER]
#
#   RELAY     the devnet node's relay API as host:port (or http://host:port), for example 127.0.0.1:27669
#   INDEXER   the indexer as host:port; default: the relay's port plus one
#
# The funded account is public: set E2E_ADDRESS to its address, or E2E_WALLETS to the devnet's
# genesis wallets file (only the first account's address is read; no key or seed is read).
# The browser driver (@playwright/test) is installed from e2e/package-lock.json on first use.
# Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to a system chromium when no Playwright browser is installed
# (a chromium on the path is used otherwise). The app is served by `vite preview` on E2E_PORT
# (default 4179) from a fresh `npm run build` made by this script, and the
# preview server is started and stopped by the test runner. Nothing else is started.
# Exit status: 0 all passed, 1 a test failed, 2 not run (input missing or node not reachable).
set -u
cd "$(dirname "$0")/.."

relay="${1:-${E2E_RELAY:-}}"
indexer="${2:-${E2E_INDEXER:-}}"
if [ -z "$relay" ]; then
  echo "usage: scripts/e2e-devnet.sh RELAY [INDEXER]   (host:port of the node's relay API)" >&2
  exit 2
fi
relay="${relay#http://}"; relay="${relay%/}"; relay="${relay%/api}"
if [ -z "$indexer" ]; then indexer="${relay%:*}:$(( ${relay##*:} + 1 ))"; fi
indexer="${indexer#http://}"; indexer="${indexer%/}"; indexer="${indexer%/api}"
if [ -z "${E2E_NATIVE_PHRASE_FILE:-}" ] && [ "${E2E_SKIP_NATIVE:-}" != "1" ]; then
  echo "e2e-devnet: set E2E_NATIVE_PHRASE_FILE (the public fixture phrase) so that the native live test runs; the browser run alone proves only the screens" >&2
  exit 2
fi
if [ -z "${E2E_ADDRESS:-}" ] && [ -z "${E2E_WALLETS:-}" ]; then
  echo "e2e-devnet: set E2E_ADDRESS (a funded public address) or E2E_WALLETS (the genesis wallets file)" >&2
  exit 2
fi
if [ -z "${PLAYWRIGHT_CHROMIUM_EXECUTABLE:-}" ]; then
  # A Playwright browser is used when installed; otherwise the system chromium.
  if ! ls "${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"/chromium-* >/dev/null 2>&1; then
    for candidate in chromium chromium-browser google-chrome; do
      if path="$(command -v "$candidate")"; then export PLAYWRIGHT_CHROMIUM_EXECUTABLE="$path"; break; fi
    done
  fi
fi

body='{"network_identifier":{"blockchain":"iceroot","network":"devnet"}}'
for node in "$relay/api/network/status" "$indexer/api/indexer/status"; do
  code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' -X POST "http://$node" -H 'content-type: application/json' -d "$body")"
  if [ "$code" != "200" ]; then
    echo "e2e-devnet: http://$node answered $code; is the devnet up? (the indexer is read at the relay port plus one unless INDEXER is given)" >&2
    exit 2
  fi
done

# The browser driver lives in e2e/ with its own lock file; the app's package files are not touched.
if [ ! -d e2e/node_modules/@playwright/test ]; then (cd e2e && npm ci --no-audit --no-fund) || exit 2; fi
VITE_PQ_SIGNING=1 npm run build || exit 2
node_modules/.bin/tsc -p e2e/typecheck.json || exit 2

export E2E_RELAY="$relay" E2E_INDEXER="$indexer"
(cd e2e && npx playwright test "${@:3}")
status=$?
[ "$status" -eq 0 ] || status=1

# The native live test: the same flows through the real plugin commands, one valid transfer. It must have run:
# both tests of native_flow.rs passed (the offline one and the live one) and the live one printed its transaction.
if [ -z "${E2E_NATIVE_PHRASE_FILE:-}" ]; then
  echo "e2e-devnet: the native live test did not run (E2E_SKIP_NATIVE=1): the native proof is MISSING, so this is not a pass" >&2
  exit 2
fi
index="${E2E_NATIVE_INDEX:-2}"
# The funded address of that index of the genesis wallets (public), which the fixture phrase must give.
funded="${E2E_NATIVE_ADDRESS:-}"
if [ -z "$funded" ] && [ -n "${E2E_WALLETS:-}" ]; then funded="$(node -e 'const w=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(w.accounts[Number(process.argv[2])].address)' "$E2E_WALLETS" "$index")" || exit 2; fi
if [ -z "$funded" ]; then echo "e2e-devnet: set E2E_WALLETS or E2E_NATIVE_ADDRESS for the native test" >&2; exit 2; fi
native_log="$(mktemp)"
(cd src-tauri && CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-8}" ICEROOT_RELAY="http://$relay/api" ICEROOT_INDEXER="http://$indexer/api" \
  ICEROOT_FUNDED_PHRASE_FILE="$E2E_NATIVE_PHRASE_FILE" ICEROOT_FUNDED_INDEX="$index" ICEROOT_FUNDED_ADDRESS="$funded" \
  cargo test --locked --test native_flow -- --include-ignored --nocapture) 2>&1 | tee "$native_log"
cargo_status="${PIPESTATUS[0]}"
[ "$cargo_status" -eq 0 ] || status=1
# Exit 0 alone is not a pass: the result lines must say that both tests ran and passed, and the live one must have sent.
if ! grep -q "^test live_a_valid_transfer_is_accepted_by_the_first_devnet ... ok$" "$native_log" \
  || ! grep -q "^test a_phrase_wallet_is_sealed_exported_wiped_and_restored_to_the_same_address ... ok$" "$native_log" \
  || ! grep -q "^test result: ok. 2 passed; 0 failed; 0 ignored" "$native_log" \
  || ! grep -Eq "^LIVE tx [0-9a-f]{64} block [0-9]+ sender " "$native_log"; then
  echo "e2e-devnet: the native live test did not report two passed tests and its transaction: not a pass" >&2
  status=1
fi
rm -f "$native_log"
exit "$status"
