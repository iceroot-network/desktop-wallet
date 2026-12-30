// The transactions of the asset group, the locks, swaps and the key operations, as requests for the shared session
// (`DraftRequest`, with what the page checks before signing: `GuardedRequest`): each one asks the plugin to build the draft from what the holder typed, and checks the preview the
// plugin wrote from the unsigned bytes against that same form before anything is shown to be signed. The plugin owns every
// key, signature and byte; this file only words the review and compares. No validator operation is here, by rule: they
// stay on the desktop wallet.

import { lookAlikeWarning, valueText } from './shared/wallet-ops/assetText';
import { safe } from './shared/wallet-ops/copy';
import { PqError } from './shared/wallet-ops/errors';
import { assetUnits, exactAmount } from './shared/wallet-ops/pqOperations';
import type { OperationReview, ReviewRow } from './shared/wallet-ops/pqOperations';
import { readDraft } from './shared/wallet-ops/pqSend';
import type { TransactionPreview } from './shared/wallet-ops/pqSend';
import type { WalletPlatform } from './shared/wallet-ops/platform';
import { unlockText } from './activityDetail';
import { KEY_ALREADY_HELD, sentenceFor } from './pqSentences';
import { readAccountLocksFrom, readAccountRecord, readAssetInfo, readLock, readOfferMaker } from './chainReads';
import type { AccountLock, AccountRecord, AssetRelease, LockDetail, LockRole } from './chainReads';
import type { HeartwoodReader } from './shared/wallet-ops/heartwood';
import { PreSignRefusal } from './requestGuards';
import type { GuardedRequest } from './requestGuards';

export const ROOT_ASSET_ID = '0'.repeat(64);
export type AssetRef = { readonly id: string; readonly symbol: string; readonly decimals: number };
/** The network's own asset as the API names it (symbol "ROOT"). For anything the holder reads, use `rootRef(ticker)`. */
export const ROOT_REF: AssetRef = { id: ROOT_ASSET_ID, symbol: 'ROOT', decimals: 18 };
/** The network's own asset with the symbol the wallet shows for it (`nativeTicker`): "tROOT" on the test network. */
export const rootRef = (ticker: string): AssetRef => ({ ...ROOT_REF, symbol: ticker });
/** An asset as the holder reads it: the native asset (by its id, never by its symbol) is shown with the ticker; any other asset keeps the name it was made with. */
export const shownAsset = <T extends AssetRef>(asset: T, ticker: string): T => (asset.id === ROOT_ASSET_ID && asset.symbol !== ticker ? { ...asset, symbol: ticker } : asset);

/** Amounts for display only, derived from a preview that matched the selected offer. */
type SwapLeg = { readonly row: ReviewRow; readonly summary: string };
export type AssetReview = OperationReview & {
  readonly swap?: { readonly pay: SwapLeg; readonly receive: SwapLeg; readonly paysNative: boolean };
  /** A null credit means the preview confirms the lock, but not its native proceeds. */
  readonly rootCredit?: bigint | null;
};

type Operation = Record<string, unknown>;
const mismatch = () => new Error('The preview shows different transaction details. Nothing was signed.');
const need = (condition: boolean): void => { if (!condition) throw mismatch(); };
const lower = (value: string) => value.trim().toLowerCase();
const isId = (value: string) => /^[0-9a-f]{64}$/.test(value);
const operationOf = (preview: TransactionPreview): Operation => (preview.operation !== null && typeof preview.operation === 'object' ? preview.operation as Operation : {});

/** The base units of an asset amount the holder typed, never zero. */
export function positiveUnits(text: string, asset: Pick<AssetRef, 'decimals'>, what = 'the amount'): string {
  const units = assetUnits(text.trim(), asset.decimals);
  if (BigInt(units) === 0n) throw new Error(`${what[0]!.toUpperCase()}${what.slice(1)} must be more than zero.`);
  return units;
}

/** Keep the visible form position even when earlier rows are empty. */
export function recipientAmount(text: string, decimals: number, index: number) {
  try {
    return { units: positiveUnits(text, { decimals }), problem: null };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { units: null, problem: `Recipient ${index + 1}: ${error.message}` };
  }
}

export function assetDecimals(text: string): number {
  return /^(0|[1-9][0-9]?)$/.test(text.trim()) && Number(text) <= 18 ? Number(text) : NaN;
}

/** Whether a read failed because the node says the lock does not exist (matched by shape: the shared reader and the app's own reader each have a `ChainError`). */
function lockNotFound(reason: unknown): boolean {
  if (typeof reason !== 'object' || reason === null) return false;
  const { code, details } = reason as { code?: unknown; details?: Record<string, unknown> };
  return code === 'refused' && details?.['status'] === 404 && details['nodeCode'] === 'lock_not_found';
}

export const EXPIRED_HASH_LOCK = 'This hash lock has expired.';
export const UNVERIFIED_LOCK = 'Could not verify this lock. Please try again.';
const NO_OPEN_LOCK = 'This lock is not open any more: it was claimed or taken back, or it never existed.';

// The API names the native asset ROOT, while the list shows the connected network's ticker.
function sameAsset(raw: AssetRef, shown: AssetRef) {
  return raw.id === shown.id && raw.decimals === shown.decimals && (raw.id === ROOT_ASSET_ID || raw.symbol === shown.symbol);
}

export function sameLockTerms(raw: NonNullable<LockDetail['terms']>, selected: AccountLock) {
  return sameAsset(raw.asset, selected.asset) && raw.amount === selected.amount &&
    raw.sender === selected.sender && raw.recipient === selected.recipient;
}

/** The wallet offers a claim to the selected recipient and a refund to the original sender. */
export function verifiedHashLock(
  lock: LockDetail, address: string, role: LockRole, asset: AssetRef, selected?: AccountLock,
): boolean {
  return lock.state === 'open' && lock.kind === 'htlc' && lock.expiryFinal !== null &&
    lock.expiryHeight !== null && lock.expiryHeight > 0 && lock.expiryHeight <= 0xffff_ffff &&
    lock.terms !== null && lock.terms[role] === address && sameAsset(lock.terms.asset, asset) &&
    (!selected || (selected.id === lock.id && selected.role === role && selected.kind === lock.kind && sameLockTerms(lock.terms, selected)));
}

async function requireHashLock(
  reader: HeartwoodReader, id: string, address: string, role: LockRole, asset: AssetRef, selected?: AccountLock,
): Promise<void> {
  let lock;
  try { lock = await readLock(reader, id); } catch (reason) {
    throw new PreSignRefusal(lockNotFound(reason) ? NO_OPEN_LOCK : UNVERIFIED_LOCK);
  }
  if (lock.state !== 'open') throw new PreSignRefusal(NO_OPEN_LOCK);
  if (lock.kind !== 'htlc') throw new PreSignRefusal('This lock is of the other kind: a time lock and a hash lock are claimed differently.');
  if (!verifiedHashLock(lock, address, role, asset, selected)) throw new PreSignRefusal(UNVERIFIED_LOCK);
  if (role === 'recipient' && lock.expiryFinal) throw new PreSignRefusal(EXPIRED_HASH_LOCK);
  if (role === 'sender' && !lock.expiryFinal) throw new PreSignRefusal('The expiry is not final yet. The network refuses a refund until it is.');
}

type TimeSelection = { readonly locks: readonly AccountLock[]; readonly visible: number };

/** Recheck the displayed range in pages. A full claim should not need 256 separate reads at each step. */
export async function readSelectedTimeLocks(
  reader: HeartwoodReader, address: string, asset: AssetRef, ids: readonly string[], selected?: TimeSelection,
) {
  const found = new Map<string, AccountLock>();
  const batches = Math.ceil((selected?.visible ?? ids.length) / 300);
  let offset = 0;
  let total: number | undefined;
  for (let batch = 0; batch < batches; batch += 1) {
    const page = await readAccountLocksFrom(reader, address, { role: 'recipient', kind: 'time-lock' }, offset)
      .catch(() => { throw new PreSignRefusal(UNVERIFIED_LOCK); });
    if (total !== undefined && page.total !== total) throw new PreSignRefusal(UNVERIFIED_LOCK);
    total = page.total;
    for (const lock of page.locks) {
      if (found.has(lock.id)) throw new PreSignRefusal(UNVERIFIED_LOCK);
      found.set(lock.id, lock);
    }
    if (page.next === null || ids.every(id => found.has(id))) break;
    offset = page.next;
  }
  if (total === 0) throw new PreSignRefusal(NO_OPEN_LOCK);
  return ids.map((id, index) => {
    const current = found.get(id);
    const row = selected?.locks[index];
    if (!current || !sameAsset(current.asset, asset) ||
      (selected && (!row || row.id !== id || row.kind !== 'time-lock' || row.role !== 'recipient' || !sameLockTerms(current, row)))) {
      throw new PreSignRefusal(UNVERIFIED_LOCK);
    }
    return row ? { ...row, claimableNow: current.claimableNow } : current;
  });
}

export const assetRows = (asset: AssetRef): ReviewRow[] => [
  { label: 'Asset', value: asset.symbol },
  { label: 'Asset id', value: asset.id, mono: true },
];
const amountNote = (units: string | bigint) => `${units} base units`;

function build(
  platform: WalletPlatform, command: string, args: Record<string, unknown>, memo: string, kind: string,
  verify: (operation: Operation, preview: TransactionPreview, extras: { createdAsset?: string; escrowIds?: readonly string[] }) => AssetReview,
  before?: (link: number, key: number) => Promise<void>,
  guards: Pick<GuardedRequest, 'spends' | 'precheck' | 'requireBalance' | 'verifyOffer' | 'verifyMembers'> = {},
): GuardedRequest {
  const text = memo.trim();
  return {
    ...guards,
    memo: text,
    build: async (link, key) => {
      if (before) await before(link.link, key);
      return readDraft<TransactionPreview>(platform, command, { ...args, link: link.link, key, memo: text || null });
    },
    check: (preview, extras) => {
      if (preview.kind !== kind) throw mismatch();
      return verify(operationOf(preview), preview, extras);
    },
  };
}

// ---- native asset: burn and exit ----------------------------------------------------------------------

/** A burn of a native asset: the units leave the supply for good. (A burn of ROOT is the wallet's own Burn screen.) */
export function burnAssetRequest(platform: WalletPlatform, asset: AssetRef, amountText: string, memo: string): GuardedRequest {
  const amount = positiveUnits(amountText, asset, 'the amount to burn');
  if (asset.id === ROOT_ASSET_ID) throw new Error(`Burn ${asset.symbol} from the Burn screen of the wallet.`);
  return build(platform, 'id_draft_burn_asset', { asset: asset.id, amount }, memo, 'burn', (op) => {
    need(op['asset'] === asset.id && op['amount'] === amount);
    const value = exactAmount(BigInt(amount), asset.decimals);
    return {
      title: `Burn ${asset.symbol}`, rootDebit: 0n, amount: { label: 'BURN AMOUNT', value, symbol: asset.symbol },
      rows: [...assetRows(asset), { label: 'Burned for good', value: `${value} ${asset.symbol}`, note: `${amountNote(amount)}. The supply of this asset shrinks and nobody can get these units back.` }],
    };
}, undefined, { spends: [{ asset, amount: BigInt(amount) }] });
}

/** An exit of a native asset from this network. The memo is the destination and is required. ROOT never exits. */
export function assetExitRequest(platform: WalletPlatform, asset: AssetRef, amountText: string, destination: string): GuardedRequest {
  if (asset.id === ROOT_ASSET_ID) throw new Error(`${asset.symbol} cannot leave this network.`);
  const memo = destination.trim();
  if (memo === '') throw new Error('Enter where the asset goes. The destination is written as the memo, and an exit without one would lose the units.');
  const amount = positiveUnits(amountText, asset, 'the amount to take out');
  return build(platform, 'id_draft_asset_exit', { asset: asset.id, amount }, memo, 'asset-exit', (op) => {
    need(op['asset'] === asset.id && op['amount'] === amount);
    const value = exactAmount(BigInt(amount), asset.decimals);
    return {
      title: `Take ${asset.symbol} out of this network`, rootDebit: 0n, amount: { label: 'EXIT AMOUNT', value, symbol: asset.symbol },
      rows: [...assetRows(asset), { label: 'Leaving this network', value: `${value} ${asset.symbol}`, note: `${amountNote(amount)}. They are taken from your balance here and the network does not check the destination.` },
        { label: 'Destination (the memo)', value: memo }],
    };
}, undefined, { spends: [{ asset, amount: BigInt(amount) }] });
}

// ---- creating an asset and its metadata ------------------------------------------------------------

export type AssetSpecForm = {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: string;
  readonly supply: string;
  readonly metadataUri: string;
  readonly metadataHash: string;
  readonly distribution: readonly { readonly recipient: string; readonly amount: string }[];
};

/** The longest address of a document the protocol takes, in bytes. */
export const METADATA_URI_MAX = 256;
/** The most initial recipients an asset can be created with (the protocol's distribution list). */
export const DISTRIBUTION_MAX = 256;

/** Why `uri`/`hash` cannot be a metadata pointer, or null; both empty is "no pointer". */
export function metadataProblem(uri: string, hash: string): string | null {
  const u = uri.trim(); const h = hash.trim();
  if (u === '' && h === '') return null;
  if (u === '' || h === '') return 'Enter both the web address of the document and its content hash, or neither.';
  // The protocol's rule: https:// or ipfs:// followed by something, printable ASCII without spaces, at most 256 bytes.
  if (!/^(https|ipfs):\/\/[\x21-\x7e]+$/.test(u) || u.length > METADATA_URI_MAX) return `The address of the document starts with https:// or ipfs://, uses only visible ASCII characters without spaces, and is at most ${METADATA_URI_MAX} characters, such as https://example.org/asset.json.`;
  if (!isId(h.toLowerCase())) return 'The content hash is 64 digits, 0 to 9 and a to f.';
  return null;
}

/** The sentence the network gives when a document change names the document the asset already has. */
export const METADATA_UNCHANGED = sentenceFor('NotSent', { refusal: 'metadata_unchanged' }, 'send') ?? 'The document of this asset is already the one entered.';

/** Whether the document entered is the one `current` already names (the network refuses such a change), compared as it would be written: the address as typed, the hash in lower case. Null when it differs. */
export function metadataUnchangedProblem(current: { readonly uri: string; readonly contentHash: string } | null, uri: string, hash: string): string | null {
  if (current === null || uri.trim() === '' || hash.trim() === '') return null;
  return current.uri === uri.trim() && current.contentHash.toLowerCase() === hash.trim().toLowerCase() ? METADATA_UNCHANGED : null;
}

export function assetNameProblem(value: string): string | null {
  const bytes = new TextEncoder().encode(value.trim()).length;
  return bytes >= 1 && bytes <= 32 ? null : 'Enter a name of 1 to 32 UTF-8 bytes.';
}

export function assetSymbolProblem(value: string): string | null {
  return /^[A-Z0-9]{1,12}$/.test(value) ? null : 'Use 1 to 12 uppercase letters (A-Z) or digits (0-9).';
}

/** A new native asset whose authority is this account; listed recipients receive their amounts at issuance and the creator receives the remainder plus any explicit self-allocation. */
export function assetCreateRequest(platform: WalletPlatform, form: AssetSpecForm, memo: string, addressCheck: (text: string) => string | null): GuardedRequest {
  const name = form.name.trim();
  const symbol = form.symbol;
  const fieldProblem = assetNameProblem(name) ?? assetSymbolProblem(symbol);
  if (fieldProblem) throw new Error(fieldProblem);
  const decimals = assetDecimals(form.decimals);
  if (!Number.isInteger(decimals)) throw new Error('Decimals is a whole number from 0 to 18.');
  const asset: AssetRef = { id: '', symbol, decimals };
  const supply = positiveUnits(form.supply, asset, 'the supply');
  const problem = metadataProblem(form.metadataUri, form.metadataHash);
  if (problem) throw new Error(problem);
  const distribution = form.distribution.flatMap((row, index) => {
    if (!row.recipient.trim() && !row.amount.trim()) return [];
    const address = row.recipient.trim();
    const why = addressCheck(address);
    if (why) throw new Error(`Recipient ${index + 1}: ${why}`);
    const parsed = recipientAmount(row.amount, decimals, index);
    if (parsed.units === null) throw new Error(parsed.problem);
    return [{ address, amount: parsed.units }];
  });
  if (distribution.length > DISTRIBUTION_MAX) throw new Error(`An asset can start with at most ${DISTRIBUTION_MAX} recipients.`);
  if (new Set(distribution.map(entry => lower(entry.address))).size !== distribution.length) throw new Error('Each recipient can appear once. Add their amounts together.');
  const given = distribution.reduce((total, row) => total + BigInt(row.amount), 0n);
  if (given > BigInt(supply)) throw new Error('The distribution amounts are more than the supply.');
  const remainder = BigInt(supply) - given;
  const metadata = form.metadataUri.trim() === '' ? null : { uri: form.metadataUri.trim(), contentHash: form.metadataHash.trim().toLowerCase() };
  const spec = { name, symbol, decimals, supply, ...(metadata ? { metadata } : {}), ...(distribution.length ? { distribution } : {}) };
  return build(platform, 'id_draft_asset_create', { spec: JSON.stringify(spec) }, memo, 'asset-create', (op, preview, extras) => {
    const shown = Array.isArray(op['distribution']) ? op['distribution'] as Operation[] : [];
    need(op['name'] === name && op['symbol'] === symbol && op['decimals'] === decimals && op['supply'] === supply);
    // The draft lists the distribution sorted by the recipients' address bytes, whatever order they were typed in:
    // the same address-to-amount pairs must come back, and the review shows them in the order the transaction holds them.
    const pair = (address: unknown, amount: unknown) => `${String(address)}:${String(amount)}`;
    const wanted = distribution.map(entry => pair(lower(entry.address), entry.amount)).sort();
    need(shown.length === distribution.length && shown.map(entry => pair(entry['address'], entry['amount'])).sort().every((entry, index) => entry === wanted[index]));
    need(op['creatorRemainder'] === remainder.toString());
    const pointer = op['metadata'] as Operation | null;
    need(metadata === null ? pointer === null : pointer !== null && pointer['uri'] === metadata.uri && pointer['contentHash'] === metadata.contentHash);
    const id = extras.createdAsset;
    need(typeof id === 'string' && isId(id));
    const creatorAddress = lower(preview.sender);
    const selfEntry = shown.find(entry => lower(String(entry['address'])) === creatorAddress);
    const selfGiven = selfEntry ? BigInt(String(selfEntry['amount'])) : 0n;
    const creatorTotal = remainder + selfGiven;
    const remainderNote = shown.length === 0
      ? `${amountNote(remainder)} · whole supply goes to this wallet`
      : remainder === 0n
        ? `${amountNote(remainder)} · entire supply assigned to listed recipients`
        : amountNote(remainder);
    const rows: ReviewRow[] = [
      { label: 'Asset name', value: name }, { label: 'Symbol', value: symbol }, { label: 'Asset id (once created)', value: id!, mono: true },
      { label: 'Decimals', value: String(decimals) },
      { label: 'Whole supply', value: `${exactAmount(BigInt(supply), decimals)} ${symbol}`, note: amountNote(supply) },
      { label: 'Remainder to this wallet', value: `${exactAmount(remainder, decimals)} ${symbol}`, note: remainderNote },
      ...(selfGiven > 0n ? [{
        label: 'Total to this wallet',
        value: `${exactAmount(creatorTotal, decimals)} ${symbol}`,
        note: `${amountNote(creatorTotal)} · ${exactAmount(remainder, decimals)} remainder + ${exactAmount(selfGiven, decimals)} explicit allocation`,
      }] : []),
      ...shown.map((entry, index) => {
        const isSelf = lower(String(entry['address'])) === creatorAddress;
        return {
          label: shown.length === 1 ? 'Given to' : `Given to (${index + 1})`,
          value: String(entry['address']),
          mono: true,
          note: `${exactAmount(BigInt(String(entry['amount'])), decimals)} ${symbol} · ${amountNote(String(entry['amount']))}${isSelf ? ' · this wallet' : ''}`,
        };
      }),
      { label: 'Document', value: metadata ? metadata.uri : 'None', ...(metadata ? { note: `Content hash ${metadata.contentHash}` } : {}) },
      { label: 'Authority', value: 'This account holds the asset authority', note: 'It can change the document and hand the authority on. It cannot mint more of the asset.' },
    ];
    return {
      title: `Create the asset ${symbol}`, rootDebit: 0n, rows,
      after: [{ label: 'New asset id', value: id!, mono: true, note: `${symbol} · decimals ${decimals}` }],
    };
  });
}

/** Sets or removes the pointer to the hosted document of an asset this account holds the authority of. */
export function assetMetadataRequest(platform: WalletPlatform, asset: AssetRef, uri: string, hash: string, remove: boolean, memo: string): GuardedRequest {
  if (!remove) { const problem = metadataProblem(uri, hash); if (problem) throw new Error(problem); if (uri.trim() === '') throw new Error('Enter the address of the document and its content hash.'); }
  const metadata = remove ? null : { uri: uri.trim(), contentHash: hash.trim().toLowerCase() };
  return build(platform, 'id_draft_asset_metadata_update', { asset: asset.id, metadata: JSON.stringify(metadata) }, memo, 'asset-metadata-update', (op) => {
    need(op['asset'] === asset.id);
    const pointer = op['metadata'] as Operation | null;
    need(metadata === null ? pointer === null : pointer !== null && pointer['uri'] === metadata.uri && pointer['contentHash'] === metadata.contentHash);
    return {
      title: `${metadata ? 'Change' : 'Remove'} the document of ${asset.symbol}`, rootDebit: 0n,
      rows: [...assetRows(asset), { label: 'New document', value: metadata ? metadata.uri : 'None (the pointer is removed)', ...(metadata ? { note: `Content hash ${metadata.contentHash}` } : {}) }],
    };
  });
}

// ---- authority ------------------------------------------------------------------------------------------

export type AuthorityAction = 'propose' | 'accept' | 'cancel' | 'renounce';
const AUTHORITY_TEXT: Record<AuthorityAction, { title: (symbol: string) => string; note: string }> = {
  propose: { title: symbol => `Offer the authority of ${symbol}`, note: 'The new holder takes it only by accepting. Until then you hold it and can withdraw the offer.' },
  accept: { title: symbol => `Accept the authority of ${symbol}`, note: 'You become the holder of the asset authority. It can change the asset document and hand the authority on.' },
  cancel: { title: symbol => `Withdraw the authority offer of ${symbol}`, note: 'The pending offer is withdrawn. You keep the authority.' },
  renounce: { title: symbol => `Give up the authority of ${symbol} for good`, note: 'This cannot be undone. Nobody will ever be able to change the document of this asset again.' },
};

export function authorityRequest(platform: WalletPlatform, action: AuthorityAction, asset: AssetRef, holder: string, memo: string, addressCheck: (text: string) => string | null): GuardedRequest {
  const target = holder.trim();
  if (action === 'propose') {
    const problem = addressCheck(target);
    if (problem) throw new Error(problem);
  }
  const args: Record<string, unknown> = action === 'propose' ? { asset: asset.id, holder: target } : { asset: asset.id };
  const precheck = async (reader: HeartwoodReader, me: string): Promise<void> => {
    const { authority } = await readAssetInfo(reader, asset.id);
    if (authority.kind === 'protocol') throw new PreSignRefusal('This asset has no authority that can be changed.');
    if (authority.kind === 'renounced') throw new PreSignRefusal('The authority of this asset was given up for good.');
    if (action === 'accept') {
      if (authority.holder === me) throw new PreSignRefusal('This account already holds the authority of this asset.');
      if (authority.pending !== me) throw new PreSignRefusal('The authority of this asset was not offered to this account.');
    } else {
      if (authority.holder !== me) throw new PreSignRefusal('This account does not hold the authority of this asset.');
      if (action === 'propose' && authority.holder === lower(target)) throw new PreSignRefusal('The authority is already held by that account.');
      if (action === 'cancel' && !authority.pending) throw new PreSignRefusal('No offer of this authority is waiting.');
    }
  };
  return build(platform, `id_draft_authority_${action}`, args, memo, `authority-${action}`, (op) => {
    need(op['asset'] === asset.id && op['role'] === 0);
    if (action === 'propose') need(typeof op['holder'] === 'string' && op['holder'] === lower(target));
    const text = AUTHORITY_TEXT[action];
    return {
      title: text.title(asset.symbol), rootDebit: 0n,
      rows: [...assetRows(asset), { label: 'Role', value: 'Asset authority' },
        ...(action === 'propose' ? [{ label: 'Offered to', value: target, mono: true }] : []),
        { label: 'What it means', value: text.note }],
    };
  }, undefined, { precheck });
}

// ---- time locks ----------------------------------------------------------------------------------------

/**
 * The first unlock slot the network can take now, and how many minutes ahead that is. The node judges a time-locked
 * transfer at the last slot of the round the clock is in (never below the slot after the tip's), and takes an unlock
 * slot only after that: the first slot of the next round, a round being `roundSlots` slots counted from the epoch.
 * That is at most one round ahead, not a whole round and a slot as an earlier version of this wallet assumed, so a
 * lock the node would take was refused as too soon. Null where the network states no round.
 */
export function soonestUnlock(release: (Pick<AssetRelease, 'epochUnix' | 'blockTime'> & Partial<Pick<AssetRelease, 'roundSlots'>>) | undefined, now: number): { readonly slot: number; readonly minutes: number } | null {
  if (!release || !release.roundSlots) return null;
  const clockSlot = Math.floor((now / 1000 - release.epochUnix) / release.blockTime);
  const slot = (Math.floor(clockSlot / release.roundSlots) + 1) * release.roundSlots;
  return { slot, minutes: Math.max(1, Math.ceil((release.epochUnix + slot * release.blockTime - now / 1000) / 60)) };
}

export const LOCK_CLOCK_ERROR = 'Could not verify the time. Check your device clock and network connection.';
export const OLD_BLOCK_WARNING = 'The latest block is more than two minutes old, or your device clock is ahead. Check both before signing.';

/** An older block may reflect a pause in production. Never shift a chosen opening to compensate. */
export async function readLockClock(reader: HeartwoodReader): Promise<'current' | 'old'> {
  const tolerance = 120_000;
  let tip;
  try {
    tip = await reader.status();
  } catch {
    throw new PreSignRefusal(LOCK_CLOCK_ERROR);
  }
  const now = Date.now();
  if (tip?.synced !== true || !Number.isSafeInteger(tip.timestampMs) || tip.timestampMs <= 0 ||
      !Number.isSafeInteger(now) || now <= 0 || tip.timestampMs - now > tolerance) {
    throw new PreSignRefusal(LOCK_CLOCK_ERROR);
  }
  return now - tip.timestampMs > tolerance ? 'old' : 'current';
}

export type LockEntryForm = { readonly recipient: string; readonly amount: string; readonly unlockSlot: number };

/** A transfer whose entries open at a time each: the units are held until then and the recipient claims them. */
export function timeLockTransferRequest(platform: WalletPlatform, asset: AssetRef, entries: readonly LockEntryForm[], memo: string, release: (Pick<AssetRelease, 'epochUnix' | 'blockTime'> & Partial<Pick<AssetRelease, 'roundSlots'>>) | undefined, addressCheck: (text: string) => string | null, now: number = Date.now()): GuardedRequest {
  if (entries.length < 1) throw new Error('Enter at least one recipient.');
  const wire = entries.map((entry, index) => {
    const address = entry.recipient.trim();
    const problem = addressCheck(address);
    if (problem) throw new Error(entries.length === 1 ? problem : `Recipient ${index + 1}: ${problem}`);
    if (!Number.isSafeInteger(entry.unlockSlot) || entry.unlockSlot < 1) throw new Error('Choose a date and time in the future.');
    const soonest = soonestUnlock(release, now);
    if (soonest !== null && entry.unlockSlot < soonest.slot) throw new Error(`${entries.length === 1 ? 'The time' : `The time of recipient ${index + 1}`} to open the lock is too soon. The network opens a lock only after the end of its current round: choose a time at least ${soonest.minutes} ${soonest.minutes === 1 ? 'minute' : 'minutes'} from now.`);
    return { address, amount: positiveUnits(entry.amount, asset, entries.length === 1 ? 'the amount' : `the amount of recipient ${index + 1}`), unlockSlot: entry.unlockSlot };
  });
  const json = JSON.stringify(wire);
  const sum = wire.reduce((total, entry) => total + BigInt(entry.amount), 0n);
  const root = asset.id === ROOT_ASSET_ID;
  let clock: 'current' | 'old' | undefined;
  return build(platform, 'id_draft_time_lock_transfer', { asset: asset.id, entries: json }, memo, 'time-lock-transfer', (op, _preview, extras) => {
    const shown = Array.isArray(op['entries']) ? op['entries'] as Operation[] : [];
    need(op['asset'] === asset.id && shown.length === wire.length
      && shown.every((entry, index) => entry['address'] === lower(wire[index]!.address) && entry['amount'] === wire[index]!.amount && entry['unlockSlot'] === wire[index]!.unlockSlot));
    const ids = extras.escrowIds ?? [];
    need(ids.length === wire.length && ids.every(isId));
    return {
      title: `Lock ${asset.symbol} until a time`, rootDebit: root ? sum : 0n,
      amount: { label: 'LOCKED AMOUNT', value: exactAmount(sum, asset.decimals), symbol: asset.symbol, ...(root ? { native: true as const } : {}) },
      rows: [...assetRows(asset), ...wire.map((entry, index) => ({
        label: wire.length === 1 ? 'To' : `To (${index + 1})`, value: entry.address, mono: true,
        note: `${exactAmount(BigInt(entry.amount), asset.decimals)} ${asset.symbol} · ${amountNote(entry.amount)} · opens ${unlockText(entry.unlockSlot, release)} (slot ${entry.unlockSlot})`,
      })), { label: 'What it means', value: 'The units leave your balance now and are held by the network. The recipient claims each entry once its time has come; you cannot take it back.',
        ...(clock === 'old' ? { note: OLD_BLOCK_WARNING } : {}) }],
      after: ids.map((id, index) => ({ label: ids.length === 1 ? 'Lock id' : `Lock id (${index + 1})`, value: id, mono: true, note: 'The recipient claims with this id.' })),
    };
  }, async (link, key) => {
    try {
      await platform.command('id_check_time_lock_minimum', { link, key, decimals: asset.decimals, entries: json });
    } catch (error) {
      if (!(error instanceof PqError) || error.code !== 'BuildRefused' || error.details['problem'] !== 'time-lock-entry-below-minimum') throw error;
      const { amount, minimum } = error.details;
      if (typeof minimum !== 'string' || !/^[1-9][0-9]{0,38}$/.test(minimum)) throw error;
      const limit = BigInt(minimum);
      if (limit >= 1n << 128n) throw error;
      // The plugin checks entries in order. Only name a row when the refused amount agrees.
      const index = wire.findIndex(entry => BigInt(entry.amount) < limit);
      if (index < 0 || wire[index]!.amount !== amount) throw error;
      const message = `Recipient ${index + 1}: Enter at least ${exactAmount(limit, asset.decimals)} ${safe(asset.symbol)}.`;
      throw new PqError(error.code, message, error.details);
    }
  }, {
    requireBalance: true, spends: [{ asset, amount: sum }],
    precheck: async reader => {
      const previous = clock;
      clock = await readLockClock(reader);
      // A new warning after review must be seen before a fresh confirmation.
      if (previous === 'current' && clock === 'old') throw new PreSignRefusal(OLD_BLOCK_WARNING);
    },
  });
}

/** The most locks one claim can name (the protocol's limit of 256 ids). */
export const CLAIM_MAX = 256;

export function timeLockClaimRequest(platform: WalletPlatform, asset: AssetRef, ids: readonly string[], memo: string, selected?: TimeSelection): GuardedRequest {
  if (ids.length < 1) throw new Error('Choose at least one lock to claim.');
  if (ids.length > CLAIM_MAX) throw new Error(`One claim takes at most ${CLAIM_MAX} locks. Choose fewer and claim the rest in another step.`);
  if (!ids.every(isId) || new Set(ids).size !== ids.length) throw new Error('A lock id is 64 digits, 0 to 9 and a to f, and is named once.');
  return build(platform, 'id_draft_time_lock_claim', { asset: asset.id, ids: JSON.stringify(ids) }, memo, 'time-lock-claim', (op) => {
    const shown = Array.isArray(op['ids']) ? op['ids'] as unknown[] : [];
    need(op['asset'] === asset.id && shown.length === ids.length && shown.every((id, index) => id === ids[index]));
    return {
      title: `Claim locked ${asset.symbol}`, rootDebit: 0n,
      rootCredit: asset.id === ROOT_ASSET_ID ? null : 0n,
      rows: [...assetRows(asset), ...ids.map((id, index) => ({ label: ids.length === 1 ? 'Lock id' : `Lock id (${index + 1})`, value: id, mono: true })),
        { label: 'What it means', value: 'The units of each lock are paid to you. A lock whose time has not come is refused by the network.' }],
    };
  }, undefined, { requireBalance: true, precheck: async (reader, address) => {
    const current = await readSelectedTimeLocks(reader, address, asset, ids, selected);
    if (!current.every(lock => lock.claimableNow)) throw new PreSignRefusal(UNVERIFIED_LOCK);
  } });
}

// ---- hash locks ------------------------------------------------------------------------------------------

export function htlcLockRequest(platform: WalletPlatform, asset: AssetRef, recipient: string, amountText: string, hashLock: string, expiryHeight: number, memo: string,
  addressCheck: (text: string) => string | null, onEarliest?: (block: bigint) => void): GuardedRequest {
  const to = recipient.trim();
  const problem = addressCheck(to);
  if (problem) throw new Error(problem);
  const amount = positiveUnits(amountText, asset);
  const hash = hashLock.trim().toLowerCase();
  if (!isId(hash)) throw new Error('A hash lock is 64 digits, 0 to 9 and a to f.');
  if (!Number.isSafeInteger(expiryHeight) || expiryHeight < 1 || expiryHeight > 0xffff_ffff) throw new Error('Enter a valid expiry block.');
  const root = asset.id === ROOT_ASSET_ID;
  return build(platform, 'id_draft_htlc_lock', { asset: asset.id, recipient: to, amount, hashLock: hash, expiryHeight }, memo, 'htlc-lock', (op, preview, extras) => {
    need(op['asset'] === asset.id && op['recipient'] === lower(to) && op['amount'] === amount && op['hashLock'] === hash && op['expiryHeight'] === expiryHeight);
    const id = extras.escrowIds?.[0] ?? preview.id;
    need(isId(id));
    const value = exactAmount(BigInt(amount), asset.decimals);
    return {
      title: `Lock ${asset.symbol} with a hash`, rootDebit: root ? BigInt(amount) : 0n, amount: { label: 'LOCKED AMOUNT', value, symbol: asset.symbol, ...(root ? { native: true as const } : {}) },
      rows: [...assetRows(asset), { label: 'Recipient', value: to, mono: true, note: `${value} ${asset.symbol} · ${amountNote(amount)}` },
        { label: 'Hash lock', value: hash, mono: true }, { label: 'Expires at block', value: String(expiryHeight) },
        { label: 'What it means', value: `The recipient claims with the secret that makes this hash, before block ${expiryHeight}. After that, once the expiry is final, you can take the units back.` }],
      after: [{ label: 'Lock id', value: id, mono: true, note: 'The recipient claims with this id and the secret.' }],
    };
  }, async (link, key) => {
    try {
      await platform.command('id_check_htlc_expiry', { link, key, expiryHeight });
    } catch (error) {
      if (!(error instanceof PqError) || error.code !== 'BuildRefused' || error.details['problem'] !== 'htlc-expiry-too-soon') throw error;
      const { expiry, earliest } = error.details;
      if (expiry !== expiryHeight || typeof earliest !== 'string' || !/^[1-9][0-9]{0,9}$/.test(earliest)) throw error;
      const block = Number(earliest);
      if (block <= expiryHeight || block > 0xffff_ffff) throw error;
      onEarliest?.(BigInt(block));
      throw new PqError(error.code, `Enter block ${block} or later.`, error.details);
    }
  }, { requireBalance: true, spends: [{ asset, amount: BigInt(amount) }] });
}

export function htlcClaimRequest(platform: WalletPlatform, asset: AssetRef, lockId: string, secret: string, memo: string, selected?: AccountLock): GuardedRequest {
  const id = lockId.trim().toLowerCase(); const hex = secret.trim().toLowerCase();
  if (!isId(id)) throw new Error('A lock id is 64 digits, 0 to 9 and a to f.');
  if (!isId(hex)) throw new Error('The secret is 64 digits, 0 to 9 and a to f.');
  return build(platform, 'id_draft_htlc_claim', { asset: asset.id, lockId: id, secret: hex }, memo, 'htlc-claim', (op) => {
    need(op['asset'] === asset.id && op['lockId'] === id && op['secret'] === hex);
    return {
      title: `Claim a hash lock of ${asset.symbol}`, rootDebit: 0n,
      rootCredit: asset.id === ROOT_ASSET_ID ? null : 0n,
      rows: [...assetRows(asset), { label: 'Lock id', value: id, mono: true },
        { label: 'What it means', value: 'The units are paid to you. Claiming writes the secret into the transaction, and then everybody can read it.' }],
    };
  }, undefined, { requireBalance: true, precheck: (reader, address) => requireHashLock(reader, id, address, 'recipient', asset, selected) });
}

export function htlcRefundRequest(platform: WalletPlatform, asset: AssetRef, lockId: string, memo: string, selected?: AccountLock): GuardedRequest {
  const id = lockId.trim().toLowerCase();
  if (!isId(id)) throw new Error('A lock id is 64 digits, 0 to 9 and a to f.');
  return build(platform, 'id_draft_htlc_refund', { asset: asset.id, lockId: id }, memo, 'htlc-refund', (op) => {
    need(op['asset'] === asset.id && op['lockId'] === id);
    return {
      title: `Take back a hash lock of ${asset.symbol}`, rootDebit: 0n,
      rootCredit: asset.id === ROOT_ASSET_ID ? null : 0n,
      rows: [...assetRows(asset), { label: 'Lock id', value: id, mono: true },
        { label: 'What it means', value: 'The units come back to you. The network allows it only once the expiry block is final, and refuses it before.' }],
    };
  }, undefined, { requireBalance: true, precheck: (reader, address) => requireHashLock(reader, id, address, 'sender', asset, selected) });
}

// ---- swaps ---------------------------------------------------------------------------------------------

/** What an offer file says (the plugin's `id_offer_read`). */
export type OfferSummary = {
  readonly id: string;
  readonly maker: string;
  readonly give: { readonly asset: string; readonly amount: string };
  readonly want: { readonly asset: string; readonly amount: string };
  readonly expiryHeight: number;
  readonly makerNonce: string;
  readonly signers: readonly number[];
  readonly carriedKey: boolean;
};

export function parseOfferSummary(text: string): OfferSummary {
  let value: Record<string, unknown>;
  try { value = JSON.parse(text) as Record<string, unknown>; } catch { throw new Error('This offer could not be read.'); }
  const side = (item: unknown) => {
    const entry = item as Record<string, unknown> | null;
    if (!entry || typeof entry['asset'] !== 'string' || !isId(entry['asset']) || typeof entry['amount'] !== 'string' || !/^[0-9]{1,39}$/.test(entry['amount'])) throw new Error('This offer could not be read.');
    return { asset: entry['asset'], amount: entry['amount'] };
  };
  if (typeof value['id'] !== 'string' || typeof value['maker'] !== 'string' || typeof value['expiryHeight'] !== 'number' || typeof value['makerNonce'] !== 'string') throw new Error('This offer could not be read.');
  return {
    id: value['id'], maker: value['maker'], give: side(value['give']), want: side(value['want']), expiryHeight: value['expiryHeight'], makerNonce: value['makerNonce'],
    signers: Array.isArray(value['signers']) ? value['signers'] as number[] : [], carriedKey: value['carriedKey'] === true,
  };
}

/** Largest expiry block accepted by the protocol (`u32`). */
export const OFFER_EXPIRY_MAX = 0xffff_ffff;

/**
 * Why an offer cannot expire at block `expiry` when the chain is at `tip`, or null. The expiry is the first
 * block that excludes the offer, and the earliest block a taker's transaction can be in is tip + 1, so an
 * expiry up to tip + 1 can never be taken. Fails closed when the current block height is unavailable.
 */
export function offerExpiryProblem(expiry: string, tip: bigint | undefined): string | null {
  const text = expiry.trim();
  if (!/^\d+$/.test(text) || BigInt(text) < 1n) return 'Enter the expiry block (the first block that excludes the offer).';
  const value = BigInt(text);
  if (value > BigInt(OFFER_EXPIRY_MAX)) return 'Enter an expiry block up to 4,294,967,295.';
  if (tip === undefined) return 'The current block height is unavailable. Wait for the network to sync before preparing an offer.';
  if (value <= tip + 1n) {
    const next = tip + 1n;
    return `The expiry block is the first block that excludes the offer. The next block is ${next.toString()}, so enter block ${(tip + 2n).toString()} or later.`;
  }
  return null;
}

const named = (names: Readonly<Record<string, AssetRef>>, id: string, ticker: string = ROOT_REF.symbol): AssetRef => (names[id] ? shownAsset(names[id]!, ticker) : id === ROOT_ASSET_ID ? rootRef(ticker) : { id, symbol: 'unknown asset', decimals: 0 });
function swapLeg(label: string, side: OfferSummary['give'], asset: AssetRef, ticker: string, distinguish: boolean): SwapLeg {
  const amount = exactAmount(BigInt(side.amount), asset.decimals);
  const value = valueText(asset, ticker, amount);
  return {
    row: { label, value, note: `${amountNote(side.amount)} · asset id ${side.asset}` },
    summary: distinguish ? value : `${amount} ${asset.symbol}`,
  };
}

export const OFFER_UNVERIFIED = 'Could not verify the offer. Please try again.';
export const OFFER_EXPIRED = 'This offer has expired.';

/** The offer summary lists member numbers. Match them to the account's current requirements. */
function matchesMaker(offer: OfferSummary, maker: AccountRecord): boolean {
  const { signers, carriedKey } = offer;
  const { state, keyId, secondKeyId, threshold, members } = maker.authentication;
  if (state === 'none') return maker.nonce === 0n && carriedKey && signers.length === 1 && signers[0] === 0;
  if (carriedKey || maker.nonce === 0n) return false;
  if (state === 'key') return !!keyId && signers.length === 1 && signers[0] === 0;
  if (state === 'key_and_second') return !!keyId && !!secondKeyId && signers.length === 2 && signers[0] === 0 && signers[1] === 1;
  return threshold !== undefined && threshold > 0 && signers.length >= threshold && signers.length <= members.length &&
    members.every((entry, index) => entry.member === index) &&
    signers.every((member, index) => Number.isInteger(member) && member >= 0 && member < members.length &&
      (index === 0 || member > signers[index - 1]!));
}

async function requireOfferMaker(reader: HeartwoodReader, offer: OfferSummary, asset: AssetRef | undefined, expired?: () => boolean): Promise<void> {
  if (!asset || asset.id !== offer.give.asset) throw new PreSignRefusal(OFFER_UNVERIFIED);
  const { record, available } = await readOfferMaker(reader, offer.maker, asset).catch(() => {
    throw new PreSignRefusal(OFFER_UNVERIFIED);
  });
  // The expiry block itself cannot include the swap. Either fresh observation may have moved ahead.
  if (record.height + 1 >= offer.expiryHeight || expired?.()) throw new PreSignRefusal(OFFER_EXPIRED);
  if (record.nonce.toString() !== offer.makerNonce) {
    throw new PreSignRefusal('The maker nonce has changed. Ask for a new offer.');
  }
  if (record.nonce >= (1n << 64n) - 1n || record.mempoolNonce !== record.nonce || !matchesMaker(offer, record)) {
    throw new PreSignRefusal(OFFER_UNVERIFIED);
  }
  if (available < BigInt(offer.give.amount)) {
    throw new PreSignRefusal('The maker no longer has enough funds for this offer.');
  }
}

/** The taker's side of a swap: this account takes the maker's offer file. `ticker` is what the network's own coin is shown as. */
export function swapTakerRequest(
  platform: WalletPlatform, offerFile: string, offer: OfferSummary, names: Readonly<Record<string, AssetRef>>,
  memo: string, ticker: string = ROOT_REF.symbol, expired?: () => boolean,
): GuardedRequest {
  return build(platform, 'id_draft_swap', { offerFile }, memo, 'swap', (op) => {
    const shown = (op['offer'] ?? {}) as Operation;
    const give = (shown['give'] ?? {}) as Operation; const want = (shown['want'] ?? {}) as Operation;
    need(shown['id'] === offer.id && shown['maker'] === offer.maker && give['asset'] === offer.give.asset && give['amount'] === offer.give.amount
      && want['asset'] === offer.want.asset && want['amount'] === offer.want.amount && shown['expiryHeight'] === offer.expiryHeight && shown['makerNonce'] === offer.makerNonce);
    const incoming = named(names, offer.give.asset, ticker);
    const outgoing = named(names, offer.want.asset, ticker);
    const lookAlike = lookAlikeWarning([incoming, outgoing], ticker);
    const distinguish = lookAlike !== null || incoming.symbol === outgoing.symbol;
    const receive = swapLeg('You get', offer.give, incoming, ticker, distinguish);
    const pay = swapLeg('You pay', offer.want, outgoing, ticker, distinguish);
    const paysNative = offer.want.asset === ROOT_ASSET_ID;
    return {
      title: 'Swap', swap: { pay, receive, paysNative },
      rootDebit: paysNative ? BigInt(offer.want.amount) : 0n,
      rootCredit: offer.give.asset === ROOT_ASSET_ID ? BigInt(offer.give.amount) : 0n,
      ...(lookAlike === null ? {} : { lookAlike }),
      rows: [{ label: 'Maker', value: offer.maker, mono: true },
        receive.row, pay.row,
        ...(lookAlike === null ? [] : [{ label: 'Check the asset', value: lookAlike }]),
        { label: 'Offer id', value: offer.id, mono: true },
        { label: 'Expiry block', value: String(offer.expiryHeight), note: `First block that excludes the offer; last possible fill block is ${offer.expiryHeight - 1}.` },
        { label: 'What it means', value: `Both sides move in one step: you pay and get the other asset, or nothing happens. The network fee is paid by you, in ${ticker}.` }],
    };
  }, async (link, key) => {
    await platform.command('id_check_offer_expiry', { link, key, expiryHeight: offer.expiryHeight });
  }, {
    spends: [{ asset: named(names, offer.want.asset, ticker), amount: BigInt(offer.want.amount) }],
    requireBalance: true,
    verifyOffer: reader => requireOfferMaker(reader, offer, offer.give.asset === ROOT_ASSET_ID ? ROOT_REF : names[offer.give.asset], expired),
  });
}

// ---- keys --------------------------------------------------------------------------------------------

export type KeyHolder = { readonly name: string; readonly address: string };

export type SelectedKey = KeyHolder & {
  readonly handle: number;
  readonly readId: () => Promise<string | null>;
  readonly isCurrent: () => boolean;
};

/** Resolve the selected wallet's ID before building, then check it again against the unsigned preview. */
function keyCheck(holder: SelectedKey, checkId?: (id: string) => void) {
  let expected: string | undefined;
  return {
    before: async () => {
      expected = undefined;
      const id = holder.isCurrent() ? await holder.readId() : null;
      if (!isKeyId(id) || !holder.isCurrent()) throw new Error('This wallet’s key could not be checked.');
      checkId?.(id);
      expected = id;
    },
    verify: (shown: unknown) => {
      if (!expected || shown !== expected || !holder.isCurrent()) throw mismatch();
      return expected;
    },
  };
}

/** Check the selected public key against both occupied roles, including changes during review. */
function accountKeyChange(holder: SelectedKey, action: 'add' | 'account' | 'second') {
  let reviewed: AccountRecord | undefined;
  let selected: string | undefined;
  const checkFree = (account: AccountRecord, id: string) => {
    if (isAccountKey(account, holder.address, id)) throw new PreSignRefusal(KEY_ALREADY_HELD);
  };
  const key = keyCheck(holder, id => {
    if (reviewed) checkFree(reviewed, id);
    selected = id;
  });
  async function precheck(reader: HeartwoodReader, address: string) {
    const current = await readAccountRecord(reader, address).catch(() => undefined);
    requireMultisigAccount(current);
    const { state } = current.authentication;
    if (selected) checkFree(current, selected);
    if (reviewed && (current.height < reviewed.height || current.nonce !== reviewed.nonce
      || current.mempoolNonce !== reviewed.mempoolNonce
      || JSON.stringify(current.authentication) !== JSON.stringify(reviewed.authentication))) {
      throw new PreSignRefusal('The details changed after the preview.');
    }
    if (!holder.isCurrent() || state === 'multisig' || (action === 'add' && state === 'key_and_second')
      || (action === 'second' && state !== 'key_and_second')) {
      throw new PreSignRefusal('This wallet’s key could not be checked.');
    }
    reviewed ??= current;
  }
  return { ...key, guards: { requireBalance: true, precheck } };
}

export function secondKeyRequest(platform: WalletPlatform, holder: SelectedKey, memo: string): GuardedRequest {
  const key = accountKeyChange(holder, 'add');
  return build(platform, 'id_draft_second_key_register', { secondKey: holder.handle }, memo, 'second-key-register', (op) => {
    const keyId = key.verify(op['keyId']);
    return {
      title: 'Add a second key', rootDebit: 0n,
      rows: [{ label: 'Second key from', value: holder.name, note: holder.address }, { label: 'Second key id', value: keyId, mono: true },
        { label: 'What it means', value: 'From the next block on, every transaction of this account needs BOTH keys. If you lose either key, you can no longer send from this account and the funds stay in it. Keep both wallets and their recovery words.' }],
    };
  }, key.before, key.guards);
}

export function keyRotateRequest(platform: WalletPlatform, target: 'account' | 'second', holder: SelectedKey, memo: string): GuardedRequest {
  const key = accountKeyChange(holder, target);
  return build(platform, 'id_draft_key_rotate', { target, newKey: holder.handle }, memo, 'key-rotate', (op) => {
    need(op['target'] === target);
    const keyId = key.verify(op['newKeyId']);
    return {
      title: target === 'account' ? 'Replace the account key' : 'Replace the second key', rootDebit: 0n,
      rows: [{ label: 'New key from', value: holder.name, note: holder.address }, { label: 'New key id', value: keyId, mono: true },
        { label: 'What it means', value: 'The old key stops working for this account at once; only the new key signs from the next block on. If you lose the new key, you can no longer send from this account. Keep its wallet and recovery words.' }],
    };
  }, key.before, key.guards);
}

/** The first transaction carries the wallet's own key. After a replacement the address stays the same. */
export function isAccountKey(account: AccountRecord, address: string, keyId?: string): boolean {
  const auth = account.authentication;
  return (auth.state === 'none' && account.address === address)
    || (keyId !== undefined && (keyId === auth.keyId || keyId === auth.secondKeyId));
}

export function isKeyId(value: unknown): value is string {
  return typeof value === 'string' && isId(value);
}

export function requireMultisigAccount(account: AccountRecord | undefined): asserts account is AccountRecord {
  const auth = account?.authentication;
  if (!auth || ((auth.state === 'key' || auth.state === 'key_and_second') && !auth.keyId)
    || (auth.state === 'key_and_second' && !auth.secondKeyId)) {
    throw new PreSignRefusal('The network did not return the full signing requirements.');
  }
}

type MultisigMember = KeyHolder & { readonly publicKey: string; readonly keyId: string };

export function multisigRequest(platform: WalletPlatform, threshold: number, selected: readonly MultisigMember[], memo: string,
  stillHeld: () => boolean): GuardedRequest {
  const members = selected.map(member => ({ ...member }));
  if (members.length < 2 || members.length > 5) throw new Error('A multisig account has 2 to 5 members.');
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > members.length) throw new Error('The number of signatures needed is from 1 to the number of members.');
  need(members.every(member => isKeyId(member.keyId)));
  if (new Set(members.map(member => member.publicKey)).size !== members.length
    || new Set(members.map(member => member.keyId)).size !== members.length) throw new Error('Each member must be a different key.');
  let account: AccountRecord | undefined;
  function checkMembers(current: AccountRecord) {
    if (!stillHeld()) throw new PreSignRefusal('This wallet’s key could not be checked.');
    if (members.some(member => isAccountKey(current, member.address, member.keyId))) {
      throw new PreSignRefusal('A member already holds a key of this account. Choose a different member and review again.');
    }
  }
  return build(platform, 'id_draft_multisig_register', { threshold, members: JSON.stringify(members.map(member => member.publicKey)) }, memo, 'multisig-register', (op) => {
    const ids = Array.isArray(op['members']) ? op['members'] as unknown[] : [];
    need(op['threshold'] === threshold && op['memberCount'] === members.length && ids.length === members.length);
    need(members.every((member, index) => ids[index] === member.keyId));
    const current = account;
    requireMultisigAccount(current);
    checkMembers(current);
    return {
      title: `Make this account ${threshold} of ${members.length}`, rootDebit: 0n,
      rows: [{ label: 'Signatures needed', value: `${threshold} of ${members.length}` },
        ...members.map((member, index) => ({ label: `Member ${index + 1}`, value: member.name, note: `${member.address} · key id ${member.keyId}` })),
        { label: 'What it means', value: `From the next block on, this account is signed by ${threshold} of these ${members.length} keys together. If fewer than ${threshold} of the keys are kept, the funds in this account can never be moved. Keep every member wallet and its recovery words.` }],
    };
  }, undefined, {
    precheck: async (reader, address) => {
      account = await readAccountRecord(reader, address).catch(() => undefined);
      requireMultisigAccount(account);
    },
    verifyMembers: async (reader, address) => {
      const reviewed = account;
      requireMultisigAccount(reviewed);
      const current = await readAccountRecord(reader, address).catch(() => undefined);
      requireMultisigAccount(current);
      checkMembers(current);
      if (current.address !== reviewed.address || current.height < reviewed.height || current.nonce !== reviewed.nonce || current.mempoolNonce !== reviewed.mempoolNonce
        || JSON.stringify(current.authentication) !== JSON.stringify(reviewed.authentication)) {
        throw new PreSignRefusal('The details changed after the preview. Nothing was signed. Review the transaction again.');
      }
    },
  });
}

// ---- the validator's own transactions (desktop only) -----------------------------------------------------

export type ValidatorSlot = 'consensus' | 'node';

/** Updates one key of this account's validator to the key of a wallet that is open. The mobile and browser wallets have no such command. */
export function validatorUpdateRequest(platform: WalletPlatform, slot: ValidatorSlot, holder: SelectedKey, memo: string): GuardedRequest {
  const key = keyCheck(holder);
  return build(platform, 'id_draft_validator_update', { slot, newKey: holder.handle }, memo, 'validator-update', (op) => {
    need(op['slot'] === slot);
    const keyId = key.verify(op['keyId']);
    return {
      title: `Change the ${slot} key of your validator`, rootDebit: 0n,
      rows: [{ label: 'Key to change', value: slot === 'consensus' ? 'Consensus key (signs blocks)' : 'Node key (names the node to its peers)' },
        { label: 'New key from', value: holder.name, note: holder.address }, { label: 'New key id', value: keyId, mono: true },
        { label: 'What it means', value: slot === 'consensus'
          ? 'The new consensus key does not sign at the next block: it takes over at a round boundary, some blocks after this one is included. Your forger must run with the matching key file by then, or this validator stops signing. Keep the wallet that holds the new key and its recovery words.'
          : 'The new node key names your node to its peers once this transaction is included. Your relay must run with the matching key file, or it cannot connect. Keep the wallet that holds the new key and its recovery words.' }],
    };
  }, key.before);
}

/** Declares how much of this validator's rewards go to its voters, how often they are paid, and from which address. */
export function shareDeclareRequest(platform: WalletPlatform, shareText: string, intervalDays: number, payout: string, memo: string, addressCheck: (text: string) => string | null): GuardedRequest {
  const percent = shareText.trim().replace(',', '.');
  if (!/^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/.test(percent)) throw new Error('Enter the share of the rewards as a percentage from 0 to 100, with at most two decimals.');
  const [whole, fraction = ''] = percent.split('.');
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (basisPoints > 10_000) throw new Error('The share of the rewards is at most 100 percent.');
  if (intervalDays !== 1 && intervalDays !== 7) throw new Error('Rewards are paid every day or every 7 days.');
  const address = payout.trim();
  const problem = addressCheck(address);
  if (problem) throw new Error(problem);
  return build(platform, 'id_draft_share_declare', { shareBasisPoints: basisPoints, intervalDays, payout: address }, memo, 'share-declare', (op) => {
    need(op['shareBasisPoints'] === basisPoints && op['intervalDays'] === intervalDays && op['payout'] === address);
    return {
      title: 'Declare how this validator shares its rewards', rootDebit: 0n,
      rows: [{ label: 'Share for voters', value: `${percent} percent`, note: `${basisPoints} of 10,000 basis points` }, { label: 'Paid every', value: intervalDays === 1 ? 'day' : '7 days' },
        { label: 'Paid from', value: address, mono: true },
        { label: 'What it means', value: 'From the next payout round, this share of what the validator earns is paid to the accounts that vote for it, from the address above. The address must hold the funds when a payout is due.' }],
    };
  });
}
