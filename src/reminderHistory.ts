import { readHistoryEntry } from "./heartwood";
import { ChainError, readStatus } from "./shared/wallet-ops/heartwood";
import type { TrustedChain } from "./shared/wallet-ops/pqSend";

type Json = Record<string, unknown>;
export type ReminderQuery = (to: "relay" | "indexer", path: string, body: Json) => Promise<Json>;
export type EarlierStatus =
  | { readonly id: string; readonly kind: "included"; readonly height: number; readonly finalized: boolean | null }
  | { readonly id: string; readonly kind: "missing" | "incomplete" | "pending" | "failed" };

type Anchor = { height: number; hash: string; timestamp: number };
type Coverage = { key: string; tip: Anchor };
type Window = Coverage & {
  from: number;
  offset: number;
  total?: number;
  seen: Set<string>;
  ruledOut: ReadonlySet<string>;
  last?: { height: number; hash: string; position: number };
};
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Could not verify the earlier transaction. Check again before continuing.");
}
function record(value: unknown): Json {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Json;
}
function count(value: unknown): number {
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function sameBlock(raw: unknown, tip: Anchor) {
  const stamp = record(raw);
  return stamp.index === tip.height && stamp.hash === tip.hash;
}

function page(answer: Json, tip: Anchor, offset: number, limit: number) {
  const rows = answer.transactions;
  check(sameBlock(answer.block_identifier, tip) && answer.timestamp === tip.timestamp);
  check(Array.isArray(rows) && rows.length <= limit);
  const total = count(answer.total_count);
  const end = offset + rows.length;
  check(end <= total && (end === total ? answer.next_offset == null : rows.length === limit && answer.next_offset === end));
  return { rows, total, end };
}

function entry(row: unknown, sender: string, tip: Anchor) {
  const item = record(row);
  const block = record(item.block_identifier);
  const transaction = record(item.transaction);
  const id = record(transaction.transaction_identifier).hash;
  const height = count(block.index);
  check(hash(id) && hash(block.hash) && height > 0 && height <= tip.height);
  check(height !== tip.height || block.hash === tip.hash);
  const details = record(transaction.metadata);
  const position = count(details.position);
  const parsed = readHistoryEntry(row, sender);
  // A zero block credit is intentionally invisible to Activity but still consumes a raw position.
  if (details.kind === "block") check(id === block.hash);
  else {
    check(details.kind === "transaction" && parsed && parsed.confirmations !== null && parsed.confirmations > 0 && parsed.type !== "");
    check(parsed.sender === sender || (Array.isArray(transaction.operations) &&
      transaction.operations.some(op => record(record(op).account).address === sender)));
  }
  return { id, height, hash: block.hash, position, parsed };
}

function outgoing(found: ReturnType<typeof entry>, sender: string): EarlierStatus {
  const { id, parsed, height } = found;
  check(parsed && !parsed.credit && parsed.sender === sender && parsed.id === id);
  return { kind: "included", id, height, finalized: parsed.finalized };
}

// Only an explicit missing-transaction response can rule out a known pool entry.
// A successful empty search still cannot prove that a previous request failed.
async function pending(ask: ReminderQuery, sender: string, id: string) {
  try {
    const reply = await ask("relay", "/mempool/transaction", { transaction_identifier: { hash: id } });
    const tx = record(reply.transaction);
    const details = record(tx.metadata);
    check(record(tx.transaction_identifier).hash === id && details.sender === sender &&
      details.kind === "transaction" && details.witness_status !== "sealed" && details.finalized == null && tx.finalized == null);
    return true;
  } catch (error) {
    if (error instanceof ChainError && error.code === "refused" && error.details.status === 404 &&
      error.details.nodeCode === "transaction_not_found" && (error.details.apiCode == null || error.details.apiCode === 2001)) return false;
    throw error;
  }
}

async function tipOf(ask: ReminderQuery, pin: TrustedChain): Promise<Anchor> {
  const [relay, index] = await Promise.all((["relay", "indexer"] as const).map(async side =>
    readStatus(await ask(side, "/network/status", {}))));
  for (const status of [relay, index]) {
    check(status.synced && status.height > 0 && String(status.chainId) === pin.chainId &&
      status.genesisHash === pin.genesisHash && hash(status.hash));
  }
  check(relay.height === index.height && relay.hash === index.hash && relay.timestampMs === index.timestampMs);
  return { height: relay.height, hash: relay.hash, timestamp: relay.timestampMs };
}

// Check that the older snapshot is still on the current branch before reusing a completed scan.
async function anchored(ask: ReminderQuery, previous: Anchor, tip: Anchor) {
  check(previous.height <= tip.height);
  if (previous.height === tip.height) {
    check(previous.hash === tip.hash && previous.timestamp === tip.timestamp);
    return;
  }
  const found = await ask("indexer", "/search/blocks", { min_block: previous.height, max_block: previous.height, limit: 1 });
  check(sameBlock(found.block_identifier, previous) && found.timestamp === previous.timestamp && found.total_count === 1 &&
    found.next_offset == null && Array.isArray(found.blocks) && found.blocks.length === 1 &&
    sameBlock(record(found.blocks[0]).block_identifier, previous));
}

// This reader belongs to one open session, sender and verified chain. A control
// in the UI, never a background task, may request the next four pages.
export class ReminderHistory {
  #cursor: Window | undefined;
  #covered: Coverage | undefined;
  #running = false;
  #generation = 0;

  reset() {
    this.#generation += 1;
    this.#cursor = undefined;
    this.#covered = undefined;
  }

  async check(
    query: ReminderQuery, sender: string, pin: TrustedChain, ids: readonly string[],
    older = false, current: () => boolean = () => true,
  ): Promise<readonly EarlierStatus[]> {
    check(!this.#running && ids.length > 0 && ids.every(hash) && new Set(ids).size === ids.length);
    this.#running = true;
    const generation = this.#generation;
    const live = () => check(generation === this.#generation && current());
    const ask: ReminderQuery = async (side, route, body) => {
      live();
      const value = await query(side, route, body);
      live();
      return value;
    };
    const identity = (values: readonly string[]) => JSON.stringify([sender, pin.chainId, pin.genesisHash, [...values].sort()]);
    const key = identity(ids);
    try {
      live();
      let scan = older ? this.#cursor : undefined;
      this.#cursor = undefined;
      if (older) check(scan && scan.key === key);
      const tip = await tipOf(ask, pin);
      const included = new Map<string, EarlierStatus>();
      const empty = new Set<string>();
      const waiting = new Set(ids);
      if (!scan) {
        for (const id of ids) {
          let answer: Json;
          try {
            answer = await ask("indexer", "/search/transactions", {
              transaction_identifier: { hash: id }, max_block: tip.height, limit: 1,
            });
          } catch (error) {
            if (error instanceof ChainError && error.code === "refused" &&
              error.details.status === 400 && error.details.field === "transaction_identifier") break;
            throw error;
          }
          const { rows } = page(answer, tip, 0, 1);
          if (rows.length === 0) { empty.add(id); continue; }
          const returned = record(record(record(rows[0]).transaction).transaction_identifier).hash;
          check(hash(returned));
          if (returned !== id) break; // The indexer ignored the ID filter.
          check(answer.total_count === 1);
          included.set(id, outgoing(entry(rows[0], sender, tip), sender));
          waiting.delete(id);
        }
        if (empty.size < waiting.size) {
          const previous = this.#covered?.key === key ? this.#covered.tip : undefined;
          if (previous) await anchored(ask, previous, tip);
          if (previous?.height !== tip.height) {
            scan = { key, tip, offset: 0, from: (previous?.height ?? 0) + 1, seen: new Set(), ruledOut: empty };
          }
        }
      } else {
        await anchored(ask, scan.tip, tip);
      }

      for (let i = 0; scan && waiting.size && i < 4; i++) {
        const answer = await ask("indexer", "/search/transactions", {
          address: sender, offset: scan.offset, limit: 25, min_block: scan.from, max_block: scan.tip.height,
        });
        const { rows, total, end } = page(answer, scan.tip, scan.offset, 25);
        check(scan.total === undefined || scan.total === total);
        scan.total = total;
        for (const row of rows) {
          const found = entry(row, sender, scan.tip);
          const { height, hash: block, position, id } = found;
          const prior = scan.last;
          check(height >= scan.from && !scan.seen.has(id));
          check(!prior || height < prior.height || (height === prior.height && block === prior.hash && position < prior.position));
          scan.last = { height, hash: block, position };
          scan.seen.add(id);
          check(!scan.ruledOut.has(id));
          const earlier = included.get(id);
          if (earlier?.kind === "included") check(earlier.height === height);
          if (waiting.delete(id)) included.set(id, outgoing(found, sender));
        }
        scan.offset = end;
        if (end === total) {
          const from = scan.tip.height + 1;
          scan = from > tip.height ? undefined : { key, tip, offset: 0, from, seen: new Set(), ruledOut: new Set() };
        }
      }

      const results: EarlierStatus[] = [];
      for (const id of ids) {
        const found = included.get(id);
        if (found) results.push(found);
        else if (scan) results.push({ id, kind: "incomplete" });
        else results.push({ id, kind: await pending(ask, sender, id) ? "pending" : "missing" });
      }
      if (results.some(item => item.kind === "missing")) {
        // A transaction can leave the pool while the index is being read.
        const latest = await tipOf(ask, pin);
        check(latest.height === tip.height && latest.hash === tip.hash && latest.timestamp === tip.timestamp);
      }
      live();
      const unresolved = identity([...waiting]);
      if (scan && waiting.size) {
        scan.key = unresolved;
        this.#cursor = scan;
      } else if (waiting.size) {
        this.#covered = { key: unresolved, tip };
      }
      return results;
    } catch {
      this.reset();
      return ids.map(id => ({ id, kind: "failed" }));
    } finally {
      this.#running = false;
    }
  }
}
