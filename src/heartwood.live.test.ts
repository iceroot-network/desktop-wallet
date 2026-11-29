// A short live check of the wallet's read path against a running network of the current API: the
// configuration, status and indexer, the balance and history of a funded devnet account, the newest
// blocks and the validator directory, read through the wallet's own modules.
//
//   node scripts/heartwood-live.mjs
//
// `scripts/heartwood-live.mjs` runs this file with ICEROOT_HEARTWOOD_RELAY, ICEROOT_HEARTWOOD_INDEXER
// (optional) and ICEROOT_HEARTWOOD_ADDRESS set. Without them the test is skipped, so `npm test`
// never needs a network. It only reads; it sends no transaction and holds no key.

import { describe, expect, test } from "vitest";
import { checkEndpoint, indexerFor } from "./networks";
import { openHeartwood } from "./heartwoodNetwork";
import { formatAmount, historyOf, loadWalletData } from "./walletData";
import { heartwoodOf, recordFinality } from "./heartwoodNetwork";

const relayText: string | undefined = import.meta.env.ICEROOT_HEARTWOOD_RELAY;
const indexerText: string | undefined = import.meta.env.ICEROOT_HEARTWOOD_INDEXER;
const address: string | undefined = import.meta.env.ICEROOT_HEARTWOOD_ADDRESS;

describe.skipIf(!relayText || !address)("the wallet's read path on a live network", () => {
  const relay = checkEndpoint(relayText ?? "127.0.0.1:1");
  const indexer = indexerText ? checkEndpoint(indexerText) : relay.ok ? { ok: true as const, base: indexerFor(relay.base) } : relay;

  test("connects, pins the chain and reads the network", async () => {
    expect(relay.ok && indexer.ok).toBe(true);
    if (!relay.ok || !indexer.ok || !indexer.base) return;
    const { net, nethash, chainId } = await openHeartwood({ relay: relay.base, indexer: indexer.base });
    const chain = heartwoodOf(net)!;
    console.log(`network ${chain.config.name}, chain ${chainId}, genesis ${nethash.slice(0, 12)}..., height ${chain.status.height}, finality ${chain.status.finalizedHeight ?? "not enforced"}`);
    expect(chain.config.name).toMatch(/^[a-z0-9-]+$/);
    expect(nethash).toMatch(/^[0-9a-f]{64}$/);
    expect(chain.status.height).toBeGreaterThan(0);
    // Connecting again with the pin reaches the same chain; another chain id would be refused.
    await openHeartwood({ relay: relay.base, indexer: indexer.base, nethash, chainId });
    await expect(openHeartwood({ relay: relay.base, indexer: indexer.base, nethash, chainId: String(Number(chainId) + 1) })).rejects.toMatchObject({ code: "NetworkMismatch" });
  });

  test("loads the balance, the history, the blocks and the validators of a funded account", async () => {
    if (!relay.ok || !indexer.ok || !indexer.base || !address) return;
    const { net } = await openHeartwood({ relay: relay.base, indexer: indexer.base });
    const data = await loadWalletData(net, [{ id: "funded", name: "Funded", address }]);
    expect(data.unreadable).toEqual([]);
    const [wallet] = data.wallets;
    console.log(`balance ${formatAmount(net, wallet!.balance)} at block ${data.height}, validators ${data.validators.length}`);
    expect(wallet!.balance).toBeGreaterThan(0n);
    expect(data.validators.length).toBeGreaterThan(0);

    const history = await historyOf(net, address, 1);
    console.log(`history ${history.records.length} records on page 1, more pages ${history.hasNext}, newest ${history.records[0]?.details.kind} in block ${history.records[0]?.block?.height}`);
    expect(history.records.length).toBeGreaterThan(0);
    expect(history.records.every(record => record.block !== undefined && /^[0-9a-f]{64}$/.test(record.id))).toBe(true);
    expect(history.records.map(record => recordFinality(record))).toSatisfy((list: (boolean | null)[]) => list.every(value => value === list[0]));

    const blocks = await heartwoodOf(net)!.reader.blocks(0, 5);
    console.log(`blocks ${blocks.blocks.map(block => block.height).join(", ")} of ${blocks.total}`);
    expect(blocks.blocks.length).toBeGreaterThan(0);
    expect(blocks.blocks.every((block, index) => index === 0 || block.height < blocks.blocks[index - 1]!.height)).toBe(true);
  });
});
