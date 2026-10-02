// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WalletActivity, WalletOverview } from "./WalletPages";
import { formatAmount, loadWalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

afterEach(cleanup);

test("Activity marks every transaction in a block as not final", async () => {
  const { net } = await recordedNetwork();
  const [address] = recordedHistories();
  const wallet: WalletReference = { id: "wallet", name: "Watched", kind: "watch", address, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  const summaries = await screen.findAllByText(/confirmed in block \d+/);
  expect(summaries.length).toBeGreaterThan(0);
  for (const summary of summaries) expect(summary.textContent).toMatch(/confirmed in block \d+ · Not final: this network has no finality\.$/);
});

/** The amount the portfolio card shows. */
const portfolioAmount = () => document.querySelector(".portfolio-copy h2")?.textContent;

test("the overview totals the wallets with a key, and the picker narrows it to one wallet", async () => {
  const { net } = await recordedNetwork();
  const [first, second] = recordedAddresses();
  const refs: WalletReference[] = [
    { id: "held", name: "Main", kind: "watch", address: first, createdAt: "2026-01-01" },
    { id: "watched", name: "Watched", kind: "watch", address: second, createdAt: "2026-01-01" },
  ];
  const data = await loadWalletData(net, refs);
  const [held, watched] = data.wallets;
  const onSelectWallet = vi.fn();
  render(<WalletOverview net={net} data={data} selectedWalletId="held" onSelectWallet={onSelectWallet} heldIds={new Set(["held"])} onSend={() => {}} onReceive={() => {}} onActivity={() => {}} onGovernance={() => {}} />);

  // By default: the total of the wallets with a key; a watched address is never counted.
  expect(screen.getByText("TOTAL PORTFOLIO")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, held.balance));
  expect(screen.getByText(/Watch-only addresses are not counted/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Showing All wallets, choose a wallet" }));
  fireEvent.click(screen.getByRole("button", { name: /^Watched/ }));
  expect(screen.getByText("WALLET BALANCE")).toBeTruthy();
  expect(portfolioAmount()).toBe(formatAmount(net, watched.balance));
  expect(onSelectWallet).toHaveBeenCalledWith("watched");
  expect(screen.getByRole("button", { name: "Showing Watched, choose a wallet" })).toBeTruthy();
});
