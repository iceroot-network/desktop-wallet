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

The wallet connects to a devnet node at `http://127.0.0.1:6003/api`. Start one with the devnet tooling of your environment (see the SDK's devnet page) before you open a profile; without it the wallet shows the connection error and a retry.

For a browser preview, run `npm run dev` and open <http://127.0.0.1:5173>. It uses the browser's `fetch`, so the devnet must answer CORS requests, which a local one does. `npm run build` checks and builds the frontend. `npm run tauri build` builds the native app; its default bundle targets are the macOS app and disk image, and the release workflow selects the Windows and Linux bundles explicitly.

## Current capabilities

- Profiles, contacts, appearance and hidden balances stay on this device.
- Create a wallet from a new 24-word recovery phrase, import an 18, 21 or 24 word phrase at any address index, or watch an address. Every address is checked against the connected network.
- Balances, paged history and the validator directory, read from the node on every new block.
- Transfers to one or more recipients with one memo, votes, and validator registration, resignation and revoke, each through a review screen that shows exactly what is signed and the network's fee.
- Votes in the four modes of the SDK's vote library (Diversity, Reliability, Maximum Rewards, Support Newcomers) or by hand, with every pick's reasons. The last selection is checked when the wallet opens and on the governance page; the wallet reports picks that no longer meet their criteria and never changes a vote by itself.

Keys are held for the session only. Locking, switching profiles, closing the window or five minutes without input releases them; signing again asks for the recovery phrase. The metadata file and exports hold wallet names, addresses, address indices, the last vote selection, contacts and preferences, never a phrase or key. Back up a new phrase before using the wallet: it is the only way to open the wallet again.

What waits for later releases is in [wallet capabilities](docs/preview.md). The [protocol reference](docs/protocol.md) describes the future IceRoot rules; the wallet reads the connected network's actual rules, token precision and fees.

## The SDK package

The wallet depends on `@iceroot-network/sdk` 0.1.0, which is not on npm yet. Its release tarball is committed in `vendor/` and `package.json` installs it with `file:vendor/iceroot-network-sdk-0.1.0.tgz`, so a clone builds with `npm ci` alone, in CI too, and `package-lock.json` pins the tarball's integrity hash. A `file:` path outside this repository would not build anywhere else.

The tarball is the SDK's `npm pack` output, unchanged (SHA-256 `99c1559352e6a7683cb06402ab02f8f1860c9fbd7be5417c06733c3d8733afc6`). When 0.1.0 is published, switch to the registry with one command and remove the folder:

```sh
npm install @iceroot-network/sdk@0.1.0 && git rm -r vendor
```

## How the wallet uses the SDK

Six modules hold every SDK call; the screens only call them.

| Module | Role | SDK calls |
|---|---|---|
| [`src/network.ts`](src/network.ts) | One connected network per open profile; the pinned devnet identity; error sentences | `init`, `connect`, `profiles.devnet`, `IceRootError` |
| [`src/keys.ts`](src/keys.ts) | Keys for the session: one open `Account` per wallet, released on lock | `Mnemonic.generate`, `Mnemonic.check`, `net.keys.fromPhrase`, `Account.release`, `Address.check` |
| [`src/walletData.ts`](src/walletData.ts) | Balances, votes, the validator directory and history, as `bigint` base units | `net.accounts.get`, `balanceOf`, `net.validators.list`, `net.history.forAccount`, `Amount.format` |
| [`src/session.ts`](src/session.ts) | Build a draft, show it, then sign, submit and wait; the result sentences | `net.build.*`, `draft.sign`, `net.submit`, `net.transactions.wait` |
| [`src/vote.ts`](src/vote.ts) | Vote rules from the network, manual votes, who may vote | `VoteRules.of`, `validateVote`, `split` |
| [`src/voteModes.ts`](src/voteModes.ts) | The four modes, the review lines, the kept selection and its check | `VoteSnapshot.fromNode`, `select`, `check`, `MODE_NAMES` |

The screens that use them: [`src/App.tsx`](src/App.tsx) (connection, refresh on new blocks, the kept-selection check, the inactivity lock), [`src/WalletFlows.tsx`](src/WalletFlows.tsx) (create, import, watch), [`src/TransactionFlow.tsx`](src/TransactionFlow.tsx) (Details, Review and Result for every transaction), [`src/SendFlow.tsx`](src/SendFlow.tsx), [`src/GovernancePage.tsx`](src/GovernancePage.tsx) and [`src/WalletPages.tsx`](src/WalletPages.tsx).

## Porting to the browser and mobile wallets

The browser wallet (a web app and a Manifest V3 extension) and the mobile wallet (Tauri for Android and iOS) can take the six modules above almost as they are. Their SDK guides are `docs/apps/browser-wallet.md` and `docs/apps/mobile-wallet.md` in the SDK repository.

| Here | Browser wallet (MV3 extension) | Mobile wallet (Tauri) |
|---|---|---|
| `network.ts`: `connect` through the Tauri HTTP plugin | The wallet page connects with the page's own `fetch` (no transport); the devnet origin goes into the page's `connect-src`. The sandbox and service worker never connect | The same file, through the HTTP plugin, to the hosted HTTPS devnet endpoint with its access token in `headers` |
| `keys.ts`: keys in WebAssembly memory for the session, phrase entered each session | Keys only in the sandbox page, for one operation, from its encrypted vault, which moves to the SDK keystore (web preset). The wallet page never holds an `Account` | No create, import or signing until the SDK's native plugin and its keystore (mobile preset); `watchAddress` only |
| `walletData.ts` | The same calls in `wallet.js` | The same calls in the domain layer |
| `session.ts`: `send` signs, submits and waits in one context | Build in the wallet page, `draft.serialize()` to the sandbox, which reviews (`Draft.deserialize`) and signs; back with `SignedTransaction.deserialize`, then `submitSigned` | The `prepare*` functions give real fee quotes now; `send` waits for the native plugin |
| `vote.ts`, `voteModes.ts` | The same library (`IceRootSdk.vote` in classic scripts) | The same; a selection needs no key |
| `storage.ts` and `src-tauri/src/lib.rs`: metadata in a JSON file, validated in TypeScript and Rust | The extension's own storage | The app's preferences |
| Tests: `src/*.test.ts` with recorded devnet answers | The same replay transport (`src/test/replay.ts`) works with any `connect` | The same |

What is desktop only, and what replaces it elsewhere:

- **The Tauri HTTP plugin and its permission.** `src-tauri/capabilities/main.json` lets the plugin reach only `http://127.0.0.1:6003/api/*`; `src/network.ts`, `src/storage.ts` and `src-tauri/src/lib.rs` accept only that relay. The mobile wallet uses the same plugin with its hosted HTTPS endpoint in its own capability file. The browser wallet has no plugin: its page's `connect-src` names the devnet origin.
- **The CSP** in `src-tauri/tauri.conf.json` (`csp` and `devCsp`): `'wasm-unsafe-eval'` in `script-src` lets the WebAssembly module compile, and `connect-src` needs no node origin because requests leave from Rust. The extension adds `'wasm-unsafe-eval'` to `extension_pages` and `sandbox` in its manifest and keeps the sandbox's `connect-src 'none'`. The mobile wallet makes the same change as here. `'wasm-unsafe-eval'` is recognised by WebKit from Safari 16 on; check it on the oldest supported macOS and iOS before a release.
- **Metadata storage in Rust** (`load_app_state`, `save_app_state`): the other wallets keep their settings in their own storage, with the same rule that no phrase or key is ever written unencrypted.
- **Session keys** in `src/keys.ts` are how the desktop wallet signs until the native plugin; when it arrives, `openWallet` reads the keystore instead and the rest stays.

## Checks

```sh
npm ci
npx tsc -b
npx vite build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
node src/design-system/verify.mjs wallet
```

`npm test` runs the unit tests without a network: [`src/test/replay.ts`](src/test/replay.ts) answers the SDK's requests from [`src/test/devnet-answers.json`](src/test/devnet-answers.json), answers a local devnet gave, so the SDK decodes real node answers. `cargo test` needs the platform's Tauri development libraries.

`npm run test:devnet` runs [`src/devnet.test.ts`](src/devnet.test.ts) against a live devnet: it creates a wallet, funds it from a genesis account, sends a transfer to two recipients, sees a draft with a taken nonce refused, votes in Diversity mode and checks the kept selection. Set `ICEROOT_DEVNET_RELAY` and `ICEROOT_DEVNET_FUNDER`, or run it inside the SDK's devnet harness, which starts a short-lived local devnet and stops it afterwards; [`scripts/devnet-test.mjs`](scripts/devnet-test.mjs) explains both. `-- --record src/test/devnet-answers.json` records the answers the unit tests replay.

## Development

The React interface lives in `src/`; Tauri commands and platform configuration are in `src-tauri/`. Application fonts and artwork are bundled locally. Font licenses are in `public/licenses/`.

[Contributing](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md). Work on `dev`. Production changes reach `prod` through a reviewed `dev` → `prod` pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
