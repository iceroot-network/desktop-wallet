// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WalletActivity } from "./WalletPages";
import { loadWalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { recordedHistories, recordedNetwork } from "./test/replay";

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
