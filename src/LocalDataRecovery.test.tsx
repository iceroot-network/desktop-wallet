// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocalDataRecovery, OrphanKeystores } from "./LocalDataRecovery";

// The two native commands, replaced so a test sees whether the file was set aside, and when.
const native = vi.hoisted(() => ({ startOver: vi.fn(), list: vi.fn() }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), startOver: native.startOver, listOrphanKeystores: native.list }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("Start over asks first and sets nothing aside until it is confirmed", async () => {
  native.startOver.mockResolvedValue("app-state.rejected-20261127T105000Z.json");
  render(<LocalDataRecovery theme="dark" error="Unsupported wallet metadata version." />);
  expect(screen.getByText("Wallet data could not be opened.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  expect(native.startOver).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  // Cancel goes back with nothing done.
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(native.startOver).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  fireEvent.click(screen.getByRole("button", { name: "Set the file aside and start over" }));
  await screen.findByText("The old wallet data was set aside.");
  expect(native.startOver).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/app-state\.rejected-20261127T105000Z\.json/)).toBeTruthy();
  expect(screen.getByText(/was not deleted/)).toBeTruthy();
});

test("a refused rename is shown and the confirmation stays", async () => {
  native.startOver.mockRejectedValue(new Error("Could not set the wallet data file aside: denied"));
  render(<LocalDataRecovery theme="dark" error="Unsupported wallet metadata version." />);
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  fireEvent.click(screen.getByRole("button", { name: "Set the file aside and start over" }));
  await screen.findByText(/denied/);
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

test("lists the keystores no wallet names, each opening the password step", async () => {
  native.list.mockResolvedValue([{ profileId: "p1", walletId: "w1" }, { profileId: "p2", walletId: "w9" }]);
  native.startOver.mockResolvedValue("x");
  const closed = vi.fn();
  render(<OrphanKeystores theme="dark" onClose={closed} />);
  const first = await screen.findByRole("button", { name: /keystore w1$/ });
  expect(screen.getByRole("button", { name: /keystore w9$/ })).toBeTruthy();
  fireEvent.click(first);
  await waitFor(() => expect(screen.queryByText("Keystores no wallet uses.")).toBeNull());
  expect(screen.getByText(/Recovery phrase of an unused keystore/)).toBeTruthy();
});

test("says so when there are none", async () => {
  native.list.mockResolvedValue([]);
  render(<OrphanKeystores theme="dark" onClose={() => {}} />);
  await screen.findByText("There are none.");
});

test("the confirmation takes the focus when it opens, Escape or Cancel closes it, and the focus returns to Start over", () => {
  render(<LocalDataRecovery theme="dark" error="Unsupported wallet metadata version." />);
  const open = screen.getByRole("button", { name: "Start over" });
  open.focus();
  fireEvent.click(open);
  // Focus moves into the confirmation, onto its title, instead of the page body.
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(screen.getByText("Start over?").closest("p"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Start over" }));
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Start over" }));
  expect(native.startOver).not.toHaveBeenCalled();
});
