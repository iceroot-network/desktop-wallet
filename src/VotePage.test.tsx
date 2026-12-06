// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { VotePage } from "./VotePage";
import { testOperationScreen } from "./test/operationScreen";

afterEach(cleanup);

const entries = [{ validator: "alder", basisPoints: 5000 }, { validator: "balsam", basisPoints: 5000 }];
const options = {
  rules: { minEntries: 2, maxEntries: 3, maxBasisPointsPerValidator: 5000 },
  validators: entries.map(({ validator }) => ({ name: validator, address: `address of ${validator}` })),
  identity: { vote: entries, validator: false, nonce: 1n, name: null },
};

test("voting requires the network minimum and reviews the exact shares", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /^balsam/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(within(screen.getByLabelText("What you sign")).getAllByText("5000 basis points")).toHaveLength(2);
  expect(command).toHaveBeenCalledWith("id_draft_vote", { link: 3, key: 2, entries: JSON.stringify(entries), memo: null });
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
});

test("withdrawal shows the current vote and drafts an empty replacement", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries: [] } });
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Withdraw vote" }));
  expect(screen.getByText(/Withdrawing removes your current vote/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(within(screen.getByLabelText("What you sign")).getByText("Withdraw vote")).toBeTruthy();
  expect(command).toHaveBeenCalledWith("id_draft_vote", { link: 3, key: 2, entries: "[]", memo: null });
});

test("a validator account sees the current vote without either signing action", async () => {
  const { props } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({ ...options, identity: { ...options.identity, validator: true } });
  render(<VotePage {...props} canSign />);
  expect(await screen.findByText("Validator accounts cannot vote.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Vote for validators" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Withdraw vote" })).toBeNull();
});
