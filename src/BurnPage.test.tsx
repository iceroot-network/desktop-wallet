// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BurnPage } from "./BurnPage";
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
  expect(await screen.findByText("1000000000000000000 base units")).toBeTruthy();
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
