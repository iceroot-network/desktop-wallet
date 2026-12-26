import { expect, test, vi } from "vitest";
import { UTC_DAY_MS, daysBetween, utcDayStart } from "./validatorFigures";
import type { RewardPage, ValidatorReads } from "./validatorReads";
import { DayCache, countDays, countRange, daysBack, sinceRegistration, windowTotal } from "./validatorTotals";

type Block = { height: number; timeMs: number; received: bigint };
const DAY0 = Date.UTC(2026, 11, 1);

/** A validator that forged a block every `every` ms from `from`; the fake indexer serves them as the real one pages them and counts what it was asked. */
function indexerOf(blocks: readonly Block[]) {
  const asked = { calls: 0, inFlight: 0, maxInFlight: 0, maxOffset: 0, ranges: [] as [number, number][] };
  const newestFirst = [...blocks].sort((a, b) => b.timeMs - a.timeMs);
  const reads = {
    rewardBlocks: async (_address: string, query: { offset: number; limit: number; minTimeMs?: number; maxTimeMs?: number }): Promise<RewardPage> => {
      asked.calls += 1;
      asked.inFlight += 1;
      asked.maxInFlight = Math.max(asked.maxInFlight, asked.inFlight);
      asked.maxOffset = Math.max(asked.maxOffset, query.offset);
      asked.ranges.push([query.minTimeMs ?? 0, query.maxTimeMs ?? Infinity]);
      await Promise.resolve();
      asked.inFlight -= 1;
      const inside = newestFirst.filter(block => block.timeMs >= (query.minTimeMs ?? 0) && block.timeMs <= (query.maxTimeMs ?? Infinity));
      return {
        blocks: inside.slice(query.offset, query.offset + query.limit).map(block => ({ height: block.height, timeMs: block.timeMs, round: 1, reward: block.received, fees: 0n, received: block.received })),
        nextOffset: query.offset + query.limit < inside.length ? query.offset + query.limit : null,
        total: inside.length, stamp: { height: 1, timeMs: 0 },
      };
    },
  } as unknown as ValidatorReads;
  return { reads, asked };
}
const everyBlock = (from: number, to: number, every: number, units: (index: number) => bigint = () => 1_620_000_000_000_000_000n): Block[] => {
  const found: Block[] = [];
  for (let at = from, index = 0; at <= to; at += every, index += 1) found.push({ height: index + 2, timeMs: at, received: units(index) });
  return found;
};

test("a day is summed exactly over pages of 100, and never asks from offset 1,000", async () => {
  // 250 blocks in a day: three pages.
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + UTC_DAY_MS - 1, Math.floor(UTC_DAY_MS / 250), index => BigInt(index) * 10n ** 30n + 7n));
  const sums = await countRange(reads, "v", DAY0, DAY0 + UTC_DAY_MS - 1);
  expect(sums.blocks).toBe(250);
  let expected = 0n;
  for (let index = 0; index < 250; index += 1) expected += BigInt(index) * 10n ** 30n + 7n;
  expect(sums.received).toBe(expected);
  expect(asked.calls).toBe(3);
  expect(asked.maxOffset).toBeLessThan(1000);
});

test("a range with more than 900 blocks is cut in two by time, so no read starts at offset 1,000", async () => {
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + UTC_DAY_MS - 1, Math.floor(UTC_DAY_MS / 2500)));
  const sums = await countRange(reads, "v", DAY0, DAY0 + UTC_DAY_MS - 1);
  expect(sums.blocks).toBeGreaterThan(2400);
  expect(sums.received).toBe(BigInt(sums.blocks) * 1_620_000_000_000_000_000n);
  expect(asked.maxOffset).toBeLessThan(1000);
  expect(asked.maxInFlight).toBe(1);
});

test.each([0, 1, 150, 901])("cancellation stops the first read, a page or a split (%i blocks)", async size => {
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + (size - 1) * 1000, 1000));
  const stopAfter = size === 0 ? 0 : 1;
  await expect(countRange(reads, "v", DAY0, DAY0 + UTC_DAY_MS - 1, () => asked.calls >= stopAfter)).rejects.toThrow();
  expect(asked.calls).toBe(stopAfter);
});

test("a day that could not fit in the read budget stops at the first page", async () => {
  const { reads } = indexerOf(everyBlock(DAY0, DAY0 + 99_000, 1000));
  const read = reads.rewardBlocks;
  let calls = 0;
  reads.rewardBlocks = async (...args) => {
    if (++calls > 1) throw new Error("unexpected split");
    return { ...await read(...args), total: 102_401 };
  };
  await expect(countRange(reads, "v", DAY0, DAY0 + UTC_DAY_MS - 1)).rejects.toMatchObject({ code: "bad-answer" });
  expect(calls).toBe(1);
});

test("a range that cannot be split further refuses an excessive count before paging", async () => {
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + 900, 1).map(block => ({ ...block, timeMs: DAY0 })));
  await expect(countRange(reads, "v", DAY0, DAY0)).rejects.toMatchObject({ code: "bad-answer" });
  expect(asked.calls).toBe(1);
});

test.each([2, 150, 901])("missing entries or inconsistent totals prevent caching the day (%i blocks)", async size => {
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + (size - 1) * 1000, 1000));
  const read = reads.rewardBlocks;
  reads.rewardBlocks = async (...args) => {
    const page = await read(...args);
    return asked.calls === 1 ? { ...page, total: page.total + 1 } : page;
  };
  const cache = new DayCache();
  const tip = DAY0 + UTC_DAY_MS;
  await expect(countDays(reads, "v", daysBetween(DAY0, DAY0), { key: "k", tipTimeMs: tip, finalTimeMs: tip, cache }))
    .rejects.toMatchObject({ code: "bad-answer" });
  expect(cache.get("k", DAY0)).toBeUndefined();
});

test.each([
  { size: 2, where: "on one page" },
  { size: 101, where: "across pages" },
  { size: 960, where: "across split ranges" },
])("a repeated reward height $where prevents caching and can be retried", async ({ size }) => {
  const good = everyBlock(DAY0, DAY0 + (size - 1) * 90_000, 90_000, () => 1n);
  const duplicate = { ...good[0]!, height: good[size - 1]!.height };
  const { reads } = indexerOf([duplicate, ...good.slice(1)]);
  const cache = new DayCache();
  const tip = DAY0 + UTC_DAY_MS;
  const options = { key: "k", tipTimeMs: tip, finalTimeMs: tip, cache };
  const days = daysBetween(DAY0, DAY0);
  await expect(countDays(reads, "v", days, options)).rejects.toMatchObject({ code: "bad-answer" });
  expect(cache.get("k", DAY0)).toBeUndefined();

  const corrected = indexerOf(good);
  await countDays(corrected.reads, "v", days, options);
  expect(cache.get("k", DAY0)).toMatchObject({ blocks: size, received: BigInt(size) });
  const calls = corrected.asked.calls;
  await countDays(corrected.reads, "v", days, options);
  expect(corrected.asked.calls).toBe(calls);
});

test.each([-1, UTC_DAY_MS])("a reward timestamp outside the requested day (%i ms) prevents caching", async offset => {
  const tip = DAY0 + UTC_DAY_MS;
  const { reads } = indexerOf(everyBlock(DAY0, tip - 1, UTC_DAY_MS - 1));
  const cache = new DayCache();
  const options = { key: "k", tipTimeMs: tip, finalTimeMs: tip, cache };
  const read = reads.rewardBlocks;
  reads.rewardBlocks = async (...args) => {
    const page = await read(...args);
    return { ...page, blocks: page.blocks.map(block => ({ ...block, timeMs: DAY0 + offset })) };
  };
  const days = daysBetween(DAY0, DAY0);
  await expect(countDays(reads, "v", days, options)).rejects.toMatchObject({ code: "bad-answer" });
  expect(cache.get("k", DAY0)).toBeUndefined();
  reads.rewardBlocks = read;
  await countDays(reads, "v", days, options);
  expect(cache.get("k", DAY0)?.blocks).toBe(2);
});

test("days are counted newest first, one request after the other, and the finalized ones are kept", async () => {
  const tip = DAY0 + 2 * UTC_DAY_MS + 3_600_000;
  const { reads, asked } = indexerOf(everyBlock(DAY0, tip, 424_000));
  const cache = new DayCache();
  const seen: number[] = [];
  const days = daysBetween(DAY0, tip);
  const counted = await countDays(reads, "v", days, { key: "k", tipTimeMs: tip, finalTimeMs: DAY0 + UTC_DAY_MS + 100, cache, onDay: map => seen.push(map.size) });
  expect(days.map(day => day.start)).toEqual([DAY0 + 2 * UTC_DAY_MS, DAY0 + UTC_DAY_MS, DAY0]);
  expect(seen).toEqual([1, 2, 3]);
  expect([...counted.keys()]).toEqual(days.map(day => day.start));
  expect(asked.maxInFlight).toBe(1);
  // Only the first day ended before the finalized time: the others are read again on the next run.
  expect(cache.get("k", DAY0)).toBeDefined();
  expect(cache.get("k", DAY0 + UTC_DAY_MS)).toBeUndefined();
  expect(cache.get("k", DAY0 + 2 * UTC_DAY_MS)).toBeUndefined();
  const before = asked.calls;
  await countDays(reads, "v", days, { key: "k", tipTimeMs: tip, finalTimeMs: DAY0 + UTC_DAY_MS + 100, cache });
  const rereadRanges = asked.ranges.slice(before).map(([from]) => utcDayStart(from));
  expect(rereadRanges).not.toContain(DAY0);
  expect(new Set(rereadRanges)).toEqual(new Set([DAY0 + UTC_DAY_MS, DAY0 + 2 * UTC_DAY_MS]));
  // The cache is by key: another address starts empty.
  expect(cache.get("other", DAY0)).toBeUndefined();
});

test("a day that has not ended is clipped to the tip and never kept, even when finality is past it", async () => {
  const tip = DAY0 + 3_600_000;
  const { reads, asked } = indexerOf(everyBlock(DAY0, tip, 600_000));
  const cache = new DayCache();
  await countDays(reads, "v", daysBetween(DAY0, tip), { key: "k", tipTimeMs: tip, finalTimeMs: tip + UTC_DAY_MS, cache });
  expect(asked.ranges[0]![1]).toBe(tip);
  expect(cache.get("k", DAY0)).toBeUndefined();
});

test("counting stops when it is cancelled", async () => {
  const tip = DAY0 + 4 * UTC_DAY_MS;
  const { reads } = indexerOf(everyBlock(DAY0, tip, 3_600_000));
  let stop = false;
  const counted = await countDays(reads, "v", daysBetween(DAY0, tip), { key: "k", tipTimeMs: tip, finalTimeMs: 0, cache: new DayCache(), stopped: () => stop, onDay: map => { if (map.size === 2) stop = true; } });
  expect(counted.size).toBe(2);
});

test("the windows are sums of UTC days, partial until every day is counted and complete before the validator existed", () => {
  const day = (index: number, units: bigint) => [DAY0 + index * UTC_DAY_MS, { dayStart: DAY0 + index * UTC_DAY_MS, received: units, reward: units, fees: 0n, blocks: 1 }] as const;
  const counted = new Map([day(9, 5n), day(8, 4n), day(7, 3n), day(6, 2n), day(5, 1n)]);
  const tip = DAY0 + 9 * UTC_DAY_MS + 5_000;
  expect(windowTotal(counted, tip, 1)).toEqual({ received: 5n, counted: 1, complete: true });
  expect(windowTotal(counted, tip, 7)).toEqual({ received: 15n, counted: 5, complete: false });
  // Registered on day 5: the window of 30 days holds five days, and all are counted.
  expect(windowTotal(counted, tip, 30, DAY0 + 5 * UTC_DAY_MS + 1)).toEqual({ received: 15n, counted: 5, complete: true });
  expect(windowTotal(counted, tip, 30, DAY0 + 4 * UTC_DAY_MS)).toMatchObject({ complete: false });
  expect(sinceRegistration(counted, tip, DAY0 + 5 * UTC_DAY_MS)).toEqual({ received: 15n, days: 5, counted: 5, complete: true });
  expect(sinceRegistration(counted, tip, DAY0 + 3 * UTC_DAY_MS)).toEqual({ received: 15n, days: 7, counted: 5, complete: false });
});

test("since registration only visits counted days inside the inclusive UTC interval", () => {
  const day = (start: number) => [start, { dayStart: start, received: 1n, reward: 1n, fees: 0n, blocks: 1 }] as const;
  const tip = DAY0 + 100 * UTC_DAY_MS;
  const counted = new Map([day(DAY0 - UTC_DAY_MS), day(DAY0), day(tip), day(tip + UTC_DAY_MS)]);
  const lookups = vi.spyOn(counted, "get");
  expect(sinceRegistration(counted, tip, DAY0 + UTC_DAY_MS - 1)).toEqual({ received: 2n, days: 101, counted: 2, complete: false });
  expect(lookups.mock.calls.length).toBeLessThanOrEqual(counted.size);
  expect(sinceRegistration(counted, tip, tip)).toEqual({ received: 1n, days: 1, counted: 1, complete: true });
  expect(sinceRegistration(counted, tip, tip + UTC_DAY_MS)).toEqual({ received: 0n, days: 0, counted: 0, complete: true });
});

test("the days counted back are the last N UTC days, today first", () => {
  const tip = DAY0 + 10 * UTC_DAY_MS + 7;
  const days = daysBack(tip, 30);
  expect(days).toHaveLength(30);
  expect(days[0]!.start).toBe(DAY0 + 10 * UTC_DAY_MS);
  expect(days[29]!.start).toBe(DAY0 + 10 * UTC_DAY_MS - 29 * UTC_DAY_MS);
});

test("a short reward page continues at the next uncounted block", async () => {
  const { reads, asked } = indexerOf(everyBlock(DAY0, DAY0 + 4000, 1000, () => 1n));
  const read = reads.rewardBlocks;
  reads.rewardBlocks = async (address, query) => {
    return read(address, { ...query, limit: 3 });
  };
  expect(await countRange(reads, "v", DAY0, DAY0 + 4000)).toMatchObject({ received: 5n, blocks: 5 });
  expect(asked.calls).toBe(2);
  expect(asked.maxOffset).toBe(3);
});
