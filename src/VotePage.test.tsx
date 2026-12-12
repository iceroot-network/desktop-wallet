// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { VotePage, voteGuidance } from "./VotePage";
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
  expect(screen.getByRole("progressbar", { name: "Selected validators" }).getAttribute("aria-valuetext")).toBe("1 selected, minimum 2, maximum 3");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /^balsam/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(within(screen.getByLabelText("What you sign")).getAllByText("5000 basis points")).toHaveLength(2);
  expect(screen.getByText("Validator addresses · 2").closest("details")?.textContent).toContain("address of alder");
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

test("the picker finds validators by name or address, counts the choice and says why Review waits", async () => {
  const { props } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  expect(screen.getByText("0 selected of 2")).toBeTruthy();
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  const guidance = screen.getByText("Select 2 more. Minimum 2 validators needed.");
  expect(guidance.getAttribute("role")).toBe("status");
  expect(review.previousElementSibling).toBe(guidance);
  expect(review.getAttribute("aria-describedby")).toBe(guidance.id);
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Find a validator"), { target: { value: "BAL" } });
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^balsam/ }));
  expect(screen.getByText("1 selected of 2 · 1 shown")).toBeTruthy();
  expect(screen.getByText("Select 1 more. Minimum 2 validators needed.")).toBe(guidance);
  // The choice survives the filter, and the address finds a validator too.
  fireEvent.change(screen.getByLabelText("Find a validator"), { target: { value: "address of alder" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect(guidance.textContent).toBe("");
  expect(review.hasAttribute("aria-describedby")).toBe(false);
  expect(review.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Find a validator"), { target: { value: "zzz" } });
  expect(screen.getByText(/No validator matches/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear choice" }));
  expect(screen.getByText(/^0 selected of 2/)).toBeTruthy();
  expect(screen.getByText("Select 2 more. Minimum 2 validators needed.")).toBe(guidance);
  expect(review.disabled).toBe(true);
});

test("voteGuidance names the number missing or in excess", () => {
  const rules = { minEntries: 20, maxEntries: 25, maxBasisPointsPerValidator: 500 };
  expect(voteGuidance(18, rules, "x")).toBe("Select 2 more.\nMinimum 20 validators needed.");
  expect(voteGuidance(0, { ...rules, minEntries: 1 }, "x")).toBe("Select 1 more.\nMinimum 1 validator needed.");
  expect(voteGuidance(27, rules, "x")).toBe("Review needs at most 25 validators: remove 2.");
  expect(voteGuidance(20, rules, null)).toBeNull();
  expect(voteGuidance(20, rules, "Each validator can receive at most 5% of your vote. Choose more validators.")).toBe("Each validator can receive at most 5% of your vote. Choose more validators.");
});

test("the voting table shows the current vote, edits it across pages and filters and restores it on cancel", async () => {
  const { props, command } = testOperationScreen({});
  const validators = [...options.validators, ...Array.from({ length: 26 }, (_, index) => {
    const name = "pine" + String.fromCharCode(97 + index);
    return { name, address: "address of " + name };
  })];
  props.operations.votingOptions.mockResolvedValue({ ...options, validators });
  render(<VotePage {...props} canSign />);
  const alder = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^alder/ });
  expect(alder.checked).toBe(true);
  fireEvent.click(alder);
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  const tree = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /^pine/ })[0];
  fireEvent.click(tree);
  const treeName = tree.getAttribute("aria-label")!;
  fireEvent.click(screen.getByRole("button", { name: /^Selected/ }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: treeName }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^alder/ }).checked).toBe(true);
  expect(command).not.toHaveBeenCalled();
});

test("selecting the page respects the relay maximum and exact remainder, and never submits on search", async () => {
  const { props, command } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: [...options.validators,
    { name: "birch", address: "address of birch" }, { name: "lily", address: "address of lily" }] });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  expect(screen.getByText("3 selected of 4")).toBeTruthy();
  expect(screen.getByText("33.33% – 33.34%")).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^lily/ }).disabled).toBe(true);
  expect(fireEvent.keyDown(screen.getByLabelText("Find a validator"), { key: "Enter" })).toBe(false);
  expect(command).not.toHaveBeenCalled();
});

test("a view-only wallet can inspect a full address without offering selection or review", async () => {
  const { props, command } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign={false} signingPrompt={<p>Choose another wallet.</p>} />);
  fireEvent.click(await screen.findByRole("button", { name: "Details for alder" }));
  expect(within(screen.getByRole("dialog")).getByText("address of alder")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Select validator|Deselect validator/ })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
  expect(command).not.toHaveBeenCalled();
});
