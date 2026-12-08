// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileChooser } from "./ProfileScreens";
import type { ProfileSummary } from "./storage";

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function summary(overrides: Partial<ProfileSummary> = {}): ProfileSummary {
  return {
    id: "profile",
    name: "Savings",
    avatarId: "avatar-01",
    backgroundId: "roots",
    backgroundMotion: false,
    createdAt: "2026-01-01",
    networkLabel: "Devnet",
    requiresMigration: false,
    ...overrides,
  };
}

test("locked profile tiles show only non-sensitive metadata and require password or exact name fallback to remove", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary()]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  expect(screen.getByText("Savings")).toBeTruthy();
  expect(screen.getByText("Devnet")).toBeTruthy();
  expect(screen.queryByText(/wallet/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.getByRole("heading", { name: "Remove Savings?" })).toBeTruthy();
  expect(screen.getByText(/encrypted profile vault, its saved data, and any stored wallet keystores/)).toBeTruthy();
  expect(screen.getByText(/only be recoverable using their written recovery phrases/)).toBeTruthy();

  // Password removal path
  fireEvent.change(screen.getByLabelText("Profile password"), { target: { value: "profile-pass-123" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { password: "profile-pass-123" }));
});

test("removing a locked profile supports Forgot password exact-name confirmation fallback", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary()]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  fireEvent.click(screen.getByRole("button", { name: "Forgot password? Remove from device" }));
  const confirm = screen.getByLabelText("Type Savings to confirm removal");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Remove profile" });
  expect(submit.disabled).toBe(true);
  fireEvent.change(confirm, { target: { value: "Savings" } });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { forceConfirmName: "Savings" }));
});

test("a legacy profile shows an Upgrade needed badge and removes via exact profile name", async () => {
  const onRemove = vi.fn(async () => {});
  render(<ProfileChooser theme="dark" profiles={[summary({ requiresMigration: true })]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={onRemove} />);
  expect(screen.getByText("Upgrade needed")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Rename Savings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
  expect(screen.queryByLabelText("Profile password")).toBeNull();
  fireEvent.change(screen.getByLabelText("Type Savings to confirm removal"), { target: { value: "Savings" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
  await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("profile", { forceConfirmName: "Savings" }));
});

test("the first-run fine print describes profile vault encryption and key lifecycle", () => {
  render(<ProfileChooser theme="dark" profiles={[]} error={null} onSelect={() => {}} onCreate={() => {}} onRename={async () => {}} onRemove={async () => {}} />);
  expect(screen.queryByText(/in memory for this session only/)).toBeNull();
  expect(screen.getByText(/Your profile metadata and wallet recovery phrases stay on this device, encrypted under your profile password\./)).toBeTruthy();
  expect(screen.getByText(/Keys open in memory when needed and are released when the profile locks\./)).toBeTruthy();
});
