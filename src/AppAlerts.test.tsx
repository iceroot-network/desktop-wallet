// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import type { Alert, AlertReader, IdentityGate, ReadFailure } from "./alerts";
import { lockMs } from "./autoLock";
import { lockAll } from "./keys";
import { holdKey } from "./test/openKey";
import { identityChecked, identitySettled } from "./lifecycle";
import { defaultNetwork } from "./network";
import type { UserProfile, WalletReference } from "./storage";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";
import { declared, loadSheet } from "./test/stylesheets";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// The app's wallet alerts, as App.test.tsx drives the app: the network is the recorded devnet, the
// vaults and the keystores are stubs. The alert reader is replaced, so each test delivers
// alerts and failures itself, and the identity checks it is given are spied on.
const readers = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./alerts", async original => ({ ...await original<typeof import("./alerts")>(), createAlertReader: readers.create }));
vi.mock("./lifecycle", async original => {
  const actual = await original<typeof import("./lifecycle")>();
  return { ...actual, identityChecked: vi.fn(actual.identityChecked), identitySettled: vi.fn(actual.identitySettled) };
});
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false }));

let net: Network;
beforeEach(async () => {
  testVault.reset();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
  readers.create.mockImplementation((): AlertReader => ({ update: vi.fn(), stop: vi.fn() }));
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });

/** Loads one profile with `wallets`, the first one in use. */
function loadProfile(wallets: WalletReference[], hideBalances = false) {
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts: [] }] });
}
function tracked(): WalletReference {
  const [address] = recordedAddresses();
  return { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
}
/** Opens the test profile, waits for its connection and opens the Notifications page. */
async function openNotifications() {
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  await screen.findByRole("heading", { name: "Notifications", level: 1 });
}
const lastSaved = (): UserProfile => testVault.lastSavedProfile()!;

test("outside dev mode the sidebar opens Notifications, enabled", async () => {
  loadProfile([tracked()]);
  render(<App />);
  await unlockFromChooser("Test profile");
  const item = await screen.findByRole("button", { name: "Notifications" });
  expect(item.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(item);
  expect(await screen.findByRole("heading", { name: "Notifications", level: 1 })).toBeTruthy();
  expect(screen.getByText("Alerts for transfers of your wallets and the wallets you track.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Notifications" }).getAttribute("aria-current")).toBe("page");
});

test("a rule saved from a wallet's row is kept on that wallet alone, and Turn off alerts removes it", async () => {
  const [, address] = recordedAddresses();
  // Another wallet with a rule of its own, which neither change may touch.
  const other: WalletReference = { id: "other", name: "Other", kind: "watch", address, createdAt: "2026-01-01", alerts: { direction: "outgoing", maxUnits: "500" } };
  loadProfile([tracked(), other]);
  await openNotifications();
  const before = lastSaved();
  const row = within(screen.getByText("Watched", { selector: ".notification-wallet strong" }).closest("li")!);
  fireEvent.click(row.getByRole("button", { name: "Set alerts, Watched" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await row.findByText("Both · at least 1 ROOT");
  const rule = { direction: "both", minUnits: "1000000000000000000" };
  expect(lastSaved()).toEqual({ ...before, wallets: [{ ...before.wallets[0], alerts: rule }, before.wallets[1]] });
  expect(lastSaved().wallets[1]).toStrictEqual(other);
  // The connection's reader is given each change with the next wallet read.
  await vi.waitFor(() => expect(newestReader().reader.update).toHaveBeenLastCalledWith(expect.anything(), [{ id: "wallet", address: tracked().address, rule }, { id: "other", address, rule: other.alerts }]));

  fireEvent.click(row.getByRole("button", { name: "Edit alerts, Watched" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off alerts" }));
  await row.findByText("No alerts");
  expect(lastSaved()).toEqual(before);
  expect(Object.hasOwn(lastSaved().wallets[0], "alerts")).toBe(false);
  expect(lastSaved().wallets[1]).toStrictEqual(other);
  await vi.waitFor(() => expect(newestReader().reader.update).toHaveBeenLastCalledWith(expect.anything(), [{ id: "other", address, rule: other.alerts }]));
});

/** The page heading's own buttons. */
const heading = () => within(document.querySelector<HTMLElement>(".page-heading")!);
const RULE = { direction: "both", minUnits: "1000000000000000000" } as const;

test("the page heading offers to track a wallet once a rule exists and the profile is connected", async () => {
  loadProfile([tracked()]);
  await openNotifications();
  expect(heading().queryByRole("button", { name: "Track a wallet" })).toBeNull();
  cleanup();
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  expect(heading().getByRole("button", { name: "Track a wallet" })).toBeTruthy();
  cleanup();
  mocks.open.mockRejectedValue(new Error("no relay answered"));
  render(<App />);
  await unlockFromChooser("Test profile");
  fireEvent.click(await screen.findByRole("button", { name: "Notifications" }));
  await screen.findByRole("heading", { name: "Notifications", level: 1 });
  expect(heading().queryByRole("button", { name: "Track a wallet" })).toBeNull();
});

test("tracking from the page saves the wallet with its rule, keeps the wallet in use and says so", async () => {
  const [, address] = recordedAddresses();
  loadProfile([tracked()]);
  await openNotifications();
  fireEvent.click(screen.getByRole("button", { name: "Track a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await vi.waitFor(() => expect(document.querySelector(".toast")?.textContent).toBe("Tracking Savings. Alerts are on."));
  const profile = lastSaved();
  expect(profile.wallets).toEqual([tracked(), { id: expect.any(String), name: "Savings", kind: "watch", address, createdAt: expect.any(String), alerts: RULE }]);
  expect(profile.selectedWalletId).toBe("wallet");
  expect(screen.getByText("Both · at least 1 ROOT")).toBeTruthy();
  // The connection's reader follows the tracked wallet from the next wallet read on.
  await vi.waitFor(() => expect(newestReader().reader.update).toHaveBeenLastCalledWith(expect.anything(), [{ id: profile.wallets[1].id, address, rule: RULE }]));
});

test("a tracked address added from Wallets still becomes the wallet in use", async () => {
  const [, address] = recordedAddresses();
  loadProfile([tracked()]);
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click(heading().getByRole("button", { name: "Add wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Track an address/ }));
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Address saved.");
  const profile = lastSaved();
  expect(profile.wallets[1]).toMatchObject({ name: "Savings", kind: "watch", address });
  expect(profile.selectedWalletId).toBe(profile.wallets[1].id);
});

type Handlers = { readonly onAlerts: (alerts: readonly Alert[]) => void; readonly onError: (failure: ReadFailure | null) => void };
/** The newest reader the app created: its history read, its identity gate, its handlers and itself. */
function newestReader() {
  expect(readers.create).toHaveBeenCalled();
  const [read, gate, handlers] = readers.create.mock.calls.at(-1) as [(address: string, page: number) => Promise<{ readonly records: readonly unknown[] }>, IdentityGate, Handlers];
  return { read, gate, handlers, reader: readers.create.mock.results.at(-1)!.value as { update: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> } };
}
const SENDER = "dSenderOfTheTransferWithNoSavedName";
/** An alert of the tracked wallet, `n` telling it apart. */
function incoming(n: number): Alert {
  const [address] = recordedAddresses();
  return { key: `t${n}:wallet`, walletId: "wallet", direction: "incoming", units: BigInt(n) * 10n ** 18n, from: SENDER, to: [address] };
}
const words = (n: number) => `${n} ROOT from ${SENDER} to Watched ${recordedAddresses()[0]}`;
const toast = () => document.querySelector(".toast")?.textContent;
/** The words of each listed alert, without the network label that follows them. */
const entries = () => Array.from(document.querySelectorAll(".alert-list li"), item => Array.from(item.children).filter(child => !child.classList.contains("alert-network")).map(child => child.textContent).join(""));
const networks = () => Array.from(document.querySelectorAll(".alert-list .alert-network"), item => item.textContent);

test("new alerts show in the list, newest first, and in the toast; the list keeps the newest 100 and empties on a profile switch", async () => {
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  act(() => newestReader().handlers.onAlerts([incoming(1)]));
  expect(toast()).toBe(`Received: ${words(1)}`);
  expect(entries()).toEqual([`Received${words(1)}`]);
  // The alert names the chain it was raised on, alongside alerts on the active chain.
  expect(networks()).toEqual([expect.stringMatching(/\S/)]);
  act(() => newestReader().handlers.onAlerts([incoming(2), incoming(3)]));
  expect(toast()).toBe("2 new alerts. See Notifications.");
  expect(entries()).toEqual([`Received${words(3)}`, `Received${words(2)}`, `Received${words(1)}`]);
  act(() => newestReader().handlers.onAlerts(Array.from({ length: 101 }, (_, at) => incoming(at + 4))));
  expect(entries()).toHaveLength(100);
  expect(entries()[0]).toBe(`Received${words(104)}`);
  // An alert of a wallet the profile no longer holds is not shown.
  act(() => newestReader().handlers.onAlerts([{ ...incoming(200), walletId: "gone" }]));
  expect(entries()[0]).toBe(`Received${words(104)}`);

  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  expect(await screen.findByText("New alerts for this network appear here.")).toBeTruthy();
  expect(entries()).toEqual([]);
});

test("an alert read under a rule since narrowed or turned off is not shown, nor that wallet's read error once its rule is off", async () => {
  const [, address] = recordedAddresses();
  loadProfile([{ ...tracked(), alerts: RULE }, { id: "second", name: "Second", kind: "watch", address, createdAt: "2026-01-01", alerts: RULE }]);
  await openNotifications();
  const ofSecond = (n: number): Alert => ({ ...incoming(n), key: `t${n}:second`, walletId: "second", to: [address] });
  const row = (name: string) => within(screen.getByText(name, { selector: ".notification-wallet strong" }).closest("li")!);
  // Watched's minimum goes from 1 to 5 ROOT while its read is under way: 1 ROOT no longer counts, 6 ROOT does.
  fireEvent.click(row("Watched").getByRole("button", { name: "Edit alerts, Watched" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await row("Watched").findByText("Both · at least 5 ROOT");
  act(() => newestReader().handlers.onAlerts([incoming(1), incoming(6)]));
  expect(entries()).toEqual([`Received${words(6)}`]);
  expect(toast()).toBe(`Received: ${words(6)}`);
  // Watched's alerts are turned off: nothing of it shows, while Second's alert does.
  fireEvent.click(row("Watched").getByRole("button", { name: "Edit alerts, Watched" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off alerts" }));
  await row("Watched").findByText("No alerts");
  const second = `8 ROOT from ${SENDER} to Second ${address}`;
  act(() => newestReader().handlers.onAlerts([incoming(7), ofSecond(8)]));
  expect(entries()).toEqual([`Received${second}`, `Received${words(6)}`]);
  expect(toast()).toBe(`Received: ${second}`);
  act(() => newestReader().handlers.onError({ message: "The network is unavailable. Try again in a moment.", walletId: "wallet" }));
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => newestReader().handlers.onError({ message: "The network is unavailable. Try again in a moment.", walletId: "second" }));
  expect(screen.getByRole("alert").textContent).toBe("The network is unavailable. Try again in a moment. (Second)");
});

test("in privacy mode the list and the toast hold no amount and no address, also for an alert listed or showing before", async () => {
  const hidden = "Received: Watched. Open IceRoot for the details.";
  loadProfile([{ ...tracked(), alerts: RULE }], true);
  await openNotifications();
  act(() => newestReader().handlers.onAlerts([incoming(1)]));
  expect(toast()).toBe(hidden);
  expect(entries()).toEqual(["ReceivedWatched. Open IceRoot for the details."]);
  // A toast that arrived in privacy mode stays masked when privacy mode is turned off.
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("switch", { name: "Privacy mode" }));
  await vi.waitFor(() => expect(screen.getByRole("switch", { name: "Privacy mode" }).getAttribute("aria-checked")).toBe("false"));
  expect(toast()).toBe(hidden);
  cleanup();
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  act(() => newestReader().handlers.onAlerts([incoming(1)]));
  expect(entries()).toEqual([`Received${words(1)}`]);
  expect(toast()).toBe(`Received: ${words(1)}`);
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("switch", { name: "Privacy mode" }));
  // The toast already showing is masked as soon as privacy mode is on.
  await vi.waitFor(() => expect(screen.getByRole("switch", { name: "Privacy mode" }).getAttribute("aria-checked")).toBe("true"));
  expect(toast()).toBe(hidden);
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  await screen.findByRole("heading", { name: "Notifications", level: 1 });
  expect(entries()).toEqual(["ReceivedWatched. Open IceRoot for the details."]);
});

test("inactivity locks the profile vault, stops the alert reader, and reveals no alert details on the lock screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.setItem("iceroot.wallet.preview.lock-minutes", "1");
  try {
    loadProfile([{ ...tracked(), alerts: RULE }]);
    await openNotifications();
    const activeReader = newestReader();
    holdKey("wallet");
    window.dispatchEvent(new Event("pointerdown"));
    await act(() => vi.advanceTimersByTimeAsync(lockMs(1) + 1000));
    expect(await screen.findByRole("button", { name: "Unlock profile" })).toBeTruthy();
    expect(screen.getByText("Profile locked after inactivity.")).toBeTruthy();
    expect(activeReader.reader.stop).toHaveBeenCalled();
    // An alert arriving after the profile locked shows nothing on the unlock screen.
    act(() => activeReader.handlers.onAlerts([incoming(1)]));
    expect(document.body.textContent).not.toContain(SENDER);
  } finally { lockAll(); vi.useRealTimers(); }
});

test("a failed history read shows its line on the Notifications page only, until the reader clears it", async () => {
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  const line = "The network is unavailable. Try again in a moment. (Watched)";
  act(() => newestReader().handlers.onError({ message: "The network is unavailable. Try again in a moment.", walletId: "wallet" }));
  expect(screen.getByRole("alert").textContent).toBe(line);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Overview" }));
  await screen.findByRole("heading", { name: "Overview", level: 1 });
  expect(screen.queryByText(line)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  expect(await screen.findByText(line)).toBeTruthy();
  act(() => newestReader().handlers.onError(null));
  expect(screen.queryByText(line)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // The failure of a wallet the profile no longer holds, before the reader's next update drops it.
  act(() => newestReader().handlers.onError({ message: "The network is unavailable. Try again in a moment.", walletId: "gone" }));
  expect(screen.getByRole("heading", { name: "Notifications", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the reader reads history through the connection, is gated on its identity checks, and a new connection gets a new reader", async () => {
  const [address] = recordedAddresses();
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  const first = newestReader();
  await vi.waitFor(() => expect(first.reader.update).toHaveBeenCalledWith(expect.objectContaining({ wallets: [expect.objectContaining({ ref: expect.objectContaining({ id: "wallet" }) })] }), [{ id: "wallet", address, rule: RULE }]));
  expect((await first.read(recordedHistories()[0], 1)).records).toHaveLength(2);
  vi.mocked(identityChecked).mockClear();
  vi.mocked(identitySettled).mockClear();
  expect(first.gate.checked()).toBe(true);
  await first.gate.settled();
  expect(vi.mocked(identityChecked).mock.calls.at(-1)?.[0]).toBe(net);
  expect(vi.mocked(identitySettled).mock.calls.at(-1)?.[0]).toBe(net);

  fireEvent.click(screen.getByRole("button", { name: "Open profile and wallets" }));
  fireEvent.click(screen.getByRole("button", { name: /Switch profile/ }));
  await screen.findByText("Test profile");
  expect(first.reader.stop).toHaveBeenCalled();
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  expect(readers.create.mock.calls.length).toBeGreaterThan(1);
  expect(newestReader().reader).not.toBe(first.reader);
});

test("the toast wraps a long alert instead of overflowing", async () => {
  loadProfile([{ ...tracked(), alerts: RULE }]);
  await openNotifications();
  act(() => newestReader().handlers.onAlerts([incoming(1)]));
  expect(declared(loadSheet("styles.css"), document.querySelector(".toast")!, "overflow-wrap")).toContain("anywhere");
});

test("deleting a wallet takes its listed alerts off the Notifications page at once, and its review says its alerts stop", async () => {
  const [, address] = recordedAddresses();
  loadProfile([{ ...tracked(), alerts: RULE }, { id: "second", name: "Second", kind: "watch", address, createdAt: "2026-01-01", alerts: RULE }]);
  await openNotifications();
  const second = `8 ROOT from ${SENDER} to Second ${address}`;
  act(() => newestReader().handlers.onAlerts([incoming(1), { ...incoming(8), key: "t8:second", walletId: "second", to: [address] }]));
  expect(entries()).toEqual([`Received${second}`, `Received${words(1)}`]);

  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click((await screen.findByText("Watched", { selector: ".wallet-card strong" })).closest("button")!);
  fireEvent.click(await screen.findByRole("button", { name: "Delete this wallet" }));
  expect(await screen.findByText("Its alerts stop, and its notification settings are deleted with it.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Continue/ }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Delete this wallet" })).find(button => button.classList.contains("button-danger"))!);
  fireEvent.click(await screen.findByRole("button", { name: /Done/ }));
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  await screen.findByRole("heading", { name: "Notifications", level: 1 });
  expect(entries()).toEqual([`Received${second}`]);
});
