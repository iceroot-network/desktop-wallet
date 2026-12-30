// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChangePasswordFlow } from "./ChangePasswordFlow";
import { askedOnLock } from "./onLock";
import { PqError } from "./pqKeys";

afterEach(() => {
  cleanup();
});

test("registers close on inactivity lock, validates all three password fields, and clears inputs on failure and success", async () => {
  const onChangePassword = vi.fn<(oldPassword: string, newPassword: string) => Promise<void>>()
    .mockRejectedValueOnce(new PqError("WrongPassword", "That password did not unlock this profile."))
    .mockResolvedValueOnce(undefined);
  const onExit = vi.fn();

  render(
    <ChangePasswordFlow
      profileName="Savings"
      onChangePassword={onChangePassword}
      onExit={onExit}
    />,
  );

  expect(askedOnLock("close")).toBe(true);

  expect.soft(document.body.textContent).toContain("The change applies to this profile and its available wallet files on this device. Wallets that still use a separate password keep it.");
  const current = screen.getByLabelText<HTMLInputElement>("Current password");
  const next = screen.getByLabelText<HTMLInputElement>(/^New password/);
  const confirm = screen.getByLabelText<HTMLInputElement>(/^Confirm new password/);
  const ack = screen.getByRole<HTMLInputElement>("checkbox");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Change password" });

  expect(submit.disabled).toBe(true);

  // Too short + mismatch keep submit disabled
  fireEvent.change(current, { target: { value: "old-profile-pass-1" } });
  fireEvent.change(next, { target: { value: "short" } });
  fireEvent.change(confirm, { target: { value: "other" } });
  fireEvent.click(ack);
  expect(screen.getByText(/at least 12 characters/i)).toBeTruthy();
  expect(screen.getByText("The passwords do not match.")).toBeTruthy();
  expect(submit.disabled).toBe(true);

  // Valid form with wrong current password shows error and clears all three inputs
  fireEvent.change(next, { target: { value: "rotated-password-123" } });
  fireEvent.change(confirm, { target: { value: "rotated-password-123" } });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);

  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That password did not unlock this profile."));
  expect(onChangePassword).toHaveBeenNthCalledWith(1, "old-profile-pass-1", "rotated-password-123");
  expect(current.value).toBe("");
  expect(next.value).toBe("");
  expect(confirm.value).toBe("");
  expect(submit.disabled).toBe(true);

  // Retry with correct current password advances to Done step
  fireEvent.change(current, { target: { value: "real-profile-pass-1" } });
  fireEvent.change(next, { target: { value: "rotated-password-123" } });
  fireEvent.change(confirm, { target: { value: "rotated-password-123" } });
  fireEvent.click(submit);

  await screen.findByRole("heading", { name: "Your profile password changed.", level: 3 });
  expect(screen.getByText("Only wallet files on this device that used the previous profile password were updated.")).toBeTruthy();
  expect(onChangePassword).toHaveBeenNthCalledWith(2, "real-profile-pass-1", "rotated-password-123");

  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(onExit).toHaveBeenCalledTimes(1);
});

test("Cancel closes the flow without calling onChangePassword", () => {
  const onChangePassword = vi.fn(async () => {});
  const onExit = vi.fn();

  render(
    <ChangePasswordFlow
      profileName="Savings"
      onChangePassword={onChangePassword}
      onExit={onExit}
    />,
  );

  const cancelButtons = screen.getAllByRole("button", { name: "Cancel" });
  fireEvent.click(cancelButtons[cancelButtons.length - 1]);
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(onChangePassword).not.toHaveBeenCalled();
});
