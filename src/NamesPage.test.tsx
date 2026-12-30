// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NamesPage } from "./NamesPage";
import { ChainError } from "./heartwood";
import { toPqError } from "./pqKeys";
import { openHeartwood } from "./heartwoodNetwork";
import { walletOperations } from "./walletOperations";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { TEST_MILESTONE, testOperationScreen } from "./test/operationScreen";

afterEach(cleanup);

const identity = { name: null, vote: [], validator: false, nonce: 0n };
test("pasting a full field does not shorten a new registered name", async () => {
  const { props } = testOperationScreen({ kind: "name-register" });
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Register a name" }));
  const input = screen.getByLabelText<HTMLInputElement>("Name");
  const full = "evergreen" + "a".repeat(11);
  fireEvent.paste(input, { clipboardData: { getData: () => " " + full + " " } });
  expect(input.value).toBe(full);
  input.setSelectionRange(4, 5);
  fireEvent.paste(input, { clipboardData: { getData: () => "z" } });
  expect(input.value).toBe(full.slice(0, 4) + "z" + full.slice(5));
  input.select();
  fireEvent.paste(input, { clipboardData: { getData: () => full + "x" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
});

const other = "claimant address";

test.each([
  ["name_taken", "That name is already taken. Choose another name."],
  ["name_reserved", "That name is reserved. Choose another name."],
  ["name_banned", "That name is not allowed. Choose another name."],
  ["name_forbidden_substring", "That name contains a word that is not allowed. Choose another name."],
  ["already_has_name", "This account already has a name."],
  ["temporary", null],
] as const)("registration handles the relay result %s without a second signature", async (code, sentence) => {
  const { props, command } = testOperationScreen({ kind: "name-register", operation: { name: "alder" } });
  props.operations.identity.mockResolvedValue(identity);
  const run = command.getMockImplementation()!;
  command.mockImplementation(async (name, args) => {
    if (name === "id_signed_submit") {
      const details = code === "temporary" ? { reason: "pool_full" } : { refusal: code };
      throw toPqError({ code: "NotSent", details }, "send");
    }
    return run(name, args);
  });
  render(<NamesPage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Register a name" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "alder" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  const alert = await screen.findByRole("alert");
  const submissions = () => command.mock.calls.filter(([name]) => name === "id_signed_submit");
  expect(submissions()).toHaveLength(1);
  if (sentence) {
    expect(alert.textContent).toContain(sentence);
    expect(alert.textContent).not.toContain(code);
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("alder");
    expect(screen.getByRole("button", { name: "Review transaction" })).toBeTruthy();
    expect(command).toHaveBeenCalledWith("id_signed_release", { signed: 9 });
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(submissions()).toHaveLength(2));
    expect(submissions()[1]).toEqual(submissions()[0]);
    expect(command).not.toHaveBeenCalledWith("id_signed_release", expect.anything());
  }
  expect(command.mock.calls.filter(([name]) => name === "id_draft_sign")).toHaveLength(1);
  expect(command.mock.calls.filter(([name]) => name === "id_draft_name_register")).toHaveLength(1);
});

test.each(["register", "claim"])("native cost includes the name surcharge for %s on both checks", async action => {
  const register = action === "register";
  const permission = { name: "alder", holder: other, holderNonce: "1", expiry: 20 };
  const fee = "125000031250000000000";
  const { props, command } = testOperationScreen({ kind: register ? "name-register" : "name-claim", fee, feeFloor: fee,
    operation: register ? { name: permission.name } : permission }, "testnet");
  props.operations.identity.mockResolvedValue(identity);
  const balance = props.operations.balance;
  balance.mockResolvedValue(BigInt(fee) - 1n);
  render(<NamesPage {...props} canSign privateMode />);
  fireEvent.click(await screen.findByRole("button", { name: register ? "Register a name" : "Claim a name" }));
  const value = register ? "alder" : JSON.stringify({ ...permission, claimant: FUNDED_ADDRESS, signature: "fixture" });
  fireEvent.change(screen.getByLabelText(register ? "Name" : "Signed permission"), { target: { value } });
  const review = () => fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  review();
  const text = "There is not enough tROOT to cover the network fee.";
  expect((await screen.findByRole("alert")).textContent).toContain(text);
  balance.mockResolvedValueOnce(BigInt(fee));
  review();
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toContain(text);
  expect(balance).toHaveBeenCalledTimes(3);
  expect(command.mock.calls.map(([key]) => key)).not.toContain("id_draft_sign");
});

test("register reviews the typed name before any signing", async () => {
  const fee = "125000031250000000000";
  const { props, command } = testOperationScreen({ kind: "name-register", fee, feeFloor: fee, operation: { name: "alder" } });
  props.operations.balance.mockResolvedValue(BigInt(fee));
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

test.each([
  ["stale-authorization", "The holder’s account has changed. Ask for a new permission."],
  ["authorization-expired", "This permission has expired. Ask for a new permission."],
  ["claim-not-first", "Claiming a name must be this account’s first transaction."],
  ["nonce-exhausted", "This account cannot send another transaction."],
  ["unknown", "The transfer could not be put together."],
] as const)("a rejected name claim explains the builder result %s", async (problem, sentence) => {
  const permission = { name: "alder", holder: other, holderNonce: "1", expiry: 20 };
  const { props, command } = testOperationScreen({ kind: "name-claim", operation: permission });
  props.operations.identity.mockResolvedValue(identity);
  const run = command.getMockImplementation()!;
  command.mockImplementation(async (name, args) => {
    if (name === "id_draft_name_claim") throw toPqError({ code: "BuildRefused", details: { problem } });
    return run(name, args);
  });
  render(<NamesPage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Claim a name" }));
  const signed = JSON.stringify({ ...permission, claimant: FUNDED_ADDRESS, signature: "fixture" });
  fireEvent.change(screen.getByLabelText("Signed permission"), { target: { value: signed } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toContain(sentence);
  const calls = command.mock.calls.map(([name]) => name);
  expect(calls).toContain("id_draft_name_claim");
  expect(calls).not.toContain("id_draft_sign");
  expect(calls).not.toContain("id_signed_submit");
});

test("claim reviews the permission holder, recipient and expiry", async () => {
  const permission = { name: "alder", holder: other, holderNonce: "1", expiry: 20 };
  const signed = JSON.stringify({ ...permission, claimant: FUNDED_ADDRESS, signature: "fixture" });
  const fee = "125000031250000000000";
  const { props, command } = testOperationScreen({ kind: "name-claim", fee, feeFloor: fee, operation: permission }, "testnet");
  props.operations.balance.mockResolvedValue(BigInt(fee));
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Claim a name" }));
  expect(await screen.findByText("Claiming a name costs 125 tROOT plus the network fee.")).toBeTruthy();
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

test.each(["before review", "before signing", "confirmed after review"])("a holder transaction %s stops name permission", async timing => {
  const { props, command } = testOperationScreen({ kind: "name-authorization", name: "alder", holder: FUNDED_ADDRESS, claimant: other, holderNonce: "1", expiry: 30 });
  props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 1n });
  const setting = { kind: "custom" as const, relay: RELAY_BASE, indexer: INDEXER_BASE,
    chainId: String(RECORDED.configuration.chain_id), nethash: RECORDED.configuration.genesis_hash };
  const holder = { ...RECORDED.details, block_identifier: { ...RECORDED.details.block_identifier, index: 20 },
    nonce: "1", mempool_nonce: timing === "before review" ? "2" : "1" };
  const { net } = await openHeartwood(setting, replay({ "/account/details": () => holder }).post);
  const account = walletOperations(net, setting, "profile", { id: "holder", name: "Holder", kind: "phrase", address: FUNDED_ADDRESS, createdAt: "" });
  props.operations.accountNonces.mockImplementation(async claimant =>
    claimant === undefined ? account.accountNonces() : { nonce: 0n, mempoolNonce: 0n, height: 20 });
  render(<NamesPage {...props} canSign height={20n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
  fireEvent.change(screen.getByLabelText("New holder address"), { target: { value: other } });
  fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "30" } });
  fireEvent.click(screen.getByRole("button", { name: "Review permission" }));
  if (timing !== "before review") {
    const sign = await screen.findByRole("button", { name: "Sign permission" });
    holder.mempool_nonce = "2";
    if (timing === "confirmed after review") holder.nonce = "2";
    fireEvent.click(sign);
  }
  const message = (await screen.findByRole("alert")).textContent;
  expect(message).toContain(timing === "confirmed after review" ? "Review the permission again" : "You have a transaction waiting to confirm. Give the permission once it is in a block.");
  const calls = command.mock.calls.map(call => call[0]);
  if (timing === "before review") expect(calls).not.toContain("id_draft_name_authorization");
  expect(calls).not.toContain("id_name_authorization_sign");
  expect(screen.queryByLabelText("Signed name permission")).toBeNull();
});

test.each(["used", "pending", "unavailable", "changed", "pending after review", "unreadable after review", "fresh"] as const)(
  "permission verifies the new holder only on review and signing (%s)", async condition => {
    const { props, command } = testOperationScreen({ kind: "name-authorization", name: "alder", holder: FUNDED_ADDRESS, claimant: other, holderNonce: "1", expiry: 30 });
    props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 1n });
    let checks = 0;
    props.operations.accountNonces.mockImplementation(async (address?: string) => {
      if (address === undefined) return { nonce: 1n, mempoolNonce: 1n, height: 20 };
      expect(address).toBe(other);
      checks++;
      if (condition === "unavailable" || (condition === "unreadable after review" && checks > 1)) throw new Error("Unable to read");
      const nonce = condition === "used" || (condition === "changed" && checks > 1) ? 1n : 0n;
      const pending = condition === "pending" || (condition === "pending after review" && checks > 1);
      return { nonce, mempoolNonce: pending ? 1n : nonce, height: 20 };
    });
    render(<NamesPage {...props} canSign height={20n} />);
    fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
    const address = screen.getByLabelText("New holder address");
    fireEvent.change(address, { target: { value: "partial" } });
    fireEvent.change(address, { target: { value: " " + other + " " } });
    fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "30" } });
    expect(props.operations.accountNonces).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review permission" }));
    const before = condition === "used" || condition === "pending" || condition === "unavailable";
    await waitFor(() => expect(screen.queryByRole("button", { name: "Sign permission" }) ?? screen.queryByRole("alert")).toBeTruthy());
    expect(checks).toBe(1);
    if (before) {
      expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_name_authorization");
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Sign permission" }));
    }
    if (condition === "fresh") {
      expect(await screen.findByLabelText("Signed name permission")).toBeTruthy();
    } else {
      const message = condition === "used" || condition === "changed"
        ? "The new holder has already sent a transaction. Choose an account that has never sent one."
        : condition.startsWith("pending")
          ? "The new holder has a pending transaction. Check the account again before giving permission."
          : "Could not verify the new holder. Please try again.";
      expect((await screen.findByRole("alert")).textContent).toContain(message);
      expect(screen.queryByLabelText("Signed name permission")).toBeNull();
    }
    expect(checks).toBe(before ? 1 : 2);
    expect(command.mock.calls.filter(([name]) => name === "id_name_authorization_sign")).toHaveLength(condition === "fresh" ? 1 : 0);
    expect(command.mock.calls.map(([name]) => name)).not.toContain("id_signed_submit");
  },
);

test.each(["holder", "claimant", "page", "before review", "last usable block"] as const)(
  "reviewed permission expiry follows the latest block from %s", async source => {
    const { props, command } = testOperationScreen({ kind: "name-authorization", name: "alder", holder: FUNDED_ADDRESS, claimant: other, holderNonce: "1", expiry: 30 });
    props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 1n });
    let tip = source === "before review" ? 29 : 20;
    props.operations.accountNonces.mockImplementation(async address => address === undefined
      ? { nonce: 1n, mempoolNonce: 1n, height: source === "claimant" ? 20 : tip }
      : { nonce: 0n, mempoolNonce: 0n, height: source === "holder" ? 20 : tip });
    const { rerender } = render(<NamesPage {...props} canSign height={20n} />);
    fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
    fireEvent.change(screen.getByLabelText("New holder address"), { target: { value: other } });
    fireEvent.change(screen.getByLabelText("Expiry block"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Review permission" }));
    if (source !== "before review") {
      const sign = await screen.findByRole("button", { name: "Sign permission" });
      if (source === "page") rerender(<NamesPage {...props} canSign height={29n} />);
      else tip = source === "last usable block" ? 28 : 29;
      fireEvent.click(sign);
    }
    if (source === "last usable block") {
      expect(await screen.findByLabelText("Signed name permission")).toBeTruthy();
    } else {
      await waitFor(() => expect(screen.queryAllByText(/whole block number after the next block/).length).toBeGreaterThan(0));
      expect(command.mock.calls.some(([key]) => key === "id_name_authorization_sign")).toBe(false);
      if (source === "before review") expect(command.mock.calls.some(([key]) => key === "id_draft_name_authorization")).toBe(false);
    }
  },
);

test("name permission is signed separately and can be copied without a broadcast", async () => {
  const { props, command } = testOperationScreen({ kind: "name-authorization", name: "alder", holder: FUNDED_ADDRESS, claimant: other, holderNonce: "1", expiry: 30 });
  props.operations.identity.mockResolvedValue({ ...identity, name: "alder", nonce: 1n });
  render(<NamesPage {...props} canSign height={20n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Give permission to claim a name" }));
  expect(await screen.findByText(/The new holder pays 125 ROOT/)).toBeTruthy();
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
  expect(await screen.findByText("Registering a name costs 125 ROOT plus the network fee.")).toBeTruthy();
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

const schedule = (addonBytes: unknown) => ({ ...TEST_MILESTONE, "dynamicFees.addonBytes": addonBytes });

test.each(["restore", "leave", "limit"])("missed settings can recover on a later block after the delayed retry (%s)", async mode => {
  const { props } = testOperationScreen({}, "testnet");
  props.operations.identity.mockResolvedValue(identity);
  const failure = mode === "limit"
    ? new ChainError("rate-limited", "Unavailable", { status: 429, retryAfterSeconds: 15 })
    : new Error("offline");
  const read = vi.spyOn(props.operations, "read").mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(failure);
  vi.useFakeTimers();
  try {
    const renderPage = (height: bigint) => <NamesPage {...props} height={height} canSign />;
    const page = render(renderPage(1n));
    await act(async () => {});
    await act(async () => { page.rerender(renderPage(2n)); });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText(/The registration fee could not be read/).length).toBeGreaterThan(0);
    await act(async () => { page.rerender(renderPage(3n)); });
    await act(async () => { page.rerender(renderPage(4n)); });
    if (mode === "leave") page.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(mode === "limit" ? 14_999 : 4_999); });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    if (mode !== "leave") {
      expect(screen.getByText("Registering a name costs 125 tROOT plus the network fee.")).toBeTruthy();
      await act(async () => { page.rerender(renderPage(5n)); });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(read).toHaveBeenCalledTimes(mode === "leave" ? 2 : 3);
  } finally { vi.useRealTimers(); }
});

test.each(["recover", "leave", "switch"] as const)("name settings retry only once on the original network (%s)", async mode => {
  const { props } = testOperationScreen({}, "testnet");
  props.operations.identity.mockResolvedValue(identity);
  const read = vi.spyOn(props.operations, "read").mockRejectedValueOnce(new Error("offline"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = render(<NamesPage {...props} canSign />);
    await act(async () => {});
    expect(screen.getAllByText(/The registration fee could not be read/).length).toBeGreaterThan(0);
    expect(read).toHaveBeenCalledTimes(1);
    if (mode === "leave") page.unmount();
    if (mode === "switch") {
      const other = testOperationScreen({}, "devnet");
      other.props.operations.identity.mockResolvedValue(identity);
      await act(async () => { page.rerender(<NamesPage {...other.props} canSign />); });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(read).toHaveBeenCalledTimes(mode === "recover" ? 2 : 1);
    if (mode !== "leave") {
      const unit = mode === "switch" ? "ROOT" : "tROOT";
      expect(screen.getByText(`Registering a name costs 125 ${unit} plus the network fee.`)).toBeTruthy();
    }
  } finally { vi.useRealTimers(); }
});

test("the registration fee is read from the network and stated before the name field", async () => {
  const { props } = testOperationScreen({}, "testnet");
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  // On the Names page itself, before the form is opened.
  const landing = await screen.findByText("Registering a name costs 125 tROOT plus the network fee.");
  expect(landing).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Register a name" }));
  const fee = await screen.findAllByText("Registering a name costs 125 tROOT plus the network fee.");
  expect(fee).toHaveLength(1);
  const field = screen.getByLabelText("Name");
  expect(fee[0]!.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("the fee follows the network's schedule and is never a fixed number", async () => {
  const { props } = testOperationScreen({}, "testnet", schedule({ nameRegister: 8_000_000, nameClaim: 2_000_000 }));
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  expect(await screen.findByText("Registering a name costs 250 tROOT plus the network fee.")).toBeTruthy();
  expect(screen.getByText("Claiming a name costs 62.5 tROOT plus the network fee.")).toBeTruthy();
  expect(screen.queryByText(/125/)).toBeNull();
});

test.each([["permission", false], ["claim", false], ["permission", true], ["claim", true]] as const)("unknown name costs explain the right payer for %s (read failed %s)", async (mode, failed) => {
  const { props, command } = testOperationScreen({}, "testnet", { blockTime: 8 });
  if (failed) vi.spyOn(props.operations, "read").mockRejectedValue(new Error("unavailable"));
  const give = mode === "permission";
  props.operations.identity.mockResolvedValue(give ? { ...identity, name: "alder", nonce: 1n } : identity);
  render(<NamesPage {...props} canSign height={20n} />);
  const message = give ? "You pay nothing to give permission. The new holder pays the fees when they claim the name." : "The claim fee could not be read. You will see the full fee before you sign.";
  const action = await screen.findByRole("button", { name: give ? "Give permission to claim a name" : "Claim a name" });
  if (!give) {
    await screen.findByText(message);
    expect(screen.getAllByText(/The registration fee could not be read/)).toHaveLength(1);
  }
  fireEvent.click(action);
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByText(/The registration fee could not be read/)).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test("a network that states no fee schedule says so instead of showing a number", async () => {
  const { props } = testOperationScreen({}, "testnet", { blockTime: 8 });
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  expect((await screen.findAllByText("The registration fee could not be read. You will see the full fee before you sign.")).length).toBeGreaterThan(0);
  expect(screen.queryByText(/costs/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Register a name" }));
  expect(screen.getAllByText("The registration fee could not be read. You will see the full fee before you sign.").length).toBeGreaterThan(0);
  expect(screen.queryByText(/125/)).toBeNull();
});

test("a network that adds no fee for a name says so", async () => {
  const { props } = testOperationScreen({}, "testnet", schedule({}));
  props.operations.identity.mockResolvedValue(identity);
  render(<NamesPage {...props} canSign />);
  expect((await screen.findAllByText("This network adds no extra fee for a name. You pay the network fee.")).length).toBeGreaterThan(0);
});
