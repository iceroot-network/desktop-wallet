import { afterEach, expect, test, vi } from "vitest";
import { ROOT_ASSET_ID, rootRef } from "./assetOps";
import { openHeartwood } from "./heartwoodNetwork";
import { PqError } from "./shared/wallet-ops/errors";
import { SWAP_ORIGIN, SWAP_TESTNET, type SwapRequest } from "./swapProtocol";
import type { SwapReceipt } from "./swapReceipt";
import { prepareSwap } from "./swapTrade";
import { addressFor } from "./test/addresses";
import { INDEXER_BASE, RECORDED, RELAY_BASE, replay, type Call } from "./test/heartwoodReplay";
import { walletOperations, type AccountOperations } from "./walletOperations";

const maker = addressFor("swap maker");
const taker = addressFor("swap taker");
const { chainId, network, genesisHash } = SWAP_TESTNET;
const pin = { chainId: String(chainId), genesisHash };
const token = { symbol: "ROOT", decimals: 18 };
const root = rootRef("tROOT");
const silver = { id: "a".repeat(64), symbol: "SLV", decimals: 2 };
const copper = { id: "f".repeat(64), symbol: "CPR", decimals: 3 };
const offerId = "b".repeat(64);
const transactionId = "c".repeat(64);
const fee = "1000000";
const rootUnits = "2000000000000000000";
const tip = RECORDED.status.current_block_identifier;
const receipt: SwapReceipt = { chainId, genesisHash, offerId, transactionId, taker, expiryHeight: tip.index + 2 };
const confirmed = "9007199254740993";
const currency = (id: string, symbol: string, decimals: number) => ({ metadata: { asset_id: id }, symbol, decimals });

function details(address: string, nonce: string) {
  const hex = address === maker ? "d" : "e";
  return {
    address, block_identifier: { ...tip }, nonce, mempool_nonce: nonce, exists: true,
    authentication: nonce === "0" ? { state: "none" } : { state: "key", key_id: hex.repeat(64), key: hex.repeat(3904) },
    balances: [
      { currency: currency(ROOT_ASSET_ID, "ROOT", 18), value: (BigInt(rootUnits) + BigInt(fee)).toString() },
      { currency: currency(silver.id, silver.symbol, silver.decimals), value: "500" },
    ],
  };
}

// Use the actual chain readers, asset checks, transaction builder adapter and receipt code.
// The SDK commands and the network return synthetic answers in the native wire formats.
async function fixture(method: SwapRequest["method"] = "takeSwapOffer", reverse = false, first = false,
  pair?: (id: string) => Promise<void>) {
  const time = Date.now();
  const config = {
    ...RECORDED.configuration, network, chain_id: chainId, genesis_hash: genesisHash,
    seedbed: { assets: true, swaps: true }, token: { ...token },
  };
  const status = {
    ...structuredClone(RECORDED.status), current_block_timestamp: time,
    genesis_block_identifier: { index: 1, hash: genesisHash },
    metadata: { ...RECORDED.status.metadata, chain_id: chainId, finalized_height: tip.index - 5 },
  };
  const stall = { block_identifier: { ...tip }, timestamp: time, enforced: true, level: "ok" };
  const asset = { currency: currency(silver.id, silver.symbol, silver.decimals), supply: "100000" };
  const makerNonce = first ? "0" : confirmed;
  const takerNonce = first ? "1" : (BigInt(confirmed) + 1n).toString();
  const a = details(maker, makerNonce);
  const b = details(taker, first ? "0" : confirmed);
  const { post, calls } = replay({
    "/network/list": { network_identifiers: [{ blockchain: "iceroot", network }] },
    "/network/configuration": config,
    "/network/status": status,
    "/indexer/status": { ...RECORDED.indexerStatus, chain_id: chainId, genesis_hash: genesisHash },
    "/finality/stall": stall,
    "/account/details": ({ body }: Call) => {
      const { address } = body.account_identifier as { address: string };
      return address === maker ? a : address === taker ? b : new Error("Unexpected account");
    },
    "/asset": { block_identifier: tip, timestamp: time, asset },
    "/swap/list": { block_identifier: tip, timestamp: time, swaps: [], total_count: 0 },
  });
  const setting = { kind: "testnet" as const, relay: RELAY_BASE, indexer: INDEXER_BASE, ...pin, nethash: genesisHash };
  const read: typeof post = async (base, route, body) => {
    if (!pair || route !== "/asset") return post(base, route, body);
    const id = (body as Record<string, unknown>).asset_id;
    if (id !== silver.id && id !== copper.id) throw new Error("Unexpected asset");
    await pair(id);
    const side = id === silver.id ? silver : copper;
    return { block_identifier: tip, timestamp: time, asset: { ...asset, currency: currency(id, side.symbol, side.decimals) } };
  };
  const { net } = await openHeartwood(setting, read);
  const account = method === "takeSwapOffer" ? taker : maker;
  const wallet = { id: "w", name: "Wallet", address: account, kind: "phrase" as const, createdAt: "" };
  const link = { link: 4, network, ...pin, pinned: true, hrp: "tice", token: { ...token } };
  const native = { asset: root.id, amount: rootUnits };
  const issued = { asset: silver.id, amount: "500" };
  if (pair) b.balances.push({ currency: currency(copper.id, copper.symbol, copper.decimals), value: "900" });
  const [give, want] = pair ? [issued, { asset: copper.id, amount: "900" }] : reverse ? [native, issued] : [issued, native];
  const terms = { maker, makerNonce, expiryHeight: receipt.expiryHeight, give, want };
  const summary = { id: offerId, ...structuredClone(terms), signers: [0], carriedKey: first };
  const offerPreview = { ...structuredClone(terms), id: offerId, kind: "offer", ...pin, network };
  const takePreview = {
    id: transactionId, kind: "swap", sender: taker, nonce: takerNonce, memo: "", fee, feeFloor: fee, ...pin, network,
    operation: { offer: structuredClone(summary) },
  };
  // This text must reach the native reader, verifier and builder byte for byte, even for a large u64.
  const side = (entry: typeof give) => ({ assetId: entry.asset, amount: entry.amount });
  const offerFile = JSON.stringify({
    version: 1, maker, makerNonce, expiryHeight: terms.expiryHeight,
    give: side(give), want: side(want), offerId, witness: "00",
  }, null, 2).replace('"' + makerNonce + '"', makerNonce) + "\n";
  const common = {
    ...SWAP_TESTNET, origin: SWAP_ORIGIN, version: 1, kind: "desktop", expiresAt: time + 180_000,
    requestId: "1".repeat(64), sessionId: "2".repeat(64), digest: "3".repeat(64),
  } as const;
  const request: SwapRequest = method === "connectSwap" ? { ...common, method, account: null, payload: {} }
    : method === "signSwapOffer" ? { ...common, method, account, payload: {
      makerNonce, expiryHeight: terms.expiryHeight, giveAsset: give.asset, giveAmount: give.amount,
      wantAsset: want.asset, wantAmount: want.amount,
    } }
    : { ...common, method, account, payload: { offerId, offerFile, fee, takerNonce } };

  const events: string[] = [];
  const state = {
    saved: null as SwapReceipt | null, signedId: transactionId, verifiedId: offerId, writable: true,
    unlocked: true, signer: 5 as number | undefined, broadcast: true, returnedId: transactionId, submitError: null as Error | null,
  };
  const invoke = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "verify_swap_offer") {
      events.push("verify");
      return state.verifiedId;
    }
    if (name === "swap_receipt") {
      if (args.receipt === null && !args.clear) return state.saved;
      events.push(args.clear ? "clear" : "save");
      if (!state.writable || args.previous !== (state.saved?.transactionId ?? null)) throw new Error("Cannot save receipt");
      state.saved = args.receipt as SwapReceipt | null;
      return state.saved;
    }
    throw new Error("Unexpected IPC");
  });
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
  const command = vi.fn(async (name: string, _args: Record<string, unknown>, _phase?: string) => {
    events.push(name);
    switch (name) {
      case "id_link_open": return link;
      case "id_draft_offer": return { draft: 6, preview: JSON.stringify(offerPreview) };
      case "id_draft_swap": return { draft: 7, preview: JSON.stringify(takePreview) };
      case "id_offer_sign": return { offer: offerFile };
      case "id_offer_read": return JSON.stringify(summary);
      case "id_draft_sign": return { signed: 8, id: state.signedId };
      case "id_signed_submit":
        if (state.submitError) throw state.submitError;
        return { broadcast: state.broadcast, id: state.returnedId };
      case "id_check_offer_expiry": case "id_link_close": case "id_draft_release": case "id_signed_release": return;
      default: throw new Error("Unexpected SDK command");
    }
  });
  const ops: AccountOperations = {
    ...walletOperations(net, setting, "profile", wallet),
    isUnlocked: () => state.unlocked, signingKey: async () => state.signer,
    platform: { command: command as AccountOperations["platform"]["command"], lockSettled: async () => {} },
  };
  const prepare = () => prepareSwap(ops, request, () => {});
  const record = vi.fn((_receipt: SwapReceipt) => { events.push("record"); });
  const unsigned = () => expect(events.filter(e => /_sign$|_submit$|^save$/.test(e))).toEqual([]);
  return { prepare, request, ops, wallet, a, b, asset, summary, terms, offerFile, offerPreview, takePreview, link,
    command, invoke, state, events, record, unsigned, config, stall, status, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test.each(["signSwapOffer", "takeSwapOffer"] as const)("two issued assets are read in order for %s", async method => {
  const order: string[] = [];
  let pending = 0;
  let peak = 0;
  const f = await fixture(method, false, false, async id => {
    order.push(id);
    peak = Math.max(peak, ++pending);
    await Promise.resolve();
    pending--;
  });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const draft = await f.prepare();
    expect(draft.review.trade).toMatchObject(method === "signSwapOffer"
      ? { send: silver, receive: copper } : { send: copper, receive: silver });
    await draft.dispose();
    expect(peak).toBe(1);
    expect(order).toEqual(Array.from({ length: attempt }, () => [silver.id, copper.id]).flat());
  }
  f.unsigned();
});

test.each(["cancelled", "locked", "failed"] as const)("two issued assets stop after the first read when %s", async mode => {
  const order: string[] = [];
  let active = true;
  const f = await fixture("takeSwapOffer", false, false, async id => {
    order.push(id);
    if (mode === "failed") throw new Error("unavailable");
    if (mode === "locked") f.state.unlocked = false;
    if (mode === "cancelled") active = false;
  });
  await expect(prepareSwap(f.ops, f.request, () => {
    if (!active) throw new Error("cancelled");
  })).rejects.toThrow();
  expect(order).toEqual([silver.id]);
  expect(f.events).not.toContain("id_draft_swap");
  expect(f.events.filter(event => event === "id_link_close")).toHaveLength(1);
  f.unsigned();
});

test("connect verifies a single account without creating a draft, signing or sharing a key", async () => {
  const f = await fixture("connectSwap", false, true);
  f.a.exists = false;
  f.a.balances = [];
  const draft = await f.prepare();
  expect(draft.review).toEqual({ account: maker, accountKey: null });
  expect(draft.execute).toBeUndefined();
  await draft.dispose();
  expect(f.events).toEqual(["id_link_open", "id_link_close"]);
  expect(f.invoke).not.toHaveBeenCalled();
});

test.each([false, true])("maker review and signature preserve exact terms, first use %s", async first => {
  const f = await fixture("signSwapOffer", first, first);
  const draft = await f.prepare();
  const { give, want, expiryHeight, makerNonce } = f.terms;
  expect(draft.review.trade).toEqual({
    ...f.terms, id: offerId, fee: "0", send: first ? root : silver, receive: first ? silver : root,
  });
  expect(f.command).toHaveBeenCalledWith("id_draft_offer", {
    link: 4, key: 5, terms: JSON.stringify({ give, want, expiryHeight, makerNonce }),
  });
  f.unsigned();
  await expect(draft.execute!(() => {}, f.record)).resolves.toEqual({ offerId, offerFile: f.offerFile });
  expect(f.command).toHaveBeenCalledWith("id_offer_sign", { draft: 6, carryKey: first });
  expect(f.invoke.mock.calls.map(([name, args]) => [name, args])).toEqual([["verify_swap_offer", {
    offerFile: f.offerFile, key: f.a.authentication.key ?? null, keyId: f.a.authentication.key_id ?? null, takerNonce: "1",
  }]]);
  await draft.dispose();
  expect(f.events).toEqual(["id_link_open", "id_draft_offer", "id_offer_sign", "id_offer_read", "verify", "id_link_close"]);
  expect(f.record).not.toHaveBeenCalled();
});

test.each([false, true])("taker review inverts both sides and saves before one dispatch, native spend %s", async nativeSpend => {
  const f = await fixture("takeSwapOffer", !nativeSpend, nativeSpend);
  const review = await f.prepare();
  expect(review.review.trade).toMatchObject({
    ...f.terms, id: offerId, send: nativeSpend ? root : silver, receive: nativeSpend ? silver : root,
    fee, takerNonce: f.takePreview.nonce, transactionId,
  });
  await review.dispose();
  expect(f.events).toEqual(["id_link_open", "id_offer_read", "verify", "id_check_offer_expiry", "id_draft_swap", "id_draft_release", "id_link_close"]);
  f.unsigned();
  const approved = await f.prepare();
  expect(approved.review).toEqual(review.review);
  expect(f.invoke.mock.calls.filter(([name]) => name === "verify_swap_offer").map(([, args]) => args)).toEqual(Array(2).fill({
    offerFile: f.offerFile, key: f.a.authentication.key ?? null, keyId: f.a.authentication.key_id ?? null, takerNonce: f.takePreview.nonce,
  }));
  expect(f.command).toHaveBeenCalledWith("id_draft_swap", { link: 4, key: 5, offerFile: f.offerFile, memo: null });
  expect(f.calls.filter(c => c.route === "/account/details").map(c => c.body.include_keys)).toEqual([true, true, true, true]);
  f.unsigned();
  await expect(approved.execute!(() => {}, f.record)).resolves.toEqual({ transactionId, offerId, status: "submitted" });
  expect(f.command).toHaveBeenCalledWith("id_draft_sign", { draft: 7 });
  expect(f.command).toHaveBeenCalledWith("id_signed_submit", { signed: 8 }, "send");
  expect(f.record).toHaveBeenCalledWith(receipt);
  expect(f.state.saved).toEqual(receipt);
  await approved.dispose();
  expect(f.events.slice(-6)).toEqual(["id_draft_sign", "save", "record", "id_signed_submit", "id_signed_release", "id_link_close"]);
  await expect(f.prepare()).rejects.toThrow(/previous take/);
  expect(f.events.filter(e => e === "id_signed_submit")).toHaveLength(1);
});

test("a resolved prior receipt is replaced only if the native store still has the same ID", async () => {
  const f = await fixture();
  f.state.saved = { ...receipt, expiryHeight: tip.index - 10, offerId: "4".repeat(64), transactionId: "5".repeat(64) };
  const draft = await f.prepare();
  expect(draft.review.previous).toBe(f.state.saved.transactionId);
  f.state.saved = { ...f.state.saved, transactionId: "6".repeat(64) };
  await expect(draft.execute!(() => {}, f.record)).rejects.toThrow(/save/);
  expect(f.events.slice(-3)).toEqual(["id_draft_sign", "save", "id_signed_release"]);
  expect(f.record).not.toHaveBeenCalled();
  await draft.dispose();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const badReads: [string, (f: Fixture) => void][] = [
  ["an expired request", f => { vi.spyOn(Date, "now").mockReturnValue(f.request.expiresAt); }],
  ["an excessively distant deadline", f => { vi.spyOn(Date, "now").mockReturnValue(f.request.expiresAt - 185_001); }],
  ["a tracked address", f => { f.ops.wallet = () => ({ ...f.wallet, kind: "watch" }); }],
  ["a missing profile pin", f => { f.ops.pin = () => null; }],
  ["a changed profile", f => { f.ops.pin = () => ({ ...pin, chainId: "27668" }); }],
  ["an unlocked wallet without a signer", f => { f.state.signer = undefined; }],
  ["another selected account", f => { f.wallet.address = maker; }],
  ["an unpinned link", f => { f.link.pinned = false; }],
  ["a different native network", f => { Object.assign(f.link, { network: "devnet" }); }],
  ["a different relay", f => { Object.assign(f.config, { genesis_hash: transactionId }); }],
  ["a stale tip", f => { f.status.current_block_timestamp -= 121_000; }],
  ["a tip in the future", f => { f.status.current_block_timestamp += 121_000; }],
  ["an unsynced node", f => { f.status.sync_status.synced = false; }],
  ["an impossible finalized height", f => { f.status.metadata.finalized_height = tip.index + 1; }],
  ["a paused chain", f => { f.stall.level = "paused"; }],
  ["an unknown stall state", f => { f.stall.level = "unknown"; }],
  ["unenforced testnet finality", f => { f.stall.enforced = false; }],
  ["no finality mode", f => { Reflect.deleteProperty(f.stall, "enforced"); }],
  ["an unstamped pause check", f => { Reflect.deleteProperty(f.stall, "block_identifier"); }],
  ["a pause check on another branch", f => { f.stall.block_identifier.hash = offerId; }],
  ["a stale pause check", f => { f.stall.block_identifier.index--; }],
  ["swaps disabled", f => { f.config.seedbed.swaps = false; }],
  ["a different block hash", f => { f.a.block_identifier.hash = transactionId; }],
  ["a moved tip", f => { f.b.block_identifier.index++; }],
  ["the wrong asset", f => { f.asset.currency.metadata.asset_id = ROOT_ASSET_ID; }],
  ["invalid decimals", f => { f.asset.currency.decimals = 19; }],
  ["a missing symbol", f => { f.asset.currency.symbol = ""; }],
  ["a self trade", f => { f.summary.maker = taker; }],
  ["a different offer ID", f => { f.summary.id = transactionId; }],
  ["a different signer", f => { f.summary.signers = [1]; }],
  ["a second signer", f => { f.summary.signers = [0, 1]; }],
  ["a failed witness check", f => { f.state.verifiedId = transactionId; }],
  ["the last eligible block in the past", f => { f.summary.expiryHeight = tip.index; }],
  ["the next block excluded", f => { f.summary.expiryHeight = tip.index + 1; }],
  ["an overflowing expiry", f => { f.summary.expiryHeight = 2 ** 32; }],
  ["a rotated maker nonce", f => { f.a.nonce = f.a.mempool_nonce = "4"; }],
  ["a stale taker nonce", f => { f.b.nonce = f.b.mempool_nonce = "4"; }],
  ["a pending maker transaction", f => { f.a.mempool_nonce = "9007199254740994"; }],
  ["a pending taker transaction", f => { f.b.mempool_nonce = "9007199254740994"; }],
  ["an exhausted nonce", f => { f.b.nonce = f.b.mempool_nonce = "18446744073709551615"; }],
  ["a missing account", f => { f.a.exists = false; }],
  ["multisig", f => { f.a.authentication.state = "multisig"; }],
  ["a second key", f => { f.b.authentication.state = "key_and_second"; }],
  ["a missing public key", f => { f.a.authentication.key = ""; }],
  ["a duplicate currency", f => { f.b.balances.push(f.b.balances[0]); }],
  ["a malformed balance", f => { f.b.balances[0].value = "01"; }],
  ["an insufficient maker balance", f => { f.a.balances[1].value = "499"; }],
  ["insufficient tROOT for spend and fee together", f => { f.b.balances[0].value = rootUnits; }],
];
test.each(badReads)("taking refuses %s before building or signing", async (_, change) => {
  const f = await fixture();
  change(f);
  await expect(f.prepare()).rejects.toThrow();
  expect(f.events).not.toContain("id_draft_swap");
  f.unsigned();
});

test.each([
  ["signSwapOffer", "nonce", "Your account has changed. Prepare a new offer."],
  ["signSwapOffer", "balance", "You do not have enough funds for this offer."],
  ["takeSwapOffer", "nonce", "The maker nonce has changed. Ask for a new offer."],
  ["takeSwapOffer", "balance", "The maker no longer has enough funds for this offer."],
  ["takeSwapOffer", "second key", "The maker must have a single-key account with a verifiable key."],
  ["takeSwapOffer", "own key", "Swap requires a single-key account with a verifiable key."],
  ["takeSwapOffer", "own balance", "The spendable balance does not cover this exchange and its network fee."],
] as const)("swap guidance distinguishes the acting account in %s for %s", async (method, change, message) => {
  const f = await fixture(method);
  if (change === "nonce") f.a.nonce = f.a.mempool_nonce = "4";
  if (change === "balance") f.a.balances[1].value = "499";
  if (change === "own balance") f.b.balances[0].value = rootUnits;
  if (change === "second key" || change === "own key") {
    const holder = change === "second key" ? f.a : f.b;
    Object.assign(holder.authentication, { state: "key_and_second", second_key_id: "ac".repeat(32) });
  }
  await expect(f.prepare()).rejects.toThrow(message);
  expect(f.events).not.toContain("id_draft_swap");
  f.unsigned();
});

test("a taker receiving tROOT must already have both the asset and the separate fee", async () => {
  for (const [row, amount] of [[0, "999999"], [1, "499"]] as const) {
    const f = await fixture("takeSwapOffer", true);
    f.b.balances[row].value = amount;
    await expect(f.prepare()).rejects.toThrow(/spendable/);
    f.unsigned();
  }
});

test.each(["fee", "feeFloor", "nonce", "sender", "kind", "memo", "network", "chainId", "genesisHash", "offer"])(
  "a fresh draft with a changed %s cannot use the approval", async field => {
    const f = await fixture();
    await (await f.prepare()).dispose();
    if (field === "offer") f.takePreview.operation.offer.want.amount = "1";
    else Object.assign(f.takePreview, { [field]: "changed" });
    await expect(f.prepare()).rejects.toThrow();
    expect(f.events.slice(-2)).toEqual(["id_draft_release", "id_link_close"]);
    f.unsigned();
  },
);

test.each(["maker", "chainId", "kind", "terms", "nonce", "balance"])(
  "the maker refuses a changed %s before signing", async field => {
    const f = await fixture("signSwapOffer");
    await (await f.prepare()).dispose();
    if (field === "maker") f.offerPreview.maker = taker;
    if (field === "chainId") f.offerPreview.chainId = "27668";
    if (field === "kind") f.offerPreview.kind = "swap";
    if (field === "terms") f.offerPreview.want.amount = "1";
    if (field === "nonce") f.a.nonce = f.a.mempool_nonce = "4";
    if (field === "balance") f.a.balances[1].value = "499";
    await expect(f.prepare()).rejects.toThrow();
    f.unsigned();
    expect(f.events.at(-1)).toBe("id_link_close");
  },
);

test.each(["id", "maker", "nonce", "height", "give", "want", "witness"])(
  "a signed offer with another %s never leaves the wallet", async field => {
    const f = await fixture("signSwapOffer");
    const draft = await f.prepare();
    if (field === "id") f.summary.id = transactionId;
    if (field === "maker") f.summary.maker = taker;
    if (field === "nonce") f.summary.makerNonce = "1";
    if (field === "height") f.summary.expiryHeight++;
    if (field === "give") f.summary.give.asset = transactionId;
    if (field === "want") f.summary.want.amount = "1";
    if (field === "witness") f.state.verifiedId = transactionId;
    await expect(draft.execute!(() => {}, f.record)).rejects.toThrow();
    await draft.dispose();
    expect(f.events).not.toContain("id_signed_submit");
  },
);

test.each(["signSwapOffer", "takeSwapOffer"] as const)("a closed, expired or cancelled %s never signs", async method => {
  for (const change of ["lock", "account", "expiry", "cancel"]) {
    const f = await fixture(method);
    const draft = await f.prepare();
    if (change === "lock") f.state.unlocked = false;
    if (change === "account") f.wallet.address = addressFor("changed");
    if (change === "expiry") vi.spyOn(Date, "now").mockReturnValue(f.request.expiresAt);
    await expect(draft.execute!(() => { if (change === "cancel") throw new Error("Cancelled"); }, f.record)).rejects.toThrow();
    vi.restoreAllMocks();
    f.unsigned();
    await draft.dispose();
    expect(f.events.slice(-2)).toEqual(["id_draft_release", "id_link_close"]);
  }
});

test.each(["sign", "save", "lock", "deadline"])("an interruption at %s withholds the transaction and releases its handle", async phase => {
  const f = await fixture();
  const draft = await f.prepare();
  if (phase === "sign") f.state.signedId = offerId;
  if (phase === "save") f.state.writable = false;
  await expect(draft.execute!(() => {}, saved => {
    f.record(saved);
    if (phase === "lock") f.state.unlocked = false;
    if (phase === "deadline") vi.spyOn(Date, "now").mockReturnValue(f.request.expiresAt);
  })).rejects.toThrow();
  expect(f.events).not.toContain("id_signed_submit");
  expect(f.events.at(-1)).toBe("id_signed_release");
  expect(f.state.saved).toEqual(phase === "sign" || phase === "save" ? null : receipt);
  await draft.dispose();
});

test.each(["with", "without"])("a refused take allows a new review %s a resolved prior receipt", async prior => {
  const f = await fixture();
  if (prior === "with") f.state.saved = { ...receipt, expiryHeight: tip.index - 10, offerId: "4".repeat(64), transactionId: "5".repeat(64) };
  const draft = await f.prepare();
  f.state.submitError = new PqError("NotSent", "Refused", { refusal: "offer_nonce_mismatch" });
  const reasons: string[] = [];
  await expect(draft.execute!(() => {}, f.record, reason => { reasons.push(reason); })).resolves.toEqual({ transactionId, offerId, status: "refused" });
  expect(reasons).toEqual(["Refused"]);
  await draft.dispose();
  expect(f.events.slice(-5)).toEqual(["record", "id_signed_submit", "clear", "id_signed_release", "id_link_close"]);
  expect(f.state.saved).toBeNull();
  const next = await f.prepare();
  expect(next.review.previous).toBeNull();
  await next.dispose();
  expect(f.events.filter(e => e === "id_signed_submit")).toHaveLength(1);
});

test("a refusal cannot clear a newer receipt", async () => {
  const f = await fixture();
  const draft = await f.prepare();
  const newer = { ...receipt, transactionId: "5".repeat(64) };
  f.state.submitError = new PqError("NotSent", "Refused", { reason: "pool_full" });
  await expect(draft.execute!(() => {}, () => { f.state.saved = newer; })).rejects.toThrow(/clear/);
  await draft.dispose();
  expect(f.state.saved).toEqual(newer);
  await expect(f.prepare()).rejects.toThrow(/previous take/);
});

test.each(["Timeout", "NodeUnavailable", "BadResponse", "KeyReleased", "already_in_pool", "already_confirmed",
  "interrupted", "no broadcast confirmation", "wrong returned ID"])("%s leaves one unknown submission and its receipt", async problem => {
  const f = await fixture();
  const draft = await f.prepare();
  if (problem === "interrupted") f.state.submitError = new Error("Connection lost");
  else if (problem === "no broadcast confirmation") f.state.broadcast = false;
  else if (problem === "wrong returned ID") f.state.returnedId = offerId;
  else if (problem.startsWith("already_")) f.state.submitError = new PqError("NotSent", "Admitted", { refusal: problem });
  else f.state.submitError = new PqError(problem, "Interrupted", { maybeSent: true });
  await expect(draft.execute!(() => {}, f.record)).resolves.toEqual({ transactionId, offerId, status: "unknown" });
  await draft.dispose();
  expect(f.events.slice(-6)).toEqual(["id_draft_sign", "save", "record", "id_signed_submit", "id_signed_release", "id_link_close"]);
  expect(f.state.saved).toEqual(receipt);
  await expect(f.prepare()).rejects.toThrow(/previous take/);
  expect(f.events.filter(e => e === "id_signed_submit")).toHaveLength(1);
});
