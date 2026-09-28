# Wallet capabilities

## Planned wallet and this preview

The full IceRoot wallet is planned to provide the features below, following the rules in [Protocol](protocol.md#protocol). The full-wallet column describes requirements, not shipped capabilities. This preview creates no keys, signs no transaction, and connects to no node. Heartwood Core, the production Rust node, is in development; a reference devnet runs, but the public testnet has not launched and mainnet is not live.

| Capability | Planned full IceRoot wallet | This preview build |
| --- | --- | --- |
| Recovery phrase and keys | Creates a 24-word IceRoot recovery phrase or imports an 18-, 21- or 24-word one, and derives ML-DSA-65 keys. Its key store is never shared with another chain's wallet | No keys. **Create preview** saves a local name only; **Import** is a placeholder |
| Receive address | Shows the account's Bech32m address | No address is derived and no QR code is shown; watch references are unvalidated strings |
| Balances and history | Per-asset balances and history from the node API | Not connected; the demo profile reads a local JSON fixture |
| Transfers | Signs and broadcasts a transfer of one asset to 1 to 256 recipients, with an optional memo and a fee in ROOT | Drafts transfers through Details, Review and Result; nothing is signed or sent |
| Voting | Signs votes that split the account's ROOT vote weight across 20 to 53 validators, at most 5% to each, with automatic filling (Diversity, Reliability, Maximum Rewards, Support Newcomers or Manual), a review of every pick before signing, and each validator's sharing score | Demo only, against a sample validator directory; a demo vote names 20 to 53 validators and splits evenly |
| Validator registration and resignation | Registration with the 250 ROOT surcharge; temporary or permanent resignation, and the revoke of a temporary one | Not provided |
| Names, swaps and time locks | Sends to names, always showing the address next to the name with its age and transfer history, and warns about unverified or changed names; hash time-locked swap flows; claims time-locked entries | Not provided |
| Second key, key rotation, native multisig | Registers a second key, rotates keys while keeping the address, converts an account to M-of-N, and creates and approves multisig payments with no command line | Not provided |
| Burn | A burn option for any asset | Not provided |
| Asset details | Ledger facts from the node; issuer claims shown only when their hash matches the chain; verified badges; unknown assets collapsed with a warning and a **hide unknown assets** switch | Demo shows three sample assets |
| Finality | Shows "final" or "not final yet (about N minutes)" for every block and transaction | Not shown |
| Migrations | Shows source and destination class and cut-off; warns before exits or swaps involving a classical chain past its cut-off; warns that migration links are public and permanent, and uses a fresh account per migration | Demo shows one fictional migration entry; no migration or cut-off checks |
| Networks | Mainnet and the public testnet, each with its own signing domain | The selector is a saved preference; nothing connects |

Automatic vote modes, reward-sharing scores and owed-versus-received displays are planned. The demo offers manual selection with an even split only. Validator reward sharing is measured outside consensus and is never guaranteed or enforced by the protocol.

[Back to the desktop wallet](../README.md)
