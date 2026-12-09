// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import { PqError } from "./pqKeys";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { PIN_NOT_CHANGED, type UserProfile } from "./storage";
import { testVault, unlockFromChooser } from "./test/vaultHarness";
import { PRESETS, devnetNetwork, presetEntry, testnetNetwork } from "./shared/wallet-ops/networks";

// The move every tester makes on the first day: a profile that connected to the Devnet (and so pinned its
// chain id and genesis hash) is switched to the Testnet. The Testnet entry is built from the preset itself
// with `live` forced on, so this test keeps its meaning whether or not the preset is switched on yet.
//
// The vault save answers as the native side does (src-tauri/src/lib.rs, `profile_save_in` with `part_changed`):
// a pinned chain id or genesis hash that is replaced or cleared is put to the person once, in a dialog of its
// own, and the save is refused unless they accept. The Rust tests of the same move (`switching_a_pinned_devnet_
// profile_to_testnet_...`) pin the dialog's wording and the file; this one pins what the page saves and says.
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), removeProfileKeystores: vi.fn(async () => {}), removeAllKeystores: vi.fn(async () => {}) }));

const TESTNET = testnetNetwork({ mainnet: null, testnet: presetEntry({ ...PRESETS.testnet, live: true }) })!;
const DEVNET = devnetNetwork()!;
vi.mock("./NetworkPicker", async original => ({
  ...await original<typeof import("./NetworkPicker")>(),
  NetworkPicker: ({ confirmLabel, onConfirm }: { confirmLabel: string; onConfirm: (picked: typeof TESTNET, look: null) => void }) =>
    <button className="button button-primary" type="button" onClick={() => void onConfirm(TESTNET, null)}>{confirmLabel}</button>
}));

/** What the person answers in the app's own pin dialog, and how often it was shown. */
const dialog = { accept: false, shown: 0 };
let net: Network;

function devnetProfile(pin: { nethash: string; chainId: string }): UserProfile {
  const [address] = recordedAddresses();
  return {
    id: "profile",
    name: "Test profile",
    createdAt: "2026-01-01",
    network: { ...DEVNET, ...pin },
    currency: "USD",
    hideBalances: false,
    selectedWalletId: "wallet",
    wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }],
    contacts: [],
  };
}

async function seed() {
  ({ net } = await recordedNetwork());
  testVault.seed({ theme: "dark", userProfiles: [devnetProfile({ nethash: net.chain.nethash, chainId: String(PRESETS.devnet.chainId) })] });
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (incoming: UserProfile) => {
    const before = testVault.currentProfile(incoming.id);
    const changed = before !== undefined && (
      (before.network.chainId !== undefined && before.network.chainId !== incoming.network.chainId) ||
      (before.network.nethash !== undefined && before.network.nethash !== incoming.network.nethash)
    );
    if (changed) {
      dialog.shown += 1;
      if (!dialog.accept) throw new PqError("PinNotChanged", PIN_NOT_CHANGED);
    }
    return defaultSave(incoming);
  });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
}

beforeEach(() => {
  testVault.reset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  dialog.accept = false;
  dialog.shown = 0;
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function chooseTestnet() {
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Select network/ }));
  await screen.findByRole("heading", { name: "Select network" });
  fireEvent.click(await screen.findByRole("button", { name: "Use this network" }));
  await screen.findByRole("heading", { name: "Switch to Testnet?" });
}

test("the Devnet and Testnet presets are two different nodes, so a switch is a switch and never a same-node reset", () => {
  expect(DEVNET.relay).toBe("https://api-devnet.iceroot.com/api");
  expect(TESTNET.relay).toBe("https://api-testnet.iceroot.com/api");
  expect(TESTNET.kind).toBe("testnet");
  expect(TESTNET.relay).not.toBe(DEVNET.relay);
  expect(TESTNET.indexer).not.toBe(DEVNET.indexer);
  // The picked network carries no identity: the wallet pins the testnet's on first contact.
  expect(Object.keys(TESTNET).sort()).toEqual(["indexer", "kind", "relay"]);
});

test("a profile pinned to the Devnet switches to the Testnet with one native question, saved without the old identity", async () => {
  await seed();
  dialog.accept = true;
  await chooseTestnet();
  // The page tells the person the app will ask in a window of its own, before anything is saved.
  expect(testVault.mocks.save).not.toHaveBeenCalled();
  expect(document.querySelector(".profile-flow-note")!.textContent).toMatch(/Switch network there to switch, or Keep the current network to stay/);
  expect(document.body.textContent).toContain("api-testnet.iceroot.com");
  fireEvent.click(screen.getByRole("button", { name: "Switch to Testnet" }));
  await waitFor(() => expect(testVault.currentProfile("profile")!.network.relay).toBe(TESTNET.relay));
  // The switch itself is one save: the testnet node and no identity of the Devnet.
  expect(testVault.mocks.save.mock.calls[0]![0].network).toEqual({ kind: "testnet", relay: TESTNET.relay, indexer: TESTNET.indexer });
  expect(dialog.shown).toBe(1);
  await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ relay: TESTNET.relay })));
  // The first contact pins the testnet's identity (nothing was pinned, so nothing more is asked).
  await waitFor(() => expect(testVault.currentProfile("profile")!.network.nethash).toBe(net.chain.nethash));
  expect(testVault.currentProfile("profile")!.network.relay).toBe(TESTNET.relay);
  expect(dialog.shown).toBe(1);
  expect(screen.queryByText(/Could not save local wallet data/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/reset/i);
});

test("keeping the current network in the native dialog leaves the Devnet profile exactly as it was and says so", async () => {
  await seed();
  const before = structuredClone(testVault.currentProfile("profile"));
  await chooseTestnet();
  fireEvent.click(screen.getByRole("button", { name: "Switch to Testnet" }));
  const alert = await screen.findByText(/The network was not switched\. This profile stays on/);
  expect(alert.textContent).toContain("Devnet");
  expect(dialog.shown).toBe(1);
  expect(testVault.currentProfile("profile")).toEqual(before);
  expect(screen.queryByText(/Could not save local wallet data/)).toBeNull();
  expect(mocks.open).not.toHaveBeenCalledWith(expect.objectContaining({ relay: TESTNET.relay }));
});
