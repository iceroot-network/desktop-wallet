// The read client of the current IceRoot network API: every route is `POST <base>/<route>` with a
// JSON body that names the network, and every answer is JSON. This file reads what the wallet
// shows: a network's configuration and status, an account's balance, nonce and history, and the
// newest blocks.
//
// It only reads. It never sends a transaction, a key or a seed. Amounts are `bigint` base units.
//
// Nothing here depends on the page: the transport is a parameter, so tests run the readers over
// recorded answers. The default transport is `fetch` with no redirect, a timeout and a size cap.

import type { NodeBase } from './networks.ts';
import type { Asset, VoteEntry, VoteRules } from './pqOperations.ts';

/** The largest answer read: 8 MiB. */
export const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
/** How long one request may take. */
export const REQUEST_TIMEOUT_MS = 15_000;

export type ChainErrorCode =
  /** The node did not answer, or answered with something that is not an API answer. */
  | 'unavailable'
  /** The answer was JSON but not the shape the API specifies. */
  | 'bad-answer'
  /** The node answered with an error; `details.nodeCode` is its code. */
  | 'refused'
  /** The node serves another chain than the one pinned. */
  | 'wrong-chain';

/** A failed read. The message is the wallet's own sentence; the node's text stays in `details`. */
export class ChainError extends Error {
  code: ChainErrorCode;
  details: Readonly<Record<string, unknown>>;
  constructor(code: ChainErrorCode, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = 'ChainError';
    this.code = code;
    this.details = details;
  }
}

/** Sends one API request and returns the decoded JSON of a 200 answer. */
export type Post = (base: NodeBase, route: string, body: unknown) => Promise<unknown>;

const UNAVAILABLE = 'The network is unavailable. Try again in a moment.';

/** Reads a response body, refusing one that is larger than the cap before it is all in memory. */
async function readCapped(reply: Response): Promise<Uint8Array> {
  const declared = Number(reply.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_ANSWER_BYTES) throw new Error('answer too large');
  if (!reply.body) {
    const bytes = new Uint8Array(await reply.arrayBuffer());
    if (bytes.length > MAX_ANSWER_BYTES) throw new Error('answer too large');
    return bytes;
  }
  const reader = reply.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw new Error('answer too large');
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/** The transport that works in a page: `fetch`, no redirect, a timeout, an answer cap. */
export const fetchPost: Post = async (base, route, body) => {
  let status: number;
  let answer: string;
  try {
    const reply = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    status = reply.status;
    answer = new TextDecoder('utf-8', { fatal: true }).decode(await readCapped(reply));
  } catch {
    throw new ChainError('unavailable', UNAVAILABLE);
  }
  return decodeNodeAnswer(status, answer);
};

/** Decode the same response and refusal fields for both fetch and the native bridge. */
export function decodeNodeAnswer(status: number, answer: string): unknown {
  let decoded: unknown;
  try {
    decoded = JSON.parse(answer);
  } catch {
    throw new ChainError('unavailable', UNAVAILABLE, { status });
  }
  if (status !== 200) {
    const error = isRecord(decoded) ? decoded : {};
    const details: Json = { status, nodeCode: typeof error.message === 'string' ? error.message : undefined };
    if (isRecord(error.details)) {
      if (typeof error.code === 'number') details.apiCode = error.code;
      if (typeof error.details.refusal === 'string') details.refusal = error.details.refusal;
      if (typeof error.details.field === 'string') details.field = error.details.field;
    }
    throw new ChainError('refused', status >= 500 ? UNAVAILABLE : 'The node refused the request.', details);
  }
  return decoded;
}

let transport: Post = fetchPost;
/** The transport the readers use unless one is passed. A native build installs its own here. */
export function setNodeTransport(post: Post): void {
  transport = post;
  historyNodes.delete(nodePost);
}
export const nodePost: Post = (base, route, body) => transport(base, route, body);

// Connections can make new readers. Remember the required version per transport and
// base URL only in memory, keeping a relay and its indexer independent.
const historyNodes = new WeakMap<Post, Set<NodeBase>>();

function historyRefusal(error: unknown, refusal: string): boolean {
  if (!(error instanceof ChainError) || error.code !== 'refused') return false;
  const { status, nodeCode, apiCode, field, refusal: reason } = error.details;
  return status === 400 && apiCode === 1000 && nodeCode === 'invalid_request'
    && field === 'history_version' && reason === refusal;
}

/** The bridge cannot query network options. Start with the original request and retry
 * once only when the server explicitly requires or rejects the history version. */
export async function postRead(post: Post, base: NodeBase, route: string, body: Json): Promise<unknown> {
  if (route !== '/search/transactions' && route !== '/block' && route !== '/block/transaction') {
    return post(base, route, body);
  }
  let nodes = historyNodes.get(post);
  if (!nodes) {
    nodes = new Set();
    historyNodes.set(post, nodes);
  }
  const versioned = nodes.has(base);
  const send = (v1: boolean) => post(base, route, v1 ? { ...body, history_version: 1 } : body);
  try {
    return await send(versioned);
  } catch (error) {
    if (versioned && historyRefusal(error, 'unknown_field')) {
      nodes.delete(base);
      return send(false);
    }
    if (versioned || !historyRefusal(error, 'history_version_required')) throw error;
    // A refresh can start while the retry is still in flight.
    nodes.add(base);
    try {
      return await send(true);
    } catch (retryError) {
      if (historyRefusal(retryError, 'unknown_field')) nodes.delete(base);
      throw retryError;
    }
  }
}

// Reading the answers. Each reader refuses a shape the specification does not allow.

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function bad(what: string): never {
  throw new ChainError('bad-answer', "The node's answer was not in the expected form.", { what });
}
function rec(value: unknown, what: string): Json {
  return isRecord(value) ? value : bad(what);
}
function list(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : bad(what);
}
function text(value: unknown, what: string): string {
  return typeof value === 'string' ? value : bad(what);
}
function count(value: unknown, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : bad(what);
}
/** A decimal string of base units. */
function units(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,40})$/.test(value)) return bad(what);
  return BigInt(value);
}
function hash(value: unknown, what: string): string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : bad(what);
}
function optionalBool(value: unknown, what: string): boolean | null {
  if (value === undefined) return null;
  return typeof value === 'boolean' ? value : bad(what);
}
function blockIdentifier(value: unknown, what: string): { height: number; hash: string } {
  const entry = rec(value, what);
  return { height: count(entry['index'], `${what}.index`), hash: hash(entry['hash'], `${what}.hash`) };
}
function nextOffset(answer: Json): number | null {
  return typeof answer['next_offset'] === 'number' ? count(answer['next_offset'], 'next_offset') : null;
}

/** The chain as `/network/configuration` describes it. */
export type ChainConfiguration = {
  readonly chainId: number;
  readonly name: string;
  readonly hrp: string;
  readonly genesisHash: string;
  readonly token: { readonly symbol: string; readonly decimals: number };
  /** Seconds per slot. */
  readonly blockTime: number;
};

/** The relay's status. `finalizedHeight` is null on a network that does not enforce finality. */
export type RelayStatus = {
  readonly height: number;
  readonly hash: string;
  readonly timestampMs: number;
  readonly synced: boolean;
  readonly chainId: number;
  readonly genesisHash: string;
  readonly finalizedHeight: number | null;
};

/** The indexer's status. */
export type IndexerStatus = {
  readonly chainId: number;
  readonly genesisHash: string;
  readonly indexedHeight: number;
  readonly state: 'following' | 'catching_up' | 'chain_mismatch' | 'halted';
};

/** An account as the relay reports it. */
export type AccountState = {
  readonly address: string;
  /** ROOT in base units. */
  readonly balance: bigint;
  /** The nonce of the account's last confirmed transaction. */
  readonly nonce: bigint;
  /** Whether the chain has seen the account. */
  readonly exists: boolean;
  /** The height the answer was read at. */
  readonly height: number;
};

export type AssetBalance = Asset & { readonly balance: bigint };
export type AccountIdentity = { readonly name: string | null; readonly validator: boolean; readonly nonce: bigint; readonly vote: readonly VoteEntry[] };
export type VotingValidator = { readonly name: string; readonly address: string };

/** One transaction of an account's history. */
export type HistoryEntry = {
  readonly id: string;
  readonly height: number;
  /** The operation's name, such as TRANSFER. */
  readonly type: string;
  readonly sender: string;
  readonly fee: bigint;
  readonly memo: string;
  /** Whether the block is final; null on a network that does not enforce finality. */
  readonly finalized: boolean | null;
  readonly direction: 'sent' | 'received' | 'to-self' | 'other';
  /** The recipients of a transfer, with their amounts. */
  readonly payments: readonly { readonly address: string; readonly amount: bigint }[];
  /** The asset of the payments; its id is set for any asset but the coin, so a screen can tell it apart from the coin. */
  readonly paymentCurrency: (Pick<Asset, 'symbol' | 'decimals'> & { readonly id?: string }) | null;
  /** Whether the payments are of the network's own coin (then `paymentCurrency.symbol` is the API's "ROOT", and a screen writes the ticker instead). */
  readonly paymentNative?: boolean;
  /**
   * Set on a block-level record, the credits the chain itself pays at the end of a block (`metadata.kind` is `block`): the
   * producer's payout (`reward`: its share of the block reward and the block's fees) and the donations. Such a record has
   * no sender, no type and no fee: `type` is `BLOCK_REWARD` or `BLOCK_DONATION`, `sender` is empty, `fee` is 0, `id` is the
   * block's id, and the amounts are only the credits of the account the history was read for, in base units.
   */
  readonly credit?: BlockCredit;
};
/** What a block paid one account (`HistoryEntry.credit`). */
export type BlockCredit = { readonly reward: bigint; readonly donation: bigint };
/** The `type` of a block-level history entry: the producer's payout, or (an account that was paid no payout) a donation. */
export const BLOCK_REWARD = 'BLOCK_REWARD';
export const BLOCK_DONATION = 'BLOCK_DONATION';
/**
 * A page of history. `skipped` counts the records of the page this reader does not know the shape of (kept out of
 * `entries`): one record it cannot read never makes the page fail.
 */
export type HistoryPage = { readonly entries: readonly HistoryEntry[]; readonly total: number; readonly nextOffset: number | null; readonly skipped: number };

/** A block as the indexer's search lists it. */
export type BlockSummary = {
  readonly height: number;
  readonly hash: string;
  readonly timestampMs: number;
  readonly producer: string;
  readonly transactions: number;
  readonly finalized: boolean | null;
};
export type BlockPage = { readonly blocks: readonly BlockSummary[]; readonly total: number; readonly nextOffset: number | null };

/** The native currency for balances and fees. */
export const ROOT_TOKEN = { symbol: 'ROOT', decimals: 18 } as const;

const ROOT_ASSET = '0'.repeat(64);

function currencyAssetId(currency: unknown): unknown {
  const entry = isRecord(currency) ? currency : {};
  const metadata = isRecord(entry['metadata']) ? entry['metadata'] : {};
  return metadata['asset_id'];
}

function readAsset(currency: unknown): Asset | null {
  if (!isRecord(currency)) return null;
  const id = currencyAssetId(currency);
  const { symbol, decimals } = currency;
  if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id) || typeof symbol !== 'string' || !/^[A-Z0-9]{1,12}$/.test(symbol)
    || typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  return { id, symbol, decimals };
}

/** Where a reader sends its requests. `indexer` is null when the network has none configured. */
export type ReaderTarget = { readonly relay: NodeBase; readonly indexer: NodeBase | null };

/**
 * Reads one network. The `network` identifier in each request is the name the node's own
 * configuration gave; it is read first (`configuration`) and checked on every later answer by the
 * chain id.
 */
export class HeartwoodReader {
  target: ReaderTarget;
  post: Post;
  #name: string | null = null;

  constructor(target: ReaderTarget, post: Post = nodePost) {
    this.target = target;
    this.post = post;
  }

  /** The network name the reader uses in requests; null before `configuration` was read. */
  get networkName(): string | null {
    return this.#name;
  }

  async #ask(base: NodeBase, route: string, extra: Json = {}): Promise<Json> {
    const network = this.#name ?? '';
    return rec(await postRead(this.post, base, route, { network_identifier: { blockchain: 'iceroot', network }, ...extra }), route);
  }

  /** Reads `/network/configuration`. The name it carries is what later requests use. */
  async configuration(): Promise<ChainConfiguration> {
    // A request must name the network, and the node answers a wrong name with `network_mismatch`,
    // so the first read asks `/network/list` for the name.
    if (this.#name === null) {
      const listed = list(rec(await this.post(this.target.relay, '/network/list', {}), '/network/list')['network_identifiers'], 'network_identifiers');
      const first = rec(listed[0], 'network_identifiers[0]');
      this.#name = text(first['network'], 'network name');
    }
    const answer = await this.#ask(this.target.relay, '/network/configuration');
    const token = rec(answer['token'], 'token');
    const milestone = isRecord(answer['milestone']) ? answer['milestone'] : {};
    const name = text(answer['network'], 'network');
    this.#name = name;
    return {
      chainId: count(answer['chain_id'], 'chain_id'),
      name,
      hrp: text(answer['hrp'], 'hrp'),
      genesisHash: hash(answer['genesis_hash'], 'genesis_hash'),
      token: { symbol: text(token['symbol'], 'token.symbol'), decimals: count(token['decimals'], 'token.decimals') },
      blockTime: typeof milestone['blockTime'] === 'number' && milestone['blockTime'] >= 1 ? milestone['blockTime'] : 8,
    };
  }

  /** Reads `/network/status` of the relay. */
  async status(): Promise<RelayStatus> {
    return readStatus(await this.#ask(this.target.relay, '/network/status'));
  }

  /** Reads `/indexer/status`; throws `unavailable` when no indexer is configured. */
  async indexerStatus(): Promise<IndexerStatus> {
    const answer = await this.#ask(this.#indexer(), '/indexer/status');
    const state = text(answer['state'], 'state');
    if (state !== 'following' && state !== 'catching_up' && state !== 'chain_mismatch' && state !== 'halted') bad('state');
    return {
      chainId: count(answer['chain_id'], 'chain_id'),
      genesisHash: hash(answer['genesis_hash'], 'genesis_hash'),
      indexedHeight: blockIdentifier(answer['indexed_block_identifier'], 'indexed_block_identifier').height,
      state,
    };
  }

  #indexer(): NodeBase {
    if (this.target.indexer === null) throw new ChainError('unavailable', 'No indexer address is set for this network.');
    return this.target.indexer;
  }

  /** The balance and nonce of `address`. An address the chain has not seen is an empty account. */
  async account(address: string): Promise<AccountState> {
    const identifier = { account_identifier: { address } };
    const balance = await this.#ask(this.target.relay, '/account/balance', identifier);
    const stamp = blockIdentifier(balance['block_identifier'], 'block_identifier');
    let total = 0n;
    for (const entry of list(balance['balances'], 'balances')) {
      const item = rec(entry, 'balances[]');
      if (currencyAssetId(item['currency']) === ROOT_ASSET) total += units(item['value'], 'balances[].value');
    }
    const metadata = isRecord(balance['metadata']) ? balance['metadata'] : {};
    return {
      address,
      balance: total,
      nonce: metadata['nonce'] === undefined ? 0n : units(metadata['nonce'], 'metadata.nonce'),
      exists: metadata['exists'] === true,
      height: stamp.height,
    };
  }

  async assetBalances(address: string): Promise<AssetBalance[]> {
    const answer = await this.#ask(this.target.relay, '/account/balance', { account_identifier: { address } });
    return list(answer['balances'], 'balances').flatMap(entry => {
      const item = rec(entry, 'balances[]');
      if (currencyAssetId(item['currency']) === ROOT_ASSET) return [];
      const asset = readAsset(item['currency']) ?? bad('currency');
      return [{ ...asset, balance: units(item['value'], 'balance') }];
    });
  }

  async accountIdentity(address: string): Promise<AccountIdentity> {
    const answer = await this.#ask(this.target.relay, '/account/details', { account_identifier: { address } });
    if (answer['address'] !== address) bad('address');
    const name = answer['name'] == null ? null : text(answer['name'], 'name');
    if (name !== null && !/^[a-z]{1,20}$/.test(name)) bad('name');
    const vote = list(answer['vote'] ?? [], 'vote').map(entry => {
      const item = rec(entry, 'vote[]');
      const validator = text(item['validator'], 'validator');
      const basisPoints = count(item['basis_points'], 'basis_points');
      if (!/^[a-z]{1,20}$/.test(validator) || basisPoints > 10_000) bad('vote[]');
      return { validator, basisPoints };
    });
    return { name, vote, validator: answer['ever_validator'] === true, nonce: units(answer['mempool_nonce'], 'mempool_nonce') };
  }

  async votingRules(): Promise<VoteRules> {
    const answer = await this.#ask(this.target.relay, '/network/configuration');
    const vote = rec(rec(answer['milestone'], 'milestone')['vote'], 'vote');
    const minEntries = count(vote['minEntries'], 'minEntries');
    const maxEntries = count(vote['maxEntries'], 'maxEntries');
    const maxBasisPointsPerValidator = count(vote['maxBasisPointsPerValidator'], 'maxBasisPointsPerValidator');
    if (minEntries > maxEntries || maxEntries > 65_535 || maxBasisPointsPerValidator > 65_535) bad('vote');
    return { minEntries, maxEntries, maxBasisPointsPerValidator };
  }

  async votingOptions(address: string) {
    const [identity, rules, validators] = await Promise.all([
      this.accountIdentity(address), this.votingRules(), this.votingValidators(),
    ]);
    return { identity, rules, validators };
  }

  async votingValidators(): Promise<VotingValidator[]> {
    const validators: VotingValidator[] = [];
    let offset = 0;
    for (;;) {
      const answer = await this.#ask(this.target.relay, '/validator/list', { status: ['active'], offset, limit: 100 });
      for (const value of list(answer['validators'], 'validators')) {
        const validator = rec(value, 'validators[]');
        const name = text(validator['name'], 'name');
        if (!/^[a-z]{1,20}$/.test(name)) bad('validator name');
        validators.push({ name, address: text(validator['address'], 'address') });
      }
      const next = nextOffset(answer);
      if (next === null) return validators;
      if (next <= offset) bad('next_offset');
      offset = next;
    }
  }

  /** A page of the transactions that touch `address`, newest first (`/search/transactions` of the indexer). */
  async history(address: string, offset = 0, limit = 25): Promise<HistoryPage> {
    const answer = await this.#ask(this.#indexer(), '/search/transactions', { address, offset, limit });
    const { entries, skipped } = readHistory(answer, address);
    return { entries, total: count(answer['total_count'], 'total_count'), nextOffset: nextOffset(answer), skipped };
  }

  /**
   * The transaction `id` as the indexer's search finds it by its identifier (the `transaction_identifier` filter of
   * `/search/transactions`), read for `address`: no entry when the chain has not included it. One search, however
   * old or new the transaction and however busy the account.
   */
  async lookup(address: string, id: string): Promise<readonly HistoryEntry[]> {
    const answer = await this.#ask(this.#indexer(), '/search/transactions', { transaction_identifier: { hash: id }, limit: 1 });
    const { entries, skipped } = readHistory(answer, address);
    if (skipped) bad('transaction lookup');
    return entries;
  }

  /** A page of the newest blocks (`/search/blocks` of the indexer). */
  async blocks(offset = 0, limit = 10): Promise<BlockPage> {
    const answer = await this.#ask(this.#indexer(), '/search/blocks', { offset, limit });
    const blocks = list(answer['blocks'], 'blocks').map((item): BlockSummary => {
      const found = rec(item, 'blocks[]');
      const id = blockIdentifier(found['block_identifier'], 'block_identifier');
      return {
        height: id.height, hash: id.hash, timestampMs: count(found['timestamp'], 'timestamp'), producer: text(found['producer'], 'producer'),
        transactions: count(found['number_of_transactions'], 'number_of_transactions'), finalized: optionalBool(found['finalized'], 'finalized'),
      };
    });
    return { blocks, total: count(answer['total_count'], 'total_count'), nextOffset: nextOffset(answer) };
  }
}

/**
 * The history entries of a `/search/transactions` answer, read for `address`, and how many records were left out. A
 * record whose shape this reader does not know is skipped and counted, never a reason to refuse the page: the indexer
 * lists block-level records (a block's reward and donations) next to transactions, and a record of a kind that comes
 * later must not hide the rest of the account's history. A list that is not a list is still refused.
 */
export function readHistory(answer: Json, address: string): { entries: HistoryEntry[]; skipped: number } {
  const entries: HistoryEntry[] = [];
  let skipped = 0;
  for (const item of list(answer['transactions'], 'transactions')) {
    try {
      entries.push(readHistoryEntry(item, address));
    } catch (reason) {
      if (!(reason instanceof ChainError) || reason.code !== 'bad-answer') throw reason;
      skipped += 1;
    }
  }
  return { entries, skipped };
}

/** One record of a history answer for `address`: a transaction, or the credits a block paid (`metadata.kind` `block`). */
export function readHistoryEntry(item: unknown, address: string): HistoryEntry {
  const found = rec(item, 'transactions[]');
  const transaction = rec(found['transaction'], 'transaction');
  return rec(transaction['metadata'], 'metadata')['kind'] === 'block' ? readBlockCredit(found, transaction, address) : readTransaction(found, transaction, address);
}

/** The credits a block paid `address`: the producer's payout (`REWARD`) and donations (`DONATION`). The record names no sender and no fee. */
function readBlockCredit(found: Json, transaction: Json, address: string): HistoryEntry {
  const block = blockIdentifier(found['block_identifier'], 'block_identifier');
  const id = hash(rec(transaction['transaction_identifier'], 'transaction_identifier')['hash'], 'hash');
  let reward = 0n;
  let donation = 0n;
  let credited = false;
  for (const item of list(transaction['operations'], 'operations')) {
    const operation = rec(item, 'operations[]');
    const kind = text(operation['type'], 'type');
    const account = rec(operation['account'], 'account');
    if (text(account['address'], 'address') !== address || (kind !== 'REWARD' && kind !== 'DONATION')) continue;
    const amount = units(rec(operation['amount'], 'amount')['value'], 'amount.value');
    credited = true;
    if (kind === 'REWARD') reward += amount;
    else donation += amount;
  }
  // A block-level record with nothing for this account is not a part of its history.
  if (!credited) bad('block credit');
  return {
    id, height: block.height, type: reward > 0n || donation === 0n ? BLOCK_REWARD : BLOCK_DONATION, sender: '', fee: 0n, memo: '',
    finalized: optionalBool(found['finalized'], 'finalized'), direction: 'received', payments: [], paymentCurrency: ROOT_TOKEN, paymentNative: true,
    credit: { reward, donation },
  };
}

// Only the transaction's own metadata can establish finality for a sealed row.
export function transactionFinality(meta: Json, row: Json): unknown {
  return meta.witness_status === 'sealed' ? meta.finalized : meta.finalized ?? row.finalized;
}

function readTransaction(found: Json, transaction: Json, address: string): HistoryEntry {
  const block = blockIdentifier(found['block_identifier'], 'block_identifier');
  const id = hash(rec(transaction['transaction_identifier'], 'transaction_identifier')['hash'], 'hash');
  const meta = rec(transaction['metadata'], 'metadata');
  const sender = text(meta['sender'], 'sender');
  const type = text(meta['type_name'], 'type_name');
  const operations = list(transaction['operations'], 'operations').map(operation => rec(operation, 'operations[]'));
  const body = isRecord(meta['body']) ? meta['body'] : {};
  const outputs = Array.isArray(body['outputs']) ? body['outputs'] : [];
  const payments = type === 'TRANSFER'
    ? outputs.map(output => ({ address: text(rec(output, 'outputs[]')['recipient'], 'recipient'), amount: units(rec(output, 'outputs[]')['amount'], 'amount') }))
    : [];
  const assetId = body['asset_id'];
  let paymentCurrency: HistoryEntry['paymentCurrency'] = ROOT_TOKEN;
  const paymentNative = !(type === 'TRANSFER' && assetId != null && assetId !== ROOT_ASSET);
  if (!paymentNative) {
    const transfer = operations.find(operation => operation['type'] === 'TRANSFER' && isRecord(operation['amount'])
      && currencyAssetId(operation['amount']['currency']) === assetId);
    paymentCurrency = transfer && isRecord(transfer['amount']) ? readAsset(transfer['amount']['currency']) : null;
  }
  const received = operations.some(operation => {
    const account = operation['account'];
    const amount = operation['amount'];
    return isRecord(account) && account['address'] === address && operation['type'] !== 'FEE'
      && isRecord(amount) && typeof amount['value'] === 'string' && !amount['value'].startsWith('-') && amount['value'] !== '0';
  });
  const direction: HistoryEntry['direction'] = sender === address
    ? (payments.length > 0 && payments.every(payment => payment.address === address) ? 'to-self' : 'sent')
    : received ? 'received' : 'other';
  return {
    id, height: block.height, type, sender, fee: units(meta['fee'], 'fee'), memo: typeof meta['memo'] === 'string' ? meta['memo'] : '',
    finalized: optionalBool(transactionFinality(meta, found), 'finalized'), direction, payments, paymentCurrency, paymentNative,
  };
}

/** Reads a `/network/status` answer. */
export function readStatus(answer: Json): RelayStatus {
  const tip = blockIdentifier(answer['current_block_identifier'], 'current_block_identifier');
  const genesis = blockIdentifier(answer['genesis_block_identifier'], 'genesis_block_identifier');
  const sync = rec(answer['sync_status'], 'sync_status');
  const metadata = rec(answer['metadata'], 'metadata');
  return {
    height: tip.height, hash: tip.hash, timestampMs: count(answer['current_block_timestamp'], 'current_block_timestamp'),
    synced: sync['synced'] === true, chainId: count(metadata['chain_id'], 'metadata.chain_id'), genesisHash: genesis.hash,
    finalizedHeight: metadata['finalized_height'] === undefined ? null : count(metadata['finalized_height'], 'metadata.finalized_height'),
  };
}

// Address text: Bech32m (BIP-350), 32 bytes, the prefix of the network. Only reads the text.
const ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M = 0x2bc830a3;

function polymod(values: readonly number[]): number {
  const generator = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let check = 1;
  for (const value of values) {
    const top = check >>> 25;
    check = ((check & 0x1ffffff) << 5) ^ value;
    for (let bit = 0; bit < 5; bit += 1) if ((top >>> bit) & 1) check ^= generator[bit]!;
  }
  return check >>> 0;
}

/** Why `textValue` is not an address with prefix `hrp`, or null when it is one. */
export function addressProblemFor(textValue: string, hrp: string): string | null {
  const address = textValue.trim();
  if (address.length < 8 || address.length > 90) return 'bad format';
  if (address !== address.toLowerCase()) return 'bad format: use lowercase';
  const separator = address.lastIndexOf('1');
  if (separator < 1) return 'bad format';
  const prefix = address.slice(0, separator);
  const data = [...address.slice(separator + 1)].map(char => ALPHABET.indexOf(char));
  if (data.length < 6 || data.some(value => value < 0)) return 'bad format';
  const expanded = [...prefix].map(char => char.charCodeAt(0) >> 5).concat([0], [...prefix].map(char => char.charCodeAt(0) & 31));
  if (polymod([...expanded, ...data]) !== BECH32M) return 'bad checksum';
  if (prefix !== hrp) return `wrong prefix, expected ${hrp}`;
  const symbols = data.slice(0, -6);
  if (symbols.length !== 52) return 'wrong length';
  if ((symbols[51]! & 15) !== 0) return 'bad padding';
  return null;
}
