# Contributing to the IceRoot Desktop Wallet

First read the [general IceRoot rules](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md): issues, titles, tests, review. This file adds the commands
of this repository. Open your pull request against `dev`.

**Security fault? Do not open an issue or a pull request.** See
[SECURITY.md](SECURITY.md).

Please also read the [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up

- Node.js 22 (`.nvmrc`) and npm
- Rust 1.98 or later (`rust-version` in `src-tauri/Cargo.toml`)
- The [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) of your system. On Linux
  this includes `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev` and `patchelf`.

```sh
npm ci
npm run tauri dev    # the application
npm run dev          # only the interface in a browser, without keystore or native calls
```

## Format and type check

```sh
cargo fmt --manifest-path src-tauri/Cargo.toml             # write
cargo fmt --manifest-path src-tauri/Cargo.toml --check     # check
npm run build                                              # type check and build
```

There is no formatter or linter for TypeScript and CSS today. Keep the style of the code around your
change.

## Before you open a pull request

```sh
cargo fmt --manifest-path src-tauri/Cargo.toml --check &&
npm run build &&
npx vitest run --no-file-parallelism &&
node src/design-system/verify.mjs wallet &&
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

Add or update unit and interface tests for every change in behaviour. For screen changes, add
screenshots.

## Guards

- **UI** (`src/`): React and TypeScript with strict checks. Fonts and artwork are bundled locally.
- **Native shell** (`src-tauri/`): encrypted keystores, profile data, network confirmation and a
  restricted `node_request` transport.
- **Post-quantum code** (`vendor/iceroot-sdk/`): ML-DSA-65 signing and keystores in native memory.
  Keys and recovery phrases never leave native memory unencrypted.
- **Pins:** `src/nativeGuard.v4.test.ts` and `src/native-pins.json` pin capabilities, security headers,
  lock files, Rust manifests, CI files and the test-only Rust files in `src-tauri/tests/`. If you change
  one of them, or add a test file there, update `src/native-pins.json` too and explain it in the pull
  request. Without that, `npm test` fails.
- `src/classicalGuard.test.ts` makes sure that no classical signing code enters the build.
- CI counts the tests in `src/nativeGuard.v4.test.ts`, `src/tauriVersionPairs.test.ts` and
  `src/config.test.ts`. If you add a test to one of them, open an issue first, although tests normally
  need none: the count is in a pinned workflow.

## Contributor License Agreement

Sign the IceRoot [Contributor License Agreement](https://github.com/iceroot-network/.github/blob/prod/CLA.md) once, on your first pull request, by commenting with the sentence the CLA check asks for. You keep your copyright. If you contribute for an employer, a client or a school, read
[this section of the general rules](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md#contributor-license-agreement)
**before** you open the pull request.

Everything in this repository is licensed as the [README](README.md) says.
