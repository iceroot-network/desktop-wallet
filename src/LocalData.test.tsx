// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Mnemonic, NetworkMismatch, NodeUnavailable, type Network } from "@iceroot-network/sdk";
import { VoteSnapshot } from "@iceroot-network/sdk/vote";
import App from "./App";
import { lockMs } from "./autoLock";
import { DEVICE_SETTINGS } from "./deviceSettings";
import { accountFor, anyOpen, lockAll, openNewWallet } from "./keys";
import { defaultNetwork } from "./network";
import { markReminded } from "./NoWallet";
import { useOnLock } from "./onLock";
import { choose, keepSelection } from "./voteModes";
import { loadWalletData } from "./walletData";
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
  // These tests sign on the legacy devnet, which only a build with the classical signing flag does.
  vi.stubEnv("VITE_CLASSICAL_SIGNING", "1");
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
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); persist.on = false; lockAll(); window.localStorage.clear(); });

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

test("Local data offers Export all metadata, Clear settings, Delete all wallets and Clear all data, in that order", async () => {
  await openSettings();
  expect(localData().getAllByRole("button").map(button => button.textContent?.trim())).toEqual(["Export all metadata", "Clear settings", "Delete all wallets", "Clear all data"]);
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

const createdAt = "2026-01-01";
const REVIEW_PHRASE = "This deletes the wallet from this profile, and its keystore from this device if it has one. All open wallet keys are locked too. Your funds stay on the network, and only the recovery phrase can open this wallet again.";
const REVIEW_TRACKED = "This tracked wallet is deleted from this profile. It holds no key, and nothing on the network changes. Every open wallet key is locked, so the next signing with any wallet asks for its password or recovery phrase.";
const REFUSE = "Finish or close the open signing or recovery-phrase step first. Nothing was deleted.";
const NOT_RELEASED = "Some wallet keys could not be released. Restart IceRoot to clear them from memory.";

/** Loads one profile holding `wallets`, the first one in use, and `contacts`, on `network`. */
function loadWallets(wallets: readonly { readonly id: string; readonly [field: string]: unknown }[], contacts: readonly object[] = [], network: object = defaultNetwork) {
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt, network, currency: "USD", hideBalances: false, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts }] });
}
/** Main, a recovery-phrase wallet at index 0 (in use), and Tracked, a tracked address. */
function heldAndTracked() {
  const [held, tracked] = recordedAddresses();
  return [{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt }];
}
/** The address and public key of `phrase` at `index`. */
function keyOf(phrase: string, index: number): { address: string; publicKey: string } {
  const account = net.keys.fromPhrase(phrase, { account: 0, index });
  const { address, publicKey } = account;
  account.release();
  return { address, publicKey };
}
/** Opens the test profile and the page of its wallet `name` on Wallets. */
async function openWalletPage(name: string) {
  render(<App />);
  await showWalletPage(name);
}
/** From the profile chooser: the test profile and the page of its wallet `name` on Wallets. */
async function showWalletPage(name: string) {
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  fireEvent.click(within(await screen.findByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText(name, { selector: ".wallet-card strong" })).closest("button")!);
  await screen.findByRole("button", { name: "Delete this wallet" });
}
/** The danger button of Delete this wallet's confirmation. */
const deleteButton = async () => (await screen.findAllByRole("button", { name: "Delete this wallet" })).find(button => button.classList.contains("button-danger"))!;
/** The open flow's own Cancel. */
const flowCancel = () => screen.getAllByRole("button", { name: "Cancel" }).find(button => button.closest(".flow-actions"))!;
/** On a wallet's page: Delete this wallet, Continue past its review, then the confirmation's danger button. */
async function deleteFromPage() {
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  fireEvent.click(await deleteButton());
}
/** Makes every keystore removal wait; the returned function lets the waiting ones finish. */
function holdKeystoreRemovals(): () => void {
  const waiting: (() => void)[] = [];
  stores.remove.mockImplementation(() => new Promise<void>(resolve => { waiting.push(resolve); }));
  return () => { for (const finish of waiting.splice(0)) finish(); };
}
/** Waits until a keystore removal has started. */
const removalStarted = () => vi.waitFor(() => expect(stores.remove).toHaveBeenCalled());

test("Delete this wallet deletes nothing before its extra confirmation, and Cancel on either step deletes nothing", async () => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Watched");
  const saves = mocks.save.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  expect(await screen.findByText(REVIEW_TRACKED)).toBeTruthy();
  fireEvent.click(flowCancel());
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  expect(await screen.findByText("Delete Watched now? This cannot be undone.")).toBeTruthy();
  fireEvent.click(flowCancel());
  expect(await screen.findByText("Watched", { selector: ".wallet-card strong" })).toBeTruthy();
  expect(stores.remove).not.toHaveBeenCalled();
  expect(mocks.save.mock.calls.slice(saves).filter(([state]) => state.userProfiles[0].wallets.length !== 1)).toEqual([]);
});

test("deleting a tracked wallet locks every open key, as its review says, another wallet's key included", async () => {
  loadWallets(heldAndTracked());
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Tracked");
  openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
  expect(accountFor("held")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  expect(await screen.findByText(REVIEW_TRACKED)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  fireEvent.click(await deleteButton());
  await screen.findByText("Wallet deleted.");
  expect(accountFor("held")).toBeUndefined();
  expect(anyOpen()).toBe(false);
  expect(stores.remove.mock.calls).toEqual([["profile", "tracked"]]);
});

test("with two wallets only the chosen one is deleted, and the wallet in use moves to the one left", async () => {
  loadWallets(heldAndTracked());
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Main");
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  expect(stores.remove.mock.calls).toEqual([["profile", "held"]]);
  const last = mocks.save.mock.calls.at(-1)![0].userProfiles[0];
  expect(last.wallets.map((wallet: { id: string }) => wallet.id)).toEqual(["tracked"]);
  expect(last.selectedWalletId).toBe("tracked");
});

test("an index-0 wallet whose address another wallet keeps as its first address: the review says the address stays, and the other wallet keeps it", async () => {
  const phrase = Mnemonic.generate();
  const first = keyOf(phrase, 0);
  loadWallets([{ id: "main", name: "Main", kind: "phrase", ...first, index: 0, createdAt }, { id: "main-1", name: "Main 1", kind: "phrase", ...keyOf(phrase, 1), index: 1, firstAddress: first.address, createdAt }]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Main");
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  expect(await screen.findByText(REVIEW_PHRASE)).toBeTruthy();
  expect(screen.getByText("Its address stays in this profile: 1 other wallet from the same recovery phrase keeps it as its first address.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  fireEvent.click(await deleteButton());
  await screen.findByText("Wallet deleted.");
  expect(mocks.save.mock.calls.at(-1)![0].userProfiles[0].wallets).toEqual([expect.objectContaining({ id: "main-1", firstAddress: first.address })]);
});

/** Loads Main, a phrase wallet with a kept vote selection, and Tracked; the check of that selection fails, so its warning names no wallet. */
async function loadFailingVoteCheck() {
  const [held, tracked] = recordedAddresses();
  const validators = [...(await loadWalletData(net, [])).validators];
  const selection = choose(net, VoteSnapshot.fromValidators(net.chain, net.height, validators), held, "diversity", 20, 0);
  votes.readSnapshot.mockRejectedValue(new NodeUnavailable("no relay answered"));
  loadWallets([{ id: "held", name: "Main", kind: "phrase", address: held, index: 0, createdAt, selection: keepSelection(selection) }, { id: "tracked", name: "Tracked", kind: "watch", address: tracked, createdAt }]);
}

test("while a keystore removal waits the deletion cannot be left: the sidebar and top bar are inert, and navigation, Add wallet, Switch profile and the vote warning do nothing", async () => {
  await loadFailingVoteCheck();
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  const finish = holdKeystoreRemovals();
  await openWalletPage("Tracked");
  await screen.findByRole("button", { name: "Open Voting" });
  await deleteFromPage();
  await removalStarted();
  expect(document.querySelector("#wallet-navigation")?.hasAttribute("inert")).toBe(true);
  expect(document.querySelector(".topbar")?.hasAttribute("inert")).toBe(true);
  // jsdom does not enforce inert: each control is pressed, and each leaves the deletion on screen.
  fireEvent.click(screen.getByRole("button", { name: "Open Voting" }));
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Overview" }));
  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(within(document.querySelector<HTMLElement>(".wallet-popover")!).getByRole("button", { name: /Add wallet/ }));
  if (!document.querySelector(".wallet-popover")) fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(within(document.querySelector<HTMLElement>(".wallet-popover")!).getByRole("button", { name: /Switch profile/ }));
  expect(screen.getByRole("heading", { name: "Delete this wallet", level: 1 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Track an address/ })).toBeNull();
  finish();
  expect(await screen.findByText("Wallet deleted.")).toBeTruthy();
  expect(screen.getByText("Test profile", { selector: ".breadcrumb span" })).toBeTruthy();
  expect(document.querySelector(".topbar")?.hasAttribute("inert")).toBe(false);
});

test("the auto-lock period passing while a keystore removal waits leaves the deletion and its outcome on screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    loadWallets(heldAndTracked());
    mocks.open.mockReturnValue(new Promise(() => {}));
    const finish = holdKeystoreRemovals();
    await openWalletPage("Tracked");
    openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
    window.dispatchEvent(new Event("pointerdown"));
    await deleteFromPage();
    await removalStarted();
    await vi.advanceTimersByTimeAsync(lockMs(5) + 1000);
    expect(screen.getByRole("button", { name: "Deleting…" })).toBeTruthy();
    expect(screen.queryByText("Wallet keys locked after inactivity")).toBeNull();
    finish();
    expect(await screen.findByText("Wallet deleted.")).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

/** A flow beside the app that asks the inactivity lock to keep or close its screen (onLock.ts). */
function Asking({ ask }: { ask: "keep" | "close" | null }) {
  useOnLock(ask);
  return null;
}

test.each(["keep", "close"] as const)("a deletion is refused while a flow asks the lock to %s its screen, when it opens and when it starts", async ask => {
  mocks.open.mockReturnValue(new Promise(() => {}));
  const { rerender } = render(<><App /><Asking ask={ask} /></>);
  await showWalletPage("Watched");
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  expect(await screen.findByText(REFUSE)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Delete this wallet", level: 1 })).toBeNull();
  // Opened while nothing asks, and asked once the flow is open: the deletion itself refuses.
  rerender(<><App /><Asking ask={null} /></>);
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  rerender(<><App /><Asking ask={ask} /></>);
  fireEvent.click(await deleteButton());
  expect((await screen.findByRole("alert")).textContent).toBe(REFUSE);
  expect(stores.remove).not.toHaveBeenCalled();
  expect(mocks.save.mock.calls.some(([state]) => state.userProfiles[0].wallets.length === 0)).toBe(false);
});

test("a deleted wallet leaves the read data at once: Overview's picker no longer lists it before the next read", async () => {
  loadWallets(heldAndTracked());
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByText(/^Read at block/);
  const picker = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /^Showing All wallets/ }));
    return within(screen.getByRole("group", { name: "Wallets" })).getAllByRole("button").map(button => button.querySelector("strong")?.textContent);
  };
  expect(await picker()).toEqual(["All wallets", "Main", "Tracked"]);
  // Every later read waits, so only the deletion itself changes what the pages show.
  vi.spyOn(net, "refresh").mockReturnValue(new Promise(() => {}));
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Overview" }));
  expect(await picker()).toEqual(["All wallets", "Tracked"]);
});

test("a Pin of a new identity pressed while a keystore removal waits is dropped, and the old identity stays pinned", async () => {
  const pinned = "00".repeat(32);
  const [address] = recordedAddresses();
  loadWallets([{ id: "wallet", name: "Watched", kind: "watch", address, createdAt }], [], { ...defaultNetwork, nethash: pinned });
  mocks.open.mockRejectedValue(new NetworkMismatch(`another network: network hash ${net.chain.nethash}, expected ${pinned}`, { reason: "nethash", expected: pinned, actual: net.chain.nethash }));
  const finish = holdKeystoreRemovals();
  await openWalletPage("Watched");
  await screen.findByRole("button", { name: "Review the new identity" });
  await deleteFromPage();
  await removalStarted();
  fireEvent.click(screen.getByRole("button", { name: "Review the new identity" }));
  fireEvent.click(await screen.findByRole("button", { name: "Pin the new identity" }));
  // Pin's Retry reconnects, and the node is refused again.
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
  finish();
  await screen.findByText("Wallet deleted.");
  expect(mocks.save.mock.calls.length).toBeGreaterThan(0);
  expect(mocks.save.mock.calls.filter(([state]) => state.userProfiles[0].network.nethash !== pinned)).toEqual([]);
  expect(await screen.findByRole("button", { name: "Review the new identity" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pin the new identity" })).toBeNull();
});

test("a contact with the deleted wallet's address stays in every later save", async () => {
  const [address] = recordedAddresses();
  const contact = { id: "friend", name: "Friend", address, note: "" };
  loadWallets([{ id: "wallet", name: "Watched", kind: "watch", address, createdAt }], [contact]);
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Watched");
  const saves = mocks.save.mock.calls.length;
  await deleteFromPage();
  await screen.findByText("Wallet deleted.");
  const later = mocks.save.mock.calls.slice(saves).map(([state]) => state.userProfiles[0]);
  expect(later.length).toBeGreaterThan(0);
  for (const profile of later) expect(profile.contacts).toEqual([contact]);
  expect(later.at(-1).wallets).toEqual([]);
});

test("the confirmation of a phrase wallet whose words this device can show offers Show recovery phrase, which opens its reveal", async () => {
  const [held, other] = recordedAddresses();
  loadWallets([{ id: "main", name: "Main", kind: "phrase", address: held, index: 0, createdAt }, { id: "spare", name: "Spare", kind: "phrase", address: other, index: 0, createdAt }]);
  stores.load.mockImplementation(async (_profile: string, walletId: string) => walletId === "main" ? "keystore text" : null);
  persist.on = true;
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Spare");
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  await screen.findByText("Delete Spare now? This cannot be undone.");
  await vi.waitFor(() => expect(stores.load).toHaveBeenCalledWith("profile", "spare"));
  expect(screen.queryByRole("button", { name: "Show recovery phrase" })).toBeNull();
  fireEvent.click(flowCancel());
  fireEvent.click((await screen.findByText("Main", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  expect(await screen.findByText("Not sure you wrote it down? Cancel, then show its words with its password from the wallet's page or its line in Settings.")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Show recovery phrase" }));
  expect(await screen.findByLabelText(/^Password of Main/)).toBeTruthy();
  expect(stores.remove).not.toHaveBeenCalled();
});

test("once Delete this wallet removed the keystore but could not save the wallet list, its confirmation no longer offers Show recovery phrase", async () => {
  const [held, other] = recordedAddresses();
  loadWallets([{ id: "main", name: "Main", kind: "phrase", address: held, index: 0, createdAt }, { id: "spare", name: "Spare", kind: "phrase", address: other, index: 0, createdAt }]);
  // A keystore reads as the desktop's does: until it is removed.
  const removed = new Set<string>();
  stores.load.mockImplementation(async (_profile: string, walletId: string) => removed.has(walletId) ? null : "keystore text");
  stores.remove.mockImplementation(async (_profile: string, walletId: string) => { removed.add(walletId); });
  persist.on = true;
  // The save without Main fails; the desktop's metadata command rejects with a plain string.
  mocks.save.mockImplementation(async state => {
    if (!state.userProfiles[0].wallets.some((wallet: { id: string }) => wallet.id === "main")) throw "Could not save wallet metadata: Access is denied. (os error 5)";
  });
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Main");
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  await screen.findByRole("button", { name: "Show recovery phrase" });
  fireEvent.click(await deleteButton());
  expect(await screen.findByText(/only its recovery phrase opens it/)).toBeTruthy();
  expect(stores.remove).toHaveBeenCalledExactlyOnceWith("profile", "main");
  expect(screen.queryByRole("button", { name: "Show recovery phrase" })).toBeNull();
  expect(screen.queryByText("Not sure you wrote it down? Cancel, then show its words with its password from the wallet's page or its line in Settings.")).toBeNull();
});

test("Show recovery phrase from a line's Delete wallet returns focus to that line once the reveal closes", async () => {
  const [held, other] = recordedAddresses();
  loadWallets([{ id: "main", name: "Main", kind: "phrase", address: held, index: 0, createdAt }, { id: "spare", name: "Spare", kind: "phrase", address: other, index: 0, createdAt }]);
  stores.load.mockImplementation(async (_profile: string, walletId: string) => walletId === "main" ? "keystore text" : null);
  persist.on = true;
  await openSettings();
  fireEvent.click(within(await screen.findByRole("region", { name: "Wallets" })).getByRole("button", { name: "Delete wallet, Main" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Show recovery phrase" }));
  await screen.findByLabelText(/^Password of Main/);
  fireEvent.click(flowCancel());
  const line = within(await screen.findByRole("region", { name: "Wallets" })).getByRole("heading", { level: 3, name: /^Main/ });
  await vi.waitFor(() => expect(document.activeElement).toBe(line));
  expect(stores.remove).not.toHaveBeenCalled();
});

/** Opens Watched's Delete this wallet up to its danger button, holds a key whose release throws when `fails`, and confirms. */
async function deleteWithHeldKey(fails: boolean) {
  mocks.open.mockReturnValue(new Promise(() => {}));
  await openWalletPage("Watched");
  fireEvent.click(screen.getByRole("button", { name: "Delete this wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  const confirm = await deleteButton();
  const held = openNewWallet(net, "held", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(held, "release");
  if (fails) release.mockImplementation(() => { throw failure; });
  // Fake timers catch the release error that keys.ts throws again on a task of its own.
  vi.useFakeTimers();
  try {
    fireEvent.click(confirm);
    expect(anyOpen()).toBe(false);
    if (fails) expect(() => vi.advanceTimersByTime(0)).toThrow(failure);
    else vi.advanceTimersByTime(0);
  } finally { vi.useRealTimers(); release.mockRestore(); held.release(); }
  await screen.findByText("Wallet deleted.");
  expect(stores.remove.mock.calls).toEqual([["profile", "wallet"]]);
}

test("a key that cannot be released does not stop Delete this wallet, and the holder is told once to restart", async () => {
  await deleteWithHeldKey(true);
  const notices = screen.getAllByText(NOT_RELEASED);
  expect(notices).toHaveLength(1);
  expect(notices[0].closest("[role=alert]")).not.toBeNull();
});

test("Delete this wallet with every key released says nothing about a restart", async () => {
  await deleteWithHeldKey(false);
  expect(screen.queryByText(NOT_RELEASED)).toBeNull();
});

/** Loads Test profile (open) with `wallets`, the first in use, and a contact; and Other profile, with a wallet of its own. */
function loadTwoProfiles(wallets: readonly { readonly id: string; readonly [field: string]: unknown }[]) {
  const [, , third] = recordedAddresses();
  mocks.load.mockResolvedValue({ version: 2, theme: "light", userProfiles: [
    { id: "profile", name: "Test profile", createdAt, network: defaultNetwork, currency: "EUR", hideBalances: false, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts: [{ id: "friend", name: "Friend", address: third, note: "" }] },
    { id: "other", name: "Other profile", createdAt, network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: "kept", wallets: [{ id: "kept", name: "Kept", kind: "watch", address: third, createdAt }], contacts: [] },
  ] });
}
/** Main and Spare, recovery-phrase wallets, then Tracked, a tracked address. */
function threeWallets() {
  const [first, second, third] = recordedAddresses();
  return [{ id: "main", name: "Main", kind: "phrase", address: first, index: 0, createdAt }, { id: "spare", name: "Spare", kind: "phrase", address: second, index: 0, createdAt }, { id: "tracked", name: "Tracked", kind: "watch", address: third, createdAt }];
}
/** The open profile in a saved state. */
const openProfile = (state: { userProfiles: { id: string; wallets: { id: string }[]; [field: string]: unknown }[] }) => state.userProfiles.find(profile => profile.id === "profile")!;
/** From Settings: Delete all wallets, Continue, the typed word and the danger button. */
async function deleteAllFromSettings() {
  fireEvent.click(localData().getByRole("button", { name: "Delete all wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  fireEvent.change(await screen.findByLabelText("Type DELETE ALL to confirm"), { target: { value: "DELETE ALL" } });
  fireEvent.click((await screen.findAllByRole("button", { name: "Delete all wallets" })).find(button => button.classList.contains("button-danger"))!);
}

test("Delete all wallets is disabled in a profile without wallets", async () => {
  loadWallets([]);
  await openSettings();
  expect(localData().getByRole<HTMLButtonElement>("button", { name: "Delete all wallets" }).disabled).toBe(true);
});

test("Delete all wallets deletes each wallet of the open profile, one keystore and one save at a time, then its keystore folder, and nothing of another profile", async () => {
  loadTwoProfiles(threeWallets());
  await openSettings();
  const before = mocks.save.mock.calls.length;
  await deleteAllFromSettings();
  expect(await screen.findByRole("heading", { name: "All wallets deleted." })).toBeTruthy();
  expect(screen.getByText("Test profile has no wallets now. Create or import one whenever you are ready.")).toBeTruthy();
  expect(stores.remove.mock.calls).toEqual([["profile", "main"], ["profile", "spare"], ["profile", "tracked"]]);
  expect(stores.removeAll).not.toHaveBeenCalled();
  expect(stores.removeProfile.mock.calls).toEqual([["profile"]]);
  // One save after each keystore, without that wallet, before the next keystore goes.
  const saves = mocks.save.mock.calls.slice(before);
  const order = mocks.save.mock.invocationCallOrder.slice(before);
  const listed = saves.map(([state]) => openProfile(state).wallets.map(wallet => wallet.id).join(","));
  for (const [at, left] of [["spare,tracked", 0], ["tracked", 1], ["", 2]] as const) {
    const save = listed.indexOf(at);
    expect(save, at).toBeGreaterThanOrEqual(0);
    expect(stores.remove.mock.invocationCallOrder[left]).toBeLessThan(order[save]);
    if (left < 2) expect(order[save]).toBeLessThan(stores.remove.mock.invocationCallOrder[left + 1]);
  }
  expect(stores.removeProfile.mock.invocationCallOrder[0]).toBeGreaterThan(order[listed.indexOf("")]);
  // The other profile, and everything of the open one but its wallets, stay.
  const last = mocks.save.mock.calls.at(-1)![0];
  expect(last.theme).toBe("light");
  expect(last.userProfiles[1]).toEqual(expect.objectContaining({ id: "other", wallets: [expect.objectContaining({ id: "kept" })], selectedWalletId: "kept" }));
  expect(openProfile(last)).toEqual(expect.objectContaining({ name: "Test profile", currency: "EUR", hideBalances: false, network: defaultNetwork, selectedWalletId: null, wallets: [], contacts: [expect.objectContaining({ id: "friend" })] }));
  for (const [state] of saves) expect(state.userProfiles[1].wallets).toEqual([expect.objectContaining({ id: "kept" })]);
  // Done returns to Settings, with focus on the Local data panel.
  fireEvent.click(screen.getByRole("button", { name: /Done/ }));
  const heading = await screen.findByRole("heading", { name: "Local data" });
  expect(document.activeElement).toBe(heading);
  expect(screen.queryByRole("region", { name: "Wallets" })).toBeNull();
});

test("every save during Delete all wallets lists at most one wallet whose keystore went, and none lists a wallet again once a save left it out", async () => {
  loadTwoProfiles(threeWallets());
  const seen: { listed: string[]; removed: string[] }[] = [];
  mocks.save.mockImplementation(async state => { seen.push({ listed: openProfile(state).wallets.map(wallet => wallet.id), removed: stores.remove.mock.calls.map(([, id]) => id) }); });
  await openSettings();
  await deleteAllFromSettings();
  await screen.findByRole("heading", { name: "All wallets deleted." });
  for (const save of seen) expect(save.listed.filter(id => save.removed.includes(id)).length).toBeLessThanOrEqual(1);
  for (const id of ["main", "spare", "tracked"]) {
    const gone = seen.findIndex(save => !save.listed.includes(id));
    expect(gone, id).toBeGreaterThanOrEqual(0);
    expect(seen.slice(gone).filter(save => save.listed.includes(id)), id).toEqual([]);
  }
});

test("a save that fails on the second of three wallets names it as opening only with its phrase, keeps the third, and Try again finishes", async () => {
  loadTwoProfiles(threeWallets());
  let failed = false;
  mocks.save.mockImplementation(async state => {
    const listed = openProfile(state).wallets.map(wallet => wallet.id);
    // The desktop's metadata command rejects with its error text as a plain string, as Tauri does.
    if (!failed && listed.join(",") === "tracked") { failed = true; throw "Could not save wallet metadata: Access is denied. (os error 5)"; }
  });
  await openSettings();
  await deleteAllFromSettings();
  expect(await screen.findByRole("heading", { name: "Some wallets were not deleted." })).toBeTruthy();
  const result = within(screen.getByRole("status"));
  const listUnder = (text: string) => [...result.getByText(text).nextElementSibling!.querySelectorAll("dt")].map(name => name.textContent);
  expect(listUnder("These wallets were deleted:")).toEqual(["Main"]);
  expect(listUnder("Still listed, but any keystore it had is deleted: only its recovery phrase opens it now. Try again to finish.")).toEqual(["Spare"]);
  expect(listUnder("These wallets are unchanged, with any keystore they had:")).toEqual(["Tracked"]);
  expect(result.getByRole("alert").textContent).toBe("Your changes could not be saved.");
  expect(stores.remove.mock.calls).toEqual([["profile", "main"], ["profile", "spare"]]);
  const before = mocks.save.mock.calls.length;
  fireEvent.click(result.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "All wallets deleted." })).toBeTruthy();
  expect(screen.getByText("Test profile has no wallets now. Create or import one whenever you are ready.")).toBeTruthy();
  expect(stores.remove.mock.calls.slice(2)).toEqual([["profile", "spare"], ["profile", "tracked"]]);
  const last = mocks.save.mock.calls.map(([state]) => openProfile(state).wallets.length).lastIndexOf(0);
  expect(mocks.save.mock.calls.slice(Math.max(before, last)).filter(([state]) => openProfile(state).wallets.length > 0)).toEqual([]);
});

test("a keystore that cannot be removed stops Delete all wallets there: those before it are deleted and saved, the rest keep keystore and wallet", async () => {
  loadTwoProfiles(threeWallets());
  stores.remove.mockImplementation(async (_profile: string, id: string) => { if (id === "spare") throw new Error("The keystore file is in use."); });
  await openSettings();
  await deleteAllFromSettings();
  expect(await screen.findByRole("heading", { name: "Some wallets were not deleted." })).toBeTruthy();
  const result = within(screen.getByRole("status"));
  expect(result.getByRole("alert").textContent).toBe("The keystore file is in use.");
  expect([...result.getByText("These wallets are unchanged, with any keystore they had:").nextElementSibling!.querySelectorAll("dt")].map(name => name.textContent)).toEqual(["Spare", "Tracked"]);
  expect(openProfile(mocks.save.mock.calls.at(-1)![0]).wallets.map(wallet => wallet.id)).toEqual(["spare", "tracked"]);
  expect(stores.removeProfile).not.toHaveBeenCalled();
});

test("a keystore folder that cannot be removed after every wallet went is said, with nothing undone", async () => {
  loadTwoProfiles(threeWallets());
  stores.removeProfile.mockRejectedValue(new Error("The folder is in use."));
  await openSettings();
  await deleteAllFromSettings();
  expect(await screen.findByText("Every wallet was deleted, but a leftover file in this profile's keystore folder could not be removed: The folder is in use. Clear all data or removing the profile removes it.")).toBeTruthy();
  expect(openProfile(mocks.save.mock.calls.at(-1)![0]).wallets).toEqual([]);
});

test("Cancel on Delete all wallets deletes nothing and returns focus to Local data", async () => {
  loadTwoProfiles(threeWallets());
  await openSettings();
  fireEvent.click(localData().getByRole("button", { name: "Delete all wallets" }));
  fireEvent.click(await screen.findByRole("button", { name: /Continue/ }));
  await screen.findByLabelText("Type DELETE ALL to confirm");
  fireEvent.click(flowCancel());
  expect(document.activeElement).toBe(await screen.findByRole("heading", { name: "Local data" }));
  expect(stores.remove).not.toHaveBeenCalled();
});

test("after Delete all wallets the profile, now without wallets, is not reminded to add one", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0));
  try {
    window.localStorage.clear();
    loadTwoProfiles(threeWallets());
    await openSettings();
    await deleteAllFromSettings();
    await screen.findByRole("heading", { name: "All wallets deleted." });
    fireEvent.click(screen.getByRole("button", { name: /Done/ }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally { vi.useRealTimers(); }
});
