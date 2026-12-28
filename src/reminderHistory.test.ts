import { expect, test, vi } from "vitest";
import { ReminderHistory, type ReminderQuery } from "./reminderHistory";
import { ChainError } from "./shared/wallet-ops/heartwood";

const hash = (n: number) => n.toString(16).padStart(64, "0");
const a = hash(1);
const b = hash(2);
const sender = "sender";
const pin = { chainId: "17668", genesisHash: hash(3) };
const block = (index: number) => ({ index, hash: hash(5000 + index) });
const stamp = (height: number) => ({ block_identifier: block(height), timestamp: height * 1000 });
const status = (height: number) => ({
  current_block_identifier: block(height), current_block_timestamp: height * 1000,
  genesis_block_identifier: { index: 1, hash: pin.genesisHash },
  sync_status: { synced: true }, metadata: { chain_id: Number(pin.chainId) },
});
function row(id: string, height = 140, from = sender) {
  return {
    block_identifier: block(height),
    transaction: {
      transaction_identifier: { hash: id },
      metadata: {
        sender: from, kind: "transaction", position: 1, confirmations: 1, type_name: "TRANSFER", nonce: "1", fee: "5",
        body: { outputs: [{ recipient: sender, amount: "10" }] },
      },
      operations: [{ account: { address: sender }, type: "TRANSFER" }],
    },
  };
}
type Json = Record<string, unknown>;
const page = (transactions: unknown[], height = 150) => ({ ...stamp(height), transactions, total_count: transactions.length });
const unavailable = () => { throw new ChainError("unavailable", "Unavailable"); };

function fixture() {
  const source = {
    height: 150,
    transactions: Array.from({ length: 125 }, (_, index) => row(hash(100 + index), 150 - index)),
    direct: (_: string): Json => page([], source.height),
    pool: (_: string): Json => { throw new ChainError("refused", "Missing", { status: 404, nodeCode: "transaction_not_found", apiCode: 2001 }); },
    change: (value: Json, _offset: number): Json => value,
    reads: [] as Json[],
  };
  const ask = vi.fn<ReminderQuery>(async (side, path, body) => {
    if (path === "/network/status") return status(source.height);
    const id = (body.transaction_identifier as { hash: string } | undefined)?.hash;
    if (path === "/mempool/transaction" && id && side === "relay") return source.pool(id);
    if (side !== "indexer") return unavailable();
    const height = Number(body.max_block);
    if (path === "/search/blocks") return { ...stamp(height), blocks: [{ block_identifier: block(height) }], total_count: 1 };
    if (path !== "/search/transactions") return unavailable();
    if (id) return source.direct(id);
    source.reads.push(body);
    const offset = Number(body.offset);
    const rows = source.transactions.filter(item => item.block_identifier.index >= Number(body.min_block)
      && item.block_identifier.index <= height);
    const answer = rows.slice(offset, offset + Number(body.limit));
    const next = offset + answer.length;
    return source.change({ ...page(answer, height), total_count: rows.length, next_offset: next === rows.length ? null : next }, offset);
  });
  const history = new ReminderHistory();
  return {
    source, ask, history,
    check: (ids = [a], older = false, current?: () => boolean) => history.check(ask, sender, pin, ids, older, current),
  };
}

test.each([true, false, null])("an outgoing self-payment can be included with finality %s", async finalized => {
  const { check, source } = fixture();
  source.direct = id => page([finalized === null ? row(id) : { ...row(id), finalized }]);
  expect(await check()).toEqual([{ id: a, kind: "included", height: 140, finalized }]);
  expect(source.reads).toHaveLength(0);
});

test("an exact empty answer must be distinguished from a pending transaction and a failed check", async () => {
  const { check, source, ask } = fixture();
  const absent = source.pool;
  source.pool = id => id === b ? { transaction: { transaction_identifier: { hash: id }, metadata: { kind: "transaction", sender } } } : absent(id);
  expect(await check([a, b])).toEqual([{ id: a, kind: "missing" }, { id: b, kind: "pending" }]);
  expect(ask.mock.calls[2][2]).toMatchObject({ transaction_identifier: { hash: a }, limit: 1 });
  source.pool = () => ({ transaction: { transaction_identifier: { hash: b }, metadata: { kind: "transaction", sender } } });
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
  source.pool = () => { throw new ChainError("refused", "Missing", { status: 404 }); };
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
  source.direct = unavailable;
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
});

test("a different sender, a block credit or invalid block data cannot retire the reminder", async () => {
  const { check, source } = fixture();
  const credit = {
    block_identifier: { index: 5, hash: a },
    transaction: {
      transaction_identifier: { hash: a }, metadata: { kind: "block", position: 0 },
      operations: [{ account: { address: sender }, type: "REWARD", amount: { value: "1" } }],
    },
  };
  for (const item of [row(a, 10, "other"), credit, row(a, 0), row(a, 151), { ...row(a), finalized: null },
    { ...row(a), block_identifier: { index: 150, hash: hash(42) } }, { ...row(a), transaction: {} }]) {
    source.direct = () => page([item]);
    expect(await check()).toEqual([{ id: a, kind: "failed" }]);
  }
  source.direct = () => ({ ...page([]), block_identifier: undefined });
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
});

test("one explicit action checks the fifth page for every outstanding ID, with a shared raw budget", async () => {
  const { check, source } = fixture();
  source.direct = () => page([row(hash(42))]);
  source.transactions[100] = row(a, 50);
  expect(await check([a, b])).toEqual([{ id: a, kind: "incomplete" }, { id: b, kind: "incomplete" }]);
  expect(source.reads.map(x => x.offset)).toEqual([0, 25, 50, 75]);
  const result = await check([a, b], true);
  expect(result).toEqual([{ id: a, kind: "included", height: 50, finalized: null }, { id: b, kind: "missing" }]);
  expect(source.reads.slice(4)).toEqual([{ address: sender, min_block: 1, max_block: 150, offset: 100, limit: 25 }]);
});

test("a rejected ID filter may use paged history, a transport failure may not", async () => {
  const { check, source } = fixture();
  source.direct = () => { throw new ChainError("refused", "Unsupported", { status: 400, field: "transaction_identifier" }); };
  source.transactions = [row(a)];
  expect(await check()).toMatchObject([{ id: a, kind: "included" }]);
  source.direct = unavailable;
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
  expect(source.reads).toHaveLength(1);
});

test("an old empty result never covers a payment in a new block", async () => {
  const { check, source } = fixture();
  source.direct = () => page([row(hash(10))], source.height);
  expect(await check()).toMatchObject([{ kind: "incomplete" }]);
  expect(await check([a], true)).toMatchObject([{ kind: "missing" }]);
  source.height = 151;
  source.transactions.unshift(row(a, 151));
  expect(await check()).toMatchObject([{ id: a, kind: "included", height: 151 }]);
  expect(source.reads.at(-1)).toEqual({ address: sender, min_block: 151, max_block: 151, offset: 0, limit: 25 });
});

test("the completion of a manual scan includes activity that arrived since page one", async () => {
  const { check, source } = fixture();
  source.direct = () => page([row(hash(10))]);
  await check();
  source.height = 151;
  source.transactions.unshift(row(a, 151));
  expect(await check([a], true)).toMatchObject([{ id: a, kind: "included", height: 151 }]);
  expect(source.reads.map(x => x.max_block)).toEqual([150, 150, 150, 150, 150, 151]);
});

test("a second batch cannot expand beyond four pages even with several unresolved records", async () => {
  const { check, source } = fixture();
  source.height = 400;
  source.transactions = Array.from({ length: 205 }, (_, i) => row(hash(10 + i), 400 - i));
  source.direct = () => page([row(hash(10))], 400);
  await check([a, b]);
  expect(await check([a, b], true)).toMatchObject([{ kind: "incomplete" }, { kind: "incomplete" }]);
  expect(source.reads.map(x => x.offset)).toEqual([0, 25, 50, 75, 100, 125, 150, 175]);
  expect(await check([a, b], true)).toMatchObject([{ kind: "missing" }, { kind: "missing" }]);
});

test("a missing anchor, bad offset, repeated row, skipped record or moving window cannot mean absence", async () => {
  const { check, source } = fixture();
  source.direct = () => page([row(hash(10))]);
  for (const change of [
    { block_identifier: null }, { block_identifier: block(149) }, { total_count: 124 },
    { next_offset: 25 }, { next_offset: 51 }, { next_offset: null },
    { transactions: [row(a)] }, { transactions: Array(25).fill(row(hash(100))) },
    { transactions: [null, ...source.transactions.slice(26, 50)] },
    { transactions: [row(hash(88), 150), ...source.transactions.slice(26, 50)] },
  ]) {
    source.change = (p, offset) => offset === 25 ? { ...p, ...change } : p;
    expect(await check()).toEqual([{ id: a, kind: "failed" }]);
  }
});

test("manual progress cannot move to another account, chain or set of IDs or overlap a running check", async () => {
  const { check, source, history, ask } = fixture();
  source.direct = () => page([row(hash(10))]);
  await check();
  expect(await check([b], true)).toEqual([{ id: b, kind: "failed" }]);
  await check();
  expect(await history.check(ask, "other", pin, [a], true)).toMatchObject([{ kind: "failed" }]);
  await check();
  expect(await history.check(ask, sender, { ...pin, genesisHash: hash(5) }, [a], true)).toMatchObject([{ kind: "failed" }]);
  await check();
  const more = check([a], true);
  const second = check([a], true);
  history.reset();
  await expect(second).rejects.toThrow();
  expect(await more).toMatchObject([{ kind: "failed" }]);
  expect(await check([a], true)).toMatchObject([{ kind: "failed" }]);
});

test("a disconnected session or a mismatching node stops the check before queries for an ID", async () => {
  const { check, ask } = fixture();
  expect(await check([a], false, () => false)).toMatchObject([{ kind: "failed" }]);
  expect(ask).not.toHaveBeenCalled();
  ask.mockResolvedValueOnce(status(149));
  expect(await check()).toMatchObject([{ kind: "failed" }]);
  ask.mockResolvedValueOnce({ ...status(150), metadata: { chain_id: 7 } });
  expect(await check()).toMatchObject([{ kind: "failed" }]);
  expect(ask.mock.calls.every(([, path]) => path === "/network/status")).toBe(true);
});

test("a new tip during the pool check requires a fresh lookup", async () => {
  const { check, source } = fixture();
  const missing = source.pool;
  source.pool = id => { source.height++; return missing(id); };
  expect(await check()).toEqual([{ id: a, kind: "failed" }]);
});

test("a fork with the same height and count invalidates the cursor", async () => {
  const { check, source, ask } = fixture();
  source.direct = () => page([row(hash(8))]);
  await check();
  const changed = { ...status(150), current_block_identifier: { index: 150, hash: hash(9) } };
  ask.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
  expect(await check([a], true)).toEqual([{ id: a, kind: "failed" }]);
  expect(source.reads).toHaveLength(4);
});
