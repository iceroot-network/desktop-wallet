import { afterEach, expect, test, vi } from "vitest";
import { openHeartwood } from "./heartwoodNetwork";
import { SWAP_TESTNET } from "./swapProtocol";
import { clearReceipt, loadReceipt, saveReceipt, trackReceipt, type SwapReceipt } from "./swapReceipt";
import { addressFor } from "./test/addresses";
import { INDEXER_BASE, RECORDED, RELAY_BASE, replay, type Call } from "./test/heartwoodReplay";
import { walletOperations } from "./walletOperations";

const { chainId, genesisHash, network } = SWAP_TESTNET;
const taker = addressFor("taker");
const receipt: SwapReceipt = {
  taker, chainId, genesisHash, offerId: "a".repeat(64), transactionId: "b".repeat(64), expiryHeight: 120,
};
const fill = {
  taker, offer_id: receipt.offerId, transaction_identifier: { hash: receipt.transactionId },
  block_identifier: { index: 101, hash: "c".repeat(64) },
};
const other = { ...fill, taker: addressFor("another taker"), transaction_identifier: { hash: "d".repeat(64) } };
const tip = RECORDED.status.current_block_identifier;

async function fixture() {
  const setting = { kind: "testnet" as const, relay: RELAY_BASE, indexer: INDEXER_BASE, chainId: String(chainId), nethash: genesisHash };
  const wallet = { id: "w", name: "Wallet", kind: "phrase" as const, address: taker, createdAt: "" };
  const timestamp = Date.now();
  const relay = {
    ...RECORDED.status, current_block_timestamp: timestamp,
    metadata: { ...RECORDED.status.metadata, chain_id: chainId, finalized_height: 101 },
    genesis_block_identifier: { index: 1, hash: genesisHash },
  };
  const index = structuredClone(relay);
  const history = (rows: object[]) => ({ swaps: rows, total_count: rows.length, block_identifier: tip, timestamp });
  const source: { answer: unknown } = { answer: history([]) };
  const { post, calls } = replay({
    "/network/list": { network_identifiers: [{ blockchain: "iceroot", network }] },
    "/network/configuration": { ...RECORDED.configuration, network, chain_id: chainId, genesis_hash: genesisHash },
    "/network/status": ({ base }: Call) => base === RELAY_BASE ? relay : index,
    "/indexer/status": { ...RECORDED.indexerStatus, chain_id: chainId, genesis_hash: genesisHash },
    "/swap/list": () => source.answer,
  });
  const { net } = await openHeartwood(setting, post);
  const ops = walletOperations(net, setting, "profile", wallet);
  return { ops, relay, index, history, source, calls, poll: () => trackReceipt(ops, receipt) };
}

afterEach(() => vi.unstubAllGlobals());

test("save and load use the encrypted profile, selected wallet and previous transaction ID", async () => {
  const { ops } = await fixture();
  const invoke = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(receipt);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  expect(await loadReceipt(ops)).toBeNull();
  const previous = "e".repeat(64);
  await saveReceipt(ops, receipt, previous);
  expect(await loadReceipt(ops)).toEqual(receipt);
  const load = ["swap_receipt", { profileId: "profile", taker, receipt: null, previous: null }];
  expect(invoke.mock.calls.map(([name, args]) => [name, args])).toEqual([load, ["swap_receipt", { profileId: "profile", taker, receipt, previous }], load]);
});

test("clearing a refused take checks the wallet, chain, transaction ID and confirmation", async () => {
  const { ops } = await fixture();
  const invoke = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  await expect(clearReceipt(ops, { ...receipt, taker: other.taker })).rejects.toThrow();
  await expect(clearReceipt(ops, { ...receipt, chainId: 27668 })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await clearReceipt(ops, receipt);
  expect(invoke.mock.calls[0].slice(0, 2)).toEqual(["swap_receipt", {
    profileId: "profile", taker, receipt: null, previous: receipt.transactionId, clear: true,
  }]);
  await expect(clearReceipt(ops, receipt)).rejects.toThrow(/clear/);
});

test("stale, wrong-chain, malformed or unreadable receipts fail closed", async () => {
  const { ops } = await fixture();
  const invoke = vi.fn();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  for (const invalid of [{ taker: addressFor("other") }, { chainId: 27668 }, { genesisHash: "f".repeat(64) },
    { expiryHeight: 1 }, { expiryHeight: 2 ** 32 }, { offerId: "" }, { transactionId: "A".repeat(64) }, { extra: true }]) {
    const value = { ...receipt, ...invalid };
    invoke.mockResolvedValueOnce(value);
    await expect(loadReceipt(ops)).rejects.toThrow();
    await expect(saveReceipt(ops, value, null)).rejects.toThrow();
    expect((await trackReceipt(ops, value)).resolved).toBe(false);
  }
  invoke.mockRejectedValueOnce(new Error("locked")).mockRejectedValueOnce(new Error("stale"));
  await expect(loadReceipt(ops)).rejects.toThrow(/read/);
  await expect(saveReceipt(ops, receipt, null)).rejects.toThrow(/save/);
  for (const result of [null, { ...receipt, offerId: "1".repeat(64) }, { ...receipt, transactionId: "2".repeat(64) },
    { ...receipt, expiryHeight: 122 }]) {
    invoke.mockResolvedValueOnce(result);
    await expect(saveReceipt(ops, receipt, null)).rejects.toThrow();
  }
});

test("an inclusion can disappear, return and become final only at the lower of both finality heights", async () => {
  const { source, index, history, calls, poll } = await fixture();
  index.metadata.finalized_height = 100;
  source.answer = history([fill]);
  expect(await poll()).toEqual({ resolved: false, message: expect.stringMatching(/included in block 101/) });
  source.answer = history([]);
  expect(await poll()).toEqual({ resolved: false, message: expect.stringMatching(/unknown/) });
  source.answer = new Error("indexer catching up");
  expect((await poll()).resolved).toBe(false);
  source.answer = history([fill]);
  index.metadata.finalized_height = 101;
  expect(await poll()).toEqual({ resolved: true, message: expect.stringMatching(/Your swap.*finalized/) });
  expect(calls.filter(c => c.route === "/swap/list")).toEqual(Array(4).fill({
    base: INDEXER_BASE, route: "/swap/list",
    body: { network_identifier: { blockchain: "iceroot", network }, offer_id: receipt.offerId,
      limit: 1, offset: 0, min_block: 1, max_block: tip.index },
  }));
});

test("a competing fill never counts as this transaction, and can also disappear", async () => {
  const { source, relay, history, poll } = await fixture();
  source.answer = history([other]);
  relay.metadata.finalized_height = 100;
  expect(await poll()).toEqual({ resolved: false, message: expect.stringMatching(/Another taker.*included/) });
  source.answer = history([]);
  expect((await poll()).resolved).toBe(false);
  relay.metadata.finalized_height = 101;
  source.answer = history([other]);
  expect(await poll()).toEqual({ resolved: true, message: expect.stringMatching(/Another taker.*finalized/) });
  source.answer = history([{ ...other, taker }]);
  expect(await poll()).toEqual({ resolved: true, message: expect.stringMatching(/different transaction/) });
});

test("an unseen trade must wait for matching fresh Testnet tips and finality through the last fill block", async () => {
  const { index, relay, source, history, poll } = await fixture();
  index.metadata.finalized_height = 119;
  relay.metadata.finalized_height = 118;
  expect((await poll()).resolved).toBe(false);
  relay.metadata.finalized_height = 119;
  expect(await poll()).toEqual({ resolved: true, message: expect.stringMatching(/expired without a fill/) });
  for (const status of [index, relay]) {
    const good = structuredClone(status);
    for (const change of [
      { current_block_identifier: { ...tip, hash: "e".repeat(64) } },
      { current_block_identifier: { ...tip, index: tip.index - 1 } },
      { current_block_timestamp: Date.now() - 121_000 },
      { sync_status: { synced: false } },
      { genesis_block_identifier: { index: 1, hash: "5".repeat(64) } },
      { metadata: { ...good.metadata, chain_id: 27668 } },
      { metadata: { ...good.metadata, finalized_height: tip.index + 1 } },
      { metadata: { ...good.metadata, finalized_height: undefined } },
    ]) {
      Object.assign(status, change);
      expect((await poll()).resolved).toBe(false);
      Object.assign(status, good);
    }
  }
  for (const change of [{ total_count: 1 }, { total_count: undefined }, { next_offset: 1 },
    { block_identifier: { ...tip, hash: "7".repeat(64) } }, { timestamp: 1 }]) {
    source.answer = { ...history([]), ...change };
    expect((await poll()).resolved).toBe(false);
  }
});

test("impossible, incomplete and contradictory fills do not retire the receipt", async () => {
  const { source, history, poll, relay, index } = await fixture();
  index.metadata.finalized_height = relay.metadata.finalized_height = 130;
  for (const change of [{ taker: other.taker }, { taker: "not an address" }, { transaction_identifier: {} },
    { offer_id: other.transaction_identifier.hash }, { block_identifier: { ...fill.block_identifier, index: 120 } },
    { block_identifier: { ...fill.block_identifier, index: 0 } }, { block_identifier: { index: 101 } }]) {
    source.answer = history([{ ...fill, ...change }]);
    expect((await poll()).resolved).toBe(false);
  }
  source.answer = history([fill, other]);
  expect((await poll()).resolved).toBe(false);
});
