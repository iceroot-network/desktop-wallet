// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BurnPage, burnProblem } from "./BurnPage";
import { shownRow } from "./WalletOperationFlow";
import { askedOnLock } from "./onLock";
import { testOperationScreen } from "./test/operationScreen";

afterEach(cleanup);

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
