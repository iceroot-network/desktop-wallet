// The map of sends that may have reached the node and are not settled (shared/wallet-ops/transferSession.ts),
// shared by the operation sessions and the desktop's own Send page: what keeps an entry, and what settles it.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetReminders, type TransactionReminders } from "./transactionReminders";
import { testReminders } from "./test/operationScreen";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import { PqError } from "./shared/wallet-ops/errors";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { forgetUnresolved, holdUnresolved, settleUnresolved, TransferSession, unresolvedSend } from "./shared/wallet-ops/transferSession";

const ADDRESS = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const RECIPIENT = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const ID = "1".repeat(64);
const pin = { chainId: "27668", genesisHash: "2".repeat(64) };
const entries = [{ recipient: RECIPIENT, amount: "1" }];

let submits: (() => Promise<unknown>)[] = [];
function session(reader: ConstructorParameters<typeof TransferSession>[0]["reader"] = null, keyHandle = () => 2, reminders?: TransactionReminders): TransferSession {
  const network = { ...pin, network: "devnet" };
  const command = vi.fn(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "id_link_open": return { ...network, link: 3, token: { symbol: "ROOT", decimals: 18 } };
      case "id_amount_parse": return { baseUnits: "1000000000000000000", display: "1" };
      case "id_amount_format": return exactAmount(BigInt(args["baseUnits"] as string), 18);
      case "id_draft_transfer": return { draft: 7, preview: JSON.stringify({
        ...network, id: ID, kind: "transfer", sender: ADDRESS, nonce: "1", fee: "1000", feeFloor: "1000", memo: "",
        operation: { outputs: [{ address: RECIPIENT, amount: "1000000000000000000" }] },
      }) };
      case "id_draft_sign": return { signed: 9, id: ID, summary: "{}" };
      case "id_signed_submit": { const next = submits.shift(); if (next) return next(); return { id: ID, broadcast: true }; }
      default: return null;
    }
  });
  const platform: WalletPlatform = { command: async <T>(name: string, args: Record<string, unknown>) => await command(name, args) as T, lockSettled: vi.fn(async () => {}) };
  return new TransferSession({ platform, pin, reminders, profileId: "profile", wallet: { address: ADDRESS }, keyHandle, addressCheck: () => null, reader });
}
const timeout = () => Promise.reject(new PqError("Timeout", "no answer"));
async function sendWithNoAnswer(): Promise<TransferSession> {
  submits = [timeout];
  const one = session();
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  expect(one.view.kept).toBe(true);
  expect(one.view.unknown).toBe(true);
  return one;
}

beforeEach(() => { forgetUnresolved(); submits = []; });
afterEach(() => { forgetReminders(); vi.useRealTimers(); });

test("an entry kept by a host's own send screen makes a new session start unknown", () => {
  expect(session().view.unknown).toBe(false);
  holdUnresolved(ADDRESS, ID, pin);
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  expect(session().view.unknown).toBe(true);
});

test.each(["included", "waiting", "unavailable", "replaced", "closed", "elsewhere"] as const)(
  "a previous submission is checked before drafting another transfer (%s)", async state => {
    const earlier = "d".repeat(64), newer = "c".repeat(64);
    const history = vi.fn(async () => {
      if (state === "unavailable") throw new Error("Private read details");
      if (state === "replaced") holdUnresolved(ADDRESS, newer, pin);
      const entries = state === "waiting" ? [] : [{ id: earlier, height: 4, finalized: false }];
      return { entries, total: entries.length, nextOffset: null };
    });
    const key = vi.fn(() => 2);
    const one = session({ history }, key);
    holdUnresolved(ADDRESS, earlier, state === "elsewhere" ? { ...pin, genesisHash: "3".repeat(64) } : pin);
    const reading = one.prepare(entries, "");
    if (state === "closed") await one.close();
    await reading;
    const allowed = state === "waiting" || state === "elsewhere";
    expect(history).toHaveBeenCalledTimes(state === "elsewhere" ? 0 : 1);
    expect(key).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(one.view.stage).toBe(allowed ? "review" : "details");
    expect(one.view.error).not.toContain("Private read details");
    if (state === "included") {
      expect(one.view.error).toContain("This transaction is already in a block.");
      expect(unresolvedSend(ADDRESS, pin)).toBeUndefined();
      await one.prepare(entries, "");
      expect(one.view.stage).toBe("review");
      expect(history).toHaveBeenCalledTimes(1);
    } else if (state !== "elsewhere") {
      expect(unresolvedSend(ADDRESS, pin)).toBe(state === "replaced" ? newer : earlier);
      if (state !== "closed") expect(one.view.unknown).toBe(true);
    }
    await one.close();
  },
);

test("a previous submission stays separate from retrying the same signed transfer", async () => {
  const history = vi.fn(async () => ({ entries: [], total: 0, nextOffset: null }));
  const one = session({ history });
  submits = [timeout, timeout];
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  await one.resend();
  expect(history).not.toHaveBeenCalled();
  expect(one.view.kept).toBe(true);
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  await one.close();
});

test("a send with no answer stays unsettled after the session closes: the next session starts unknown", async () => {
  const one = await sendWithNoAnswer();
  await one.close();
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  expect(session().view.unknown).toBe(true);
});

test("dropping the kept transaction settles nothing", async () => {
  const one = await sendWithNoAnswer();
  await one.cancelSend();
  expect(one.view.unknown).toBe(true);
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
});

test("admission through an unlocked profile retains both IDs until block inclusion", async () => {
  const earlier = "e".repeat(64);
  const profile = testReminders([earlier], ADDRESS);
  const gate = profile.open();
  const one = session(null, undefined, gate);
  await one.prepare(entries, "");
  expect(one.view.stage).toBe("details");
  expect(gate.acknowledge("new transfer")).toBe(true);
  gate.formChanged("new transfer");
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  expect(one.view.stage).toBe("sent");
  expect(profile.ids()).toEqual([earlier, ID]);
  await one.close();
  const next = profile.open();
  await next.open();
  expect(next.view.phase).toBe("unchecked");
  profile.check.mockResolvedValueOnce([{ id: ID, kind: "included", height: 18, finalized: null }, { id: earlier, kind: "pending" }]);
  await next.checkAgain();
  expect(profile.ids()).toEqual([earlier]);
  expect(next.view.canContinue).toBe(false);
});

test("fee estimates do not check, consume or write reminders", async () => {
  const earlier = "e".repeat(64);
  const profile = testReminders([earlier], ADDRESS);
  const one = session(null, undefined, profile.open());
  expect(await one.transferFee(RECIPIENT, "")).toBe(1000n);
  expect(one.view.review).toBeNull();
  expect(profile.store.list).not.toHaveBeenCalled();
  expect(profile.store.record).not.toHaveBeenCalled();
  expect(profile.ids()).toEqual([earlier]);
  await one.close();
});

test("a fresh pending status or failed save stops a reviewed send", async () => {
  const earlier = "e".repeat(64);
  const profile = testReminders([earlier], ADDRESS);
  const gate = profile.open();
  const one = session(null, undefined, gate);
  const network = vi.fn(async () => ({ id: ID, broadcast: true }));
  submits = [network];
  for (const failure of ["pending", "save"]) {
    await gate.checkAgain();
    gate.formChanged("new transfer");
    gate.acknowledge("new transfer");
    await one.prepare(entries, "");
    expect(one.view.stage).toBe("review");
    if (failure === "pending") profile.check.mockResolvedValueOnce([{ id: earlier, kind: "pending" }]);
    else profile.store.record.mockRejectedValueOnce(new Error("Disk"));
    await one.confirm(entries, "");
    expect(one.view.stage).toBe("details");
    expect(one.view.kept).toBe(false);
    expect(network).not.toHaveBeenCalled();
    expect(profile.ids()).toEqual([earlier]);
  }
  expect(profile.store.record).toHaveBeenCalledOnce();
  expect(gate.view.phase).toBe("write-error");
  await one.close();
});

test("settling with an id settles only that send, not a newer one", () => {
  holdUnresolved(ADDRESS, ID, pin);
  settleUnresolved(ADDRESS, "e".repeat(64), pin);
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  settleUnresolved(ADDRESS, ID, pin);
  expect(unresolvedSend(ADDRESS, pin)).toBeUndefined();
  holdUnresolved(ADDRESS, ID, pin);
  settleUnresolved(ADDRESS, undefined, pin);
  expect(unresolvedSend(ADDRESS, pin)).toBeUndefined();
});

test("the app's own reset forgets every entry", () => {
  holdUnresolved(ADDRESS, ID, pin);
  holdUnresolved(RECIPIENT, "e".repeat(64));
  forgetUnresolved();
  expect(unresolvedSend(ADDRESS, pin)).toBeUndefined();
  expect(unresolvedSend(RECIPIENT)).toBeUndefined();
});

test("the watch of a sent transaction outlasts the worst case of finality, then says it stopped and checks again on request", async () => {
  vi.useFakeTimers();
  let found: { id: string; height: number; finalized: boolean | null }[] = [];
  const history = vi.fn(async () => ({ entries: found, total: found.length, nextOffset: null }));
  const one = session({ history });
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  expect(one.view.stage).toBe("sent");
  // In a block at once, final only after 14.4 minutes: still seen.
  found = [{ id: ID, height: 12, finalized: false }];
  await vi.advanceTimersByTimeAsync(14.4 * 60_000);
  expect(one.view.txState).toEqual({ kind: "included", height: 12 });
  expect(one.view.watchStopped).toBe(false);
  // Never final: after 30 minutes the session says it stopped, and reads no more.
  await vi.advanceTimersByTimeAsync(16 * 60_000);
  expect(one.view.watchStopped).toBe(true);
  const reads = history.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(history.mock.calls.length).toBe(reads);
  // "Check again" reads at once, and the finality it finds ends the watch.
  found = [{ id: ID, height: 12, finalized: true }];
  one.checkAgain();
  expect(one.view.watchStopped).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(history.mock.calls.length).toBe(reads + 1);
  expect(one.view.txState).toEqual({ kind: "final", height: 12 });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(history.mock.calls.length).toBe(reads + 1);
  expect(one.view.watchStopped).toBe(false);
  await one.close();
});

test("checking again does nothing while the watch runs, and closing the session ends it", async () => {
  vi.useFakeTimers();
  const history = vi.fn(async () => ({ entries: [], total: 0, nextOffset: null }));
  const one = session({ history });
  await one.prepare(entries, "");
  await one.confirm(entries, "");
  await vi.advanceTimersByTimeAsync(0);
  const reads = history.mock.calls.length;
  one.checkAgain();
  await vi.advanceTimersByTimeAsync(0);
  expect(history.mock.calls.length).toBe(reads);
  await one.close();
  await vi.advanceTimersByTimeAsync(40 * 60_000);
  expect(history.mock.calls.length).toBe(reads);
  expect(one.view.watchStopped).toBe(false);
});

test("an unanswered send is kept for its own network: the same address on another chain neither inherits it nor clears it", async () => {
  const other = { chainId: "17668", genesisHash: "7d".repeat(32) };
  const one = await sendWithNoAnswer();
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  expect(unresolvedSend(ADDRESS, other)).toBeUndefined();
  await one.close();
  // The same address on the other network starts clean, and what is settled there leaves this warning alone.
  const there = (): TransferSession => new TransferSession({ platform: { command: async () => null as never, lockSettled: vi.fn(async () => {}) }, pin: other, profileId: "profile", wallet: { address: ADDRESS }, keyHandle: () => 2, addressCheck: () => null, reader: null });
  expect(there().view.unknown).toBe(false);
  holdUnresolved(ADDRESS, "9".repeat(64), other);
  expect(there().view.unknown).toBe(true);
  settleUnresolved(ADDRESS, undefined, other);
  expect(unresolvedSend(ADDRESS, pin)).toBe(ID);
  expect(unresolvedSend(ADDRESS, other)).toBeUndefined();
  expect(session().view.unknown).toBe(true);
});
