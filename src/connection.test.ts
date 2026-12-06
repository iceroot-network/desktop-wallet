import { afterEach, expect, test, vi } from "vitest";
import { connectionOrder, connectionStates, createConnection } from "./connection";

const RELAY = "http://127.0.0.1:6003/api";
const NETHASH = "ab".repeat(32);

afterEach(() => { vi.useRealTimers(); });

test("follows a profile from connecting to live, and reads as stalled after three block times without a block", () => {
  vi.useFakeTimers();
  const store = createConnection();
  const changes = vi.fn();
  store.subscribe(changes);
  expect(store.getSnapshot()).toMatchObject({ state: "offline", relay: null, nethash: null, blockHeight: null, lastError: null });

  store.connecting(RELAY, null);
  expect(store.getSnapshot()).toMatchObject({ state: "connecting", relay: RELAY, nethash: null });
  store.connected(NETHASH, 41n, 8);
  const live = store.getSnapshot();
  expect(live).toMatchObject({ state: "live", nethash: NETHASH, blockHeight: 41 });
  // The same object until something changes, as useSyncExternalStore requires.
  expect(store.getSnapshot()).toBe(live);

  // A read at the same height keeps the link live but does not restart the wait for a block.
  vi.advanceTimersByTime(20_000);
  store.answered(41n);
  expect(store.getSnapshot().state).toBe("live");
  vi.advanceTimersByTime(4_000);
  expect(store.getSnapshot().state).toBe("stalled");

  store.answered(42n);
  expect(store.getSnapshot()).toMatchObject({ state: "live", blockHeight: 42 });
  expect(changes).toHaveBeenCalled();
});

test("keeps the last error after the link recovers, and forgets it when the profile closes", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
  const store = createConnection();
  store.connecting(RELAY, NETHASH);
  store.connected(NETHASH, 10n, 8);
  store.failed("reconnecting", "The network is unavailable. Try again in a moment.");
  expect(store.getSnapshot()).toMatchObject({ state: "reconnecting", lastError: { text: "The network is unavailable. Try again in a moment.", at: Date.parse("2026-09-28T12:00:00Z") } });

  store.answered(11n);
  expect(store.getSnapshot()).toMatchObject({ state: "live", blockHeight: 11, lastError: { text: "The network is unavailable. Try again in a moment." } });

  // Retry keeps it too; closing the profile forgets everything.
  store.failed("offline", "The network is unavailable. Try again in a moment.");
  store.connecting(RELAY, NETHASH);
  expect(store.getSnapshot()).toMatchObject({ state: "connecting", blockHeight: null, lastError: { text: "The network is unavailable. Try again in a moment." } });
  store.closed();
  expect(store.getSnapshot()).toMatchObject({ state: "offline", relay: null, lastError: null });
});

test("reads a node serving another chain as untrusted, and ignores answers while connecting", () => {
  const store = createConnection();
  store.connecting(RELAY, NETHASH);
  store.answered(99n);
  expect(store.getSnapshot()).toMatchObject({ state: "connecting", blockHeight: null });
  store.failed("untrusted-rpc", "The network was reset: it now has another identity.");
  expect(store.getSnapshot()).toMatchObject({ state: "untrusted-rpc", nethash: NETHASH, lastError: { text: "The network was reset: it now has another identity." } });
  store.closed();
});

test("the connecting, reconnecting and offline states point to the node and promise no balances", () => {
  expect(connectionStates.offline.action).toBe("Check that the IceRoot node is running and your network connection is active. The wallet reconnects automatically when it responds.");
  expect(connectionStates.reconnecting.action).toBe("The wallet keeps retrying. If this lasts, check that the IceRoot node is running and your network connection is active.");
  expect(connectionStates.connecting.action).toBe("Balances appear once the wallet connects.");
  for (const state of ["connecting", "reconnecting", "offline"] as const) {
    expect(connectionStates[state].action).not.toMatch(/internet/i);
    expect(connectionStates[state].action).not.toMatch(/out of date/i);
  }
});

test("the status guide lists every state the link can be in", () => {
  expect([...connectionOrder].sort()).toEqual(Object.keys(connectionStates).sort());
});
