// The four vote modes of the SDK's vote library: a selection, its review, and the check of a kept
// selection when the wallet opens.
//
// A selection is a pure function of a snapshot of the validators, the account, the mode, the
// number of picks, the rules and the draw number: "Draw again" is the same call with `draw + 1`.
// The wallet never recasts a vote. A check only reports picks that no longer meet their criteria;
// a new selection is the holder's to review and sign. Do not implement the modes in the app.
//
// Porting: the browser and mobile wallets use the same calls (the mobile wallet from
// `@iceroot-network/sdk/tauri/vote`, awaited). A selection needs no key, so the mobile wallet can
// offer it before its signing controls exist.

import { IceRootError, type Network, type VoteEntry } from "@iceroot-network/sdk";
import { MAX_PICKS, MIN_PICKS, MODES, MODE_NAMES, VoteRules, VoteSnapshot, check, select, type Mode, type PickSource, type Selection, type Voter } from "@iceroot-network/sdk/vote";
import { errorText } from "./network";
import { evenVote, sameVote, voteProblem } from "./vote";

export { MODES, MODE_NAMES, type Mode };

/** What each mode prefers, in the words of the review screen. */
export const MODE_TEXT: Record<Mode, string> = {
  diversity: "Recommended. Spreads your vote across rank bands, and across declared operators, hosting providers and regions.",
  reliability: "Validators with a strong production record over the last 30 days.",
  "maximum-rewards": "The highest payouts to voters as measured on chain, at most two per operator. Past payouts are not a promise.",
  "support-newcomers": "Healthy validators near or just below the last seat.",
};

/**
 * The validators a vote may name now, at the node's last block. Read once per visit of the page:
 * on today's devnet it takes one request per validator that has produced a block, within the
 * node's request allowance. Validators whose node the node has not seen running are left out,
 * since a node refuses a vote naming them.
 */
export async function readSnapshot(net: Network): Promise<VoteSnapshot> {
  const snapshot = await VoteSnapshot.fromNode(net);
  // `fromNode` returns what the relay sent without validating it; `check` and `select` validate
  // and throw `InvalidSnapshot`. Refused here, a bad snapshot is a failed read, never a render error.
  VoteSnapshot.validate(snapshot);
  return snapshot;
}

/**
 * A selection in `mode` for the review screen. `count` is the number of picks, within
 * `pickRange(net)`, and `draw` is one higher for each "Draw again". Throws the library's errors;
 * `selectionProblem` turns them into sentences.
 */
export function choose(net: Network, snapshot: VoteSnapshot, address: string, mode: Mode, count: number, draw: number): Selection {
  // The rules in force at the next block; never written by hand.
  return select(snapshot, { mode, account: address, rules: VoteRules.of(net), count, draw });
}

/** The range of picks the count field offers under the network's rules. */
export function pickRange(net: Network): { min: number; max: number } {
  const rules = VoteRules.of(net);
  return { min: Math.max(MIN_PICKS, rules.minEntries), max: Math.min(MAX_PICKS, rules.maxEntries) };
}

/** What the review screen shows for each pick: its share, where it came from, and every reason. */
export function reviewLines(selection: Selection) {
  return selection.entries.map((pick) => ({
    validator: pick.validator,
    share: `${pick.basisPoints / 100}%`,
    source: pick.source === "top-up" ? "Top-up from Diversity" : `From ${MODE_NAMES[selection.mode]}`,
    reasons: pick.reasons.map((reason) => reason.text),
  }));
}

/** How the holder chose a vote: one of the four modes, or validators by hand (shared evenly). */
export type VoteChoice =
  | { readonly mode: Mode; readonly count: number; readonly draw: number }
  | { readonly mode: "manual"; readonly names: readonly string[] };

/**
 * The entries of the vote the holder chose, and the selection they come from (null for a manual
 * vote). A pure function of its inputs, so the review screen shows exactly what was built, and
 * "Draw again" is the same call with `draw + 1`. Throws a sentence for a vote the network would
 * refuse, and for one that is the account's current vote already.
 */
export function planVote(net: Network, snapshot: VoteSnapshot, address: string, choice: VoteChoice, current: readonly VoteEntry[], voter: Voter): { readonly entries: readonly VoteEntry[]; readonly selection: Selection | null } {
  let entries: readonly VoteEntry[];
  let selection: Selection | null = null;
  if (choice.mode === "manual") {
    entries = evenVote(choice.names);
  } else {
    try { selection = choose(net, snapshot, address, choice.mode, choice.count, choice.draw); }
    catch (reason) { throw new Error(selectionProblem(reason)); }
    entries = selection.vote;
  }
  const problem = voteProblem(net, entries, voter);
  if (problem) throw new Error(problem);
  if (sameVote(entries, current)) throw new Error(entries.length ? "This is your current vote already." : "This wallet has no vote to withdraw.");
  return { entries, selection };
}

/** A sentence for a selection the library refused. */
export function selectionProblem(error: unknown): string {
  if (error instanceof IceRootError) {
    switch (error.code) {
      case "NotEnoughValidators": {
        const available = Number(error.details["available"]);
        return available >= MIN_PICKS
          ? `Only ${available} validators can be picked now. Choose ${available} or fewer.`
          : `Only ${available} validators can be picked now, fewer than a vote in this mode needs. Read the validators again later, or vote manually.`;
      }
      case "DoesNotFit":
        return "Not enough picks fit in one vote under the network's rules.";
      case "ValidatorCannotVote":
        return "A validator's account cannot vote on this network until its validator resigns for good.";
      case "InvalidPickCount":
      case "BreaksRules":
      case "InvalidSnapshot":
        return `This selection is not possible: ${error.message}`;
    }
  }
  return errorText(error, "The validators could not be selected");
}

/**
 * What the profile keeps of a signed selection: its mode and height, and each pick's name, source
 * and step, which is all that `check` reads. Validator names and numbers, nothing secret. A whole
 * `Selection.serialize` text is 25 to 75 KB with every pick's reasons, too large to keep for up to
 * 100 wallets in the 1 MB state file.
 */
export type KeptSelection = {
  readonly mode: Mode;
  readonly height: string;
  readonly entries: readonly { readonly validator: string; readonly source: PickSource; readonly step: number }[];
};

/** The kept form of a selection, as text for storage.ts. */
export function keepSelection(selection: Selection): string {
  const kept: KeptSelection = {
    mode: selection.mode,
    height: selection.snapshotHeight.toString(),
    entries: selection.entries.map(({ validator, source, step }) => ({ validator, source, step })),
  };
  return JSON.stringify(kept);
}

/** A kept selection from storage, or null for text this wallet did not write. */
export function readKeptSelection(text: string): KeptSelection | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return null;
    const { mode, height, entries } = value as Record<string, unknown>;
    // At most the library's MAX_PICKS, since `select` never makes more; not the network's current
    // limit, which may change after the selection was signed (the check reports that instead).
    if (!MODES.includes(mode as Mode) || typeof height !== "string" || !/^\d{1,20}$/.test(height) || !Array.isArray(entries) || entries.length > MAX_PICKS) return null;
    const valid = entries.every((entry: unknown) => {
      if (typeof entry !== "object" || entry === null) return false;
      const { validator, source, step } = entry as Record<string, unknown>;
      return typeof validator === "string" && validator.length > 0 && validator.length <= 64
        && (source === "mode" || source === "top-up" || source === "holder")
        // A pick's step is a u32 in the vote library: a larger one makes `check` throw.
        && Number.isSafeInteger(step) && (step as number) >= 1 && (step as number) <= 4_294_967_295;
    });
    return valid ? (value as KeptSelection) : null;
  } catch {
    return null;
  }
}

/**
 * When the wallet opens: the picks of a kept selection that no longer meet their criteria against
 * a fresh snapshot, such as "genesis_12: Validator resigned for now". Nothing is recast.
 */
export function stalePicks(kept: KeptSelection, snapshot: VoteSnapshot): string[] {
  return check(kept, snapshot)
    .filter((finding) => !finding.stillMeets)
    .map((finding) => `${finding.validator}: ${finding.why}`);
}
