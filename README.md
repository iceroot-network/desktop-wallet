![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A desktop workspace for wallets, assets, contacts and validator voting, built with React and Tauri 2. Profiles keep local wallet metadata and preferences separate. Choose light or dark appearance, an avatar and an optional animated background.

[Wallet guide](https://docs.iceroot.com/wallets/desktop/) · [Compare wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Website](https://iceroot.com/get-started)

## Try the app

Use Node.js 22, npm, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. The macOS minimum is 11.

```sh
npm ci
npm run tauri dev
```

For a browser preview, run `npm run dev` and open <http://127.0.0.1:5173>. `npm run build` checks and builds the frontend; `npm run tauri build` packages the native application for your platform.

## Current capabilities

- Create and manage profiles before opening a wallet workspace.
- Keep wallet references, contacts, privacy and display preferences per profile.
- Explore balances, assets, transactions and validators with **Explore demo**.
- Follow transfer and voting actions through details, review and result pages.
- Export or reset local metadata; customize appearance in Settings.

The bundled demo uses `public/mock-test-api.json` and resets when reopened. Its transactions, balances and fees are sample data. The application does not create spendable IceRoot wallets, import recovery phrases, sign transactions or connect to a live network. Mainnet/Testnet selection is currently a profile preference. Validator registration and resignation screens are previews.

Profiles store unencrypted metadata in the native app data directory, or browser localStorage in the web preview. Watch references are not validated addresses. Exports can include contacts and notes. No recovery phrase or private key is needed or accepted.

See the [protocol reference](docs/protocol.md) and [full-wallet capability comparison](docs/preview.md) for the network rules and the distinction between the full wallet and this preview.

## Development

The React interface lives in `src/`; Tauri commands and platform configuration are in `src-tauri/`. Application fonts and artwork are bundled locally. Font licenses are in `public/licenses/`.

[Contributing](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md). Work on `dev`. Production changes reach `prod` through a reviewed `dev` → `prod` pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
