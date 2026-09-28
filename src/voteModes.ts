// The four vote modes of the SDK's vote library: a selection, its review, and the check of a kept
// selection when the wallet opens.
//
// A selection is a pure function of a snapshot of the validators, the account, the mode, the
// number of picks, the rules and the draw number: "Draw again" is the same call with `draw + 1`.
// The wallet never recasts a vote. A check only reports picks that no longer meet their criteria;
// a new selection is the holder's to review and sign. Do not implement the modes in the app.
//
// Porting: the browser and mobile wallets use the same calls. A selection needs no key, so the
// mobile wallet can offer it now and sign it once the native plugin arrives.

import { IceRootError, type Network } from "@iceroot-network/sdk";
import { MAX_PICKS, MIN_PICKS, MODES, MODE_NAMES, VoteRules, VoteSnapshot, check, select, type Mode, type PickSource, type Selection } from "@iceroot-network/sdk/vote";
import { errorText } from "./network";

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
export function readSnapshot(net: Network): Promise<VoteSnapshot> {
  return VoteSnapshot.fromNode(net);
}

/**
 * A selection in `mode` for the review screen. `count` is the number of picks (20 to 53, within
 * the network's rules) and `draw` is one higher for each "Draw again". Throws the library's
 * errors; `selectionProblem` turns them into sentences.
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
        return "A validator's account cannot vote on this network.";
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
    if (!MODES.includes(mode as Mode) || typeof height !== "string" || !/^\d{1,20}$/.test(height) || !Array.isArray(entries) || entries.length > 53) return null;
    const valid = entries.every((entry: unknown) => {
      if (typeof entry !== "object" || entry === null) return false;
      const { validator, source, step } = entry as Record<string, unknown>;
      return typeof validator === "string" && validator.length > 0 && validator.length <= 64
        && (source === "mode" || source === "top-up" || source === "holder")
        && Number.isSafeInteger(step) && (step as number) >= 1;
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
