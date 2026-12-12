![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A non-custodial, post-quantum desktop wallet for the IceRoot network, built with **Tauri 2**, **Rust**, and **React**.

All key generation, **ML-DSA-65** signing, and **XChaCha20-Poly1305 / Argon2id** keystore encryption run natively in Rust (`vendor/iceroot-sdk`). Recovery phrases and private keys never leave native memory unencrypted, and the app sends no telemetry and runs no automatic background updater.

[Downloads](https://iceroot.com/downloads) · [Verify Download](https://iceroot.com/verify-download) · [Wallet Guide](https://docs.iceroot.com/wallets/desktop/) · [Compare Wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Support](https://iceroot.com/support) · [Telegram](https://t.me/monolabs_org)

> **Network status:** Heartwood Core runs the live public IceRoot Devnet (`https://api-devnet.iceroot.com`). The current GPG-signed node release is [`v0.1.0-testnet.3`](https://github.com/iceroot-network/heartwood-core/releases/tag/v0.1.0-testnet.3); the Public Testnet bootstrap nodes (`https://api-testnet.iceroot.com`) are live at height 1 ahead of Public Testnet block production on **Friday, 11 December 2026 at 18:00 UTC**. The wallet connects to Testnet, Devnet or any custom node endpoint; Mainnet is not live yet. Test and devnet tokens have no value.

---

## Screenshots

| Wallet Overview | Clear-Signing Transfer Review |
| :---: | :---: |
| ![IceRoot Desktop Wallet — Overview](docs/images/overview.png) | ![IceRoot Desktop Wallet — Send Review](docs/images/send-review.png) |

<details>
<summary>More screenshots — Validator Directory</summary>

![IceRoot Desktop Wallet — Validators](docs/images/validators.png)

</details>

---

## Downloads

Official signed installers are published on [iceroot.com/downloads](https://iceroot.com/downloads) and [GitHub Releases](https://github.com/iceroot-network/desktop-wallet/releases):

| Platform | Packages | Signing |
| --- | --- | --- |
| **macOS** (11+, Apple Silicon & Intel) | Universal `.dmg` | Developer ID Application, hardened runtime, notarized & stapled |
| **Windows** (x64) | NSIS `.exe` installer, `.msi` | Authenticode signed with trusted timestamp (`Mono Labs R&D LLC`) |
| **Linux** (x86\_64) | `.AppImage`, `.deb`, `.rpm` | Detached GPG signature over `SHA256SUMS` (`SHA256SUMS.asc`) |

### Verify Your Download

Always verify the signature and SHA-256 checksum before installing. Full per-platform instructions are available at [iceroot.com/verify-download](https://iceroot.com/verify-download) and in [docs/RELEASE.md](docs/RELEASE.md).

- **Release GPG Fingerprint:** `53D3 9696 212A C109 D478 F9E1 F97F 54EA DC7E A44B` (`53D39696212AC109D478F9E1F97F54EADC7EA44B`)

```sh
# Linux / combined SHA256SUMS verification
gpg --show-keys --fingerprint signing-key.asc
gpg --import signing-key.asc
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
```

> **Linux notes:** The Linux builds require glibc 2.39 or newer. The `.deb` installer enforces this requirement. The `.deb` and `.rpm` packages install a desktop entry that sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for WebKitGTK compatibility. When launching the `.AppImage` directly on systems with DMA-BUF issues or without FUSE, run:
> ```sh
> WEBKIT_DISABLE_DMABUF_RENDERER=1 APPIMAGE_EXTRACT_AND_RUN=1 ./IceRoot.Wallet_*.AppImage
> ```

---

## Features & Security Highlights

- **Post-quantum cryptography (ML-DSA-65):** Every wallet key and transaction signature uses ML-DSA-65 via the vendored Rust plugin (`vendor/iceroot-sdk`). No classical signing code or WebAssembly SDK module is included in the build (`src/classicalGuard.test.ts`).
- **Encrypted local keystores:** Each wallet stores its 24-word recovery phrase only inside an individual encrypted keystore file (**XChaCha20-Poly1305** + **Argon2id**, SDK keystore v1 desktop preset) under `keystores/` in the platform local data directory (`%LOCALAPPDATA%` on Windows, avoiding roaming profile sync). Profile metadata (`app-state.json`) and exports contain only public references, never phrases, passwords, or keys.
- **Native session key isolation & auto-lock:** Keys live in native memory only for the active session and are wiped on lock, profile switch, window close, wallet deletion, or inactivity timeout (configurable to 1, 5, 15, or 30 minutes; 5 minutes by default). Re-displaying a recovery phrase requires the wallet password every time, masks words until revealed, disables copy/drag/print/save shortcuts while visible, and clears immediately on blur or lock.
- **Clear-signing transfer review:** Before any ROOT transfer is signed, the native plugin renders a human-readable review directly from the unsigned transaction bytes ("This is exactly what you sign") showing operation, transaction ID, sender, recipient(s), amounts, fee and network fee floor, nonce, memo, and network.
- **Validator key files on Linux, macOS and Windows:** Registering as a validator makes a consensus key and a node key in native memory and saves each in its own encrypted key file in the node's own format (146 bytes, Argon2id + XChaCha20-Poly1305) in `~/iceroot-validator-keys` (`%USERPROFILE%\iceroot-validator-keys` on Windows). A file is made private to its user as it is created (mode `0600` on Linux and macOS; on Windows an explicit, protected access list with one entry for your user and nothing inherited), is never written over another file, and is read back and opened with the passphrase before anything is signed. The node runs on Linux: on Windows, copy the files to your Linux hosts as the wallet shows. Details in [docs/validator-key-files.md](docs/validator-key-files.md).
- **Pinned network identity:** On first contact, each profile pins the connected chain's `chain_id` and `genesis_hash`. A node returning a different `chain_id` is refused, and a changed `genesis_hash` requires explicit confirmation in a native OS dialog (`rfd`) that the webview cannot spoof or dismiss silently.
- **The test network's coin is shown as tROOT:** On the Public Testnet (chain id 17668) every amount, fee and label names the coin `tROOT`; Mainnet and Devnet show `ROOT`. Only what you read changes: the chain, the node API and the SDK keep the symbol `ROOT`, and the wallet picks the name from the chain it is connected to. An asset someone made is never renamed.
- **Multi-profile & wallet management:** Separate local profiles, phrase wallets (create 24-word phrase, import 18/21/24-word phrase, or restore keystore), watch-only tracked addresses, contacts, paged activity history, validator directory, configurable transfer alerts, dark/light themes, classic Cotsworth `ISO | IFC` calendar toggle in Settings, and privacy mode.
- **Hardened Tauri 2 boundary:**
  - Strict CSP (`script-src 'self'`, no `eval`, no WebAssembly compilation) and restrictive `Permissions-Policy` header denying unused browser/device capabilities.
  - No Tauri HTTP or opener plugins; node API calls leave strictly through the Rust `node_request` command (no proxy, no redirects, bounded 8 MiB responses, restricted to saved profile endpoints or read-only network probes).
  - Security-critical build inputs, capabilities, manifests, lockfiles, and CI workflows are pinned and verified in `src/nativeGuard.v4.test.ts` against `src/native-pins.json`.

See [docs/protocol.md](docs/protocol.md) for the IceRoot protocol reference and [iceroot.com/roadmap](https://iceroot.com/roadmap) for upcoming milestones.

---

## Build from Source

### Prerequisites

- **Node.js 22** (`.nvmrc`) and **npm**
- **Rust** toolchain matching `rust-version` in `src-tauri/Cargo.toml`
- Platform [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) (macOS 11+, Windows WebView2/MSVC, or Linux GTK3/WebKitGTK dev libraries)

### Install & Run

```sh
# Install frontend dependencies
npm ci

# Run the native desktop wallet in development mode
npm run tauri dev
```

For a browser-only UI preview at `http://127.0.0.1:5173` (uses browser `fetch` and in-memory keystores):

```sh
npm run dev
```

### Build Native Installers

```sh
# Frontend type-check & production bundle
npm run build

# Native Tauri app bundle (macOS .app / .dmg by default)
npm run tauri build
```

To build Linux `.deb` and `.AppImage` bundles explicitly:

```sh
npm run tauri -- build --ci --bundles deb,appimage --config '{"bundle":{"linux":{"deb":{"desktopTemplate":"../scripts/linux/iceroot-wallet.desktop"}}}}' -- --locked
```

### Run Tests & Guards

```sh
# Frontend unit, UI, accessibility, and native/classical guard tests
npx vitest run --no-file-parallelism

# Design-system tokens and contrast verification
node src/design-system/verify.mjs wallet

# Rust formatting and native unit/capability tests
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

`npm test` runs offline against recorded devnet responses (`src/test/replay.ts` and `src/test/heartwood-answers.json`). For live read verification against the public HTTPS devnet (`https://api-devnet.iceroot.com`), set `ICEROOT_HEARTWOOD_RELAY` and run `node scripts/heartwood-live.mjs`; for live post-quantum transfer integration tests, see `src-tauri/tests/native_flow.rs` and `scripts/e2e-devnet.sh`.

---

## Repository Structure

| Path | Description |
| --- | --- |
| `src/` | React + TypeScript wallet UI, Heartwood API client, storage validation, and Vitest test/guard suites |
| `src-tauri/` | Rust Tauri 2 shell, encrypted keystore/state persistence, `node_request` transport, and native pin dialog |
| `vendor/iceroot-sdk/` | Vendored IceRoot Rust SDK and `tauri-plugin-iceroot` (ML-DSA-65 signing, Argon2id/XChaCha20-Poly1305 keystore) |
| `docs/` | Release verification guide (`RELEASE.md`), protocol reference (`protocol.md`), validator key files (`validator-key-files.md`), and screenshots |
| `e2e/` | Playwright end-to-end flows |
| `public/licenses/` | Bundled font licenses |

---

## Documentation, Support & Community

- **Desktop Wallet Guide:** [docs.iceroot.com/wallets/desktop](https://docs.iceroot.com/wallets/desktop/)
- **Community:** [Telegram](https://t.me/monolabs_org) · [Support](https://iceroot.com/support)
- **Security Policy & Vulnerability Reporting:** [SECURITY.md](SECURITY.md) · [iceroot.com/security-policy](https://iceroot.com/security-policy) · `legal@mono-labs.org`
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

The code is licensed under the [Apache License, Version 2.0](LICENSE)
(Apache-2.0), except the brand and artwork files below. [REUSE.toml](REUSE.toml)
lists every path.

Third-party code and fonts keep their own licences. See [NOTICE](NOTICE).

The IceRoot name, the logos, the app icons, the avatars and the roots artwork are
all rights reserved. This includes the five files in `src/` that draw the roots
artwork and the icy landscape in code (`Background.tsx`, `ExtraBackgrounds.tsx`,
`background.css`, `extra-backgrounds.css` and `Illustrations.tsx`). They are not
covered by the Apache licence. See
[TRADEMARK.md](TRADEMARK.md). If you fork this code, pick a new name and remove
these assets. Copyright notices are in [COPYRIGHT.md](COPYRIGHT.md).
