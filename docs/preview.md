# Wallet capabilities

This release connects to a devnet through the IceRoot TypeScript SDK. Every figure on its screens comes from the node: when the node does not answer, the wallet says so and connects again by itself, and no sample data stands in for its figures.

| Feature | This release |
| --- | --- |
| Wallet setup | Create a wallet from a new 24-word phrase, confirmed by three of its words and, for a new profile's first wallet, protected by a password; import an 18, 21 or 24 word phrase at any address index; track an address. Every address is checked against the connected network. A new profile offers to create or import its first wallet right after it is created; a profile without a wallet opens on pages that offer to create, import or track one. |
| Accounts | The profile's wallets from a recovery phrase, grouped by phrase and listed by address index with their full addresses, which privacy mode hides. The address after a phrase's highest saved index is added once the phrase gives the address of its lowest-index wallet; the phrase is not kept, and the new address asks for it to sign. A wallet above index 0 keeps the address at index 0 of its phrase, which is how wallets of one phrase are recognized; one saved before that stands alone until its next address is added, or until adding another address of its phrase passes over it. |
| Keys | Held in the SDK's WebAssembly memory for the session only, and released on lock, profile switch, window close and after a period without input set in Settings for this device: 1, 5, 15 or 30 minutes, five by default. When the wallet's key is not open, signing asks for its password if it has a keystore, and for its phrase otherwise. Stored: addresses, address indices, the first address of each phrase wallet above index 0, and settings in the metadata file, and each password-protected wallet's phrase, encrypted by the SDK under its password, in a keystore file of its own. The browser preview keeps keystores in memory until the page reloads. |
| Network | A local devnet with its identity pinned on first contact. A reset devnet is refused until the holder accepts its new identity. The connection chip and its page show the link's state, the relay, the pinned identity, the block height and the last error. Mainnet and Testnet wait for their network profiles. |
| Balances and history | Balances in exact base units, paged history and the validator directory, read again on every new block and after each confirmed transaction. |
| Transfers | One transaction and one fee for all recipients, within the network's recipient and memo limits. The review shows exactly what is signed: each effect, the memo, the fee with where it comes from, and the total. |
| Votes | The four modes of the SDK's vote library and a manual vote, including withdrawal. The review shows every pick with its source and reasons, and the notices of a mode that topped up from Diversity. The last selection is checked when the wallet opens and on the governance page; the wallet reports picks that no longer meet their criteria and never changes a vote by itself. |
| Validator actions | Registration, temporary and permanent resignation, and revoke, offered as the account's status and the network's capabilities allow. The network checks the name and sets the fee, registration surcharge included. |
| Account links | "Sign an account link" takes a link or revocation message from the validators portal's link wizard, pasted or from a file, checks it against the selected wallet and the network, shows every line, and signs it only after the holder confirms. The signed record is shown, and copied or saved as a file for the wizard. The wallet makes no request for it. |
| Results | Confirmed in a block (not final: the devnet has no finality), refused with the node's reason, dropped, or not yet included. When the account sent another transaction meanwhile, the wallet builds the transaction again and shows the new review. |

## Waiting for later releases

- **The desktop keystore preset** waits for the SDK's native plugin: keystores are written today through its WebAssembly entry with the web preset. The wallet does not design a vault of its own.
- **Passwords for other wallets.** Changing a password, and a password for wallets imported or added from the wallet page or the Accounts page, come in later releases; those wallets ask for their phrase to sign.
- **Message signing and website sign-in** have no screen: the desktop receives no website's requests. `src/messages.ts` signs messages only as text and a sign-in only after its checks, for the browser wallet to copy and for the devnet test.
- **Reliability, Maximum Rewards and Support Newcomers** need an indexer's windowed production, measured payouts and declarations for their full criteria. On a young devnet they top up from Diversity, and the review says so.
- **Names, swaps, time locks, key rotation, multisig, other assets, finality and migrations** have no screens yet. Each appears once the network offers its capability.
- **Second keys.** The wallet does not register one, and it refuses to sign for an account that has one.
- **Planned sidebar features** show only in Dev mode, disabled, until they have pages: Multisig, Staking, Peers and Notifications. Staking, like Send, Receive and Accounts, also needs a wallet from a recovery phrase.
- **Stalled** means that no new block arrived for three block times while the node still answers. The protocol's own stall, on missing finality, waits for a devnet with finality.

The native HTTP permission reaches only the local devnet relay, `http://127.0.0.1:6003/api`. Another relay, such as a hosted devnet endpoint, is added to the permission in `src-tauri/capabilities/main.json` and to the accepted network settings in `src/network.ts`, `src/storage.ts` and `src-tauri/src/lib.rs`. The native opener permission opens only the address `https://iceroot.com/`, in the default browser. The WebAssembly content security policy needs a check on the oldest supported macOS WebKit before a native release.

[Back to the desktop wallet](../README.md)
