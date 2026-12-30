import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Network, WatchEvent } from "./chainTypes";
import { NetworkMismatch } from "./iceRootErrors";
import { ChainError, type Post } from "./heartwood";
import { openHeartwood } from "./heartwoodNetwork";
import { NodeUnavailable, RateLimited, Timeout } from "./test/chainErrors";
import { connectProfile, followWallets, identityChecked, identitySettled, keepConnecting, newestOnly, readWallets, reconnectDelay, retriesConnect, startInactivityLock } from "./lifecycle";
import { addressFor } from "./test/addresses";
import { RECORDED } from "./test/heartwoodReplay";
import { anyOpen, lockAll, lockCount } from "./keys";
import { holdKey } from "./test/openKey";
import { LOCK_MINUTES, lockMs } from "./autoLock";
import { changedIdentity, defaultNetwork } from "./network";
import type { WalletData } from "./walletData";
import { INDEXER, MORE_ADDRESSES, RELAY, blockEvent, recordedAddresses, recordedNetwork, recordedPost, switchableNetwork } from "./test/replay";

// `openNetwork` connects through the page's fetch; here it connects to the recorded devnet, after
// throwing each of `failures` in turn. A promise among them is awaited first, so a connect can be
// held open and fail later with what the promise rejects with. `calls` counts the connects.
const opened = vi.hoisted(() => ({ net: undefined as unknown, failures: [] as unknown[], calls: 0 }));
vi.mock("./network", async original => ({
  ...await original<typeof import("./network")>(),
  openNetwork: async () => {
    opened.calls += 1;
    if (opened.failures.length > 0) throw await opened.failures.shift();
    return { net: opened.net, nethash: (opened.net as Network).chain.nethash };
  },
}));

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); opened.net = net; });
afterEach(() => { lockAll(); vi.useRealTimers(); opened.failures = []; opened.calls = 0; });

/** A node serving another chain than the pinned one, as `connect` refuses it. */
function anotherChain(pinned: string): NetworkMismatch {
  return new NetworkMismatch(`another network: network hash ${net.chain.nethash}, expected ${pinned}`, { reason: "nethash", expected: pinned, actual: net.chain.nethash });
}

test("a repeated directory page keeps verified accounts and a refresh restores the complete list", async () => {
  const [address] = recordedAddresses();
  const refs = [{ id: "one", name: "One", address }];
  const page = RECORDED.validators;
  let complete = false;
  const { net: local } = await recordedNetwork({ balances: { [address]: 37n }, overrides: {
    "/validator/list": () => complete ? { ...page, total_count: page.validators.length, next_offset: null } : page,
  } });
  const check = vi.spyOn(local.node, "configuration");
  const data = await readWallets(local, refs);
  expect(data.wallets[0].balance).toBe(37n);
  expect(data.validators).toEqual([]);
  expect(data.directoryBlock).toBeUndefined();
  expect(data.directoryUnavailable).toBe(true);
  expect(check).toHaveBeenCalledTimes(1);
  expect(identityChecked(local)).toBe(true);
  complete = true;
  const refreshed = await readWallets(local, refs);
  expect(refreshed.directoryUnavailable).toBeUndefined();
  expect(refreshed.validators).toHaveLength(page.validators.length);
  expect(check).toHaveBeenCalledTimes(1);
});

test("a malformed directory cannot bypass a failed network identity check", async () => {
  const { net: local } = await recordedNetwork({ overrides: {
    "/validator/list": { ...RECORDED.validators, next_offset: "invalid" },
  } });
  const mismatch = anotherChain("pinned");
  vi.spyOn(local.node, "configuration").mockRejectedValue(mismatch);
  await expect(readWallets(local, [])).rejects.toBe(mismatch);
  expect(identityChecked(local)).toBe(false);
  await expect(identitySettled(local)).rejects.toBe(mismatch);
});

test("directory transport failures still use the normal retry and identity path", async () => {
  const { net: local } = await recordedNetwork();
  const failure = new ChainError("unavailable", "offline");
  vi.spyOn(local.validators, "list").mockRejectedValueOnce(failure);
  await expect(readWallets(local, [])).rejects.toBe(failure);
  expect(identityChecked(local)).toBe(false);
});

test("pins the chain identity on first contact, before the network is handed out", async () => {
  const pin = vi.fn(async (_nethash: string) => {});
  expect(await connectProfile(defaultNetwork, pin)).toBe(net);
  expect(pin).toHaveBeenCalledExactlyOnceWith(net.chain.nethash);
  pin.mockClear();
  await connectProfile({ ...defaultNetwork, nethash: net.chain.nethash }, pin);
  expect(pin).not.toHaveBeenCalled();
});

test("names both identities when the node serves another chain than the pinned one", async () => {
  const pinned = "00".repeat(32);
  const error = await openHeartwood({ relay: RELAY, indexer: INDEXER, nethash: pinned }, recordedPost().post).catch((reason: unknown) => reason);
  expect(changedIdentity(error)).toEqual({ pinned, served: net.chain.nethash });
});

test("connects again by itself while the node does not answer, waiting longer each time, and pins once it answers", async () => {
  vi.useFakeTimers();
  opened.failures.push(new NodeUnavailable("no relay answered"), new Timeout("the request ran out of time"));
  const pin = vi.fn(async (_nethash: string) => {});
  const onConnected = vi.fn();
  const onFailed = vi.fn();
  const stop = keepConnecting(defaultNetwork, pin, { onConnected, onFailed });
  await vi.advanceTimersByTimeAsync(0);
  expect(opened.calls).toBe(1);
  expect(onFailed).toHaveBeenLastCalledWith(expect.any(NodeUnavailable), true);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(opened.calls).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened.calls).toBe(2);
  expect(onFailed).toHaveBeenLastCalledWith(expect.any(Timeout), true);
  await vi.advanceTimersByTimeAsync(3_999);
  expect(opened.calls).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened.calls).toBe(3);
  expect(onConnected).toHaveBeenCalledExactlyOnceWith(net);
  // The failed connects pinned nothing; the one that connected pinned the node's identity once.
  expect(pin).toHaveBeenCalledExactlyOnceWith(net.chain.nethash);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(3);
  expect(onFailed).toHaveBeenCalledTimes(2);
  stop();
});

test("never connects again by itself after a node that serves another chain", async () => {
  vi.useFakeTimers();
  const pinned = "00".repeat(32);
  opened.failures.push(anotherChain(pinned));
  const onFailed = vi.fn();
  const stop = keepConnecting({ ...defaultNetwork, nethash: pinned }, async () => {}, { onConnected: () => {}, onFailed });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(1);
  expect(onFailed).toHaveBeenCalledExactlyOnceWith(expect.any(NetworkMismatch), false);
  stop();
});

test("stops once a node that did not answer comes back serving another chain", async () => {
  vi.useFakeTimers();
  const pinned = "00".repeat(32);
  opened.failures.push(new NodeUnavailable("no relay answered"), anotherChain(pinned));
  const onFailed = vi.fn();
  const stop = keepConnecting({ ...defaultNetwork, nethash: pinned }, async () => {}, { onConnected: () => {}, onFailed });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(opened.calls).toBe(2);
  expect(onFailed.mock.calls).toEqual([[expect.any(NodeUnavailable), true], [expect.any(NetworkMismatch), false]]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(2);
  stop();
});

test("reports and pins nothing, and connects no more, once stopped", async () => {
  vi.useFakeTimers();
  const pin = vi.fn(async (_nethash: string) => {});
  const onConnected = vi.fn();
  const onFailed = vi.fn();
  opened.failures.push(new NodeUnavailable("no relay answered"));
  const stop = keepConnecting(defaultNetwork, pin, { onConnected, onFailed });
  await vi.advanceTimersByTimeAsync(0);
  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(1);
  expect(onFailed).toHaveBeenCalledTimes(1);

  // Stopped while a connect runs: the node answers, and nothing is pinned or reported.
  keepConnecting(defaultNetwork, pin, { onConnected, onFailed })();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(2);
  expect(pin).not.toHaveBeenCalled();
  expect(onConnected).not.toHaveBeenCalled();

  // Stopped while a connect runs that then fails: nothing is reported, and no connect follows.
  let fail!: (error: unknown) => void;
  opened.failures.push(new Promise((_resolve, reject) => { fail = reject; }));
  const stopFailing = keepConnecting(defaultNetwork, pin, { onConnected, onFailed });
  await vi.advanceTimersByTimeAsync(0);
  expect(opened.calls).toBe(3);
  stopFailing();
  fail(new NodeUnavailable("no relay answered"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened.calls).toBe(3);
  expect(onFailed).toHaveBeenCalledTimes(1);
});

test("waits 2 s, doubling up to 30 s, at least as long as a rate-limited relay asked, and never retries another chain", () => {
  const down = new NodeUnavailable("no relay answered");
  expect([1, 2, 3, 4, 5, 6].map(failures => reconnectDelay(failures, down))).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  expect(reconnectDelay(1, new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 20 }))).toBe(20_000);
  expect(reconnectDelay(5, new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 20 }))).toBe(30_000);
  expect(reconnectDelay(1, new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 60 }))).toBe(60_000);
  // A wait the SDK would not honour is not taken over.
  expect(reconnectDelay(1, new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 86_400 }))).toBe(2_000);
  expect(reconnectDelay(1, new RateLimited("the node is rate limiting requests"))).toBe(2_000);
  expect(retriesConnect(down)).toBe(true);
  // The app's own save command rejects with its error text as a plain string.
  expect(retriesConnect("Wallet metadata is too large.")).toBe(true);
  expect(retriesConnect(anotherChain("00".repeat(32)))).toBe(false);
  expect(retriesConnect(new NetworkMismatch("another profile", { reason: "profile", expected: "devnet", actual: "testnet" }))).toBe(false);
});

test("delivers only the newest read, and nothing after stop", async () => {
  const reads = newestOnly();
  const seen: string[] = [];
  let answerSlow!: (value: string) => void;
  reads.run(() => new Promise<string>(resolve => { answerSlow = resolve; }), value => seen.push(value), () => {});
  reads.run(async () => "block 11", value => seen.push(value), () => {});
  await vi.waitFor(() => expect(seen).toEqual(["block 11"]));
  answerSlow("block 10");
  await Promise.resolve();
  expect(seen).toEqual(["block 11"]);

  reads.run(async () => "block 12", value => seen.push(value), () => {});
  reads.stop();
  await Promise.resolve();
  expect(seen).toEqual(["block 11"]);
});

test("follows the wallets until stopped", async () => {
  const [address] = recordedAddresses();
  const received: WalletData[] = [];
  const { stop } = followWallets(net, [{ id: "w", name: "W", address }], { onData: data => received.push(data), onError: message => { throw new Error(message); } });
  await vi.waitFor(() => expect(received).toHaveLength(1));
  stop();
  expect(received[0].wallets[0].ref.address).toBe(address);
});

/**
 * A network connected through the replay whose account answers (`/account/balance`) can be held: from `hold`
 * until `release` each one waits, and `heldAnswers` counts the waiting ones. `requests` is the replay's list of
 * what was asked.
 */
async function holdingNetwork() {
  const { post, requests } = recordedPost();
  let gate: Promise<void> | undefined;
  let open = () => {};
  let held = 0;
  const holding: Post = async (base, route, body) => {
    const answer = await post(base, route, body);
    if (gate && route === "/account/balance") {
      held += 1;
      await gate;
      held -= 1;
    }
    return answer;
  };
  const { net } = await openHeartwood({ relay: RELAY, indexer: INDEXER }, holding);
  return {
    net,
    requests,
    hold: () => { gate = new Promise(resolve => { open = resolve; }); },
    release: () => { gate = undefined; open(); },
    heldAnswers: () => held,
  };
}

test("stopping a large profile cancels account reads still waiting for a slot", async () => {
  const { net: followed, hold, release, heldAnswers } = await holdingNetwork();
  const refs = [...recordedAddresses(), ...MORE_ADDRESSES].slice(0, 12).map((address, index) =>
    ({ id: String(index), name: "Sample", address }));
  const get = vi.spyOn(followed.accounts, "get");
  const onData = vi.fn();
  const onError = vi.fn();
  hold();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError });
  try {
    await vi.waitFor(() => expect(heldAnswers()).toBeGreaterThan(0));
    const queued = refresh();
    stop();
    release();
    await queued;
    expect(get).toHaveBeenCalledTimes(4);
    expect(identityChecked(followed)).toBe(true);
    expect(onData).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  } finally { stop(); release(); }
});

test("keeps at most one wallet read in flight and one waiting, however many blocks arrive during a read", async () => {
  const { net: followed, requests, hold, release, heldAnswers } = await holdingNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  // Twelve wallets: the addresses the recording names and more addresses of the network.
  const addresses = [...recordedAddresses(), ...MORE_ADDRESSES].slice(0, 12);
  const onData = vi.fn();
  const onError = vi.fn();
  const { refresh, stop } = followWallets(followed, addresses.map((address, index) => ({ id: `w${index}`, name: `W${index}`, address })), { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  // Every wallet read asks for each wallet's account once, so the first wallet's account requests
  // count the reads.
  const accountRequests = () => requests.filter(request => request === `POST /account/balance ${addresses[0]}`).length;
  const atFirstAnswer = accountRequests();
  const readsStarted = () => accountRequests() - atFirstAnswer;

  // Twenty blocks arrive while the first of them is read: that read's account answers are held.
  hold();
  for (let block = 0; block < 20; block += 1) report!(blockEvent());
  await vi.waitFor(() => {
    expect(readsStarted()).toBeGreaterThan(0);
    expect(heldAnswers()).toBe(4 * readsStarted());
  });
  expect(readsStarted()).toBe(1);
  // A refresh meanwhile starts no read either: it settles with the read after the held one.
  const refreshed = refresh().then(() => onData.mock.calls.length);
  expect(readsStarted()).toBe(1);
  release();
  expect(await refreshed).toBe(3);
  expect(readsStarted()).toBe(2);
  expect(onData.mock.lastCall?.[0].wallets).toHaveLength(12);
  expect(onError).not.toHaveBeenCalled();
  stop();
});

test.each([16, 18, 50, 100])("automatic reads keep the most recent block for %i accounts", async size => {
  const { net: followed } = await recordedNetwork();
  expect(followed.configuration.blockTime).toBe(8);
  const refs = Array.from({ length: size }, (_, i) => ({ id: String(i), name: "Sample", address: addressFor("many-" + i) }));
  let report!: (event: WatchEvent) => void;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  vi.useFakeTimers();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop } = followWallets(followed, refs, { onData, onError });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(onData).toHaveBeenCalledTimes(1);
    const interval = size === 100 ? 60_000 : size === 50 ? 30_000 : size === 18 ? 8_572 : 8_000;
    await vi.advanceTimersByTimeAsync(8_000);
    report(blockEvent());
    await vi.advanceTimersByTimeAsync(0);
    if (interval > 8_000) {
      expect(onData).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(interval - 8_001);
      report(blockEvent());
      await vi.advanceTimersByTimeAsync(0);
      expect(onData).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(onData).toHaveBeenCalledTimes(2);
    expect(onData.mock.lastCall?.[0].height).toBe(followed.height);
    expect(onData.mock.lastCall?.[0].wallets).toHaveLength(size);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onData).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
  } finally { stop(); }
});

test.each([16, 20, 30, 40, 60, 100])("a payment reads its sender first and paces the other %i accounts", async size => {
  const { net: followed, requests } = await recordedNetwork();
  const refs = Array.from({ length: size }, (_, i) => ({
    id: String(i), name: "Sample", address: addressFor("member-" + i),
  }));
  const get = vi.spyOn(followed.accounts, "get");
  let report!: (event: WatchEvent) => void;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  vi.useFakeTimers();
  requests.length = 0;
  const onData = vi.fn<(data: WalletData) => void>();
  const onError = vi.fn();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(size);
    await vi.advanceTimersByTimeAsync(1_000);
    await refresh(refs[2]!.address);
    expect(get).toHaveBeenCalledTimes(size + 1);
    expect(get).toHaveBeenLastCalledWith(refs[2]!.address);
    expect(onData.mock.lastCall![0].wallets.map(row => row.ref.id)).toEqual(refs.map(ref => ref.id));
    expect(onData.mock.lastCall![0].wallets.filter(row => !row.awaitingRefresh).map(row => row.ref.id)).toEqual(["2"]);
    report(blockEvent());
    await refresh(refs[4]!.address);
    expect(get).toHaveBeenCalledTimes(size + 2);
    await vi.advanceTimersByTimeAsync(58_999);
    const reads = requests.filter(item => item.startsWith("POST /account/details ") || item.startsWith("POST /account/balance "));
    expect(reads.length).toBeLessThan(300);
    await vi.advanceTimersByTimeAsync(1);
    expect(get).toHaveBeenCalledTimes(size * 2 + 2);
    expect(onData.mock.lastCall![0].wallets.some(row => row.awaitingRefresh)).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  } finally { stop(); }
});

test("a payment refresh stays scoped to watched addresses and the current session", async () => {
  const { net: followed } = await recordedNetwork();
  const refs = Array.from({ length: 40 }, (_, i) => ({
    id: String(i), name: "Sample", address: addressFor("member-" + i),
  }));
  const get = vi.spyOn(followed.accounts, "get");
  vi.spyOn(followed, "watch").mockImplementation(() => () => {});
  vi.useFakeTimers();
  const onData = vi.fn();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError: vi.fn() });
  try {
    await vi.advanceTimersByTimeAsync(0);
    await refresh(addressFor("outside this profile"));
    expect(get).toHaveBeenCalledTimes(refs.length);
    await refresh(refs[1]!.address);
    expect(get).toHaveBeenCalledTimes(refs.length + 1);
    stop();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(onData).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(refs.length + 1);
  } finally { stop(); }
});

test("a payment refresh coalesces queued senders and lets manual refresh replace the deadline", async () => {
  const { net: followed, hold, release } = await holdingNetwork();
  const refs = Array.from({ length: 40 }, (_, i) => ({ id: String(i), name: "Item", address: addressFor("paced-" + i) }));
  const get = vi.spyOn(followed.accounts, "get");
  vi.spyOn(followed, "watch").mockImplementation(() => () => {});
  vi.useFakeTimers();
  const onData = vi.fn<(data: WalletData) => void>();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError: vi.fn() });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(refs.length);
    hold();
    const first = refresh(refs[2].address);
    await vi.advanceTimersByTimeAsync(0);
    const next = [refresh(refs[3].address), refresh(refs[4].address), refresh(refs[4].address)];
    expect(get).toHaveBeenCalledTimes(refs.length + 1);
    release();
    await Promise.all([first, ...next]);
    expect(get).toHaveBeenCalledTimes(refs.length + 3);
    expect(onData.mock.lastCall![0].wallets.filter(w => !w.awaitingRefresh).map(w => w.ref.id)).toEqual(["3", "4"]);
    await refresh();
    expect(get).toHaveBeenCalledTimes(2 * refs.length + 3);
    expect(onData.mock.lastCall![0].wallets.some(w => w.awaitingRefresh)).toBe(false);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(get).toHaveBeenCalledTimes(2 * refs.length + 3);
  } finally { stop(); }
});

test("a failed payment refresh cannot turn a previous wallet read into a successful result", async () => {
  const { net: followed } = await recordedNetwork();
  const refs = Array.from({ length: 40 }, (_, i) => ({ id: String(i), name: "Item", address: addressFor("retry-" + i) }));
  const get = vi.spyOn(followed.accounts, "get");
  vi.spyOn(followed, "watch").mockImplementation(() => () => {});
  vi.useFakeTimers();
  const onData = vi.fn<(data: WalletData) => void>();
  const onError = vi.fn();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError });
  try {
    await vi.advanceTimersByTimeAsync(0);
    get.mockRejectedValueOnce(new Error("account read failed"));
    await refresh(refs[2].address);
    expect(get).toHaveBeenCalledTimes(refs.length + 1);
    expect(onData).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    await refresh(refs[2].address);
    expect(get).toHaveBeenCalledTimes(2 * refs.length + 1);
    expect(onData.mock.lastCall![0].wallets.some(w => w.awaitingRefresh)).toBe(false);
  } finally { stop(); }
});

test.each(["refresh", "stop", "aliases"] as const)("automatic reads respect %s during a large refresh interval", async mode => {
  const { net: followed } = await recordedNetwork();
  const refs = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), name: "Sample", address: addressFor("many-" + (mode === "aliases" ? i % 2 : i)),
  }));
  let report!: (event: WatchEvent) => void;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  vi.useFakeTimers();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop, refresh } = followWallets(followed, refs, { onData, onError });
  try {
    await vi.advanceTimersByTimeAsync(0);
    report(blockEvent());
    await vi.advanceTimersByTimeAsync(0);
    expect(onData).toHaveBeenCalledTimes(mode === "aliases" ? 2 : 1);
    if (mode === "refresh") await refresh();
    if (mode === "stop") stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onData).toHaveBeenCalledTimes(mode === "stop" ? 1 : 2);
    expect(onError).not.toHaveBeenCalled();
  } finally { stop(); }
});

test("takes a block's height from the watch, and asks the node for it on the first read and on refresh", async () => {
  const { net: followed, requests } = await recordedNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const statusRequests = () => requests.filter(request => request === "POST /network/status").length;
  const atConnect = statusRequests();
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { refresh, stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  expect(statusRequests()).toBe(atConnect + 1);

  // The watch reports a block once its poll has read the node's status: the read takes that height.
  report!(blockEvent());
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
  expect(statusRequests()).toBe(atConnect + 1);
  expect(onData.mock.lastCall?.[0].height).toBe(followed.height);

  // A refresh asks the node.
  await refresh();
  expect(onData).toHaveBeenCalledTimes(3);
  expect(statusRequests()).toBe(atConnect + 2);
  expect(onError).not.toHaveBeenCalled();
  stop();
});

test("a read that waits for blocks only takes the watch's height, and one that also covers a refresh asks the node", async () => {
  const { net: followed, requests, hold, release, heldAnswers } = await holdingNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const statusRequests = () => requests.filter(request => request === "POST /network/status").length;
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { refresh, stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  const atFirstAnswer = statusRequests();

  // Two blocks during a held read: the read after it covers blocks only.
  hold();
  report!(blockEvent());
  await vi.waitFor(() => expect(heldAnswers()).toBe(1));
  report!(blockEvent());
  release();
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(3));
  expect(statusRequests()).toBe(atFirstAnswer);

  // A block and a refresh during a held read: the read after it asks the node.
  hold();
  report!(blockEvent());
  await vi.waitFor(() => expect(heldAnswers()).toBe(1));
  report!(blockEvent());
  const refreshed = refresh();
  release();
  await refreshed;
  expect(onData).toHaveBeenCalledTimes(5);
  expect(statusRequests()).toBe(atFirstAnswer + 1);
  expect(onError).not.toHaveBeenCalled();
  stop();
});

test("reports a failed read with its sentence and the error itself", async () => {
  const { net: failing } = await recordedNetwork();
  // The wallet read and every poll of the block watch read the node's status.
  vi.spyOn(failing, "refresh").mockRejectedValue(new NodeUnavailable("no relay answered"));
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const errors: [string, unknown][] = [];
  const { stop } = followWallets(failing, [{ id: "w", name: "W", address }], { onData, onError: (message, error) => errors.push([message, error]) });
  await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
  stop();
  expect(errors[0]).toEqual(["The network is unavailable. Try again in a moment.", expect.any(NodeUnavailable)]);
  expect(onData).not.toHaveBeenCalled();
});

test("after a failed poll, uses the next answer only from a node that still serves the pinned chain", async () => {
  const { net: followed, node, served, requests } = await switchableNetwork();
  // The block watch, driven here with the events the SDK reports.
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const configurationReads = () => requests.filter(request => request === "POST /network/configuration").length;
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  // Nothing failed yet: a new block is read without asking the node for its configuration again.
  const atConnect = configurationReads();
  report!(blockEvent());
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
  expect(configurationReads()).toBe(atConnect);

  // A poll fails, and the node comes back serving another chain: its answer is refused.
  node.state = "down";
  report!({ type: "error", error: await followed.refresh().catch((error: unknown) => error) });
  expect(onError).toHaveBeenLastCalledWith("The network is unavailable. Try again in a moment.", expect.any(ChainError));
  node.state = "reset";
  report!(blockEvent());
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  const [message, refusal] = onError.mock.calls[1];
  expect(message).toBe("The network was reset: it now has another identity.");
  expect(changedIdentity(refusal)).toEqual({ pinned: followed.chain.nethash, served });
  expect(onData).toHaveBeenCalledTimes(2);

  // Back on the pinned chain: the answer is used once the identity is checked again.
  node.state = "up";
  report!(blockEvent());
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(3));
  expect(configurationReads()).toBe(atConnect + 2);
  stop();
});

test("after a failed read, with no failed poll, uses the next answer only from a node that still serves the pinned chain", async () => {
  const { net: followed, node, served } = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));

  // The node restarts between two polls: the read a block starts fails, and the watch reports nothing.
  node.state = "down";
  report!(blockEvent());
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  expect(onError).toHaveBeenLastCalledWith("The network is unavailable. Try again in a moment.", expect.any(ChainError));
  // It comes back as a reset devnet: the next read's answer is refused.
  node.state = "reset";
  report!(blockEvent());
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  const [message, refusal] = onError.mock.calls[1];
  expect(message).toBe("The network was reset: it now has another identity.");
  expect(changedIdentity(refusal)).toEqual({ pinned: followed.chain.nethash, served });
  expect(onData).toHaveBeenCalledTimes(1);
  stop();
});

test("the identity counts as unchecked from a failed poll until a read checks it again", async () => {
  const { net: followed, node } = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  expect(identityChecked(followed)).toBe(true);

  node.state = "down";
  report!({ type: "error", error: new NodeUnavailable("no relay answered") });
  expect(identityChecked(followed)).toBe(false);
  // A read that fails again leaves it unchecked.
  report!(blockEvent());
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  expect(identityChecked(followed)).toBe(false);

  node.state = "up";
  report!(blockEvent());
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
  expect(identityChecked(followed)).toBe(true);
  stop();
});

/**
 * Follows one wallet on a node that can go down or be reset, with the block watch driven by the
 * test, once its first read answered. `configuration` counts the identity checks, failed ones too.
 */
async function followSwitchable() {
  const switchable = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(switchable.net, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const configuration = vi.spyOn(switchable.net.node, "configuration");
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { refresh, stop } = followWallets(switchable.net, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));
  return { ...switchable, report: (event: WatchEvent) => report!(event), configuration, onData, onError, refresh, stop };
}

test("a refresh reads at once, and one that fails is followed by an identity check without waiting for a block", async () => {
  vi.useFakeTimers();
  const { node, configuration, onData, onError, refresh, stop } = await followSwitchable();
  await refresh();
  expect(onData).toHaveBeenCalledTimes(2);
  expect(configuration).not.toHaveBeenCalled();

  node.state = "down";
  await refresh();
  expect(onError).toHaveBeenLastCalledWith("The network is unavailable. Try again in a moment.", expect.any(ChainError));
  node.state = "up";
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(3));
  expect(configuration).toHaveBeenCalledTimes(1);
  stop();
});

test("after a failed poll, reads a node back at the same height again without waiting for a block", async () => {
  vi.useFakeTimers();
  const { node, report, configuration, onData, stop } = await followSwitchable();
  // Nothing failed: nothing more is asked, however long the height stays.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(configuration).not.toHaveBeenCalled();

  node.state = "down";
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  node.state = "up";
  // The node is back at the same height, so the watch reports no block.
  await vi.advanceTimersByTimeAsync(1_999);
  expect(configuration).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
  expect(configuration).toHaveBeenCalledTimes(1);
  // Once it answered, nothing more is asked.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(configuration).toHaveBeenCalledTimes(1);
  expect(onData).toHaveBeenCalledTimes(2);
  stop();
});

test("after a failed poll, refuses a devnet reset at a lower height without waiting for a block, and then waits for the holder", async () => {
  vi.useFakeTimers();
  const { net: followed, node, served, report, configuration, onData, onError, stop } = await followSwitchable();
  node.state = "down";
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  // The reset chain starts again below the last height the watch saw, so it reports no block.
  node.state = "reset";
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  const [message, refusal] = onError.mock.calls[1];
  expect(message).toBe("The network was reset: it now has another identity.");
  expect(changedIdentity(refusal)).toEqual({ pinned: followed.chain.nethash, served });
  expect(onData).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(configuration).toHaveBeenCalledTimes(1);
  stop();
});

test("while the node stays away, checks again after the reconnect waits, and never sooner than a rate-limited relay asked", async () => {
  vi.useFakeTimers();
  const { node, report, configuration, onError, stop } = await followSwitchable();
  node.state = "down";
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  // Polls that fail meanwhile neither add a check nor bring the next one forward.
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(configuration).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(3_999);
  expect(configuration).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(configuration).toHaveBeenCalledTimes(2);
  // The third check meets a relay that asks for 20 s: the fourth waits that long, not 16 s.
  configuration.mockRejectedValueOnce(new RateLimited("the node is rate limiting requests", { retryAfterSeconds: 20 }));
  await vi.advanceTimersByTimeAsync(8_000);
  expect(configuration).toHaveBeenCalledTimes(3);
  expect(onError).toHaveBeenLastCalledWith("The node is limiting requests. Try again in 20 seconds.", expect.any(RateLimited));
  await vi.advanceTimersByTimeAsync(19_999);
  expect(configuration).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(configuration).toHaveBeenCalledTimes(4);
  // Stopped: no check follows.
  stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(configuration).toHaveBeenCalledTimes(4);
});

test("a poll that fails while a read runs makes that read's answer wait for the identity check", async () => {
  const { net: followed, node, served } = await switchableNetwork();
  let report: ((event: WatchEvent) => void) | undefined;
  vi.spyOn(followed, "watch").mockImplementation((_filter, handler) => { report = handler; return () => {}; });
  const [address] = recordedAddresses();
  const onData = vi.fn();
  const onError = vi.fn();
  const { stop } = followWallets(followed, [{ id: "w", name: "W", address }], { onData, onError });
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(1));

  // The read a block starts is held at its account request.
  const get = followed.accounts.get.bind(followed.accounts);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reading = vi.spyOn(followed.accounts, "get").mockImplementationOnce(async address => { await held; return get(address); });
  report!(blockEvent());
  await vi.waitFor(() => expect(reading).toHaveBeenCalledTimes(1));
  // A poll fails meanwhile, and the node comes back as a reset devnet before the read goes on.
  report!({ type: "error", error: new NodeUnavailable("no relay answered") });
  expect(onError).toHaveBeenCalledTimes(1);
  node.state = "reset";
  release();
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  const [message, refusal] = onError.mock.calls[1];
  expect(message).toBe("The network was reset: it now has another identity.");
  expect(changedIdentity(refusal)).toEqual({ pinned: followed.chain.nethash, served });
  expect(onData).toHaveBeenCalledTimes(1);
  stop();
});

test("a read that fails while the next block's read waits is reported, and the identity is checked again without waiting for a block", async () => {
  vi.useFakeTimers();
  const { net: followed, node, report, configuration, onData, onError, stop } = await followSwitchable();
  // The read one block starts is held at its account request; the next block's read waits for it.
  const get = followed.accounts.get.bind(followed.accounts);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const reading = vi.spyOn(followed.accounts, "get").mockImplementationOnce(async address => { await held; return get(address); });
  report(blockEvent());
  await vi.waitFor(() => expect(reading).toHaveBeenCalledTimes(1));
  report(blockEvent());
  await vi.advanceTimersByTimeAsync(0);
  expect(reading).toHaveBeenCalledTimes(1);

  // The node goes away before the held read goes on: it fails, and so does the read that waited.
  node.state = "down";
  release();
  await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2));
  expect(onError).toHaveBeenLastCalledWith("The network is unavailable. Try again in a moment.", expect.any(ChainError));
  expect(reading).toHaveBeenCalledTimes(2);
  expect(identityChecked(followed)).toBe(false);
  node.state = "up";
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
  expect(configuration).toHaveBeenCalledTimes(1);
  expect(identityChecked(followed)).toBe(true);
  stop();
});

test("an outcome waits from a failed poll until a check passes, and is refused once a check finds another chain", async () => {
  vi.useFakeTimers();
  const { net: followed, node, served, report, stop } = await followSwitchable();
  await expect(identitySettled(followed)).resolves.toBeUndefined();

  node.state = "down";
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  const settled = vi.fn();
  void identitySettled(followed).then(() => settled("passed"), () => settled("refused"));
  // The first check meets the node still away: the outcome keeps waiting.
  await vi.advanceTimersByTimeAsync(2_000);
  expect(settled).not.toHaveBeenCalled();
  node.state = "up";
  await vi.advanceTimersByTimeAsync(4_000);
  expect(settled).toHaveBeenCalledExactlyOnceWith("passed");

  node.state = "down";
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  const refused = identitySettled(followed).catch((error: unknown) => error);
  node.state = "reset";
  await vi.advanceTimersByTimeAsync(2_000);
  expect(changedIdentity(await refused)).toEqual({ pinned: followed.chain.nethash, served });
  // An outcome read later on this connection is refused at once.
  expect(changedIdentity(await identitySettled(followed).catch((error: unknown) => error))).toEqual({ pinned: followed.chain.nethash, served });
  stop();
});

test("a poll that reports another chain refuses an outcome waiting for the check, and every later one", async () => {
  const { net: followed, served, report, stop } = await followSwitchable();
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  const waiting = identitySettled(followed).catch((error: unknown) => error);
  // As the SDK's relay check refuses this connection: it expects the connection's own chain and
  // names the one the node serves.
  const refusal = new NetworkMismatch(`another network: network hash ${served}, expected ${followed.chain.nethash}`, { reason: "nethash", expected: followed.chain.nethash, actual: served });
  report({ type: "error", error: refusal });
  expect(await waiting).toBe(refusal);
  expect(changedIdentity(refusal)).toEqual({ pinned: followed.chain.nethash, served });
  expect(await identitySettled(followed).catch((error: unknown) => error)).toBe(refusal);
  stop();
});

test("a check refused with a NetworkMismatch that names no other chain refuses an outcome waiting for it, and every later one", async () => {
  vi.useFakeTimers();
  const { net: followed, report, configuration, stop } = await followSwitchable();
  report({ type: "error", error: new NodeUnavailable("no relay answered") });
  const settled = vi.fn();
  void identitySettled(followed).then(() => settled("passed"), (error: unknown) => settled(error));
  // A NetworkMismatch that isNetworkChanged does not count as another chain: the check refuses on
  // the error code alone.
  const otherRules = new NetworkMismatch("the node serves another network configuration", { reason: "configuration" });
  configuration.mockRejectedValueOnce(otherRules);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(configuration).toHaveBeenCalledTimes(1);
  expect(settled).toHaveBeenCalledExactlyOnceWith(otherRules);
  expect(await identitySettled(followed).catch((error: unknown) => error)).toBe(otherRules);
  stop();
});

test("releases every key after the inactivity period, or at once when the page goes away", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, 1_000, onLocked);
  holdKey("wallet");

  vi.advanceTimersByTime(900);
  page.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(900);
  // Input restarted the period.
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(100);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(1);

  holdKey("wallet");
  page.dispatchEvent(new Event("pagehide"));
  expect(anyOpen()).toBe(false);

  holdKey("wallet");
  lock.stop();
  expect(anyOpen()).toBe(false);
});

test("tells the screens whether a key was open when the period ran out", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, 1_000, onLocked);
  holdKey("wallet");
  vi.advanceTimersByTime(1_000);
  expect(onLocked).toHaveBeenLastCalledWith(true, "idle");
  expect(anyOpen()).toBe(false);
  // Nothing open the next time.
  page.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(1_000);
  expect(onLocked).toHaveBeenLastCalledWith(false, "idle");
  expect(onLocked).toHaveBeenCalledTimes(2);
  lock.stop();
});

test.each([...LOCK_MINUTES])("with a %i-minute period, releases every key at that time and not before", minutes => {
  vi.useFakeTimers();
  const onLocked = vi.fn();
  const lock = startInactivityLock(new EventTarget(), lockMs(minutes), onLocked);
  holdKey("wallet");
  vi.advanceTimersByTime(lockMs(minutes) - 1);
  expect(anyOpen()).toBe(true);
  expect(onLocked).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(1);
  lock.stop();
});

test("a new period counts from the moment it is set, and setting it releases nothing", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, lockMs(30), onLocked);
  holdKey("wallet");
  vi.advanceTimersByTime(10 * 60_000);
  // Shorter: the remaining twenty minutes of the old period no longer apply.
  const beforeShorter = lockCount();
  lock.restart(lockMs(1));
  expect(anyOpen()).toBe(true);
  expect(lockCount()).toBe(beforeShorter);
  vi.advanceTimersByTime(lockMs(1) - 1);
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(1);

  // Longer: counted from the change, not from the last input.
  holdKey("wallet");
  page.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(lockMs(1) - 1_000);
  const beforeLonger = lockCount();
  lock.restart(lockMs(15));
  expect(lockCount()).toBe(beforeLonger);
  vi.advanceTimersByTime(lockMs(15) - 1);
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(2);

  // Once stopped, a restart arms nothing.
  lock.stop();
  lock.restart(lockMs(1));
  vi.advanceTimersByTime(lockMs(30));
  expect(onLocked).toHaveBeenCalledTimes(2);
});

test("after a new period is set, each press starts that period again, not the one the lock began with", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, lockMs(5), onLocked);
  holdKey("wallet");

  // Shorter: a pointer press after the change counts one minute from the press.
  lock.restart(lockMs(1));
  vi.advanceTimersByTime(30_000);
  page.dispatchEvent(new Event("pointerdown"));
  vi.advanceTimersByTime(lockMs(1) - 1);
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(1);

  // Longer: a key press after the change waits the whole fifteen minutes from the press.
  holdKey("wallet");
  lock.restart(lockMs(15));
  vi.advanceTimersByTime(lockMs(1));
  page.dispatchEvent(new Event("keydown"));
  vi.advanceTimersByTime(lockMs(15) - 1);
  expect(anyOpen()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledTimes(2);
  lock.stop();
});

test("session mode cancels timers, ignores blur, and still locks on reported sleep or session exit", () => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, lockMs(1), onLocked);
  holdKey("wallet");
  lock.restart(null);
  page.dispatchEvent(new Event("keydown"));
  page.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(48 * 3_600_000);
  expect(anyOpen()).toBe(true);
  expect(onLocked).not.toHaveBeenCalled();
  lock.systemLock();
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenLastCalledWith(true, "system");
  holdKey("wallet");
  page.dispatchEvent(new Event("pagehide"));
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenLastCalledWith(true, "pagehide");
  lock.restart(lockMs(1));
  vi.advanceTimersByTime(lockMs(1));
  expect(onLocked).toHaveBeenLastCalledWith(false, "idle");
  lock.stop();
  lock.systemLock();
  page.dispatchEvent(new Event("pagehide"));
  expect(onLocked).toHaveBeenCalledTimes(3);
});

test.each(["focus", "visibilitychange", "pointerdown", "keydown"])("a delayed timer cannot be bypassed on %s after sleep", event => {
  vi.useFakeTimers();
  const page = new EventTarget();
  const onLocked = vi.fn();
  const lock = startInactivityLock(page, lockMs(5), onLocked);
  holdKey("wallet");
  vi.setSystemTime(Date.now() + lockMs(5) + 1);
  page.dispatchEvent(new Event(event));
  expect(anyOpen()).toBe(false);
  expect(onLocked).toHaveBeenCalledExactlyOnceWith(true, "idle");
  lock.stop();
});
