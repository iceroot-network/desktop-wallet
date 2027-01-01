import { expect, test, vi } from "vitest";
import { ROOT_REF, authorityRequest, burnAssetRequest, htlcClaimRequest, htlcLockRequest, htlcRefundRequest, soonestUnlock, swapTakerRequest, timeLockClaimRequest, timeLockTransferRequest, type AssetRef } from "./assetOps";
import { incomingLockRowsFrom } from "./activityRows";
import { readAccountLocksFrom, readAssetExits, readCreatedAssetsFrom, readLock } from "./chainReads";
import { describeTransaction } from "./activityDetail";
import { PreSignRefusal, guarded } from "./requestGuards";
import { ChainError, type HeartwoodReader } from "./shared/wallet-ops/heartwood";
import type { WalletPlatform } from "./shared/wallet-ops/platform";

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const FIRST = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const TNY: AssetRef = { id: "ee".repeat(32), symbol: "TNY", decimals: 0 };
const LOCK = "1a".repeat(32);
const okAddress = (text: string) => (text.trim().startsWith("tice1") ? null : "That address is not valid.");
const ROOT = (whole: number) => BigInt(whole) * 10n ** 18n;

/** A plugin that answers a draft command with a preview (its fee is 1000 base units); the commands it was asked are kept. */
function plugin(preview: Record<string, unknown>, extras: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const platform: WalletPlatform = {
    lockSettled: async () => undefined,
    command: async <T>(name: string, args: Record<string, unknown>) => {
      asked.push(name);
      return { draft: 7, preview: JSON.stringify({ id: "ab".repeat(32), sender: OWN, nonce: "1", fee: "1000", feeFloor: "1000", memo: args["memo"] ?? "", ...preview }), ...extras } as T;
    },
  };
  return { platform, asked };
}

/** A reader with ROOT and TNY balances, and the node's answers for the routes a precheck reads. */
function chain(balances: { root: bigint; tny: bigint }, routes: Record<string, (body: Record<string, unknown>) => unknown> = {}) {
  return {
    networkName: "devnet",
    target: { relay: { id: "relay" }, indexer: { id: "indexer" } },
    status: async () => ({ synced: true, timestampMs: Date.now() }),
    account: async () => ({ balance: balances.root }),
    assetBalances: async () => (balances.tny > 0n ? [{ ...TNY, balance: balances.tny }] : []),
    post: async (_base: unknown, route: string, body: Record<string, unknown>) => {
      const answer = routes[route];
      if (!answer) throw new ChainError("unavailable", "The network is unavailable.");
      return answer(body);
    },
  } as unknown as HeartwoodReader;
}
const readOn = (reader: HeartwoodReader) => <T>(query: (reader: HeartwoodReader) => Promise<T>) => query(reader);
const link = { link: 5 } as never;

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (reason) { expect(reason).toBeInstanceOf(PreSignRefusal); return (reason as Error).message; }
  throw new Error("nothing refused");
}

test("an asset the account does not hold enough of is refused before a draft is made", async () => {
  const request = burnAssetRequest(plugin({}).platform, TNY, "11", "");
  const { platform, asked } = plugin({ kind: "burn", operation: { asset: TNY.id, amount: "11" } });
  const held = guarded(burnAssetRequest(platform, TNY, "11", ""), readOn(chain({ root: ROOT(100), tny: 10n })), OWN);
  expect(request.spends).toEqual([{ asset: TNY, amount: 11n }]);
  expect(await refusal(held.build(link, 9))).toBe("This account holds 10 TNY, which is less than the 11 TNY this needs. Nothing was signed.");
  expect(asked).toEqual([]);
  // An asset the account has never held is a balance of zero.
  expect(await refusal(guarded(burnAssetRequest(platform, TNY, "1", ""), readOn(chain({ root: ROOT(100), tny: 0n })), OWN).build(link, 9))).toMatch(/holds 0 TNY/);
  expect(asked).toEqual([]);
});

test("the amount held is enough for a burn, an exit, a time lock and a hash lock of exactly that amount", async () => {
  const reader = chain({ root: ROOT(100), tny: 10n });
  const when = Math.ceil(Date.now() / 8000) + 500;
  const cases: [string, ReturnType<typeof plugin>, () => ReturnType<typeof burnAssetRequest>][] = [
    ["burn", plugin({ kind: "burn", operation: { asset: TNY.id, amount: "10" } }), () => burnAssetRequest(cases[0]![1].platform, TNY, "10", "")],
    ["time lock", plugin({ kind: "time-lock-transfer", operation: { asset: TNY.id, entries: [{ address: FIRST, amount: "10", unlockSlot: when }] } }, { escrowIds: [LOCK] }),
      () => timeLockTransferRequest(cases[1]![1].platform, TNY, [{ recipient: FIRST, amount: "10", unlockSlot: when }], "", undefined, okAddress)],
    ["hash lock", plugin({ kind: "htlc-lock", operation: { asset: TNY.id, recipient: FIRST, amount: "10", hashLock: "bb".repeat(32), expiryHeight: 900 } }, { escrowIds: [LOCK] }),
      () => htlcLockRequest(cases[2]![1].platform, TNY, FIRST, "10", "bb".repeat(32), 900, "", okAddress)],
  ];
  for (const [name, , make] of cases) {
    const request = guarded(make(), readOn(reader), OWN);
    const made = await request.build(link, 9);
    expect(() => request.check(made.preview, made), name).not.toThrow();
  }
});

test("a time lock or a hash lock of more than the account holds is refused, in the asset and in ROOT", async () => {
  const short = readOn(chain({ root: ROOT(100), tny: 10n }));
  const lock = timeLockTransferRequest(plugin({}).platform, TNY, [{ recipient: FIRST, amount: "11", unlockSlot: 99_999_999 }], "", undefined, okAddress);
  expect(lock.spends).toEqual([{ asset: TNY, amount: 11n }]);
  expect(await refusal(guarded(lock, short, OWN).build(link, 9))).toMatch(/holds 10 TNY, which is less than the 11 TNY/);
  const hash = htlcLockRequest(plugin({}).platform, TNY, FIRST, "11", "bb".repeat(32), 900, "", okAddress);
  expect(await refusal(guarded(hash, short, OWN).build(link, 9))).toMatch(/holds 10 TNY, which is less than the 11 TNY/);
  const root = timeLockTransferRequest(plugin({}).platform, ROOT_REF, [{ recipient: FIRST, amount: "200", unlockSlot: 99_999_999 }], "", undefined, okAddress);
  expect(await refusal(guarded(root, short, OWN).build(link, 9))).toBe("This account holds 100 ROOT, which is less than the 200 ROOT this needs, before the network fee. Nothing was signed.");
});

test("a swap that pays more than the account holds is refused", async () => {
  const offer = { id: "dc".repeat(32), maker: FIRST, give: { asset: ROOT_REF.id, amount: "5" }, want: { asset: TNY.id, amount: "11" }, expiryHeight: 99, makerNonce: "3", signers: [], carriedKey: false };
  const request = swapTakerRequest(plugin({}).platform, "offer.json", offer, { [TNY.id]: TNY }, "");
  expect(await refusal(guarded(request, readOn(chain({ root: ROOT(100), tny: 10n })), OWN).build(link, 9))).toMatch(/holds 10 TNY, which is less than the 11 TNY/);
});

test("manual offers require a current and consistent maker account", async () => {
  const offer = {
    id: "dc".repeat(32), maker: FIRST, give: { asset: ROOT_REF.id, amount: "5" }, want: { asset: TNY.id, amount: "11" },
    expiryHeight: 99, makerNonce: "3", signers: [0], carriedKey: false,
  };
  const root = { value: "5", currency: { symbol: "ROOT", decimals: 18, metadata: { asset_id: ROOT_REF.id } } };
  const block = { index: 40, hash: "a".repeat(64) };
  const current = {
    address: FIRST, exists: true, nonce: "3", mempool_nonce: "3", block_identifier: block, balances: [root],
    authentication: { state: "key", key_id: "1".repeat(64) },
  };
  let reply: Record<string, unknown> = current;
  const reader = chain({ root: ROOT(1), tny: 11n }, { "/account/details": () => reply });
  reader.status = async () => ({ height: block.index, hash: block.hash, synced: true, chainId: 1, genesisHash: "a".repeat(64), timestampMs: 0, finalizedHeight: null });
  const { platform, asked } = plugin({});
  const request = guarded(swapTakerRequest(platform, "file", offer, { [TNY.id]: TNY }, ""), readOn(reader), OWN);
  for (const change of [
    { address: OWN }, { mempool_nonce: "4" }, { block_identifier: { ...block, index: 39 } },
    { block_identifier: { ...block, hash: "b".repeat(64) } }, { balances: [root, root] },
    { balances: undefined }, { balances: [{ ...root, value: "-5" }] }, { authentication: { state: "none" } },
  ]) {
    reply = { ...current, ...change };
    expect(await refusal(request.build(link, 9))).toContain("Could not verify the offer.");
  }
  expect(asked).toHaveLength(0);
  reply = current;
  await request.build(link, 9);
  expect(asked).toContain("id_draft_swap");
  reply = { ...current, balances: [{ ...root, value: "4" }] };
  expect(await refusal(request.verifyBalance!())).toContain("The maker no longer has enough funds");
});

test("manual offers respect the maker's current member requirements", async () => {
  const first = "1".repeat(64), second = "2".repeat(64);
  const members = [first, second, "3".repeat(64)].map((key_id, member) => ({ member, key_id }));
  const block = { index: 40, hash: "b".repeat(64) };
  for (const [authentication, signers, valid] of [
    [{ state: "none" }, [0], true],
    [{ state: "key", key_id: first }, [1], false],
    [{ state: "key_and_second", key_id: first, second_key_id: second }, [0], false],
    [{ state: "key_and_second", key_id: first, second_key_id: second }, [0, 1], true],
    [{ state: "multisig", threshold: 2, members }, [0, 2], true],
    [{ state: "multisig", threshold: 2, members }, [0, 1, 2], true],
    [{ state: "multisig", threshold: 2, members }, [1, 1], false],
    [{ state: "multisig", threshold: 2, members }, [1, 3], false],
    [{ state: "multisig", threshold: 2, members }, [0], false],
  ] as const) {
    const carriedKey = authentication.state === "none";
    const nonce = carriedKey ? "0" : "3";
    const offer = {
      id: "cd".repeat(32), maker: FIRST, give: { asset: ROOT_REF.id, amount: "5" }, want: { asset: TNY.id, amount: "11" },
      expiryHeight: 99, makerNonce: nonce, signers, carriedKey,
    };
    const reader = chain({ root: ROOT(1), tny: 11n }, { "/account/details": () => ({
      address: FIRST, exists: true, nonce, mempool_nonce: nonce, block_identifier: block, authentication,
      balances: [{ value: "5", currency: { symbol: "ROOT", decimals: 18, metadata: { asset_id: ROOT_REF.id } } }],
    }) });
    reader.status = async () => ({ height: block.index, hash: block.hash, synced: true, chainId: 1, genesisHash: "a".repeat(64), timestampMs: 0, finalizedHeight: null });
    const { platform, asked } = plugin({});
    const request = guarded(swapTakerRequest(platform, "file", offer, { [TNY.id]: TNY }, ""), readOn(reader), OWN);
    if (valid) await request.build(link, 9);
    else expect(await refusal(request.build(link, 9))).toContain("Could not verify the offer.");
    expect(asked.includes("id_draft_swap")).toBe(valid);
  }
});

test("a verified holding must agree on the selected units and have one balance", async () => {
  const { refuseOfferShort } = await import("./requestGuards");
  const asset = { ...TNY, balance: 11n };
  for (const rows of [[{ ...asset, decimals: 1 }], [{ ...asset, symbol: "NEW" }], [asset, asset]]) {
    const reader = chain({ root: ROOT(5), tny: 10n });
    vi.spyOn(reader, "assetBalances").mockResolvedValue(rows);
    expect(await refusal(refuseOfferShort(readOn(reader), OWN, TNY, 10n))).toContain("Could not read the asset balances.");
  }
});

test.each([120_001, 55 * 60_000, 86_400_000, "missing", "unsynced", "invalid", "failed"] as const)(
  "time lock checks the latest block before drafting and before a new signature (%s)", async fault => {
    const reader = chain({ root: ROOT(1), tny: 10n });
    const now = Date.parse("2028-01-01T12:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const entries = [{ address: FIRST, amount: "1", unlockSlot: 50_000_000 }];
    const { platform, asked } = plugin({ kind: "time-lock-transfer", operation: { asset: TNY.id, entries } }, { escrowIds: [LOCK] });
    const request = () => guarded(timeLockTransferRequest(platform, TNY,
      [{ recipient: FIRST, amount: "1", unlockSlot: entries[0]!.unlockSlot }], "", undefined, okAddress), readOn(reader), OWN);
    const sentence = "Could not verify the time. Check your device clock and network connection.";
    try {
      const normal = reader.status;
      const broken = async () => {
        if (fault === "failed") throw new Error("unavailable");
        const timestampMs = fault === "invalid" ? 0 : fault === "missing" ? undefined : now + (typeof fault === "number" ? fault : 0);
        return { ...await normal(), synced: fault !== "unsynced", timestampMs } as Awaited<ReturnType<typeof normal>>;
      };
      reader.status = broken;
      expect(await refusal(request().build(link, 9))).toContain(sentence);
      expect(asked).toEqual([]);
      reader.status = normal;
      const current = request();
      const draft = await current.build(link, 9);
      current.check(draft.preview, draft);
      reader.status = broken;
      expect(await refusal(current.verifyBalance!())).toContain(sentence);
      reader.status = normal;
      await current.verifyBalance!();
      expect(asked.filter(name => name === "id_draft_time_lock_transfer")).toHaveLength(1);
    } finally { clock.mockRestore(); }
  },
);

test.each([-120_001, -120_000, 0, 120_000])("time lock keeps the selected slot and warns only for an older block at %i ms", async delta => {
  const now = Date.parse("2028-01-01T12:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const reader = chain({ root: ROOT(1), tny: 10n });
  const normal = reader.status;
  let difference = delta;
  reader.status = async () => ({ ...await normal(), timestampMs: now + difference });
  const entries = [{ address: FIRST, amount: "1", unlockSlot: 50_000_000 }];
  const { platform } = plugin({ kind: "time-lock-transfer", operation: { asset: TNY.id, entries } }, { escrowIds: [LOCK] });
  const warning = "The latest block is more than two minutes old, or your device clock is ahead. Check both before signing.";
  try {
    const request = guarded(timeLockTransferRequest(platform, TNY,
      [{ recipient: FIRST, amount: "1", unlockSlot: 50_000_000 }], "", undefined, okAddress), readOn(reader), OWN);
    const draft = await request.build(link, 9);
    const review = request.check(draft.preview, draft);
    expect(review.rows.some(row => row.note === warning)).toBe(delta < -120_000);
    expect(review.rows.some(row => row.note?.includes("slot 50000000"))).toBe(true);
    await request.verifyBalance!();
    difference = -180_000;
    if (delta >= -120_000) expect(await refusal(request.verifyBalance!())).toContain(warning);
    await request.verifyBalance!();
  } finally { clock.mockRestore(); }
});

test("a time lock rechecks the sum and the reviewed fee before a new signature", async () => {
  const when = Math.ceil(Date.now() / 8000) + 500;
  const entries = [{ address: FIRST, amount: "4", unlockSlot: when }, { address: OWN, amount: "6", unlockSlot: when }];
  const { platform } = plugin({ kind: "time-lock-transfer", operation: { asset: TNY.id, entries } }, { escrowIds: [LOCK, "ab".repeat(32)] });
  const balances = { root: 1000n, tny: 10n };
  const request = guarded(timeLockTransferRequest(platform, TNY,
    entries.map(({ address, amount, unlockSlot }) => ({ recipient: address, amount, unlockSlot })), "", undefined, okAddress),
    readOn(chain(balances)), OWN);
  const made = await request.build(link, 9);
  request.check(made.preview, made);
  balances.tny = 9n;
  expect(await refusal(request.verifyBalance!())).toMatch(/holds 9 TNY.*10 TNY/);
  balances.tny = 10n;
  balances.root = 999n;
  expect(await refusal(request.verifyBalance!())).toContain("does not cover the network fee");
  balances.root = 1000n;
  await request.verifyBalance!();
});

test("ROOT that cannot pay the fee on top of the ROOT moved is refused after the draft, before it is shown", async () => {
  // 1000 base units of fee: a balance of 600 cannot pay even a burn of an asset, and 5 ROOT cannot pay 5 ROOT and the fee.
  const { platform } = plugin({ kind: "burn", operation: { asset: TNY.id, amount: "1" } });
  const poor = guarded(burnAssetRequest(platform, TNY, "1", ""), readOn(chain({ root: 600n, tny: 10n })), OWN);
  const made = await poor.build(link, 9);
  expect(() => poor.check(made.preview, made)).toThrow("This account holds 0.0000000000000006 ROOT, which does not cover the network fee of 0.000000000000001 ROOT. Nothing was signed.");
  const hash = plugin({ kind: "htlc-lock", operation: { asset: ROOT_REF.id, recipient: FIRST, amount: ROOT(5).toString(), hashLock: "bb".repeat(32), expiryHeight: 900 } }, { escrowIds: [LOCK] });
  const edge = guarded(htlcLockRequest(hash.platform, ROOT_REF, FIRST, "5", "bb".repeat(32), 900, "", okAddress), readOn(chain({ root: ROOT(5), tny: 0n })), OWN);
  const built = await edge.build(link, 9);
  expect(() => edge.check(built.preview, built)).toThrow(/holds 5 ROOT, which does not cover 5 ROOT and the network fee of 0.000000000000001 ROOT/);
});

test("a burn can still defer to the node when its balance read fails", async () => {
  const { platform, asked } = plugin({ kind: "burn", operation: { asset: TNY.id, amount: "11" } });
  const broken = { account: async () => { throw new ChainError("unavailable", "down"); }, assetBalances: async () => [] } as unknown as HeartwoodReader;
  const request = guarded(burnAssetRequest(platform, TNY, "11", ""), readOn(broken), OWN);
  const made = await request.build(link, 9);
  expect(asked).toEqual(["id_draft_burn_asset"]);
  expect(() => request.check(made.preview, made)).not.toThrow();
});

const lockTerms = {
  lock_id: LOCK, sender: FIRST, recipient: OWN, amount: "10", kind: "htlc", role: "recipient", claimable_now: true,
  currency: { symbol: TNY.symbol, decimals: TNY.decimals, metadata: { asset_id: TNY.id } },
};

test("lock results must belong to the requested account, role, kind and item", async () => {
  const own = { ...lockTerms, sender: OWN };
  const rows = [own, { ...own, role: "sender" }];
  const reader = chain({ root: ROOT(1), tny: 0n }, {
    "/account/locks": () => ({ locks: rows }),
    "/lock": () => ({ lock: { ...lockTerms, state: "open", expiry_final: false } }),
  });
  expect((await readAccountLocksFrom(reader, OWN)).locks.map(lock => lock.role)).toEqual(["recipient", "sender"]);
  await expect(readAccountLocksFrom(reader, OWN, { role: "recipient" })).rejects.toBeInstanceOf(ChainError);
  await expect(readAccountLocksFrom(reader, FIRST)).rejects.toBeInstanceOf(ChainError);
  await expect(readAccountLocksFrom(reader, OWN, { kind: "time-lock" })).rejects.toBeInstanceOf(ChainError);
  expect((await readLock(reader, LOCK)).id).toBe(LOCK);
  await expect(readLock(reader, "ab".repeat(32))).rejects.toBeInstanceOf(ChainError);
});

test("hash lock actions stop on unverified terms at review and before another signature", async () => {
  const original = { ...lockTerms, state: "open", expiry_final: false, expiry_height: 90 };
  let detail: Record<string, unknown> = original;
  const reader = chain({ root: ROOT(1), tny: 0n }, {
    "/account/locks": () => ({ locks: [lockTerms] }),
    "/lock": () => ({ lock: detail }),
  });
  const selection = (await readAccountLocksFrom(reader, OWN)).locks[0]!;
  const { platform, asked } = plugin({ kind: "htlc-claim", operation: { asset: TNY.id, lockId: LOCK, secret: "a5".repeat(32) } });
  const request = guarded(htlcClaimRequest(platform, TNY, LOCK, "a5".repeat(32), "", selection), readOn(reader), OWN);
  for (const change of [
    { lock_id: "aa".repeat(32) }, { sender: OWN }, { recipient: FIRST }, { amount: "11" },
    { sender: undefined }, { amount: undefined }, { currency: undefined },
    { currency: { ...original.currency, decimals: 1 } }, { currency: { ...original.currency, symbol: "OTHER" } },
    { currency: { ...original.currency, metadata: { asset_id: "ab".repeat(32) } } },
  ]) {
    detail = { ...original, ...change };
    expect(await refusal(request.build(link, 9))).toContain("Could not verify this lock.");
  }
  expect(asked).toEqual([]);
  detail = original;
  await request.build(link, 9);
  detail = { ...original, recipient: FIRST };
  expect(await refusal(request.verifyBalance!())).toContain("Could not verify this lock.");
  expect(asked).toEqual(["id_draft_htlc_claim"]);
});

test("a refund needs the verified sender and final expiry for each new approval", async () => {
  const original = { ...lockTerms, role: "sender", sender: OWN, recipient: FIRST, state: "open", expiry_final: true, expiry_height: 40 };
  let detail: Record<string, unknown> = original;
  const reader = chain({ root: ROOT(1), tny: 0n }, { "/lock": () => ({ lock: detail }) });
  const { platform, asked } = plugin({ kind: "htlc-refund", operation: { asset: TNY.id, lockId: LOCK } });
  const request = guarded(htlcRefundRequest(platform, TNY, LOCK, ""), readOn(reader), OWN);
  detail = { ...original, sender: FIRST };
  expect(await refusal(request.build(link, 9))).toContain("Could not verify this lock.");
  detail = { ...original, expiry_final: undefined };
  expect(await refusal(request.build(link, 9))).toContain("Could not verify this lock.");
  expect(asked).toEqual([]);
  detail = original;
  await request.build(link, 9);
  detail = { ...original, expiry_final: false };
  expect(await refusal(request.verifyBalance!())).toContain("The expiry is not final yet.");
  expect(asked).toEqual(["id_draft_htlc_refund"]);
});

test("a time-lock claim rechecks all selected rows in bounded pages", async () => {
  const initial = Array.from({ length: 256 }, (_, i) => ({
    ...lockTerms, kind: "time-lock", lock_id: i.toString(16).padStart(64, "0"),
  }));
  let rows = initial;
  const offsets: number[] = [];
  const reader = chain({ root: ROOT(1), tny: 0n }, {
    "/account/locks": body => {
      const offset = Number(body["offset"]);
      offsets.push(offset);
      const end = offset + 100;
      return { locks: rows.slice(offset, end), total_count: rows.length, next_offset: end < rows.length ? end : null };
    },
  });
  const locks = (await readAccountLocksFrom(reader, OWN)).locks;
  const ids = locks.map(lock => lock.id);
  const { platform, asked } = plugin({ kind: "time-lock-claim", operation: { asset: TNY.id, ids } });
  const request = guarded(timeLockClaimRequest(platform, TNY, ids, "", { locks, visible: rows.length }), readOn(reader), OWN);
  offsets.length = 0;
  await request.build(link, 9);
  await request.verifyBalance!();
  expect(offsets).toEqual([0, 100, 200, 0, 100, 200]);
  for (const change of [{ amount: "11" }, { recipient: FIRST }, { claimable_now: false }, { lock_id: ids[0]! }]) {
    rows = initial.map((item, i) => i === 255 ? { ...item, ...change } : item);
    expect(await refusal(request.verifyBalance!())).toContain("Could not verify this lock.");
  }
  expect(asked).toEqual(["id_draft_time_lock_claim"]);
});

test("a hash lock with final expiry is refused at review and before a new signature", async () => {
  const { platform, asked } = plugin({ kind: "htlc-claim", operation: { asset: TNY.id, lockId: LOCK, secret: "a5".repeat(32) } });
  const item = {
    lock_id: LOCK, state: "open", kind: "htlc", sender: FIRST, recipient: OWN, amount: "10",
    currency: { symbol: TNY.symbol, decimals: TNY.decimals, metadata: { asset_id: TNY.id } }, expiry_height: 40, expiry_final: true,
  };
  const request = guarded(htlcClaimRequest(platform, TNY, LOCK, "a5".repeat(32), ""),
    readOn(chain({ root: ROOT(1), tny: 0n }, { "/lock": () => ({ lock: item }) })), OWN);
  expect(await refusal(request.build(link, 9))).toContain("This hash lock has expired.");
  expect(asked).toEqual([]);
  item.expiry_final = false;
  await request.build(link, 9);
  expect(asked).toEqual(["id_draft_htlc_claim"]);
  item.expiry_final = true;
  expect(await refusal(request.verifyBalance!())).toContain("This hash lock has expired.");
  expect(asked).toEqual(["id_draft_htlc_claim"]);
});

test("a claim of a lock that is not there, is closed or is of the other kind is refused before it is drafted", async () => {
  const lock = (state: string, kind = "htlc") => ({ lock: { ...lockTerms, kind, state, expiry_height: 99, expiry_final: false } });
  const missing = () => { throw new ChainError("refused", "The node refused the request.", { status: 404, nodeCode: "lock_not_found" }); };
  const claim = () => htlcClaimRequest(plugin({}).platform, TNY, LOCK, "a5".repeat(32), "");
  const refuse = (route: (body: Record<string, unknown>) => unknown) => refusal(guarded(claim(), readOn(chain({ root: ROOT(1), tny: 0n }, { "/lock": route })), OWN).build(link, 9));
  expect(await refuse(missing)).toBe("This lock is not open any more: it was claimed or taken back, or it never existed. Nothing was signed.");
  expect(await refuse(() => lock("claimed"))).toMatch(/not open any more/);
  expect(await refuse(() => lock("open", "time-lock"))).toMatch(/other kind/);
  const open = plugin({ kind: "htlc-claim", operation: { asset: TNY.id, lockId: LOCK, secret: "a5".repeat(32) } });
  const fine = guarded(htlcClaimRequest(open.platform, TNY, LOCK, "a5".repeat(32), ""), readOn(chain({ root: ROOT(1), tny: 0n }, { "/lock": () => lock("open") })), OWN);
  await fine.build(link, 9);
  expect(open.asked).toEqual(["id_draft_htlc_claim"]);
  const dark = plugin({ kind: "htlc-refund", operation: { asset: TNY.id, lockId: LOCK } });
  const unavailable = guarded(htlcRefundRequest(dark.platform, TNY, LOCK, ""), readOn(chain({ root: ROOT(1), tny: 0n })), OWN);
  expect(await refusal(unavailable.build(link, 9))).toContain("Could not verify this lock.");
  expect(dark.asked).toEqual([]);
  const closed = readOn(chain({ root: ROOT(1), tny: 0n }, { "/account/locks": () => ({ locks: [] }) }));
  expect(await refusal(guarded(timeLockClaimRequest(plugin({}).platform, TNY, [LOCK], ""), closed, OWN).build(link, 9))).toMatch(/not open any more/);
});

test("the authority is accepted only by the account it was offered to, and changed only by its holder", async () => {
  const asset = (holder: string, pending: string | null) => () => ({
    asset: { currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: TNY.id } }, supply: "100", authorities: { asset: { holder, pending } } },
  });
  const run = (action: "accept" | "propose" | "cancel" | "renounce", answer: () => unknown) =>
    guarded(authorityRequest(plugin({}).platform, action, TNY, FIRST, "", okAddress), readOn(chain({ root: ROOT(1), tny: 0n }, { "/asset": answer })), OWN).build(link, 9);
  expect(await refusal(run("accept", asset(OWN, null)))).toBe("This account already holds the authority of this asset. Nothing was signed.");
  expect(await refusal(run("accept", asset(FIRST, null)))).toBe("The authority of this asset was not offered to this account. Nothing was signed.");
  expect(await refusal(run("propose", asset(FIRST, OWN)))).toBe("This account does not hold the authority of this asset. Nothing was signed.");
  expect(await refusal(run("cancel", asset(OWN, null)))).toBe("No offer of this authority is waiting. Nothing was signed.");
  expect(await refusal(run("renounce", () => ({ asset: { currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: TNY.id } }, supply: "100", authorities: "renounced" } })))).toBe("The authority of this asset was given up for good. Nothing was signed.");
  const accept = plugin({ kind: "authority-accept", operation: { asset: TNY.id, role: 0 } });
  await guarded(authorityRequest(accept.platform, "accept", TNY, "", "", okAddress), readOn(chain({ root: ROOT(1), tny: 0n }, { "/asset": asset(FIRST, OWN) })), OWN).build(link, 9);
  expect(accept.asked).toEqual(["id_draft_authority_accept"]);
});

test("a time lock that opens inside the current round is refused with the minutes to wait", () => {
  const release = { epochUnix: 1_000_000, blockTime: 8, roundSlots: 53 };
  const now = (1_000_000 + 8 * 1_000) * 1000;
  // The slot of now is 1000, in the round of slots 954 to 1006: the first slot of the next round, 1007, is the soonest,
  // as the node judges it (the last slot of the clock's round, the unlock slot after it).
  expect(soonestUnlock(release, now)).toEqual({ slot: 1_007, minutes: 1 });
  expect(soonestUnlock({ epochUnix: 1_000_000, blockTime: 8 }, now)).toBeNull();
  const make = (unlockSlot: number) => () => timeLockTransferRequest(plugin({}).platform, TNY, [{ recipient: FIRST, amount: "1", unlockSlot }], "", release, okAddress, now);
  expect(make(1_001)).toThrow("The time to open the lock is too soon. The network opens a lock only after the end of its current round: choose a time at least 1 minute from now.");
  expect(make(1_006)).toThrow(/too soon/);
  expect(make(1_007)).not.toThrow();
  expect(make(1_054)).not.toThrow();
  expect(() => timeLockTransferRequest(plugin({}).platform, TNY, [{ recipient: FIRST, amount: "1", unlockSlot: 1_054 }, { recipient: FIRST, amount: "1", unlockSlot: 1_004 }], "", release, okAddress, now)).toThrow(/time of recipient 2 to open/);
});

test("the soonest unlock follows the node's round across a whole round of clock slots, never later than the next round's first slot", () => {
  const release = { epochUnix: 1_000_000, blockTime: 8, roundSlots: 53 };
  for (let slot = 954; slot < 954 + 106; slot += 1) {
    const soonest = soonestUnlock(release, (1_000_000 + 8 * slot) * 1000)!;
    const nextRound = (Math.floor(slot / 53) + 1) * 53;
    expect(soonest.slot, `clock slot ${slot}`).toBe(nextRound);
    expect(soonest.slot).toBeGreaterThan(slot);
    expect(soonest.slot - slot).toBeLessThanOrEqual(53);
  }
});

// ---- the history of the recipient of a lock ----------------------------------------------------------------

const spent = { type: "TIME_LOCK_TRANSFER", account: { address: FIRST }, amount: { value: "-10", currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: TNY.id } } }, metadata: { lock_id: LOCK } };
const txItem = (type: string, body: Record<string, unknown>, sender = FIRST, operations: unknown[] = [spent]) => ({
  block_identifier: { index: 12, hash: "00".repeat(32) },
  timestamp: 1_767_225_696_000,
  transaction: { transaction_identifier: { hash: LOCK }, operations, metadata: { type_name: type, sender, fee: "1000", memo: "", body } },
});

test("a time lock and a hash lock are described to the account they are for, as received", () => {
  const release = { epochUnix: 1_700_000_000, blockTime: 8 };
  const debit = { type: "TIME_LOCK_TRANSFER", account: { address: FIRST }, amount: { value: "-30", currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: TNY.id } } }, metadata: { lock_id: LOCK } };
  const timeLock = describeTransaction(txItem("TIME_LOCK_TRANSFER", { asset_id: TNY.id, entries: [{ recipient: OWN, amount: "20", unlock_slot: 5_000 }, { recipient: FIRST, amount: "10", unlock_slot: 5_000 }] }, FIRST, [debit]), OWN, release)!;
  expect(timeLock.headline).toBe("Time lock received · 20 TNY (asset eeee…eeee, named by its creator)");
  expect(timeLock.direction).toBe("received");
  expect(timeLock.lines.filter(line => line.label.startsWith("To")).map(line => line.value)).toEqual([expect.stringContaining(OWN)]);
  const hash = describeTransaction(txItem("HTLC_LOCK", { asset_id: TNY.id, recipient: OWN, amount: "8", hash_lock: "bb".repeat(32), expiry_height: 900 }, FIRST, [{ ...debit, amount: { ...debit.amount, value: "-8" } }]), OWN, release)!;
  expect(hash.headline).toBe("Hash lock received · 8 TNY (asset eeee…eeee, named by its creator)");
  expect(hash.direction).toBe("received");
  // The sender still reads their own lock as before.
  expect(describeTransaction(txItem("HTLC_LOCK", { asset_id: TNY.id, recipient: OWN, amount: "8", hash_lock: "bb".repeat(32), expiry_height: 900 }, FIRST, [{ ...debit, amount: { ...debit.amount, value: "-8" } }]), FIRST, release)!.headline).toBe("Hash lock · 8 TNY (asset eeee…eeee, named by its creator)");
});

test("the open locks sent to an account are traced to the transactions that opened them, newest first and once each", async () => {
  const second = "2b".repeat(32);
  const third = "3c".repeat(32);
  const created = new Map([[LOCK, LOCK], [second, LOCK], [third, third]]);
  const locks = [LOCK, second, third].map(id => ({ lock_id: id, kind: id === third ? "htlc" : "time-lock", role: "recipient", currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: TNY.id } }, amount: "5", sender: FIRST, recipient: OWN, claimable_now: false }));
  const search = vi.fn((body: Record<string, unknown>) => {
    const id = (body["transaction_identifier"] as { hash: string }).hash;
    const item = id === third
      ? txItem("HTLC_LOCK", { asset_id: TNY.id, recipient: OWN, amount: "5", hash_lock: "bb".repeat(32), expiry_height: 900 })
      : txItem("TIME_LOCK_TRANSFER", { asset_id: TNY.id, entries: [{ recipient: OWN, amount: "5", unlock_slot: 5_000 }, { recipient: OWN, amount: "5", unlock_slot: 5_000 }] });
    return { transactions: [{ ...item, transaction: { ...item.transaction, transaction_identifier: { hash: id } } }], total_count: 1 };
  });
  const reader = chain({ root: 0n, tny: 0n }, {
    "/network/configuration": () => ({ epoch_unix: 1_700_000_000, milestone: { blockTime: 8 }, seedbed: {} }),
    "/account/locks": () => ({ locks }),
    "/lock": body => ({ lock: { lock_id: body["lock_id"], kind: "time-lock", state: "open", created: { transaction_identifier: { hash: created.get(body["lock_id"] as string) }, height: 12 } } }),
    "/search/transactions": search,
  });
  const rows = await incomingLockRowsFrom(reader, OWN);
  expect(rows.map(row => row.id)).toEqual([third, LOCK]);
  expect(rows.map(row => row.headline)).toEqual(["Hash lock received · 5 TNY (asset eeee…eeee, named by its creator)", "Time lock received · 10 TNY (asset eeee…eeee, named by its creator)"]);
  expect(search).toHaveBeenCalledTimes(2);
  expect((await incomingLockRowsFrom(reader, OWN, 1)).map(row => row.id)).toEqual([third]);
});

test("an offer requires a verified balance covering the full amount", async () => {
  const { refuseOfferShort } = await import("./requestGuards");
  const reader = chain({ root: ROOT(5), tny: 10n });
  expect(await refusal(refuseOfferShort(readOn(reader), OWN, TNY, 11n))).toBe("This account holds 10 TNY, which is less than the 11 TNY the offer gives. Nothing was signed.");
  expect(await refusal(refuseOfferShort(readOn(reader), OWN, { id: "dd".repeat(32), symbol: "NEW", decimals: 0 }, 1n))).toMatch(/holds 0 NEW/);
  expect(await refusal(refuseOfferShort(readOn(reader), OWN, { id: "0".repeat(64), symbol: "ROOT", decimals: 18 }, ROOT(6)))).toBe("This account holds 5 ROOT, which is less than the 6 ROOT the offer gives. Nothing was signed.");
  // An exact balance is sufficient.
  await refuseOfferShort(readOn(reader), OWN, TNY, 10n);
  await refuseOfferShort(readOn(reader), OWN, { id: "0".repeat(64), symbol: "ROOT", decimals: 18 }, ROOT(5));
  const unavailable = async () => { throw new ChainError("unavailable", "The network is unavailable."); };
  expect(await refusal(refuseOfferShort(unavailable, OWN, TNY, 99n))).toBe("Could not read the asset balances. Nothing was signed.");
});

const lockHash = (index: number) => index.toString(16).padStart(64, "0");
function lockHistory(total: number, opening = (index: number) => index) {
  const locks = Array.from({ length: total }, (_, index) => ({
    lock_id: lockHash(index + 1), kind: "time-lock", role: "recipient", currency: spent.amount.currency, amount: "10", sender: FIRST, recipient: OWN,
  }));
  const search = vi.fn((body: Record<string, unknown>) => {
    const item = txItem("TIME_LOCK_TRANSFER", { asset_id: TNY.id, entries: [{ recipient: OWN, amount: "10", unlock_slot: 5000 }] });
    return { transactions: [{ ...item, transaction: { ...item.transaction, transaction_identifier: body["transaction_identifier"] } }] };
  });
  const detail = vi.fn((body: Record<string, unknown>) => {
    const hash = lockHash(opening(parseInt(String(body["lock_id"]), 16)));
    return { lock: { lock_id: body["lock_id"], kind: "time-lock", state: "open", created: { transaction_identifier: { hash } } } };
  });
  const reader = chain({ root: 0n, tny: 0n }, {
    "/account/locks": body => {
      expect(body["role"]).toBe("recipient");
      const offset = Number(body["offset"]), end = offset + Number(body["limit"]);
      return { locks: locks.slice(offset, end), total_count: locks.length, next_offset: end < locks.length ? end : null };
    },
    "/lock": detail,
    "/search/transactions": search,
  });
  return { reader, search, detail, locks };
}

const listedAsset = (index: number) => ({
  currency: { symbol: "TNY", decimals: 0, metadata: { asset_id: lockHash(index + 1) } },
  supply: "1",
});

test.each([
  { count: 1, total_count: 3, next_offset: 1 },
  { count: 0, total_count: 3, next_offset: 2 },
  { count: 1, total_count: 3, next_offset: 3 },
  { count: 1, total_count: 3, next_offset: null },
  { count: 1, total_count: 3, next_offset: "2" },
  { count: 1, total_count: 4, next_offset: 2 },
  { count: 2, total_count: 3, next_offset: 3 },
])("asset and lock lists reject incomplete or inconsistent continuations %o", async ({ count, total_count, next_offset }) => {
  const locks = lockHistory(3).locks;
  const page = (offset: unknown, key: "assets" | "locks") => {
    const rows = key === "assets" ? [0, 1, 2].map(listedAsset) : locks;
    if (offset === 0) return { [key]: rows.slice(0, 1), total_count: 3, next_offset: 1 };
    expect(offset).toBe(1);
    return { [key]: rows.slice(1, 1 + count), total_count, next_offset };
  };
  const reader = chain({ root: 0n, tny: 0n }, {
    "/asset/list": body => page(body["offset"], "assets"),
    "/account/locks": body => page(body["offset"], "locks"),
  });
  await expect(readAccountLocksFrom(reader, OWN)).rejects.toMatchObject({ code: "bad-answer" });
  await expect(readCreatedAssetsFrom(reader, OWN)).rejects.toMatchObject({ code: "bad-answer" });
});

test("asset lists preserve a short page cursor and resume after the third page", async () => {
  const reader = chain({ root: 0n, tny: 0n }, {
    "/asset/list": body => {
      const offset = Number(body["offset"]);
      return { assets: [listedAsset(offset)], total_count: 4, next_offset: offset < 3 ? offset + 1 : null };
    },
  });
  const first = await readCreatedAssetsFrom(reader, OWN);
  expect(first.assets).toHaveLength(3);
  expect(first.next).toBe(3);
  const last = await readCreatedAssetsFrom(reader, OWN, first.next!);
  expect(last.assets.map(asset => asset.id)).toEqual([lockHash(4)]);
  expect(last.next).toBeNull();
  expect(last.total).toBe(4);
});

test("Activity reuses the openings of 48 locks across five blocks and drops a transfer once its last lock is claimed", async () => {
  const { reader, search, detail, locks } = lockHistory(48, index => Math.ceil(index / 16));
  const ids = async () => (await incomingLockRowsFrom(reader, OWN)).map(row => row.id);
  for (let block = 0; block < 5; block++) expect(await ids()).toEqual([3, 2, 1].map(lockHash));
  expect(detail).toHaveBeenCalledTimes(48);
  expect(search).toHaveBeenCalledTimes(3);
  locks.splice(-15);
  expect(await ids()).toEqual([3, 2, 1].map(lockHash));
  locks.pop();
  expect(await ids()).toEqual([2, 1].map(lockHash));
  expect(detail).toHaveBeenCalledTimes(48);
  expect(search).toHaveBeenCalledTimes(3);
});

test.each([
  "disabled", "legacy", "time", "hash", "incomplete", "malformed", "bad switch", "missing clock",
  "unknown", "different status", "different refusal", "later page", "interrupted", "open lock",
])("Activity checks lock support before dismissing an unsupported route (%s)", async mode => {
  const { locks, detail, search } = lockHistory(1);
  const disabled = { assets: true, time_locks: mode === "time", htlc: mode === "hash", swaps: false };
  const failure = new ChainError("refused", "Request refused", {
    status: mode === "different status" ? 503 : 404, nodeCode: mode === "different refusal" ? "missing" : "route_not_found",
  });
  let stopped = false;
  const list = vi.fn((body: Record<string, unknown>) => {
    if (mode === "open lock") return { locks, total_count: 1 };
    if (mode === "later page" && body["offset"] === 0) return { locks, total_count: 2, next_offset: 1 };
    if (mode === "interrupted") stopped = true;
    throw failure;
  });
  const reader = chain({ root: 0n, tny: 0n }, {
    "/network/configuration": () => {
      if (mode === "unknown") throw new ChainError("unavailable", "Read unavailable");
      const seedbed = mode === "incomplete" ? { time_locks: false, htlc: false }
        : mode === "malformed" ? null : mode === "bad switch" ? { ...disabled, swaps: "false" } : disabled;
      return { epoch_unix: 1_700_000_000, milestone: mode === "missing clock" ? {} : { blockTime: 8 },
        ...(mode === "legacy" ? {} : { seedbed }) };
    },
    "/account/locks": list, "/lock": detail, "/search/transactions": search,
  });
  const rows = incomingLockRowsFrom(reader, OWN, 10, "ROOT", reader, () => stopped);
  if (mode === "disabled" || mode === "legacy") await expect(rows).resolves.toEqual([]);
  else if (mode === "interrupted") await expect(rows).rejects.toMatchObject({ name: "AbortError" });
  else if (mode === "open lock") await expect(rows).resolves.toHaveLength(1);
  else await expect(rows).rejects.toBe(failure);
  expect(list).toHaveBeenCalledTimes(mode === "later page" ? 2 : 1);
});

test.each([300, 301, 305, 420])("Activity starts with the ten newest of %i incoming locks", async total => {
  const { reader } = lockHistory(total);
  const rows = await incomingLockRowsFrom(reader, OWN);
  expect(rows.map(row => row.id)).toEqual(Array.from({ length: 10 }, (_, index) => lockHash(total - index)));
});

test("a transfer spanning lock pages counts once and Activity keeps looking back for distinct transfers", async () => {
  // The last 301 locks share an opening. The previous transfer is outside the newest 300.
  const { reader, search } = lockHistory(620, index => Math.min(index, 320));
  const rows = await incomingLockRowsFrom(reader, OWN, 3);
  expect(rows.map(row => row.id)).toEqual([320, 319, 318].map(lockHash));
  expect(search).toHaveBeenCalledTimes(3);
});

test("two locks on opposite sides of a 100-lock boundary have one Activity row", async () => {
  const { reader, search } = lockHistory(305, index => index === 301 ? 300 : index);
  const rows = await incomingLockRowsFrom(reader, OWN);
  expect(rows.map(row => row.id)).toEqual([305, 304, 303, 302, 300, 299, 298, 297, 296, 295].map(lockHash));
  expect(search).toHaveBeenCalledTimes(10);
});

test.each([
  { count: 1, total_count: 4, next_offset: null },
  { count: 1, total_count: 4, next_offset: 2 },
  { count: 1, total_count: 1, next_offset: 1 },
  { count: 0, total_count: 1, next_offset: 0 },
  { count: 101, total_count: 101, next_offset: null },
])("Activity rejects inconsistent lock pages before following their totals %o", async ({ count, total_count, next_offset }) => {
  const { locks } = lockHistory(count);
  const list = vi.fn(() => ({ locks: locks.map(lock => ({ ...lock, sender: OWN })), total_count, next_offset }));
  const reader = chain({ root: 0n, tny: 0n }, { "/account/locks": list });
  await expect(incomingLockRowsFrom(reader, OWN)).rejects.toMatchObject({ code: "bad-answer" });
  expect(list).toHaveBeenCalledTimes(1);
});

test("Activity stops a long lock search without presenting a partial result", async () => {
  const { locks, detail, search } = lockHistory(63);
  // One lock per page. Only the newest lock contributes a row.
  const list = vi.fn((body: Record<string, unknown>) => {
    const offset = Number(body["offset"]);
    const last = offset === locks.length - 1;
    return { locks: [last ? locks[offset] : { ...locks[offset], sender: OWN }], total_count: locks.length, next_offset: last ? null : offset + 1 };
  });
  const reader = chain({ root: 0n, tny: 0n }, { "/account/locks": list, "/lock": detail, "/search/transactions": search });
  await expect(incomingLockRowsFrom(reader, OWN)).rejects.toMatchObject({ code: "unavailable" });
  expect(list).toHaveBeenCalledTimes(60);
  expect(search).toHaveBeenCalledTimes(1);
});

test("Activity stops incoming lock reads between pages and before looking up a transaction", async () => {
  const { locks, detail, search } = lockHistory(1);
  let stopped = false;
  const list = vi.fn(() => { stopped = true; return { locks, total_count: 2, next_offset: 1 }; });
  const paged = chain({ root: 0n, tny: 0n }, { "/account/locks": list });
  await expect(incomingLockRowsFrom(paged, OWN, 10, "ROOT", paged, () => stopped)).rejects.toMatchObject({ name: "AbortError" });
  expect(list).toHaveBeenCalledTimes(1);

  stopped = false;
  const reader = chain({ root: 0n, tny: 0n }, {
    "/account/locks": () => ({ locks }),
    "/lock": body => { stopped = true; return detail(body); },
    "/search/transactions": search,
  });
  await expect(incomingLockRowsFrom(reader, OWN, 10, "ROOT", reader, () => stopped)).rejects.toMatchObject({ name: "AbortError" });
  expect(search).not.toHaveBeenCalled();
});

test("readAssetExits verifies memo hex bytes against memo text, asset_id, and migrated_out consistency", async () => {
  const answer = (over: Record<string, unknown> = {}) => ({
    asset_id: TNY.id,
    migrated_out: "40",
    total_count: 1,
    next_offset: null,
    exits: [{
      transaction_identifier: { hash: LOCK },
      height: 2,
      sender: OWN,
      amount: "40",
      memo: { text: "é\n", hex: "c3a90a" },
    }],
    ...over,
  });
  const ok = await readAssetExits(chain({ root: 0n, tny: 0n }, { "/asset/exits": () => answer() }), TNY.id);
  expect(ok.migratedOut).toBe(40n);
  expect(ok.exits).toEqual([{ id: LOCK, height: 2, sender: OWN, amount: 40n, destination: "é\n" }]);

  for (const invalid of [
    answer({ exits: [{ transaction_identifier: { hash: LOCK }, height: 2, sender: OWN, amount: "40", memo: { text: "attacker", hex: "76696374696d" } }] }),
    answer({ exits: [{ transaction_identifier: { hash: LOCK }, height: 2, sender: OWN, amount: "40", memo: { text: "ab" } }] }),
    answer({ exits: [{ transaction_identifier: { hash: LOCK }, height: 2, sender: OWN, amount: "40", memo: { text: "é", hex: "C3A9" } }] }),
    answer({ asset_id: "ff".repeat(32) }),
    answer({ migrated_out: "99" }),
    answer({ total_count: 2, next_offset: null }),
  ]) {
    await expect(readAssetExits(chain({ root: 0n, tny: 0n }, { "/asset/exits": () => invalid }), TNY.id)).rejects.toMatchObject({ code: "bad-answer" });
  }
});
