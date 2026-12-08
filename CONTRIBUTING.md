# Contributing to IceRoot Desktop Wallet

Thank you for your interest in contributing to the IceRoot Desktop Wallet.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and the organization-wide [contributing guidelines](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md) before you work in this repository.

## Licence of contributions

Outside pull requests are not merged yet. We need a contributor licence
agreement first, and it is not live. When it is live, you will sign it once
before your first pull request can be merged. Until then, please do not open
pull requests with code, text or other files.

Issues are welcome. Please open one for a bug, a question or an idea. Private
security reports are welcome too. Send them as [SECURITY.md](SECURITY.md)
describes. Do not put exploit details in a public issue.

Everything in this repository is licensed as the [README](README.md) says.

## Reporting Security Issues

**Do not report security vulnerabilities in public issues or pull requests.** Follow [SECURITY.md](SECURITY.md) to report them privately through GitHub Private Vulnerability Reporting or by emailing `legal@mono-labs.org`.

## Development Setup

### Prerequisites

- **Node.js 22** (see `.nvmrc`) and **npm**
- **Rust** toolchain matching `src-tauri/Cargo.toml` (`rust-version`)
- Platform [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) (Xcode Command Line Tools on macOS 11+, WebView2 & MSVC Build Tools on Windows, GTK3 / WebKitGTK development packages on Linux)

### Running Locally

```sh
npm ci
npm run tauri dev
```

For a browser-only UI preview (no native keystore or Tauri IPC):

```sh
npm run dev
```

## Verification Before Opening a PR

Run the full local test and verification suite before submitting changes:

```sh
# Type-check and build the frontend
npm run build

# Run frontend unit, UI, accessibility, and guard tests
npx vitest run --no-file-parallelism

# Verify IceRoot design-system tokens and contrast rules
node src/design-system/verify.mjs wallet

# Format-check and test the Rust / Tauri backend
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

## Architecture & Guardrails

- **UI (`src/`):** React + TypeScript with strict compiler checks (`tsconfig.json`). Application fonts and brand artwork are bundled locally.
- **Native Shell (`src-tauri/`):** Rust Tauri 2 shell handling encrypted keystores (`keystores/`), profile metadata (`app-state.json`), pinned-network confirmation dialogs, and restricted `node_request` transport.
- **Post-Quantum Cryptography (`vendor/iceroot-sdk/`):** Vendored Rust plugin (`tauri-plugin-iceroot`) implementing ML-DSA-65 signing and XChaCha20-Poly1305 / Argon2id keystores in native memory. Keys and recovery phrases never leave native memory unencrypted.
- **Native & Classical Guards:** `src/nativeGuard.v4.test.ts` pins Tauri capabilities, CSP, Permissions-Policy headers, lockfiles, Rust manifests, and CI workflows via `src/native-pins.json`. `src/classicalGuard.test.ts` ensures no classical signing code or WebAssembly SDK modules enter the build. Any intentional change to native capabilities, dependencies, or CI requires updating `src/native-pins.json` and explaining the change in the PR description.

## Pull Request Guidelines

1. Branch from `dev` and open pull requests against `dev`. (`prod` only receives reviewed promotion PRs from `dev`.)
2. Keep pull requests focused on a single bug fix, improvement, or feature.
3. Add or update unit/UI tests for behavioral changes.
4. Keep commit messages clear, factual, and descriptive.
5. Ensure every check listed above passes cleanly.
