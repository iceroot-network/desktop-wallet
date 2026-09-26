## Protocol

This section lists the IceRoot Network rules the wallet relies on. Heartwood Core is the node software. Where a rule is fixed but its exact byte encoding, identifier or endpoint is not given here, that detail will be published in the Heartwood Core specification; the wallet takes such details from that specification and from the node, not from constants in this document.

### Network and token

- IceRoot will run a public testnet and a mainnet. The app's Mainnet and Testnet choices refer to these two networks.
- ROOT is the native token. It has 18 decimals: 1 ROOT is 10^18 base units.
- Every amount is an unsigned 128-bit integer of base units, on the wire, in state and in the API. Amounts do not fit a JavaScript `number`; handle them as integers (for example `bigint`). The JSON representation will be published in the Heartwood Core specification.
- An account is identified by its address. It holds one balance per AssetID and one sequential nonce shared across all assets.
- ROOT has a reserved AssetID, and an API request with no `assetId` means ROOT. The reserved value will be published in the Heartwood Core specification.

### Keys, signatures and addresses

- **Recovery phrase.** Keys come from a 24-word BIP39 mnemonic with hardened-only derivation. The ML-DSA key comes from a SLIP-0010-style seed derivation. Phrases shorter than 18 words are refused; FIPS 204 needs a seed of at least 192 bits. The derivation path and the seed-to-key encoding will be published in the Heartwood Core specification.
- **Own recovery phrase.** The IceRoot wallet has its own recovery phrase and never shares a key store or a process with another chain's wallet.
- **Signature scheme.** Every signature is ML-DSA-65 (FIPS 204); no classical scheme is accepted. The signature-scheme identifier lets a later network upgrade add another scheme. Public key: 1,952 bytes. Signature: 3,309 bytes. Every signature carries a signature-scheme identifier and length-prefixed witness bytes.
- **Address.** An address is a 32-byte hash of the account's public key, written in Bech32m with a readable IceRoot prefix, for example `ice1...`. It is about 62 characters of lowercase letters and digits. The 6-character checksum detects every error that touches up to 4 characters and can locate it. The exact prefix and hash input will be published in the Heartwood Core specification.

### Nonce and key carriage

- A transaction names its sender by address and carries the sender's next nonce. One nonce sequence covers every asset the account holds.
- The public key travels only on the account's first transaction and on the key-rotation transaction (`KEY_ROTATE`), which carries the new key once. Other transactions carry signatures only.
- A signer reads the nonce, the fee inputs, whether its key is already on chain and the format version from the node. It never infers them offline.

### Signing domains and network separation

- Every signed message is `tag ‖ chain_id ‖ genesis_hash ‖ H(unsigned bytes)`. The chain id and genesis hash bind a signature to one network, so a signature made for the testnet is not valid on mainnet and no IceRoot signature can be replayed on another chain. The tag binds it to one purpose; off-chain messages use their own tags.
- All signatures on a transaction (main key, second key, multisig keys) sign the same message, in any order. No signature signs over another.
- Structures write integers little-endian and hash with SHA-256, each kind of hash with its own short domain tag. The transaction id is a domain-tagged SHA-256 hash of the unsigned bytes, so signatures do not change it.
- The tag values, chain ids and byte encodings will be published in the Heartwood Core specification.

### Transactions and fees

A transaction carries the sender address, nonce, fee (in ROOT), an optional memo, the operation's fields, and the witness: the scheme identifier and the signatures, plus the public key when it travels. The byte encoding and the operation identifiers will be published in the Heartwood Core specification.

| Operation | Rule |
| --- | --- |
| Transfer | One AssetID per transaction, 1 to 256 recipients, one memo |
| Vote | Assigns the sender's ROOT vote weight to validators |
| Validator registration | 75 ROOT surcharge; registers the validator's keys |
| Validator resignation, and its revoke | |
| Second-key registration | Permanent; rotatable with `KEY_ROTATE` |
| `KEY_ROTATE` | Signed by the current key; the new key proves possession |
| `MULTISIG_REGISTER` | Converts an existing account to M-of-N |
| Burn | `BURN(asset, amount)` destroys the sender's own units |

- **Memo.** At most 255 bytes of UTF-8, signed, and part of the transaction id. Non-canonical UTF-8 is rejected. One memo per transaction; there are no per-recipient tags.
- **Transfers.** One AssetID per transaction; there are no mixed-asset transfers. Any asset can be sent to any address.
- **Fees are always paid in ROOT**, whatever asset moves. A holder with no ROOT cannot move assets until they obtain some.
- **Fee rule.** The minimum fee is size-based plus a per-operation surcharge: `minimum fee = (addonBytes[type] + round(size / 2)) × minFee`. How this fee prices ML-DSA signatures and public keys, and so the fee of a typical transfer, will be published in the Heartwood Core specification. `minFee` and `addonBytes` are network parameters that the wallet reads from the node instead of hard-coding them.
- **Burn fees.** Burning ROOT has a zero fee and a minimum of 0.02 ROOT. Burning any other asset pays the ordinary ROOT fee and has no minimum.

### Second key, native multisig and key rotation

- **Second key.** An account may register a permanent second key. From then on every transaction from it needs both signatures, 2 × 3,309 = 6,618 bytes of signatures.
- **Native multisig.** `MULTISIG_REGISTER` converts an existing account into an M-of-N multisig account. No address is ever derived from several parties' keys. It supports at least 3-of-5; a 3-of-5 transaction carries 3 × 3,309 = 9,927 bytes of signatures. The maximum number of keys will be published in the Heartwood Core specification.
- **Key rotation.** `KEY_ROTATE` is signed by the current key and carries a proof of possession by the new key. The address stays the same. It also rotates the second key. There is no recovery key.

### Voting and validators

- The network has 53 validator seats. Seats go to the validators with the most vote weight.
- Any account votes with its ROOT balance. Vote weight is the voter's liquid ROOT balance: nothing is locked or bonded, and only ROOT carries vote weight. Every change to the voter's ROOT balance updates its vote weight.
- A vote splits the voter's weight across one or more validators in integer basis points that sum to 10,000. Its contents are at most 1,024 bytes and are ordered bytewise. A vote identical to the current one, or an empty vote from an account that votes for no one, is rejected.
- Votes and resignation revokes enter a node's transaction pool only for validators currently attested online; otherwise the node answers `ERR_OFFLINE`.
- **Validator registration** pays a 75 ROOT surcharge on top of the size-based fee. It registers the validator's consensus, node and migration attestation keys, each with proof of possession. The account key holds the validator's funds, is never on a server, and may register a second key. The consensus key signs blocks and online attestations, never transactions. The registration fields will be published in the Heartwood Core specification.
- A validator can resign, and a resignation can be revoked.

### Native assets

- **AssetID is identity.** A ticker or name is metadata and need not be unique. Asset identity never comes from a ticker or a name.
- A native asset's AssetID is a 32-byte hash `H(tag ‖ chain id / genesis hash ‖ creator address ‖ creator nonce)`. Every node derives the same id with no randomness and no registry. A migrated-in asset's AssetID is `H(tag ‖ source network ‖ source asset)` with its own tag.
- `ASSET_CREATE` creates a fixed-supply asset and credits the whole supply to the creator, who distributes it with ordinary transfers.
- Consensus stores only these fields:

| Field | Rule | Changes |
| --- | --- | --- |
| Name | 1 to 32 bytes, text without control characters | Never |
| Symbol | 1 to 12 characters from A to Z and 0 to 9 | Never |
| Decimals | 0 to 18, set at creation | Never |
| Metadata URI | At most 256 bytes, `https://` or `ipfs://` | Only together with the content hash, by the asset authority |
| Content hash | 32 bytes, SHA-256 of the hosted metadata document | Only together with the URI |

- Website, description, logo and contact live in the hosted metadata document that the URI locates and the hash commits to.
- **Wallet display.** Ledger facts (balance, AssetID, name, symbol, decimals, origin, supply policy and counters, authorities and capabilities) come from the node API. Issuer claims (logo, website, description) are fetched from the metadata URI, shown only if the document's hash matches the on-chain hash, and labelled as provided by the issuer. Lifecycle and migration status are shown too. The full view sits behind a "show more" or "asset details" button.
- **Unknown assets.** The wallet shows ROOT and the assets the user added or recognizes. Everything else sits in a collapsed "unknown assets" list with a warning. A "hide unknown assets" switch hides it for free; the burn option destroys units for the ordinary burn fee.
- **Verified assets.** IceRoot publishes a curated list of AssetIDs it has checked, and the wallet shows a verified badge for them. Others may publish competing lists that users can add. The list ships with each wallet release and is updated from `iceroot.com` over HTTPS; users can change or add list feeds.

### Blocks, finality and migrations

- Blocks are produced in 8-second slots. A round is 53 slots (424 seconds), one slot per seated validator. A missed slot stays empty.
- Every block header carries two signed finality fields, `maxHeightPreviouslyForged` and `maxHeightPrevoted`. Forging a block counts as an implied prevote and precommit for earlier blocks, and a block with 36 implied precommits (of 53 validators) is final. A block becomes final about 71 to 108 blocks after it is produced (about 9.5 to 14.4 minutes). A finalized block is never reverted.
- In the API every block and transaction carries `finalized`, `/node/status` shows `finalizedHeight`, and `confirmations` is tip − height + 1. The wallet shows "final" or "not final yet (about N minutes)".
- After 4 rounds (about 28 minutes) without new finality, the API reports "stalled" and wallets can warn; blocks and transactions continue. After 24 rounds (about 2.8 hours) without new finality, blocks carry no user transactions until finality resumes.
- Assets can migrate in from other chains. A migration delivers the migrated asset only, never ROOT. The link between a source address and an IceRoot account is public and permanent, so the wallet warns the user and uses one fresh account per migration.

[Back to the desktop wallet](../README.md)
