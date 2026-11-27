import { beforeAll, expect, test } from "vitest";
import { InvalidArgument, Mnemonic, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
import { MAX_PICKS, NotEnoughValidators, ValidatorCannotVote, VoteRules, VoteSnapshot, select } from "@iceroot-network/sdk/vote";
import { MODES, choose, keepSelection, pickRange, planVote, readKeptSelection, reviewLines, selectionProblem, stalePicks } from "./voteModes";
import { voteProblem } from "./vote";
import { loadWalletData } from "./walletData";
import { recordedNetwork } from "./test/replay";

let net: Network;
let validators: ValidatorInfo[];
let address: string;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
  validators = [...(await loadWalletData(net, [])).validators];
  const account = net.keys.fromPhrase(Mnemonic.generate());
  address = account.address;
  account.release();
});

/**
 * A snapshot of the recorded validator list. `readSnapshot` (VoteSnapshot.fromNode) also looks up
 * each validator's first block, one request each; a unit test builds the same snapshot from the
 * list alone, which is enough for every mode.
 */
const snapshotOf = (list: readonly ValidatorInfo[]) => VoteSnapshot.fromValidators(net.chain, net.height, list);

test("each of the four modes explains every pick, and says when it topped up from Diversity", () => {
  const snapshot = snapshotOf(validators);
  for (const mode of MODES) {
    const selection = choose(net, snapshot, address, mode, 20, 0);
    const lines = reviewLines(selection);
    expect(lines).toHaveLength(20);
    expect(lines.every(line => line.reasons.length > 0 && line.share === "5%")).toBe(true);
    expect(voteProblem(net, selection.vote)).toBeNull();
    // A node's lifetime counters are not enough for these modes' full criteria yet.
    if (mode !== "diversity") expect(selection.topUpNotice).toBeTruthy();
  }
});

test("draws again with the next draw number, deterministically", () => {
  const snapshot = snapshotOf(validators);
  const first = choose(net, snapshot, address, "diversity", 20, 0);
  expect(choose(net, snapshot, address, "diversity", 20, 0).vote).toEqual(first.vote);
  expect(choose(net, snapshot, address, "diversity", 20, 1).seed).not.toBe(first.seed);
});

test("keeps a small form of the selection and reports picks that no longer meet their criteria", () => {
  const selection = choose(net, snapshotOf(validators), address, "diversity", pickRange(net).max, 0);
  const text = keepSelection(selection);
  expect(text.length).toBeLessThan(16_384);
  const kept = readKeptSelection(text);
  expect(kept?.entries.map(entry => entry.validator)).toEqual(selection.entries.map(pick => pick.validator));
  expect(stalePicks(kept!, snapshotOf(validators))).toEqual([]);

  // The first pick resigns for now: the check reports it and changes nothing.
  const gone = selection.entries[0].validator;
  const later = validators.map(validator => validator.name === gone ? { ...validator, status: "resigned-temporary" as const, rank: undefined } : validator);
  const flagged = stalePicks(kept!, snapshotOf(later));
  expect(flagged).toHaveLength(1);
  expect(flagged[0]).toMatch(new RegExp(`^${gone}: `));
});

test("plans the vote the holder chose, and refuses one the network or the account would not change", () => {
  const snapshot = snapshotOf(validators);
  const planned = planVote(net, snapshot, address, { mode: "diversity", count: 20, draw: 0 }, [], "ordinary");
  expect(planned.selection?.vote).toEqual(planned.entries);
  expect(planned.entries).toEqual(choose(net, snapshot, address, "diversity", 20, 0).vote);

  const manual = planVote(net, snapshot, address, { mode: "manual", names: ["genesis_1", "genesis_2"] }, [], "ordinary");
  expect(manual).toEqual({ entries: [{ validator: "genesis_1", basisPoints: 5_000 }, { validator: "genesis_2", basisPoints: 5_000 }], selection: null });
  expect(() => planVote(net, snapshot, address, { mode: "manual", names: ["genesis_1", "genesis_2"] }, manual.entries, "ordinary")).toThrow("This is your current vote already.");
  expect(() => planVote(net, snapshot, address, { mode: "manual", names: [] }, [], "ordinary")).toThrow("This wallet has no vote to withdraw.");
  expect(() => planVote(net, snapshotOf(validators.slice(0, 5)), address, { mode: "diversity", count: 20, draw: 0 }, [], "ordinary")).toThrow(/^Only \d+ validators can be picked now/);
});

test("refuses kept text it did not write", () => {
  expect(readKeptSelection("not json")).toBeNull();
  // More picks than any selection has.
  const entries = Array.from({ length: MAX_PICKS + 1 }, (_, index) => ({ validator: `v${index}`, source: "mode", step: 1 }));
  expect(readKeptSelection(JSON.stringify({ mode: "diversity", height: "1", entries }))).toBeNull();
  expect(readKeptSelection(JSON.stringify({ mode: "diversity", height: "1", entries: entries.slice(1) }))).not.toBeNull();
  expect(readKeptSelection(JSON.stringify({ mode: "fastest", height: "1", entries: [] }))).toBeNull();
  expect(readKeptSelection(JSON.stringify({ mode: "diversity", height: "1", entries: [{ validator: "a", source: "mode", step: 0 }] }))).toBeNull();
});

test("reads a kept pick's step only within the vote library's range", () => {
  const kept = (step: number) => JSON.stringify({ mode: "diversity", height: "1", entries: [{ validator: validators[0].name, source: "mode", step }] });
  expect(readKeptSelection(kept(4_294_967_296))).toBeNull();
  const largest = readKeptSelection(kept(4_294_967_295));
  expect(largest?.entries[0].step).toBe(4_294_967_295);
  // The library's range: `check` reads the largest step, and refuses the next one.
  const snapshot = snapshotOf(validators);
  expect(() => stalePicks(largest!, snapshot)).not.toThrow();
  expect(() => stalePicks({ ...largest!, entries: [{ ...largest!.entries[0], step: 4_294_967_296 }] }, snapshot)).toThrow(InvalidArgument);
});

test("turns the library's refusals into sentences", () => {
  expect(() => choose(net, snapshotOf(validators.slice(0, 5)), address, "diversity", 20, 0)).toThrow(NotEnoughValidators);
  try {
    choose(net, snapshotOf(validators.slice(0, 5)), address, "diversity", 20, 0);
  } catch (error) {
    expect(selectionProblem(error)).toMatch(/^Only \d+ validators can be picked now/);
  }
});

test("tells a validator's account when it can vote again", () => {
  // Where validators may not vote, the library refuses a selection for a listed validator's account.
  const [validator] = validators;
  let refusal: unknown;
  try { select(snapshotOf(validators), { mode: "diversity", account: validator.address, rules: VoteRules.ICEROOT, count: 20, draw: 0 }); } catch (error) { refusal = error; }
  expect(refusal).toBeInstanceOf(ValidatorCannotVote);
  expect(selectionProblem(refusal)).toBe("A validator's account cannot vote on this network until its validator resigns for good.");
});
