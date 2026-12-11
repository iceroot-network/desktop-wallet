import { expect, test, vi } from "vitest";

// The sessions of a transfer and of a validator operation learn where a sent transaction stands from the reader they are
// given. It must ask the indexer for the transaction by its id (`lookup`) before it reads the history, which a validator's
// block rewards fill. The sessions are recorded here and their readers are called as the state read calls them.
const made = vi.hoisted(() => ({ transfer: [] as { reader: { history: unknown; lookup: unknown } }[], validator: [] as { reader: { history: unknown; lookup: unknown } }[] }));
vi.mock("./shared/wallet-ops/transferSession", () => ({ TransferSession: class { constructor(deps: { reader: { history: unknown; lookup: unknown } }) { made.transfer.push(deps); } } }));
vi.mock("./validatorSession", () => ({ ValidatorSession: class { constructor(deps: { reader: { history: unknown; lookup: unknown } }) { made.validator.push(deps); } } }));

import { openHeartwood } from "./heartwoodNetwork";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay } from "./test/heartwoodReplay";
import { walletOperations } from "./walletOperations";

const setting = {
  kind: "custom" as const, relay: RELAY_BASE, indexer: INDEXER_BASE,
  chainId: String(RECORDED.configuration.chain_id), nethash: RECORDED.configuration.genesis_hash,
};
const wallet = { id: "wallet", name: "Wallet", kind: "watch" as const, address: FUNDED_ADDRESS, createdAt: "" };

test("the transfer and validator sessions read a sent transaction by its id, then the history", async () => {
  const { post, calls } = replay();
  const { net } = await openHeartwood(setting, post);
  const operations = walletOperations(net, setting, "profile", wallet);
  operations.session(() => {});
  operations.validatorSession(() => {});
  const id = RECORDED.history.transactions[0]!.transaction.transaction_identifier.hash;
  for (const { reader } of [made.transfer[0]!, made.validator[0]!]) {
    expect(typeof reader.lookup).toBe("function");
    const found = await (reader.lookup as (address: string, id: string) => Promise<readonly { id: string }[]>)(wallet.address, id);
    expect(found.map(entry => entry.id)).toContain(id);
    const last = calls.at(-1)!;
    expect(last.route).toBe("/search/transactions");
    expect(last.body).toMatchObject({ transaction_identifier: { hash: id }, limit: 1 });
    const page = await (reader.history as (address: string, offset?: number, limit?: number) => Promise<{ entries: unknown[]; skipped: number }>)(wallet.address, 0, 25);
    expect(page.entries.length).toBeGreaterThan(0);
    expect(page.skipped).toBe(0);
  }
});
