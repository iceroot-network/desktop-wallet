// The node reads of the asset group, the locks and the account's keys, which the shared reader does not make: the raw
// account details (the plugin builds the signer of an account from them), the network's asset-release facts, the open
// locks of an account, one asset and the assets an account made, and the history with the body of every kind of
// transaction. Reads only: nothing here signs or sends. Each answer is read by shape and refused when it does not fit
// (a `ChainError`), as the shared reader does.

import { readUnits } from './amount';
import { ChainError, postRead } from './shared/wallet-ops/heartwood';
import type { HeartwoodReader } from './shared/wallet-ops/heartwood';

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
function bad(what: string): never { throw new ChainError('bad-answer', "The node's answer was not in the expected form.", { what }); }
const rec = (value: unknown, what: string): Json => (isRecord(value) ? value : bad(what));
const list = (value: unknown, what: string): unknown[] => (Array.isArray(value) ? value : bad(what));
const text = (value: unknown, what: string): string => (typeof value === 'string' ? value : bad(what));
const count = (value: unknown, what: string): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : bad(what));
const units = (value: unknown, what: string): bigint => readUnits(value) ?? bad(what);
const hash = (value: unknown, what: string): string => (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : bad(what));

/** One request to the relay or to the indexer, named by the network the reader already knows. */
export async function ask(reader: HeartwoodReader, to: 'relay' | 'indexer', route: string, extra: Json = {}): Promise<Json> {
  if (reader.networkName === null) await reader.configuration();
  const base = to === 'relay' ? reader.target.relay : reader.target.indexer;
  if (base === null) throw new ChainError('unavailable', 'No indexer address is set for this network.');
  return rec(await postRead(reader.post, base, route, { network_identifier: { blockchain: 'iceroot', network: reader.networkName ?? '' }, ...extra }), route);
}

// ---- the network's facts ------------------------------------------------------------------------

export type AssetRelease = {
  readonly assets: boolean;
  readonly timeLocks: boolean;
  readonly htlc: boolean;
  readonly swaps: boolean;
  /** The network epoch in seconds since 1970, and the seconds one slot lasts: an unlock slot is (time - epoch) / blockTime. */
  readonly epochUnix: number;
  readonly blockTime: number;
  /** Distinguish an explicit network clock from the fallback used by older replies. */
  readonly blockTimeKnown?: boolean;
  /** A missing feature group predates lock support. Partial or malformed groups are inconclusive. */
  readonly lockFeaturesKnown?: boolean;
  /** A time-locked entry is at least this many whole units of its asset, or null when the network states none. */
  readonly minEntryWholeUnits: bigint | null;
  /** A hash lock's expiry is at least this many blocks away, or null when the network states none. */
  readonly minLockBlocks: number | null;
  readonly burnMinimum: bigint | null;
  /** What registering a name adds to the network fee, in base units (the minimum fee times the bytes the network adds), or null when the network states no fee schedule. */
  readonly nameRegisterSurcharge: bigint | null;
  /** The same for claiming a name. */
  readonly nameClaimSurcharge: bigint | null;
  /** The fee component for declaring the validator's reward share. */
  readonly shareDeclareSurcharge?: bigint | null;
  /** The slots of one round (the active validators), or null when the network states none: a time lock opens only after the end of the current round. */
  readonly roundSlots: number | null;
};

/** What the next block accepts of the asset release, and the clock the time locks are counted by. */
export async function readRelease(reader: HeartwoodReader): Promise<AssetRelease> {
  const answer = await ask(reader, 'relay', '/network/configuration');
  const milestone = isRecord(answer['milestone']) ? answer['milestone'] : {};
  const seedbed = isRecord(answer['seedbed']) ? answer['seedbed'] : {};
  const flag = (name: string) => seedbed[name] === true;
  const optionalUnits = (value: unknown) => (typeof value === 'string' && /^[0-9]{1,40}$/.test(value) ? BigInt(value) : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null);
  const blockTime = typeof milestone['blockTime'] === 'number' && milestone['blockTime'] >= 1 ? milestone['blockTime'] : 8;
  const minLock = optionalUnits(milestone['htlc.minLockBlocks']);
  // The surcharge is what the network adds for the kind of transaction: its minimum fee times the bytes it counts for it.
  // A schedule that lists no such bytes adds nothing; no schedule at all is unknown, never zero.
  const minFee = optionalUnits(milestone['dynamicFees.minFee']);
  const addon = milestone['dynamicFees.addonBytes'];
  const surcharge = (key: string): bigint | null => {
    if (minFee === null || !isRecord(addon)) return null;
    const bytes = addon[key] === undefined ? 0n : optionalUnits(addon[key]);
    return bytes === null ? null : minFee * bytes;
  };
  return {
    assets: flag('assets'), timeLocks: flag('time_locks'), htlc: flag('htlc'), swaps: flag('swaps'),
    epochUnix: count(answer['epoch_unix'], 'epoch_unix'), blockTime,
    blockTimeKnown: Number.isSafeInteger(blockTime) && milestone['blockTime'] === blockTime,
    lockFeaturesKnown: !Object.hasOwn(answer, 'seedbed')
      || ['assets', 'time_locks', 'htlc', 'swaps'].every(name => typeof seedbed[name] === 'boolean'),
    minEntryWholeUnits: optionalUnits(milestone['timeLocks.minEntryWholeUnits']),
    minLockBlocks: minLock === null ? null : Number(minLock),
    burnMinimum: optionalUnits(milestone['burn.minimumAmount']),
    nameRegisterSurcharge: surcharge('nameRegister'), nameClaimSurcharge: surcharge('nameClaim'),
    shareDeclareSurcharge: surcharge('shareDeclare'),
    roundSlots: typeof milestone['activeValidators'] === 'number' && Number.isSafeInteger(milestone['activeValidators']) && milestone['activeValidators'] >= 1 ? milestone['activeValidators'] : null,
  };
}

// ---- the account --------------------------------------------------------------------------------

export type AuthState = 'none' | 'key' | 'key_and_second' | 'multisig';
export type Authentication = {
  readonly state: AuthState;
  readonly keyId?: string;
  readonly secondKeyId?: string;
  readonly threshold?: number;
  readonly members: readonly { readonly member: number; readonly keyId: string }[];
};
export type AccountRecord = {
  readonly address: string;
  /** The confirmed nonce: a swap offer binds to it. */
  readonly nonce: bigint;
  readonly mempoolNonce: bigint;
  readonly authentication: Authentication;
  /** The height the answer was read at; the next block is one more. */
  readonly height: number;
  /** The record as the plugin reads it to make the signer: the address and the authentication, as the node wrote them. */
  readonly signerJson: string;
};

/** Offers and name permissions both depend on the holder's confirmed nonce. */
export function requireNoPending(record: Pick<AccountRecord, 'nonce' | 'mempoolNonce'>, action: 'Make the offer' | 'Give the permission') {
  if (record.mempoolNonce !== record.nonce) throw new Error(`You have a transaction waiting to confirm. ${action} once it is in a block.`);
}

/** The account's record: nonces and how it authenticates (`/account/details`). */
export async function readAccountRecord(reader: HeartwoodReader, address: string): Promise<AccountRecord> {
  const answer = await ask(reader, 'relay', '/account/details', { account_identifier: { address } });
  return parseAccountRecord(answer, address);
}

export function parseAccountRecord(answer: Json, address: string): AccountRecord {
  if (answer['address'] !== address) bad('address');
  const auth = rec(answer['authentication'], 'authentication');
  const state = text(auth['state'], 'state');
  if (state !== 'none' && state !== 'key' && state !== 'key_and_second' && state !== 'multisig') bad('state');
  const members = auth['members'] === undefined ? [] : list(auth['members'], 'members').map(entry => {
    const item = rec(entry, 'members[]');
    return { member: count(item['member'], 'member'), keyId: hash(item['key_id'], 'key_id') };
  });
  const optionalHash = (name: string) => (auth[name] === undefined ? undefined : hash(auth[name], name));
  const authentication: Authentication = {
    state, keyId: optionalHash('key_id'), secondKeyId: optionalHash('second_key_id'),
    threshold: auth['threshold'] === undefined ? undefined : count(auth['threshold'], 'threshold'), members,
  };
  const stamp = rec(answer['block_identifier'], 'block_identifier');
  const wire: Json = { address, authentication: auth };
  return {
    address, nonce: units(answer['nonce'], 'nonce'), mempoolNonce: units(answer['mempool_nonce'], 'mempool_nonce'),
    authentication, height: count(stamp['index'], 'index'), signerJson: JSON.stringify(wire),
  };
}

// ---- assets ---------------------------------------------------------------------------------------

export type Authority =
  | { readonly kind: 'held'; readonly holder: string; readonly pending: string | null }
  | { readonly kind: 'renounced' }
  | { readonly kind: 'protocol' };
export type AssetInfo = {
  readonly id: string;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  readonly supply: bigint;
  readonly authority: Authority;
  readonly metadata: { readonly uri: string; readonly contentHash: string } | null;
  readonly creator: string | null;
};

function readCurrency(value: unknown): { id: string; symbol: string; decimals: number } {
  const currency = rec(value, 'currency');
  const metadata = rec(currency['metadata'], 'currency.metadata');
  const decimals = count(currency['decimals'], 'decimals');
  if (decimals > 18) bad('decimals');
  return { id: hash(metadata['asset_id'], 'asset_id'), symbol: text(currency['symbol'], 'symbol'), decimals };
}

/** Read the offer maker and its spendable units from one block, then confirm that block is still current. */
export async function readOfferMaker(reader: HeartwoodReader, address: string, asset: { id: string; symbol: string; decimals: number }) {
  const reply = await ask(reader, 'relay', '/account/details', { account_identifier: { address } });
  const record = parseAccountRecord(reply, address);
  const block = hash(rec(reply['block_identifier'], 'block_identifier')['hash'], 'hash');
  const native = '0'.repeat(64);
  let previous = '';
  let available = 0n;
  const rows = list(reply['balances'], 'balances');
  if (reply['exists'] !== true || !rows.length) bad('maker account');
  for (const row of rows) {
    const item = rec(row, 'balances[]');
    const currency = readCurrency(item['currency']);
    const amount = units(item['value'], 'balance');
    // Without a currency filter the relay lists ROOT first, then each holding once in asset id order.
    if ((!previous && currency.id !== native) || currency.id <= previous) bad('balances');
    previous = currency.id;
    if (currency.id !== asset.id) continue;
    if (currency.decimals !== asset.decimals || currency.symbol !== asset.symbol) bad('currency');
    available = amount;
  }
  const tip = await reader.status();
  if (!tip.synced || tip.height !== record.height || tip.hash !== block) bad('maker block');
  return { record, available };
}

function readAsset(value: unknown): AssetInfo {
  const asset = rec(value, 'asset');
  const currency = readCurrency(asset['currency']);
  const authorities = asset['authorities'];
  let authority: Authority = { kind: 'protocol' };
  if (authorities === 'renounced') authority = { kind: 'renounced' };
  else if (isRecord(authorities) && isRecord(authorities['asset'])) {
    const held = authorities['asset'];
    authority = { kind: 'held', holder: text(held['holder'], 'holder'), pending: held['pending'] == null ? null : text(held['pending'], 'pending') };
  } else if (isRecord(authorities) && authorities['asset'] === 'renounced') authority = { kind: 'renounced' };
  const pointer = asset['metadata'];
  const created = isRecord(asset['created']) ? asset['created'] : null;
  return {
    ...currency, name: typeof asset['name'] === 'string' ? asset['name'] : currency.symbol, supply: units(asset['supply'], 'supply'), authority,
    metadata: isRecord(pointer) ? { uri: text(pointer['uri'], 'uri'), contentHash: hash(pointer['content_hash'], 'content_hash') } : null,
    creator: created && typeof created['creator'] === 'string' ? created['creator'] : null,
  };
}

/** One asset by its id: its symbol, decimals, name and who holds its authority. */
export async function readAssetInfo(reader: HeartwoodReader, id: string): Promise<AssetInfo> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('An asset id is 64 digits, 0 to 9 and a to f.');
  const answer = await ask(reader, 'relay', '/asset', { asset_id: id });
  const asset = readAsset(answer['asset']);
  if (asset.id !== id) bad('asset_id');
  return asset;
}

/** A slice of assets returned by `/asset/list`, with pagination cursor and total count. */
export type AssetListPage = { readonly assets: AssetInfo[]; readonly next: number | null; readonly total: number };

async function readAssetListFrom(reader: HeartwoodReader, filter: Json, from = 0): Promise<AssetListPage> {
  const found: AssetInfo[] = [];
  let offset = from;
  let next: number | null = null;
  let total = from;
  for (let page = 0; page < 3; page += 1) {
    const answer = await ask(reader, 'relay', '/asset/list', { ...filter, offset, limit: 100 });
    const entries = list(answer['assets'], 'assets');
    const end = offset + entries.length;
    const reported = answer['total_count'] === undefined ? end : count(answer['total_count'], 'total_count');
    if (entries.length > 100 || !Number.isSafeInteger(end) || reported < end) bad('assets');
    if (page > 0 && reported !== total) bad('total_count');
    total = reported;
    // An incomplete list must continue at the first unread asset.
    next = end < total ? end : null;
    if ((answer['next_offset'] ?? null) !== next || (next !== null && entries.length === 0)) bad('next_offset');
    for (const item of entries) found.push(readAsset(item));
    if (next === null) break;
    offset = next;
  }
  return { assets: found, next, total };
}

/** Issuance history of an account, from `from` on (up to three pages of 100). */
export async function readCreatedAssetsFrom(reader: HeartwoodReader, address: string, from = 0): Promise<AssetListPage> {
  return readAssetListFrom(reader, { creator: address }, from);
}

/** The assets an account created, newest pages first read to the end (at most 300). */
export async function readCreatedAssets(reader: HeartwoodReader, address: string): Promise<AssetInfo[]> {
  return (await readCreatedAssetsFrom(reader, address)).assets;
}

export type AuthorityRoleFilter = 'holder' | 'pending';
export type AuthorityAssetsResult = ({ readonly supported: true } & AssetListPage) | { readonly supported: false };

function isUnsupportedAuthorityLookup(reason: unknown): boolean {
  if (!(reason instanceof ChainError) && (typeof reason !== 'object' || reason === null)) return false;
  const { code, details } = reason as { code?: unknown; details?: Record<string, unknown> };
  if (code !== 'refused') return false;
  const status = details?.['status'];
  const nodeCode = details?.['nodeCode'];
  return (typeof status === 'number' && (status === 400 || status === 404 || status === 422 || status === 501))
    || (typeof nodeCode === 'string' && /^(unknown_field|unsupported|bad_request|invalid_request|route_not_found)$/i.test(nodeCode));
}

/**
 * Forward-compatible lookup of assets whose authority an account holds or has been offered.
 * Returns `{ supported: false }` when the connected node does not yet expose authority list filters
 * (or ignores unknown filters and returns non-matching entries).
 */
export async function readAuthorityAssetsFrom(reader: HeartwoodReader, address: string, role: AuthorityRoleFilter, from = 0): Promise<AuthorityAssetsResult> {
  const filter = role === 'holder' ? { holder: address } : { pending: address };
  try {
    const page = await readAssetListFrom(reader, filter, from);
    const matches = page.assets.every(asset =>
      asset.authority.kind === 'held'
      && (role === 'holder' ? asset.authority.holder === address : asset.authority.pending === address));
    if (!matches) return { supported: false };
    return { supported: true, ...page };
  } catch (reason) {
    if (isUnsupportedAuthorityLookup(reason)) return { supported: false };
    throw reason;
  }
}

const utf8Encoder = new TextEncoder();

function exitMemo(value: unknown): string {
  const memo = rec(value, 'memo');
  const memoText = text(memo['text'], 'memo.text');
  const memoHex = text(memo['hex'], 'memo.hex');
  const bytes = utf8Encoder.encode(memoText);
  if (memoHex.length !== bytes.length * 2 || !/^[0-9a-f]*$/.test(memoHex)) bad('memo.hex');
  for (let i = 0; i < bytes.length; i += 1) {
    if (Number.parseInt(memoHex.slice(i * 2, i * 2 + 2), 16) !== bytes[i]) bad('memo.text');
  }
  return memoText;
}

export type AssetExit = { readonly id: string; readonly height: number; readonly sender: string; readonly amount: bigint; readonly destination: string };
/** What left the chain through the exit of an asset: the amounts and the destinations their memos name (the chain checks none). */
export async function readAssetExits(reader: HeartwoodReader, id: string): Promise<{ readonly migratedOut: bigint; readonly exits: AssetExit[] }> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('An asset id is 64 digits, 0 to 9 and a to f.');
  const answer = await ask(reader, 'relay', '/asset/exits', { asset_id: id, offset: 0, limit: 50 });
  if (hash(answer['asset_id'], 'asset_id') !== id) bad('asset_id');
  const migratedOut = units(answer['migrated_out'], 'migrated_out');
  const entries = list(answer['exits'], 'exits');
  const total = answer['total_count'] === undefined ? undefined : count(answer['total_count'], 'total_count');
  if (entries.length > 50 || (total !== undefined && total < entries.length)) bad('exits');
  if (total !== undefined) {
    const next = entries.length < total ? entries.length : null;
    if ((answer['next_offset'] ?? null) !== next || (next !== null && entries.length === 0)) bad('next_offset');
  }
  let listed = 0n;
  const exits = entries.map((entry): AssetExit => {
    const item = rec(entry, 'exits[]');
    const amount = units(item['amount'], 'amount');
    listed += amount;
    return {
      id: hash(rec(item['transaction_identifier'], 'transaction_identifier')['hash'], 'hash'),
      height: count(item['height'], 'height'),
      sender: text(item['sender'], 'sender'),
      amount,
      destination: exitMemo(item['memo']),
    };
  });
  if (listed > migratedOut || (total === entries.length && listed !== migratedOut)) bad('migrated_out');
  return { migratedOut, exits };
}

// ---- locks ----------------------------------------------------------------------------------------

export type LockKind = 'time-lock' | 'htlc';
export type LockRole = 'sender' | 'recipient';
type LockTerms = {
  readonly asset: { readonly id: string; readonly symbol: string; readonly decimals: number };
  readonly amount: bigint;
  readonly sender: string;
  readonly recipient: string;
};

export type AccountLock = LockTerms & {
  readonly id: string;
  readonly kind: LockKind;
  readonly role: LockRole;
  readonly claimableNow: boolean;
};

function lockTerms(item: Json): LockTerms {
  const asset = readCurrency(item['currency']);
  const amount = units(item['amount'], 'amount');
  const sender = text(item['sender'], 'sender');
  const recipient = text(item['recipient'], 'recipient');
  if (!sender || !recipient || !amount) bad('lock');
  if (asset.id === '0'.repeat(64) && (asset.symbol !== 'ROOT' || asset.decimals !== 18)) bad('currency');
  return { asset, amount, sender, recipient };
}

/** Some of the open locks of an account, from `offset` on: up to three pages of a hundred. `next` is where the rest starts (null when there is no more), `total` how many the node counts. */
export type AccountLocks = { readonly locks: AccountLock[]; readonly next: number | null; readonly total: number };

export async function readAccountLocksFrom(reader: HeartwoodReader, address: string, filter: { role?: LockRole; kind?: LockKind } = {}, from = 0, beforePage?: () => void): Promise<AccountLocks> {
  const found: AccountLock[] = [];
  const seen = new Set<string>();
  let offset = from;
  let next: number | null = null;
  let total = from;
  for (let page = 0; page < 3; page += 1) {
    beforePage?.();
    const answer = await ask(reader, 'relay', '/account/locks', { account_identifier: { address }, ...filter, offset, limit: 100 });
    const entries = list(answer['locks'], 'locks');
    const end = offset + entries.length;
    const reported = answer['total_count'] === undefined ? end : count(answer['total_count'], 'total_count');
    if (entries.length > 100 || !Number.isSafeInteger(end) || (entries.length > 0 && reported < end)) bad('locks');
    if (page > 0 && reported !== total) bad('total_count');
    total = reported;
    // The relay must supply the next contiguous offset exactly when more locks remain.
    next = end < total ? end : null;
    if ((answer['next_offset'] ?? null) !== next || (next !== null && entries.length === 0)) bad('next_offset');
    for (const entry of entries) {
      const item = rec(entry, 'locks[]');
      const kind = text(item['kind'], 'kind');
      const role = text(item['role'], 'role');
      if ((kind !== 'time-lock' && kind !== 'htlc') || (role !== 'sender' && role !== 'recipient')) bad('lock');
      if (role === 'recipient' && kind === 'htlc' && typeof item['claimable_now'] !== 'boolean') bad('claimable_now');
      if ((filter.kind && kind !== filter.kind) || (filter.role && role !== filter.role)) bad('lock');
      const id = hash(item['lock_id'], 'lock_id');
      const terms = lockTerms(item);
      // A transfer to the same account is listed once for each role.
      const key = role + id;
      if (terms[role] !== address || seen.has(key) || (item['state'] !== undefined && item['state'] !== 'open')) bad('lock');
      seen.add(key);
      found.push({ ...terms, id, kind, role, claimableNow: item['claimable_now'] === true });
    }
    if (next === null) break;
    offset = next;
  }
  return { locks: found, next, total };
}

/** The open locks of an account, by role and kind (the first 300). A lock the account holds in both roles is listed once for each. */
export async function readAccountLocks(reader: HeartwoodReader, address: string, filter: { role?: LockRole; kind?: LockKind } = {}): Promise<AccountLock[]> {
  return (await readAccountLocksFrom(reader, address, filter)).locks;
}

export type LockDetail = {
  /** Older history records can identify a transaction without enough data to authorize a lock action. */
  readonly terms: LockTerms | null;
  readonly id: string;
  readonly kind: LockKind;
  readonly state: 'open' | 'claimed' | 'refunded';
  /** The first claimable slot and its start in seconds since the network epoch. */
  readonly unlockSlot: number | null;
  readonly unlockTime: number | null;
  readonly hashLock: string | null;
  readonly expiryHeight: number | null;
  /** A hash lock: whether the finalized height has reached the expiry, so the sender may refund. */
  readonly expiryFinal: boolean | null;
  readonly secret: string | null;
  /** The transaction that opened the lock, when the node says. */
  readonly createdBy: string | null;
};

/** One lock by its id: the unlock slot of a time lock, the hash and expiry of a hash lock. */
export async function readLock(reader: HeartwoodReader, id: string): Promise<LockDetail> {
  const answer = await ask(reader, 'relay', '/lock', { lock_id: id });
  const detail = parseLock(answer['lock']);
  if (detail.id !== id) bad('lock_id');
  return detail;
}

function parseLock(value: unknown): LockDetail {
  const lock = rec(value, 'lock');
  const id = hash(lock['lock_id'], 'lock_id');
  const kind = text(lock['kind'], 'kind');
  const state = text(lock['state'], 'state');
  if ((kind !== 'time-lock' && kind !== 'htlc') || (state !== 'open' && state !== 'claimed' && state !== 'refunded')) bad('lock');
  const optional = <T,>(value: unknown, read: (item: unknown) => T): T | null => (value == null ? null : read(value));
  return {
    id, kind, state,
    terms: lock['currency'] == null || lock['amount'] == null || lock['sender'] == null || lock['recipient'] == null
      ? null : lockTerms(lock),
    unlockSlot: optional(lock['unlock_slot'], value => {
      const slot = count(value, 'unlock_slot');
      return slot <= 0xffffffff ? slot : bad('unlock_slot');
    }),
    unlockTime: optional(lock['unlock_time'], value => count(value, 'unlock_time')),
    hashLock: optional(lock['hash_lock'], value => hash(value, 'hash_lock')),
    expiryHeight: optional(lock['expiry_height'], value => count(value, 'expiry_height')),
    expiryFinal: typeof lock['expiry_final'] === 'boolean' ? lock['expiry_final'] : null,
    secret: optional(lock['secret'], value => hash(value, 'secret')),
    createdBy: isRecord(lock['created']) && isRecord(lock['created']['transaction_identifier']) && typeof lock['created']['transaction_identifier']['hash'] === 'string' && /^[0-9a-f]{64}$/.test(lock['created']['transaction_identifier']['hash'])
      ? lock['created']['transaction_identifier']['hash'] : null,
  };
}

/** Opening times for display only. The relay still determines which rows are open and claimable. */
export async function readTimeLockPage(reader: HeartwoodReader, address: string, role: LockRole, offset: number) {
  const reply = await ask(reader, 'indexer', '/lock/list', { [role]: address, kind: 'time-lock', state: 'open', offset, limit: 100 });
  const rows = list(reply['locks'], 'locks');
  const total = count(reply['total_count'], 'total_count');
  const end = offset + rows.length;
  const next = end < total ? end : null;
  if (rows.length > 100 || end > total || (next !== null && !rows.length) || (reply['next_offset'] ?? null) !== next) bad('locks');
  const locks = rows.map(parseLock);
  if (new Set(locks.map(row => row.id)).size !== locks.length ||
      locks.some(row => row.kind !== 'time-lock' || row.state !== 'open' || row.terms?.[role] !== address)) bad('lock');
  return { locks, next, total };
}

// ---- time ----------------------------------------------------------------------------------------

/** The unlock slot of a clock time (seconds since 1970): `(time - epoch) / blockTime`, rounded up so the lock is never earlier than asked. */
export function slotAt(unixSeconds: number, release: Pick<AssetRelease, 'epochUnix' | 'blockTime'>): number {
  return Math.ceil((unixSeconds - release.epochUnix) / release.blockTime);
}
/** The clock time (seconds since 1970) a slot starts at. */
export function slotTime(slot: number, release: Pick<AssetRelease, 'epochUnix' | 'blockTime'>): number {
  return release.epochUnix + slot * release.blockTime;
}
