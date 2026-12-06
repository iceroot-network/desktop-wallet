import { afterEach, expect, test, vi } from "vitest";
import { anyOpen, lockAll, lockCount, MIN_PASSWORD_CHARS, registerOpenCheck, subscribeLocks, watchAddress } from "./keys";
import { openHeartwood } from "./heartwoodNetwork";
import { FUNDED_ADDRESS, RELAY_BASE, INDEXER_BASE, replay } from "./test/heartwoodReplay";
import { holdKey } from "./test/openKey";

afterEach(() => { lockAll(); vi.useRealTimers(); });

test("a lock counts, and a listener hears every lock once the count moved on, until it stops", () => {
  const heard: { open: boolean; locks: number }[] = [];
  const stop = subscribeLocks(() => heard.push({ open: anyOpen(), locks: lockCount() }));
  try {
    holdKey("wallet");
    expect(anyOpen()).toBe(true);
    const before = lockCount();
    lockAll();
    expect(heard).toEqual([{ open: false, locks: before + 1 }]);
    // A lock with no key open is still a lock.
    lockAll();
    expect(heard).toHaveLength(2);
  } finally { stop(); }
  lockAll();
  expect(heard).toHaveLength(2);
});

test("a lock listener that throws stops neither the other listeners nor the lock, and its error is thrown later", () => {
  vi.useFakeTimers();
  const failure = new Error("a listener failed");
  const order: string[] = [];
  const stopThrowing = subscribeLocks(() => { order.push("throwing"); throw failure; });
  const stopSecond = subscribeLocks(() => order.push("second"));
  try {
    holdKey("wallet");
    const before = lockCount();
    expect(() => lockAll()).not.toThrow();
    expect(order).toEqual(["throwing", "second"]);
    expect(anyOpen()).toBe(false);
    expect(lockCount()).toBe(before + 1);
    expect(() => vi.runAllTimers()).toThrow(failure);
  } finally { stopThrowing(); stopSecond(); }
});

test("keys held elsewhere count as open through a registered check, until it is removed", () => {
  let open = false;
  const remove = registerOpenCheck(() => open);
  try {
    expect(anyOpen()).toBe(false);
    open = true;
    expect(anyOpen()).toBe(true);
  } finally { remove(); }
  expect(anyOpen()).toBe(false);
});

test("the shortest password is the wallet's 12 characters", () => {
  expect(MIN_PASSWORD_CHARS).toBe(12);
});

test("keeps only addresses of the connected network, and none without a connection", async () => {
  const { net } = await openHeartwood({ relay: RELAY_BASE, indexer: INDEXER_BASE }, replay().post);
  expect(watchAddress(net, `  ${FUNDED_ADDRESS} `)).toBe(FUNDED_ADDRESS);
  expect(() => watchAddress(net, "NOT-AN-ADDRESS")).toThrow("not an address of the connected network");
  const typo = `${FUNDED_ADDRESS.slice(0, -1)}${FUNDED_ADDRESS.endsWith("x") ? "y" : "x"}`;
  expect(() => watchAddress(net, typo)).toThrow("not an address of the connected network");
});
