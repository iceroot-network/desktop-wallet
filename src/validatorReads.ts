// The reads of the Validator page: one validator's record, seat, blocks, production, rounds, voters and reward sharing,
// from the relay and the indexer. Reads only; nothing here signs or sends. Each answer is read by shape and refused
// (`ChainError` `bad-answer`) when it does not fit, as chainReads.ts does, and an amount is read from its decimal text
// straight to a bigint.
//
// The indexer limits heavy reads (indexer.md, "Heavy reads": two at a time on the server, one per client; a refused
// one gets HTTP 503 at once). Every read of the page therefore goes through one queue, one request at a time, and a
// busy or rate-limited answer is tried again after 2, 4 and 8 seconds.

import { readUnits } from "./amount";
import { ask } from "./chainReads";
import type { ValidatorInactivity } from "./chainTypes";
import { accountAllowsVoting, accountVote, addressProblemFor, readInactivity } from "./heartwood";
import { ChainError } from "./shared/wallet-ops/heartwood";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
function bad(what: string): never { throw new ChainError("bad-answer", "The node's answer was not in the expected form.", { what }); }
const rec = (value: unknown, what: string): Json => (isRecord(value) ? value : bad(what));
const list = (value: unknown, what: string): unknown[] => (Array.isArray(value) ? value : bad(what));
const text = (value: unknown, what: string): string => (typeof value === "string" ? value : bad(what));
const count = (value: unknown, what: string): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : bad(what));
const units = (value: unknown, what: string): bigint => readUnits(value) ?? bad(what);
const flag = (value: unknown, what: string): boolean => (typeof value === "boolean" ? value : bad(what));
const address = (value: unknown, what: string): string => (typeof value === "string" && value.length > 0 && value.length < 200 ? value : bad(what));
const hash = (value: unknown, what: string): string => (typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : bad(what));

/** The block an answer was read at: its height and time. */
export type Stamp = { readonly height: number; readonly timeMs: number };
function stampOf(answer: Json): Stamp {
  return { height: count(rec(answer["block_identifier"], "block_identifier")["index"], "index"), timeMs: count(answer["timestamp"], "timestamp") };
}
function blockId(value: unknown, what: string): { height: number; hash: string } {
  const item = rec(value, what);
  return { height: count(item["index"], `${what}.index`), hash: hash(item["hash"], `${what}.hash`) };
}

// ---- the queue -----------------------------------------------------------------------------------

/** The waits before the first, second and third repeat of a busy read, in milliseconds. */
export const BACKOFF_MS: readonly number[] = [2000, 4000, 8000];

/** Whether a failed read means the indexer is busy or limiting requests (HTTP 503 or 429), which is worth repeating. */
export function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  const details = (error as { details?: unknown }).details;
  const status = isRecord(details) ? details["status"] : undefined;
  return code === "rate-limited" || status === 503 || status === 429;
}

/** Runs reads one after the other. A busy read is repeated after a wait; `busy` is true while it waits. */
export class ReadQueue {
  #tail: Promise<unknown> = Promise.resolve();
  #busy = false;
  #running = 0;
  /** The most reads that ran at one time, for the tests. */
  maxRunning = 0;
  readonly #listeners = new Set<() => void>();
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #waits: readonly number[];

  constructor(sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)), waits: readonly number[] = BACKOFF_MS) {
    this.#sleep = sleep;
    this.#waits = waits;
  }

  get busy(): boolean { return this.#busy; }
  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; }
  #setBusy(value: boolean) { if (this.#busy !== value) { this.#busy = value; for (const listener of this.#listeners) listener(); } }

  /** Queues `read`; it runs when every read queued before it has finished. A read whose `signal` has been cancelled is not started. */
  run<T>(read: () => Promise<T>, cancelled: () => boolean = () => false): Promise<T> {
    const result = this.#tail.then(async () => {
      for (let attempt = 0; ; attempt += 1) {
        if (cancelled()) {
          this.#setBusy(false);
          throw new ChainError("unavailable", "The read was cancelled.", { cancelled: true });
        }
        this.#running += 1;
        this.maxRunning = Math.max(this.maxRunning, this.#running);
        try {
          const value = await read();
          this.#setBusy(false);
          return value;
        } catch (error) {
          if (!isBusy(error) || attempt >= this.#waits.length) { this.#setBusy(false); throw error; }
        } finally {
          this.#running -= 1;
        }
        this.#setBusy(true);
        await this.#sleep(this.#waits[attempt]!);
      }
    });
    this.#tail = result.catch(() => undefined);
    return result;
  }
}

/** The queue every read of the page shares, so that the page's own reads never exceed the client's one heavy read. */
export const sharedQueue = new ReadQueue();

// ---- the answers ---------------------------------------------------------------------------------

export type ValidatorState = "active" | "resigned-temporary" | "resigned-permanent";
/** `rank` is null for a validator that is not ranked (a resigned one, or one with no standing yet). */
export type Ranking = { readonly round: number; readonly rank: number | null; readonly withinSeatLimit: boolean; readonly voteWeight: bigint; readonly voters: number };
export type ValidatorRecord = {
  readonly name: string;
  readonly address: string;
  readonly status: ValidatorState;
  readonly inactivity?: ValidatorInactivity;
  readonly registrationHeight: number;
  readonly ranking: Ranking | null;
  readonly softwareVersion: string | null;
  readonly stamp: Stamp;
};

/** The attestation member that holds the node's exact build stamp, for example `v0.2.0-testnet.1` (api.md 4.14: shown when present, else `software_version`). It names a build, not a key. */
const BUILD_STAMP = "release";

/** `/validator` of the relay: the validator by its address. */
export function readValidatorRecord(answer: Json): ValidatorRecord {
  const item = rec(answer["validator"], "validator");
  const status = text(item["status"], "status");
  if (status !== "active" && status !== "resigned_temporary" && status !== "resigned_permanent") bad("status");
  const ranking = item["ranking"] == null ? null : (() => {
    const entry = rec(item["ranking"], "ranking");
    return { round: count(entry["round"], "round"), rank: entry["rank"] == null ? null : count(entry["rank"], "rank"), withinSeatLimit: flag(entry["seated"], "seated"), voteWeight: units(entry["vote_weight"], "vote_weight"), voters: count(entry["voters"], "voters") };
  })();
  const attestation = isRecord(item["attestation"]) ? item["attestation"] : null;
  return {
    name: text(item["name"], "name"), address: address(item["address"], "address"),
    status: status === "active" ? "active" : status === "resigned_temporary" ? "resigned-temporary" : "resigned-permanent",
    registrationHeight: count(item["registration_height"], "registration_height"), ranking,
    inactivity: readInactivity(item, answer["block_identifier"]),
    softwareVersion: attestation === null ? null : typeof attestation[BUILD_STAMP] === "string" && attestation[BUILD_STAMP] !== "" ? attestation[BUILD_STAMP] : typeof attestation["software_version"] === "string" ? attestation["software_version"] : null,
    stamp: stampOf(answer),
  };
}

export type SeatState = {
  readonly seated: boolean;
  readonly seatedRank: number | null;
  /** The current round roster alone cannot establish eligibility. */
  readonly eligible: boolean | null;
  readonly jailedUntilRound: number | null;
  readonly withheldUntilRound: number | null;
  readonly change: "leaving" | "entering" | null;
};

/** `/finality/validator` of the relay: membership in the current round roster, or null without finality. */
export function readSeat(answer: Json): SeatState | null {
  if (!flag(answer["enforced"], "enforced")) return null;
  const jailed = answer["jailed"] == null ? null : rec(answer["jailed"], "jailed");
  const change = answer["pending_change"] == null ? null : rec(answer["pending_change"], "pending_change");
  const role = change === null ? null : text(change["role"], "role");
  if (role !== null && role !== "leaving" && role !== "entering") bad("role");
  return {
    seated: flag(answer["seated"], "seated"), seatedRank: answer["seated_rank"] == null ? null : count(answer["seated_rank"], "seated_rank"),
    eligible: flag(answer["eligible"], "eligible"),
    jailedUntilRound: jailed === null ? null : count(jailed["until_round"], "until_round"),
    withheldUntilRound: jailed === null ? null : count(jailed["withheld_until_round"], "withheld_until_round"),
    change: role,
  };
}

/** Without enforced finality only the current round can establish membership. */
function roundSeat(answer: Json, block: ReturnType<typeof blockId>, target: string): SeatState {
  const at = blockId(answer["block_identifier"], "block_identifier");
  const rows = list(answer["validators"], "validators");
  if (at.height !== block.height || at.hash !== block.hash || count(answer["seats"], "seats") !== rows.length) bad("round roster");
  const prefix = target.slice(0, target.lastIndexOf("1"));
  if (addressProblemFor(target, prefix)) bad("validator address");
  const members = new Set<string>();
  const names = new Set<string>();
  let rank: number | null = null;
  for (const [index, row] of rows.entries()) {
    const seat = rec(row, "round validator");
    const member = address(seat["address"], "address");
    const name = text(seat["name"], "name");
    if (member.trim() !== member || addressProblemFor(member, prefix) || members.has(member)
      || !name.trim() || names.has(name) || count(seat["rank"], "rank") !== index + 1) bad("round validator");
    members.add(member);
    names.add(name);
    if (member === target) rank = index + 1;
  }
  return { seated: rank !== null, seatedRank: rank, eligible: null, jailedUntilRound: null, withheldUntilRound: null, change: null };
}

/** Use one account snapshot for the current allocation, name and voting eligibility. */
export async function readVotingAccount(reader: HeartwoodReader, address: string) {
  const details = await ask(reader, "relay", "/account/details", { account_identifier: { address } });
  if (details["address"] !== address) bad("address");
  const name = details["name"] == null ? null : text(details["name"], "name");
  if (name !== null && !/^[a-z]{1,20}$/.test(name)) bad("name");
  const nonce = units(details["mempool_nonce"], "mempool_nonce");
  const vote = accountVote(details, address);
  if (!vote) throw new ChainError("bad-answer", "Vote status unavailable", { what: "vote[]" });
  const identity = { name, nonce, vote, validator: details["ever_validator"] === true };
  return { identity, canVote: accountAllowsVoting(details, address) };
}

export async function readVotingIdentity(reader: HeartwoodReader, address: string) {
  const { identity, canVote } = await readVotingAccount(reader, address);
  return { vote: identity.vote, canVote };
}

export type VoteCandidate = { name: string; address: string; voteOffline?: boolean; noAttestation?: boolean };

/** The page size of the voting list read: the relay's largest. */
const VOTING_PAGE = 100;
/** The most validators the voting list read takes, as the directory read does. */
const MAX_VOTING = 2_000;
const VOTING_LIST_REFUSED = "The relay's validator list does not end as it should, so the wallet stopped reading it. Try again later or connect to another relay.";
/** A relay that will not end the list: the read stops with this message and no partial list is used. */
function endlessList(why: string, details: Json = {}): never {
  throw new ChainError("unavailable", VOTING_LIST_REFUSED, { what: why, ...details });
}

/**
 * Every active validator the relay lists, with the guards of the directory read: a page with more entries than asked for,
 * a next cursor that does not move forward, an empty page or a page with no new name that still points on, and more than
 * `MAX_VOTING` validators are each refused, so a relay cannot keep the read going (at most 21 pages for one read). The
 * first entry of each name is kept.
 *
 * Ranks can change between two pages, so a validator can be missed. A list with fewer or more names than the relay counts
 * is read once more. If it is still not whole, it is refused.
 *
 * Use the receiving relay's verdict for each validator (api.md 4.14). Its pool can count activity outside
 * the displayed attestation window. Only fall back to seat and attestation data without a boolean verdict.
 */
export async function readVotingValidators(reader: HeartwoodReader): Promise<VoteCandidate[]> {
  return await readVotingList(reader) ?? await readVotingList(reader) ?? endlessList("not-whole");
}

/** One read of the list. Null when the relay counts another number of validators than it listed. */
async function readVotingList(reader: HeartwoodReader): Promise<VoteCandidate[] | null> {
  const candidates: VoteCandidate[] = [];
  const checkSeat: VoteCandidate[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (;;) {
    const page = await ask(reader, "relay", "/validator/list", { status: ["active"], offset, limit: VOTING_PAGE });
    const entries = list(page["validators"], "validators");
    if (entries.length > VOTING_PAGE) endlessList("page-too-long", { offset });
    const before = seen.size;
    for (const raw of entries) {
      const item = rec(raw, "validators[]");
      const named = text(item["name"], "validator name");
      const fresh = !seen.has(named);
      seen.add(named);
      if (seen.size > MAX_VOTING) endlessList("too-many", { limit: MAX_VOTING });
      if (item["status"] !== "active" || !fresh) continue;
      const name = named;
      if (!/^[a-z]{1,20}$/.test(name)) bad("validator name");
      const candidate: VoteCandidate = { name, address: address(item["address"], "validator address") };
      candidates.push(candidate);
      const offline = item["vote_offline"];
      if (typeof offline === "boolean") {
        candidate.voteOffline = offline;
        continue;
      }
      const ranking = isRecord(item["ranking"]) ? item["ranking"] : {};
      const round = ranking["round"];
      const attested = isRecord(item["attestation"]) ? item["attestation"]["round"] : null;
      if (typeof attested === "number" && Number.isSafeInteger(attested) && attested >= 0 &&
          (typeof round !== "number" || attested === round || attested === round - 1)) continue;
      candidate.noAttestation = ranking["seated"] === true;
      checkSeat.push(candidate);
    }
    if (page["next_offset"] == null) {
      if (page["total_count"] != null && count(page["total_count"], "total_count") !== seen.size) return null;
      break;
    }
    const next = count(page["next_offset"], "next_offset");
    if (next <= offset) endlessList("cursor-not-forward", { offset });
    if (seen.size === before) endlessList(entries.length === 0 ? "empty-page" : "no-new-name", { offset });
    offset = next;
  }

  // Check only missing attestations, independent of the wallet's choices. Bound
  // concurrent reads and keep the ranking fallback on relays without seat data.
  for (let start = 0; start < checkSeat.length; start += 4) {
    const batch = checkSeat.slice(start, start + 4);
    const seats = await Promise.all(batch.map(candidate =>
      ask(reader, "relay", "/finality/validator", { validator_identifier: { address: candidate.address } })
        .then(readSeat).catch(() => null)));
    if (seats.every(seat => !seat)) break;
    seats.forEach((seat, index) => {
      if (seat) batch[index].noAttestation = seat.seated || seat.change === "entering";
    });
  }
  return candidates;
}

export type RewardBlock = {
  readonly height: number;
  readonly timeMs: number;
  readonly round: number;
  /** The block's reward. */
  readonly reward: bigint;
  readonly fees: bigint;
  /** What reached the validator's account: the reward less donations, plus the fees less the burned part. */
  readonly received: bigint;
};
export type RewardPage = { readonly blocks: readonly RewardBlock[]; readonly total: number; readonly nextOffset: number | null; readonly stamp: Stamp };

/** `/search/blocks` of the indexer, for one producer. */
export function readRewardPage(answer: Json, producer: string): RewardPage {
  const blocks = list(answer["blocks"], "blocks").map((entry): RewardBlock => {
    const item = rec(entry, "blocks[]");
    if (address(item["producer"], "producer") !== producer) bad("producer");
    return {
      height: blockId(item["block_identifier"], "block_identifier").height, timeMs: count(item["timestamp"], "timestamp"), round: count(item["round"], "round"),
      reward: units(item["reward"], "reward"), fees: units(item["total_fee"], "total_fee"), received: units(item["forger_payout"], "forger_payout"),
    };
  });
  const nextOffset = answer["next_offset"] == null ? null : count(answer["next_offset"], "next_offset");
  return { blocks, total: count(answer["total_count"], "total_count"), nextOffset, stamp: stampOf(answer) };
}

export type ReliabilityWindow = { readonly days: number; readonly produced: number; readonly missed: number; readonly seatedSeconds: number; readonly ppm: number | null; readonly reason: string | null };
/** `/validator/reliability` of the indexer: production over 30, 90 and 365 days. */
export function readReliability(answer: Json): { readonly windows: readonly ReliabilityWindow[]; readonly stamp: Stamp } {
  const windows = list(answer["windows"], "windows").map((entry): ReliabilityWindow => {
    const item = rec(entry, "windows[]");
    const ppm = item["ppm"] == null ? null : count(item["ppm"], "ppm");
    if (ppm !== null && ppm > 1_000_000) bad("ppm");
    return {
      days: count(item["days"], "days"), produced: count(item["produced"], "produced"), missed: count(item["missed"], "missed"), seatedSeconds: count(item["seated_seconds"], "seated_seconds"),
      ppm, reason: typeof item["reason"] === "string" ? item["reason"] : null,
    };
  });
  return { windows, stamp: stampOf(answer) };
}

export type MissedSlot = { readonly slot: number; readonly timeMs: number; readonly nextBlock: number };
/** `/search/missed-slots` of the indexer. */
export function readMissedSlots(answer: Json): { readonly slots: readonly MissedSlot[]; readonly total: number; readonly stamp: Stamp } {
  const slots = list(answer["missed_slots"], "missed_slots").map((entry): MissedSlot => {
    const item = rec(entry, "missed_slots[]");
    return { slot: count(item["slot"], "slot"), timeMs: count(item["time_ms"], "time_ms"), nextBlock: blockId(item["next_block_identifier"], "next_block_identifier").height };
  });
  return { slots, total: count(answer["total_count"], "total_count"), stamp: stampOf(answer) };
}

export type RoundEntry = { readonly round: number; readonly rank: number; readonly withinSeatLimit: boolean; readonly voteWeight: bigint; readonly voters: number; readonly timeMs: number };
/** `/validator/rounds` of the indexer, newest round first. */
export function readRounds(answer: Json): { readonly rounds: readonly RoundEntry[]; readonly total: number; readonly stamp: Stamp } {
  const rounds = list(answer["rounds"], "rounds").map((entry): RoundEntry => {
    const item = rec(entry, "rounds[]");
    return { round: count(item["round"], "round"), rank: count(item["rank"], "rank"), withinSeatLimit: flag(item["seated"], "seated"), voteWeight: units(item["vote_weight"], "vote_weight"), voters: count(item["voters"], "voters"), timeMs: count(item["snapshot_time_ms"], "snapshot_time_ms") };
  });
  return { rounds, total: count(answer["total_count"], "total_count"), stamp: stampOf(answer) };
}

export type Voter = { readonly address: string; readonly weight: bigint; readonly basisPoints: number; readonly counts: boolean };
/** `/validator/voters` of the relay, heaviest first. */
export function readVoters(answer: Json): { readonly voters: readonly Voter[]; readonly total: number; readonly stamp: Stamp } {
  const voters = list(answer["voters"], "voters").map((entry): Voter => {
    const item = rec(entry, "voters[]");
    return { address: address(item["address"], "address"), weight: units(item["weight"], "weight"), basisPoints: count(item["basis_points"], "basis_points"), counts: flag(item["counts"], "counts") };
  });
  return { voters, total: count(answer["total_count"], "total_count"), stamp: stampOf(answer) };
}

export type Terms = { readonly shareBasisPoints: number; readonly intervalDays: number; readonly payoutAddress: string; readonly declaredAt: number; readonly effectiveFromMs: number };
function readTermsEntry(value: unknown, what: string): Terms {
  const item = rec(value, what);
  return {
    shareBasisPoints: count(item["share_basis_points"], "share_basis_points"), intervalDays: count(item["interval_days"], "interval_days"), payoutAddress: address(item["payout_address"], "payout_address"),
    declaredAt: blockId(item["block_identifier"], "block_identifier").height, effectiveFromMs: count(item["effective_from_ms"], "effective_from_ms"),
  };
}
type RunningInterval = { readonly startMs: number; readonly endMs: number; readonly terms: Terms };

/** Replay the indexer's interval cursor at the terms snapshot (indexer.md 6.1–6.2).
 * Skip whole periods between changes. A declaration inside a period waits for its end. */
function runningInterval(timeline: readonly Terms[], current: Terms | null, stamp: Stamp): RunningInterval | "unknown" | null {
  const day = 86_400_000;
  if (timeline.some((entry, i) => (entry.intervalDays !== 1 && entry.intervalDays !== 7) || entry.shareBasisPoints > 10_000 ||
    entry.declaredAt > stamp.height || (i > 0 && entry.declaredAt < timeline[i - 1]!.declaredAt))) return "unknown";
  const replaced = replacedBy(timeline);
  const active = timeline.filter((entry, i) => replaced[i] === null && entry.effectiveFromMs <= stamp.timeMs);
  const latest = active.at(-1);
  if (!latest) return current ? "unknown" : null;
  if (!current || current.declaredAt !== latest.declaredAt || current.effectiveFromMs !== latest.effectiveFromMs ||
      current.intervalDays !== latest.intervalDays || current.shareBasisPoints !== latest.shareBasisPoints ||
      current.payoutAddress !== latest.payoutAddress) return "unknown";

  let terms = active[0]!;
  let startMs = terms.effectiveFromMs;
  for (const next of active.slice(1)) {
    const length = terms.intervalDays * day;
    const periods = Math.max(0, Math.ceil((next.effectiveFromMs - startMs) / length));
    const boundary = startMs + periods * length;
    if (boundary > stamp.timeMs) break;
    startMs = boundary;
    terms = next;
  }
  const length = terms.intervalDays * day;
  startMs += Math.floor((stamp.timeMs - startMs) / length) * length;
  const endMs = startMs + length;
  return Number.isFinite(new Date(endMs).getTime()) ? { startMs, endMs, terms } : "unknown";
}

/** The measurement endpoint only reports ended periods. Never infer the open one from a partial history. */
export function readTerms(answer: Json) {
  const inForce = answer["in_force"] == null ? null : readTermsEntry(answer["in_force"], "in_force");
  const timeline = list(answer["terms"], "terms").map(entry => readTermsEntry(entry, "terms[]"));
  const stamp = stampOf(answer);
  const complete = answer["total_count"] === timeline.length && answer["next_offset"] == null;
  const running: RunningInterval | "unknown" | null = complete ? runningInterval(timeline, inForce, stamp) : "unknown";
  return { inForce, timeline, stamp, running } as const;
}

/**
 * For each declaration of a timeline (oldest first, in block order), the height of the declaration that keeps it from ever
 * taking force, or null when it does take force (indexer.md 6.1: the terms in force at a time are those of the latest
 * declaration with `effective_from` at or before it, so a declaration is never in force when a later one takes effect no later than it).
 */
export function replacedBy(timeline: readonly Terms[]): readonly (number | null)[] {
  return timeline.map((entry, at) => timeline.slice(at + 1).find(later => later.effectiveFromMs <= entry.effectiveFromMs)?.declaredAt ?? null);
}

export type SharingInterval = {
  readonly startMs: number; readonly endMs: number; readonly state: "settling" | "closed";
  readonly shareBasisPoints: number; readonly intervalDays: number; readonly payoutAddress: string; readonly pool: bigint; readonly owed: bigint; readonly expected: bigint; readonly credited: bigint; readonly shortfall: bigint;
  readonly ratioPpm: number; readonly showsShortfall: boolean;
};
export type SharingSummary = { readonly closed: number; readonly withShortfall: number; readonly ratioPpm: number };
/** `/validator/sharing` of the indexer: the measured intervals and their summary. */
export function readSharing(answer: Json): { readonly intervals: readonly SharingInterval[]; readonly summary: SharingSummary; readonly total: number; readonly stamp: Stamp } {
  const intervals = list(answer["intervals"], "intervals").map((entry): SharingInterval => {
    const item = rec(entry, "intervals[]");
    const state = text(item["state"], "state");
    if (state !== "settling" && state !== "closed") bad("state");
    const terms = rec(item["terms"], "terms");
    const ratio = count(item["ratio_ppm"], "ratio_ppm");
    return {
      startMs: count(item["start_ms"], "start_ms"), endMs: count(item["end_ms"], "end_ms"), state, shareBasisPoints: count(terms["share_basis_points"], "share_basis_points"),
      intervalDays: count(terms["interval_days"], "interval_days"), payoutAddress: address(terms["payout_address"], "payout_address"),
      pool: units(item["pool"], "pool"), owed: units(item["owed"], "owed"), expected: units(item["expected"], "expected"), credited: units(item["credited"], "credited"), shortfall: units(item["shortfall"], "shortfall"),
      ratioPpm: ratio, showsShortfall: item["shows_shortfall"] === true,
    };
  });
  const summary = rec(answer["summary"], "summary");
  return {
    intervals, total: count(answer["total_count"], "total_count"), stamp: stampOf(answer),
    summary: { closed: count(summary["closed_intervals"], "closed_intervals"), withShortfall: count(summary["intervals_with_shortfall"], "intervals_with_shortfall"), ratioPpm: count(summary["ratio_ppm"], "ratio_ppm") },
  };
}

/** The reward tiers of `/network/configuration`: all zero means the network pays no block reward yet. */
export function readRewardTiers(answer: Json): readonly bigint[] {
  const milestone = rec(answer["milestone"], "milestone");
  const tiers = milestone["reward.tiers"];
  if (tiers === undefined) return [];
  return list(tiers, "reward.tiers").map(tier => units(tier, "reward.tiers[]"));
}

/** The finalized height of `/network/status`, or null when the network has no finality. */
export function readFinalizedHeight(answer: Json): number | null {
  const metadata = rec(answer["metadata"], "metadata");
  return metadata["finalized_height"] == null ? null : count(metadata["finalized_height"], "finalized_height");
}

// ---- the reads ------------------------------------------------------------------------------------

/** One validator's reads. The page takes this as a value, so that a test can give it recorded answers. */
export interface ValidatorReads {
  readonly queue: ReadQueue;
  record(address: string): Promise<ValidatorRecord>;
  seat(address: string): Promise<SeatState | null>;
  rewardTiers(): Promise<readonly bigint[]>;
  finalizedHeight(cancelled?: () => boolean): Promise<number | null>;
  /** The time of a block, for the day a validator registered. */
  blockTime(height: number, cancelled?: () => boolean): Promise<number>;
  rewardBlocks(address: string, query: { readonly offset: number; readonly limit: number; readonly minTimeMs?: number; readonly maxTimeMs?: number }, cancelled?: () => boolean): Promise<RewardPage>;
  reliability(address: string): Promise<{ readonly windows: readonly ReliabilityWindow[]; readonly stamp: Stamp }>;
  missedSlots(address: string, offset: number, limit: number): Promise<{ readonly slots: readonly MissedSlot[]; readonly total: number; readonly stamp: Stamp }>;
  rounds(address: string, offset: number, limit: number): Promise<{ readonly rounds: readonly RoundEntry[]; readonly total: number; readonly stamp: Stamp }>;
  voters(address: string, offset: number, limit: number): Promise<{ readonly voters: readonly Voter[]; readonly total: number; readonly stamp: Stamp }>;
  terms(address: string): Promise<ReturnType<typeof readTerms>>;
  sharing(address: string, offset: number, limit: number): Promise<{ readonly intervals: readonly SharingInterval[]; readonly summary: SharingSummary; readonly total: number; readonly stamp: Stamp }>;
}

/** The reads over a reader, each queued on `queue`. `cancelled` stops a read that has not started. */
export function validatorReads(reader: HeartwoodReader, queue: ReadQueue = sharedQueue): ValidatorReads {
  const who = (value: string) => ({ validator_identifier: { address: value } });
  const via = <T,>(to: "relay" | "indexer", route: string, extra: Json, read: (answer: Json) => T, cancelled?: () => boolean): Promise<T> =>
    queue.run(async () => read(await ask(reader, to, route, extra)), cancelled);
  return {
    queue,
    record: value => via("relay", "/validator", who(value), answer => {
      const record = readValidatorRecord(answer);
      if (record.address !== value) bad("validator.address");
      return record;
    }),
    seat: async value => {
      const answer = await via("relay", "/finality/validator", who(value), data => data);
      if (answer["enforced"] !== false) return readSeat(answer);
      const block = blockId(answer["block_identifier"], "block_identifier");
      return via("relay", "/round/validators", {}, roster => roundSeat(roster, block, value));
    },
    rewardTiers: () => via("relay", "/network/configuration", {}, readRewardTiers),
    finalizedHeight: cancelled => via("relay", "/network/status", {}, readFinalizedHeight, cancelled),
    blockTime: (height, cancelled) => via("relay", "/block", { block_identifier: { index: height } }, answer => count(rec(answer["block"], "block")["timestamp"], "timestamp"), cancelled),
    rewardBlocks: (value, query, cancelled) => via("indexer", "/search/blocks", {
      ...who(value), offset: query.offset, limit: query.limit,
      ...(query.minTimeMs === undefined ? {} : { min_time_ms: query.minTimeMs }), ...(query.maxTimeMs === undefined ? {} : { max_time_ms: query.maxTimeMs }),
    }, answer => readRewardPage(answer, value), cancelled),
    reliability: value => via("indexer", "/validator/reliability", { ...who(value), windows: [30, 90, 365] }, readReliability),
    missedSlots: (value, offset, limit) => via("indexer", "/search/missed-slots", { ...who(value), offset, limit }, readMissedSlots),
    rounds: (value, offset, limit) => via("indexer", "/validator/rounds", { ...who(value), offset, limit }, readRounds),
    voters: (value, offset, limit) => via("relay", "/validator/voters", { ...who(value), offset, limit }, readVoters),
    terms: value => via("indexer", "/validator/terms", { ...who(value), limit: 100 }, readTerms),
    sharing: (value, offset, limit) => via("indexer", "/validator/sharing", { ...who(value), window_days: 30, offset, limit }, readSharing),
  };
}

/** Whether a failure says the indexer has not seen the validator yet (`validator_not_found`). */
export function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const details = (error as { details?: unknown }).details;
  return isRecord(details) && details["nodeCode"] === "validator_not_found";
}
