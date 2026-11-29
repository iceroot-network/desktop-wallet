# Wallet capabilities

This release connects to a devnet through the IceRoot TypeScript SDK. Every figure on its screens comes from the node: when the node does not answer, the wallet says so and connects again by itself, and no sample data stands in for its figures.

| Feature | This release |
| --- | --- |
| Wallet setup | Create a wallet from a new 24-word phrase, confirmed by three of its words and, for a new profile's first wallet, protected by a password; import an 18, 21 or 24 word phrase at any address index; track an address. Every address is checked against the connected network. A new profile offers to create or import its first wallet right after it is created; a profile without a wallet opens on pages that offer to create, import or track one. |
| Accounts | The profile's wallets from a recovery phrase, grouped by phrase and listed by address index with their full addresses, which privacy mode hides. The first address after a phrase's highest saved index that the profile does not already hold is added once the phrase gives the address of its lowest-index wallet; the phrase is not kept, and the new address asks for it to sign. A wallet above index 0 keeps the address at index 0 of its phrase, which is how wallets of one phrase are recognized; one saved before that stands alone until its next address is added, or until adding another address of its phrase passes over it. |
| Keys | Held in the SDK's WebAssembly memory for the session only, and released on lock, profile switch, window close, when any wallet is deleted, and after a period without input set in Settings for this device: 1, 5, 15 or 30 minutes, five by default. When the wallet's key is not open, signing asks for its password if it has a keystore, and for its phrase otherwise. Stored: addresses, address indices, the first address of each phrase wallet above index 0, and settings in the metadata file, and each password-protected wallet's phrase, encrypted by the SDK under its password, in a keystore file of its own. The browser preview keeps keystores in memory until the page reloads. |
| Deleting and resetting | Delete one wallet from its page or its line in Settings, or every wallet of a profile from Settings, after an extra confirmation; keystores go first, and only a recovery phrase opens a deleted wallet again. Clear settings resets this device's preferences and deletes no wallet. |
| Network | A local devnet with its identity pinned on first contact. A reset devnet is refused until the holder accepts its new identity. The connection chip and its page show the link's state, the relay, the pinned identity, the block height and the last error. Mainnet and Testnet wait for their network profiles. |
| Balances and history | Balances in exact base units, paged history and the validator directory, read again on every new block and after each confirmed transaction. |
| Notifications | Alerts for transfers of the profile's wallets and of any tracked address, by amount range in the network's token and direction, checked while the profile is open and connected; shown in the app. Privacy mode leaves amounts and addresses out of them. |
| Transfers | Post-quantum (ML-DSA-65) only. One transaction and one fee for all recipients, within the network's recipient and memo limits. The review shows exactly what is signed: each effect, the memo, the fee with where it comes from, and the total. |
| Validator profile | A read-only page of what the network holds about the selected wallet's validator: name, full address, status, rank, vote weight and production. Privacy mode hides the address and the vote weight. |
| Results | Confirmed in a block (not final: the devnet has no finality), refused with the node's reason, dropped, or not yet included. When the account sent another transaction meanwhile, the wallet builds the transaction again and shows the new review. |

## Waiting for later releases

- **Votes, validator registration and resignation, account links.** They signed with classical keys, which no account of the network has; they are removed, and come back as post-quantum versions built from the history of the repository.
- **The desktop keystore preset** waits for the SDK's native plugin: keystores are written today through its WebAssembly entry with the web preset. The wallet does not design a vault of its own.
- **Passwords for other wallets.** Changing a password, and a password for wallets imported or added from the wallet page or the Accounts page, come in later releases; those wallets ask for their phrase to sign.
- **Message signing and website sign-in** have no screen: the desktop receives no website's requests. `src/messages.ts` signs messages only as text and a sign-in only after its checks, for the browser wallet to copy and for the devnet test.
- **Reliability, Maximum Rewards and Support Newcomers** need an indexer's windowed production, measured payouts and declarations for their full criteria. On a young devnet they top up from Diversity, and the review says so.
- **Names, swaps, time locks, key rotation, multisig, other assets, finality and migrations** have no screens yet. Each appears once the network offers its capability.
- **Second keys.** The wallet does not register one, it refuses to sign for an account that has one, and it offers such an account no validator action.
- **Validator registration on IceRoot networks** records the validator's consensus, node and migration attestation keys, each with a proof of possession. The SDK's registration takes a name only, so the wallet registers validators on today's devnet alone.
- **Validator proposals, portal profiles and sharing terms.** Proposals and the profiles validators publish live in the validator portal, which the wallet does not reach; the wallet's Profile page shows only what the network holds. Sharing terms and declarations wait for the SDK to build them and for a network that offers them.
- **Proposal** is shown in the sidebar by default and remains disabled until its page exists. Dev mode also shows the other planned features, Multisig and Peers.
- **Stalled** means that no new block arrived for three block times while the node still answers. The protocol's own stall, on missing finality, waits for a devnet with finality.

Node requests leave from Rust through the app's `node_request` command, which reaches only the local devnet relay, `http://127.0.0.1:6003/api`. Another relay, such as a hosted devnet endpoint, is added to the accepted network settings in `src/network.ts`, `src/storage.ts` and `src-tauri/src/lib.rs`, where `node_request` takes its relay. The WebAssembly content security policy needs a check on the oldest supported macOS WebKit before a native release.

[Back to the desktop wallet](../README.md)

## Known limitations

- **A key stays open for the session after signing.** It is released on lock, profile switch, window close or the auto-lock period (up to 30 minutes), not after each signature. The post-quantum port is to release the key after each signing by default, or to offer "keep unlocked for N minutes" as an opt-in with a ceiling of five minutes.
- **The account-link screen shows the signed record, raw signature included.** The record is copied or saved for the validator portal's wizard. The later change is to show the record's lines and a short hash of it, and to keep "Copy record" and "Save as file" without the inline raw signature, which will be about 5 KB with post-quantum signatures.
- **Two versions of the HTTP client are compiled.** `node_request` uses `reqwest` 0.12.28, and the Tauri runtime brings in 0.13. Moving `node_request` to 0.13 with default features off (checking that `no_proxy`, `redirect::Policy::none` and `chunk` are unchanged) removes the second stack; until then 0.12 stays because its behavior is the one the command was reviewed against.
