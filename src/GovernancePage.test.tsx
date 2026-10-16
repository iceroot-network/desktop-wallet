// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Network } from "@iceroot-network/sdk";
import { WalletGovernance } from "./GovernancePage";
import { formatShare } from "./vote";
import { loadWalletData, safeText, type WalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedAddresses, recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => {
  ({ net } = await recordedNetwork());
});
afterEach(() => { cleanup(); });

/** A tracked wallet on the first recorded address, which votes in the recording, and its data. */
async function trackedWallet(): Promise<{ wallet: WalletReference; data: WalletData }> {
  const [address] = recordedAddresses();
  const wallet: WalletReference = { id: "tracked", name: "Tracked", kind: "watch", address, createdAt: "2026-01-01" };
  return { wallet, data: await loadWalletData(net, [wallet]) };
}

/** The "This wallet's vote" panel. */
const yourVote = () => within(screen.getByRole("heading", { name: "This wallet's vote" }).closest("section")!);

test("a tracked wallet's vote shows as the node reports it, read-only, with no way to Voting when the profile cannot sign", async () => {
  const { wallet, data } = await trackedWallet();
  const { vote } = data.wallets[0].info;
  expect(vote.length).toBeGreaterThan(0);
  render(<WalletGovernance net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} />);

  expect(yourVote().getAllByRole("listitem").map(item => item.textContent)).toEqual(vote.map(entry => `${safeText(entry.validator)}${formatShare(entry.basisPoints)}`));
  for (const name of [/^Choose a vote$/, /^Register as a validator$/, /^Open Voting$/]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.getByRole("heading", { name: "Validator directory" })).toBeTruthy();
});

test("a profile that can sign is offered Voting from the panel", async () => {
  const { wallet, data } = await trackedWallet();
  const onVoting = vi.fn();
  render(<WalletGovernance net={net} data={data} selectedWalletId={wallet.id} onSelectWallet={() => {}} selected={wallet} onVoting={onVoting} />);
  fireEvent.click(yourVote().getByRole("button", { name: "Open Voting" }));
  expect(onVoting).toHaveBeenCalledTimes(1);
});

test("a profile without a wallet is told there is no vote to show", async () => {
  const data = await loadWalletData(net, []);
  render(<WalletGovernance net={net} data={data} selectedWalletId="" onSelectWallet={() => {}} selected={null} />);
  expect(yourVote().getByText("No wallet yet, so there is no vote to show. Create or import a wallet to vote.")).toBeTruthy();
  expect(yourVote().queryByRole("listitem")).toBeNull();
  expect(screen.getByRole("heading", { name: "Validator directory" })).toBeTruthy();
});
