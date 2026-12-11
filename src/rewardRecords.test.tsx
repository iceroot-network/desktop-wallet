// @vitest-environment jsdom
// A block's credits (the producer's payout and the donations) are listed in an account's history as block-level
// records: no sender, no transaction type, no fee. The answers are real: the shared devnet's indexer gave them for a
// validator and for a donation recipient (public data only: addresses, hashes, heights, amounts).
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BLOCK_DONATION, BLOCK_REWARD, ChainError, HeartwoodReader, readHistory } from "./heartwood";
import { recordCredit } from "./heartwoodNetwork";
import { WalletActivity } from "./WalletPages";
import { historyOf, loadWalletData } from "./walletData";
import type { WalletReference } from "./storage";
import { entriesNotShown } from "./shared/wallet-ops/copy";
import { transactionState } from "./shared/wallet-ops/pqSend";
import { HeartwoodReader as SharedReader, readHistory as sharedReadHistory } from "./shared/wallet-ops/heartwood";
import validator from "./test/devnet-validator-history-with-block-credits.json";
import recipient from "./test/devnet-donation-recipient-history.json";
import byBlockId from "./test/devnet-lookup-block-id.json";
import { INDEXER_BASE, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { recordedNetwork } from "./test/replay";

afterEach(cleanup);

const VALIDATOR = "tice1zrldj8fv3s6sfxzysp5v25rnnryv2u5hcug49zs727x2wknhth4sffgwhu";
const RECIPIENT = "tice1xrrcjmrhxnpuf7c6sxm3g6p8gj87kfufdz22gu4ln36fefxdrmwq2cpjpk";
const target = { relay: RELAY_BASE, indexer: INDEXER_BASE };
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const kind = (item: { transaction: { metadata: unknown } }) => (item.transaction.metadata as { kind: string }).kind;

test("the recorded page of a validator really holds block-level records without sender, type and fee", () => {
  const blocks = validator.transactions.filter(item => kind(item) === "block");
  expect(blocks.length).toBeGreaterThanOrEqual(10);
  expect(blocks.length).toBeLessThan(validator.transactions.length);
  for (const item of blocks) expect(Object.keys(item.transaction.metadata).sort()).toEqual(["kind", "position"]);
});

test("the history of a validator reads block credits as entries and loses no transaction", async () => {
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": clone(validator) }).post);
  await reader.configuration();
  const page = await reader.history(VALIDATOR, 0, 25);
  expect(page.skipped).toBe(0);
  expect(page.entries).toHaveLength(validator.transactions.length);
  const first = page.entries[0]!;
  expect(first).toMatchObject({ type: BLOCK_REWARD, id: validator.transactions[0]!.block_identifier.hash, blockId: validator.transactions[0]!.block_identifier.hash, height: validator.transactions[0]!.block_identifier.index, sender: "", fee: 0n, memo: "", direction: "received", payments: [], credit: { reward: 1_620_000_000_000_000_000n, donation: 0n } });
  const transfers = page.entries.filter(entry => entry.type === "TRANSFER");
  expect(transfers.length).toBeGreaterThan(0);
  expect(transfers.every(entry => entry.sender !== "" && entry.fee > 0n && !entry.credit)).toBe(true);
});

test("a donation recipient reads its share as a block donation, not the producer payout", () => {
  const { entries, skipped } = readHistory(clone(recipient), RECIPIENT);
  expect(skipped).toBe(0);
  const credit = entries.find(entry => entry.credit)!;
  expect(credit.type).toBe(BLOCK_DONATION);
  expect(credit.credit).toEqual({ reward: 0n, donation: 95_000_000_000_000_000n });
});

test("a record of an unknown shape is skipped and counted, in the page and in the lookup; a list that is not a list is refused", async () => {
  const answer = clone(validator) as typeof validator & { total_count: number };
  (answer.transactions[2]!.transaction.metadata as { kind: string }).kind = "epoch";
  delete (answer.transactions[1]!.transaction.metadata as { sender?: string }).sender;
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": answer }).post);
  await reader.configuration();
  const page = await reader.history(VALIDATOR, 0, 25);
  expect(page.skipped).toBe(2);
  expect(page.entries).toHaveLength(answer.transactions.length - 2);
  expect(page.total).toBe(answer.total_count);
  expect(entriesNotShown(page.skipped)).toBe("2 entries could not be shown.");
  expect(entriesNotShown(1)).toBe("1 entry could not be shown.");
  expect(() => readHistory({ transactions: "none" }, VALIDATOR)).toThrow(ChainError);
  expect(await reader.lookup(VALIDATOR, "ab".repeat(32))).toHaveLength(answer.transactions.length - 2);
});

test("looking up a block id reads the block credits for the account", async () => {
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": clone(byBlockId) }).post);
  await reader.configuration();
  const id = byBlockId.transactions[0]!.transaction.transaction_identifier.hash;
  const [entry] = await reader.lookup(VALIDATOR, id);
  expect(entry).toMatchObject({ id, type: BLOCK_REWARD });
});

test("the shared reader of the send and validator result screens reads the same page", async () => {
  const shared = new SharedReader(target, replay({ "/search/transactions": clone(validator) }).post);
  await shared.configuration();
  const page = await shared.history(VALIDATOR, 0, 25);
  expect(page.skipped).toBe(0);
  expect(page.entries).toHaveLength(validator.transactions.length);
  expect(page.entries[0]).toMatchObject({ type: "BLOCK_REWARD", credit: { reward: 1_620_000_000_000_000_000n } });
  expect(sharedReadHistory(clone(recipient), RECIPIENT).entries.some(entry => entry.credit?.donation === 95_000_000_000_000_000n)).toBe(true);
});

test("a sent transaction is found by its id when pages of block credits lie in front of it", async () => {
  const sent = validator.transactions.find(item => kind(item) === "transaction")!;
  const id = sent.transaction.transaction_identifier.hash;
  const credits = validator.transactions.filter(item => kind(item) === "block");
  // Four full pages of credits and the transaction behind them: reading the history alone cannot reach it, the lookup does.
  const pages = [0, 1, 2, 3, 4].map(index => ({ ...clone(validator), transactions: index === 4 ? [clone(sent)] : credits.slice(0, 5).map(clone), next_offset: index === 4 ? undefined : (index + 1) * 25 }));
  const post = replay({
    "/search/transactions": (call: { body: Record<string, unknown> }) => call.body["transaction_identifier"] ? { ...clone(validator), transactions: [clone(sent)] } : pages[Math.min(4, Number(call.body["offset"]) / 25)],
  }).post;
  const reader = new SharedReader(target, post);
  await reader.configuration();
  const state = { kind: "no-finality", height: sent.block_identifier.index };
  expect(await transactionState({ history: (a, o, l) => reader.history(a, o, l), lookup: (a, i) => reader.lookup(a, i) }, VALIDATOR, id)).toEqual(state);
  expect(await transactionState({ history: (a, o, l) => reader.history(a, o, l) }, VALIDATOR, id)).toEqual({ kind: "waiting" });
});

test("the Activity page of a validator shows the block rewards, hides their fee and sender, and notes what it could not read", async () => {
  const answer = clone(validator) as typeof validator;
  answer.transactions = answer.transactions.slice(0, 6);
  (answer.transactions[2]!.transaction.metadata as { kind: string }).kind = "epoch";
  const { net } = await recordedNetwork({ overrides: { "/search/transactions": answer } });
  const wallet: WalletReference = { id: "wallet", name: "Validator", kind: "watch", address: VALIDATOR, createdAt: "2026-01-01" };
  const page = await historyOf(net, VALIDATOR);
  expect(page.skipped).toBe(1);
  expect(page.records).toHaveLength(5);
  expect(recordCredit(page.records[0]!)).toEqual({ reward: 1_620_000_000_000_000_000n, donation: 0n });
  expect(recordCredit(page.records[1]!)).toBeNull();
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const rows = container.querySelectorAll("details");
  expect(rows).toHaveLength(5);
  expect(rows[0]!.querySelector("summary")!.textContent).toMatch(/^Block reward · Received · 1\.62 ROOT · confirmed in block 108517$/);
  fireEvent.click(within(rows[0] as HTMLElement).getByText(/confirmed in block/));
  expect(within(rows[0] as HTMLElement).queryByText("Sender")).toBeNull();
  expect(within(rows[0] as HTMLElement).queryByText("Fee")).toBeNull();
  expect(within(rows[0] as HTMLElement).getByText("Block id")).toBeTruthy();
  expect(rows[1]!.querySelector("summary")!.textContent).toMatch(/transfer · Received/i);
  expect(screen.getByText("1 entry could not be shown.")).toBeTruthy();
});
