![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A desktop wallet built with React and Tauri 2. Profiles keep local wallet metadata and preferences separate. Choose light or dark appearance, an avatar and an optional animated background.

Heartwood Core, the production Rust node, is in development. A reference devnet runs. The public testnet has not launched, and mainnet is not live. This app connects to a local devnet through the IceRoot TypeScript SDK. Mainnet and Testnet are not yet available. Devnet tokens have no value.

[Wallet guide](https://docs.iceroot.com/wallets/desktop/) · [Compare wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Website](https://iceroot.com/get-started)

## Try the app

Use Node.js 22, npm, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. The macOS minimum is 11.

```sh
npm ci
npm run tauri dev
```

The wallet connects to a devnet node at `http://127.0.0.1:6003/api`. Start one with the devnet tooling of your environment (see the SDK's devnet page) before you open a profile; until it answers, the wallet shows Not connected and keeps trying on its own.

For a browser preview, run `npm run dev` and open <http://127.0.0.1:5173>. It uses the browser's `fetch`, so the devnet must answer CORS requests, which a local one does. `npm run build` checks and builds the frontend. `npm run tauri build` builds the native app; its default bundle targets are the macOS app and disk image, and the release workflow selects the Windows and Linux bundles explicitly.

## Current capabilities

- Profiles, contacts, appearance, hidden balances and the auto-lock period stay on this device.
- Create a wallet from a new 24-word recovery phrase, import an 18, 21 or 24 word phrase at any address index, or track an address. Every address is checked against the connected network. A new profile offers to create or import its first wallet right after it is created; a wallet created there is written down, checked, then protected by a password. A profile without a wallet opens on pages that offer to create, import or track one.
- The connection chip at the top of the window shows the link to the devnet: live, connecting, reconnecting, stalled, offline, or untrusted when the node serves another chain than the pinned one. Its Connection page shows the relay, the pinned chain identity, the block height and the last error.
- The sidebar groups the pages by area (Wallet, Operations, Network) and can show its labels. Dev mode, at its bottom, adds the planned features without pages, disabled, and the block height next to the connection chip.
- Balances, paged history and the validator directory, read from the node on every new block.
- Transfers to one or more recipients with one memo, votes, and validator registration, resignation and revoke, each through a review screen that shows exactly what is signed and the network's fee.
- Votes in the four modes of the SDK's vote library (Diversity, Reliability, Maximum Rewards, Support Newcomers) or by hand, with every pick's reasons. The last selection is checked when the wallet opens and on the governance page; the wallet reports picks that no longer meet their criteria and never changes a vote by itself.

Keys are held in memory for the session only, and opened to add a wallet or to sign: drafts are built and reviewed from the wallet's public key. Locking, switching profiles, closing the window or the auto-lock period without input (1, 5, 15 or 30 minutes, set for this device in Settings; five by default) releases them; signing again asks for the wallet's password when it has a keystore, and for its recovery phrase otherwise. A wallet created with a password keeps its recovery phrase only in a keystore file of its own, encrypted by the SDK under that password with the keystore's web preset, under `keystores/` in the app's local data directory. On Windows that directory is under `%LOCALAPPDATA%`, so keystores do not roam with the user profile; on macOS and Linux it is the same directory as `app-state.json`. The browser preview keeps keystores in memory until the page reloads. The metadata file and exports hold wallet names, addresses, public keys, address indices, the last vote selection, contacts and preferences, never a phrase, key, password or keystore. Back up a new phrase before using the wallet: a password cannot be reset, and the phrase is the only other way to open the wallet.

What waits for later releases is in [wallet capabilities](docs/preview.md). The [protocol reference](docs/protocol.md) describes the future IceRoot rules; the wallet reads the connected network's actual rules, token precision and fees.

## The SDK package

The wallet depends on `@iceroot-network/sdk` 0.1.0. The SDK publishes its releases on GitHub first and keeps npm clean until its first real release, so a dev-branch build of it is committed in `vendor/`, and `package.json` installs it with `file:vendor/iceroot-network-sdk-0.1.0.tgz`, so a clone builds with `npm ci` alone, in CI too, and `package-lock.json` pins the tarball's integrity hash. A `file:` path outside this repository would not build anywhere else.

The tarball is the SDK's `npm pack` output, unchanged (SHA-256 `ae9f1406f17618c368c0f9789cfb70103d88d5e5e3d80686693ea7d8d96cefdb`). It is built as the SDK's README describes, from sdk-typescript `c12575f` with sdk-rust `1fab25d`, the `dev` branches with the fixes of the SDK's security review: messages signed only as text, a website's sign-in signed only through `SignIn.sign`, the `unverified` fee source of a draft read without a network or across a change of the fee table, answers capped at 8 MiB and a `Retry-After` honoured for at most a minute; and with the account-link functions (`Link`), whose text plain message signing refuses. Identify this build by its SHA-256 and the lock's integrity hash, never by its version: two different builds report 0.1.0.

When the SDK publishes a GitHub release with these fixes, replace this build with it:

1. Download the release tarball from the SDK's GitHub release and check it against the release's `SHA256SUMS`.
2. Check that the release notes list these fixes: the wallet's code and tests rely on them, and an earlier build of 0.1.0 lacks them.
3. Commit the release tarball in `vendor/` in place of this build, let `npm install` update `package-lock.json`, and record the release URL and its SHA-256 here.

The SDK is public, so the install needs no token: no `.npmrc` and no `NODE_AUTH_TOKEN`.

## How the wallet uses the SDK

Nine modules hold every SDK call; the screens only call them, except the governance page, which checks the network's capabilities itself with `net.capabilities.has`. None of the modules imports React.

| Module | Role | SDK calls |
|---|---|---|
| [`src/network.ts`](src/network.ts) | One connected network per open profile, or a profile alone before its first connection; the pinned devnet identity and its change; error sentences | `init`, `connect`, `profiles.devnet`, `IceRootError` |
| [`src/keys.ts`](src/keys.ts) | Derivation from a phrase and a profile (no network needed); a checked phrase sealed in the SDK keystore under a password, opened only to the wallet's saved address; on the desktop, one open `Account` per wallet, released on lock | `Mnemonic.generate`, `Mnemonic.check`, `Keys.fromPhrase`, `Keys.fromLegacyPassphrase`, `Keys.fromKeystore`, `encrypt`, `armor` and `inspect` from `@iceroot-network/sdk/keystore`, `Account.release`, `Address.check` |
| [`src/walletData.ts`](src/walletData.ts) | Balances, votes, the validator directory and history, as `bigint` base units; chain text made safe to show, escaped as the SDK escapes the lines of what is signed | `net.refresh`, `net.accounts.get`, `balanceOf`, `net.validators.list`, `net.history.forAccount`, `Amount.format` |
| [`src/session.ts`](src/session.ts) | Build a draft with no key, review it with its fee's source in words, then sign, submit and wait; the same across two contexts with serialized drafts, read on the connection where there is one, and a returned transaction submitted only if it is the draft that was sent | `net.build.*`, `Address.fromPublicKey`, `Draft.deserialize`, `draft.sign`, `SignedTransaction.deserialize`, `signed.matches`, `net.submit`, `net.transactions.wait` |
| [`src/vote.ts`](src/vote.ts) | Vote rules from the network, manual votes, who may vote | `VoteRules.of`, `validateVote`, `split` |
| [`src/voteModes.ts`](src/voteModes.ts) | The four modes, the planned vote, the review lines, the kept selection and its check | `VoteSnapshot.fromNode`, `select`, `check`, `MODE_NAMES` |
| [`src/messages.ts`](src/messages.ts) | Messages signed only as text, and a website's sign-in checked for the asking origin and the selected wallet, then signed only through the checked path. No screen uses it yet: the desktop receives no website's requests | `Messages.sign`, `SignIn.parse`, `SignIn.sign` |
| [`src/link.ts`](src/link.ts) | An account link or revocation message from the portal's link wizard, pasted or from a file, checked against the selected wallet's saved address and public key and the network before the holder is asked, then signed only through the checked path; the signed record as the SDK writes it | `Link.parse`, `Link.sign`, `Link.toJson`, `Link.verify` |
| [`src/lifecycle.ts`](src/lifecycle.ts) | The order of calls for an open profile: connect and pin, follow new blocks (newest read wins), check kept selections, the inactivity lock | `net.watch`, and the modules above |

The screens that use them: [`src/App.tsx`](src/App.tsx) (subscribes to the lifecycle and reports it to the connection state; the sidebar; the two-step approval of a new devnet identity), [`src/CreateWallet.tsx`](src/CreateWallet.tsx) (the first wallet of a new profile, before the profile connects: backup, check, then a password), [`src/WalletFlows.tsx`](src/WalletFlows.tsx) (create, import, watch), [`src/TransactionFlow.tsx`](src/TransactionFlow.tsx) (Details, Review and Result for every transaction; a locked key opens with the wallet's password or its recovery phrase), [`src/SendFlow.tsx`](src/SendFlow.tsx), [`src/GovernancePage.tsx`](src/GovernancePage.tsx), [`src/LinkFlow.tsx`](src/LinkFlow.tsx) ("Sign an account link": Message, Review and Record), [`src/WalletPages.tsx`](src/WalletPages.tsx) and [`src/ConnectionStatus.tsx`](src/ConnectionStatus.tsx) (the connection chip and the Connection page).

Four small modules without SDK calls support those screens: [`src/connection.ts`](src/connection.ts), the state of the link that the lifecycle steps report (connecting, connected, each read's height, failures), with the relay, the pinned identity and the last error; [`src/phraseCheck.ts`](src/phraseCheck.ts), the word-bank check that a new phrase was written down; [`src/keystores.ts`](src/keystores.ts), each wallet's keystore text in a file of its own through the desktop's commands, or in memory in the browser preview; and [`src/autoLock.ts`](src/autoLock.ts), the auto-lock period of this device.

## Porting to the browser and mobile wallets

The browser wallet (a web app and a Manifest V3 extension) and the mobile wallet (Tauri for Android and iOS) can take the nine modules above almost as they are. The mobile wallet runs them on the SDK's native Tauri plugin, whose entry `@iceroot-network/sdk/tauri` has the same calls, awaited where the plugin returns promises. Their SDK guides are `docs/apps/browser-wallet.md` and `docs/apps/mobile-wallet.md` in the SDK repository; the references below name their steps. The other guides named here are in the same `docs/` folder: `apps/desktop-wallet.md`, `devnet.md`, `keystore.md`, `rules.md`, `quickstart/tauri.md` and `quickstart/mv3-extension.md`.

| Here | Browser wallet (MV3 extension) | Mobile wallet (Tauri) |
|---|---|---|
| `network.ts`: `connect` through the Tauri HTTP plugin, `headers` empty | The wallet page connects with the page's own `fetch` (no transport); the devnet origin goes into the page's `connect-src` (browser-wallet.md, steps 2 and 6). The sandbox and service worker never connect | The same file on the plugin's entry: `connect` with no transport, since the plugin sends every request from Rust, to the hosted HTTPS devnet endpoint with its token in `headers`, which `connect` refuses with `InvalidArgument` unless HTTP allows it (mobile-wallet.md, steps 1.4 and 2; devnet.md, "The hosted devnet endpoint") |
| `keys.ts`: `deriveAccount` plus the desktop's session map; a keystore under the wallet's password (web preset) for wallets created in onboarding, the phrase entered each session for the others | `deriveAccount` in the sandbox page, for one operation, from its vault, with `scheme: "legacy-passphrase"` for existing 12-word vaults (browser-wallet.md, steps 4 and 5); the vault moves to the SDK keystore with the web preset (keystore.md). No session map: the wallet page never holds an `Account` | Create, import and unlock in the plugin, the phrase kept only as a keystore with the mobile preset, and each unlock checked against the saved address as `openWallet` checks it; the controls come with the app's architecture review of the plugin as its key vault (mobile-wallet.md, step 5). `watchAddress` now |
| `walletData.ts` | The same calls in `wallet.js` (browser-wallet.md, step 6), and this `safeText`, which escapes what the SDK escapes in the lines of what is signed | The same calls and `safeText` in the domain layer (mobile-wallet.md, step 2) |
| `session.ts`: prepare with no key; `send` signs, submits and waits in one context; `feeNote` says where the fee comes from | The wallet page prepares from the identity's public key and passes `draft.serialize()`. The sandbox runs `reviewDraft` and `signDraft` with the profile, since it has no network: a fee at the floor reads `unverified` there, and the approval screen shows it as an amount with `feeNote`, never as the network minimum. Back on the wallet page, `restoreSigned` checks `signed.matches(draft)`, then `submitSigned` (browser-wallet.md, steps 4 and 7). The wallet page may read the same bytes with `reviewDraft` and its `Network`, which reads the floor at the draft's height and refuses a draft of other network rules; `feeNote` with that `Network` calls the floor the minimum only where the fee rules at that height are the next block's | The prepare functions give real fee quotes now (mobile-wallet.md, step 3). Signing is one context, as here: `send` with the account the plugin opened from the keystore (step 5). `feeNote` awaits `net.chain.rules`, which returns a promise on the plugin's entry |
| `vote.ts`, `voteModes.ts` | The same library (`IceRootSdk.vote` in classic scripts) | The same; a selection needs no key |
| `messages.ts`: text signed only as text; a website's sign-in checked, then signed only with `SignIn.sign` | The service worker runs `checkSignIn` with the requesting page's origin; the sandbox runs `signSignIn` with a key derived for that call; `signText` never takes a sign-in (browser-wallet.md, steps 3 and 4; rules.md, rule 6) | The same calls on the plugin's entry, where `SignIn.sign` checks in Rust |
| `link.ts`: a link message checked against the selected wallet, then signed only with `Link.sign` | The identity page takes the message from a paste or a file and runs `checkLink` with the selected identity; the sandbox runs `signLink` with a key derived for that call. Never from a website's provider request: `signMessage` stays plain text, which the SDK refuses for link text | `checkLink` the same, in one context. The plugin's entry has no `Link` yet, so a key the plugin holds signs a link only once the SDK adds it there |
| `lifecycle.ts` | Steps 1 to 3 in the wallet page. The inactivity lock is the identity page's own idle lock of the vault (browser-wallet.md, step 5) | Steps 1 to 3; the plugin's keys are released after each signing and when the app goes to the background or locks (mobile-wallet.md, step 5) |
| `connection.ts`: the link's state, reported by App.tsx at each lifecycle step and read by the chip and the Connection page | The same file in the wallet page, reported from its own lifecycle steps | The same file |
| `CreateWallet.tsx` and `phraseCheck.ts`: the first wallet of a new profile, derived from `offlineProfile` before any connection, its phrase sealed under a password and its key released at once | The identity page creates the phrase and the sandbox derives from `net.profile` or `profiles.devnet` (browser-wallet.md, steps 4 and 5); `phraseCheck.ts` is portable | Create in the plugin, with the phrase kept as a keystore, once the controls exist (mobile-wallet.md, step 5); `phraseCheck.ts` is portable |
| `storage.ts`, `keystores.ts` and `src-tauri/src/lib.rs`: metadata in a JSON file and each wallet's keystore in a file of its own, validated in TypeScript and Rust | The extension's own storage, and the identity metadata (`scheme`, `account`, `index`, public key) next to the vault (browser-wallet.md, step 5) | The app's preferences, with the endpoint's token (mobile-wallet.md, step 1.4), and each wallet's keystore text in the platform's secure storage (step 5) |
| Tests: see [Checks](#checks) | The logic tests and the replay transport, in `node:test` | The logic tests in its own runner. The plugin sends the requests, so a transport never reaches it: the SDK module is replaced by a stub fed with recorded answers (mobile-wallet.md, "Tests to add") |

What is desktop only, and what replaces it elsewhere:

- **The Tauri HTTP plugin and its permission.** `src-tauri/capabilities/main.json` lets the plugin reach only `http://127.0.0.1:6003/api/*`; `src/network.ts`, `src/storage.ts` and `src-tauri/src/lib.rs` accept only that relay, and `src/config.test.ts` checks that the three agree and that `main.json` grants nothing else. The mobile wallet grants the native plugin's `iceroot:default` instead, with its hosted HTTPS endpoint in the scope of `iceroot:allow-net-connect`, and checks stored settings against that endpoint, never against a local relay a phone cannot reach (mobile-wallet.md, steps 1.3 and 1.4). `iceroot:default` leaves out `keystore_decrypt`, which reads a phrase out of a keystore: a wallet adds `iceroot:allow-keystore-decrypt` only with a backup screen that shows the phrase. The browser wallet has no plugin: its page's `connect-src` names the devnet origin (browser-wallet.md, step 2).
- **The Tauri opener plugin and its permission.** `src-tauri/capabilities/website.json` lets the plugin open only the exact address `https://iceroot.com/`, in the default browser and never with a named application. Its click script is off, so a link opens only when the page calls `openUrl` for it. `src/capabilities.test.ts` checks that file, the plugin's registration and that no capability besides `main` and `website` is enabled; `src/nativeSources.test.ts` checks that no Rust source adds a capability at run time or registers the plugin a second time. In the browser preview a link opens a tab by itself.
- **The CSP** in `src-tauri/tauri.conf.json` (`csp` and `devCsp`): `'wasm-unsafe-eval'` in `script-src` lets the WebAssembly module compile, and `connect-src` needs no node origin because requests leave from Rust. The extension adds `'wasm-unsafe-eval'` to `extension_pages` and `sandbox` in its manifest and to the meta policies of `index.html` and `sandbox.html`, and keeps the sandbox's `connect-src 'none'` (browser-wallet.md, step 2; mv3-extension.md, steps 3 and 4). The mobile wallet, on the native plugin, loads no WebAssembly and keeps its policy as it is (mobile-wallet.md, step 1.1; tauri.md, step 3). `'wasm-unsafe-eval'` is recognised by WebKit from Safari 16 on; check it on the oldest supported macOS before a release (tauri.md, "The WebAssembly path").
- **Metadata and keystore storage in Rust** (`load_app_state`, `save_app_state`, `app-state.json`; `save_keystore`, `load_keystore`, the keystore removal commands, `keystores/`): the other wallets keep their settings in their own storage, with the same rule that no phrase or key is ever written unencrypted (rules.md, rule 12).
- **Session keys** (the map in `src/keys.ts` and the inactivity lock in `src/lifecycle.ts`) are how the desktop wallet signs. Its keystores are written through the SDK's WebAssembly entry with the web preset until it registers the native plugin; then the keystore moves to the desktop preset (`net.keys.fromKeystore`), and the rest stays (tauri.md, step 5; desktop-wallet.md, step 3).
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

`npm test` runs the unit tests without a network: [`src/test/replay.ts`](src/test/replay.ts) answers the SDK's requests from [`src/test/devnet-answers.json`](src/test/devnet-answers.json), answers a local devnet gave, so the SDK decodes real node answers. Submissions and the wait for a block go through the replay too: an accepted transaction is found in a block as the devnet answered. `cargo test` needs the platform's Tauri development libraries.

Which tests another wallet can copy:

- **Logic tests**, portable: `network.test.ts`, `keys.test.ts`, `keysPresetChange.test.ts`, `walletData.test.ts`, `session.test.ts`, `messages.test.ts`, `link.test.ts`, `vote.test.ts`, `voteModes.test.ts`, `lifecycle.test.ts`, `connection.test.ts` and `phraseCheck.test.ts`, with `test/replay.ts`. Among them: a draft read without a network reads its fee as `unverified`, and one built under other fees is refused on the connection; a floor is called the minimum only under the fee rules of the connection's next block; a returned transaction is submitted only if it is the draft that was sent; `safeText` escapes a memo exactly as the SDK's review lines do; a sign-in is signed only for its origin, its wallet and in time, and never as a plain message; a link message is signed only for the selected wallet's account, key and network, through `Link.sign`, and never as a plain message; a keystore written with an earlier preset still opens after the preset changes. They import no React and need no DOM. In a plain-JS project with `node:test`, drop the type annotations, replace `expect` with `node:assert/strict`, `vi.spyOn` with `mock.method` and `vi.mock` with `mock.module` (Node 22.3 or later, with `--experimental-test-module-mocks`), and load the recording with `import recording from "./devnet-answers.json" with { type: "json" }`.
- **Desktop only**: `config.test.ts` (the Tauri configuration against `DEVNET_RELAY`, and a main capability that grants nothing else), `capabilities.test.ts` (the enabled capabilities and the website capability's scope), `nativeSources.test.ts` (no capability added at run time, and one opener registration, across the Rust sources), `storage.test.ts` (the metadata file), `autoLock.test.ts` (the auto-lock period kept on this device, and five minutes when it is missing, unreadable or not an offered period), `keystores.test.ts` (the keystore commands, and a ceiling that must match the Rust side), and the UI tests `App.test.tsx`, `CreateWallet.test.tsx`, `ProfileScreens.test.tsx`, `ProfileConsent.test.tsx`, `WalletFlows.test.tsx`, `TransactionFlow.test.tsx`, `GovernancePage.test.tsx` and `LinkFlow.test.tsx` (React in jsdom). What they check carries over to the other wallets' screens: nothing is signed before the review, a locked key is asked for only to sign, a new wallet saves its phrase only as a keystore under its password and never offers it for copying, a taken nonce leads to a new review, a fee read without a network is never called the network minimum, a vote's review shows the picks of exactly the draft on screen, a link is signed only after the holder confirmed every line of it, the connection page shows the relay, the pinned identity, the height and the last error, and a website link opens outside the wallet window.

`npm run test:devnet` runs [`src/devnet.test.ts`](src/devnet.test.ts) against a live devnet: it creates a wallet, funds it from a genesis account, sends a transfer to two recipients through two contexts (its bytes read with the profile alone, where the fee is `unverified`, and on the connection, where it is the floor; the returned transaction checked against the draft), sees a draft with a taken nonce refused, signs in to a website through `src/messages.ts` and sees a relayed challenge refused, votes in Diversity mode and checks the kept selection. Set `ICEROOT_DEVNET_RELAY` and `ICEROOT_DEVNET_FUNDER`, or run it inside the SDK's devnet harness, which starts a short-lived local devnet and stops it afterwards; [`scripts/devnet-test.mjs`](scripts/devnet-test.mjs) explains both. `-- --record src/test/devnet-answers.json` records the answers the unit tests replay.

## Development

The React interface lives in `src/`; Tauri commands and platform configuration are in `src-tauri/`. Application fonts and artwork are bundled locally. Font licenses are in `public/licenses/`.

[Contributing](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md). Work on `dev`. Production changes reach `prod` through a reviewed `dev` → `prod` pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
