import { beforeAll, expect, test } from "vitest";
import { InvalidArgument, Mnemonic, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
import { MAX_PICKS, VoteSnapshot } from "@iceroot-network/sdk/vote";
import { readKeptSelection, stalePicks } from "./voteModes";
import { choose, keepSelection } from "./test/keptSelection";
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

test("keeps a small form of the selection and reports picks that no longer meet their criteria", () => {
  const selection = choose(net, snapshotOf(validators), address, "diversity", 20, 0);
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
