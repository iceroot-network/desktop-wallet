// Vote rules and the manual vote, over the SDK's vote library.
//
// A vote names validators by name, each with a share in whole basis points (10,000 is the whole
// vote). Every limit comes from the network through `VoteRules.of(net)`: today's devnet allows 1
// to 53 entries with no cap per validator and lets validators vote, while IceRoot from its genesis
// needs 20 to 53 entries of at most 500 basis points and refuses votes from validator accounts.
// Nothing here may be written as a constant.
//
// Porting: the browser wallet loads the same library (`@iceroot-network/sdk/vote`, or
// `IceRootSdk.vote` in its classic scripts); the mobile wallet imports it as here. A vote needs no
// key until it is signed.

import type { AccountInfo, Network, ValidatorInfo, VoteEntry } from "@iceroot-network/sdk";
import { VoteRules, split, validateVote, type Voter } from "@iceroot-network/sdk/vote";

export type { VoteEntry, Voter };

/** The network's vote limits, for the editor's hints. */
export function voteLimits(net: Network) {
  const rules = VoteRules.of(net);
  return { min: rules.minEntries, max: rules.maxEntries, maxShare: rules.maxEntryBasisPoints, validatorsMayVote: rules.validatorsMayVote };
}

/**
 * Whether the account votes as a validator. A validator's account counts as one until it resigns
 * for good; on networks whose rules forbid validators to vote, such an account cannot vote.
 * Read from the account and the full validator list, so a validator whose node is down (and
 * which a vote snapshot leaves out) still counts.
 */
export function voterFor(info: AccountInfo, validators: readonly ValidatorInfo[]): Voter {
  if (info.validatorName === undefined) return "ordinary";
  const own = validators.find((validator) => validator.name === info.validatorName);
  return own?.status === "resigned-permanent" ? "ordinary" : "validator";
}

/**
 * Whether the node reports a second public key for the account. A transaction of such an account
 * needs that key too, which this wallet cannot sign with: TransactionFlow.tsx refuses such a draft
 * at its review.
 */
export function hasSecondKey(info: AccountInfo): boolean {
  return info.secondPublicKey !== undefined;
}

/** Why nothing is offered to an account with a second key: the sentence TransactionFlow.tsx refuses such a draft with. */
export const SECOND_KEY_TEXT = "This account has a second key. This wallet cannot sign with a second key yet.";

/** Whether the rules let this voter vote at all: false for a validator account on IceRoot. */
export function mayVote(net: Network, voter: Voter): boolean {
  return !validateVote([], VoteRules.of(net), voter).some((problem) => problem.reason === "validator-account");
}

/** The first problem of a vote as a sentence, or null. An empty vote withdraws and is valid. */
export function voteProblem(net: Network, entries: readonly VoteEntry[], voter: Voter = "ordinary"): string | null {
  return validateVote(entries, VoteRules.of(net), voter)[0]?.text ?? null;
}

/** A manual vote: the whole vote shared evenly in whole basis points, the first names take the remainder. */
export function evenVote(names: readonly string[]): VoteEntry[] {
  return names.length === 0 ? [] : split(names);
}

/**
 * Whether two votes name the same validators with the same shares, in any order. A vote that
 * names a validator twice is never the same as another: the network refuses such a vote, and
 * "same" also tells the holder that a vote they signed is on chain.
 */
export function sameVote(a: readonly VoteEntry[], b: readonly VoteEntry[]): boolean {
  const shares = new Map(a.map((entry) => [entry.validator, entry.basisPoints]));
  const named = new Set(b.map((entry) => entry.validator));
  return shares.size === a.length && named.size === b.length && a.length === b.length
    && b.every((entry) => shares.get(entry.validator) === entry.basisPoints);
}

/** A share as a percentage: 500 basis points are "5%". */
export const formatShare = (basisPoints: number) => `${basisPoints / 100}%`;
