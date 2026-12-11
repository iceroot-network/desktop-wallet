// The history of an account in words for every kind of transaction (the asset group, the locks, the swaps, the keys, the
// validator's own): the same page of the indexer the activity list reads, described by activityDetail.ts. Best effort:
// the list works without it.

import { describeTransaction, type ActivityRow } from "./activityDetail";
import { ask, readAccountLocks, readLock, readRelease, type AssetRelease } from "./chainReads";
import type { Network } from "./chainTypes";
import { paidBlockHeights, readPayoutSources } from "./blockPayout";
import { heartwoodOf } from "./heartwoodNetwork";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { nativeTicker } from "./shared/wallet-ops/ticker";

/** The rows of one page (25 to a page, as the list) by transaction id; empty when the network is not a node's. */
export async function activityRowsOf(net: Network, address: string, page: number, limit = 25): Promise<ReadonlyMap<string, ActivityRow>> {
  const connected = heartwoodOf(net);
  if (!connected) return new Map();
  const reader = new HeartwoodReader(connected.reader.target, connected.reader.post);
  const release: Pick<AssetRelease, "epochUnix" | "blockTime"> | undefined = await readRelease(reader).catch(() => undefined);
  const ticker = nativeTicker(net);
  const answer = await ask(reader, "indexer", "/search/transactions", { address, offset: (Math.max(1, page) - 1) * limit, limit });
  const items = Array.isArray(answer["transactions"]) ? answer["transactions"] : [];
  const payouts = await readPayoutSources(body => ask(reader, "indexer", "/search/blocks", body), address, paidBlockHeights(items, address));
  const rows = new Map<string, ActivityRow>();
  for (const item of items) {
    const row = describeTransaction(item, address, release, ticker, payouts);
    if (row) rows.set(row.id, row);
  }
  return rows;
}

/**
 * The locks other accounts opened for this address that are still open, as the transactions that opened them. The indexer
 * credits nobody for a lock, so a search by address never returns a lock the account only receives: the open locks of the
 * account are read from the node, each is traced to its transaction, and the transaction is described as the recipient sees
 * it. A lock that was claimed shows as the claim in the history. Newest first, at most `limit` transactions, read one after
 * the other (the indexer allows a client one heavy read at a time). Best effort: the list works without it.
 */
export async function incomingLockRows(net: Network, address: string, limit = 10): Promise<readonly ActivityRow[]> {
  const connected = heartwoodOf(net);
  if (!connected) return [];
  return incomingLockRowsFrom(new HeartwoodReader(connected.reader.target, connected.reader.post), address, limit, nativeTicker(net));
}

/** `incomingLockRows` on a reader. */
export async function incomingLockRowsFrom(reader: HeartwoodReader, address: string, limit = 10, ticker: string = "ROOT"): Promise<readonly ActivityRow[]> {
  const release: Pick<AssetRelease, "epochUnix" | "blockTime"> | undefined = await readRelease(reader).catch(() => undefined);
  const locks = (await readAccountLocks(reader, address, { role: "recipient" })).filter(lock => lock.sender !== address);
  const seen = new Set<string>();
  const rows: ActivityRow[] = [];
  // The node lists the locks in the order they were opened: the newest are last.
  for (const lock of locks.reverse()) {
    if (rows.length >= limit) break;
    const created = (await readLock(reader, lock.id)).createdBy;
    if (created === null || seen.has(created)) continue;
    seen.add(created);
    const answer = await ask(reader, "indexer", "/search/transactions", { transaction_identifier: { hash: created }, limit: 1 });
    const item = Array.isArray(answer["transactions"]) ? answer["transactions"][0] : undefined;
    const row = item === undefined ? null : describeTransaction(item, address, release, ticker);
    if (row) rows.push(row);
  }
  return rows;
}
