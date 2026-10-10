// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "@iceroot-network/sdk";
import App from "./App";
import { defaultNetwork } from "./network";
import { markReminded } from "./NoWallet";
import type { AppState, WalletReference } from "./storage";
import { recordedAddresses, recordedNetwork } from "./test/replay";

// The app's wallet alerts, as App.test.tsx drives the app: the network is the recorded devnet, the
// state file and the keystores are stubs.
const mocks = vi.hoisted(() => ({ open: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./storage", async original => ({ ...await original<typeof import("./storage")>(), loadAppState: mocks.load, saveAppState: mocks.save }));
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false }));

let net: Network;
beforeEach(async () => {
  markReminded();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  mocks.save.mockResolvedValue(undefined);
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });

/** Loads one profile with `wallets`, the first one in use. */
function loadProfile(wallets: WalletReference[], hideBalances = false) {
  mocks.load.mockResolvedValue({ version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts: [] }] });
}
function tracked(): WalletReference {
  const [address] = recordedAddresses();
  return { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
}
/** Opens the test profile, waits for its connection and opens the Notifications page. */
async function openNotifications() {
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  await screen.findByRole("heading", { name: "Notifications", level: 1 });
}
const lastSaved = (): AppState => mocks.save.mock.calls.at(-1)![0];

test("outside dev mode the sidebar opens Notifications, enabled", async () => {
  loadProfile([tracked()]);
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  const item = await screen.findByRole("button", { name: "Notifications" });
  expect(item.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(item);
  expect(await screen.findByRole("heading", { name: "Notifications", level: 1 })).toBeTruthy();
  expect(screen.getByText("Alerts for transfers of your wallets and the wallets you track.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Notifications" }).getAttribute("aria-current")).toBe("page");
});

test("a rule saved from a wallet's row is kept on that wallet alone, and Turn off alerts removes it", async () => {
  loadProfile([tracked()]);
  await openNotifications();
  const before = lastSaved();
  fireEvent.click(screen.getByRole("button", { name: "Set alerts" }));
  fireEvent.change(screen.getByLabelText("Minimum"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await screen.findByText("Both · at least 1 dRT");
  const rule = { direction: "both", minUnits: "100000000" };
  const profile = before.userProfiles[0];
  expect(lastSaved()).toEqual({ ...before, userProfiles: [{ ...profile, wallets: [{ ...profile.wallets[0], alerts: rule }] }] });

  fireEvent.click(screen.getByRole("button", { name: "Edit alerts" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off alerts" }));
  await screen.findByText("No alerts");
  expect(lastSaved()).toEqual(before);
  expect(Object.hasOwn(lastSaved().userProfiles[0].wallets[0], "alerts")).toBe(false);
  expect(within(screen.getByRole("main")).queryByRole("heading", { name: "Alerts while this profile is open" })).toBeNull();
});

/** The page heading's own buttons. */
const heading = () => within(document.querySelector<HTMLElement>(".page-heading")!);
const RULE = { direction: "both", minUnits: "100000000" } as const;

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
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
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
  const profile = lastSaved().userProfiles[0];
  expect(profile.wallets).toEqual([tracked(), { id: expect.any(String), name: "Savings", kind: "watch", address, createdAt: expect.any(String), alerts: RULE }]);
  expect(profile.selectedWalletId).toBe("wallet");
  expect(screen.getByText("Both · at least 1 dRT")).toBeTruthy();
});

test("a tracked address added from Wallets still becomes the wallet in use", async () => {
  const [, address] = recordedAddresses();
  loadProfile([tracked()]);
  render(<App />);
  fireEvent.click((await screen.findByText("Test profile")).closest("button")!);
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("button", { name: "Wallets" }));
  fireEvent.click(heading().getByRole("button", { name: "Add wallet" }));
  fireEvent.click(await screen.findByRole("button", { name: /Track an address/ }));
  fireEvent.change(screen.getByLabelText("Wallet name"), { target: { value: "Savings" } });
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: /Save address/ }));
  await screen.findByText("Address saved.");
  const profile = lastSaved().userProfiles[0];
  expect(profile.wallets[1]).toMatchObject({ name: "Savings", kind: "watch", address });
  expect(profile.selectedWalletId).toBe(profile.wallets[1].id);
});
