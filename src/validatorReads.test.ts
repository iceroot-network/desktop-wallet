import { expect, test } from "vitest";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import recorded from "./test/validator-answers.json";
import {
  BACKOFF_MS, ReadQueue, isBusy, isNotFound, readFinalizedHeight, readMissedSlots, readReliability, readRewardPage, readRewardTiers, readRounds, readSeat, readSharing, readTerms,
  readValidatorRecord, readVoters, validatorReads,
} from "./validatorReads";

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
type Json = Record<string, unknown>;
const addresses = recorded.addresses;
const rejects = (read: () => unknown) => { try { read(); } catch (error) { return (error as { code?: string; details?: Record<string, unknown> }); } return null; };

test("a seated validator's record is read: status, registration, ranking and software", () => {
  const record = readValidatorRecord(clone(recorded.seated.record) as Json);
  expect(record.address).toBe(addresses.seated);
  expect(record.status).toBe("active");
  expect(record.registrationHeight).toBe(1);
  expect(record.ranking).toMatchObject({ withinSeatLimit: true, rank: 1 });
  expect(typeof record.ranking?.voteWeight).toBe("bigint");
  expect(record.softwareVersion).toBe("0.1.0");
  expect(record.stamp.height).toBeGreaterThan(0);
});

test("a validator with no standing has a ranking without a rank, and a resigned one reads as resigned", () => {
  const standby = readValidatorRecord(clone(recorded.standby.record) as Json);
  expect(standby.ranking?.rank).toBeNull();
  expect(standby.ranking?.withinSeatLimit).toBe(false);
  expect(readValidatorRecord(clone(recorded.resigned.record) as Json).status).toBe("resigned-temporary");
});

test("a record that does not fit is refused as a bad answer, not shown", () => {
  const broken = (change: (answer: Json) => void) => { const answer = clone(recorded.seated.record) as Json; change(answer); return rejects(() => readValidatorRecord(answer)); };
  expect(broken(answer => { delete answer["validator"]; })?.code).toBe("bad-answer");
  expect(broken(answer => { (answer["validator"] as Json)["status"] = "gone"; })?.code).toBe("bad-answer");
  expect(broken(answer => { (answer["validator"] as Json)["registration_height"] = -1; })?.code).toBe("bad-answer");
  expect(broken(answer => { ((answer["validator"] as Json)["ranking"] as Json)["vote_weight"] = "1.5"; })?.code).toBe("bad-answer");
  expect(broken(answer => { delete answer["timestamp"]; })?.code).toBe("bad-answer");
});

test("the seat comes from the finality answer, and a network without finality has none", () => {
  const seat = readSeat(clone(recorded.seated.seat) as Json);
  expect(seat).toMatchObject({ seated: true, seatedRank: 1, eligible: true, jailedUntilRound: null, change: null });
  expect(readSeat({ block_identifier: { index: 1, hash: "a".repeat(64) }, timestamp: 1, enforced: false })).toBeNull();
  const jailed = { enforced: true, seated: false, seated_rank: null, eligible: false, jailed: { until_round: 40, withheld_until_round: 44, evidence_height: 9 }, pending_change: { election_height: 5, role: "leaving" } };
  expect(readSeat(jailed)).toEqual({ seated: false, seatedRank: null, eligible: false, jailedUntilRound: 40, withheldUntilRound: 44, change: "leaving" });
  expect(rejects(() => readSeat({ ...jailed, pending_change: { election_height: 5, role: "sideways" } }))?.code).toBe("bad-answer");
  expect(rejects(() => readSeat({ enforced: true }))?.code).toBe("bad-answer");
});

test("a page of blocks gives amounts as bigint and refuses a block of another producer", () => {
  const page = readRewardPage(clone(recorded.seated.blocks) as Json, addresses.seated);
  expect(page.blocks.length).toBeGreaterThan(0);
  const first = page.blocks[0]!;
  expect(first.reward).toBe(1_800_000_000_000_000_000n);
  expect(first.received).toBe(1_620_000_000_000_000_000n);
  expect(first.fees).toBe(0n);
  expect(page.total).toBeGreaterThanOrEqual(page.blocks.length);
  expect(rejects(() => readRewardPage(clone(recorded.seated.blocks) as Json, addresses.standby))?.code).toBe("bad-answer");
  const broken = clone(recorded.seated.blocks) as Json;
  ((broken["blocks"] as Json[])[0]!)["forger_payout"] = 12;
  expect(rejects(() => readRewardPage(broken, addresses.seated))?.code).toBe("bad-answer");
});

test("production windows keep the reason when there is no figure, and refuse a ratio above one", () => {
  const { windows } = readReliability(clone(recorded.seated.reliability) as Json);
  expect(windows.map(window => window.days)).toEqual([30, 90, 365]);
  expect(windows[0]).toMatchObject({ ppm: null, reason: "insufficient_history" });
  const figure = { block_identifier: { index: 2, hash: "a".repeat(64) }, timestamp: 1, as_of_seconds: 5, windows: [{ days: 30, produced: 6000, missed: 3, seated_seconds: 1_905_000, ppm: 999_500 }] };
  expect(readReliability(figure).windows[0]).toMatchObject({ ppm: 999_500, reason: null, produced: 6000, missed: 3 });
  expect(rejects(() => readReliability({ ...figure, windows: [{ ...figure.windows[0], ppm: 1_000_001 }] }))?.code).toBe("bad-answer");
});

test("missed slots, rounds and voters are read by shape", () => {
  expect(readMissedSlots(clone(recorded.seated.missed) as Json).slots).toEqual([]);
  const slot = { block_identifier: { index: 9, hash: "b".repeat(64) }, timestamp: 1, total_count: 1, missed_slots: [{ slot: 7, time_ms: 56000, time_seconds: 56, validator: { name: "x", address: "tice1x" }, next_block_identifier: { index: 8, hash: "c".repeat(64) } }] };
  expect(readMissedSlots(slot).slots).toEqual([{ slot: 7, timeMs: 56000, nextBlock: 8 }]);
  const rounds = readRounds(clone(recorded.seated.rounds) as Json);
  expect(rounds.rounds[0]).toMatchObject({ rank: 1, withinSeatLimit: true });
  expect(rounds.total).toBeGreaterThan(0);
  const voters = readVoters(clone(recorded.seated.voters) as Json);
  expect(voters.total).toBe(1);
  expect(voters.voters[0]).toMatchObject({ basisPoints: 235, counts: true });
  expect(typeof voters.voters[0]!.weight).toBe("bigint");
  const notCounted = clone(recorded.seated.voters) as Json;
  ((notCounted["voters"] as Json[])[0]!)["counts"] = false;
  expect(readVoters(notCounted).voters[0]!.counts).toBe(false);
  ((notCounted["voters"] as Json[])[0]!)["counts"] = "no";
  expect(rejects(() => readVoters(notCounted))?.code).toBe("bad-answer");
});

test("sharing terms: a declared term that is not in force yet, and one that is", () => {
  const pending = readTerms(clone(recorded.standby.terms) as Json);
  expect(pending.inForce).toBeNull();
  expect(pending.timeline).toHaveLength(1);
  expect(pending.timeline[0]!.shareBasisPoints).toBeGreaterThan(0);
  const term = { block_identifier: { index: 12500, hash: "6".repeat(64) }, timestamp: 1, transaction_identifier: { hash: "7".repeat(64) }, share_basis_points: 2000, interval_days: 1, payout_address: "tice1yqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdec8yark0pa8clsftulu6", effective_from_ms: 1_767_484_800_000, effective_from_seconds: 259_200 };
  const inForce = readTerms({ block_identifier: { index: 238_126, hash: "1".repeat(64) }, timestamp: 1_769_130_600_000, in_force: term, terms: [term], total_count: 1 });
  expect(inForce.inForce).toMatchObject({ shareBasisPoints: 2000, intervalDays: 1, declaredAt: 12500 });
});

// The closed interval with a shortfall is the worked example of indexer.md section 6.6. SYNTHETIC: a real closed interval needs two days on a devnet.
const SYNTHETIC_SHARING = {
  block_identifier: { index: 238_126, hash: "1".repeat(64) }, timestamp: 1_769_130_600_000,
  intervals: [{
    start_seconds: 1_728_000, end_seconds: 1_814_400, start_ms: 1_768_953_600_000, end_ms: 1_769_040_000_000, state: "closed",
    terms: { share_basis_points: 2000, interval_days: 1, payout_address: "tice1yqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdec8yark0pa8clsftulu6" },
    pool: "5320000000000000000", owed: "1064000000000000000", expected: "1064000000000000000", credited: "339400000000000000", shortfall: "724600000000000000",
    paid_total: "339400000000000000", ratio_ppm: 318_984, shows_shortfall: true, snapshots: 4,
  }, {
    start_seconds: 1_814_400, end_seconds: 1_900_800, start_ms: 1_769_040_000_000, end_ms: 1_769_126_400_000, state: "settling",
    terms: { share_basis_points: 2000, interval_days: 1, payout_address: "tice1yqsjygeyy5nzw2pf9g4jctfw9ucrzv3nxs6nvdec8yark0pa8clsftulu6" },
    pool: "100", owed: "20", expected: "20", credited: "0", shortfall: "20", paid_total: "0", ratio_ppm: 0, snapshots: 1,
  }],
  summary: { closed_intervals: 1, intervals_with_shortfall: 1, expected: "1064000000000000000", credited: "339400000000000000", shortfall: "724600000000000000", ratio_ppm: 318_984 },
  total_count: 2,
};
test("sharing intervals: a closed one with a shortfall and a settling one, and the summary", () => {
  const { intervals, summary } = readSharing(clone(SYNTHETIC_SHARING));
  expect(intervals[0]).toMatchObject({ state: "closed", showsShortfall: true, shortfall: 724_600_000_000_000_000n, ratioPpm: 318_984 });
  expect(intervals[1]).toMatchObject({ state: "settling", showsShortfall: false });
  expect(summary).toEqual({ closed: 1, withShortfall: 1, ratioPpm: 318_984 });
  const empty = readSharing(clone(recorded.standby.sharing) as Json);
  expect(empty.intervals).toEqual([]);
  expect(rejects(() => readSharing({ ...clone(SYNTHETIC_SHARING), intervals: [{ ...SYNTHETIC_SHARING.intervals[0], state: "open" }] }))?.code).toBe("bad-answer");
});

test("the network's reward tiers and finalized height are read; all-zero tiers mean no reward yet", () => {
  expect(readRewardTiers(clone(recorded.configuration) as Json)).toEqual([1_800_000_000_000_000_000n, 1_900_000_000_000_000_000n, 2_000_000_000_000_000_000n, 2_100_000_000_000_000_000n, 2_200_000_000_000_000_000n]);
  expect(readRewardTiers({ milestone: { "reward.tiers": ["0", "0"] } })).toEqual([0n, 0n]);
  expect(readRewardTiers({ milestone: {} })).toEqual([]);
  expect(rejects(() => readRewardTiers({ milestone: { "reward.tiers": [1.8] } }))?.code).toBe("bad-answer");
  expect(readFinalizedHeight(clone(recorded.status) as Json)).toBeGreaterThan(0);
  expect(readFinalizedHeight({ metadata: {} })).toBeNull();
});

test("a busy indexer is told from other failures by its status", () => {
  expect(isBusy({ code: "refused", details: { status: 503 } })).toBe(true);
  expect(isBusy({ code: "rate-limited", details: { status: 429 } })).toBe(true);
  expect(isBusy({ code: "refused", details: { status: 404 } })).toBe(false);
  expect(isBusy({ code: "unavailable", details: {} })).toBe(false);
  expect(isBusy(new Error("x"))).toBe(false);
  expect(isBusy(null)).toBe(false);
  expect(isNotFound({ details: { nodeCode: "validator_not_found" } })).toBe(true);
  expect(isNotFound({ details: { nodeCode: "unavailable" } })).toBe(false);
});

test("the queue runs one read at a time, in order", async () => {
  const queue = new ReadQueue(async () => {});
  const order: string[] = [];
  const read = (name: string, ms: number) => queue.run(async () => { order.push(`start ${name}`); await new Promise(resolve => setTimeout(resolve, ms)); order.push(`end ${name}`); return name; });
  const results = await Promise.all([read("a", 20), read("b", 5), read("c", 1)]);
  expect(results).toEqual(["a", "b", "c"]);
  expect(order).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  expect(queue.maxRunning).toBe(1);
});

test("a busy read is tried again after 2, 4 and 8 seconds, then given up", async () => {
  const waits: number[] = [];
  const queue = new ReadQueue(async ms => { waits.push(ms); });
  let calls = 0;
  const busy = Object.assign(new Error("busy"), { code: "refused", details: { status: 503 } });
  const value = await queue.run(async () => { calls += 1; if (calls < 4) throw busy; return "done"; });
  expect(value).toBe("done");
  expect(waits).toEqual([2000, 4000, 8000]);
  expect(BACKOFF_MS).toEqual([2000, 4000, 8000]);
  waits.length = 0;
  calls = 0;
  await expect(queue.run(async () => { calls += 1; throw busy; })).rejects.toBe(busy);
  expect(calls).toBe(4);
  expect(waits).toEqual([2000, 4000, 8000]);
  expect(queue.busy).toBe(false);
});

test("the queue says it is busy while it waits, and a failure that is not busy is not repeated", async () => {
  const states: boolean[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const queue = new ReadQueue(async () => { states.push(queue.busy); await gate; });
  queue.subscribe(() => states.push(queue.busy));
  let calls = 0;
  const busy = Object.assign(new Error("busy"), { code: "rate-limited", details: { status: 429 } });
  const pending = queue.run(async () => { calls += 1; if (calls === 1) throw busy; return calls; });
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(queue.busy).toBe(true);
  release();
  expect(await pending).toBe(2);
  expect(queue.busy).toBe(false);
  const other = new Error("nope");
  let attempts = 0;
  await expect(queue.run(async () => { attempts += 1; throw other; })).rejects.toBe(other);
  expect(attempts).toBe(1);
});

test("a read whose turn comes after it was cancelled never starts", async () => {
  const queue = new ReadQueue(async () => {});
  let started = 0;
  const first = queue.run(async () => { started += 1; await new Promise(resolve => setTimeout(resolve, 10)); });
  let cancelled = false;
  const second = queue.run(async () => { started += 1; }, () => cancelled);
  cancelled = true;
  await first;
  await expect(second).rejects.toMatchObject({ details: { cancelled: true } });
  expect(started).toBe(1);
});

/** A reader over a table of answers, with the names a network gives. */
function readerOver(table: Record<string, unknown>) {
  const calls: { base: string; route: string; body: Json }[] = [];
  const post = async (base: string, route: string, body: unknown) => {
    calls.push({ base, route, body: body as Json });
    if (route === "/network/list") return { network_identifiers: [{ blockchain: "iceroot", network: "devnet" }] };
    if (route === "/network/configuration") return { network: "devnet", chain_id: 27668, hrp: "tice", genesis_hash: "a".repeat(64), token: { symbol: "ROOT", decimals: 18 }, epoch_unix: 1, milestone: { blockTime: 8, "reward.tiers": ["1"] } };
    if (!(route in table)) throw new Error(`no answer for ${route}`);
    return clone(table[route]);
  };
  return { reader: new HeartwoodReader({ relay: "http://relay/api" as never, indexer: "http://indexer/api" as never }, post as never), calls };
}

test("every read names its validator by address, goes to the right node and is queued", async () => {
  const { reader, calls } = readerOver({
    "/validator": recorded.seated.record, "/search/blocks": recorded.seated.blocks, "/validator/reliability": recorded.seated.reliability, "/validator/rounds": recorded.seated.rounds,
    "/validator/voters": recorded.seated.voters, "/validator/terms": recorded.standby.terms, "/validator/sharing": recorded.standby.sharing, "/search/missed-slots": recorded.seated.missed,
    "/finality/validator": recorded.seated.seat, "/network/status": recorded.status, "/block": { block: { timestamp: 1_796_957_051_000 } },
  });
  const queue = new ReadQueue(async () => {});
  const reads = validatorReads(reader, queue);
  const address = addresses.seated;
  await reads.record(address);
  await reads.rewardBlocks(address, { offset: 100, limit: 100, minTimeMs: 5, maxTimeMs: 9 });
  await reads.reliability(address);
  await reads.rounds(address, 50, 50);
  await reads.voters(address, 0, 25);
  await reads.terms(address);
  await reads.sharing(address);
  await reads.missedSlots(address, 25, 25);
  await reads.seat(address);
  expect(await reads.finalizedHeight()).toBeGreaterThan(0);
  expect(await reads.blockTime(1)).toBe(1_796_957_051_000);
  expect((await reads.rewardTiers()).length).toBeGreaterThan(0);
  const byRoute = (route: string) => calls.find(call => call.route === route)!;
  expect(byRoute("/validator").base).toBe("http://relay/api");
  expect(byRoute("/validator").body["validator_identifier"]).toEqual({ address });
  expect(byRoute("/search/blocks")).toMatchObject({ base: "http://indexer/api", body: { offset: 100, limit: 100, min_time_ms: 5, max_time_ms: 9, validator_identifier: { address } } });
  expect(byRoute("/validator/reliability").body["windows"]).toEqual([30, 90, 365]);
  expect(byRoute("/validator/sharing").body).toMatchObject({ window_days: 30, limit: 10 });
  expect(byRoute("/validator/voters").base).toBe("http://relay/api");
  expect(byRoute("/block").body["block_identifier"]).toEqual({ index: 1 });
  expect(queue.maxRunning).toBe(1);
});
