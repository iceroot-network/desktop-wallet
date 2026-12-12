// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { WalletActivity } from "./WalletPages";
import { AssetPage } from "./AssetPage";
import type { TxRecord } from "./chainTypes";
import { testOperationScreen } from "./test/operationScreen";
import { recordedHistories, recordedNetwork } from "./test/replay";
import { formatAmount, loadWalletData } from "./walletData";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });

async function activity() {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "me", name: "Watched", address }]);
  const original = await net.history.forAccount(address);
  const coin = 10n ** BigInt(net.token.decimals);
  const received: TxRecord = {
    ...original.items[0]!, id: "a".repeat(64), direction: "received", memo: "Invoice paid",
    details: { kind: "transfer", recipients: [{ address, amount: 2n * coin }] },
  };
  const sent: TxRecord = {
    ...received, id: "b".repeat(64), sender: address, direction: "sent", memo: "Withdrawal", block: undefined, status: "pending",
    details: { kind: "transfer", recipients: [{ address: "receiving-address", amount: 7n * coin }] },
  };
  vi.spyOn(net.history, "forAccount").mockImplementation(async (_, options) => {
    const page = options?.page ?? 1;
    return { ...original, page, hasNext: page === 1, items: page === 1 ? [received, sent] : [{ ...received, id: "c".repeat(64), memo: "Earlier payment" }] };
  });
  const props = { net, data, selectedWalletId: "me", onSelectWallet: vi.fn() };
  const view = render(<WalletActivity {...props} />);
  await screen.findByText("Invoice paid");
  const amounts = () => Array.from(view.container.querySelectorAll("summary .tx-amount"), element => element.textContent);
  return { props, view, amounts, small: formatAmount(net, 2n * coin), large: formatAmount(net, 7n * coin) };
}

test("both full and compact activity show distinct transfer arrows and retain their text labels", async () => {
  const { props, view } = await activity();
  for (const compact of [false, true]) {
    view.rerender(<WalletActivity {...props} compact={compact} />);
    const [incoming, outgoing] = view.container.querySelectorAll(".wt-kind");
    expect(incoming.textContent).toContain("Received");
    expect(incoming.querySelector('[data-tone="received"] .lucide-arrow-down-left')).toBeTruthy();
    expect(outgoing.textContent).toContain("Sent");
    expect(outgoing.querySelector('[data-tone="sent"] .lucide-arrow-up-right')).toBeTruthy();
  }
});

test("outgoing votes and validator registrations keep their own icons across API and SDK records", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const data = await loadWalletData(net, [{ id: "me", name: "Watched", address }]);
  const page = await net.history.forAccount(address);
  const outgoing = { ...page.items[0], direction: "sent" as const, sender: address };
  const items: (TxRecord & { typeName?: string })[] = [
    { ...outgoing, id: "a".repeat(64), details: { kind: "other", typeGroup: 0, typeId: 0 }, typeName: "VALIDATOR_REGISTER" },
    { ...outgoing, id: "b".repeat(64), details: { kind: "other", typeGroup: 0, typeId: 0 }, typeName: "VOTE" },
    { ...outgoing, id: "c".repeat(64), details: { kind: "register-validator", name: "alder" } },
    { ...outgoing, id: "d".repeat(64), details: { kind: "vote", entries: [] } },
  ];
  vi.spyOn(net.history, "forAccount").mockResolvedValue({ ...page, items });
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="me" onSelectWallet={vi.fn()} />);
  await screen.findAllByText("Validator registered");
  expect(container.querySelectorAll('[data-tone="validator"] .lucide-badge-check')).toHaveLength(2);
  expect(container.querySelectorAll('[data-tone="vote"] .lucide-vote')).toHaveLength(2);
  expect(container.querySelector('[data-tone="sent"]')).toBeNull();
});

test("the embedded activity toolbar filters pending entries without repeating the wallet balance", async () => {
  const { props, view, amounts, small, large } = await activity();
  view.rerender(<WalletActivity {...props} embedded />);
  expect(screen.queryByText("Available balance")).toBeNull();
  expect(screen.getByRole("button", { name: "All activity 2" })).toBeTruthy();
  click("1 pending");
  expect(amounts()).toEqual([large]);
  click("1 pending");
  expect(amounts()).toEqual([small, large]);
  click("Older");
  expect(await screen.findByRole("button", { name: "0 pending" })).toBeTruthy();
});

test("Activity combines direction, memo, address and status filters and pages through the node's history", async () => {
  const { amounts, small, large } = await activity();
  click("Sent");
  expect(amounts()).toEqual([large]);
  search("receiving-address");
  expect(amounts()).toEqual([large]);
  search("INVOICE");
  expect(screen.getByText(/No matches on this page/)).toBeTruthy();
  click("Received");
  expect(amounts()).toEqual([small]);
  click("Filters");
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "pending" } });
  click("Clear filters");
  expect(amounts()).toEqual([small, large]);
  click("Older");
  expect(await screen.findByText("Earlier payment")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Older" }).hasAttribute("disabled")).toBe(true);
  click("Newer");
  expect(await screen.findByText("Invoice paid")).toBeTruthy();
  click("Current vote");
  expect(screen.getByRole("button", { name: "Current vote" }).getAttribute("aria-expanded")).toBe("true");
});

test("Activity sorts by amount and concealing balances cancels amount ordering and hides expanded amounts", async () => {
  const { props, view, amounts, small, large } = await activity();
  click("Sort by Amount");
  expect(amounts()).toEqual([large, small]);
  click("Sort by Amount, currently descending");
  expect(amounts()).toEqual([small, large]);
  click("Sort by Amount, currently ascending");
  view.rerender(<WalletActivity {...props} hideBalances />);
  expect(amounts()).toEqual(["••••", "••••"]);
  expect(view.container.textContent).not.toContain(large);
  expect(view.container.textContent).not.toContain(small);
  expect(view.container.querySelector("summary")?.textContent).toContain("Received");
  expect(screen.queryByRole("button", { name: /Sort by Amount/ })).toBeNull();
});

test("Assets supports paging, full ID search, quantity sorting across precisions and concealed balances", async () => {
  const { props } = testOperationScreen({});
  const assets = Array.from({ length: 9 }, (_, index) => ({
    id: index.toString(16).repeat(64), symbol: "COIN" + index, decimals: index === 0 ? 2 : 0,
    balance: index === 0 ? 333n : BigInt(index),
  }));
  props.operations.assetBalances.mockResolvedValue(assets);
  const page = (hidden: boolean) => <AssetPage {...props} canSign={false} privateMode={hidden}>Wallet</AssetPage>;
  const view = render(page(false));
  await screen.findByText("COIN0");
  expect(screen.queryByText("COIN8")).toBeNull();
  click("Next");
  expect(screen.getByText("COIN8")).toBeTruthy();
  search(assets[0]!.id);
  expect(screen.getByText("3.33")).toBeTruthy();
  search("absent");
  expect(screen.getByText("No assets match this search.")).toBeTruthy();
  search("");
  click("Sort by Balance");
  expect(screen.getAllByRole("rowheader")[0]?.textContent).toContain("COIN8");
  view.rerender(page(true));
  expect(screen.getAllByRole("rowheader")[0]?.textContent).toContain("COIN0");
  expect(screen.queryByText("3.33")).toBeNull();
  expect(screen.getAllByText("••••")).toHaveLength(8);
  expect(screen.queryByRole("button", { name: /Sort by Balance/ })).toBeNull();
});
