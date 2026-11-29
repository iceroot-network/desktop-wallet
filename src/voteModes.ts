// The check of a kept vote selection when the wallet opens. The wallet never recasts a vote and builds or signs
// none: a check only reports picks that no longer meet their criteria against a fresh snapshot.

import type { Network } from "@iceroot-network/sdk";
import { MAX_PICKS, MODES, VoteSnapshot, check, type Mode, type PickSource } from "@iceroot-network/sdk/vote";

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
