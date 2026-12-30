// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Network } from "./chainTypes";
import App from "./App";
import { PqError } from "./pqKeys";
import { recordedAddresses, recordedNetwork } from "./test/replay";
import { PIN_NOT_CHANGED, type UserProfile } from "./storage";
import { testVault, unlockFromChooser } from "./test/vaultHarness";
// The native side's own words, through Vite's `?raw` import, so the note on the question names the dialog's buttons.
import rustText from "../src-tauri/src/lib.rs?raw";

// The app opens its network with openNetwork and keeps its profiles in profileVault.ts; both are replaced
// here, the vault save answering as the desktop app's pin check does (src-tauri/src/lib.rs, `pin_changes`):
// a pinned chain id or genesis hash that is replaced or cleared is put to the person in a dialog of its own,
// and the save is refused unless they accept.
const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("./network", async original => ({ ...await original<typeof import("./network")>(), openNetwork: mocks.open }));
vi.mock("./profileVault", async original => {
  const { testVault: harness } = await import("./test/vaultHarness");
  return harness.asModule(await original<typeof import("./profileVault")>());
});
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), removeProfileKeystores: vi.fn(async () => {}), removeAllKeystores: vi.fn(async () => {}) }));

// The picker reads a node before it confirms; here it confirms a second network at once.
const SECOND = { kind: "custom", relay: "http://127.0.0.1:27680/api" } as const;
vi.mock("./NetworkPicker", async original => ({
  ...await original<typeof import("./NetworkPicker")>(),
  NetworkPicker: ({ confirmLabel, onConfirm }: { confirmLabel: string; onConfirm: (picked: typeof SECOND, look: null) => void }) =>
    <button className="button button-primary" type="button" onClick={() => void onConfirm(SECOND, null)}>{confirmLabel}</button>
}));

const FIRST = { kind: "custom", relay: "http://127.0.0.1:27669/api" } as const;
/** What the person answers in the app's own pin dialog. */
const answer = { pin: false };
let net: Network;

function pinnedProfile(nethash: string, chainId: string): UserProfile {
  const [address] = recordedAddresses();
  return {
    id: "profile",
    name: "Test profile",
    createdAt: "2026-01-01",
    network: { ...FIRST, nethash, chainId },
    currency: "USD",
    hideBalances: false,
    selectedWalletId: "wallet",
    wallets: [{ id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" }],
    contacts: [],
  };
}

beforeEach(async () => {
  testVault.reset();
  ({ net } = await recordedNetwork());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const initial = pinnedProfile(net.chain.nethash, String(net.chain.chainId ?? 27668));
  testVault.seed({ theme: "dark", userProfiles: [initial] });
  answer.pin = false;
  const defaultSave = testVault.mocks.save.getMockImplementation()!;
  testVault.mocks.save.mockImplementation(async (incoming: UserProfile) => {
    const before = testVault.currentProfile(incoming.id);
    const changed = before !== undefined && (
      (before.network.chainId !== undefined && before.network.chainId !== incoming.network.chainId) ||
      (before.network.nethash !== undefined && before.network.nethash !== incoming.network.nethash)
    );
    if (changed && !answer.pin) throw new PqError("PinNotChanged", PIN_NOT_CHANGED);
    return defaultSave(incoming);
  });
  mocks.open.mockResolvedValue({ net, nethash: net.chain.nethash });
});
afterEach(() => { cleanup(); testVault.reset(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

async function openSettingsNetwork() {
  render(<App />);
  await unlockFromChooser("Test profile");
  await screen.findByRole("button", { name: /^Connection status: ?Live$/ });
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("button", { name: /Select network/ }));
  await screen.findByRole("heading", { name: "Select network" });
}

/** Chooses the second network in the picker and agrees to the switch. */
async function switchToSecond() {
  fireEvent.click(await screen.findByRole("button", { name: "Use this network" }));
  fireEvent.click(await screen.findByRole("button", { name: /^Switch to / }));
}

test("switching to a second network asks first, saves it as one step that replaces the pin, and says nothing of a reset", async () => {
  answer.pin = true;
  await openSettingsNetwork();
  fireEvent.click(await screen.findByRole("button", { name: "Use this network" }));
  // Its own question, before anything is saved; Back returns to the picker.
  const question = await screen.findByRole("heading", { name: "Switch to Custom network?" });
  expect(testVault.mocks.save).not.toHaveBeenCalled();
  expect(question.closest("section, div")!.textContent).toContain("127.0.0.1:27680");
  fireEvent.click(screen.getByRole("button", { name: /^Switch to / }));
  await waitFor(() => expect(testVault.currentProfile("profile")!.network.relay).toBe(SECOND.relay));
  // One save: the new network without the old chain's identity, which the wallet pins afresh on first contact.
  expect(testVault.currentProfile("profile")!.network.kind).toBe("custom");
  await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ relay: SECOND.relay })));
  expect(screen.queryByText(/Could not save local wallet data/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/reset/i);
});

test("when the pin dialog keeps the old identity, the wallet stays on the old network and says the switch did not happen", async () => {
  await openSettingsNetwork();
  await switchToSecond();
  const alert = await screen.findByText(/The network was not switched/);
  expect(alert.textContent).toContain("stays on");
  // Nothing was saved and nothing changed on screen: no storage banner, and the connection is still the first one.
  expect(testVault.currentProfile("profile")!.network.relay).toBe(FIRST.relay);
  expect(screen.queryByText(/Could not save local wallet data/)).toBeNull();
  expect(mocks.open).not.toHaveBeenCalledWith(expect.objectContaining({ relay: SECOND.relay }));
  // The question is still open, so the holder can go back or switch again.
  expect(screen.getByRole("heading", { name: "Switch to Custom network?" })).toBeTruthy();
});

test("Back from the question returns to the picker without saving", async () => {
  await openSettingsNetwork();
  fireEvent.click(await screen.findByRole("button", { name: "Use this network" }));
  fireEvent.click(await screen.findByRole("button", { name: "Back" }));
  expect(await screen.findByRole("button", { name: "Use this network" })).toBeTruthy();
  expect(testVault.mocks.save).not.toHaveBeenCalled();
});

test("the note on the question of a pinned profile names the two buttons of the app's own switch dialog", async () => {
  const words = /const SWITCH_WORDS: Words = Words \{[^}]*keep: "([^"]+)",\s*accept: "([^"]+)",\s*\};/.exec(rustText);
  expect(words).not.toBeNull();
  const [, keep, accept] = words!;
  await openSettingsNetwork();
  fireEvent.click(await screen.findByRole("button", { name: "Use this network" }));
  const question = await screen.findByRole("heading", { name: "Switch to Custom network?" });
  // The picker can still be leaving. Only the active question explains the native decision.
  const notice = question.closest(".flow-form")!.querySelector(".profile-flow-note")!;
  expect(notice.closest('[aria-hidden="true"], [inert]')).toBeNull();
  for (const hint of screen.queryAllByText("Turn on Dev mode in Settings to edit your custom network.")) {
    expect(hint.closest('[aria-hidden="true"][inert]')).not.toBeNull();
  }
  const note = notice.textContent!;
  expect(note).toContain(`choose ${accept} there to switch, or ${keep} to stay`);
  // The switch is not a reset, and the note no longer names the reset dialog's buttons.
  expect(note).not.toMatch(/reset|Pin the new identity|Keep the old one/i);
});
