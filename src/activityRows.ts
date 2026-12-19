// The history of an account in words for every kind of transaction (the asset group, the locks, the swaps, the keys, the
// validator's own): the same page of the indexer the activity list reads, described by activityDetail.ts. Best effort:
// the list works without it.

import { describeTransaction, type ActivityRow } from "./activityDetail";
import { ask, readAccountLocksFrom, readLock, readRelease, type AssetRelease } from "./chainReads";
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

// A lock always names the same opening. Keep the source transaction so its description
// can be rebuilt for the selected recipient and the current network settings.
type LockCache = { openings: Map<string, string>; transactions: Map<string, unknown> };
const lockCaches = new WeakMap<Network | HeartwoodReader, LockCache>();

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
  return incomingLockRowsFrom(new HeartwoodReader(connected.reader.target, connected.reader.post), address, limit, nativeTicker(net), net);
}

/** `incomingLockRows` on a reader. */
export async function incomingLockRowsFrom(reader: HeartwoodReader, address: string, limit = 10, ticker: string = "ROOT", connection: Network | HeartwoodReader = reader): Promise<readonly ActivityRow[]> {
  const release: Pick<AssetRelease, "epochUnix" | "blockTime"> | undefined = await readRelease(reader).catch(() => undefined);
  const first = await readAccountLocksFrom(reader, address, { role: "recipient" });
  if (!first.locks.length) { lockCaches.delete(connection); return []; }
  const cache: LockCache = lockCaches.get(connection) ?? { openings: new Map(), transactions: new Map() };
  lockCaches.set(connection, cache);
  const visited = new Set<string>();
  const seen = new Set<string>();
  const rows: ActivityRow[] = [];
  // Locks are listed oldest first. Read from the tail, walking back only if we still need distinct openings.
  for (let end = first.total; end > 0 && rows.length < limit;) {
    const from = Math.max(0, end - first.locks.length);
    const page = from === 0 ? first : await readAccountLocksFrom(reader, address, { role: "recipient" }, from);
    if (!page.locks.length) break;
    // Earlier windows can overlap a newer one, including when we reuse the first read.
    for (const lock of page.locks.slice(0, end - from).reverse()) {
      if (rows.length >= limit) break;
      if (lock.sender === address || visited.has(lock.id)) continue;
      visited.add(lock.id);
      const created = cache.openings.get(lock.id) ?? (await readLock(reader, lock.id)).createdBy;
      if (created === null) continue;
      cache.openings.set(lock.id, created);
      if (seen.has(created)) continue;
      seen.add(created);
      let item = cache.transactions.get(created);
      if (item === undefined) {
        const answer = await ask(reader, "indexer", "/search/transactions", { transaction_identifier: { hash: created }, limit: 1 });
        item = Array.isArray(answer["transactions"]) ? answer["transactions"][0] : undefined;
      }
      const row = item === undefined ? null : describeTransaction(item, address, release, ticker);
      if (row?.id === created) {
        cache.transactions.set(created, item);
        rows.push(row);
      }
    }
    end = from;
  }
  // Retain only the open locks and transactions needed for this page.
  for (const id of cache.openings.keys()) if (!visited.has(id)) cache.openings.delete(id);
  for (const id of cache.transactions.keys()) if (!seen.has(id)) cache.transactions.delete(id);
  return rows;
}
