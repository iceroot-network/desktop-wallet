// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { AccountOperations } from "./walletOperations";
import { AssetPage } from "./AssetPage";
import { FUNDED_ADDRESS } from "./test/heartwoodReplay";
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
  expect(await screen.findByText("1.15 GOLD sent. Network fee: 0.000000000000001 ROOT.")).toBeTruthy();
});

test.each(["SILVER", "GOLD"])("each operation identifies its asset when the other asset is %s", async symbol => {
  const { props } = testOperationScreen({});
  const other = { ...asset, id: "b".repeat(64), symbol };
  props.operations.assetBalances.mockResolvedValue([asset, other]);
  render(<AssetPage {...props} account={props.operations as unknown as AccountOperations} canSign privateMode={false}>ROOT balance panel</AssetPage>);
  await screen.findByText(other.id);
  for (const item of [asset, other]) {
    for (const name of [`Send ${item.symbol}`, `Burn ${item.symbol}`, `Take ${item.symbol} out of this network`]) {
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
