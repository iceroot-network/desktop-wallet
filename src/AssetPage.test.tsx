// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountOperations } from "./walletOperations";
import { AssetPage } from "./AssetPage";
import { FUNDED_ADDRESS, RECORDED } from "./test/heartwoodReplay";
import { testOperationScreen } from "./test/operationScreen";

afterEach(cleanup);

const asset = { id: "a".repeat(64), symbol: "GOLD", decimals: 2, balance: 1205n };

test("the asset page displays the exact balance and reviews a multi-recipient transfer", async () => {
  const outputs = [{ address: FUNDED_ADDRESS, amount: "5" }, { address: "other recipient", amount: "110" }];
  const { props, command } = testOperationScreen({ kind: "transfer", operation: { asset: asset.id, outputs } });
  props.operations.assetBalances.mockResolvedValue([asset]);
  render(<AssetPage {...props} canSign privateMode={false}><p>ROOT balance panel</p></AssetPage>);
  expect(await screen.findByText("12.05")).toBeTruthy();
  expect(screen.getByText("ROOT balance panel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send GOLD" }));
  expect(screen.getByText("Fee is paid in ROOT.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add recipient" }));
  fireEvent.change(screen.getByLabelText("Recipient 1 address"), { target: { value: FUNDED_ADDRESS } });
  fireEvent.change(screen.getByLabelText("Amount in GOLD for recipient 1"), { target: { value: "0.05" } });
  fireEvent.change(screen.getByLabelText("Recipient 2 address"), { target: { value: "other recipient" } });
  fireEvent.change(screen.getByLabelText("Amount in GOLD for recipient 2"), { target: { value: "1.1" } });
  props.operations.balance.mockResolvedValueOnce(999n).mockResolvedValueOnce(1000n);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByText(insufficientFee);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText(asset.id)).toBeTruthy();
  expect(review.getByText("0.05 GOLD · 5 base units")).toBeTruthy();
  expect(review.getByText("1.1 GOLD · 110 base units")).toBeTruthy();
  expect(review.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
  expect(review.getByText("Total ROOT leaving the account").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
  expect(command).toHaveBeenCalledWith("id_draft_asset_transfer", { link: 3, key: 2, asset: asset.id, outputs: JSON.stringify(outputs), memo: null });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("If included, 1.15 GOLD will be sent. Network fee: 0.000000000000001 ROOT.")).toBeTruthy();
});

test.each(["SILVER", "GOLD"])("each operation identifies its asset when the other asset is %s", async symbol => {
  const { props } = testOperationScreen({});
  const other = { ...asset, id: "b".repeat(64), symbol };
  props.operations.assetBalances.mockResolvedValue([asset, other]);
  render(<AssetPage {...props} account={props.operations as unknown as AccountOperations} canSign privateMode={false}>ROOT balance panel</AssetPage>);
  await screen.findByText(other.id);
  for (const item of [asset, other]) {
    for (const name of [`Send ${item.symbol}`, `Burn ${item.symbol}`, `Take ${item.symbol} out of this network`, `Manage ${item.symbol} authority`]) {
      expect(screen.getByRole("button", { name, description: item.id })).toBeTruthy();
    }
  }
});

test("a tracked wallet can read concealed balances but cannot send", async () => {
  const { props } = testOperationScreen({});
  props.operations.assetBalances.mockResolvedValue([asset]);
  render(<AssetPage {...props} canSign={false} privateMode>ROOT balance panel</AssetPage>);
  expect(await screen.findByText("••••")).toBeTruthy();
  expect(screen.queryByText("12.05")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send GOLD" })).toBeNull();
});

test("a failed asset read can be retried", async () => {
  const { props } = testOperationScreen({});
  props.operations.assetBalances.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce([]);
  render(<AssetPage {...props} canSign privateMode={false}>ROOT balance panel</AssetPage>);
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("This wallet has no asset balances.")).toBeTruthy();
});

async function assetSend(privateMode = false) {
  const details = {
    kind: "transfer", operation: { asset: asset.id, outputs: [{ address: FUNDED_ADDRESS, amount: "1205" }] },
    memo: "", fee: "1000", feeFloor: "1000",
  };
  const screenData = testOperationScreen(details);
  const { props } = screenData;
  props.operations.assetBalances.mockResolvedValue([{ ...asset, id: "b".repeat(64), balance: 23n }, asset]);
  const view = render(<AssetPage {...props} canSign privateMode={privateMode}>Wallet</AssetPage>);
  fireEvent.click(await screen.findByRole("button", { name: "Send GOLD", description: asset.id }));
  expect(button("Max").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: FUNDED_ADDRESS } });
  return { ...screenData, details, operations: props.operations, view };
}

const amount = () => screen.getByLabelText<HTMLInputElement>("Amount in GOLD").value;
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

test("Max for an asset fills all units by id, quotes the ROOT fee separately and rebuilds on memo edits and review", async () => {
  const { command, details, operations } = await assetSend(true);
  expect(button("Max").getAttribute("aria-describedby")).toBe(screen.getByText(/Max will show the amount/).id);
  expect(document.body.textContent).not.toContain("12.05");
  fireEvent.click(button("Max"));
  await screen.findByText(/The 0\.000000000000001 ROOT fee comes from your ROOT balance/);
  expect(amount()).toBe("12.05");
  expect(operations.balance).toHaveBeenCalledTimes(1);
  expect(command).toHaveBeenCalledWith("id_draft_asset_transfer", { link: 3, key: 2, asset: asset.id, outputs: JSON.stringify(details.operation.outputs), memo: null });
  expect(command).toHaveBeenCalledWith("id_draft_release", { draft: 7 });
  details.fee = details.feeFloor = "1500";
  details.memo = "three";
  fireEvent.change(screen.getByLabelText(/Memo/), { target: { value: "three" } });
  expect(amount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  await screen.findByText(/The 0\.0000000000000015 ROOT fee/);
  expect(amount()).toBe("12.05");
  details.fee = details.feeFloor = "2000";
  fireEvent.click(button("Review transaction"));
  await screen.findByText(/balance or fee changed/);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(amount()).toBe("12.05");
  expect(screen.getByText(/The 0\.000000000000002 ROOT fee/)).toBeTruthy();
  operations.assetBalances.mockResolvedValue([{ ...asset, balance: 1206n }]);
  details.operation.outputs[0].amount = "1206";
  fireEvent.click(button("Review transaction"));
  await waitFor(() => expect(amount()).toBe("12.06"));
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(command.mock.calls.filter(([name]) => name === "id_draft_release")).toHaveLength(4);
  fireEvent.click(button("Review transaction"));
  const facts = within(await screen.findByLabelText("What you sign"));
  expect(facts.getByText("12.06 GOLD · 1206 base units")).toBeTruthy();
  expect(facts.getByText("three")).toBeTruthy();
  expect(facts.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000002 ROOT");
  expect(operations.balance).toHaveBeenCalledTimes(5);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
  fireEvent.click(button("Sign and send"));
  expect(await screen.findByText("If included, 12.06 GOLD will be sent. Network fee: 0.000000000000002 ROOT.")).toBeTruthy();
});

test("asset amount errors name the visible recipient, follow removal and clear after correction", async () => {
  const { command } = await assetSend();
  fireEvent.click(button("Add recipient"));
  fireEvent.click(button("Add recipient"));
  const row = screen.getByLabelText("Amount in GOLD for recipient 3");
  fireEvent.change(row, { target: { value: "1.234" } });
  const precision = "Enter an amount with up to 2 decimal places.";
  expect(screen.getByText("Recipient 3: " + precision).id).toBe(row.getAttribute("aria-describedby"));
  expect(row.getAttribute("aria-invalid")).toBe("true");
  fireEvent.click(button("Remove recipient 2"));
  const moved = screen.getByLabelText("Amount in GOLD for recipient 2");
  expect(screen.getByText("Recipient 2: " + precision)).toBeTruthy();
  fireEvent.change(moved, { target: { value: "9".repeat(40) } });
  expect(screen.getByText("Recipient 2: The amount is too large.")).toBeTruthy();
  fireEvent.change(moved, { target: { value: "0" } });
  expect(screen.getByText("Recipient 2: The amount must be more than zero.")).toBeTruthy();
  fireEvent.change(moved, { target: { value: "1.23" } });
  expect(screen.queryByText(/^Recipient 2:/)).toBeNull();
  expect(moved.hasAttribute("aria-describedby")).toBe(false);
  expect(command.mock.calls.some(([key]) => key === "id_draft_asset_transfer")).toBe(false);
});

const insufficientFee = "You need at least the network fee in ROOT to send this asset.";

test.each([999n, 1000n, 1001n])("asset Max and manual entry agree at a ROOT balance of %s", async balance => {
  for (const useMax of [true, false]) {
    const { operations, command } = await assetSend();
    operations.balance.mockResolvedValue(balance);
    if (useMax) {
      fireEvent.click(button("Max"));
      if (balance >= 1000n) await waitFor(() => expect(amount()).toBe("12.05"));
    } else {
      fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "12.05" } });
    }
    if (!useMax || balance >= 1000n) fireEvent.click(button("Review transaction"));
    if (balance < 1000n) {
      expect(await screen.findByText(insufficientFee)).toBeTruthy();
      expect(screen.queryByLabelText("What you sign")).toBeNull();
      expect(amount()).toBe(useMax ? "" : "12.05");
      expect(command.mock.calls.some(([key]) => key === "id_draft_release")).toBe(true);
    } else {
      const facts = within(await screen.findByLabelText("What you sign"));
      expect(facts.getByText("12.05 GOLD · 1205 base units")).toBeTruthy();
      expect(facts.getByText("Fee").nextElementSibling?.textContent).toBe("0.000000000000001 ROOT");
    }
    expect(command.mock.calls.some(([key]) => key === "id_draft_sign")).toBe(false);
    cleanup();
  }
});

test("manual asset review checks the fee again after a refusal without losing the amount", async () => {
  const { operations, command } = await assetSend();
  operations.balance.mockResolvedValueOnce(999n).mockResolvedValueOnce(1000n);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "12.05" } });
  fireEvent.click(button("Review transaction"));
  await screen.findByText(insufficientFee);
  expect(amount()).toBe("12.05");
  fireEvent.click(button("Review transaction"));
  await screen.findByLabelText("What you sign");
  expect(screen.queryByText(insufficientFee)).toBeNull();
  expect(command.mock.calls.some(([key]) => key === "id_draft_sign")).toBe(false);
});

test("a failed fee balance read releases the draft and allows a fresh review", async () => {
  const { operations, command } = await assetSend();
  operations.balance.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce(1000n);
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "12.05" } });
  fireEvent.click(button("Review transaction"));
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(command.mock.calls.some(([key]) => key === "id_draft_release")).toBe(true);
  expect(amount()).toBe("12.05");
  fireEvent.click(button("Review transaction"));
  await screen.findByLabelText("What you sign");
  expect(operations.balance).toHaveBeenCalledTimes(2);
  expect(command.mock.calls.some(([key]) => key === "id_draft_sign")).toBe(false);
});

test("asset Max rejects a missing asset or ROOT below the fee and discards the draft", async () => {
  const { operations, command } = await assetSend();
  operations.balance.mockResolvedValueOnce(999n).mockResolvedValueOnce(1000n).mockResolvedValueOnce(999n);
  fireEvent.click(button("Max"));
  await screen.findByText(insufficientFee);
  expect(amount()).toBe("");
  fireEvent.click(button("Max"));
  await waitFor(() => expect(amount()).toBe("12.05"));
  fireEvent.click(button("Review transaction"));
  await screen.findByText(insufficientFee);
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(amount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  operations.assetBalances.mockResolvedValue([]);
  fireEvent.click(button("Max"));
  await screen.findByText(/no available balance of this asset/);
  expect(command.mock.calls.filter(([name]) => name === "id_draft_release")).toHaveLength(3);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});

test("adding an asset recipient clears Max and disables it, while manual amounts survive", async () => {
  await assetSend();
  fireEvent.click(button("Max"));
  await waitFor(() => expect(amount()).toBe("12.05"));
  fireEvent.click(button("Add recipient"));
  expect(button("Max").disabled).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>("Amount in GOLD for recipient 1").value).toBe("");
  fireEvent.click(button("Remove recipient 2"));
  expect(button("Max").disabled).toBe(false);
  await waitFor(() => expect(amount()).toBe("12.05"));
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "2" } });
  fireEvent.click(button("Add recipient"));
  expect(screen.getByLabelText<HTMLInputElement>("Amount in GOLD for recipient 1").value).toBe("2");
});

test("an asset quote cannot expose signing controls or fill a late result after lock", async () => {
  const { operations, lockAll, command } = await assetSend();
  let resolve!: (balance: bigint) => void;
  operations.balance.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  fireEvent.click(button("Max"));
  await waitFor(() => expect(operations.balance).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  await act(async () => { lockAll(); resolve(1001n); });
  expect(amount()).toBe("");
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});

test("an asset quote follows block fees and balances while late updates cannot replace a manual amount", async () => {
  const { operations, command, props, details, view } = await assetSend();
  fireEvent.click(button("Max"));
  await waitFor(() => expect(amount()).toBe("12.05"));
  operations.assetBalances.mockResolvedValue([{ ...asset, balance: 1266n }]);
  details.operation.outputs[0].amount = "1266";
  details.fee = details.feeFloor = "2000";
  view.rerender(<AssetPage {...props} canSign privateMode={false} height={4n}>Wallet</AssetPage>);
  await waitFor(() => expect(amount()).toBe("12.66"));
  expect(screen.getByText(/The 0\.000000000000002 ROOT fee/)).toBeTruthy();
  let resolve!: (balance: bigint) => void;
  operations.balance.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  view.rerender(<AssetPage {...props} canSign privateMode={false} height={5n}>Wallet</AssetPage>);
  await waitFor(() => expect(operations.balance).toHaveBeenCalledTimes(3));
  fireEvent.change(screen.getByLabelText("Amount in GOLD"), { target: { value: "2" } });
  await act(async () => { resolve(1n); });
  expect(amount()).toBe("2");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});

const firstHolder = RECORDED.validators.validators[0].address;
const newHolder = RECORDED.validators.validators[1].address;

async function namedAsset(outputs = [{ address: firstHolder, amount: "1205" }]) {
  const setup = testOperationScreen({ kind: "transfer", operation: { asset: asset.id, outputs } });
  const resolveName = vi.fn(async (_name: string): Promise<string | null> => firstHolder);
  const operations = { ...setup.props.operations, resolveName };
  operations.assetBalances.mockResolvedValue([asset]);
  render(<AssetPage {...setup.props} operations={operations} canSign privateMode={false}>Wallet</AssetPage>);
  fireEvent.click(await screen.findByRole("button", { name: "Send GOLD" }));
  return { ...setup, outputs, resolveName };
}

test("asset Max quotes only the resolved address, then confirms a holder change and signs the fresh address-only draft", async () => {
  const { resolveName, outputs, command } = await namedAsset();
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: "GENESISbr" } });
  expect(button("Max").disabled).toBe(true);
  expect((await screen.findByText("genesisbr")).parentElement?.textContent).toBe(`genesisbr → ${firstHolder}`);
  fireEvent.click(button("Max"));
  await waitFor(() => expect(amount()).toBe("12.05"));
  expect(command).toHaveBeenCalledWith("id_draft_asset_transfer", expect.objectContaining({ outputs: JSON.stringify(outputs) }));
  resolveName.mockResolvedValue(newHolder);
  outputs[0].address = newHolder;
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByLabelText("What you sign")).textContent).toContain(`genesisbr → ${newHolder}`);
  expect(screen.getByRole("alert").textContent).toContain(firstHolder);
  expect(button("Sign and send").disabled).toBe(true);
  expect(command).toHaveBeenCalledWith("id_draft_asset_transfer", expect.objectContaining({ outputs: JSON.stringify(outputs) }));
  fireEvent.click(screen.getByRole("checkbox", { name: /I checked the new address/ }));
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/If included, 12\.05 GOLD will be sent/);
  expect(resolveName.mock.calls).toEqual([["genesisbr"], ["genesisbr"], ["genesisbr"]]);
  expect(JSON.stringify(command.mock.calls)).not.toMatch(/genesisbr/i);
});

test("a changed name in a mixed asset payment vetoes signing until the new address is reviewed", async () => {
  const { resolveName, command, outputs } = await namedAsset([{ address: FUNDED_ADDRESS, amount: "5" }, { address: firstHolder, amount: "110" }]);
  fireEvent.click(button("Add recipient"));
  for (const [index, [recipient, value]] of [[FUNDED_ADDRESS, "0.05"], ["GenesisBR", "1.10"]].entries()) {
    fireEvent.change(screen.getByLabelText(`Recipient ${index + 1} address`), { target: { value: recipient } });
    fireEvent.change(screen.getByLabelText(`Amount in GOLD for recipient ${index + 1}`), { target: { value } });
  }
  await screen.findByText(firstHolder);
  expect(button("Max").disabled).toBe(true);
  fireEvent.click(button("Review transaction"));
  const previous = within(await screen.findByLabelText("What you sign"));
  expect(previous.getByText("To (1)").nextElementSibling?.textContent).toContain(FUNDED_ADDRESS);
  expect(previous.getByText("To (2)").nextElementSibling?.textContent).toContain(`genesisbr → ${firstHolder}`);
  resolveName.mockResolvedValue(newHolder);
  fireEvent.click(button("Sign and send"));
  expect((await screen.findByRole("alert")).textContent).toContain(newHolder);
  expect(button("Sign and send").disabled).toBe(true);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
  fireEvent.click(button("Edit details"));
  outputs[1].address = newHolder;
  fireEvent.click(button("Review transaction"));
  const current = within(await screen.findByLabelText("What you sign"));
  expect(current.getByText("To (2)").nextElementSibling?.textContent).toContain(`genesisbr → ${newHolder}`);
  expect(command).toHaveBeenCalledWith("id_draft_asset_transfer", expect.objectContaining({ outputs: JSON.stringify(outputs) }));
  fireEvent.click(button("Sign and send"));
  await screen.findByText(/If included, 1\.15 GOLD will be sent/);
  expect(command.mock.calls.filter(([name]) => name === "id_draft_sign")).toHaveLength(1);
});

test("asset Max clears a stale quote on a failed name check and waits for retry before updating again", async () => {
  const { resolveName, command } = await namedAsset();
  fireEvent.change(screen.getByLabelText("Recipient address"), { target: { value: "genesisbr" } });
  await screen.findByText(firstHolder);
  fireEvent.click(button("Max"));
  await waitFor(() => expect(amount()).toBe("12.05"));
  resolveName.mockResolvedValueOnce(null);
  fireEvent.click(button("Review transaction"));
  expect((await screen.findByRole("alert")).textContent).toContain("No registered name found");
  expect(amount()).toBe("");
  expect(screen.queryByText(firstHolder)).toBeNull();
  expect(button("Max").disabled).toBe(true);
  expect(button("Review transaction").disabled).toBe(true);
  fireEvent.click(button("Try again"));
  await waitFor(() => expect(amount()).toBe("12.05"), { timeout: 2000 });
  fireEvent.click(button("Review transaction"));
  await screen.findByLabelText("What you sign");
  resolveName.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(button("Sign and send"));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not check genesisbr.");
  expect(button("Sign and send").disabled).toBe(true);
  fireEvent.click(button("Edit details"));
  expect(amount()).toBe("");
  expect(button("Review transaction").disabled).toBe(true);
  expect(command.mock.calls.some(([name]) => name === "id_draft_sign")).toBe(false);
});
