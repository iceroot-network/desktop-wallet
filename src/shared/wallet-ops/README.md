# Wallet actions

The phone and desktop wallets share this folder. It defines the network presets, operation forms, SDK draft and signing flow, review data, and wording. The session checks that the preview matches the form and the pinned chain. It checks the signed transaction ID before submitting. Name permissions are signed locally and returned to the caller for sharing.

Implement `WalletPlatform` against the host's IceRoot SDK bridge. Its `command` method accepts SDK command names without the Tauri plugin prefix and reports failures as `PqError`. Preserve structured refusal details so the session can handle retries and uncertain submissions. Its `lockSettled` method waits for pending locks and rejects if the SDK has not confirmed that keys were cleared. Pass this adapter, the stored profile ID and chain pin, the active address, and a function that returns the active key handle into `TransferSession`. The host manages key handles and profile storage. For account data, provide the host's node transport to `HeartwoodReader`. Close the session on navigation away and on lock.

Copy the entire folder into the other app, keeping its paths and contents unchanged (the copy also holds a `SOURCE` file naming the commit it was taken from; it is not part of the manifest), then wire the adapter and the host's own screens. From the repository root, run `scripts/check-wallet-ops-manifest.sh` to verify the copy. To refresh the manifest after a change, run the following from this folder, then run the checker before committing.

```sh
find . -type f ! -path './MANIFEST.sha256' ! -path './SOURCE' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > MANIFEST.sha256
```

## The name of the coin

The chain, the node API and the SDK call the network's own coin `ROOT` on every network, and the wallets keep reading that word from them (the API's symbol is how the wallet checks that a node uses the coin it knows). On the test network (chain id 17668, network name `testnet`) the wallets show the coin as `tROOT`; mainnet and devnet show `ROOT`. `ticker.ts` decides it: `nativeTicker(chain)` reads the chain id the app is connected to (the configuration's name and the Testnet choice only while no chain id is known) and never a symbol string. Every amount, fee, label and sentence the holder reads goes through it. Only the native asset (id `000…0`) is written with the ticker: an asset a holder made keeps the name it was made with.
