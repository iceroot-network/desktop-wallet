## Protocol

This section lists the specified IceRoot Network rules the planned full wallet relies on. It describes the future IceRoot network, not the current devnet. The wallet reads the connected network's rules through the SDK. Heartwood Core, the production Rust node, is in development. A reference devnet runs; the public testnet has not launched and mainnet is not live. Where a rule is fixed but its exact byte encoding, identifier or endpoint is not given here, that detail will be published in the Heartwood Core specification; the wallet takes such details from that specification and from the node, not from constants in this document.

### Network and token

- IceRoot plans a public testnet and a mainnet. Mainnet and Testnet remain unavailable in this release; the wallet connects to a devnet.
- ROOT is the native token. It has 18 decimals: 1 ROOT is 10^18 base units.
- Every amount is an unsigned 128-bit integer of base units, on the wire, in state and in the API. Amounts do not fit a JavaScript `number`; handle them as integers (for example `bigint`). The JSON representation will be published in the Heartwood Core specification.
- An account is identified by its address. It holds one balance per AssetID and one sequential nonce shared across all assets.
- ROOT has a reserved AssetID, and an API request with no `assetId` means ROOT. The reserved value will be published in the Heartwood Core specification.

### Keys, signatures and addresses

- **Recovery phrase.** The planned wallet generates 24-word BIP39 recovery phrases and accepts 18-, 21- and 24-word phrases on import. Keys use hardened-only derivation. The ML-DSA key comes from a SLIP-0010-style seed derivation. Phrases shorter than 18 words are refused; FIPS 204 needs a seed of at least 192 bits. The derivation path and the seed-to-key encoding will be published in the Heartwood Core specification.
- **Own recovery phrase.** The IceRoot wallet has its own recovery phrase and never shares a key store or a process with another chain's wallet.
- **Signature scheme.** Every signature is ML-DSA-65 (FIPS 204); no classical scheme is accepted. The signature-scheme identifier lets a later network upgrade add another scheme. Public key: 1,952 bytes. Signature: 3,309 bytes. Every signature carries a signature-scheme identifier and length-prefixed witness bytes.
- **Address.** An address is a 32-byte hash of the account's public key, written in Bech32m with the prefix `ice` on mainnet and `tice` on the public testnet, so addresses read `ice1...` and `tice1...`. A mainnet address is about 62 characters of lowercase letters and digits. The 6-character checksum detects every error that touches up to 4 characters and can locate it. The hash input will be published in the Heartwood Core specification.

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
| Vote | Splits the sender's ROOT vote weight across 20 to 53 validators, at most 5% to each, or withdraws the sender's vote; a validator account cannot vote |
| Validator registration | 250 ROOT surcharge; registers the validator's name and keys; refused while the sender has an active vote |
| Validator resignation, and its revoke | Temporary or permanent; only a temporary resignation can be revoked |
| `SHARE_DECLARE` | Records a validator's reward-sharing terms; 25 ROOT surcharge; moves no funds |
| `NAME_REGISTER`, `NAME_CLAIM` | Gives an account its one name, or moves a name to a fresh account; 125 ROOT surcharge each |
| Second-key registration | Permanent; rotatable with `KEY_ROTATE` |
| `KEY_ROTATE` | Signed by the current key; the new key proves possession |
| `MULTISIG_REGISTER` | Converts an existing account to M-of-N |
| Burn | `BURN(asset, amount)` destroys the sender's own units |
| `ASSET_CREATE` | Creates a native asset and credits its whole, fixed supply to the creator |
| Atomic swap | Exchanges two assets between a maker, who signed an offer, and a taker, who submits it and pays the fee; all or nothing, with no partial fills |
| Lock, claim, refund | A hash time-locked transfer; the expiry height lies at least 900 blocks (about 2 hours) above the lock's block |
| Time-locked transfer, claim | Places units in non-revocable entries, each claimable by its recipient after its unlock time |

An atomic swap offer is bound to the maker's current nonce and an expiry height. Any later transaction by the maker cancels open offers. Matching and order books stay off-chain; the protocol provides no order book or liquidity pool.

Time-locked entries use slot times, eight seconds per slot from genesis, so missed slots do not shift their calendar schedule. Nothing unlocks automatically: after the unlock time, anyone may submit an entry's claim, the units always go to the entry's recipient, and the submitter pays the fee in ROOT. Until claimed, locked units remain in escrow and carry no vote weight. No one can revoke an entry.

- **Memo.** At most 255 bytes of UTF-8, signed, and part of the transaction id. Non-canonical UTF-8 is rejected. One memo per transaction; there are no per-recipient tags.
- **Transfers.** One AssetID per transaction; there are no mixed-asset transfers. Any asset can be sent to any address.
- **Fees are always paid in ROOT**, whatever asset moves. A holder with no ROOT cannot move assets until they obtain some.
- **Fee rule.** The minimum fee is size-based plus a per-operation surcharge: `minimum fee = (addonBytes[type] + ceil(size / 2)) × minFee`, where `size` is the transaction's size in bytes. How this fee prices ML-DSA signatures and public keys, and so the fee of a typical transfer, will be published in the Heartwood Core specification. `minFee` and `addonBytes` are network parameters that the wallet reads from the node instead of hard-coding them.
- **Burn fees.** Burning ROOT has a zero fee and a minimum of 0.02 ROOT. Burning any other asset pays the ordinary ROOT fee and has no minimum.
- **Fee split.** Every fee, surcharges included, is divided the same way: 90% is burned and the rest goes to the forging validator.
- **Block reward split.** The forging validator receives 90% of the block reward, the Development Fund 5% and the Ecosystem Fund 5%. The node and its API call the two fund payments `donations`. The funds receive nothing from fees.

### Second key, native multisig and key rotation

- **Second key.** An account may register a permanent second key. From then on every transaction from it needs both signatures, 2 × 3,309 = 6,618 bytes of signatures.
- **Native multisig.** `MULTISIG_REGISTER` converts an existing account into an M-of-N multisig account. No address is ever derived from several parties' keys. It supports at least 3-of-5; a 3-of-5 transaction carries 3 × 3,309 = 9,927 bytes of signatures. The maximum number of keys will be published in the Heartwood Core specification.
- **Key rotation.** `KEY_ROTATE` is signed by the current key and carries a proof of possession by the new key. The address stays the same. It also rotates the second key. There is no recovery key.

### Voting and validators

- The network has 53 validator seats. Seats go to the validators with the most vote weight, but the set is checked only every 24 rounds, one seat per change, so between changes a validator's seat and its rank by vote weight can differ. A seated validator below rank 53 is paid by its rank among the seated 53.
- Any account except a validator account votes with its ROOT balance. Vote weight is the voter's liquid ROOT balance: nothing is locked or bonded, and only ROOT carries vote weight. Every change to the voter's ROOT balance updates its vote weight. ROOT held in a hash time-locked transfer or a time-locked entry carries no vote weight.
- At each round's snapshot, an account whose liquid ROOT balance exceeds 5% of ROOT's supply carries no vote weight for that round. Its vote stays recorded and counts again from the first snapshot at which its balance no longer exceeds that threshold.
- A vote names at most 53 validators and splits the voter's weight among them in integer basis points that sum to 10,000, with at most 500 basis points (5%) for any one validator, so a vote that names validators names at least 20. An empty vote withdraws the current vote. Its contents are at most 1,280 bytes and are ordered bytewise. A vote identical to the current one, or an empty vote from an account that votes for no one, is rejected.
- Because a vote names at least 20 validators, the wallet can fill one automatically: **Diversity** (recommended) spreads it across different declared operators, hosting providers, regions and rank bands; **Reliability** favours a strong recent record from chain data over a rolling 30-day window, with at least 7 days of seated history; **Maximum Rewards** favours the highest measured payouts per unit of vote weight, capped per operator, and past payouts are not a promise; **Support Newcomers** favours healthy validators near or below the cutoff; **Manual** leaves every choice to the holder. Each mode samples its picks from its eligible pool for each account, uses the shared open-source scoring library, and shows why each validator was picked. The holder reviews and signs every vote; no mode changes a vote by itself.
- Votes and resignation revokes enter a node's transaction pool only for validators currently attested online; otherwise the node answers `ERR_OFFLINE`.
- **Validator registration** pays a 250 ROOT surcharge on top of the size-based fee. It records the validator's name and registers its consensus, node and migration attestation keys, each with proof of possession. It is refused while the account has an active vote. From then on the validator account cannot vote and its balance carries no vote weight; a permanent resignation makes it an ordinary account again. The account key holds the validator's funds, is never on a server, and may register a second key. The consensus key signs blocks and online attestations, never transactions. The registration fields will be published in the Heartwood Core specification.
- A validator can resign temporarily or permanently. Only a temporary resignation can be revoked. A resignation that would leave fewer than 53 validators that have not resigned is refused.
- A validator declares what it shares with its voters in a `SHARE_DECLARE` transaction, which pays a 25 ROOT surcharge. Consensus stores the terms and pays nothing. The planned wallet shows each validator's sharing score, the share of its vote weight that comes from addresses its validator account funded directly, and each voter's owed-versus-received amounts, with missed-payout warnings. Sharing is measured outside consensus, never enforced or guaranteed.

### Names

- An account can hold one name, and validators and other accounts share one namespace. A name is 1 to 20 lowercase letters from a to z, with no digits, capitals or symbols. Names that contain `iceroot` or `heartwood`, reserved names and names with a banned word are refused.
- `NAME_REGISTER` gives the sending account its name for a 125 ROOT surcharge. A name has no renewal and no expiry. It moves only to a fresh account, which submits the holder's signed authorization in `NAME_CLAIM` as its first transaction and pays 125 ROOT. The name of an account that is or ever was a validator never moves.
- The recipient field accepts upper- or lowercase ASCII letters. The wallet sends the lowercase name to the configured relay’s `/name` route. Check the full address shown on the form and at review. A registered name alone cannot prove someone’s identity.
- A change of holder requires a new confirmation. The final check can stop signing but cannot replace a destination in a reviewed draft. The transaction uses the confirmed address, including on a retry.
- Activity uses `/account/details` to show the current names of addresses in view. A name can have changed hands since a transaction was recorded. Use the address to identify the account.
- Planned display protections include verified labels, look-alike flags, a warning before sending to an unverified name, a display blocklist and reporting. Local profile and contact names in this preview are not registered account names.

### Native assets

- **AssetID is identity.** A ticker or name is metadata and need not be unique. Asset identity never comes from a ticker or a name.
- A native asset's AssetID is a 32-byte hash `H(tag ‖ chain id / genesis hash ‖ creator address ‖ creator nonce)`. Every node derives the same id with no randomness and no registry. A migrated-in asset's AssetID is `H(tag ‖ source network ‖ source asset)` with its own tag.
- `ASSET_CREATE` creates a fixed-supply asset and credits the whole supply to the creator, who distributes it with ordinary transfers. No operation creates further units of any asset: there is no minting.
- Consensus stores only these fields:

| Field | Rule | Changes |
| --- | --- | --- |
| Name | 1 to 32 bytes, text without control characters | Never |
| Symbol | 1 to 12 characters from A to Z and 0 to 9 | Never |
| Decimals | 0 to 18, set at creation | Never |
| Metadata URI | At most 256 bytes, `https://` or `ipfs://` | Only together with the content hash, by the asset authority |
| Content hash | 32 bytes, SHA-256 of the hosted metadata document | Only together with the URI |

- Website, description, logo and contact live in the hosted metadata document that the URI locates and the hash commits to.
- **Wallet display.** Ledger facts (balance, AssetID, name, symbol, decimals, origin, supply counters, authorities, lifecycle and migration status) come from the node API. Every native asset is shown as fixed supply. Issuer claims (logo, website, description) are fetched from the metadata URI, shown only if the document's hash matches the on-chain hash, and labelled as provided by the issuer. The full view sits behind a "show more" or "asset details" button.
- **Unknown assets.** The wallet shows ROOT and the assets the user added or recognizes. Everything else sits in a collapsed "unknown assets" list with a warning. A "hide unknown assets" switch hides it for free; the burn option destroys units for the ordinary ROOT fee.
- **Verified assets.** IceRoot publishes a curated list of AssetIDs it has checked, and the wallet shows a verified badge for them. Others may publish competing lists that users can add. The list ships with each wallet release and is updated from `iceroot.com` over HTTPS; users can change or add list feeds.

### Blocks, finality and migrations

- Blocks are produced in 8-second slots. A round is 53 slots (424 seconds), one slot per seated validator. A missed slot stays empty.
- Every block header carries two signed finality fields, `maxHeightPreviouslyForged` and `maxHeightPrevoted`. Forging a block counts as an implied prevote and precommit for earlier blocks, and a block with 36 implied precommits (of 53 validators) is final. A block becomes final at least 71 blocks (568 seconds) after it is produced; with all validators online and no missed slots, typically about 71 to 108 blocks (about 9.5 to 14.4 minutes). A finalized block is never reverted.
- In the API every block and transaction carries `finalized`, `/node/status` shows `finalizedHeight`, and `confirmations` is tip − height + 1. The wallet shows "final" or "not final yet (about N minutes)".
- After 4 rounds (about 28 minutes) without new finality, the API reports "stalled" and wallets can warn; blocks and transactions continue. After 24 rounds (about 2.8 hours) without new finality, blocks carry no user transactions except the claims and refunds of hash time-locked transfers, until finality resumes.
- Assets can migrate in from other chains. A migration delivers the migrated asset only, never ROOT, and the holder pays nothing to receive it. The link between a source address and an IceRoot account is public and permanent, so the wallet warns the user and uses one fresh account per migration.

### Source networks and cut-offs

A registered source network is post-quantum only when both its ownership signatures and its finality are post-quantum; all other source networks are classical. Ethereum (ERC-20 tokens) is the only source network planned for launch, and it is classical.

Each classical source has a cut-off recorded in consensus state as an IceRoot height and matching source block. The validator quorum sets it at registration, before certifying any lists, and can move it earlier, never later. Ethereum's first cut-off value has not been set yet; it is fixed before mainnet. Post-quantum sources have no cut-off.

After a classical source's cut-off, consensus refuses new external asset registrations from it, event lists whose source range reaches past the cut-off block, any snapshot list whatever its snapshot block, and late bindings. Late-binding deadlines must be at or below the cut-off. Lists certified before the cut-off stay creditable indefinitely. An event list whose whole range lies at or before the cut-off block can still be certified afterwards, because each of its burns named its IceRoot account in a transaction the source chain finalized before the cut-off.

The planned wallet shows each source and destination's class and cut-off. It warns before an exit to a classical destination past its cut-off or a hash time-locked swap with a classical chain past its cut-off. Consensus does not block these exits or swaps. A cross-chain swap is only as secure as the other chain, and it gives one party a free option: that party can let the swap lapse while the other party's units stay locked until expiry. The planned wallet enforces the ordering of the two locks' expiry times and chooses locks longer than IceRoot's 900-block minimum for swaps with other chains.

[Back to the desktop wallet](../README.md)
