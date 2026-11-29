// A kept vote selection as an earlier version of the wallet saved it, for the tests of the startup check
// (voteModes.ts). The wallet itself builds no selection any more; the vote library's own `select` makes it here.

import type { Network } from "@iceroot-network/sdk";
import { VoteRules, select, type Mode, type Selection, type VoteSnapshot } from "@iceroot-network/sdk/vote";

/** A selection in `mode` from `snapshot`, under the rules of `net`. */
export function choose(net: Network, snapshot: VoteSnapshot, address: string, mode: Mode, count: number, draw: number): Selection {
  return select(snapshot, { mode, account: address, rules: VoteRules.of(net), count, draw });
}

/** The kept form of a selection: the text saved in a wallet's `selection` field. */
export function keepSelection(selection: Selection): string {
  return JSON.stringify({
    mode: selection.mode,
    height: selection.snapshotHeight.toString(),
    entries: selection.entries.map(({ validator, source, step }) => ({ validator, source, step })),
  });
}
