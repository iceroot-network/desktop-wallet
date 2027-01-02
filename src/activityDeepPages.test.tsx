// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WalletActivity } from "./WalletPages";
import { loadWalletData } from "./walletData";
import { openHeartwood } from "./heartwoodNetwork";
import { ChainError } from "./heartwood";
import type { WalletReference } from "./storage";
import validator from "./test/devnet-validator-history-with-block-credits.json";
import { INDEXER, RELAY, recordedPost } from "./test/replay";
afterEach(cleanup);
const VALIDATOR = "tice1zrldj8fv3s6sfxzysp5v25rnnryv2u5hcug49zs727x2wknhth4sffgwhu";

// From offset 1,000 the indexer answers a second such read of a client with 503 at once (docs/spec/indexer.md, "Heavy reads").
test.each([39, 40])("after %i times Older the indexer refuses no read of the page", { timeout: 30_000 }, async clicks => {
  let heavy = 0, refused = 0;
  const { post: recorded } = recordedPost({ overrides: { "/search/blocks": {
    block_identifier: { index: 1, hash: "00".repeat(32) }, timestamp: 0, total_count: 0,
    blocks: validator.transactions.filter(item => (item.transaction.metadata as { kind: string }).kind === "block").map(item => ({
      block_identifier: item.block_identifier, timestamp: 0, producer: VALIDATOR, round: 1, number_of_transactions: 0, payload_length: 0, total_fee: "0",
      reward: "1800000000000000000", forger_payout: item.transaction.operations.find(op => op.type === "REWARD")?.amount.value ?? "0",
    })),
  } } });
  const post: typeof recorded = async (base, route, body) => {
    if (route !== "/search/transactions") return recorded(base, route, body);
    const offset = Number((body as { offset?: number }).offset ?? 0);
    const deep = offset >= 1000;
    if (deep && heavy > 0) { refused += 1; throw new ChainError("unavailable", "busy", { status: 503 }); }
    if (deep) heavy += 1;
    await new Promise(resolve => setTimeout(resolve, 1));
    if (deep) heavy -= 1;
    return { ...JSON.parse(JSON.stringify(validator)), total_count: 5000, next_offset: offset + 25 } as never;
  };
  const { net } = await openHeartwood({ relay: RELAY, indexer: INDEXER }, post);
  const wallet: WalletReference = { id: "wallet", name: "Validator", kind: "watch", address: VALIDATOR, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  for (let i = 0; i < clicks; i += 1) {
    fireEvent.click(screen.getByRole("button", { name: "Older" }));
    await screen.findByText(new RegExp(`Page ${i + 2}\\b`));
    await screen.findAllByText(/confirmed in block \d+/);
  }
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(refused).toBe(0);
  expect(container.querySelector("details summary")!.textContent).toContain("Block reward");
});
