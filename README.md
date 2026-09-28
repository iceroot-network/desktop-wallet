![IceRoot Desktop Wallet](banner.png)

# IceRoot Desktop Wallet

A desktop wallet preview built with React and Tauri 2. Profiles keep local wallet metadata and preferences separate. Choose light or dark appearance, an avatar and an optional animated background.

Heartwood Core, the production Rust node, is in development. A reference devnet runs. The public testnet has not launched, and mainnet is not live. This app does not connect to the reference devnet or any other network.

[Wallet guide](https://docs.iceroot.com/wallets/desktop/) · [Compare wallets](https://docs.iceroot.com/getting-started/choose-wallet/) · [Website](https://iceroot.com/get-started)

## Try the app

Use Node.js 22, npm, Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. The macOS minimum is 11.

```sh
npm ci
npm run tauri dev
```

For a browser preview, run `npm run dev` and open <http://127.0.0.1:5173>. `npm run build` checks and builds the frontend. `npm run tauri build` builds the native app; its default bundle targets are the macOS app and disk image, and the release workflow selects the Windows and Linux bundles explicitly.

## Current capabilities

- Create and manage profiles before opening a wallet workspace.
- Keep wallet references, contacts, privacy and display preferences per profile.
- Explore balances, assets, transactions and validators with **Explore demo**.
- Follow transfer and voting actions through details, review and result pages.
- Export or reset local metadata; customize appearance in Settings.

The bundled demo uses `public/mock-test-api.json` and resets when reopened. Its addresses, assets, transactions, balances, validator statistics and fees are fictional sample data. Sample transaction statuses do not represent network confirmations or finality. The application does not create spendable IceRoot wallets, import recovery phrases, sign transactions or connect to a live network. Mainnet/Testnet selection is a profile preference. Validator registration and resignation are not implemented.

Profiles store unencrypted metadata in the native app data directory, or browser localStorage in the web preview. Watch references are not validated addresses. Exports can include contacts and notes. No recovery phrase or private key is needed or accepted.

See the [protocol reference](docs/protocol.md) and [planned wallet capabilities](docs/preview.md) for the specified network rules and the distinction between planned features and this preview.

## Development

The React interface lives in `src/`; Tauri commands and platform configuration are in `src-tauri/`. Application fonts and artwork are bundled locally. Font licenses are in `public/licenses/`.

[Contributing](https://github.com/iceroot-network/.github/blob/prod/CONTRIBUTING.md). Work on `dev`. Production changes reach `prod` through a reviewed `dev` → `prod` pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
