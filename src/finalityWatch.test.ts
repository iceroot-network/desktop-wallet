// How long a result screen keeps asking where a sent transaction stands (shared/wallet-ops/finalityWatch.ts): finality can
// arrive about 14.4 minutes after inclusion, so the watch must outlast that, and say so when it gives up.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nextWatchDelay, watchFinality, WATCH_LIMIT_MS } from "./shared/wallet-ops/finalityWatch";
import type { TxState } from "./shared/wallet-ops/pqSend";

const MINUTE = 60_000;
const WORST_CASE_MS = 14.4 * MINUTE;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("the reads are 4 s apart for the first minute, then 10 s apart, and end after 30 minutes", () => {
  expect(nextWatchDelay(0)).toBe(4_000);
  expect(nextWatchDelay(56_000)).toBe(4_000);
  expect(nextWatchDelay(60_000)).toBe(10_000);
  expect(nextWatchDelay(WATCH_LIMIT_MS - 10_000)).toBe(10_000);
  expect(nextWatchDelay(WATCH_LIMIT_MS)).toBeNull();
  expect(WATCH_LIMIT_MS).toBeGreaterThanOrEqual(2 * WORST_CASE_MS);
  let waited = 0; let reads = 1;
  for (let delay = nextWatchDelay(waited); delay !== null; delay = nextWatchDelay(waited)) { waited += delay; reads += 1; }
  expect(waited).toBe(WATCH_LIMIT_MS);
  expect(reads).toBeLessThan(250);
});

function start(read: () => Promise<TxState>) {
  const states: TxState[] = [];
  const onStopped = vi.fn();
  const stop = watchFinality({ read, onState: state => states.push(state), onStopped });
  return { states, onStopped, stop };
}

test("a finality that arrives after 14.4 minutes is still seen, and the watch ends there", async () => {
  let height: number | null = null;
  const read = vi.fn(async (): Promise<TxState> => height === null ? { kind: "waiting" } : { kind: "final", height });
  const { states, onStopped } = start(read);
  await vi.advanceTimersByTimeAsync(WORST_CASE_MS);
  expect(states.at(-1)).toEqual({ kind: "waiting" });
  height = 12;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(states.at(-1)).toEqual({ kind: "final", height: 12 });
  const reads = read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS);
  expect(read.mock.calls.length).toBe(reads);
  expect(onStopped).not.toHaveBeenCalled();
});

test("a transaction that stays unsettled stops the watch once, after 30 minutes, and says so", async () => {
  const read = vi.fn(async (): Promise<TxState> => ({ kind: "included", height: 12 }));
  const { onStopped } = start(read);
  await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS - 1_000);
  expect(onStopped).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(onStopped).toHaveBeenCalledTimes(1);
  const reads = read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS);
  expect(read.mock.calls.length).toBe(reads);
  expect(onStopped).toHaveBeenCalledTimes(1);
});

test("a read that fails is tried again at the next turn", async () => {
  const read = vi.fn<() => Promise<TxState>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ kind: "no-finality", height: 3 });
  const { states, onStopped } = start(read);
  await vi.advanceTimersByTimeAsync(0);
  expect(states).toEqual([]);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(states).toEqual([{ kind: "no-finality", height: 3 }]);
  expect(onStopped).not.toHaveBeenCalled();
});

test("a watch that was ended reads nothing more and never says it stopped", async () => {
  const read = vi.fn(async (): Promise<TxState> => ({ kind: "waiting" }));
  const { stop, onStopped } = start(read);
  await vi.advanceTimersByTimeAsync(8_000);
  stop();
  const reads = read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS + MINUTE);
  expect(read.mock.calls.length).toBe(reads);
  expect(onStopped).not.toHaveBeenCalled();
});
