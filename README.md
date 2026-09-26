# IceRoot Wallet Preview

A Tauri desktop app that previews the IceRoot wallet experience. Its colors and typography follow the IceRoot website and explorer visual system. One visual system gives every page, profile screen, and step flow the same spacing, controls, typography, and restrained IceRoot accents.

This is a preview build. It holds no keys, signs nothing, and connects to no node. The [Protocol](#protocol) section below describes the IceRoot rules the full wallet is built on.

## Run locally

The desktop build targets macOS 11 or later. From this directory:

```sh
npm ci
npm run tauri dev
```

For a browser-only UI preview, run `npm run dev` and open `http://127.0.0.1:5173`. To check the frontend production build, run `npm run build`. The browser preview stores metadata in localStorage; the Tauri app stores it in its local app data directory.

## What works now

| Feature | Status |
| --- | --- |
| Desktop navigation, IceRoot theme, and local fonts | Implemented |
| Profile chooser before wallet screens, plus create, rename, and remove profile | Implemented; profiles are local app identities, not on-chain accounts |
| Per-profile wallet list, contacts, network, currency, and privacy preferences | Implemented; one profile's metadata is kept separate from another's |
| Mainnet/Testnet selector in profile setup, sidebar, and Settings | Implemented as an unconnected view preference |
| Light and dark appearance | Dark by default; cooler gray-blue light surfaces and clearer card borders |
| Profile avatars and backgrounds | 24 IceRoot portraits and 12 subtle backgrounds; chosen at creation or in Settings |
| Collapsing step flows | Send, voting, wallet setup, contacts, profile creation, appearance and data actions use pages instead of dialogs |
| Populated demo profile | Sample balances, assets, transactions, contacts and validators loaded from `public/mock-test-api.json` |
| Create and rename wallet previews | Implemented; preview wallets have no keys or spendable address |
| Save and remove watch references | Implemented; address strings are not validated |
| Add, edit, search, copy, and remove contacts | Implemented as local metadata |
| Draft single and multiple-recipient transfers | Details, review and result pages; isolated demo confirms or fails locally; nothing is signed or sent |
| Privacy mode, currency preference, metadata export and reset | Implemented locally |
| Native app metadata persistence | Implemented through Tauri commands; no seed or private key fields |

## Full wallet and this preview

The full IceRoot wallet provides the features below, following the rules in [Protocol](#protocol). This preview build provides none of the chain-facing ones yet: it creates no keys, signs no transaction, and connects to no node. The interface marks chain-dependent screens as previews.

| Capability | Full IceRoot wallet | This preview build |
| --- | --- | --- |
| Recovery phrase and keys | Creates or imports a 24-word IceRoot recovery phrase and derives ML-DSA-65 keys. Its key store is never shared with another chain's wallet | No keys. **Create wallet** saves a local name only; **Import** is a placeholder |
| Receive address | Shows the account's Bech32m address | No address is derived and no QR code is shown; watch references are unvalidated strings |
| Balances and history | Per-asset balances and history from the node API | Not connected; the demo profile reads a local JSON fixture |
| Transfers | Signs and broadcasts a transfer of one asset to 1 to 256 recipients, with an optional memo and a fee in ROOT | Drafts transfers through Details, Review and Result; nothing is signed or sent |
| Voting | Signs votes that assign the account's ROOT vote weight to validators | Demo only, against a sample validator directory |
| Validator registration and resignation | Registration with the 75 ROOT surcharge; resignation and its revoke | Not provided |
| Second key, key rotation, native multisig | Registers a second key, rotates keys while keeping the address, converts an account to M-of-N | Not provided |
| Burn | A burn option for any asset | Not provided |
| Asset details | Ledger facts from the node; issuer claims shown only when their hash matches the chain; verified badges; unknown assets collapsed with a warning and a **hide unknown assets** switch | Demo shows three sample assets |
| Finality | Shows "final" or "not final yet (about N minutes)" for every block and transaction | Not shown |
| Migrations | Shows migration records, warns that migration links are public and permanent, and uses a fresh account per migration | Demo shows one sample migration entry |
| Networks | Mainnet and the public testnet, each with its own signing domain | The selector is a saved preference; nothing connects |

## Explore the demo

Choose **Explore demo** at the profile chooser. The fixture contains three wallets, three assets, sixteen transactions, eight validators and three contacts. Its balances reconcile against opening balances and confirmed transactions. Pending and failed examples do not change balances.

Transfers run through Details → Review → Result. Confirmation updates sample balances and adds activity; insufficient funds produces a separate failed result with no deducted fee. The demo fee is 0.1 ROOT per recipient; votes and unvotes use a 1 ROOT sample fee. These are UI fixture values, not protocol fees (see [Fees](#transactions-and-fees)). Transfers between sample wallets update both sides. Voting updates the selected validator and transaction history. Everything lives in memory; reopening the demo reloads its JSON. Real profiles are never seeded or overwritten by demo data.

## Profiles and appearance

Creation has four visible steps: Profile → Appearance → Network → Review. Completed pages collapse to the left, with a summary and a way back. At narrow widths the same steps become a compact progress row. Forms retain their values when returning; reduced motion removes transitions.

Appearance offers 24 locally bundled IceRoot portraits and twelve backgrounds: Roots (default), Glacier, Contours, Stars, Crystal, Plain, Aurora, Icefall, Frost, Tides, Orbit and Halo. Settings → Appearance → Customize changes either choice. Profile choices persist through the same validated Tauri metadata path. A profile saved without these choices shows its initials and the Roots background, and loading it does not change its saved file. Background motion is optional and off by default, with a per-profile toggle during creation and in Settings → Appearance. Each illustrated background has its own gentle animation; Plain stays still. The preview responds immediately, Cancel restores the saved choice, and reduced-motion preferences suppress ambient movement. Motion also pauses while the app is hidden.

The portraits are minimal cartoon avatars with navy jackets, cyan trim and root embroidery, stored as optimized 384px PNGs in `public/avatars/`. The background artwork is code-native SVG in `src/Background.tsx` and `src/ExtraBackgrounds.tsx`.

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

## Preview limits and local data

**Do not enter a real recovery phrase or private key into this preview.** None is needed or accepted. Saved watch references and contacts are unencrypted local metadata and should not be treated as verified IceRoot addresses. Export all metadata includes every profile and can contain those address strings and contact notes. Clear all data removes every profile from this app after confirmation.

The Mainnet and Testnet choices do not connect to a node. Every app launch begins at the profile chooser before any wallets are shown. A new profile starts with an empty wallet list and contacts. Network selection belongs to the chosen profile, and can be changed later in Settings. Dark is the starting appearance; a later Light or Dark choice is saved for the whole app.

## Design

The palette extends IceRoot's polar-night and glacier colors: a `#07121B` canvas, `#0E202C` dark surfaces, and `#8ADFF2` accents. Light appearance uses `#E7EFF2` surfaces, `#F1F5F6` cards, `#DCE7EB` recessed areas, and `#107F9D` accents. Theme tokens are defined once in `src/styles.css`; component rules share those tokens rather than separate stacks of light/dark overrides. The landscape, asset, and participation illustrations in `src/Illustrations.tsx` are decorative SVGs with accessible descriptions and no visible explanatory captions. They never represent live balances, blocks, validators, or transactions. The profile screens use the horizontal IceRoot wordmark and the IceRoot symbol from `public/brand/`. The sidebar and app icon use the angular ice-and-roots symbol; regenerate native icons with `python3 brand/generate-icons.py` after changing that artwork. Regeneration requires ImageMagick and macOS `iconutil`. Hanken Grotesk and Geist Mono are bundled locally for offline use. Their license texts are packaged under `public/licenses/`.
