// The activity list in words, for every kind of transaction the network has: the headline (what happened, with the
// amount and the asset), who the other side was, and the details the body and the operations of the transaction carry
// (assets, locks, offers, keys). It reads the indexer's own answer for `/search/transactions` (api.md sections 3 and 6);
// it never signs or sends. A kind this file does not know is shown by its name, with its sender and fee.

import { ask, slotTime } from './chainReads';
import { addressProblemFor, lockPayoutDirection } from './heartwood';
import type { AssetRelease } from './chainReads';
import { lookAlikeWarning, valueText } from './shared/wallet-ops/assetText';
import { exactAmount } from './shared/wallet-ops/pqOperations';
import { transactionFinality, type HeartwoodReader } from './shared/wallet-ops/heartwood';
import { formatCalendarDate, parseTimestamp, readCalendarMode, type CalendarMode } from './calendar';
import { paidBlockHeights, readPayoutSources, type PayoutSource } from './blockPayout';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const asRecord = (value: unknown): Json => (isRecord(value) ? value : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
const ROOT_ASSET = '0'.repeat(64);

export type ActivityLine = { readonly label: string; readonly value: string; readonly mono?: boolean; readonly address?: string };
export type ActivityRow = {
  readonly id: string;
  readonly height: number;
  /** The operation's name, such as TRANSFER. */
  readonly type: string;
  readonly sender: string;
  readonly fee: bigint;
  readonly memo: string;
  readonly finalized: boolean | null;
  readonly headline: string;
  readonly direction: 'sent' | 'received' | 'to-self' | 'other';
  readonly lines: readonly ActivityLine[];
  readonly timestampMs?: number;
  /** Asset id associated with an asset issuance, metadata update, or authority transaction, for direct management navigation. */
  readonly assetId?: string;
};
export type ActivityPage = { readonly rows: readonly ActivityRow[]; readonly total: number; readonly nextOffset: number | null };

const LABELS: Readonly<Record<string, string>> = {
  GENESIS_ISSUE: 'Genesis issue', TRANSFER: 'Transfer', BURN: 'Burn', VOTE: 'Vote', NAME_REGISTER: 'Name registered', NAME_CLAIM: 'Name claimed',
  ASSET_CREATE: 'Asset created', ASSET_METADATA_UPDATE: 'Asset metadata changed', AUTHORITY_PROPOSE: 'Asset authority offered',
  AUTHORITY_ACCEPT: 'Asset authority accepted', AUTHORITY_CANCEL: 'Asset authority offer withdrawn', AUTHORITY_RENOUNCE: 'Asset authority renounced',
  ASSET_EXIT: 'Asset exit', TIME_LOCK_TRANSFER: 'Time-locked transfer', TIME_LOCK_CLAIM: 'Time lock claimed', HTLC_LOCK: 'Hash lock opened',
  HTLC_CLAIM: 'Hash lock claimed', HTLC_REFUND: 'Hash lock refunded', SWAP: 'Swap', SECOND_KEY_REGISTER: 'Second key registered',
  KEY_ROTATE: 'Key replaced', MULTISIG_REGISTER: 'Multisig registered', VALIDATOR_REGISTER: 'Validator registered', VALIDATOR_RESIGN: 'Validator resigned',
  VALIDATOR_UPDATE: 'Validator key changed', SHARE_DECLARE: 'Reward share declared', EVIDENCE: 'Finality evidence',
  BLOCK_REWARD: 'Block reward', BLOCK_FEE_SHARE: 'Fee share', BLOCK_PAYOUT: 'Block payout', BLOCK_DONATION: 'Protocol-level funding',
};

/** The words for an operation's name; an unknown name is written out in plain letters. */
export function typeLabel(type: string, resignation?: unknown): string {
  if (type === 'VALIDATOR_RESIGN') {
    if (resignation === 'revoke') return 'Resignation revoked';
    if (resignation === 'temporary') return 'Validator resigned for now';
    if (resignation === 'permanent') return 'Validator resigned for good';
  }
  const known = LABELS[type.toUpperCase()];
  if (known) return known;
  const words = type.toLowerCase().split('_').filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join(' ');
  return words || 'Transaction';
}

type Currency = { readonly id: string; readonly symbol: string; readonly decimals: number };
function assetDecimals(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 18;
}

function currencyOf(value: unknown, ticker: string): Currency | null {
  const currency = asRecord(value);
  const id = asRecord(currency['metadata'])['asset_id'];
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) return null;
  const decimals = currency['decimals'];
  return assetDecimals(decimals)
    ? { id, symbol: id === ROOT_ASSET ? ticker : asText(currency['symbol'], '?'), decimals } : null;
}

const unitsOf = (value: unknown): bigint | null => (typeof value === 'string' && /^-?(0|[1-9][0-9]{0,40})$/.test(value) ? BigInt(value) : null);
/** An amount: the coin with its ticker alone, any other asset with its short id and the words "named by its creator" (so a made asset never reads like the coin). */
const show = (amount: bigint, currency: Currency | null): string => (currency ? valueText(currency, currency.symbol, exactAmount(amount, currency.decimals)) : `${amount} base units`);
const shortId = (value: string): string => (value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value);
const keyShort = (value: unknown): string => (typeof value === 'string' && value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : asText(value, '?'));

type Op = { readonly type: string; readonly address: string; readonly amount: bigint | null; readonly currency: Currency | null; readonly metadata: Json };
function operationsOf(transaction: Json, ticker: string): Op[] {
  return asList(transaction['operations']).map((raw): Op => {
    const op = asRecord(raw);
    const amount = asRecord(op['amount']);
    return {
      type: asText(op['type']), address: asText(asRecord(op['account'])['address']), amount: unitsOf(amount['value']),
      currency: currencyOf(amount['currency'], ticker), metadata: asRecord(op['metadata']),
    };
  });
}

/**
 * The slot of a time lock as a UTC date and time in the display calendar the holder chose (ISO, or IFC as Settings
 * offers it), when the network's clock is known; otherwise the slot number. The time is always UTC, and says so.
 */
export function unlockText(slot: unknown, release: Pick<AssetRelease, 'epochUnix' | 'blockTime'> | undefined, calendar: CalendarMode = readCalendarMode()): string {
  if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) return '?';
  // A block header holds a u32 count of seconds since the network epoch.
  if (!release || !Number.isInteger(release.blockTime) || release.blockTime < 1 || slot > Math.floor(0xffffffff / release.blockTime)) return `slot ${slot}`;
  const opens = parseTimestamp(slotTime(slot, release) * 1000);
  if (!opens) return `slot ${slot}`;
  return `${formatCalendarDate(opens, calendar)} ${opens.toISOString().slice(11, 16)} UTC`;
}

/**
 * The credits a block paid the viewer, from a block-level record (`metadata.kind` `block`): the producer's payout (its share of
 * the block reward and the block's fees, `REWARD`) and the donations (`DONATION`). The record has no sender, no type and no fee;
 * its id is the block's. Returns null when the record is not one of those or pays the viewer nothing (a block of reward 0 and no
 * fees credits every account 0: it is not a line of the history). A payout is a fee share when the block's reward is 0 and a block
 * reward when it is above 0 (`payouts`, by block height, from the block's header: blockPayout.ts); with no header it is a block payout.
 */
function describeBlockCredit(found: Json, transaction: Json, viewer: string, ticker: string, payouts: ReadonlyMap<number, PayoutSource>): ActivityRow | null {
  const block = asRecord(found['block_identifier']);
  const id = asText(asRecord(transaction['transaction_identifier'])['hash']);
  if (!/^[0-9a-f]{64}$/.test(id) || typeof block['index'] !== 'number') return null;
  const mine = operationsOf(transaction, ticker).filter(op => op.address === viewer && op.amount !== null && op.amount > 0n);
  const reward = mine.filter(op => op.type === 'REWARD');
  const donation = mine.filter(op => op.type === 'DONATION');
  const first = reward[0] ?? donation[0];
  if (!first) return null;
  const currency = first.currency ?? { id: ROOT_ASSET, symbol: ticker, decimals: 18 };
  const total = (entries: readonly Op[]) => entries.reduce((all, op) => all + (op.amount ?? 0n), 0n);
  const source = payouts.get(block['index']) ?? 'unknown';
  const type = reward.length === 0 ? 'BLOCK_DONATION' : source === 'fee_share' ? 'BLOCK_FEE_SHARE' : source === 'block_reward' ? 'BLOCK_REWARD' : 'BLOCK_PAYOUT';
  const lines: ActivityLine[] = [{ label: 'Block', value: String(block['index']) }];
  const paidFor = source === 'fee_share' ? 'your share of the fees of its transactions' : source === 'block_reward' ? 'your share of the block reward' : 'your share of the block reward and the fees of its transactions';
  lines.push({ label: 'Paid by', value: reward.length > 0 ? `the network, at the end of the block: ${paidFor}` : 'the network, at the end of the block' });
  if (reward.length > 0 && donation.length > 0) lines.push({ label: typeLabel('BLOCK_DONATION'), value: show(total(donation), currency) });
  const finalized = typeof found['finalized'] === 'boolean' ? found['finalized'] : null;
  const timestamp = typeof found['timestamp'] === 'number' ? found['timestamp'] : undefined;
  return {
    id, height: block['index'], type, sender: '', fee: 0n, memo: '', finalized, headline: `${typeLabel(type)} · ${show(reward.length > 0 ? total(reward) : total(donation), currency)}`,
    direction: 'received', lines, ...(timestamp !== undefined ? { timestampMs: timestamp } : {}),
  };
}

/**
 * Reads one transaction of the indexer's answer for the viewer at `viewer`. Returns null for an entry that is not one.
 * `ticker` is what the network's own coin is written as: the native asset (by its id) is shown with it, whatever symbol the indexer states.
 */
export function describeTransaction(item: unknown, viewer: string, release?: Pick<AssetRelease, 'epochUnix' | 'blockTime'>, ticker: string = 'ROOT', payouts: ReadonlyMap<number, PayoutSource> = new Map()): ActivityRow | null {
  const found = asRecord(item);
  const block = asRecord(found['block_identifier']);
  const transaction = asRecord(found['transaction']);
  const id = asText(asRecord(transaction['transaction_identifier'])['hash']);
  const meta = asRecord(transaction['metadata']);
  if (meta['kind'] === 'block') return describeBlockCredit(found, transaction, viewer, ticker, payouts);
  const type = asText(meta['type_name']);
  if (!/^[0-9a-f]{64}$/.test(id) || type === '' || typeof block['index'] !== 'number') return null;
  const sender = asText(meta['sender']);
  const body = asRecord(meta['body']);
  const ops = operationsOf(transaction, ticker).filter(op => op.type !== 'FEE');
  const feeText = asText(meta['fee'], '0');
  const fee = /^[0-9]{1,40}$/.test(feeText) ? BigInt(feeText) : 0n;
  const finality = transactionFinality(meta, found);
  const finalized = typeof finality === 'boolean' ? finality : null;
  const mine = sender === viewer;
  const lines: ActivityLine[] = [];
  const line = (label: string, value: string, mono = false) => lines.push({ label, value, mono });
  // Keep address fields distinct from other text, including memos and asset metadata.
  const account = (label: string, address: string, suffix = '') => lines.push({ label, address, value: address + suffix, mono: true });
  const asset = (idText: unknown): string => {
    const value = asText(idText);
    const seen = ops.find(op => op.currency?.id === value)?.currency;
    return value === ROOT_ASSET ? ticker : seen ? `${seen.symbol} · ${shortId(value)}` : shortId(value);
  };
  const credited = ops.filter(op => op.amount !== null && op.amount > 0n);
  const debited = ops.filter(op => op.amount !== null && op.amount < 0n);
  const mineIn = credited.filter(op => op.address === viewer);
  const sum = (entries: readonly Op[], sign = 1n) => entries.reduce((total, op) => total + (op.amount ?? 0n) * sign, 0n);
  let headline = typeLabel(type, body['kind']);
  let direction: ActivityRow['direction'] = lockPayoutDirection(type, sender, viewer, asList(transaction['operations']))
    ?? (mine ? 'sent' : mineIn.length > 0 ? 'received' : 'other');
  let assetId: string | undefined;
  const recordAssetId = (value: unknown) => {
    const text = asText(value);
    if (/^[0-9a-f]{64}$/.test(text) && text !== ROOT_ASSET) assetId = text;
  };

  switch (type) {
    case 'TRANSFER': {
      const outputs = asList(body['outputs']);
      const currency = ops.find(op => op.currency)?.currency ?? (asText(body['asset_id']) === ROOT_ASSET || body['asset_id'] === undefined ? { id: ROOT_ASSET, symbol: ticker, decimals: 18 } : null);
      const total = outputs.reduce<bigint>((all, output) => all + (unitsOf(asRecord(output)['amount']) ?? 0n), 0n);
      const toSelf = mine && outputs.length > 0 && outputs.every(output => asRecord(output)['recipient'] === viewer);
      direction = toSelf ? 'to-self' : mine ? 'sent' : mineIn.length > 0 ? 'received' : 'other';
      const shown = mine ? total : sum(mineIn);
      headline = `${direction === 'to-self' ? 'To yourself' : direction === 'sent' ? 'Sent' : direction === 'received' ? 'Received' : 'Transfer'} · ${show(shown, currency)}`;
      if (currency && currency.id !== ROOT_ASSET) line('Asset', `${currency.symbol} · ${currency.id}`, true);
      if (!mine) account('From', sender);
      outputs.forEach((output, index) => {
        const entry = asRecord(output);
        const amount = unitsOf(entry['amount']);
        if (mine || entry['recipient'] === viewer) account(outputs.length === 1 ? 'To' : `To (${index + 1})`, asText(entry['recipient']), ` · ${amount === null ? '?' : show(amount, currency)}`);
      });
      break;
    }
    case 'GENESIS_ISSUE': {
      const allocations = mineIn.filter(op => op.type === 'GENESIS_ISSUE');
      if (allocations.length) {
        const currency = allocations[0].currency ?? { id: ROOT_ASSET, symbol: ticker, decimals: 18 };
        headline = `Genesis issue · ${show(sum(allocations), currency)}`;
      }
      break;
    }
    case 'BURN': {
      const amount = unitsOf(body['amount']);
      const currency = ops.find(op => op.currency)?.currency ?? { id: ROOT_ASSET, symbol: ticker, decimals: 18 };
      headline = `Burned · ${amount === null ? '?' : show(amount, currency)}`;
      if (currency.id !== ROOT_ASSET) line('Asset', `${currency.symbol} · ${currency.id}`, true);
      break;
    }
    case 'VOTE': {
      const votes = asList(body['votes']);
      headline = votes.length === 0 ? 'Vote withdrawn' : `Vote for ${votes.length} validator${votes.length === 1 ? '' : 's'}`;
      for (const vote of votes) { const entry = asRecord(vote); line(asText(entry['validator']), `${Number(entry['basis_points']) / 100}%`); }
      break;
    }
    case 'NAME_REGISTER': headline = `Name registered · ${asText(body['name'])}`; break;
    case 'NAME_CLAIM': headline = `Name claimed · ${asText(body['name'])}`; account('From holder', asText(body['holder'])); break;
    case 'ASSET_CREATE': {
      const created = ops.find(op => op.currency)?.currency;
      const symbol = asText(body['symbol'], created?.symbol ?? '?');
      const decimals = body['decimals'] === undefined ? created?.decimals : body['decimals'];
      const quantity = (units: bigint) => assetDecimals(decimals) ? `${exactAmount(units, decimals)} ${symbol}` : show(units, null);
      headline = `Asset created · ${symbol}`;
      line('Name', asText(body['name']));
      if (created) { line('Asset id', created.id, true); recordAssetId(created.id); }
      const supply = unitsOf(body['supply']);
      if (supply !== null) line('Supply', quantity(supply));
      const distribution = asList(body['distribution']);
      for (const entry of distribution) {
        const record = asRecord(entry);
        const amount = unitsOf(record['amount']);
        account('Given to', asText(record['recipient']), ` · ${amount === null ? '?' : quantity(amount)}`);
      }
      const metadata = asRecord(body['metadata']);
      if (typeof metadata['uri'] === 'string') line('Metadata', asText(metadata['uri']));
      break;
    }
    case 'ASSET_METADATA_UPDATE': {
      headline = `Asset metadata changed · ${asset(body['asset_id'])}`;
      recordAssetId(body['asset_id']);
      if (assetId) line('Asset id', assetId, true);
      const metadata = asRecord(body['metadata']);
      line('Metadata', typeof metadata['uri'] === 'string' ? asText(metadata['uri']) : 'Removed');
      break;
    }
    case 'AUTHORITY_PROPOSE':
      headline = `Asset authority offered · ${asset(body['asset_id'])}`;
      recordAssetId(body['asset_id']);
      if (assetId) line('Asset id', assetId, true);
      account('Offered to', asText(body['holder']));
      break;
    case 'AUTHORITY_ACCEPT':
    case 'AUTHORITY_CANCEL':
    case 'AUTHORITY_RENOUNCE':
      headline = `${typeLabel(type)} · ${asset(body['asset_id'])}`;
      recordAssetId(body['asset_id']);
      if (assetId) line('Asset id', assetId, true);
      break;
    case 'ASSET_EXIT': {
      const amount = unitsOf(body['amount']);
      const currency = ops.find(op => op.currency)?.currency ?? null;
      headline = `Asset exit · ${amount === null ? '?' : show(amount, currency)}`;
      line('Asset', asText(body['asset_id']), true);
      break;
    }
    case 'TIME_LOCK_TRANSFER': {
      const entries = asList(body['entries']);
      const currency = debited[0]?.currency ?? null;
      // The recipient sees only the entries that are theirs; the indexer credits nobody for a lock, so this view comes from the lock lists.
      const forYou = !mine && entries.some(entry => asRecord(entry)['recipient'] === viewer);
      const shownEntries = forYou ? entries.filter(entry => asRecord(entry)['recipient'] === viewer) : entries;
      const total = forYou ? shownEntries.reduce<bigint>((all, entry) => all + (unitsOf(asRecord(entry)['amount']) ?? 0n), 0n) : sum(debited, -1n);
      headline = forYou ? `Time lock received · ${show(total, currency)}` : `Time-locked · ${show(total, currency)}`;
      if (forYou) direction = 'received';
      line('Asset', asText(body['asset_id']), true);
      entries.forEach((entry, index) => {
        const record = asRecord(entry);
        if (forYou && record['recipient'] !== viewer) return;
        const amount = unitsOf(record['amount']);
        const lockId = debited.map(op => asText(op.metadata['lock_id']))[index];
        account(shownEntries.length === 1 ? 'To' : `To (${index + 1})`, asText(record['recipient']), ` · ${amount === null ? '?' : show(amount, currency)} · opens ${unlockText(record['unlock_slot'], release)}`);
        if (lockId) line('Lock id', lockId, true);
      });
      break;
    }
    case 'TIME_LOCK_CLAIM': {
      const shown = direction === 'received' ? mineIn.filter(op => op.type === type) : mine ? credited : mineIn;
      headline = `Time lock claimed · ${show(sum(shown), shown[0]?.currency ?? null)}`;
      for (const id of asList(body['lock_ids'])) line('Lock id', asText(id), true);
      break;
    }
    case 'HTLC_LOCK': {
      const currency = debited[0]?.currency ?? null;
      const amount = unitsOf(body['amount']);
      const forYou = !mine && body['recipient'] === viewer;
      headline = `${forYou ? 'Hash lock received' : 'Hash lock'} · ${amount === null ? '?' : show(amount, currency)}`;
      if (forYou) direction = 'received';
      line('Asset', asText(body['asset_id']), true);
      account('Recipient', asText(body['recipient']));
      line('Hash lock', asText(body['hash_lock']), true);
      line('Refundable from block', String(body['expiry_height'] ?? '?'));
      const lockId = debited.map(op => asText(op.metadata['lock_id']))[0];
      line('Lock id', lockId || id, true);
      break;
    }
    case 'HTLC_CLAIM':
    case 'HTLC_REFUND': {
      const currency = credited[0]?.currency ?? null;
      headline = `${type === 'HTLC_CLAIM' ? 'Hash lock claimed' : 'Hash lock refunded'} · ${show(sum(credited), currency)}`;
      line('Lock id', asText(body['lock_id']), true);
      line('Asset', asText(body['asset_id']), true);
      break;
    }
    case 'SWAP': {
      const give = asText(body['give_asset']);
      const want = asText(body['want_asset']);
      const giveAmount = unitsOf(body['give_amount']);
      const wantAmount = unitsOf(body['want_amount']);
      const named = (assetId: string) => ops.find(op => op.currency?.id === assetId)?.currency ?? (assetId === ROOT_ASSET ? { id: ROOT_ASSET, symbol: ticker, decimals: 18 } : null);
      const maker = asText(body['maker']);
      const taker = sender;
      // The maker gives `give` and gets `want`; the taker is the sender of the transaction.
      const youMake = maker === viewer;
      const youTake = taker === viewer;
      const gave = youMake ? [giveAmount, named(give)] as const : [wantAmount, named(want)] as const;
      const got = youMake ? [wantAmount, named(want)] as const : [giveAmount, named(give)] as const;
      headline = youMake || youTake
        ? `Swap · gave ${gave[0] === null ? '?' : show(gave[0], gave[1])} · got ${got[0] === null ? '?' : show(got[0], got[1])}`
        : 'Swap';
      account('Maker', maker);
      account('Taker', taker);
      line('Maker gives', `${giveAmount === null ? '?' : show(giveAmount, named(give))}${named(give) ? '' : ` · ${give}`}`);
      line('Maker wants', `${wantAmount === null ? '?' : show(wantAmount, named(want))}${named(want) ? '' : ` · ${want}`}`);
      if (typeof body['offer_id'] === 'string') line('Offer id', body['offer_id'], true);
      direction = youTake ? 'sent' : youMake ? 'received' : 'other';
      break;
    }
    case 'SECOND_KEY_REGISTER': headline = 'Second key registered'; line('Key id', asText(body['key_id']), true); break;
    case 'KEY_ROTATE': headline = `${asText(body['target']) === 'second' ? 'Second key' : 'Account key'} replaced`; line('New key id', asText(body['key_id']), true); break;
    case 'MULTISIG_REGISTER': {
      const members = asList(body['members']);
      headline = `Multisig registered · ${String(body['threshold'] ?? '?')} of ${members.length}`;
      members.forEach((member, index) => line(`Member ${index + 1}`, asText(asRecord(member)['key_id']), true));
      break;
    }
    case 'VALIDATOR_REGISTER': headline = `Validator registered${typeof body['name'] === 'string' && body['name'] ? ` · ${asText(body['name'])}` : ''}`; break;
    case 'VALIDATOR_UPDATE': headline = 'Validator key changed'; break;
    case 'SHARE_DECLARE': {
      const share = body['share_basis_points'];
      const days = body['interval_days'];
      const payout = asText(body['payout']);
      const separator = viewer.lastIndexOf('1');
      if (typeof share === 'number' && Number.isInteger(share) && share >= 0 && share <= 10000) {
        headline = `Reward share declared · ${share / 100}%`;
      }
      if (days === 1 || days === 7) line('Paid every', days === 1 ? '1 day' : '7 days');
      if (separator > 0 && payout === payout.trim() && addressProblemFor(payout, viewer.slice(0, separator)) === null) {
        account('Paid from', payout);
      }
      break;
    }
    default: break;
  }
  if (!mine && sender) { if (!lines.some(entry => entry.label === 'From')) account('From', sender); }
  // An asset on the row whose symbol equals or resembles the coin's ticker is said not to be the coin.
  const lookAlike = lookAlikeWarning(ops.flatMap(op => (op.currency ? [op.currency] : [])), ticker);
  if (lookAlike !== null) line('Check the asset', lookAlike);
  const timestamp = typeof found['timestamp'] === 'number' ? found['timestamp'] : undefined;
  return {
    id, height: block['index'] as number, type, sender, fee, memo: asText(meta['memo']), finalized, headline, direction, lines,
    ...(timestamp !== undefined ? { timestampMs: timestamp } : {}),
    ...(assetId !== undefined ? { assetId } : {}),
  };
}

/** A page of the account's history, newest first, with every kind of transaction in words. */
export async function readActivity(reader: HeartwoodReader, address: string, offset: number, limit: number, release?: Pick<AssetRelease, 'epochUnix' | 'blockTime'>, ticker: string = 'ROOT'): Promise<ActivityPage> {
  const answer = await ask(reader, 'indexer', '/search/transactions', { address, offset, limit });
  const items = asList(answer['transactions']);
  const payouts = await readPayoutSources(body => ask(reader, 'indexer', '/search/blocks', body), address, paidBlockHeights(items, address));
  const rows = items.flatMap(item => { const row = describeTransaction(item, address, release, ticker, payouts); return row ? [row] : []; });
  const total = typeof answer['total_count'] === 'number' ? answer['total_count'] : rows.length;
  const next = typeof answer['next_offset'] === 'number' ? answer['next_offset'] : null;
  return { rows, total, nextOffset: next };
}

/** `keyShort` is shared with the key screens. */
export { keyShort };
