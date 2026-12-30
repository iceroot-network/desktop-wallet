import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { IceRootError } from "./iceRootErrors";
import { ChainError } from "./heartwood";
import { accountDetails, heartwoodOf, lookAtNode, openHeartwood, recordFinality } from "./heartwoodNetwork";
import { changedIdentity, errorText, isNetworkChanged, isNodeFailure } from "./network";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay, withFinality } from "./test/heartwoodReplay";
import { addressProblem, formatAmount, historyOf, loadWalletData } from "./walletData";

const setting = { relay: RELAY_BASE, indexer: INDEXER_BASE };
/** The recorded tip, and heights above it. */
const TIP = RECORDED.status.current_block_identifier.index;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test("looks at a node before it is chosen: name, chain id, height and the indexer's state", async () => {
  const { look } = await lookAtNode(setting, replay().post);
  expect(look.config).toMatchObject({ name: "devnet", chainId: 27668 });
  expect(look.status.height).toBe(RECORDED.status.current_block_identifier.index);
  expect(look.indexer).toMatchObject({ state: "following" });
  expect(look.indexerProblem).toBeNull();
});

test.each([
  { configuration: { chain_id: 17668, hrp: "tice" }, reason: "chain-id" },
  { configuration: { chain_id: 27668, hrp: "ice" }, reason: "preset" },
])("refuses the Devnet DNS endpoint when its $reason pin differs", async ({ configuration, reason }) => {
  const { post, calls } = replay({ "/network/configuration": { ...RECORDED.configuration, ...configuration } });
  const relay = "https://api-devnet.iceroot.com/api";
  await expect(lookAtNode({ relay }, post)).rejects.toMatchObject({
    code: "NetworkMismatch",
    details: { reason },
  });
  expect(calls.map(call => call.route)).toEqual(["/network/list", "/network/configuration"]);
});

test.each([
  { configuration: { chain_id: 27668, hrp: "tice" }, reason: "chain-id" },
  { configuration: { chain_id: 17668, hrp: "ice" }, reason: "preset" },
])("refuses the Testnet DNS endpoint when its $reason pin differs", async ({ configuration, reason }) => {
  const { post, calls } = replay({ "/network/configuration": { ...RECORDED.configuration, ...configuration } });
  await expect(lookAtNode({ relay: "https://api-testnet.iceroot.com/api" }, post)).rejects.toMatchObject({
    code: "NetworkMismatch",
    details: { reason },
  });
  expect(calls.map(call => call.route)).toEqual(["/network/list", "/network/configuration"]);
});

test("accepts the Testnet DNS endpoint when the node answers for chain 17668 with the tice prefix", async () => {
  const { post, calls } = replay({ "/network/configuration": { ...RECORDED.configuration, chain_id: 17668, hrp: "tice" }, "/network/status": { ...RECORDED.status, metadata: { ...RECORDED.status.metadata, chain_id: 17668 } }, "/indexer/status": { ...RECORDED.indexerStatus, chain_id: 17668 } });
  const { look } = await lookAtNode({ relay: "https://api-testnet.iceroot.com/api" }, post);
  expect(look.config).toMatchObject({ chainId: 17668, hrp: "tice" });
  expect(calls.find(call => call.route === "/indexer/status")?.base).toBe("https://api-testnet.iceroot.com/indexer/api");
});

test("an indexer that cannot be read, or follows another chain, is reported, and connecting then fails", async () => {
  const down = await lookAtNode(setting, replay({ "/indexer/status": new ChainError("unavailable", "down") }).post);
  expect(down.look.indexer).toBeNull();
  expect(down.look.indexerProblem).toBe("The indexer did not answer.");
  const other = await lookAtNode(setting, replay({ "/indexer/status": { ...RECORDED.indexerStatus, chain_id: 17668 } }).post);
  expect(other.look.indexerProblem).toBe("The indexer follows another chain than the node.");
  await expect(openHeartwood(setting, replay({ "/indexer/status": { ...RECORDED.indexerStatus, state: "chain_mismatch" } }).post)).rejects.toMatchObject({ code: "unavailable" });
});

test("a relay whose status answers for another chain than its configuration is refused", async () => {
  const mixed = { ...RECORDED.status, metadata: { ...RECORDED.status.metadata, chain_id: 1 } };
  await expect(lookAtNode(setting, replay({ "/network/status": mixed }).post)).rejects.toMatchObject({ code: "wrong-chain" });
});

test("connects and returns the chain to pin: the genesis hash and the chain id", async () => {
  const { net, nethash, chainId } = await openHeartwood(setting, replay().post);
  expect(nethash).toBe(RECORDED.configuration.genesis_hash);
  expect(chainId).toBe("27668");
  expect(net.chain.nethash).toBe(nethash);
  expect(net.token).toMatchObject({ symbol: "ROOT", decimals: 18 });
  expect(heartwoodOf(net)?.config.name).toBe("devnet");
  expect(heartwoodOf({})).toBeNull();
  expect(net.configuration.blockTime).toBe(8);
});

test("a pinned chain id that the node does not serve is refused, and not offered for pinning again", async () => {
  const error = await openHeartwood({ ...setting, chainId: "17668", nethash: RECORDED.configuration.genesis_hash }, replay().post).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(IceRootError);
  expect(isNetworkChanged(error)).toBe(true);
  expect(changedIdentity(error)).toBeNull();
  expect(errorText(error, "Could not connect")).toBe("This node serves chain 27668, not the pinned chain 17668. It was not used.");
});

test("a pinned genesis hash that the node does not serve is the reset the holder may approve", async () => {
  const pinned = "ab".repeat(32);
  const error = await openHeartwood({ ...setting, chainId: "27668", nethash: pinned }, replay().post).catch((reason: unknown) => reason);
  expect(isNetworkChanged(error)).toBe(true);
  expect(changedIdentity(error)).toEqual({ pinned, served: RECORDED.configuration.genesis_hash });
  expect(errorText(error, "Could not connect")).toBe("The network was reset: it now has another identity.");
});

test("a pinned profile reconnects to the same chain", async () => {
  const { net } = await openHeartwood({ ...setting, chainId: "27668", nethash: RECORDED.configuration.genesis_hash }, replay().post);
  expect(net.height).toBe(BigInt(RECORDED.status.current_block_identifier.index));
});

test("the wallet's data loads from the node: the balance of a funded account and the validators", async () => {
  const { net } = await openHeartwood(setting, replay().post);
  const data = await loadWalletData(net, [{ id: "w1", name: "Funded", address: FUNDED_ADDRESS }]);
  expect(data.unreadable).toEqual([]);
  expect(data.wallets[0]?.balance).toBe(BigInt(RECORDED.balance.balances[0]!.value));
  expect(data.wallets[0]!.info.balances.find(entry => entry.asset === "ROOT")?.amount ?? 0n).toBe(data.wallets[0]!.balance);
  expect(formatAmount(net, data.wallets[0]!.balance)).toMatch(/ ROOT$/);
  expect(accountDetails(data.wallets[0]!.info)).toMatchObject({ exists: true, authentication: { state: "key" } });
  expect(data.validators.length).toBe(RECORDED.validators.validators.length);
  expect(data.validators[0]).toMatchObject({ status: "active", rank: 1 });
  expect(data.height).toBe(BigInt(RECORDED.status.current_block_identifier.index));
});

test("a complete allocation or explicit empty vote needs no extra account read", async () => {
  const entries = Array.from({ length: 20 }, (_, i) => ({ validator: "maple" + String.fromCharCode(97 + i), basisPoints: 500 }));
  const split = entries.map(({ validator, basisPoints }, i) => i % 2 ? { validator, basis_points: basisPoints } : { name: validator, basisPoints });
  for (const vote of [[], split]) {
    const { post, calls } = replay({ "/account/details": { ...RECORDED.details, address: FUNDED_ADDRESS, vote } });
    const { net } = await openHeartwood(setting, post);
    const info = await net.accounts.get(FUNDED_ADDRESS);
    expect(accountDetails(info)?.voteUnavailable).toBe(false);
    expect(info.vote).toEqual(vote.length ? entries : []);
    expect(calls.filter(call => call.route === "/account/details")).toHaveLength(1);
  }
});

test("only a matching account can omit its empty vote", async () => {
  for (const [details, unavailable] of [
    [{ address: FUNDED_ADDRESS }, false],
    [{ address: "another" }, true],
    [{}, true],
    [{ address: FUNDED_ADDRESS, vote: null }, true],
  ] as const) {
    const { post, calls } = replay({ "/account/details": details });
    const { net } = await openHeartwood(setting, post);
    const info = await net.accounts.get(FUNDED_ADDRESS);
    expect(accountDetails(info)?.voteUnavailable).toBe(unavailable);
    expect(info.vote).toEqual([]);
    expect(calls.filter(call => call.route === "/account/details")).toHaveLength(1);
  }
});

test("an unavailable vote leaves the balance intact without exposing partial rows", async () => {
  const entry = { validator: "maple", basis_points: 10_000 };
  const half = { validator: "elm", basis_points: 5_000 };
  for (const fields of [
    { vote: null }, { vote: "invalid" }, { vote: [], address: "different" },
    { vote: [null] }, { vote: [entry, {}] }, { vote: [entry, { ...half, basis_points: 0 }] },
    { vote: [{ ...entry, validator: "invalid name" }] }, { vote: [half, half] },
    { vote: [half] }, { vote: [entry, half] },
    { vote: [{ ...entry, name: "elm" }] }, { vote: [{ ...entry, basisPoints: 500 }] },
    { vote: [{ validator: null, name: "elm", basisPoints: 10_000 }] },
  ]) {
    const { post } = replay({ "/account/details": { address: FUNDED_ADDRESS, ...fields } });
    const { net } = await openHeartwood(setting, post);
    const info = await net.accounts.get(FUNDED_ADDRESS);
    expect(accountDetails(info)?.voteUnavailable).toBe(true);
    expect(info.balances[0].amount).toBe(BigInt(RECORDED.balance.balances[0].value));
    expect(info.vote).toEqual([]);
  }
});

test("validator directory status comes from the registration regardless of the ranking cutoff", async () => {
  const [first, second] = RECORDED.validators.validators;
  const listed = [
    { ...first, ranking: { ...first.ranking, rank: 44, seated: true } },
    { ...second, ranking: { ...second.ranking, rank: 60, seated: false } },
    { ...first, status: "resigned_temporary", ranking: { ...first.ranking, rank: 1, seated: true } },
  ];
  const { net } = await openHeartwood(setting, replay({ "/validator/list": { ...RECORDED.validators, validators: listed, total_count: listed.length } }).post);
  const { items } = await net.validators.list();
  expect(items.map(({ status, rank }) => [status, rank])).toEqual([["active", 44], ["active", 60], ["resigned-temporary", 1]]);
});

test("an address of another format is listed as unreadable, never read", async () => {
  const { post, calls } = replay();
  const { net } = await openHeartwood(setting, post);
  const before = calls.length;
  const data = await loadWalletData(net, [{ id: "old", name: "Old", address: "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn" }]);
  expect(data.wallets).toEqual([]);
  expect(data.unreadable[0]?.problem).toMatch(/not an address of the connected network \(bad format/);
  expect(calls.slice(before).some(call => call.route.startsWith("/account"))).toBe(false);
  expect(addressProblem(net, FUNDED_ADDRESS)).toBeNull();
});

test("the history of a funded account loads, newest first, with its finality", async () => {
  const { net } = await openHeartwood(setting, replay().post);
  const page = await historyOf(net, FUNDED_ADDRESS, 1);
  expect(page.records.length).toBe(RECORDED.history.transactions.length);
  expect(page.hasNext).toBe(true);
  const [first] = page.records;
  expect(first).toMatchObject({ direction: "sent", sender: FUNDED_ADDRESS, details: { kind: "transfer" } });
  expect(recordFinality(first!)).toBeNull();
  expect(net.capabilities.has("finality")).toBe(false);
});

test("a network that enforces finality says so through its capabilities and the finalized height", async () => {
  const { net } = await openHeartwood(setting, replay({ "/network/status": withFinality(40) }).post);
  expect(net.capabilities.has("finality")).toBe(true);
  expect(heartwoodOf(net)?.status.finalizedHeight).toBe(40);
});

test("pages ask the indexer for offsets: page 2 of 25 starts at 25", async () => {
  const { post, calls } = replay();
  const { net } = await openHeartwood(setting, post);
  await net.history.forAccount(FUNDED_ADDRESS, { page: 2, limit: 25 });
  expect(calls.at(-1)?.body).toMatchObject({ offset: 25, limit: 25 });
  await net.validators.list({ page: 3, limit: 100 });
  expect(calls.at(-1)?.body).toMatchObject({ offset: 200, limit: 100 });
});

test.each([undefined, null, {}, { synced: "true" }, { synced: 1 }])("sync feedback treats an unusable report as unknown (%j)", async sync => {
  const { net } = await openHeartwood(setting, replay({ "/network/status": { ...RECORDED.status, sync_status: sync } }).post);
  expect(net.synced).toBeNull();
  expect((await net.refresh()).synced).toBeNull();
});

test("sync feedback after a block reuses the poll even when the directory is unavailable", async () => {
  let answer: unknown = RECORDED.status;
  const { post, calls } = replay({
    "/network/status": () => answer,
    "/validator/list": new ChainError("bad-answer", "Invalid directory"),
  });
  const { net } = await openHeartwood(setting, post);
  const events: unknown[] = [];
  const stop = net.watch({}, event => events.push(event));
  try {
    const tip = { ...RECORDED.status, current_block_identifier: { ...RECORDED.status.current_block_identifier, index: TIP + 1 } };
    answer = { ...tip, sync_status: { synced: false } };
    await vi.advanceTimersByTimeAsync(8_000);
    expect(events).toMatchObject([{ type: "block" }]);
    const statusReads = () => calls.filter(call => call.route === "/network/status").length;
    const count = statusReads();
    const data = await loadWalletData(net, [], { afterWatch: true, onDirectoryError: () => {} });
    expect(data).toMatchObject({ height: BigInt(TIP + 1), synced: false, directoryUnavailable: true });
    expect(statusReads()).toBe(count);
    answer = { ...tip, sync_status: { synced: true } };
    await vi.advanceTimersByTimeAsync(8_000);
    expect(events[1]).toEqual({ type: "sync", height: BigInt(TIP + 1), synced: true });
    expect(events).toHaveLength(2);
  } finally { stop(); }
});

test("a refresh reads the status again, and a node that now serves another chain is refused", async () => {
  let answer: unknown = RECORDED.status;
  const { net } = await openHeartwood(setting, replay({ "/network/status": () => answer }).post);
  answer = { ...RECORDED.status, current_block_identifier: { ...RECORDED.status.current_block_identifier, index: TIP + 9 } };
  expect((await net.refresh()).height).toBe(BigInt(TIP + 9));
  expect(net.height).toBe(BigInt(TIP + 9));
  answer = { ...RECORDED.status, metadata: { ...RECORDED.status.metadata, chain_id: 1 } };
  await expect(net.refresh()).rejects.toBeInstanceOf(IceRootError);
});

test("the identity check reads the configuration again and refuses a node of another chain", async () => {
  let configuration: unknown = RECORDED.configuration;
  const { net } = await openHeartwood(setting, replay({ "/network/configuration": () => configuration }).post);
  await expect(net.node.configuration()).resolves.toMatchObject({ blockTime: 8 });
  configuration = { ...RECORDED.configuration, genesis_hash: "cd".repeat(32) };
  const error = await net.node.configuration().catch((reason: unknown) => reason);
  expect(changedIdentity(error)).toEqual({ pinned: RECORDED.configuration.genesis_hash, served: "cd".repeat(32) });
});

test("watching reports a block when the height moves, an error when a poll fails, and nothing after it stops", async () => {
  let answer: unknown = RECORDED.status;
  const { net } = await openHeartwood(setting, replay({ "/network/status": () => answer }).post);
  const events: { type: string }[] = [];
  const stop = net.watch({}, event => { events.push(event); });
  await vi.advanceTimersByTimeAsync(8_000);
  expect(events).toEqual([]);
  answer = { ...RECORDED.status, current_block_identifier: { ...RECORDED.status.current_block_identifier, index: TIP + 10 } };
  await vi.advanceTimersByTimeAsync(8_000);
  expect(events.map(event => event.type)).toEqual(["block"]);
  answer = new ChainError("unavailable", "The network is unavailable. Try again in a moment.");
  await vi.advanceTimersByTimeAsync(8_000);
  expect(events.map(event => event.type)).toEqual(["block", "error"]);
  stop();
  answer = { ...RECORDED.status, current_block_identifier: { ...RECORDED.status.current_block_identifier, index: TIP + 11 } };
  await vi.advanceTimersByTimeAsync(16_000);
  expect(events).toHaveLength(2);
});

test("a failed read has a sentence of the wallet's own, and a node failure is told from other failures", () => {
  const down = new ChainError("unavailable", "The network is unavailable. Try again in a moment.");
  expect(errorText(down, "Could not read")).toBe("The network is unavailable. Try again in a moment.");
  expect(isNodeFailure(down)).toBe(true);
  const refused = new ChainError("refused", "The node refused the request.", { status: 400, nodeCode: "invalid_request" });
  expect(errorText(refused, "Could not read")).toBe("Could not read: the node refused the request.");
  expect(isNodeFailure(refused)).toBe(false);
  expect(isNodeFailure(new ChainError("refused", "x", { status: 503 }))).toBe(true);
  expect(errorText(new ChainError("bad-answer", "x"), "Could not read")).toMatch(/not in the form this wallet reads/);
  expect(errorText(new ChainError("wrong-chain", "x"), "Could not read")).toMatch(/two different chains/);
});

test("a genesis hash change during status poll reports the pinned and served genesis hashes", async () => {
  const newHash = "f".repeat(64);
  let statusAnswer: unknown = RECORDED.status;
  const { net, nethash } = await openHeartwood(setting, replay({ "/network/status": () => statusAnswer }).post);
  statusAnswer = { ...RECORDED.status, genesis_block_identifier: { ...RECORDED.status.genesis_block_identifier, hash: newHash } };
  const error = await net.node.status().catch(reason => reason);
  expect(changedIdentity(error)).toEqual({ pinned: nethash, served: newHash });
});
