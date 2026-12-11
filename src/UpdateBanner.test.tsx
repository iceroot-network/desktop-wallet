// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import { openHeartwood } from "./heartwoodNetwork";
import { INDEXER_BASE, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { testVault, unlockFromChooser } from "./test/vaultHarness";

// A desktop app whose system browser cannot be opened and which finds a newer release at startup.
const native = vi.hoisted(() => ({ open: vi.fn(), opened: false }));
vi.mock("./openPage", async original => ({
  ...await original<typeof import("./openPage")>(),
  canOpenPages: () => true,
  openPublicPage: async (page: string) => { native.open(page); return native.opened ? { opened: true } : { opened: false, reason: "No browser is set up." }; },
}));
vi.mock("./updateCheck", async original => ({ ...await original<typeof import("./updateCheck")>(), checkForUpdate: async () => ({ state: "available", version: "9.9.9" }) }));
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
const stores = vi.hoisted(() => ({ save: vi.fn(), load: vi.fn(), remove: vi.fn(), removeProfile: vi.fn(), removeAll: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), saveKeystore: stores.save, loadKeystore: stores.load, removeKeystore: stores.remove, removeProfileKeystores: stores.removeProfile, removeAllKeystores: stores.removeAll, keystoresPersist: () => false, listOrphanKeystores: async () => [] }));

beforeEach(() => {
  testVault.reset();
  native.open.mockClear(); native.opened = false;
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  for (const store of Object.values(stores)) store.mockResolvedValue(undefined);
  stores.load.mockResolvedValue(null);
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function openApp() {
  const { net } = await openHeartwood({ relay: RELAY_BASE, indexer: INDEXER_BASE }, replay().post);
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash, chainId: "27668" });
  testVault.seed({ theme: "dark", userProfiles: [{ id: "profile", name: "Test profile", createdAt: "2026-01-01", network: { kind: "custom", relay: RELAY_BASE, indexer: INDEXER_BASE }, currency: "USD", hideBalances: false, selectedWalletId: null, wallets: [], contacts: [] }] });
  render(<App />);
  await unlockFromChooser(/Test profile/);
  await screen.findByRole("heading", { name: "Overview" });
}

test("the update banner says so, with the address to copy, when the system browser cannot be opened", async () => {
  await openApp();
  const banner = await screen.findByText("IceRoot Wallet v9.9.9 is available.");
  expect(banner).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Download update ↗" }));
  const failure = await screen.findByText("Your browser could not be opened. Download the wallet at https://iceroot.com/downloads.");
  expect(failure.getAttribute("role")).toBe("alert");
  expect(native.open).toHaveBeenCalledWith("downloads");
});

test("a browser that opens leaves no failure on the banner", async () => {
  native.opened = true;
  await openApp();
  await screen.findByText("IceRoot Wallet v9.9.9 is available.");
  fireEvent.click(screen.getByRole("button", { name: "Download update ↗" }));
  await vi.waitFor(() => expect(native.open).toHaveBeenCalledWith("downloads"));
  expect(screen.queryByText(/Your browser could not be opened/)).toBeNull();
});
