// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LocalDataRecovery, OrphanKeystores } from "./LocalDataRecovery";
import { KEYSTORE_PASSWORD, KEYSTORE_PHRASE } from "./test/keystore";
import { wordsOnPage } from "./test/phraseOnPage";

const native = vi.hoisted(() => ({ startOver: vi.fn(), list: vi.fn(), invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), startOver: native.startOver, listOrphanKeystores: native.list }));

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); });

test("Start over asks first and sets nothing aside until it is confirmed", async () => {
  native.startOver.mockResolvedValue("app-state.rejected-20261127T105000Z.json");
  render(<LocalDataRecovery theme="dark" error="Unsupported wallet metadata version." />);
  expect(screen.getByText("Wallet data could not be opened.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show unused keystores" })).toBeNull();
  expect(screen.getByText(/To see unused keystores, choose Start over/)).toBeTruthy();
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

test("after Start over the keystore password opens the selected file and the words hide on blur", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  native.startOver.mockResolvedValue("app-state.rejected.json");
  native.list.mockResolvedValue([{ profileId: "old", walletId: "w1" }, { profileId: "other", walletId: "w9" }]);
  const reply = Array.from(new TextEncoder().encode(KEYSTORE_PHRASE));
  const words = KEYSTORE_PHRASE.split(" ");
  const sent: number[][] = [];
  native.invoke.mockImplementation(async (_name, args) => {
    sent.push([...args.password]);
    if (sent.length === 1) throw { code: "WrongPasswordOrCorrupt" };
    return reply;
  });
  render(<LocalDataRecovery theme="dark" error="Unsupported wallet metadata version." />);
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  fireEvent.click(screen.getByRole("button", { name: "Set the file aside and start over" }));
  fireEvent.click(await screen.findByRole("button", { name: "Show unused keystores" }));
  fireEvent.click(await screen.findByRole("button", { name: /keystore w9$/ }));
  const field = screen.getByLabelText<HTMLInputElement>(/password/i, { selector: "input" });
  const submit = (password: string) => {
    fireEvent.change(field, { target: { value: password } });
    fireEvent.click(screen.getByRole("button", { name: "Show recovery phrase" }));
    expect(field.value).toBe("");
  };
  submit("wrong password");
  expect((await screen.findByRole("alert")).textContent).toBe("The password is wrong, or this keystore is damaged.");
  expect(screen.getByLabelText(/^Keystore password/)).toBe(field);
  expect(wordsOnPage(document.body, words)).toEqual([]);
  submit(KEYSTORE_PASSWORD);
  const cover = await screen.findByRole("button", { name: "Reveal recovery phrase" });
  expect(native.invoke).toHaveBeenLastCalledWith("reveal_orphan_keystore_phrase", {
    profileId: "other", walletId: "w9", password: expect.any(Array),
  });
  expect(sent).toEqual(["wrong password", KEYSTORE_PASSWORD].map(text => Array.from(new TextEncoder().encode(text))));
  for (const [, args] of native.invoke.mock.calls) expect(args.password.every((byte: number) => byte === 0)).toBe(true);
  expect(reply.every(byte => byte === 0)).toBe(true);
  expect(screen.getByText(/Compare the words with your written copy/)).toBeTruthy();
  expect(wordsOnPage(document.body, words)).toEqual([]);
  fireEvent.click(cover);
  expect(wordsOnPage(document.body, words)).toEqual(words);
  act(() => { window.dispatchEvent(new Event("blur")); });
  expect(wordsOnPage(document.body, words)).toEqual([]);
  expect(screen.getByText(/Enter the keystore password to show the words again/)).toBeTruthy();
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
