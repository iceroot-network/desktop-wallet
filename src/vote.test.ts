import { beforeAll, expect, test } from "vitest";
import type { AccountInfo, Network, ValidatorInfo } from "@iceroot-network/sdk";
import { evenVote, formatShare, hasSecondKey, mayVote, sameVote, voteLimits, voteProblem, voterFor } from "./vote";
import { loadWalletData } from "./walletData";
import { recordedAddresses, recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });

test("takes every limit from the network: today's devnet allows 1 to 53 entries, any share", () => {
  expect(voteLimits(net)).toEqual({ min: 1, max: 53, maxShare: 10_000, validatorsMayVote: true });
  expect(voteProblem(net, [{ validator: "genesis_1", basisPoints: 10_000 }])).toBeNull();
  expect(voteProblem(net, [])).toBeNull();
  expect(voteProblem(net, [{ validator: "genesis_1", basisPoints: 5_000 }])).not.toBeNull();
});

test("splits a manual vote in whole basis points", () => {
  const vote = evenVote(["genesis_1", "genesis_2", "genesis_3"]);
  expect(vote.reduce((sum, entry) => sum + entry.basisPoints, 0)).toBe(10_000);
  expect(vote.map(entry => entry.basisPoints).sort()).toEqual([3_333, 3_333, 3_334]);
  expect(evenVote([])).toEqual([]);
  expect(sameVote(vote, [...vote].reverse())).toBe(true);
  expect(sameVote(vote, vote.slice(1))).toBe(false);
  // A validator named twice never makes two different votes look the same.
  const [first, second] = [{ validator: "genesis_1", basisPoints: 5_000 }, { validator: "genesis_2", basisPoints: 5_000 }];
  expect(sameVote([first, first], [first, second])).toBe(false);
  expect(sameVote([first, second], [first, first])).toBe(false);
  expect(sameVote([first, first], [first, first])).toBe(false);
  expect(formatShare(500)).toBe("5%");
});

test("counts a validator's account as a validator until it resigns for good", () => {
  const info = (validatorName?: string) => ({ validatorName }) as AccountInfo;
  const validator = (status: ValidatorInfo["status"]) => [{ name: "genesis_1", status }] as ValidatorInfo[];
  expect(voterFor(info(), validator("active"))).toBe("ordinary");
  expect(voterFor(info("genesis_1"), validator("active"))).toBe("validator");
  expect(voterFor(info("genesis_1"), validator("resigned-temporary"))).toBe("validator");
  expect(voterFor(info("genesis_1"), validator("resigned-permanent"))).toBe("ordinary");
  // The devnet lets validators vote; IceRoot from its genesis does not (the vote library's rules).
  expect(mayVote(net, "validator")).toBe(true);
});

test("an account has a second key once the node reports one", async () => {
  const [, address] = recordedAddresses();
  const info = await net.accounts.get(address);
  const [validator] = (await loadWalletData(net, [])).validators;
  expect(info.secondPublicKey).toBeUndefined();
  expect(hasSecondKey(info)).toBe(false);
  expect(hasSecondKey({ ...info, secondPublicKey: validator.publicKey })).toBe(true);
});
