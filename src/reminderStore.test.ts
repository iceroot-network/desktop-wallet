// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import vault from "./test/fixtures/upgrade-0.1.10/vault-payload.json";
import { affectsReminders, reminderStore } from "./reminderStore";
import { lockProfileVault, resetPreviewVaultForTests, unlockProfileVault } from "./profileVault";

const invoke = vi.hoisted(() => vi.fn<(name: string, data?: Record<string, unknown>) => Promise<unknown>>());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

const profileId = vault.profile.id;
const scope = { walletId: "fixture", sender: "sender", chainId: "17668", genesisHash: "ab".repeat(32) };
const a = "10".repeat(32);
const b = "20".repeat(32);
const listed = { kind: "listed", scope, revision: "0", ids: [a] };
const reply = (result: unknown, session = "1") => ({ profileId, session, result });
async function open(reminderSession?: string) {
  invoke.mockResolvedValueOnce({ profile: vault.profile, legacyPasswordWalletIds: [], reminderSession });
  const result = await unlockProfileVault(profileId, "fixture input");
  expect(result).not.toHaveProperty("reminderSession");
  return reminderStore(profileId, scope);
}
beforeEach(() => {
  invoke.mockReset();
  resetPreviewVaultForTests();
});
afterEach(resetPreviewVaultForTests);

test("list, record, retry and exact retirement are bound to the opening and the previous revision", async () => {
  const store = await open("1");
  invoke.mockResolvedValueOnce(reply(listed));
  const before = await store.list();
  expect(invoke).toHaveBeenLastCalledWith("transaction_reminders", {
    profileId, session: "1", request: { kind: "list", scope },
  });
  invoke.mockResolvedValueOnce(reply({ kind: "recorded", scope, revision: "1", transactionId: b, existed: false }));
  const first = await store.record(before, b);
  expect(first).toEqual({ snapshot: { revision: "1", ids: [a, b] }, existed: false });
  expect(invoke).toHaveBeenLastCalledWith("transaction_reminders", {
    profileId, session: "1", request: { kind: "record", scope, revision: "0", transactionId: b },
  });
  invoke.mockResolvedValueOnce(reply({ kind: "recorded", scope, revision: "2", transactionId: b, existed: true }));
  const retry = await store.record(first.snapshot, b);
  expect(retry).toEqual({ snapshot: { revision: "2", ids: [a, b] }, existed: true });
  invoke.mockResolvedValueOnce(reply({ kind: "resolved", scope, revision: "3", transactionId: b }));
  expect(await store.resolve(retry.snapshot, b)).toEqual({ revision: "3", ids: [a] });
  expect(invoke).toHaveBeenLastCalledWith("transaction_reminders", {
    profileId, session: "1", request: { kind: "resolve", scope, revision: "2", transactionId: b },
  });
});

test("the offline removal notice returns only a boolean for the selected wallets", async () => {
  await open("1");
  invoke.mockResolvedValueOnce(reply({ kind: "affected", affected: true }));
  expect(await affectsReminders(profileId, ["first", "second"])).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith("transaction_reminders", {
    profileId, session: "1", request: { kind: "affected", walletIds: ["first", "second"] },
  });
  invoke.mockResolvedValueOnce(reply({ kind: "affected", affected: false, ids: [a] }));
  await expect(affectsReminders(profileId, ["first"])).rejects.toThrow();
});

test("a missing session, a lock and a later opening of the same profile reject stale work", async () => {
  const old = await open();
  await expect(old.list()).rejects.toThrow();
  const store = await open("1");
  let finish!: (value: unknown) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const read = store.list();
  await lockProfileVault();
  expect(store.current()).toBe(false);
  await open("3");
  finish(reply(listed));
  await expect(read).rejects.toThrow();
  invoke.mockClear();
  await expect(store.record(listed, b)).rejects.toThrow();
  await expect(reminderStore("other", scope).list()).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

test("a missing, malformed or unrelated native result never means an empty list", async () => {
  const store = await open("1");
  for (const invalid of [
    null, {}, reply(null), { ...reply(listed), profileId: "other" }, reply(listed, "3"),
    ...[{ ids: [a, a] }, { ids: ["bad"] }, { ids: null }, { revision: "01" }, { revision: 1 },
      { scope: { ...scope, walletId: "other" } }, { scope: { ...scope, sender: "other" } },
      { scope: { ...scope, genesisHash: "cd".repeat(32) } }, { scope: { ...scope, chainId: "1" } },
    ].map(change => reply({ ...listed, ...change })),
  ]) {
    invoke.mockResolvedValueOnce(invalid);
    await expect(store.list()).rejects.toThrow();
  }
  invoke.mockRejectedValueOnce(new Error("internal"));
  await expect(store.list()).rejects.toThrow("Could not read the saved transaction status.");
});

test("a write needs an exact confirmation and retirement must match the requested ID", async () => {
  const store = await open("1");
  const recorded = { kind: "recorded", revision: "1", transactionId: b, existed: false, scope };
  for (const change of [{ revision: "0" }, { transactionId: a }, { existed: true }, { kind: "listed" }]) {
    invoke.mockResolvedValueOnce(reply({ ...recorded, ...change }));
    await expect(store.record(listed, b)).rejects.toThrow();
  }
  invoke.mockResolvedValueOnce(reply({ kind: "resolved", scope, revision: "1", transactionId: b }));
  await expect(store.resolve(listed, a)).rejects.toThrow();
  invoke.mockClear();
  await expect(store.resolve(listed, b)).rejects.toThrow();
  await expect(store.record(listed, "bad")).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});
