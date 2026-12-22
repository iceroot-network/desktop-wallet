// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PqError, toPqError } from "./pqKeys";
import type { ProfileSummary, UserProfile } from "./storage";

const vaultMocks = vi.hoisted(() => ({
  loadLegacyProfileInfo: vi.fn(),
  beginProfileMigration: vi.fn(),
  migrateLegacyWallet: vi.fn(),
}));

vi.mock("./profileVault", () => ({
  loadLegacyProfileInfo: (...args: unknown[]) => vaultMocks.loadLegacyProfileInfo(...args),
  beginProfileMigration: (...args: unknown[]) => vaultMocks.beginProfileMigration(...args),
  migrateLegacyWallet: (...args: unknown[]) => vaultMocks.migrateLegacyWallet(...args),
}));

import { MigrateProfileFlow } from "./MigrateProfileFlow";

const SUMMARY: ProfileSummary = {
  id: "legacy-profile",
  name: "Legacy Savings",
  avatarId: "avatar-01",
  backgroundId: "roots",
  backgroundMotion: false,
  createdAt: "2026-01-01",
  networkLabel: "Devnet",
  requiresMigration: true,
};

const PROFILE: UserProfile = {
  id: "legacy-profile",
  name: "Legacy Savings",
  avatarId: "avatar-01",
  backgroundId: "roots",
  backgroundMotion: false,
  network: { kind: "custom", relay: "http://127.0.0.1:4103/api" },
  currency: "USD",
  hideBalances: false,
  selectedWalletId: "w1",
  wallets: [
    { id: "w1", name: "Main", kind: "phrase", address: "IR1main", publicKey: "pk1", index: 0, createdAt: "2026-01-01" },
    { id: "w2", name: "Reserve", kind: "phrase", address: "IR1reserve", publicKey: "pk2", index: 0, createdAt: "2026-01-01" },
  ],
  contacts: [],
  createdAt: "2026-01-01",
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vaultMocks.loadLegacyProfileInfo.mockReset();
  vaultMocks.beginProfileMigration.mockReset();
  vaultMocks.migrateLegacyWallet.mockReset();
  vaultMocks.loadLegacyProfileInfo.mockResolvedValue({
    id: PROFILE.id,
    name: PROFILE.name,
    avatarId: PROFILE.avatarId,
    backgroundId: PROFILE.backgroundId,
    backgroundMotion: false,
    networkLabel: "Devnet",
    wallets: [
      { id: "w1", name: "Main", address: "IR1main", index: 0, hasKeystore: true },
      { id: "w2", name: "Reserve", address: "IR1reserve", index: 0, hasKeystore: true },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("validates the new profile password on Step 0 and Cancel leaves disk untouched", async () => {
  const onComplete = vi.fn();
  const onCancel = vi.fn();

  render(<MigrateProfileFlow theme="dark" profile={SUMMARY} onComplete={onComplete} onCancel={onCancel} />);
  await vi.waitFor(() => expect(vaultMocks.loadLegacyProfileInfo).toHaveBeenCalledWith("legacy-profile"));

  const password = screen.getByLabelText<HTMLInputElement>(/^Profile password/);
  const confirm = screen.getByLabelText<HTMLInputElement>(/^Confirm profile password/);
  const ack = screen.getByRole<HTMLInputElement>("checkbox");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Set profile password" });

  expect(submit.disabled).toBe(true);

  fireEvent.change(password, { target: { value: "short" } });
  fireEvent.change(confirm, { target: { value: "short" } });
  fireEvent.click(ack);
  expect(screen.getByText(/at least 12 characters/i)).toBeTruthy();
  expect(submit.disabled).toBe(true);

  fireEvent.change(password, { target: { value: "strong-profile-pass-1" } });
  fireEvent.change(confirm, { target: { value: "different-profile-pass" } });
  expect(screen.getByText("The passwords do not match.")).toBeTruthy();
  expect(submit.disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(vaultMocks.beginProfileMigration).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
});

test.each([
  ["UpgradeAuthenticationFailed", "Enter the password you used when you first tried to upgrade this profile."],
  ["UpgradeConflict", "The saved vault does not match this profile. Both copies were kept."],
])("an interrupted upgrade reports %s without completing or retaining either input", async (code, message) => {
  vaultMocks.beginProfileMigration.mockRejectedValueOnce(toPqError({ code }));
  const onComplete = vi.fn();
  render(<MigrateProfileFlow theme="dark" profile={SUMMARY} onComplete={onComplete} onCancel={() => {}} />);
  const password = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
  const confirm = screen.getByLabelText<HTMLInputElement>(/^Confirm profile password/);
  for (const field of [password, confirm]) {
    fireEvent.change(field, { target: { value: "synthetic-upgrade-input" } });
  }
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Set profile password" }));

  await screen.findByText(message);
  expect(password.value).toBe("");
  expect(confirm.value).toBe("");
  expect(onComplete).not.toHaveBeenCalled();
});

test("auto-match fast path completes immediately when no remaining legacy wallets exist and clears password inputs", async () => {
  vaultMocks.beginProfileMigration.mockResolvedValueOnce({
    profile: PROFILE,
    autoMatchedWalletIds: ["w1", "w2"],
    remainingLegacyWalletIds: [],
  });
  const onComplete = vi.fn();

  render(<MigrateProfileFlow theme="dark" profile={SUMMARY} onComplete={onComplete} onCancel={() => {}} />);
  await vi.waitFor(() => expect(vaultMocks.loadLegacyProfileInfo).toHaveBeenCalled());

  const password = screen.getByLabelText<HTMLInputElement>(/^Profile password/);
  const confirm = screen.getByLabelText<HTMLInputElement>(/^Confirm profile password/);
  fireEvent.change(password, { target: { value: "matching-wallet-pass-1" } });
  fireEvent.change(confirm, { target: { value: "matching-wallet-pass-1" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Set profile password" }));

  await vi.waitFor(() => expect(onComplete).toHaveBeenCalledWith({
    profile: PROFILE,
    legacyPasswordWalletIds: [],
  }));
  expect(vaultMocks.beginProfileMigration).toHaveBeenCalledWith("legacy-profile", "matching-wallet-pass-1");
  expect(password.value).toBe("");
  expect(confirm.value).toBe("");
});

test("Step 1 upgrades individual legacy wallets, reports wrong old passwords, clears inputs, and allows Skip for now", async () => {
  vaultMocks.beginProfileMigration.mockResolvedValueOnce({
    profile: PROFILE,
    autoMatchedWalletIds: ["w1"],
    remainingLegacyWalletIds: ["w2"],
  });
  vaultMocks.migrateLegacyWallet
    .mockRejectedValueOnce(toPqError({ code: "WrongPassword", message: "That password did not open this wallet." }))
    .mockRejectedValueOnce(new PqError("WrongPasswordOrCorrupt", "The password is wrong, or this keystore is damaged."))
    .mockResolvedValueOnce({ remainingLegacyWalletIds: [] });

  const onComplete = vi.fn();
  render(<MigrateProfileFlow theme="dark" profile={SUMMARY} onComplete={onComplete} onCancel={() => {}} />);
  await vi.waitFor(() => expect(vaultMocks.loadLegacyProfileInfo).toHaveBeenCalled());

  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: "new-profile-password-1" } });
  fireEvent.change(screen.getByLabelText(/^Confirm profile password/), { target: { value: "new-profile-password-1" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Set profile password" }));

  await screen.findByRole("heading", { name: "Update existing wallets", level: 2 });
  expect(screen.getByText(/1 wallet already matched automatically/)).toBeTruthy();
  expect(screen.getByText("Reserve")).toBeTruthy();
  expect(screen.queryByText("Main")).toBeNull();

  const oldPassField = screen.getByLabelText<HTMLInputElement>("Previous password of Reserve");

  // Wrong old password clears input and shows alert
  fireEvent.change(oldPassField, { target: { value: "wrong-old-pass" } });
  fireEvent.click(screen.getByRole("button", { name: "Update wallet" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That password did not open this wallet.");
  expect(oldPassField.value).toBe("");

  fireEvent.change(oldPassField, { target: { value: "another-old-pass" } });
  fireEvent.click(screen.getByRole("button", { name: "Update wallet" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The password is wrong, or this keystore is damaged."));
  expect(oldPassField.value).toBe("");

  // Right old password updates wallet and finishes the flow automatically when remaining hits 0
  fireEvent.change(oldPassField, { target: { value: "reserve-old-pass-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Update wallet" }));
  await vi.waitFor(() => expect(onComplete).toHaveBeenCalledWith({
    profile: PROFILE,
    legacyPasswordWalletIds: [],
  }));
  expect(vaultMocks.migrateLegacyWallet).toHaveBeenNthCalledWith(3, "legacy-profile", "w2", "reserve-old-pass-123");
});

test("Skip for now completes migration carrying remaining legacy wallet IDs for lazy upgrade on first use", async () => {
  vaultMocks.beginProfileMigration.mockResolvedValueOnce({
    profile: PROFILE,
    autoMatchedWalletIds: [],
    remainingLegacyWalletIds: ["w1", "w2"],
  });
  const onComplete = vi.fn();

  render(<MigrateProfileFlow theme="dark" profile={SUMMARY} onComplete={onComplete} onCancel={() => {}} />);
  await vi.waitFor(() => expect(vaultMocks.loadLegacyProfileInfo).toHaveBeenCalled());

  fireEvent.change(screen.getByLabelText(/^Profile password/), { target: { value: "new-profile-password-1" } });
  fireEvent.change(screen.getByLabelText(/^Confirm profile password/), { target: { value: "new-profile-password-1" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Set profile password" }));

  await screen.findByRole("heading", { name: "Update existing wallets", level: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

  expect(onComplete).toHaveBeenCalledWith({
    profile: PROFILE,
    legacyPasswordWalletIds: ["w1", "w2"],
  });
});
