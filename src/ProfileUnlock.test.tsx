// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PqError } from "./pqKeys";
import { ProfileUnlockScreen } from "./ProfileUnlock";
import type { ProfileSummary } from "./storage";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function summary(overrides: Partial<ProfileSummary> = {}): ProfileSummary {
  return {
    id: "profile-1",
    name: "Treasury",
    avatarId: "avatar-02",
    backgroundId: "roots",
    backgroundMotion: false,
    createdAt: "2026-01-01",
    networkLabel: "Devnet",
    requiresMigration: false,
    ...overrides,
  };
}

test("displays only non-sensitive chooser metadata, moves focus to the heading, and renders an optional lock notice", () => {
  render(
    <ProfileUnlockScreen
      theme="dark"
      profile={summary()}
      notice="Profile locked after inactivity."
      onUnlock={async () => {}}
      onSwitchProfile={() => {}}
    />,
  );

  const heading = screen.getByRole("heading", { name: "Treasury", level: 1 });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByText("Devnet")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Profile locked after inactivity.");
  expect(screen.queryByText(/0 wallets|1 wallet|IR1/)).toBeNull();
});

test.each([null, "avatar-02"])("hiding a locked name removes initials and labels while keeping the chosen portrait (%s)", async avatarId => {
  const profile = summary({ name: "Zelda Quinn", hideName: true, avatarId });
  const onUnlock = vi.fn(async (_password: string) => {});
  const { container } = render(<ProfileUnlockScreen theme="light" profile={profile} onUnlock={onUnlock} onSwitchProfile={vi.fn()} />);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Hidden profile", level: 1 }));
  expect(container.innerHTML).not.toContain(profile.name);
  expect(container.textContent).not.toContain("ZQ");
  expect(screen.queryByRole("img", { name: /initials/ })).toBeNull();
  expect(!!container.querySelector(".profile-selected-avatar img")).toBe(!!avatarId);
  fireEvent.change(screen.getByLabelText("Profile password"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await vi.waitFor(() => expect(onUnlock).toHaveBeenCalledWith("test-password"));
});

test("clears the uncontrolled password input on both failed and successful unlock attempts and surfaces backoff countdowns", async () => {
  const onUnlock = vi.fn<(password: string) => Promise<void>>()
    .mockRejectedValueOnce(new PqError("WrongPassword", "That password did not unlock this profile."))
    .mockRejectedValueOnce(new PqError("TooManyAttempts", "Too many wrong password attempts. Try again in 4 seconds."))
    .mockResolvedValueOnce(undefined);

  render(
    <ProfileUnlockScreen
      theme="dark"
      profile={summary()}
      onUnlock={onUnlock}
      onSwitchProfile={() => {}}
    />,
  );

  const input = screen.getByLabelText<HTMLInputElement>("Profile password");

  // Submitting empty warns without calling onUnlock
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  expect(screen.getByRole("alert").textContent).toBe("Enter your profile password.");
  expect(onUnlock).not.toHaveBeenCalled();

  // First wrong attempt clears input and shows alert
  fireEvent.change(input, { target: { value: "wrong-password-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That password did not unlock this profile."));
  expect(input.value).toBe("");
  expect(onUnlock).toHaveBeenNthCalledWith(1, "wrong-password-1");

  // Backoff attempt preserves exact server countdown and clears input
  fireEvent.change(input, { target: { value: "wrong-password-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Too many wrong password attempts. Try again in 4 seconds."));
  expect(input.value).toBe("");

  // Successful unlock clears input too
  fireEvent.change(input, { target: { value: "correct-password-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
  await vi.waitFor(() => expect(onUnlock).toHaveBeenNthCalledWith(3, "correct-password-123"));
  expect(input.value).toBe("");
});

test("disables controls while unlocking and wires Switch profile when idle", async () => {
  let finish!: () => void;
  const onUnlock = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const onSwitchProfile = vi.fn();

  render(
    <ProfileUnlockScreen
      theme="light"
      profile={summary()}
      onUnlock={onUnlock}
      onSwitchProfile={onSwitchProfile}
    />,
  );

  const input = screen.getByLabelText<HTMLInputElement>("Profile password");
  const switchButton = screen.getByRole<HTMLButtonElement>("button", { name: "Switch profile" });
  const unlockButton = screen.getByRole<HTMLButtonElement>("button", { name: "Unlock profile" });

  fireEvent.click(switchButton);
  expect(onSwitchProfile).toHaveBeenCalledTimes(1);

  fireEvent.change(input, { target: { value: "valid-password-123" } });
  fireEvent.click(unlockButton);

  await vi.waitFor(() => expect(onUnlock).toHaveBeenCalledTimes(1));
  expect(input.disabled).toBe(true);
  expect(switchButton.disabled).toBe(true);
  expect(unlockButton.disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("Unlocking profile…");

  finish();
  await vi.waitFor(() => expect(input.disabled).toBe(false));
  expect(input.value).toBe("");
});
