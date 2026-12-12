// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { NamesPage } from "./NamesPage";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
import { testOperationScreen } from "./test/operationScreen";

afterEach(cleanup);

const identity = { name: null, vote: [], validator: false, nonce: 0n };
const other = "claimant address";

test("register reviews the typed name before any signing", async () => {
  const fee = "125000031250000000000";
  const { props, command } = testOperationScreen({ kind: "name-register", fee, feeFloor: fee, operation: { name: "alder" } });
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  expect(await screen.findByRole("heading", { name: "Ready to name your wallet?" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Example name" }).textContent).toContain("everpine");
  fireEvent.click(await screen.findByRole("button", { name: "Register a name" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alder" } });
  expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "alder" } });
  expect(screen.getByRole("group", { name: "Name preview" }).textContent).toContain("alder");
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_name_register");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(within(screen.getByLabelText("What you sign")).getByText("alder")).toBeTruthy();
  expect(screen.getByText("Includes the name registration surcharge.")).toBeTruthy();
  expect(screen.getByText("Total leaving the account").nextElementSibling?.textContent).toBe("125.00003125 ROOT");
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
});

test("claim reviews the permission holder, recipient and expiry", async () => {
  const permission = { name: "alder", holder: other, holderNonce: "1", expiry: 20 };
  const signed = JSON.stringify({ ...permission, claimant: FUNDED_ADDRESS, signature: "fixture" });
  const fee = "125000031250000000000";
  const { props, command } = testOperationScreen({ kind: "name-claim", fee, feeFloor: fee, operation: permission }, "testnet");
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Claim a name" }));
  expect(screen.getByText("Claim costs 125 tROOT plus the network fee.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Signed permission"), { target: { value: signed } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText("Includes the name claim surcharge.")).toBeTruthy();
  expect(review.getByText("Total leaving the account").nextElementSibling?.textContent).toBe("125.00003125 tROOT");
  expect(review.getByText("New holder").nextElementSibling?.textContent).toBe(FUNDED_ADDRESS);
  expect(review.getByText("Current holder").nextElementSibling?.textContent).toBe(other);
  expect(review.getByText("Expires at block").nextElementSibling?.textContent).toBe("20");
  expect(command).toHaveBeenCalledWith("id_draft_name_claim", { link: 3, key: 2, authorization: signed, memo: null });
});

test("name permission is signed separately and can be copied without a broadcast", async () => {
  const { props, command } = testOperationScreen({ kind: "name-authorization", name: "alder", holder: FUNDED_ADDRESS, claimant: other, holderNonce: "1", expiry: 30 });
  props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 1n });
  render(<NamesPage {...props} canSign height={20n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
  expect(screen.getByText(/The new holder pays 125 ROOT/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("New holder address"), { target: { value: other } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "20" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review permission" }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Review permission" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign permission" }));
  const signed = await screen.findByLabelText<HTMLTextAreaElement>("Signed name permission");
  expect(JSON.parse(signed.value)).toMatchObject({ name: "alder", holder: FUNDED_ADDRESS, claimant: other, expiry: 30 });
  expect(screen.getByRole("button", { name: "Copy permission" })).toBeTruthy();
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_signed_submit");
});

test("a wallet with a used nonce cannot start a claim", async () => {
  const { props } = testOperationScreen({});
  props.operations.identity.mockResolvedValue({ ...identity, nonce: 1n });
  render(<NamesPage {...props} canSign />);
  expect(await screen.findByText(/Only a wallet that has never sent/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Claim a name" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Register a name" }));
  expect(screen.getByText("Registration costs 125 ROOT plus the network fee.")).toBeTruthy();
  expect(screen.getByText(/No expiry or renewal/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "aspen" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(false);
});

test("a validator sees their registered name without a transfer action", async () => {
  const { props } = testOperationScreen({});
  props.operations.identity.mockResolvedValue({ ...identity, name: "alder", validator: true, nonce: 3n });
  render(<NamesPage {...props} canSign />);
  expect((await screen.findByRole("group", { name: "Registered name" })).textContent).toContain("alder");
  expect(screen.getByText(/cannot be transferred/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("tracking a fresh address offers neither paid action", async () => {
  const { props } = testOperationScreen({});
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign={false} signingPrompt={<p>View only</p>} />);
  await screen.findByText("No public name yet");
  expect(screen.getByText("View only")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});
