import { expect, test } from "vitest";
import { ChainError, HeartwoodReader, addressProblemFor, readHistory, readStatus } from "./heartwood";
import { readAssetInfo } from "./chainReads";
import { HeartwoodReader as SharedReader } from "./shared/wallet-ops/heartwood";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay, withFinality } from "./test/heartwoodReplay";

const target = { relay: RELAY_BASE, indexer: INDEXER_BASE };

test("reads the configuration after asking the node for its network name", async () => {
  const { post, calls } = replay();
  const config = await new HeartwoodReader(target, post).configuration();
  expect(config).toMatchObject({ chainId: 27668, name: "devnet", hrp: "tice", token: { symbol: "ROOT", decimals: 18 }, blockTime: 8, activeValidators: 53, signatureScheme: "ml-dsa-65" });
  expect(config.genesisHash).toMatch(/^[0-9a-f]{64}$/);
  expect(calls.map(call => call.route)).toEqual(["/network/list", "/network/configuration"]);
  expect(calls[1]?.body).toEqual({ network_identifier: { blockchain: "iceroot", network: "devnet" } });
});

test("reads the relay's status, with the finalized height only where the network has one", async () => {
  const reader = new HeartwoodReader(target, replay().post);
  await reader.configuration();
  const status = await reader.status();
  expect(status).toMatchObject({ chainId: 27668, seats: 53, finalizedHeight: null, synced: true });
  expect(status.height).toBeGreaterThan(0);
  const finalReader = new HeartwoodReader(target, replay({ "/network/status": withFinality(41) }).post);
  await finalReader.configuration();
  expect((await finalReader.status()).finalizedHeight).toBe(41);
  expect(() => readStatus({ ...RECORDED.status, metadata: { ...RECORDED.status.metadata, finalized_height: -1 } })).toThrow(ChainError);
});

test("reads the indexer's status from the indexer's own address", async () => {
  const { post, calls } = replay();
  const reader = new HeartwoodReader(target, post);
  await reader.configuration();
  const seen = await reader.indexerStatus();
  expect(seen).toMatchObject({ chainId: 27668, state: "following" });
  expect(calls.at(-1)?.base).toBe(INDEXER_BASE);
  await expect(new HeartwoodReader({ relay: RELAY_BASE, indexer: null }, post).indexerStatus()).rejects.toMatchObject({ code: "unavailable" });
  const bad = new HeartwoodReader(target, replay({ "/indexer/status": { ...RECORDED.indexerStatus, state: "sleeping" } }).post);
  await bad.configuration();
  await expect(bad.indexerStatus()).rejects.toMatchObject({ code: "bad-answer" });
});

test("reads a funded account: its ROOT balance, nonce and details", async () => {
  const { post, calls } = replay();
  const reader = new HeartwoodReader(target, post);
  await reader.configuration();
  const account = await reader.account(FUNDED_ADDRESS);
  expect(account.address).toBe(FUNDED_ADDRESS);
  expect(account.balance).toBe(BigInt(RECORDED.balance.balances[0]!.value));
  expect(account.balance > 0n).toBe(true);
  expect(account).toMatchObject({ exists: true, nonce: 2n, pendingNonce: 2n, authentication: { state: "key" } });
  expect(account.authentication?.keyId).toMatch(/^[0-9a-f]{64}$/);
  expect(calls.filter(call => call.route.startsWith("/account")).map(call => [call.base, call.route])).toEqual([[RELAY_BASE, "/account/balance"], [RELAY_BASE, "/account/details"]]);
  expect(calls.at(-1)?.body["account_identifier"]).toEqual({ address: FUNDED_ADDRESS });
});

test("a single account balance must fit in u128 even when returned in parts", async () => {
  const balance = async (...values: bigint[]) => {
    const balances = values.map(value => ({ ...RECORDED.balance.balances[0], value: String(value) }));
    const reader = new HeartwoodReader(target, replay({ "/account/balance": { ...RECORDED.balance, balances } }).post);
    await reader.configuration();
    return (await reader.account(FUNDED_ADDRESS)).balance;
  };
  const max = (1n << 128n) - 1n;
  expect(await balance(max)).toBe(max);
  await expect(balance(max + 1n)).rejects.toMatchObject({ code: "bad-answer" });
  await expect(balance(max, 1n)).rejects.toMatchObject({ code: "bad-answer" });
});

test("a signed history amount checks the magnitude of both debits and credits", () => {
  const source = RECORDED.history.transactions[0]!;
  const row = (value: bigint) => ({
    ...source,
    transaction: {
      ...source.transaction,
      metadata: { ...source.transaction.metadata, type_name: "GENESIS_ISSUE" },
      operations: [{ type: "GENESIS_ISSUE", account: { address: FUNDED_ADDRESS }, amount: { value: String(value) } }],
    },
  });
  const max = (1n << 128n) - 1n;
  const page = readHistory({ transactions: [row(max), row(-max), row(max + 1n), row(-max - 1n)] }, FUNDED_ADDRESS);
  expect(page.skipped).toBe(2);
  expect(page.entries.map(entry => entry.amount)).toEqual([max, undefined]);
});

test("an asset supply must fit in u128", async () => {
  const id = "ab".repeat(32);
  const currency = { symbol: "PAX", decimals: 2, metadata: { asset_id: id } };
  const supply = async (value: bigint) => {
    const reader = new SharedReader(target, replay({ "/asset": { asset: { currency, supply: String(value) } } }).post);
    return (await readAssetInfo(reader, id)).supply;
  };
  const max = (1n << 128n) - 1n;
  expect(await supply(max)).toBe(max);
  await expect(supply(max + 1n)).rejects.toMatchObject({ code: "bad-answer" });
});

test("pending activity uses both nonce values from the requested account details", async () => {
  const check = async (details: object) => {
    const data = { ...RECORDED.details, address: FUNDED_ADDRESS, nonce: "10", mempool_nonce: "14", ...details };
    const { post, calls } = replay({ "/account/details": data });
    const reader = new HeartwoodReader(target, post);
    await reader.configuration();
    const result = await reader.account(FUNDED_ADDRESS);
    expect(calls.filter(call => call.route === "/account/details")).toHaveLength(1);
    return result.pendingAtNode === true;
  };
  expect(await check({})).toBe(true);
  expect(await check({ nonce: "14" })).toBe(false);
  expect(await check({ nonce: "15" })).toBe(false);
  expect(await check({ nonce: undefined })).toBe(false);
  expect(await check({ address: "elsewhere" })).toBe(false);
  expect(await check({ mempool_nonce: undefined })).toBe(false);
  expect(await check({ mempool_nonce: "18446744073709551616" })).toBe(false);
});

test("only a valid registered name for the requested address is shown, independently of validator status", async () => {
  const account = async (details: object) => {
    const reader = new HeartwoodReader(target, replay({ "/account/details": { ...RECORDED.details, ...details } }).post);
    await reader.configuration();
    return reader.account(FUNDED_ADDRESS);
  };
  expect(await account({ name: "alder" })).toMatchObject({ registeredName: "alder", validatorName: null });
  expect(await account({ name: "pine", ever_validator: true })).toMatchObject({ registeredName: "pine", validatorName: "pine" });
  expect((await account({ name: "alder", address: "another-account" })).registeredName).toBeUndefined();
  expect((await account({ name: "invalid name" })).registeredName).toBeUndefined();
});

test("an account of another asset only counts ROOT, and an empty answer is a zero balance", async () => {
  const other = { ...RECORDED.balance, balances: [{ value: "5", currency: { symbol: "XYZ", decimals: 2, metadata: { asset_id: "11".repeat(32) } } }] };
  const reader = new HeartwoodReader(target, replay({ "/account/balance": other }).post);
  await reader.configuration();
  expect((await reader.account(FUNDED_ADDRESS)).balance).toBe(0n);
  const none = new HeartwoodReader(target, replay({ "/account/balance": { ...RECORDED.balance, balances: [] } }).post);
  await none.configuration();
  expect((await none.account(FUNDED_ADDRESS)).balance).toBe(0n);
});

test("reads a page of history with the direction of each transaction for the account", async () => {
  const { post, calls } = replay();
  const reader = new HeartwoodReader(target, post);
  await reader.configuration();
  const page = await reader.history(FUNDED_ADDRESS, 0, 2);
  expect(calls.at(-1)).toMatchObject({ base: INDEXER_BASE, route: "/search/transactions", body: { address: FUNDED_ADDRESS, offset: 0, limit: 2 } });
  expect(page.total).toBe(3);
  expect(page.nextOffset).toBe(2);
  const [transfer] = page.entries;
  expect(transfer).toMatchObject({ type: "TRANSFER", sender: FUNDED_ADDRESS, direction: "sent", nonce: 2n, finalized: null });
  expect(transfer?.fee).toBeGreaterThan(0n);
  expect(transfer?.payments.length).toBeGreaterThan(0);
  expect(transfer?.id).toMatch(/^[0-9a-f]{64}$/);
});

test.each(["TRANSFER", "BURN"])("history skips only %s rows with invalid asset precision", async type => {
  const source = RECORDED.history.transactions[0]!;
  const asset = { symbol: "PAX", metadata: { asset_id: "cd".repeat(32) } };
  const body = type === "BURN" ? { amount: "1" } : { outputs: [{ recipient: FUNDED_ADDRESS, amount: "1" }] };
  const row = (id: string, decimals: unknown) => ({
    ...source,
    transaction: {
      ...source.transaction,
      transaction_identifier: { hash: id.repeat(64) },
      metadata: { ...source.transaction.metadata, type_name: type, body },
      operations: [{ type, amount: { value: "1", currency: { ...asset, decimals } } }],
    },
  });
  const transactions = [
    row("a", 0), row("b", 19), row("c", -1), row("d", 1.5),
    row("e", "2"), row("f", null), row("1", undefined), row("2", 18),
  ];
  const reader = new HeartwoodReader(target, replay({
    "/search/transactions": { transactions, total_count: transactions.length },
  }).post);
  await reader.configuration();
  const page = await reader.history(FUNDED_ADDRESS);
  expect(page.skipped).toBe(6);
  expect(page.total).toBe(transactions.length);
  expect(page.entries.map(entry => entry.asset?.decimals)).toEqual([0, 18]);
});

test("looks a transaction up by its id in one request, read for the account", async () => {
  const { post, calls } = replay();
  const reader = new HeartwoodReader(target, post);
  await reader.configuration();
  const wanted = RECORDED.history.transactions[0]!.transaction.transaction_identifier.hash;
  const entries = await reader.lookup(FUNDED_ADDRESS, wanted);
  expect(calls.at(-1)).toMatchObject({ base: INDEXER_BASE, route: "/search/transactions", body: { transaction_identifier: { hash: wanted }, limit: 1 } });
  expect(calls.at(-1)?.body).not.toHaveProperty("offset");
  expect(entries[0]).toMatchObject({ id: wanted, sender: FUNDED_ADDRESS, direction: "sent" });
  const none = new HeartwoodReader(target, replay({ "/search/transactions": { ...RECORDED.history, transactions: [], total_count: 0 } }).post);
  await none.configuration();
  expect(await none.lookup(FUNDED_ADDRESS, "ab".repeat(32))).toEqual([]);
});

test("a transaction another account sent to the address reads as received, and a self-payment as to-self", async () => {
  const recorded = RECORDED.history.transactions[0]!;
  const recipient = recorded.transaction.operations.find(operation => operation.type === "TRANSFER" && operation.account.address !== FUNDED_ADDRESS)!.account.address;
  const reader = new HeartwoodReader(target, replay().post);
  await reader.configuration();
  expect((await reader.history(recipient)).entries[0]?.direction).toBe("received");
  const toSelf = JSON.parse(JSON.stringify(RECORDED.history)) as typeof RECORDED.history;
  const meta = toSelf.transactions[0]!.transaction.metadata as { body: { outputs: { recipient: string; amount: string }[] } };
  meta.body.outputs = meta.body.outputs.map(output => ({ ...output, recipient: FUNDED_ADDRESS }));
  const own = new HeartwoodReader(target, replay({ "/search/transactions": toSelf }).post);
  await own.configuration();
  expect((await own.history(FUNDED_ADDRESS)).entries[0]?.direction).toBe("to-self");
});

test("shows the finality of a transaction and of a block when the node reports it", async () => {
  const history = JSON.parse(JSON.stringify(RECORDED.history)) as typeof RECORDED.history;
  (history.transactions[0]!.transaction.metadata as Record<string, unknown>)["finalized"] = true;
  (history.transactions[1]!.transaction.metadata as Record<string, unknown>)["finalized"] = false;
  const blocks = JSON.parse(JSON.stringify(RECORDED.blocks)) as typeof RECORDED.blocks;
  (blocks.blocks[0] as Record<string, unknown>)["finalized"] = true;
  const reader = new HeartwoodReader(target, replay({ "/search/transactions": history, "/search/blocks": blocks }).post);
  await reader.configuration();
  expect((await reader.history(FUNDED_ADDRESS)).entries.map(entry => entry.finalized)).toEqual([true, false]);
  expect((await reader.blocks()).blocks.map(block => block.finalized)).toEqual([true, null, null]);
});

test("reads the newest blocks and the validator directory", async () => {
  const { post, calls } = replay();
  const reader = new HeartwoodReader(target, post);
  await reader.configuration();
  const blocks = await reader.blocks(0, 3);
  expect(calls.at(-1)).toMatchObject({ base: INDEXER_BASE, route: "/search/blocks", body: { offset: 0, limit: 3 } });
  expect(blocks.blocks).toHaveLength(3);
  expect(blocks.blocks[0]).toMatchObject({ transactions: expect.any(Number), producer: expect.stringMatching(/^tice1/) });
  expect(blocks.blocks[0]!.height).toBeGreaterThan(blocks.blocks[1]!.height);
  const validators = await reader.validators(0, 100);
  expect(calls.at(-1)).toMatchObject({ base: RELAY_BASE, route: "/validator/list" });
  expect(validators.validators[0]).toMatchObject({ name: RECORDED.validators.validators[0]!.name, status: "active", rank: 1, voteWeight: BigInt(RECORDED.validators.validators[0]!.ranking.vote_weight) });
  expect(validators.total).toBeGreaterThanOrEqual(validators.validators.length);
});

test("an answer in another form is a bad answer, and a node's error text stays in the details", async () => {
  const shapes: [string, unknown, (reader: HeartwoodReader) => Promise<unknown>][] = [
    ["/account/balance", { ...RECORDED.balance, balances: [{ value: "-1", currency: { metadata: { asset_id: "00".repeat(32) } } }] }, reader => reader.account(FUNDED_ADDRESS)],
    ["/search/blocks", { ...RECORDED.blocks, blocks: [{ ...RECORDED.blocks.blocks[0], total_fee: 7 }] }, reader => reader.blocks()],
    ["/search/transactions", { ...RECORDED.history, transactions: "none" }, reader => reader.history(FUNDED_ADDRESS)],
    ["/validator/list", { ...RECORDED.validators, validators: [{ ...RECORDED.validators.validators[0], status: "gone" }] }, reader => reader.validators()],
  ];
  for (const [route, answer, read] of shapes) {
    const reader = new HeartwoodReader(target, replay({ [route]: answer }).post);
    await reader.configuration();
    await expect(read(reader), route).rejects.toMatchObject({ code: "bad-answer" });
  }
  const refusing = new HeartwoodReader(target, async () => { throw new ChainError("refused", "The node refused the request.", { status: 400, nodeCode: "network_mismatch" }); });
  await expect(refusing.configuration()).rejects.toMatchObject({ code: "refused", details: { nodeCode: "network_mismatch" } });
  await expect(new HeartwoodReader(target, async () => "text").configuration()).rejects.toBeInstanceOf(ChainError);
});

test("an address is checked as Bech32m with the network's prefix and 32 bytes", () => {
  expect(addressProblemFor(FUNDED_ADDRESS, "tice")).toBeNull();
  expect(addressProblemFor(` ${FUNDED_ADDRESS} `, "tice")).toBeNull();
  expect(addressProblemFor(FUNDED_ADDRESS, "ice")).toMatch(/^bad checksum|wrong prefix/);
  expect(addressProblemFor(`${FUNDED_ADDRESS.slice(0, -1)}q`, "tice")).toBe("bad checksum");
  expect(addressProblemFor(FUNDED_ADDRESS.toUpperCase(), "tice")).toMatch(/bad format/);
  expect(addressProblemFor("tice1abc", "tice")).toBe("bad format");
  expect(addressProblemFor("dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn", "tice")).toMatch(/^bad format/);
  expect(addressProblemFor("", "tice")).toBe("bad format");
  // The all-zero address is a normal address; a valid Bech32m string of 20 bytes is refused by its
  // length, and one whose padding bits are set by its padding.
  expect(addressProblemFor("tice1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq6mcvt", "tice")).toBeNull();
  expect(addressProblemFor("tice1qqqsyqcyq5rqwzqfpg9scrgwpugpzysn5hmp56", "tice")).toBe("wrong length");
  expect(addressProblemFor("tice1qqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0sfws6vj", "tice")).toBeNull();
  expect(addressProblemFor("tice1lllllllllllllllllllllllllllllllllllllllllllllllllllszycf9u", "tice")).toBeNull();
  expect(addressProblemFor("tice1llllllllllllllllllllllllllllllllllllllllllllllllllllaft46y", "tice")).toBe("bad padding");
});

test("reads the network's smallest burn from its configuration, and none when it does not state one", async () => {
  const stated = { ...RECORDED.configuration, milestone: { ...RECORDED.configuration.milestone, "burn.minimumAmount": "20000000000000000" } };
  expect((await new HeartwoodReader(target, replay({ "/network/configuration": stated }).post).configuration()).burnMinimum).toBe(20_000_000_000_000_000n);
  expect((await new HeartwoodReader(target, replay().post).configuration()).burnMinimum).toBeNull();
  const bad = { ...RECORDED.configuration, milestone: { ...RECORDED.configuration.milestone, "burn.minimumAmount": "0.02" } };
  await expect(new HeartwoodReader(target, replay({ "/network/configuration": bad }).post).configuration()).rejects.toBeInstanceOf(ChainError);
});

test("a missing name is distinct from relay failure or a malformed binding", async () => {
  const lookup = async (response: unknown, hrp = "tice") => {
    const reader = new HeartwoodReader(target, replay({ "/name": response }).post);
    await reader.configuration();
    return reader.resolveName("Alice", hrp);
  };
  expect(await lookup(new ChainError("refused", "", { status: 404, nodeCode: "name_not_found" }))).toBeNull();
  for (const failure of [new ChainError("refused", "", { status: 404 }), new ChainError("unavailable", "offline"),
    new ChainError("refused", "", { status: 500, nodeCode: "name_not_found" })]) {
    await expect(lookup(failure)).rejects.toBe(failure);
  }
  const name = { name: "alice", holder: FUNDED_ADDRESS };
  for (const bad of [null, {}, { name: "bob", holder: FUNDED_ADDRESS }, { ...name, holder: " " + FUNDED_ADDRESS },
    { ...name, holder: FUNDED_ADDRESS.slice(0, -1) + "x" }]) {
    await expect(lookup({ name: bad })).rejects.toMatchObject({ code: "bad-answer" });
  }
  await expect(lookup({ name }, "ice")).rejects.toMatchObject({ code: "bad-answer" });
});

test("activity name reads require the requested address and a canonical public name", async () => {
  for (const [address, name, expected] of [[FUNDED_ADDRESS, "alder", "alder"], ["other", "alder", undefined],
    [FUNDED_ADDRESS, "alder\u202e", undefined], [FUNDED_ADDRESS, null, undefined]] as const) {
    const { calls, post } = replay({ "/account/details": { address, name } });
    const reader = new HeartwoodReader(target, post);
    await reader.configuration();
    expect(await reader.registeredName(FUNDED_ADDRESS)).toBe(expected);
    expect(calls.slice(2)).toEqual([{ base: RELAY_BASE, route: "/account/details", body: {
      network_identifier: { blockchain: "iceroot", network: "devnet" }, account_identifier: { address: FUNDED_ADDRESS },
    } }]);
  }
});
