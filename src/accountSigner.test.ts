import { beforeEach, expect, test, vi } from "vitest";
import { lockAllPq, openVaultKey } from "./pqKeys";
import { currentKey, MISSING_SIGNERS } from "./accountSigner";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));

// The send of an account whose keys are not just its own: the key that signs comes from the account's CURRENT record on
// the node, so the first send after a key rotation needs no manual step. The plugin is a fake that answers the commands
// this module uses and records what it was asked.

const WALLET = { id: "w1", address: "tice1own" };
const NEWKEY = { id: "w2", address: "tice1new" };
const ID = (digit: string) => digit.repeat(64);

let calls: { name: string; args: Record<string, unknown> }[] = [];
let nextHandle = 100;
let refuse = false;
let record: Record<string, unknown> = {};

native.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
  const name = command.replace("plugin:iceroot|", "");
  calls.push({ name, args: structuredClone(args ?? {}) });
  switch (name) {
    case "vault_unlock_wallet": return { key: nextHandle++, address: args!["address"], publicKey: "cd".repeat(8) };
    case "wallet_lock": return 1;
    case "id_link_open": return { link: 9, chainId: "c", genesis: "g", network: "devnet", token: { symbol: "ROOT", decimals: 18 } };
    case "id_link_close": case "id_key_release": return null;
    case "id_account_signer":
      if (refuse) throw { code: "BuildRefused", message: "the keys held do not sign for this account", details: { problem: "missing-signers", state: "key" } };
      return { key: nextHandle++, address: WALLET.address, members: [0], state: "key" };
    default: throw { code: "Unavailable", message: name };
  }
});

function reader(): HeartwoodReader & { asked: number } {
  const state = { asked: 0 };
  return Object.assign(state, {
    networkName: "devnet", target: { relay: "http://relay", indexer: "http://indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string) => { state.asked += 1; if (route !== "/account/details") throw new Error(route); return record; },
  }) as unknown as HeartwoodReader & { asked: number };
}
const details = (authentication: Record<string, unknown>) => ({ address: WALLET.address, nonce: "1", mempool_nonce: "1", block_identifier: { index: 5, hash: ID("c") }, authentication });
const open = (wallet: { id: string; address: string }) => openVaultKey(wallet.id, "p", { index: 0, address: wallet.address });
const signers = () => calls.filter(call => call.name === "id_account_signer");

beforeEach(async () => {
  lockAllPq(); calls = []; refuse = false; record = details({ state: "none" });
});

test("an account with no key on record is signed by the wallet's own key, with no signer", async () => {
  const own = await open(WALLET);
  expect(await currentKey("p", WALLET, reader(), [WALLET])).toBe(own.handle);
  expect(signers()).toHaveLength(0);
});

test("a locked wallet has no key to sign with", async () => {
  expect(await currentKey("p", WALLET, reader(), [WALLET, NEWKEY])).toBeUndefined();
  const other = await open(NEWKEY);
  expect(other.handle).toBeGreaterThan(0);
  record = details({ state: "none" });
  expect(await currentKey("p", WALLET, reader(), [WALLET, NEWKEY])).toBeUndefined();
});

test("after a key rotation the next send is signed by the signer made from the account's current record", async () => {
  const own = await open(WALLET);
  const fresh = await open(NEWKEY);
  record = details({ state: "key", key_id: ID("a") });
  const handle = await currentKey("p", WALLET, reader(), [WALLET, NEWKEY]);
  expect(handle).not.toBe(own.handle);
  expect(handle).not.toBe(fresh.handle);
  expect(signers()).toHaveLength(1);
  expect(signers()[0]!.args["keys"]).toEqual([own.handle, fresh.handle]);
  expect(JSON.parse(signers()[0]!.args["details"] as string)).toEqual({ address: WALLET.address, authentication: { state: "key", key_id: ID("a") } });
});

test("a signer made from the same record and keys is reused; another record makes another signer", async () => {
  await open(WALLET); await open(NEWKEY);
  record = details({ state: "key", key_id: ID("a") });
  const first = await currentKey("p", WALLET, reader(), [WALLET, NEWKEY]);
  expect(await currentKey("p", WALLET, reader(), [WALLET, NEWKEY])).toBe(first);
  expect(signers()).toHaveLength(1);
  record = details({ state: "key", key_id: ID("b") });
  const second = await currentKey("p", WALLET, reader(), [WALLET, NEWKEY]);
  expect(second).not.toBe(first);
  expect(signers()).toHaveLength(2);
  // The signer of the old record is released once the new one is made.
  expect(calls.some(call => call.name === "id_key_release" && call.args["key"] === first)).toBe(true);
});

test("a lock ends the signer: the next send makes a new one", async () => {
  await open(WALLET); await open(NEWKEY);
  record = details({ state: "key", key_id: ID("a") });
  await currentKey("p", WALLET, reader(), [WALLET, NEWKEY]);
  lockAllPq();
  await open(WALLET); await open(NEWKEY);
  await currentKey("p", WALLET, reader(), [WALLET, NEWKEY]);
  expect(signers()).toHaveLength(2);
});

test("when the keys held are not those the record names, the send says so in words", async () => {
  await open(WALLET);
  record = details({ state: "key", key_id: ID("a") });
  refuse = true;
  await expect(currentKey("p", WALLET, reader(), [WALLET, NEWKEY])).rejects.toThrow(MISSING_SIGNERS);
});

test("a record already read is not read again", async () => {
  await open(WALLET);
  const node = reader();
  const known = { address: WALLET.address, nonce: 1n, mempoolNonce: 1n, height: 5, authentication: { state: "none" as const, members: [] }, signerJson: "{}" };
  await currentKey("p", WALLET, node, [WALLET], known);
  expect(node.asked).toBe(0);
});
