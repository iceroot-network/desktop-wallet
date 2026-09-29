// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileChooser } from "./ProfileScreens";
import { defaultNetwork } from "./network";
import type { UserProfile, WalletReference } from "./storage";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function profileWith(wallets: WalletReference[]): UserProfile {
  return { id: "profile", name: "Savings", createdAt: "2026-01-01", network: defaultNetwork, currency: "USD", hideBalances: false, selectedWalletId: wallets[0]?.id ?? null, wallets, contacts: [] };
}
const phraseWallet: WalletReference = { id: "wallet", name: "Main wallet", kind: "phrase", address: "address", publicKey: "key", index: 0, createdAt: "2026-01-01" };
const watchWallet: WalletReference = { id: "watched", name: "Watched", kind: "watch", address: "address", createdAt: "2026-01-01" };

function openRemoval(profile: UserProfile) {
  render(<ProfileChooser theme="dark" profiles={[profile]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={() => {}} onRemove={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
}

test("removing a profile with phrase wallets says their keystores go and only their recovery phrases open them", () => {
  openRemoval(profileWith([phraseWallet, watchWallet]));
  const warning = screen.getByText(/stored keystores/);
  // A phrase wallet imported in the profile (WalletFlows.tsx) has no keystore and no password, and
  // its reference does not say so: the note claims a password only of a wallet protected with one.
  expect(warning.textContent).toMatch(/A wallet protected with a password then opens only with its recovery phrase/);
  expect(warning.textContent).not.toMatch(/their passwords/);
});

test("a profile with no phrase wallet is removed without the keystore warning", () => {
  openRemoval(profileWith([watchWallet]));
  expect(screen.getByRole("heading", { name: "Remove Savings?" })).toBeTruthy();
  expect(screen.queryByText(/stored keystores/)).toBeNull();
});

test("the first-run fine print says a password wallet's phrase is kept encrypted on this device", () => {
  render(<ProfileChooser theme="dark" profiles={[]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={() => {}} onRemove={() => {}} />);
  // Since onboarding seals the phrase in a keystore file, keys do not stay in memory only.
  expect(screen.queryByText(/in memory for this session only/)).toBeNull();
  expect(screen.getByText(/recovery phrase on this device, encrypted under that password/)).toBeTruthy();
});
