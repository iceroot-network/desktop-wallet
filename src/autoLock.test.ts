import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_LOCK_MINUTES, LOCK_MINUTES, LOCK_PERIOD_WORDS, lockMs, parseLockMinutes, readLockMinutes, writeLockMinutes } from "./autoLock";

const KEY = "iceroot.wallet.preview.lock-minutes";
/** A device store holding `value` under the period's key, and nothing else. */
function storeWith(value: string | null, setItem: (key: string, value: string) => void = vi.fn()) {
  vi.stubGlobal("window", { localStorage: { getItem: (key: string) => key === KEY ? value : null, setItem } });
}
afterEach(() => { vi.unstubAllGlobals(); });

test("reads each offered period exactly as stored", () => {
  for (const minutes of LOCK_MINUTES) { storeWith(String(minutes)); expect(readLockMinutes()).toBe(minutes); }
});

test("anything else stored gives five minutes", () => {
  expect(DEFAULT_LOCK_MINUTES).toBe(5);
  for (const value of [null, "", "0", "2", "60", "-1", "1e1", "Infinity", "NaN", "never", "true"]) {
    storeWith(value);
    expect(readLockMinutes()).toBe(5);
  }
  // Near-misses of the periods other than the default: a parse looser than an exact match (a number
  // conversion, parseInt, trimming) reads some of them as 1, 15 or 30 minutes, which is not the
  // default, so it fails here.
  for (const value of ["01", "1.0", " 1", "+1", "15 ", "015", "3e1", "0x1E", "30.0"]) {
    storeWith(value);
    expect(readLockMinutes()).toBe(5);
  }
});

test("a store that cannot be read gives five minutes", () => {
  vi.stubGlobal("window", { localStorage: { getItem: () => { throw new Error("SecurityError"); } } });
  expect(readLockMinutes()).toBe(5);
  vi.stubGlobal("window", { get localStorage() { throw new Error("SecurityError"); } });
  expect(readLockMinutes()).toBe(5);
});

test("stores the period as its number, and says when the device did not", () => {
  const setItem = vi.fn();
  storeWith(null, setItem);
  expect(writeLockMinutes(15)).toBe(true);
  expect(setItem).toHaveBeenCalledExactlyOnceWith(KEY, "15");
  storeWith(null, () => { throw new Error("QuotaExceededError"); });
  expect(writeLockMinutes(1)).toBe(false);
  vi.stubGlobal("window", { get localStorage() { throw new Error("SecurityError"); } });
  expect(writeLockMinutes(1)).toBe(false);
});

test("parses only the offered periods, counts them in milliseconds, and names each one", () => {
  expect(parseLockMinutes("30")).toBe(30);
  expect(parseLockMinutes("31")).toBeNull();
  expect(parseLockMinutes(null)).toBeNull();
  for (const text of ["05", "5.0", " 5", "1.0", "3e1", "0x1E"]) expect(parseLockMinutes(text)).toBeNull();
  expect(LOCK_MINUTES.map(lockMs)).toEqual([60_000, 300_000, 900_000, 1_800_000]);
  expect(LOCK_PERIOD_WORDS).toEqual({ 1: "one minute", 5: "five minutes", 15: "fifteen minutes", 30: "thirty minutes" });
});
