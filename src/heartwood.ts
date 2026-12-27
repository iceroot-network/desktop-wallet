// The read client of the current IceRoot network API (`docs/spec/api.md` for the relay,
// `docs/spec/indexer.md` for the indexer): every route is `POST <base>/<route>` with a JSON body
// that names the network, and every answer is JSON. This file reads what the wallet shows:
// the network's configuration and status (with the finality field where the network has one),
// an account's balance, nonce and details, its transaction history, the newest blocks and the
// validator directory.
//
// It only reads. It never sends a transaction, a key or a seed; submitting stays with the signing
// code, which this client does not touch. Amounts are `bigint` base units.
//
// Desktop only: in the app each request leaves through the `node_request` command of
// `src-tauri/src/lib.rs`, which checks the address, follows no redirect and caps the answer. In
// the browser preview and in tests it uses `fetch` with `redirect: "error"` and the same cap.
//
// Porting: the browser and mobile wallets pass their own `post` and keep everything else.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { MAX_UNITS, readUnits } from "./amount";
import { ChainError as SharedChainError, decodeNodeAnswer, postRead, transactionFinality } from "./shared/wallet-ops/heartwood";
import type { ValidatorInactivity } from "./chainTypes";
import type { NodeBase } from "./networks";
import { readPayoutSources, type PayoutSource } from "./blockPayout";

/** The largest answer read, as in `node_request`: 8 MiB. */
export const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
/** How long one request may take. */
export const REQUEST_TIMEOUT_MS = 15_000;
/**
 * How long a failed request had waited when it counts as "did not answer in time": the app's own limit is
 * `NODE_REQUEST_SECONDS` (12) in src-tauri/src/lib.rs, which reports a timeout as a plain failure, so the page tells
 * the two apart by the wait. A failure that came sooner is a node that could not be reached.
 */
export const TIMED_OUT_AFTER_MS = 11_000;

// The shared retry and send-state readers both check instanceof ChainError.
// Keep a single error class, including for the desktop transport's HTTP 429 code.
export type ChainErrorCode = SharedChainError["code"] | "rate-limited";
export type ChainError = Omit<SharedChainError, "code"> & { readonly code: ChainErrorCode };
export const ChainError = SharedChainError as new (
  code: ChainErrorCode, message: string, details?: Readonly<Record<string, unknown>>,
) => ChainError;

/**
 * ROOT as the SDK defines it (`iceroot-sdk-id`, `amount.rs`: symbol "ROOT", 18 decimals). Every amount on screen is
 * written with these, and the SDK's native parser reads amounts with the same 18 decimals, so a node that states
 * another symbol or scale is refused rather than shown: its words never decide how an amount is written.
 */
export const ROOT_TOKEN = { symbol: "ROOT", decimals: 18 } as const;

/** Sends one API request and returns the decoded JSON of a 200 answer. */
export type Post = (base: NodeBase, route: string, body: unknown) => Promise<unknown>;

type NodeAnswer = { status: number; headers: [string, string][]; body: number[] };

/** The sentences of a node that could not be reached and of one that did not answer in time. */
export const UNREACHABLE_TEXT = "The wallet could not reach the node. Try again in a moment.";
export const TIMED_OUT_TEXT = "The node did not answer in time. Try again in a moment.";

/** The error of a request that failed before an answer: the node was not reached, or it did not answer in time. */
export function noAnswer(error: unknown, waitedMs: number): ChainError {
  const named = typeof error === "object" && error !== null && "name" in error ? String((error as { name: unknown }).name) : "";
  const timedOut = named === "TimeoutError" || named === "AbortError" || waitedMs >= TIMED_OUT_AFTER_MS || /timed out|timeout/i.test(String(error instanceof Error ? error.message : error));
  return new ChainError("unavailable", timedOut ? TIMED_OUT_TEXT : UNREACHABLE_TEXT, { reason: timedOut ? "timeout" : "unreachable" });
}

/** The wait of a `Retry-After` header given as a whole number of seconds; a date, a fraction or anything else gives none. */
export function retryAfterSeconds(value: string | null | undefined): number | undefined {
  const text = value?.trim() ?? "";
  if (!/^[0-9]{1,9}$/.test(text)) return undefined;
  const seconds = Number(text);
  return seconds > 0 ? seconds : undefined;
}

/** The transport: `node_request` inside Tauri, `fetch` elsewhere. */
export const nodePost: Post = async (base, route, body) => {
  const text = JSON.stringify(body);
  let status: number;
  let answer: string;
  let retryAfter: string | null | undefined;
  const started = Date.now();
  // Set once the node answered: a failure after that is the answer's, not a node that was not reached.
  let answered = false;
  try {
    if (isTauri()) {
      const reply = await invoke<NodeAnswer>("node_request", {
        request: { base, method: "POST", target: route, headers: [["accept", "application/json"], ["content-type", "application/json"]], body: text },
      });
      status = reply.status;
      answered = true;
      retryAfter = reply.headers.find(([name]) => name.toLowerCase() === "retry-after")?.[1];
      if (reply.body.length > MAX_ANSWER_BYTES) throw new Error("answer too large");
      answer = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(reply.body));
    } else {
      const reply = await fetch(`${base}${route}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: text,
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      status = reply.status;
      answered = true;
      retryAfter = reply.headers.get("retry-after");
      const bytes = new Uint8Array(await reply.arrayBuffer());
      if (bytes.length > MAX_ANSWER_BYTES) throw new Error("answer too large");
      answer = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    }
  } catch (error) {
    throw answered ? new ChainError("unavailable", "The network is unavailable. Try again in a moment.") : noAnswer(error, Date.now() - started);
  }
  // A node that limits requests says so with a status, whatever its body is (a front door may answer in HTML).
  if (status === 429) {
    const seconds = retryAfterSeconds(retryAfter);
    throw new ChainError("rate-limited", "The node is limiting requests. Try again later.", { status, ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }) });
  }
  return decodeNodeAnswer(status, answer);
};

// Reading the answers. Each reader refuses a shape the specification does not allow.

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function bad(what: string): never {
  throw new ChainError("bad-answer", "The node's answer was not in the expected form.", { what });
}
function rec(value: unknown, what: string): Json {
  return isRecord(value) ? value : bad(what);
}
function list(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : bad(what);
}
function text(value: unknown, what: string): string {
  return typeof value === "string" ? value : bad(what);
}
function accountName(details: Json, address: string): string | undefined {
  const name = details["name"];
  return details["address"] === address && typeof name === "string" && /^[a-z]{1,20}$/.test(name) ? name : undefined;
}

/** Core omits the vote for a non-voter. A present allocation is usable only as a whole. */
export function accountVote(details: Json, address: string) {
  if (!address || details["address"] !== address) return null;
  if (!("vote" in details)) return [];
  const rows = details["vote"];
  if (!Array.isArray(rows) || rows.length > 10_000) return null;
  const vote: { validator: string; basisPoints: number }[] = [];
  const names = new Set<string>();
  let total = 0;
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const validator = "validator" in row ? row["validator"] : row["name"];
    const basisPoints = "basis_points" in row ? row["basis_points"] : row["basisPoints"];
    if (typeof validator !== "string" || !/^[a-z]{1,20}$/.test(validator) || names.has(validator) ||
        typeof basisPoints !== "number" || !Number.isSafeInteger(basisPoints) || basisPoints <= 0 ||
        ("name" in row && row["name"] !== validator) ||
        ("basisPoints" in row && row["basisPoints"] !== basisPoints)) return null;
    total += basisPoints;
    if (total > 10_000) return null;
    names.add(validator);
    vote.push({ validator, basisPoints });
  }
  return vote.length === 0 || total === 10_000 ? vote : null;
}

/** Permanent resignation restores voting only. The account keeps its validator name and history. */
export function accountAllowsVoting(details: Json, address: string): boolean {
  if (details["address"] !== address) return false;
  const validator = details["validator"];
  if (details["ever_validator"] === false) return validator == null && details["validator_name"] == null;
  if (details["ever_validator"] !== true || !isRecord(validator) || validator["status"] !== "resigned_permanent") return false;
  const name = validator["name"] ?? details["validator_name"];
  return name == null || (typeof name === "string" && /^[a-z]{1,20}$/.test(name) &&
    (details["name"] == null || name === details["name"]));
}

function count(value: unknown, what: string): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : bad(what);
}
/** A decimal string of base units, optionally negative. */
function units(value: unknown, what: string, signed = false): bigint {
  return readUnits(value, signed) ?? bad(what);
}
function hash(value: unknown, what: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : bad(what);
}
function optionalBool(value: unknown, what: string): boolean | null {
  if (value === undefined) return null;
  return typeof value === "boolean" ? value : bad(what);
}
function blockIdentifier(value: unknown, what: string): { height: number; hash: string } {
  const entry = rec(value, what);
  return { height: count(entry["index"], `${what}.index`), hash: hash(entry["hash"], `${what}.hash`) };
}

function directoryBlock(answer: Json): string {
  const { height, hash } = blockIdentifier(answer["block_identifier"], "block_identifier");
  return `${height}:${hash}`;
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
  readonly activeValidators: number;
  readonly minFee: bigint | null;
  /** The smallest ROOT burn the network accepts, in base units (`burn.minimumAmount`), or null when the configuration does not say. */
  readonly burnMinimum: bigint | null;
  readonly signatureScheme: string | null;
};

/** The relay's status. `finalizedHeight` is null on a network that does not enforce finality. */
export type RelayStatus = {
  readonly height: number;
  readonly hash: string;
  readonly timestampMs: number;
  readonly synced: boolean;
  readonly chainId: number;
  readonly genesisHash: string;
  readonly round: number;
  readonly seats: number;
  readonly softwareVersion: string;
  readonly finalizedHeight: number | null;
};

/** The indexer's status. */
export type IndexerStatus = {
  readonly chainId: number;
  readonly genesisHash: string;
  readonly indexedHeight: number;
  readonly state: "following" | "catching_up" | "chain_mismatch" | "halted";
  readonly relayTipHeight: number | null;
  readonly softwareVersion: string;
};

/** An account as the relay reports it. */
export type AccountState = {
  readonly address: string;
  /** ROOT in base units. */
  readonly balance: bigint;
  /** The nonce of the account's last confirmed transaction. */
  readonly nonce: bigint;
  /** Highest nonce in this node's pool, or the confirmed nonce when its pool is empty. */
  readonly pendingNonce: bigint | null;
  readonly pendingAtNode?: true;
  /** Whether the chain has seen the account. */
  readonly exists: boolean;
  /** How the account is authenticated (`key`, or another state), and the id of its key. */
  readonly authentication: { readonly state: string; readonly keyId: string | null } | null;
  readonly everValidator: boolean | null;
  readonly canVote: boolean;
  /** The validator vote entries reported by `/account/details`, when present. */
  readonly vote?: readonly { readonly validator: string; readonly basisPoints: number }[];
  /** A mismatched account or malformed allocation cannot support a vote status. */
  readonly voteUnavailable?: boolean;
  /** The validator name when this account is a validator, or null. */
  readonly validatorName?: string | null;
  /** The public name held by this account, whether or not it is a validator. */
  readonly registeredName?: string;
  /** The height the answer was read at. */
  readonly height: number;
};

/** One transaction of an account's history. */
export type HistoryEntry = {
  readonly id: string;
  readonly height: number;
  readonly blockId: string;
  /** The operation's name, such as TRANSFER. */
  readonly type: string;
  readonly sender: string;
  readonly nonce: bigint;
  readonly fee: bigint;
  readonly memo: string;
  /** Blocks since and including the one that holds it, when the node says. */
  readonly confirmations: number | null;
  /** Whether the block is final; null on a network that does not enforce finality. */
  readonly finalized: boolean | null;
  readonly direction: "sent" | "received" | "to-self" | "other";
  /** The recipients of a transfer, with their amounts. */
  readonly payments: readonly { readonly address: string; readonly amount: bigint }[];
  /** The amount burned or the selected account's genesis allocation. Fees are separate. */
  readonly amount?: bigint;
  readonly resignation?: "temporary" | "permanent" | "revoke";
  /** Non-ROOT native asset metadata for a transfer or burn. */
  readonly asset?: { readonly id: string; readonly symbol: string; readonly decimals: number };
  /**
   * Set on a block-level record, the credits the chain itself pays at the end of a block (`metadata.kind` is `block`): the
   * producer's payout (`reward`: its share of the block reward and the block's fees) and the donations. Such a record has
   * no sender, no type and no fee: `type` is `BLOCK_FEE_SHARE`, `BLOCK_REWARD`, `BLOCK_PAYOUT` or `BLOCK_DONATION`, `sender`
   * is empty, `fee` is 0, `id` and `blockId` are the block's, and the amounts are only the credits of the account the history
   * was read for. A record that credits the account nothing is not an entry. `source` is where a payout above 0 came from, by
   * the block's header: a fee share, a block reward, or unknown when the header was not read.
   */
  readonly credit?: { readonly reward: bigint; readonly donation: bigint; readonly source?: PayoutSource };
};

/**
 * The `type` of a block-level history entry: the producer's payout (a fee share when the block's reward is 0, a block reward when
 * it is above 0, a block payout when the header was not read), or, for an account paid no payout, a donation.
 */
export const BLOCK_REWARD = "BLOCK_REWARD";
export const BLOCK_FEE_SHARE = "BLOCK_FEE_SHARE";
export const BLOCK_PAYOUT = "BLOCK_PAYOUT";
export const BLOCK_DONATION = "BLOCK_DONATION";

/** The `type` of a payout above 0 that came from `source`. */
export function payoutType(source: PayoutSource): string {
  return source === "fee_share" ? BLOCK_FEE_SHARE : source === "block_reward" ? BLOCK_REWARD : BLOCK_PAYOUT;
}

/**
 * A page of history. `skipped` counts the records of the page whose shape this reader does not know (kept out of
 * `entries`): one record it cannot read never makes the page fail.
 */
export type HistoryPage = {
  readonly entries: readonly HistoryEntry[];
  readonly total: number;
  readonly nextOffset: number | null;
  readonly skipped: number;
  /** The indexer's tip at the time of the search, independent of the individual records. */
  readonly indexedHeight?: number;
};

/** A block as the indexer's search lists it. */
export type BlockSummary = {
  readonly height: number;
  readonly hash: string;
  readonly timestampMs: number;
  readonly producer: string;
  readonly round: number;
  readonly transactions: number;
  readonly totalFee: bigint;
  readonly reward: bigint;
  readonly finalized: boolean | null;
};
export type BlockPage = { readonly blocks: readonly BlockSummary[]; readonly total: number; readonly nextOffset: number | null };

/** Only the relay's explicit inactivity record explains a temporary resignation. */
export function readInactivity(item: Json, block: unknown): ValidatorInactivity | undefined {
  if (item["status"] !== "resigned_temporary" || !isRecord(block)) return;
  const details = item["resignation"];
  if (!isRecord(details) || details["reason"] !== "inactivity") return;
  const valid = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const registered = item["registration_height"];
  const height = details["height"];
  const at = block["index"];
  const round = details["last_inactive_round"];
  const earliest = details["earliest_revoke_height"];
  if (!valid(registered) || !valid(height) || !valid(at) || !valid(round) || height < registered || height > at) return;
  return { lastRound: round, earliestRevoke: valid(earliest) && earliest > height ? earliest : null };
}

/** A validator of the directory. */
export type ValidatorEntry = {
  readonly name: string;
  readonly address: string;
  readonly status: "active" | "resigned_temporary" | "resigned_permanent";
  readonly inactivity?: ValidatorInactivity;
  readonly registrationHeight: number;
  readonly rank: number | null;
  readonly voteWeight: bigint;
  readonly voters: number;
  readonly softwareVersion: string | null;
};
export type ValidatorPage = { readonly block?: string; readonly validators: readonly ValidatorEntry[]; readonly total: number; readonly nextOffset: number | null };

const ROOT_ASSET = "0".repeat(64);

function isRoot(currency: unknown): boolean {
  const entry = isRecord(currency) ? currency : {};
  const metadata = isRecord(entry["metadata"]) ? entry["metadata"] : {};
  return metadata["asset_id"] === ROOT_ASSET;
}

/** Where a reader sends its requests. `indexer` is null when the network has none configured. */
export type ReaderTarget = { readonly relay: NodeBase; readonly indexer: NodeBase | null };

/**
 * Reads one network. The `network` identifier in each request is the name the node's own
 * configuration gave; it is read first (`configuration`) and checked on every later answer by the
 * chain id.
 */
export class HeartwoodReader {
  #name: string | null = null;

  constructor(readonly target: ReaderTarget, readonly post: Post = nodePost) {}

  /** The network name the reader uses in requests; null before `configuration` was read. */
  get networkName(): string | null {
    return this.#name;
  }

  async #ask(base: NodeBase, route: string, extra: Json = {}): Promise<Json> {
    const network = this.#name ?? "";
    return rec(await postRead(this.post, base, route, { network_identifier: { blockchain: "iceroot", network }, ...extra }), route);
  }

  /** Reads `/network/configuration`. The name it carries is what later requests use. */
  async configuration(): Promise<ChainConfiguration> {
    // The configuration names the network, and a request must name it too: the node answers a
    // wrong name with `network_mismatch`, so the first read asks `/network/list` for the name.
    if (this.#name === null) {
      const listed = list(rec(await this.post(this.target.relay, "/network/list", {}), "/network/list")["network_identifiers"], "network_identifiers");
      const first = rec(listed[0], "network_identifiers[0]");
      this.#name = text(first["network"], "network name");
    }
    const answer = await this.#ask(this.target.relay, "/network/configuration");
    const token = rec(answer["token"], "token");
    const milestone = isRecord(answer["milestone"]) ? answer["milestone"] : {};
    const crypto = isRecord(answer["crypto"]) ? answer["crypto"] : {};
    const name = text(answer["network"], "network");
    this.#name = name;
    const symbol = text(token["symbol"], "token.symbol");
    const decimals = count(token["decimals"], "token.decimals");
    if (symbol !== ROOT_TOKEN.symbol || decimals !== ROOT_TOKEN.decimals) throw new ChainError("bad-answer", "This node does not use ROOT with 18 decimals, so nothing is read from it.", { what: "token" });
    return {
      chainId: count(answer["chain_id"], "chain_id"),
      name,
      hrp: text(answer["hrp"], "hrp"),
      genesisHash: hash(answer["genesis_hash"], "genesis_hash"),
      token: { symbol: ROOT_TOKEN.symbol, decimals: ROOT_TOKEN.decimals },
      blockTime: typeof milestone["blockTime"] === "number" && milestone["blockTime"] >= 1 ? milestone["blockTime"] : 8,
      activeValidators: typeof milestone["activeValidators"] === "number" ? milestone["activeValidators"] : 53,
      minFee: typeof milestone["dynamicFees.minFee"] === "string" ? units(milestone["dynamicFees.minFee"], "minFee") : null,
      burnMinimum: typeof milestone["burn.minimumAmount"] === "string" ? units(milestone["burn.minimumAmount"], "burn minimum") : null,
      signatureScheme: typeof crypto["signature_scheme"] === "string" ? crypto["signature_scheme"] : null,
    };
  }

  /** Reads `/network/status` of the relay. */
  async status(): Promise<RelayStatus> {
    return readStatus(await this.#ask(this.target.relay, "/network/status"));
  }

  /** Reads `/indexer/status`; throws `unavailable` when no indexer is configured. */
  async indexerStatus(): Promise<IndexerStatus> {
    const answer = await this.#ask(this.#indexer(), "/indexer/status");
    const state = text(answer["state"], "state");
    if (state !== "following" && state !== "catching_up" && state !== "chain_mismatch" && state !== "halted") bad("state");
    const relay = isRecord(answer["relay"]) ? answer["relay"] : null;
    return {
      chainId: count(answer["chain_id"], "chain_id"),
      genesisHash: hash(answer["genesis_hash"], "genesis_hash"),
      indexedHeight: blockIdentifier(answer["indexed_block_identifier"], "indexed_block_identifier").height,
      state,
      relayTipHeight: relay && typeof relay["tip_index"] === "number" ? count(relay["tip_index"], "relay.tip_index") : null,
      softwareVersion: text(answer["software_version"], "software_version"),
    };
  }

  #indexer(): NodeBase {
    if (this.target.indexer === null) throw new ChainError("unavailable", "No indexer address is set for this network.");
    return this.target.indexer;
  }

  /** Current public name for an activity address. No balance or indexer read is needed. */
  async registeredName(address: string): Promise<string | undefined> {
    const details = await this.#ask(this.target.relay, "/account/details", { account_identifier: { address } });
    return accountName(details, address);
  }

  /** Fresh relay binding for a payment. Only the relay's specific missing-name answer means unregistered. */
  async resolveName(input: string, hrp: string): Promise<string | null> {
    if (!/^[a-zA-Z]{1,20}$/.test(input)) bad("name");
    const name = input.toLowerCase();
    let answer: Json;
    try {
      answer = await this.#ask(this.target.relay, "/name", { name });
    } catch (error) {
      if (error instanceof ChainError && error.code === "refused" &&
        error.details["status"] === 404 && error.details["nodeCode"] === "name_not_found") return null;
      throw error;
    }
    const record = rec(answer["name"], "name");
    const holder = text(record["holder"], "name.holder");
    if (record["name"] !== name || holder.trim() !== holder || addressProblemFor(holder, hrp)) bad("name.holder");
    return holder;
  }

  /** The balance, nonce and details of `address`. An address the chain has not seen is an empty account. */
  async account(address: string): Promise<AccountState> {
    const identifier = { account_identifier: { address } };
    const balance = await this.#ask(this.target.relay, "/account/balance", identifier);
    const stamp = blockIdentifier(balance["block_identifier"], "block_identifier");
    let total = 0n;
    for (const entry of list(balance["balances"], "balances")) {
      const item = rec(entry, "balances[]");
      if (isRoot(item["currency"])) total += units(item["value"], "balances[].value");
      if (total > MAX_UNITS) bad("balances");
    }
    const metadata = isRecord(balance["metadata"]) ? balance["metadata"] : {};
    const details = await this.#ask(this.target.relay, "/account/details", identifier);
    const authentication = isRecord(details["authentication"]) ? details["authentication"] : null;
    const vote = accountVote(details, address);
    const validatorObj = isRecord(details["validator"]) ? details["validator"] : null;
    const registeredName = accountName(details, address);
    // Compare only values from the same details response. A nonce gap is not a transaction count.
    const confirmed = readUnits(details["nonce"]);
    const pendingNonce = typeof details["mempool_nonce"] === "string" ? units(details["mempool_nonce"], "mempool_nonce") : null;
    const waiting = details["address"] === address && confirmed !== null && pendingNonce !== null &&
      pendingNonce > confirmed && pendingNonce < (1n << 64n);
    const validatorName = typeof validatorObj?.["name"] === "string"
      ? validatorObj["name"]
      : typeof details["validator_name"] === "string"
        ? details["validator_name"]
        : typeof details["name"] === "string" && details["ever_validator"] === true
          ? details["name"]
          : null;
    return {
      address,
      balance: total,
      nonce: metadata["nonce"] === undefined ? units(details["nonce"] ?? "0", "nonce") : units(metadata["nonce"], "metadata.nonce"),
      pendingNonce,
      ...(waiting ? { pendingAtNode: true } : {}),
      exists: details["exists"] === true || metadata["exists"] === true,
      authentication: authentication ? { state: text(authentication["state"], "authentication.state"), keyId: typeof authentication["key_id"] === "string" ? authentication["key_id"] : null } : null,
      everValidator: optionalBool(details["ever_validator"], "ever_validator"),
      canVote: accountAllowsVoting(details, address),
      vote: vote ?? [],
      voteUnavailable: vote === null,
      validatorName,
      ...(registeredName ? { registeredName } : {}),
      height: stamp.height,
    };
  }

  /** A page of the transactions that touch `address`, newest first (`/search/transactions` of the indexer). */
  async history(address: string, offset = 0, limit = 25): Promise<HistoryPage> {
    const answer = await this.#ask(this.#indexer(), "/search/transactions", { address, offset, limit });
    const stamp = answer["block_identifier"];
    const indexedHeight = stamp === undefined ? undefined : blockIdentifier(stamp, "block_identifier").height;
    const read = readHistory(answer, address);
    const entries = await this.#withPayoutSources(read.entries, address);
    return {
      entries, indexedHeight, skipped: read.skipped, total: count(answer["total_count"], "total_count"),
      nextOffset: typeof answer["next_offset"] === "number" ? count(answer["next_offset"], "next_offset") : null,
    };
  }

  /** The payouts of a page, named by where they came from (blockPayout.ts); the page is the same when the block headers cannot be read. */
  async #withPayoutSources(entries: HistoryEntry[], address: string): Promise<HistoryEntry[]> {
    const paid = entries.filter(entry => entry.credit !== undefined && entry.credit.reward > 0n);
    if (paid.length === 0) return entries;
    const sources = await readPayoutSources(body => this.#ask(this.#indexer(), "/search/blocks", body), address, paid.map(entry => entry.height));
    return entries.map(entry => {
      if (entry.credit === undefined || entry.credit.reward === 0n) return entry;
      const source = sources.get(entry.height) ?? "unknown";
      return { ...entry, type: payoutType(source), credit: { ...entry.credit, source } };
    });
  }

  /**
   * The transaction `id` as the indexer's search finds it by its identifier (the `transaction_identifier` filter of
   * `/search/transactions`), read for `address`: no entry when the chain has not included it. One search, however
   * old or new the transaction and however busy the account.
   */
  async lookup(address: string, id: string): Promise<readonly HistoryEntry[]> {
    const answer = await this.#ask(this.#indexer(), "/search/transactions", { transaction_identifier: { hash: id }, limit: 1 });
    const { entries, skipped } = readHistory(answer, address);
    if (skipped) {
      // Some indexers ignore the ID filter and return a page of unrelated records.
      // Preserve those entries only when every ID rules out the requested transaction.
      if (!entries.length) bad("transaction lookup");
      for (const item of list(answer["transactions"], "transactions")) {
        const transaction = rec(rec(item, "transactions[]")["transaction"], "transaction");
        if (hash(rec(transaction["transaction_identifier"], "transaction_identifier")["hash"], "hash") === id) bad("transaction lookup");
      }
    }
    return this.#withPayoutSources(entries, address);
  }

  /** A page of the newest blocks (`/search/blocks` of the indexer). */
  async blocks(offset = 0, limit = 10): Promise<BlockPage> {
    const answer = await this.#ask(this.#indexer(), "/search/blocks", { offset, limit });
    const blocks = list(answer["blocks"], "blocks").map((item): BlockSummary => {
      const found = rec(item, "blocks[]");
      const id = blockIdentifier(found["block_identifier"], "block_identifier");
      return {
        height: id.height, hash: id.hash, timestampMs: count(found["timestamp"], "timestamp"), producer: text(found["producer"], "producer"),
        round: count(found["round"], "round"), transactions: count(found["number_of_transactions"], "number_of_transactions"),
        totalFee: units(found["total_fee"], "total_fee"), reward: units(found["reward"], "reward"), finalized: optionalBool(found["finalized"], "finalized"),
      };
    });
    return { blocks, total: count(answer["total_count"], "total_count"), nextOffset: typeof answer["next_offset"] === "number" ? count(answer["next_offset"], "next_offset") : null };
  }

  /** A page of the validator directory (`/validator/list` of the relay). */
  async validators(offset = 0, limit = 100): Promise<ValidatorPage> {
    const answer = await this.#ask(this.target.relay, "/validator/list", { offset, limit });
    const validators = list(answer["validators"], "validators").map((item): ValidatorEntry => {
      const found = rec(item, "validators[]");
      const status = text(found["status"], "status");
      if (status !== "active" && status !== "resigned_temporary" && status !== "resigned_permanent") bad("status");
      const ranking = isRecord(found["ranking"]) ? found["ranking"] : {};
      const attestation = isRecord(found["attestation"]) ? found["attestation"] : {};
      return {
        name: text(found["name"], "name"), address: text(found["address"], "address"), status,
        registrationHeight: count(found["registration_height"], "registration_height"),
        inactivity: readInactivity(found, answer["block_identifier"]),
        rank: typeof ranking["rank"] === "number" ? count(ranking["rank"], "ranking.rank") : null,
        voteWeight: units(ranking["vote_weight"] ?? "0", "ranking.vote_weight"),
        voters: typeof ranking["voters"] === "number" ? count(ranking["voters"], "ranking.voters") : 0,
        softwareVersion: typeof attestation["software_version"] === "string" ? attestation["software_version"] : null,
      };
    });
    // Older relays can still supply registration data without a usable block identifier.
    let block: string | undefined;
    try { block = directoryBlock(answer); } catch { /* Leave seat information unavailable. */ }
    const nextOffset = answer["next_offset"] == null ? null : count(answer["next_offset"], "next_offset");
    return { block, validators, total: count(answer["total_count"], "total_count"), nextOffset };
  }

  /** The actual seat holders at the directory's block, including any awaiting replacement. */
  async roundValidators(block: string): Promise<ReadonlyMap<string, string>> {
    const answer = await this.#ask(this.target.relay, "/round/validators");
    const rows = list(answer["validators"], "validators");
    if (directoryBlock(answer) !== block || count(answer["seats"], "seats") !== rows.length) bad("round validators");
    const roster = new Map<string, string>();
    const names = new Set<string>();
    for (const row of rows) {
      const seat = rec(row, "validators[]");
      const address = text(seat["address"], "address");
      const name = text(seat["name"], "name");
      if (!address || !name || roster.has(address) || names.has(name)) bad("round validator");
      roster.set(address, name);
      names.add(name);
    }
    return roster;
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
  for (const item of list(answer["transactions"], "transactions")) {
    try {
      const entry = readHistoryEntry(item, address);
      if (entry !== null) entries.push(entry);
    } catch (reason) {
      if (!(reason instanceof ChainError) || reason.code !== "bad-answer") throw reason;
      skipped += 1;
    }
  }
  return { entries, skipped };
}

/**
 * One record of a history answer for `address`: a transaction, or the credits a block paid (`metadata.kind` `block`). Null for
 * a block-level record that credits the account nothing (a block of reward 0 and no fees): it is not a line of its history,
 * and not a record this reader failed to read.
 */
export function readHistoryEntry(item: unknown, address: string): HistoryEntry | null {
  const found = rec(item, "transactions[]");
  const block = blockIdentifier(found["block_identifier"], "block_identifier");
  const transaction = rec(found["transaction"], "transaction");
  if (rec(transaction["metadata"], "metadata")["kind"] === "block") return readBlockCredit(found, transaction, block, address);
  return readTransaction(found, transaction, block, address);
}

/** The credits a block paid `address`: the producer's payout (`REWARD`) and donations (`DONATION`). The record names no sender and no fee. */
function readBlockCredit(found: Json, transaction: Json, block: { height: number; hash: string }, address: string): HistoryEntry | null {
  const id = hash(rec(transaction["transaction_identifier"], "transaction_identifier")["hash"], "hash");
  let reward = 0n;
  let donation = 0n;
  let credited = false;
  for (const item of list(transaction["operations"], "operations")) {
    const operation = rec(item, "operations[]");
    const kind = text(operation["type"], "type");
    const account = rec(operation["account"], "account");
    if (text(account["address"], "address") !== address || (kind !== "REWARD" && kind !== "DONATION")) continue;
    const amount = units(rec(operation["amount"], "amount")["value"], "amount.value");
    credited = true;
    if (kind === "REWARD") reward += amount;
    else donation += amount;
  }
  // A block-level record with nothing for this account is not a part of its history.
  if (!credited) bad("block credit");
  // One that pays it 0 in every operation is not one either, and is left out without a count.
  if (reward === 0n && donation === 0n) return null;
  return {
    id, height: block.height, blockId: id, type: reward > 0n ? BLOCK_PAYOUT : BLOCK_DONATION, sender: "", nonce: 0n, fee: 0n, memo: "",
    confirmations: null, finalized: optionalBool(found["finalized"], "finalized"), direction: "received", payments: [], credit: { reward, donation },
  };
}

/** A claim or refund can pay the account that submitted it. Fees are separate. */
export function lockPayoutDirection(type: string, sender: string, viewer: string, operations: readonly unknown[]): HistoryEntry["direction"] | null {
  if (type !== "TIME_LOCK_CLAIM" && type !== "HTLC_CLAIM" && type !== "HTLC_REFUND") return null;
  const received = operations.some(op => isRecord(op) && op["type"] === type &&
    isRecord(op["account"]) && op["account"]["address"] === viewer &&
    isRecord(op["amount"]) && (readUnits(op["amount"]["value"]) ?? 0n) > 0n);
  return received ? "received" : sender === viewer ? "sent" : "other";
}

function readTransaction(found: Json, transaction: Json, block: { height: number; hash: string }, address: string): HistoryEntry {
  const id = hash(rec(transaction["transaction_identifier"], "transaction_identifier")["hash"], "hash");
  const meta = rec(transaction["metadata"], "metadata");
  const sender = text(meta["sender"], "sender");
  const operations = list(transaction["operations"], "operations").map(operation => rec(operation, "operations[]"));
  const body = isRecord(meta["body"]) ? meta["body"] : {};
  const outputs = Array.isArray(body["outputs"]) ? body["outputs"] : [];
  const typeName = text(meta["type_name"], "type_name");
  const payments = typeName === "TRANSFER"
    ? outputs.map(output => ({ address: text(rec(output, "outputs[]")["recipient"], "recipient"), amount: units(rec(output, "outputs[]")["amount"], "amount") }))
    : [];
  let amount: bigint | undefined;
  if (typeName === "BURN" && body["amount"] !== undefined) amount = units(body["amount"], "burn amount");
  if (typeName === "GENESIS_ISSUE") {
    for (const op of operations) {
      if (op["type"] !== "GENESIS_ISSUE" || !isRecord(op["account"]) || op["account"]["address"] !== address) continue;
      const value = units(rec(op["amount"], "amount")["value"], "genesis amount", true);
      if (value > 0n) amount = (amount ?? 0n) + value;
    }
  }
  const kind = typeName === "VALIDATOR_RESIGN" ? body["kind"] : undefined;
  let asset: HistoryEntry["asset"] | undefined;
  if (typeName === "TRANSFER" || typeName === "BURN") {
    const assetOp = operations.find(operation => operation["type"] !== "FEE" && isRecord(operation["amount"]) && isRecord(operation["amount"]["currency"]) && !isRoot(operation["amount"]["currency"]));
    const currency = assetOp && isRecord(assetOp["amount"]) && isRecord(assetOp["amount"]["currency"]) ? assetOp["amount"]["currency"] : null;
    const bodyAssetId = typeof body["asset_id"] === "string" ? body["asset_id"] : typeof body["asset"] === "string" ? body["asset"] : null;
    if (currency) {
      const curMeta = isRecord(currency["metadata"]) ? currency["metadata"] : null;
      const id = (typeof curMeta?.["asset_id"] === "string" ? curMeta["asset_id"] : bodyAssetId) ?? "";
      const symbol = typeof currency["symbol"] === "string" && currency["symbol"] !== "" ? currency["symbol"] : "ASSET";
      if (id || symbol !== ROOT_TOKEN.symbol) {
        const decimals = count(currency["decimals"], "decimals");
        if (decimals > 18) bad("decimals");
        asset = { id, symbol, decimals };
      }
    } else if (bodyAssetId && !/^0+$/.test(bodyAssetId)) {
      asset = { id: bodyAssetId, symbol: "ASSET", decimals: 0 };
    }
  }
  const received = operations.some(operation => isRecord(operation["account"]) && operation["account"]["address"] === address && operation["type"] !== "FEE" && isRecord(operation["amount"]) && typeof operation["amount"]["value"] === "string" && !operation["amount"]["value"].startsWith("-") && operation["amount"]["value"] !== "0");
  const direction: HistoryEntry["direction"] = lockPayoutDirection(typeName, sender, address, operations) ?? (sender === address
    ? (payments.length > 0 && payments.every(payment => payment.address === address) ? "to-self" : "sent")
    : received ? "received" : "other");
  return {
    id, height: block.height, blockId: block.hash, type: typeName, sender,
    nonce: units(meta["nonce"], "nonce"), fee: units(meta["fee"], "fee"), memo: typeof meta["memo"] === "string" ? meta["memo"] : "",
    confirmations: typeof meta["confirmations"] === "number" ? count(meta["confirmations"], "confirmations") : null,
    finalized: optionalBool(transactionFinality(meta, found), "finalized"), direction, payments,
    ...(amount !== undefined ? { amount } : {}),
    ...(kind === "temporary" || kind === "permanent" || kind === "revoke" ? { resignation: kind } : {}),
    ...(asset ? { asset } : {}),
  };
}

/** Reads a `/network/status` answer. */
export function readStatus(answer: Json): RelayStatus {
  const tip = blockIdentifier(answer["current_block_identifier"], "current_block_identifier");
  const genesis = blockIdentifier(answer["genesis_block_identifier"], "genesis_block_identifier");
  const sync = rec(answer["sync_status"], "sync_status");
  const metadata = rec(answer["metadata"], "metadata");
  return {
    height: tip.height, hash: tip.hash, timestampMs: count(answer["current_block_timestamp"], "current_block_timestamp"),
    synced: sync["synced"] === true, chainId: count(metadata["chain_id"], "metadata.chain_id"), genesisHash: genesis.hash,
    round: count(metadata["round"], "metadata.round"), seats: count(metadata["seats"], "metadata.seats"),
    softwareVersion: text(metadata["software_version"], "metadata.software_version"),
    finalizedHeight: metadata["finalized_height"] === undefined ? null : count(metadata["finalized_height"], "metadata.finalized_height"),
  };
}

// Address text: Bech32m (BIP-350), 32 bytes, the prefix of the network (`docs/spec/primitives.md`).
const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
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

/**
 * Why `textValue` is not an address with prefix `hrp`, or null when it is one: the length and
 * letters, the prefix, the Bech32m checksum and the 32 bytes of data. Only reads the text.
 */
export function addressProblemFor(textValue: string, hrp: string): string | null {
  const address = textValue.trim();
  if (address.length < 8 || address.length > 90) return "bad format";
  if (address !== address.toLowerCase()) return "bad format: use lowercase";
  const separator = address.lastIndexOf("1");
  if (separator < 1) return "bad format";
  const prefix = address.slice(0, separator);
  const data = [...address.slice(separator + 1)].map(char => ALPHABET.indexOf(char));
  if (data.length < 6 || data.some(value => value < 0)) return "bad format";
  const expanded = [...prefix].map(char => char.charCodeAt(0) >> 5).concat([0], [...prefix].map(char => char.charCodeAt(0) & 31));
  if (polymod([...expanded, ...data]) !== BECH32M) return "bad checksum";
  if (prefix !== hrp) return `wrong prefix, expected ${hrp}`;
  const symbols = data.slice(0, -6);
  if (symbols.length !== 52) return "wrong length";
  if ((symbols[51]! & 15) !== 0) return "bad padding";
  return null;
}
