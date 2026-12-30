![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A non-custodial, post-quantum desktop wallet for the IceRoot network, built with **Tauri 2**, **Rust**, and **React**.

All key generation, **ML-DSA-65** signing, and **XChaCha20-Poly1305 / Argon2id** keystore encryption run natively in Rust (`vendor/iceroot-sdk`). Recovery phrases and private keys never leave native memory unencrypted, and the app sends no telemetry and runs no automatic background updater.

[Downloads](https://iceroot.com/downloads) · [Verify Download](https://iceroot.com/verify-download) · [Wallet Guide](https://docs.iceroot.com/wallets/desktop/) · [Compare Wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Support](https://iceroot.com/support) · [Telegram](https://t.me/monolabs_org)

> **Network status:** The public Testnet is live. [Check the current block height](https://scan.iceroot.com/heartwood?net=testnet) or [browse the Heartwood Core releases](https://github.com/iceroot-network/heartwood-core/releases). The wallet connects to Testnet, Devnet or any custom node endpoint; Mainnet is not live yet. Test and devnet tokens have no value.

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

> On Windows, leave “Delete the application data” unchecked if you want to keep your local profiles and wallet files. Selecting it can remove them from this device. Before uninstalling, make sure you have a verified offline backup of the recovery phrase for each wallet you control. Never share these phrases.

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

Keep the original download names. Check that your installer is listed as `OK`. If you downloaded all six installers, run `sha256sum -c SHA256SUMS` to check every file.

> **Linux notes:** The Linux builds require glibc 2.39 or newer. The `.deb` installer enforces this requirement. The `.deb` and `.rpm` packages install a desktop entry that sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for WebKitGTK compatibility. When launching the `.AppImage` directly on systems with DMA-BUF issues or without FUSE, run:
> ```sh
> WEBKIT_DISABLE_DMABUF_RENDERER=1 APPIMAGE_EXTRACT_AND_RUN=1 ./IceRoot.Wallet_*.AppImage
> ```

---

## Validator portal sign-in

In Desktop Wallet 0.2.7 or later, select a Testnet signing wallet and open **More → Validator profile → Portal sign-in**. At [validators.iceroot.com/login](https://validators.iceroot.com/login), choose **Sign in with Desktop Wallet**. Copy the wallet’s public key into that tab, then paste the portal’s five-minute message into the wallet.

Review the exact message, address, site, match code and expiry. Approve only your own request and confirm in the native dialog. Paste the signature only in that same tab. Never enter recovery words on a website. This signs a portal login only. Desktop makes no portal requests, adds no network or clipboard permissions and stores no sign-in data.

## Features & Security Highlights

- **Post-quantum cryptography (ML-DSA-65):** Every wallet key and transaction signature uses ML-DSA-65 via the vendored Rust plugin (`vendor/iceroot-sdk`). No classical signing code or WebAssembly SDK module is included in the build (`src/classicalGuard.test.ts`).
- **Encrypted local keystores:** Each wallet stores its 24-word recovery phrase only inside an individual encrypted keystore file (**XChaCha20-Poly1305** + **Argon2id**, SDK keystore v1 desktop preset) under `keystores/` in the platform local data directory (`%LOCALAPPDATA%` on Windows, avoiding roaming profile sync). Profile metadata (`app-state.json`) and exports contain only public references, never phrases, passwords, or keys.
- **Native session key isolation & auto-lock:** Keys live in native memory only for the active session. Use **Lock now** to end it. The wallet locks after 5 minutes without input by default. In **Settings → Security**, choose 1, 5, 15 or 30 minutes, 1, 4 or 8 hours, or **Do not lock automatically**. Longer and untimed sessions require confirmation because anyone with access to the unlocked wallet can send funds. **Lock on sleep or screen lock** is independent and on by default where the system reports these events. Closing the app or switching profiles ends the session. Re-displaying a recovery phrase requires the profile password every time, masks words until revealed, disables copy/drag/print/save shortcuts while visible, and clears immediately on blur or lock.
- **Import recipients** is available in Send under Multiple recipients, asset Send, initial asset distribution and time locks. Paste two columns or choose a UTF-8 CSV or TXT file up to 128 KB. Use one address or registered name and one decimal amount per line, separated by a comma, semicolon or tab. The first line can be `address,amount`. For an address-only list, select Same amount for everyone and enter the amount once. Use a decimal point. Adding recipients checks names with the relay. Duplicate destinations and invalid lines stop the import and leave your existing rows intact. The total limit is 256 recipients, or 16 for time locks. Check every address, amount and opening time before signing.
- **Registered names** work for ROOT and asset transfers, time and hash locks, initial asset distributions and authority offers. The wallet asks the configured relay for the full address and checks it again at review and before signing. Check the address each time. If a lookup in the same session finds a different owner, the wallet shows both addresses. Contacts and tracked wallets keep the address you checked when saving. Transferring a registered name itself still requires the new holder’s address. Activity asks the relay for the current names of the displayed addresses. Copying an address always copies its full text.
- **Validator pages** follow the network’s seat count. With 53 seats, the first page covers ranks 1–53 and the next starts at 54. The seat line marks the ranking threshold. Check the validator’s seat status for current membership.
- **Clear-signing transfer review:** Before any ROOT transfer is signed, the native plugin renders a human-readable review directly from the unsigned transaction bytes ("This is exactly what you sign") showing operation, transaction ID, sender, recipient(s), amounts, fee and network fee floor, nonce, memo, and network.
- **Validator key files on Linux, macOS and Windows:** Registering as a validator makes a consensus key and a node key in native memory and saves each in its own encrypted key file in the node's own format (146 bytes, Argon2id + XChaCha20-Poly1305) in `~/iceroot-validator-keys` (`%USERPROFILE%\iceroot-validator-keys` on Windows). A file is made private to its user as it is created (mode `0600` on Linux and macOS; on Windows an explicit, protected access list with one entry for your user and nothing inherited), is never written over another file, and is read back and opened with the passphrase before anything is signed. The node runs on Linux: on Windows, copy the files to your Linux hosts as the wallet shows. Details in [docs/validator-key-files.md](docs/validator-key-files.md).
- **Pinned network identity:** On first contact, each profile pins the connected chain's `chain_id` and `genesis_hash`. A node returning a different `chain_id` is refused, and a changed `genesis_hash` requires explicit confirmation in a native OS dialog (`rfd`) that the webview cannot spoof or dismiss silently.
- **The test network's coin is shown as tROOT:** On the Public Testnet (chain id 17668) every amount, fee and label names the coin `tROOT`; Mainnet and Devnet show `ROOT`. Only what you read changes: the chain, the node API and the SDK keep the symbol `ROOT`, and the wallet picks the name from the chain it is connected to. An asset someone made is never renamed.
- **Multi-profile & wallet management:** Separate local profiles, phrase wallets (create 24-word phrase, import 18/21/24-word phrase, or restore keystore), watch-only tracked addresses, contacts, paged activity history, validator directory, configurable transfer alerts, dark/light themes, classic Cotsworth `ISO | IFC` calendar toggle in Settings, and privacy mode.
- **Connect to Swap on Testnet.** In **More → Swap → Connect to Swap**, paste the private Desktop link you just copied from [Swap](https://swap.iceroot.com). Keep both screens open. Compare the eight-digit code and wallet address. Never share links or enter recovery words on Swap. Connecting shares your public address. Each signature and submission requires a separate review and approval. Check the full asset IDs, amounts, fee and expiry. Anyone with the signed offer can take it, including someone who received a forwarded copy. No funds are reserved. After taking, check **Latest Testnet take** for finality, especially after an interruption. The last receipt per account is saved in your encrypted profile before submission. Reopen that profile with 0.2.6 or later. Leaving this screen, disconnecting or locking ends the session.
- **Hardened Tauri 2 boundary:**
  - Strict CSP (`script-src 'self'`, no `eval`, no WebAssembly compilation) and restrictive `Permissions-Policy` header denying unused browser/device capabilities.
  - No Tauri HTTP or opener plugins; node API calls leave strictly through the Rust `node_request` command (no proxy, no redirects, bounded 8 MiB responses, restricted to saved profile endpoints or read-only network probes).
  - **Swap network permission** allows native, authenticated HTTPS POST to `https://swap.iceroot.com` on exactly three paths. `/v1/wallet/request` retrieves an encrypted request, `/v1/wallet/claim` checks cancellation and `/v1/wallet/response` sends the encrypted reply. No redirects, cookies, proxy, WebView access to the site, clipboard read permission or automatic link handling. The service can see connection metadata, timing and sizes. Link secrets stay local. Only an approved address, offer or receipt, or a refusal, goes back to the original tab.
  - At startup, the desktop wallet checks GitHub for a newer release without sending account data. It uses the proxy set by `HTTPS_PROXY`, `ALL_PROXY` or `HTTP_PROXY`, or your system proxy settings. If the proxy fails, the wallet skips the check without trying a direct connection.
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
