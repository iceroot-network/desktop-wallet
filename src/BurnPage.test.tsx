// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BurnPage, burnProblem } from "./BurnPage";
import { shownRow } from "./WalletOperationFlow";
import { askedOnLock } from "./onLock";
import { pin, testOperationScreen } from "./test/operationScreen";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
import { PqError } from "./pqKeys";
import { MAY_HAVE_BEEN_RECEIVED } from "./pqSentences";
import { forgetUnresolved, holdUnresolved, unresolvedSend } from "./shared/wallet-ops/transferSession";

afterEach(() => { cleanup(); forgetUnresolved(); });

test.each(["short", "changed", "offline", "exact"])("native cost checks the burn plus fee when %s", async mode => {
  const amount = 10n ** 18n;
  const total = amount + 1000n;
  const { props, command } = testOperationScreen({ kind: "burn", operation: { amount: String(amount) } });
  const balance = props.operations.balance;
  balance.mockResolvedValue(mode === "short" ? total - 1n : total);
  render(<BurnPage {...props} privateMode />);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  if (mode !== "short") {
    const sign = await screen.findByRole("button", { name: "Sign and send" });
    if (mode === "changed") balance.mockResolvedValue(total - 1n);
    if (mode === "offline") balance.mockRejectedValue(new Error("Untrusted response"));
    fireEvent.click(sign);
  }
  if (mode === "exact") {
    await screen.findByText(/Waiting for a block/);
    expect(balance).toHaveBeenCalledTimes(2);
    return;
  }
  const problem = await screen.findByRole("alert");
  expect(problem.textContent).toContain(mode === "offline" ? "Could not verify the balance. Please try again."
    : "There is not enough ROOT to cover the amount and the network fee.");
  expect(problem.textContent).not.toMatch(/Untrusted|[0-9]/);
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
  if (mode === "short") expect(command.mock.calls.map(([name]) => name)).toContain("id_draft_release");
});

test("burn reviews the amount and fee before signing and sending", async () => {
  const { props, command } = testOperationScreen({
    kind: "burn", operation: { amount: "1000000000000000000" }, memo: "fixture",
  });
  render(<BurnPage {...props} />);
  expect(screen.getByText(/Burning permanently removes ROOT/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Memo (optional)"), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect(await screen.findByText("1 ROOT", { selector: "dd" })).toBeTruthy();
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByText(/Waiting for a block/);
  expect(props.onChanged).toHaveBeenCalledTimes(1);
});

test("locking closes the new operation and releases its link", async () => {
  const { props, command, lockAll } = testOperationScreen({
    kind: "burn", operation: { amount: "1000000000000000000" },
  });
  render(<BurnPage {...props} />);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  act(() => lockAll());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  await vi.waitFor(() => expect(command.mock.calls.map(call => call[0])).toContain("id_link_close"));
});

test("locking keeps the page, the amount and the memo and says the wallet is locked", async () => {
  const { props, lockAll } = testOperationScreen({
    kind: "burn", operation: { amount: "1000000000000000000" }, memo: "fixture",
  });
  let open = true;
  props.operations.isUnlocked = () => open;
  render(<BurnPage {...props} />);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("Memo (optional)"), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(askedOnLock("stay")).toBe(true);
  expect(askedOnLock("close")).toBe(false);
  open = false;
  act(() => lockAll());
  await screen.findByRole("button", { name: "Review transaction" });
  expect((screen.getByLabelText("Amount in ROOT") as HTMLInputElement).value).toBe("1");
  expect((screen.getByLabelText("Memo (optional)") as HTMLTextAreaElement).value).toBe("fixture");
  expect(screen.getByRole("status").textContent).toContain("The wallet is locked. Your details are kept");
});

test("burn enforces the network's smallest burn before any review and says what it is", async () => {
  const { props, command } = testOperationScreen({ kind: "burn", operation: { amount: "20000000000000000" } });
  props.operations.burnMinimum = () => 20_000_000_000_000_000n;
  render(<BurnPage {...props} />);
  expect(screen.getByText("The network's smallest burn is 0.02 ROOT.")).toBeTruthy();
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "0.00000000000000001" } });
  expect(screen.getByRole("alert").textContent).toBe("The network's smallest burn is 0.02 ROOT. Enter that or more.");
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "0.019" } });
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "0.02" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(review.disabled).toBe(false);
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_burn");
});

test("burnProblem reads the amount against the minimum", () => {
  const minimum = 20_000_000_000_000_000n;
  expect(burnProblem("", minimum)).toBeNull();
  expect(burnProblem("0", minimum)).toBe("The amount to burn must be more than zero.");
  expect(burnProblem("0.01", minimum)).toBe("The network's smallest burn is 0.02 ROOT. Enter that or more.");
  expect(burnProblem("0.02", minimum)).toBeNull();
  expect(burnProblem("5", minimum)).toBeNull();
  expect(burnProblem("0.01", null)).toBeNull();
  expect(burnProblem("abc", minimum)).toMatch(/amount/i);
});

test("a review never says '1 base units': one unit is singular and a burn is written in ROOT", () => {
  expect(shownRow({ label: "Burned", value: "1 base units" }, { value: "0.000000000000000001", symbol: "ROOT" }).value).toBe("0.000000000000000001 ROOT");
  expect(shownRow({ label: "Other", value: "1 base units" }).value).toBe("1 base unit");
  expect(shownRow({ label: "Other", value: "12 base units" }).value).toBe("12 base units");
  expect(shownRow({ label: "Memo", value: "no memo" }).value).toBe("no memo");
});

const EARLIER = "ee".repeat(32);

test("a burn opened while an earlier send of the wallet is unsettled shows the warning on the form and on the review", async () => {
  holdUnresolved(FUNDED_ADDRESS, EARLIER, pin);
  const { props, command } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" } });
  render(<BurnPage {...props} />);
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  // Settled by an admitted send: the result carries no warning and the record is cleared.
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "View activity" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBeUndefined();
  expect(command.mock.calls.map(call => call[0])).toContain("id_signed_submit");
});

test("a burn without an unsettled send shows no warning", async () => {
  const { props } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" } });
  render(<BurnPage {...props} />);
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("after a send that got no answer and Do not send, the next review of a burn still shows the warning", async () => {
  const { props, command } = testOperationScreen({ kind: "burn", operation: { amount: "1000000000000000000" } });
  const normal = command.getMockImplementation()!;
  command.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "id_signed_submit") throw new PqError("Timeout", "no answer");
    return normal(name, args);
  });
  render(<BurnPage {...props} />);
  fireEvent.change(screen.getByLabelText("Amount in ROOT"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  fireEvent.click(await screen.findByRole("button", { name: "Do not send" }));
  await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED));
  fireEvent.click(await screen.findByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
});
