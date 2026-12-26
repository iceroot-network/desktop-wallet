// What a validator received for its blocks, by UTC day. The indexer lists a validator's blocks with the amount credited
// to the account for each (`forger_payout`); the totals are the exact bigint sums of those amounts over time-sliced
// searches, one UTC day at a time, read one after the other (validatorReads.ts queues them). A day takes about three
// requests of 100 blocks, so thirty days are about ninety small reads, and every search stays far under offset 1,000,
// where the indexer calls a read heavy.
//
// A day that has ended and lies at or before the finalized block's time cannot change any more, so its sum is kept in
// memory for the session (by chain and address); the days after it are read again every time.

import { ChainError } from "./shared/wallet-ops/heartwood";
import { UTC_DAY_MS, daysBetween, sumUnits, utcDayCount, utcDayStart, type DayRange } from "./validatorFigures";
import type { RewardPage, ValidatorReads } from "./validatorReads";

/** One counted UTC day. */
export type DayTotal = { readonly dayStart: number; readonly received: bigint; readonly reward: bigint; readonly fees: bigint; readonly blocks: number };

const PAGE = 100;
/** A search that holds more blocks than this is cut in two by time, so that no read starts at offset 1,000 or more. */
const MOST_PER_SLICE = 900;
/** Even a day with one block every second fits in 127 splits and 128 slices of seven pages each. */
const MAX_DAY_READS = 1024;
type RangeTotal = Omit<DayTotal, "dayStart">;

function badPage(what = "total_count"): never {
  throw new ChainError("bad-answer", "The node's answer was not in the expected form.", { what });
}

/** The blocks of one time range, summed. A range with more blocks than `MOST_PER_SLICE` is read as two halves. */
export async function countRange(reads: ValidatorReads, address: string, startMs: number, endMs: number, stopped: () => boolean = () => false): Promise<RangeTotal> {
  let remaining = MAX_DAY_READS;
  const countedHeights = new Set<number>();
  async function read(minTimeMs: number, maxTimeMs: number, offset: number): Promise<RewardPage> {
    if (stopped()) throw new Error("stopped");
    if (remaining-- === 0) badPage();
    const page = await reads.rewardBlocks(address, { offset, limit: PAGE, minTimeMs, maxTimeMs }, stopped);
    if (stopped()) throw new Error("stopped");
    const end = offset + page.blocks.length;
    if (page.total > MAX_DAY_READS * PAGE || page.blocks.length > PAGE || end > page.total) badPage();
    if (end < page.total ? end === offset || page.nextOffset !== end : page.nextOffset !== null) badPage();
    // A range that will be split is read again in its two halves. Only counted pages share the set.
    const heights = page.total > MOST_PER_SLICE ? new Set<number>() : countedHeights;
    for (const block of page.blocks) {
      if (block.timeMs < minTimeMs || block.timeMs > maxTimeMs) badPage("timestamp");
      if (heights.has(block.height)) badPage("block_identifier");
      heights.add(block.height);
    }
    return page;
  }

  async function count(start: number, end: number): Promise<RangeTotal> {
    const first = await read(start, end, 0);
    if (first.total > MOST_PER_SLICE) {
      if (start >= end) badPage();
      const middle = start + Math.floor((end - start) / 2);
      const left = await count(start, middle);
      const right = await count(middle + 1, end);
      if (left.blocks + right.blocks !== first.total) badPage();
      return { received: left.received + right.received, reward: left.reward + right.reward, fees: left.fees + right.fees, blocks: first.total };
    }
    const blocks = [...first.blocks];
    while (blocks.length < first.total) {
      const page = await read(start, end, blocks.length);
      if (page.total !== first.total) badPage();
      blocks.push(...page.blocks);
    }
    return { received: sumUnits(blocks.map(block => block.received)), reward: sumUnits(blocks.map(block => block.reward)), fees: sumUnits(blocks.map(block => block.fees)), blocks: blocks.length };
  }
  return count(startMs, endMs);
}

/** Counted days kept for the session: by chain and address, the days that can no longer change. */
export class DayCache {
  readonly #days = new Map<string, Map<number, DayTotal>>();
  get(key: string, dayStart: number): DayTotal | undefined { return this.#days.get(key)?.get(dayStart); }
  set(key: string, total: DayTotal): void {
    const known = this.#days.get(key) ?? new Map<number, DayTotal>();
    known.set(total.dayStart, total);
    this.#days.set(key, known);
  }
  clear(): void { this.#days.clear(); }
}
export const sessionDays = new DayCache();

export type CountOptions = {
  /** The key of the cache: the chain and the address. */
  readonly key: string;
  /** The time of the newest indexed block: a day that ends after it is not over. */
  readonly tipTimeMs: number;
  /** The time of the finalized block (or of the block 100 below the tip on a network without finality): a day that ends at or before it is kept. */
  readonly finalTimeMs: number;
  readonly cache?: DayCache;
  readonly stopped?: () => boolean;
  /** Called after every counted day, newest first, with every day counted so far. */
  readonly onDay?: (counted: ReadonlyMap<number, DayTotal>) => void;
};

/** Counts the given days, newest first; returns every counted day by its start. */
export async function countDays(reads: ValidatorReads, address: string, days: readonly DayRange[], options: CountOptions): Promise<Map<number, DayTotal>> {
  const cache = options.cache ?? sessionDays;
  const counted = new Map<number, DayTotal>();
  for (const day of days) {
    if (options.stopped?.()) break;
    const known = cache.get(options.key, day.start);
    if (known) { counted.set(day.start, known); options.onDay?.(counted); continue; }
    const sums = await countRange(reads, address, day.start, Math.min(day.end, options.tipTimeMs), options.stopped);
    if (options.stopped?.()) break;
    const total: DayTotal = { dayStart: day.start, ...sums };
    counted.set(day.start, total);
    if (day.end <= options.finalTimeMs && day.end < options.tipTimeMs) cache.set(options.key, total);
    options.onDay?.(counted);
  }
  return counted;
}

/**
 * The sum over the last `span` UTC days (the day of `tipTimeMs` and the ones before it, none before the day of `registeredMs`),
 * and whether every one of them is counted.
 */
export function windowTotal(counted: ReadonlyMap<number, DayTotal>, tipTimeMs: number, span: number, registeredMs: number = 0): { readonly received: bigint; readonly counted: number; readonly complete: boolean } {
  const last = utcDayStart(tipTimeMs);
  const first = utcDayStart(registeredMs);
  const found: DayTotal[] = [];
  let wanted = 0;
  for (let index = 0; index < span; index += 1) {
    const start = last - index * UTC_DAY_MS;
    if (start < first) break;
    wanted += 1;
    const day = counted.get(start);
    if (day) found.push(day);
  }
  return { received: sumUnits(found.map(day => day.received)), counted: found.length, complete: found.length === wanted };
}

/** The days from `fromMs` to the tip, newest first, at most `depth` of them. */
export function daysBack(tipTimeMs: number, depth: number): DayRange[] {
  return daysBetween(tipTimeMs - (depth - 1) * UTC_DAY_MS, tipTimeMs);
}

/** The sum over every day from the one of `registeredMs` to the tip, and whether every one of them is counted. */
export function sinceRegistration(counted: ReadonlyMap<number, DayTotal>, tipTimeMs: number, registeredMs: number): { readonly received: bigint; readonly days: number; readonly counted: number; readonly complete: boolean } {
  const first = utcDayStart(registeredMs);
  const last = utcDayStart(tipTimeMs);
  const days = utcDayCount(registeredMs, tipTimeMs);
  let received = 0n;
  let found = 0;
  for (const [start, day] of counted) {
    if (start < first || start > last) continue;
    received += day.received;
    found += 1;
  }
  return { received, days, counted: found, complete: found === days };
}
