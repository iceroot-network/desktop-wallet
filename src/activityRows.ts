// The history of an account in words for every kind of transaction (the asset group, the locks, the swaps, the keys, the
// validator's own): the same page of the indexer the activity list reads, described by activityDetail.ts. Best effort:
// the list works without it.

import { describeTransaction, type ActivityRow } from "./activityDetail";
import { ask, readRelease, type AssetRelease } from "./chainReads";
import type { Network } from "./chainTypes";
import { heartwoodOf } from "./heartwoodNetwork";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";

/** The rows of one page (25 to a page, as the list) by transaction id; empty when the network is not a node's. */
export async function activityRowsOf(net: Network, address: string, page: number, limit = 25): Promise<ReadonlyMap<string, ActivityRow>> {
  const connected = heartwoodOf(net);
  if (!connected) return new Map();
  const reader = new HeartwoodReader(connected.reader.target, connected.reader.post);
  const release: Pick<AssetRelease, "epochUnix" | "blockTime"> | undefined = await readRelease(reader).catch(() => undefined);
  const answer = await ask(reader, "indexer", "/search/transactions", { address, offset: (Math.max(1, page) - 1) * limit, limit });
  const items = Array.isArray(answer["transactions"]) ? answer["transactions"] : [];
  const rows = new Map<string, ActivityRow>();
  for (const item of items) {
    const row = describeTransaction(item, address, release);
    if (row) rows.set(row.id, row);
  }
  return rows;
}
