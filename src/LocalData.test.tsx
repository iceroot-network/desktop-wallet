// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, type Network } from "@iceroot-network/sdk";
import App from "./App";
import { lockMs } from "./autoLock";
import { DEVICE_SETTINGS } from "./deviceSettings";
import { anyOpen, lockAll, openNewWallet } from "./keys";
import { defaultNetwork } from "./network";
import { markReminded } from "./NoWallet";
import { recordedAddresses, recordedNetwork } from "./test/replay";

// The app opens its network with openNetwork and keeps its state with storage.ts; both are
// replaced here: the network by the recorded devnet, the state file by a stub.
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./storage", async original => ({ ...await original<typeof import("./storage")>(), loadAppState: mocks.load, saveAppState: mocks.save }));
// Keystore files are replaced too, so each test can see which were written or removed, and when.
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
// Whether keystores outlive the page, as in the desktop app (keystores.ts, `keystoresPersist`): off
// unless a test turns it on. Kept apart from `stores`, whose members all resolve to a promise.
const persist = vi.hoisted(() => ({ on: false }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => persist.on }));
// `readSnapshot` (VoteSnapshot.fromNode) looks up each validator's first block, which the
// recording does not hold. It reads the node as it is, unless a test gives the snapshot instead.
const votes = vi.hoisted(() => ({ readSnapshot: vi.fn() }));
vi.mock("./voteModes", async original => ({ ...await original<typeof import("./voteModes")>(), readSnapshot: votes.readSnapshot }));

let net: Network;
beforeEach(async () => {
  // The daily reminder to add a wallet counts as shown, so only its own test sees it.
  markReminded();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const [address] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "wallet", wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }], contacts: [] }] });
  mocks.save.mockResolvedValue(undefined);
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
  votes.readSnapshot.mockImplementation((await vi.importActual<typeof import("./voteModes")>("./voteModes")).readSnapshot);
});
// This file stores device preferences of its own, so it clears them after each test.
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); persist.on = false; lockAll(); window.localStorage.clear(); });

/** A non-default value for every device preference, as a holder's choices leave them. */
function storeEveryPreference() {
  window.localStorage.setItem(DEVICE_SETTINGS.sidebarLabels, "1");
  window.localStorage.setItem(DEVICE_SETTINGS.devMode, "1");
  window.localStorage.setItem(DEVICE_SETTINGS.lockMinutes, "1");
  window.localStorage.setItem(DEVICE_SETTINGS.walletReminder, "2026-01-15");
}

/**
 * Opens the test profile and Settings. Its connect never answers, so no network timer runs across
 * long fake waits.
 */
async function openSettings() {
  mocks.open.mockReturnValue(new Promise(() => {}));
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Local data" });
}

/** The Local data panel of Settings. */
const localData = () => within(screen.getByRole("heading", { name: "Local data" }).closest("section")!);

/** The facts of the open flow's review, label then value, in order. */
const facts = () => [...document.querySelectorAll(".flow-facts > div")].map(row => [row.querySelector("dt")?.textContent, row.querySelector("dd")?.textContent]);

test("Local data offers Export all metadata, Clear settings and Clear all data, in that order", async () => {
  await openSettings();
  expect(localData().getAllByRole("button").map(button => button.textContent?.trim())).toEqual(["Export all metadata", "Clear settings", "Clear all data"]);
});

test("Clear settings names each device preference and the value it returns to, and Cancel changes nothing", async () => {
  storeEveryPreference();
  await openSettings();
  const saves = mocks.save.mock.calls.length;
  fireEvent.click(localData().getByRole("button", { name: "Clear settings" }));
  expect(await screen.findByRole("heading", { name: "Reset settings on this device?" })).toBeTruthy();
  expect(screen.getByText("Each setting below goes back to its default for every profile on this device.")).toBeTruthy();
  expect(facts()).toEqual([["Show labels", "Off"], ["Dev mode", "Off"], ["Lock wallet keys after", "5 minutes"], ["Reminder to add a wallet", "Shown again once a day"]]);
  expect(screen.getByText("Profiles, wallets, contacts, keystores and each profile's network and preferences stay as they are. Permissions you gave in your system settings, such as notifications, do not change.")).toBeTruthy();

  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).find(button => button.closest(".flow-actions"))!);
  const heading = await screen.findByRole("heading", { name: "Local data" });
  expect(document.activeElement).toBe(heading);
  for (const key of Object.values(DEVICE_SETTINGS)) expect(window.localStorage.getItem(key)).not.toBeNull();
  expect(screen.getByRole("switch", { name: "Dev mode" }).getAttribute("aria-checked")).toBe("true");
  expect(mocks.save.mock.calls.length).toBe(saves);
});

test("Clear settings returns every device preference to its first-setup value, and no profile, wallet or keystore changes", async () => {
  storeEveryPreference();
  window.localStorage.setItem("iceroot.wallet.preview.state.v1", "profiles of the browser preview");
  await openSettings();
  expect(screen.getByRole("button", { name: "Hide labels" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Dev mode" }).getAttribute("aria-checked")).toBe("true");
  const saves = mocks.save.mock.calls.length;

  fireEvent.click(localData().getByRole("button", { name: "Clear settings" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Clear settings" })).find(button => button.closest(".flow-actions"))!);
  expect(await screen.findByRole("heading", { name: "Settings reset." })).toBeTruthy();
  expect(screen.getByText("This device's settings are back to their defaults.")).toBeTruthy();
  for (const key of Object.values(DEVICE_SETTINGS)) expect(window.localStorage.getItem(key)).toBeNull();
  // Never the whole storage: the browser preview's profiles stay.
  expect(window.localStorage.getItem("iceroot.wallet.preview.state.v1")).toBe("profiles of the browser preview");

  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  const heading = await screen.findByRole("heading", { name: "Local data" });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByRole("button", { name: "Show labels" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Dev mode" }).getAttribute("aria-checked")).toBe("false");
  expect(within(screen.getByRole("region", { name: "Security" })).getByLabelText<HTMLSelectElement>("Lock wallet keys after").value).toBe("5");
  expect(mocks.save.mock.calls.length).toBe(saves);
  for (const store of Object.values(stores)) expect(store).not.toHaveBeenCalled();
});

test("after Clear settings the auto-lock releases the keys after five minutes, not after the one minute stored before", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    window.localStorage.setItem(DEVICE_SETTINGS.lockMinutes, "1");
    await openSettings();
    openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    window.dispatchEvent(new Event("pointerdown"));
    fireEvent.click(localData().getByRole("button", { name: "Clear settings" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Clear settings" })).find(button => button.closest(".flow-actions"))!);
    await screen.findByRole("heading", { name: "Settings reset." });
    // The period counts from the reset and releases no key then.
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(lockMs(5) - 1000);
    expect(anyOpen()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(anyOpen()).toBe(false);
  } finally { vi.useRealTimers(); }
});

test("a preference this device cannot reset is named on the result, and the screen keeps showing it", async () => {
  storeEveryPreference();
  const removeItem = Storage.prototype.removeItem;
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
    if (key === DEVICE_SETTINGS.devMode) throw new DOMException("The operation is insecure.", "SecurityError");
    removeItem.call(this, key);
  });
  await openSettings();
  fireEvent.click(localData().getByRole("button", { name: "Clear settings" }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Clear settings" })).find(button => button.closest(".flow-actions"))!);
  expect(await screen.findByText("This device could not reset: Dev mode. They keep their stored values when the wallet starts again.")).toBeTruthy();
  expect(document.querySelector(".flow-outcome-neutral")).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Dev mode" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("button", { name: "Show labels" })).toBeTruthy();
});

test("a profile that opened without a wallet can be reminded again the same day once Clear settings resets the reminder", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0));
  try {
    markReminded();
    mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
    mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "empty", name: "Empty profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
    render(<App />);
    fireEvent.click((await screen.findByText("Empty profile")).closest("button")!);
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(localData().getByRole("button", { name: "Clear settings" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Clear settings" })).find(button => button.closest(".flow-actions"))!);
    await screen.findByRole("heading", { name: "Settings reset." });
    // Never over a flow.
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Done/ }));
    await vi.advanceTimersByTimeAsync(1600);
    expect(await screen.findByRole("dialog", { name: "Ready to add your first wallet?" })).toBeTruthy();
  } finally { vi.useRealTimers(); }
});
