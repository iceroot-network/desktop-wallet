# Wallet capabilities

## Full wallet and this preview

The full IceRoot wallet provides the features below, following the rules in [Protocol](protocol.md#protocol). This preview build provides none of the chain-facing ones yet: it creates no keys, signs no transaction, and connects to no node. The interface marks chain-dependent screens as previews.

| Capability | Full IceRoot wallet | This preview build |
| --- | --- | --- |
| Recovery phrase and keys | Creates a 24-word IceRoot recovery phrase or imports an 18-, 21- or 24-word one, and derives ML-DSA-65 keys. Its key store is never shared with another chain's wallet | No keys. **Create wallet** saves a local name only; **Import** is a placeholder |
| Receive address | Shows the account's Bech32m address | No address is derived and no QR code is shown; watch references are unvalidated strings |
| Balances and history | Per-asset balances and history from the node API | Not connected; the demo profile reads a local JSON fixture |
| Transfers | Signs and broadcasts a transfer of one asset to 1 to 256 recipients, with an optional memo and a fee in ROOT | Drafts transfers through Details, Review and Result; nothing is signed or sent |
| Voting | Signs votes that split the account's ROOT vote weight across 20 to 53 validators, at most 5% to each, with automatic filling (Diversity, Reliability, Maximum Rewards, Support Newcomers or Manual), a review of every pick before signing, and each validator's sharing score | Demo only, against a sample validator directory; a demo vote names 20 to 53 validators and splits evenly |
| Validator registration and resignation | Registration with the 250 ROOT surcharge; temporary or permanent resignation, and the revoke of a temporary one | Not provided |
| Names, swaps and time locks | Sends to names, always showing the address next to the name; hash time-locked swap flows; claims time-locked entries | Not provided |
| Second key, key rotation, native multisig | Registers a second key, rotates keys while keeping the address, converts an account to M-of-N | Not provided |
| Burn | A burn option for any asset | Not provided |
| Asset details | Ledger facts from the node; issuer claims shown only when their hash matches the chain; verified badges; unknown assets collapsed with a warning and a **hide unknown assets** switch | Demo shows three sample assets |
| Finality | Shows "final" or "not final yet (about N minutes)" for every block and transaction | Not shown |
| Migrations | Shows migration records, warns that migration links are public and permanent, and uses a fresh account per migration | Demo shows one sample migration entry |
| Networks | Mainnet and the public testnet, each with its own signing domain | The selector is a saved preference; nothing connects |

[Back to the desktop wallet](../README.md)
