![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A desktop wallet built with React and Tauri 2. Profiles keep local wallet metadata and preferences separate. Choose light or dark appearance, an avatar and an optional animated background.

Heartwood Core, the production Rust node, is in development. A reference devnet runs. The public testnet has not launched, and mainnet is not live. The app reads a network of the current API (the relay and the indexer) through the wallet's own client, and starts from a network picker: Mainnet (shown, not live yet), Testnet (a placeholder until it launches) or Custom, the address of a node as host:port. Devnet tokens have no value. Keys (create, import, restore, unlock, backup words, keystore export) run in the native plugin vendored under `vendor/iceroot-sdk`; every account is post-quantum, and the keystore is the SDK's version 1 at the desktop preset. Send and Receive are post-quantum too (`src/PqSendFlow.tsx`, `src/pqSend.ts`): one or more recipients in ROOT, a review the plugin writes from the unsigned bytes (id, operation, sender, recipients and amounts, fee and the network's floor, nonce, memo, network), signing and sending in the plugin, then the transaction's state until it is final. The other signing pages (voting, account link, registration, resignation) are not offered until they move.

[Wallet guide](https://docs.iceroot.com/wallets/desktop/) · [Compare wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Website](https://iceroot.com/get-started)

## Try the app

Use Node.js 22, npm, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. The macOS minimum is 11.

```sh
npm ci
npm run tauri dev
```

To connect to the public devnet, create a profile, choose Custom on the Network step, and enter `api-devnet.iceroot.com:27669`. The indexer at port 27670 is selected automatically. This endpoint must serve chain 27668 with the `tice` address prefix. The Testnet and Mainnet choices stay disabled until launch. The wallet reads the network's configuration, status and indexer, shows the network name, the chain id and the current height, and asks you to confirm. It then pins the chain id and the genesis hash in the profile: a node that later answers for another chain id is refused, and one with another genesis hash is shown for your approval. A network named `devnet...` carries a development banner, a testnet a test banner, and a plain-http address that is not on this machine is flagged as not encrypted; https is accepted and redirects are never followed. The network can be changed from the sidebar or Settings without a restart. A profile's addresses are read on the connected network only: addresses of another format are listed as not readable, and an account is never shown as funded on a network it is not funded on. Until the node answers, the wallet shows Not connected and keeps trying on its own.

Public deployments of the explorer leave a custom address off; this wallet always allows it, since the node is the holder's own choice and the wallet sends only valid reads to it.

For a browser preview, run `npm run dev` and open <http://127.0.0.1:5173>. It uses the browser's `fetch`, so the devnet must answer CORS requests, which a local one does. `npm run build` checks and builds the frontend. `npm run tauri build` builds the native app; its default bundle targets are the macOS app and disk image, and the release workflow selects the Windows and Linux bundles explicitly.

### Linux bundles

Build the Debian package and AppImage with Tauri:

```sh
npm run tauri -- build --ci --bundles deb,appimage --config '{"bundle":{"linux":{"deb":{"desktopTemplate":"../scripts/linux/iceroot-wallet.desktop"}}}}' -- --locked
```

Open the installed Debian package from its desktop menu entry or run the executable AppImage. The bundled desktop entry sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for the wallet process. On a system where the AppImage cannot mount with FUSE, run it with `APPIMAGE_EXTRACT_AND_RUN=1`.

## Current capabilities

- Profiles, contacts, appearance, hidden balances and the auto-lock period stay on this device.
- Delete one wallet from its page or its line in Settings, or every wallet of a profile from Settings, after an extra confirmation; keystores go first, and only a recovery phrase opens a deleted wallet again. Clear settings resets this device's preferences and deletes no wallet.
- Create a wallet from a new 24-word recovery phrase, import an 18, 21 or 24 word phrase, or track an address. Every address is checked against the connected network. A new profile offers to create or import its first wallet right after it is created; a wallet created there is written down, checked, then protected by a password. Its words are not on the page until a click or the keyboard shows them. A wallet created from the Wallets page shows its new phrase the same way. A profile without a wallet opens on pages that offer to create, import or track one. The phrase is made, held and sealed by the app's native side; the page keeps no key.
- In the desktop app, a wallet created with a password shows its recovery phrase again from its page or from its row in Settings, after its password. The words are not on the page until a click or the keyboard shows them; blurred placeholders stand in until then. The page has no copy control, and it cancels copy, the context menu, a drag and the save and print shortcuts while the words show.
- Settings lists every wallet of the profile, with labelled actions: Use (Track for a tracked address), Receive, Send, Recovery phrase, Rename and Delete wallet. Send and Receive start from the wallet in use when it comes from a recovery phrase.
- The connection chip at the top of the window shows the link to the devnet: live, connecting, reconnecting, stalled, offline, or untrusted when the node serves another chain than the pinned one. Its Connection page shows the relay, the pinned chain identity, the block height and the last error.
- The sidebar groups the pages by area (Wallet, Operations, Governance and My validator) and can show its labels. My validator holds Proposal and Profile for every profile. Dev mode, at its bottom, adds the other planned features without pages, disabled (Peers under Network), and the block height next to the connection chip.
- Balances, paged history and the validator directory, read from the node on every new block.
- Notifications: set an amount range and a direction for any of your wallets, or track another address, and get alerts in the app while the profile is open and connected.
- Transfers of ROOT, each through a review screen that shows exactly what is signed and the network's fee. Every key and every signature is post-quantum (ML-DSA-65) and lives in the app's native side. Votes, burns, names and shares come back as their post-quantum versions are built.

Keys are made, held and used only by the app's native side, for the session: locking, switching profiles, closing the window, deleting any wallet, or the auto-lock period without input (1, 5, 15 or 30 minutes, set for this device in Settings; five by default) releases every key and asks the native side to wipe them before it answers; signing again asks for the wallet's password. Showing a wallet's recovery phrase again asks for its password every time; the words leave the screen on Back, on any lock, and when the window loses focus, is hidden or prints, and copying, saving or printing the page is cancelled while they show. A wallet keeps its recovery phrase only in a keystore file of its own, encrypted under its password, under `keystores/` in the app's local data directory. On Windows that directory is under `%LOCALAPPDATA%`, so keystores do not roam with the user profile; on macOS and Linux it is the same directory as `app-state.json`. The browser preview keeps keystores in memory until the page reloads. The metadata file and exports hold wallet names, addresses, public keys, address indices, alert rules (an amount range and a direction per wallet), contacts and preferences, never a phrase, key, password or keystore. Wallet data that cannot be read (for example a file from an earlier preview, or a profile of the removed legacy devnet) is left as it is; the error screen offers "Start over", which asks first and then renames `app-state.json` to `app-state.rejected-<UTC time>.json` (never deleting or replacing a file) and keeps `keystores/`, and a screen listing the keystores no wallet uses, from which a recovery phrase can be shown with its password. Back up a new phrase before using the wallet: a password cannot be reset, and the phrase is the only other way to open the wallet.

What waits for later releases is in [wallet capabilities](docs/preview.md). The [protocol reference](docs/protocol.md) describes the future IceRoot rules; the wallet reads the connected network's actual rules, token precision and fees.

## What the wallet depends on

The wallet installs no IceRoot package from npm or from a tarball: `package.json` names no `@iceroot-network` package, `vendor/` holds no tarball and `package-lock.json` has no `file:` entry. The Rust plugin that holds every key and signature is vendored as source under `vendor/iceroot-sdk` and built into the app.

The shapes the pages read from a connected network (an account, a transaction record, a validator, a page of a listing, the network itself) are written by hand in `src/chainTypes.ts`. They describe only what the pages read and exist at build time only; `src/heartwoodNetwork.ts` is the one place that builds a `Network`. Amounts are `src/amount.ts` (its test compares it with answers of the SDK's own `Amount`, recorded once in `src/test/amount-vectors.json`), errors are `src/iceRootErrors.ts`, the connection is `src/heartwoodNetwork.ts` over `src/heartwood.ts`, and every key and signature is the native plugin's (`src/pqKeys.ts`, `src/pqSend.ts`). The SDK's WebAssembly module is not in the build; `src/classicalGuard.test.ts` builds the page and fails if a classical entry point or a WebAssembly file comes back, fails on any import of the removed package, and scans the app's Rust sources and manifests the same way.

What is desktop only:

- **The `node_request` command.** Node requests leave from Rust through the app's own command in `src-tauri/src/lib.rs`, which sends them only to an address a saved profile names (its relay, and its indexer) or, as read-only probes, to the network picker's routes (`/network/list`, `/network/configuration`, `/network/status`, `/indexer/status`, `/account/balance`), with a client the page cannot configure: no proxy, no redirect, two request headers and bodies up to 8 MiB. The address must be of the exact form `http(s)://host:port/api`. The app carries no Tauri HTTP plugin and grants no permission for it; `src/httpPluginGuard.v2.test.ts` holds that. `src/networks.ts`, `src/storage.ts` and `src-tauri/src/lib.rs` accept the same addresses, and `src/config.test.ts` checks that they agree and that `src-tauri/capabilities/main.json` grants only the wallet's commands.
- **The native guard.** `src/nativeGuard.v4.test.ts` checks the enabled capabilities and their scopes, the plugin registrations, the Rust sources' run-time capability and plugin calls, and the build inputs: `build.rs`, the Cargo manifest, `tauri.conf.json`, the npm scripts, the Vite and TypeScript configuration, the release workflow's YAML forms, Tauri commands, signing lines and actions, and the tracked native and CI files. It reads the values it expects from `src/native-pins.json`, where the two lock files and the files under `.github` are pinned by their SHA-256. The wallet registers no opener plugin and grants no opener permission: the Terms of Use and the Privacy Notice open in dialogs inside the wallet.
- **The CSP** in `src-tauri/tauri.conf.json` (`csp` and `devCsp`): `script-src` allows the page's own scripts and nothing else (no WebAssembly compile, no eval), and `connect-src` needs no node origin because requests leave from Rust through `node_request`.
- **The Permissions-Policy header** in `src-tauri/tauri.conf.json` (`app.security.headers`): Tauri adds it to every response of the protocol that serves the built app's pages, and it lists each feature the pages never use with an empty allowlist (`camera=()` and the like), which denies the feature to every origin, the pages' own included. The clipboard write, which the copy buttons use, is not listed. `nativeGuard.v4.test.ts` requires the header and every listed feature; a later feature can be added to the list, and taking one out needs a new guard version. `cargo test` builds the header from this file with Tauri's own calls and checks its exact value. `tauri dev` loads the pages from the Vite server, which sends no such header. Check on each platform before a release that its webview applies the header.
- **Metadata and keystore storage in Rust** (`load_app_state`, `save_app_state`, `app-state.json`; `save_keystore`, `load_keystore`, the keystore removal commands, `keystores/`): the other wallets keep their settings in their own storage, with the same rule that no phrase or key is ever written unencrypted (rules.md, rule 12).
- **The pinned-network confirmation.** Each profile pins its network's chain id and genesis hash on first contact, in its `network` setting in `app-state.json`. `save_app_state` (`src-tauri/src/lib.rs`) compares every save with the file on disk, and a save that would replace a pin or clear it is shown to the person in a native dialog (the `rfd` crate, called from Rust only: no Tauri plugin, permission or CSP entry) that the page cannot reach or answer. It names the profile and relay, the pinned and the new chain id and genesis hash, and says to continue only if you reset the network yourself. The default button, Escape and closing the window all keep the old pin, and then nothing at all of that save is written; the banner stays and says the wallet stays on the old identity. A first pin, a new profile and an unchanged pin are saved without a question. A stored file that cannot be read refuses a save that carries a pin.
- **Session keys** are the native plugin's; the page's lock (`src/keys.ts`) counts locks, tells the screens that show a secret to hide it, and asks the plugin to wipe every key (`src/pqKeys.ts`). The inactivity lock is in `src/lifecycle.ts`.
- **The UI tests** (`src/*.test.tsx`) run React components in jsdom; the other wallets have their own screens.
## Checks

```sh
npm ci
npx tsc -b
npx vite build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
node src/design-system/verify.mjs wallet
```

`npm test` runs the unit tests without a network: [`src/test/replay.ts`](src/test/replay.ts) connects the wallet's own Heartwood network over [`src/test/heartwood-answers.json`](src/test/heartwood-answers.json), answers a local devnet gave (public data only), and answers as a node that has never seen the account for any other address. `cargo test` needs the platform's Tauri development libraries.

Which tests another wallet can copy:

- **Logic tests**, portable: `network.test.ts`, `amount.test.ts`, `keys.test.ts`, `walletData.test.ts`, `voteModes.test.ts`, `validator.test.ts`, `lifecycle.test.ts`, `connection.test.ts` and `phraseCheck.test.ts`, with `test/replay.ts`. They import no React and need no DOM.
- **Desktop only**: `config.test.ts` (the Tauri configuration against the saved networks, a main capability that grants nothing else, and a Permissions-Policy header that denies the features of the permission kinds tauri-runtime defines for `run()`'s handler, but not the clipboard write), `nodeTimeout.test.ts` (`node_request`'s time limit two seconds or more below the page's wait), `classicalGuard.test.ts` (no classical entry point, WebAssembly file or run-time SDK import in the build, and none in the app's Rust sources), `nativeGuard.v4.test.ts` (the enabled capabilities and their scopes, the Rust sources, and the build script, manifests, locks, configuration and workflow that decide what the native side grants, against the values in `native-pins.json`), `tauriVersionPairs.test.ts` (the locked Rust crate and npm package of Tauri and of each plugin share a major.minor version, so `tauri build` does not refuse to run, and every plugin uses the one `@tauri-apps/api`), `storage.test.ts` (the metadata file), `accounts.test.ts` (phrase wallets grouped by their first address), `autoLock.test.ts` (the auto-lock period kept on this device, and five minutes when it is missing, unreadable or not an offered period), `keystores.test.ts` (the keystore commands, and a ceiling that must match the Rust side), `deviceSettings.test.ts` (each device preference under its own key, and Clear settings removing only those keys), `deviceStorage.test.ts` (no device preference kept outside the one list), `walletDeletion.test.ts` (keys first, then each keystore before the metadata that names it, stopping at the first failure), `LocalData.test.tsx` (Clear settings and the wallet deletions in the app), `DeleteWalletFlows.test.tsx` (the deletion screens: their steps, the typed confirmation and Try again), and the UI tests `App.test.tsx`, `CreateWallet.test.tsx`, `ProfileScreens.test.tsx`, `ProfileConsent.test.tsx`, `WalletFlows.test.tsx`, `GovernancePage.test.tsx`, `ValidatorProfile.test.tsx`, `ShowPhraseFlow.test.tsx` and `phraseGuard.test.tsx` (React in jsdom). What they check carries over to the other wallets' screens: nothing is signed before the review, a locked key is asked for only to sign, a new wallet saves its phrase only as a keystore under its password and never offers it for copying, a phrase shown again is asked for with its password each time and leaves the screen on every lock, a taken nonce leads to a new review, a fee read without a network is never called the network minimum, a vote's review shows the picks of exactly the draft on screen, a link is signed only after the holder confirmed every line of it, a validator action is built only while the latest read allows it, also after a taken nonce, and a resignation for good only once confirmed, the Profile page shows the account's own validator in full, and nothing for a name the list holds under another address, the connection page shows the relay, the pinned identity, the height and the last error, and the Terms of Use and the Privacy Notice open in dialogs inside the wallet.

`node scripts/heartwood-live.mjs` runs [`src/heartwood.live.test.ts`](src/heartwood.live.test.ts) against a running network of the current API: it connects and pins the chain, loads a funded address's balance and history, the newest blocks and the validators, and checks that a node of another chain id is refused. Set `ICEROOT_HEARTWOOD_RELAY` (host:port), optionally `ICEROOT_HEARTWOOD_INDEXER`, and `ICEROOT_HEARTWOOD_ADDRESS` or `ICEROOT_HEARTWOOD_WALLETS` (a genesis wallets file; only the first address is read). It only reads.

The live post-quantum transfer is `src-tauri/tests/native_flow.rs`, run by `scripts/e2e-devnet.sh` against a running devnet; the script fails unless the test ran, passed and printed its `LIVE tx` line.

## Development

The React interface lives in `src/`; Tauri commands and platform configuration are in `src-tauri/`. Application fonts and artwork are bundled locally. Font licenses are in `public/licenses/`.

[Contributing](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md). Work on `dev`. Production changes reach `prod` through a reviewed `dev` → `prod` pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
