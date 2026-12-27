// @vitest-environment jsdom
// A block's credits (the producer's payout and the donations) are listed in an account's history as block-level
// records: no sender, no transaction type, no fee. The answers are real: the shared devnet's indexer gave them for a
// validator and for a donation recipient (public data only: addresses, hashes, heights, amounts).
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BLOCK_DONATION, BLOCK_FEE_SHARE, BLOCK_PAYOUT, BLOCK_REWARD, ChainError, HeartwoodReader, readHistory } from "./heartwood";
import { recordCredit } from "./heartwoodNetwork";
import { WalletActivity } from "./WalletPages";
import { historyOf, loadWalletData } from "./walletData";
import { describeTransaction } from "./activityDetail";
import { readPayoutSources } from "./blockPayout";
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

type Listed = { block_identifier: { index: number; hash: string }; transaction: { metadata: unknown; operations: Array<{ type: string; amount: { value: string } }> } };
/** The indexer's block search for the validator: each height of the page's block records with the reward `reward(height)` says. */
function blockSearch(history: { transactions: readonly Listed[] }, reward: (height: number) => string) {
  return (call: { body: Record<string, unknown> }) => {
    const wanted = (call.body as { min_block?: number; max_block?: number });
    return {
      block_identifier: { index: 1, hash: "00".repeat(32) }, timestamp: 0, total_count: 0,
      blocks: history.transactions.filter(item => kind(item) === "block" && item.block_identifier.index >= wanted.min_block! && item.block_identifier.index <= wanted.max_block!)
        .map(item => {
          const paid = item.transaction.operations.find(op => op.type === "REWARD")?.amount.value ?? "0";
          const nominal = reward(item.block_identifier.index);
          return {
            block_identifier: item.block_identifier, timestamp: 0, producer: VALIDATOR, round: 1, number_of_transactions: 0,
            payload_length: 0, total_fee: nominal === "0" ? String(BigInt(paid) * 10n) : "0", reward: nominal, forger_payout: paid,
          };
        }),
    };
  };
}
const REWARDING = (): string => "1800000000000000000";
/** A block-level record of the page, every operation made to credit 0. */
function zeroed(item: Listed): Listed { const copy = clone(item); for (const op of copy.transaction.operations) op.amount.value = "0"; return copy; }

test("the recorded page of a validator really holds block-level records without sender, type and fee", () => {
  const blocks = validator.transactions.filter(item => kind(item) === "block");
  expect(blocks.length).toBeGreaterThanOrEqual(10);
  expect(blocks.length).toBeLessThan(validator.transactions.length);
  for (const item of blocks) expect(Object.keys(item.transaction.metadata).sort()).toEqual(["kind", "position"]);
});

test("the history of a validator reads block credits as entries and loses no transaction", async () => {
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": clone(validator), "/search/blocks": blockSearch(validator, REWARDING) }).post);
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

test("activity labels protocol funding separately from a producer payout", () => {
  const account = { address: "recipient" };
  const funding = { type: "DONATION", account, amount: { value: "1000000000000000000" } };
  const reward = { type: "REWARD", account, amount: { value: "2000000000000000000" } };
  const describe = (operations: typeof funding[]) => describeTransaction({
    block_identifier: { index: 1 },
    transaction: { transaction_identifier: { hash: "ab".repeat(32) }, metadata: { kind: "block" }, operations },
  }, account.address);

  expect(describe([funding])).toMatchObject({ type: BLOCK_DONATION, headline: "Protocol-level funding · 1 ROOT" });
  const mixed = describe([funding, reward]);
  expect(mixed?.headline).toBe("Block payout · 2 ROOT");
  expect(mixed?.lines).toContainEqual({ label: "Protocol-level funding", value: "1 ROOT" });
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
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": clone(byBlockId), "/search/blocks": blockSearch(byBlockId as never, REWARDING) }).post);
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
  const { net } = await recordedNetwork({ overrides: { "/search/transactions": answer, "/search/blocks": blockSearch(answer, REWARDING) } });
  const wallet: WalletReference = { id: "wallet", name: "Validator", kind: "watch", address: VALIDATOR, createdAt: "2026-01-01" };
  const page = await historyOf(net, VALIDATOR);
  expect(page.skipped).toBe(1);
  expect(page.records).toHaveLength(5);
  expect(recordCredit(page.records[0]!)).toEqual({ reward: 1_620_000_000_000_000_000n, donation: 0n, source: "block_reward" });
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

// ---- block-level records that pay nothing, and what a payout is called ----------------------------------------------------

const page6 = () => { const answer = clone(validator) as typeof validator; answer.transactions = answer.transactions.slice(0, 6); return answer; };
function feesOnly(item: Listed) {
  for (const op of item.transaction.operations) if (op.type === "DONATION") op.amount.value = "0";
}

test("a block-level record that credits the account 0 is no entry, and is not counted as one that could not be read", async () => {
  const answer = page6();
  answer.transactions[0] = zeroed(answer.transactions[0] as never) as never;
  answer.transactions[2] = zeroed(answer.transactions[2] as never) as never;
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": answer, "/search/blocks": blockSearch(answer, REWARDING) }).post);
  await reader.configuration();
  const read = await reader.history(VALIDATOR, 0, 25);
  expect(read.skipped).toBe(0);
  expect(read.entries.map(entry => entry.height)).toEqual([108497, 108427, 108399, 108338]);
  expect(readHistory(clone(answer), VALIDATOR)).toMatchObject({ skipped: 0 });
  expect(describeTransaction(answer.transactions[0], VALIDATOR)).toBeNull();
  // A block that pays another account something but this one 0 has no line in this account's history either.
  const other = clone(page6().transactions[0]!) as Listed;
  for (const op of other.transaction.operations) if (op.type === "REWARD") op.amount.value = "0";
  expect(readHistory({ transactions: [other] }, VALIDATOR)).toEqual({ entries: [], skipped: 0 });
});

test("only matching headers and actual producer credits identify the payment on a mixed page", async () => {
  const answer = page6();
  feesOnly(answer.transactions[0]!);
  const reward = (height: number) => height === 108517 ? "0" : height === 108461 ? "1800000000000000000" : "not a number";
  const searches: Array<Record<string, unknown>> = [];
  const search = blockSearch(answer, reward);
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": answer, "/search/blocks": (call: { body: Record<string, unknown> }) => { searches.push(call.body); return search(call); } }).post);
  await reader.configuration();
  const read = await reader.history(VALIDATOR, 0, 25);
  const byHeight = new Map(read.entries.map(entry => [entry.height, entry]));
  expect(byHeight.get(108517)).toMatchObject({ type: BLOCK_FEE_SHARE, credit: { source: "fee_share" } });
  expect(byHeight.get(108461)).toMatchObject({ type: BLOCK_REWARD, credit: { source: "block_reward" } });
  expect(byHeight.get(108399)).toMatchObject({ type: BLOCK_PAYOUT, credit: { source: "unknown" } });
  // One read for the page, by producer (not a heavy read), over the heights of the page's payouts.
  expect(searches).toHaveLength(1);
  expect(searches[0]).toMatchObject({ validator_identifier: { address: VALIDATOR }, min_block: 108338, max_block: 108517, offset: 0, limit: 100 });
});

test("a page whose block headers cannot be read is the same page, with plain block payouts", async () => {
  const answer = page6();
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": answer, "/search/blocks": new ChainError("unavailable", "busy") }).post);
  await reader.configuration();
  const read = await reader.history(VALIDATOR, 0, 25);
  expect(read.skipped).toBe(0);
  expect(read.entries).toHaveLength(6);
  expect(read.entries.filter(entry => entry.credit).every(entry => entry.type === BLOCK_PAYOUT && entry.credit!.source === "unknown")).toBe(true);
  expect(read.entries.filter(entry => entry.credit).length).toBe(4);
});

test("only positive producer credits trigger a block lookup", async () => {
  const answer = page6();
  let asked = 0;
  const search = async () => { asked += 1; return {}; };
  for (const records of [[], [zeroed(answer.transactions[0]!)], answer.transactions]) {
    const viewer = records === answer.transactions ? RECIPIENT : VALIDATOR;
    expect((await readPayoutSources(search, viewer, records)).size).toBe(0);
  }
  expect(asked).toBe(0);
  const sources = await readPayoutSources(search, VALIDATOR, answer.transactions);
  expect([...sources.keys()].sort()).toEqual([108338, 108399, 108461, 108517]);
  expect(asked).toBe(1);
});

test.each(["withheld", "normal", "fees", "ambiguous", "zero", "mismatch", "other", "hash", "repeated", "paid twice", "excess", "donations", "currency"] as const)(
  "the credited payout needs consistent evidence in history, lookup and details (%s)", async mode => {
    const row = clone(validator.transactions[0]!);
    const paid = mode === "normal" ? "96" : mode === "ambiguous" ? "95" : mode === "excess" ? "151" : "6";
    const nominal = mode === "fees" ? "0" : mode === "donations" ? "5" : "100";
    const donation = row.transaction.operations.find(op => op.type === "DONATION")!;
    const payment = row.transaction.operations.find(op => op.type === "REWARD")!;
    donation.amount.value = mode === "fees" ? "0" : "10";
    payment.amount.value = paid;
    if (mode === "currency") donation.amount.currency.metadata.asset_id = "1".repeat(64);
    row.transaction.operations = [donation, payment] as typeof row.transaction.operations;
    const items = mode === "paid twice" ? [row, row] : [row];
    const page = { ...clone(validator), transactions: items, total_count: items.length, next_offset: null };
    const header = {
      producer: mode === "other" ? RECIPIENT : VALIDATOR, block_identifier: { ...row.block_identifier },
      total_fee: mode === "ambiguous" ? "100" : "60", reward: nominal,
      forger_payout: mode === "zero" ? "0" : mode === "mismatch" ? "7" : paid,
    };
    if (mode === "hash") header.block_identifier.hash = "a".repeat(64);
    const headers = { blocks: mode === "repeated" ? [header, header] : [header] };
    const reader = new HeartwoodReader(target, replay({ "/search/transactions": page, "/search/blocks": headers }).post);
    await reader.configuration();
    const type = mode === "withheld" || mode === "fees" ? BLOCK_FEE_SHARE : mode === "normal" ? BLOCK_REWARD : BLOCK_PAYOUT;
    const result = await reader.history(VALIDATOR, 0, 25);
    const found = await reader.lookup(VALIDATOR, row.block_identifier.hash);
    for (const entries of [result.entries, found]) {
      expect(entries).toHaveLength(items.length);
      expect(entries[0]).toMatchObject({ type, credit: { reward: BigInt(paid) } });
    }
    const sources = await readPayoutSources(async () => headers, VALIDATOR, items);
    const detail = describeTransaction(row, VALIDATOR, undefined, "ROOT", sources);
    expect(detail?.type).toBe(type);
    if (type === BLOCK_PAYOUT) expect(detail?.lines).toContainEqual({ label: "Paid by", value: "the network, at the end of the block" });
  },
);

test("malformed reward and fee fields leave the payout source unknown", async () => {
  const item = validator.transactions[0]!;
  const header = blockSearch(validator, REWARDING)({ body: { min_block: 108517, max_block: 108517 } }).blocks[0]!;
  for (const key of ["reward", "total_fee", "forger_payout"]) {
    for (const bad of [undefined, null, 5, "", "-1", "01", "1.5"]) {
      const sources = await readPayoutSources(async () => ({ blocks: [{ ...header, [key]: bad }] }), VALIDATOR, [item]);
      expect(sources.get(item.block_identifier.index)).toBe("unknown");
    }
  }
});

test("the Activity page lists no zero block row, no note about it, and words each payout as a fee share or a block reward", async () => {
  const answer = page6();
  answer.transactions[2] = zeroed(answer.transactions[2] as never) as never;
  feesOnly(answer.transactions[0]!);
  const reward = (height: number) => height === 108517 ? "0" : "1800000000000000000";
  const { net } = await recordedNetwork({ overrides: { "/search/transactions": answer, "/search/blocks": blockSearch(answer, reward) } });
  const wallet: WalletReference = { id: "wallet", name: "Validator", kind: "watch", address: VALIDATOR, createdAt: "2026-01-01" };
  const data = await loadWalletData(net, [wallet]);
  const { container } = render(<WalletActivity net={net} data={data} selectedWalletId="wallet" onSelectWallet={() => {}} />);
  await screen.findAllByText(/confirmed in block \d+/);
  const rows = Array.from(container.querySelectorAll("details"));
  expect(rows.map(row => row.querySelector("summary")!.textContent!.replace(/ · confirmed.*$/, "").replace(/ · from .*$/, ""))).toEqual([
    "Fee share · Received · 1.62 ROOT", "Transfer · Received · 4 ROOT", "Transfer · Received · 3 ROOT", "Block reward · Received · 1.62 ROOT", "Block reward · Received · 1.62 ROOT",
  ]);
  expect(screen.queryByText(/could not be shown/)).toBeNull();
  fireEvent.click(within(rows[0]!).getByText(/confirmed in block/));
  expect(within(rows[0]!).getByText(/your share of the fees of its transactions/)).toBeTruthy();
  expect(within(rows[0]!).getByText("Fee share · 1.62 ROOT")).toBeTruthy();
});
