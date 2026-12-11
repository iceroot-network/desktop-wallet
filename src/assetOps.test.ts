import { expect, test } from "vitest";
import {
  ROOT_REF, assetCreateRequest, assetExitRequest, assetMetadataRequest, authorityRequest, burnAssetRequest, htlcClaimRequest, htlcLockRequest, htlcRefundRequest,
  CLAIM_MAX, keyRotateRequest, metadataProblem, offerExpiryProblem, multisigRequest, parseOfferSummary, positiveUnits, secondKeyRequest, swapTakerRequest, timeLockClaimRequest, timeLockTransferRequest,
  type AssetRef,
} from "./assetOps";
import { ChainError, type HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { readAccountRecord, readRelease, slotAt, slotTime } from "./chainReads";
import { describeTransaction, typeLabel } from "./activityDetail";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import type { DraftRequest } from "./shared/wallet-ops/transferSession";

const OWN = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
const FIRST = "tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de";
const GLD: AssetRef = { id: "ee".repeat(32), symbol: "GLD", decimals: 2 };
const LOCK = "1a".repeat(32);
const okAddress = (text: string) => (text.trim().startsWith("tice1") ? null : "That address is not valid.");

// A plugin that answers a draft command with a preview it was told to write.
function plugin(preview: Record<string, unknown>, extras: Record<string, unknown> = {}) {
  const asked: { name: string; args: Record<string, unknown> }[] = [];
  const platform: WalletPlatform = {
    lockSettled: async () => undefined,
    command: async <T>(name: string, args: Record<string, unknown>) => {
      asked.push({ name, args });
      return { draft: 7, preview: JSON.stringify({ id: "ab".repeat(32), sender: OWN, nonce: "1", fee: "1", feeFloor: "1", memo: args["memo"] ?? "", ...preview }), ...extras } as T;
    },
  };
  return { platform, asked };
}
const link = { link: 5 } as never;
async function review(request: DraftRequest, previewKind?: string) {
  const made = await request.build(link, 9);
  return request.check(previewKind ? { ...made.preview, kind: previewKind } : made.preview, made);
}

test("amounts are exact in the decimals of the asset and never zero", () => {
  expect(positiveUnits("12.5", GLD)).toBe("1250");
  expect(() => positiveUnits("0", GLD)).toThrow(/more than zero/);
  expect(() => positiveUnits("1.005", GLD)).toThrow(/2 decimal places/);
  expect(positiveUnits("1", ROOT_REF)).toBe("1000000000000000000");
});

test("a burn asks the plugin for the units and accepts only the preview that shows them", async () => {
  const good = plugin({ kind: "burn", operation: { asset: GLD.id, amount: "1250" } });
  const shown = await review(burnAssetRequest(good.platform, GLD, "12.5", "shrink"));
  expect(good.asked[0]).toMatchObject({ name: "id_draft_burn_asset", args: { asset: GLD.id, amount: "1250", link: 5, key: 9, memo: "shrink" } });
  expect(shown.title).toBe("Burn GLD");
  expect(JSON.stringify(shown.rows)).toContain("1250 base units");
  for (const operation of [{ asset: GLD.id, amount: "1251" }, { asset: "ff".repeat(32), amount: "1250" }]) {
    await expect(review(burnAssetRequest(plugin({ kind: "burn", operation }).platform, GLD, "12.5", ""))).rejects.toThrow(/different transaction details/);
  }
  await expect(review(burnAssetRequest(good.platform, GLD, "12.5", ""), "transfer")).rejects.toThrow(/different transaction details/);
  expect(() => burnAssetRequest(good.platform, ROOT_REF, "1", "")).toThrow(/Burn screen/);
});

test("an exit needs a destination, never takes ROOT, and shows the destination as the memo", async () => {
  const { platform } = plugin({ kind: "asset-exit", operation: { asset: GLD.id, amount: "500" } });
  expect(() => assetExitRequest(platform, GLD, "5", "  ")).toThrow(/Enter where the asset goes/);
  expect(() => assetExitRequest(platform, ROOT_REF, "5", "x")).toThrow(/ROOT cannot leave/);
  const shown = await review(assetExitRequest(platform, GLD, "5", "0xdead on elsewhere"));
  expect(JSON.stringify(shown.rows)).toContain("0xdead on elsewhere");
});

test("an asset is made from what was typed and refused when the preview differs", async () => {
  const form = { name: "Silver", symbol: "SLV", decimals: "2", supply: "1000", metadataUri: "https://example.org/s.json", metadataHash: "ab".repeat(32), distribution: [{ recipient: FIRST, amount: "250.5" }] };
  const operation = { name: "Silver", symbol: "SLV", decimals: 2, supply: "100000", metadata: { uri: form.metadataUri, contentHash: form.metadataHash }, distribution: [{ address: FIRST, amount: "25050" }], creatorRemainder: "74950" };
  const { platform, asked } = plugin({ kind: "asset-create", operation }, { createdAsset: "cc".repeat(32) });
  const shown = await review(assetCreateRequest(platform, form as never, "", okAddress));
  expect(JSON.parse(asked.find(call => call.name === "id_draft_asset_create")!.args["spec"] as string)).toMatchObject({ name: "Silver", symbol: "SLV", decimals: 2, supply: "100000" });
  expect(shown.title).toContain("SLV");
  expect(() => assetCreateRequest(platform, { ...form, distribution: [{ recipient: FIRST, amount: "1000.01" }] } as never, "", okAddress)).toThrow(/more than the supply/);
  expect(() => assetCreateRequest(platform, { ...form, symbol: "" } as never, "", okAddress)).toThrow();
});

test("two recipients entered in either order review the same pairs, in the order the transaction holds them, and a changed amount still refuses", async () => {
  const SECOND = "tice1t570a4fs7epum2rqszxp76xtpuza7s6xsv433rgyt787mg7qw5aspxxkr5";
  const form = (recipients: { recipient: string; amount: string }[]) => ({ name: "Silver", symbol: "SLV", decimals: "2", supply: "1000", metadataUri: "", metadataHash: "", distribution: recipients });
  // The SDK sorts the distribution by the recipients' address bytes: FIRST before SECOND here, however they were typed.
  const operation = (second: string) => ({ name: "Silver", symbol: "SLV", decimals: 2, supply: "100000", metadata: null, distribution: [{ address: FIRST, amount: "1000" }, { address: SECOND, amount: second }], creatorRemainder: String(100000 - 1000 - Number(second)) });
  for (const typed of [[{ recipient: FIRST, amount: "10" }, { recipient: SECOND, amount: "20" }], [{ recipient: SECOND, amount: "20" }, { recipient: FIRST, amount: "10" }]]) {
    const { platform } = plugin({ kind: "asset-create", operation: operation("2000") }, { createdAsset: "cc".repeat(32) });
    const shown = await review(assetCreateRequest(platform, form(typed) as never, "", okAddress));
    const given = shown.rows.filter(row => row.label.startsWith("Given to"));
    expect(given.map(row => row.value)).toEqual([FIRST, SECOND]);
    expect(given.map(row => row.note?.split(" ")[0])).toEqual(["10", "20"]);
    expect(shown.rows.find(row => row.label === "You keep")?.value).toBe("970 SLV");
  }
  // A recipient or an amount that is not what was typed still refuses.
  const swapped = plugin({ kind: "asset-create", operation: operation("2500") }, { createdAsset: "cc".repeat(32) });
  await expect(review(assetCreateRequest(swapped.platform, form([{ recipient: SECOND, amount: "20" }, { recipient: FIRST, amount: "10" }]) as never, "", okAddress))).rejects.toThrow();
  // The same recipient twice cannot be in a distribution list.
  expect(() => assetCreateRequest(plugin({}).platform, form([{ recipient: FIRST, amount: "1" }, { recipient: ` ${FIRST} `, amount: "2" }]) as never, "", okAddress)).toThrow(/once/);
});

test("a document address is https or ipfs, visible ASCII, and up to 256 bytes, as the protocol takes it", () => {
  const hash = "ab".repeat(32);
  const long = (length: number) => `https://example.org/${"a".repeat(length - "https://example.org/".length)}`;
  expect(metadataProblem(long(200), hash)).toBeNull();
  expect(metadataProblem(long(256), hash)).toBeNull();
  expect(metadataProblem(long(257), hash)).toMatch(/at most 256/);
  expect(metadataProblem("ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi", hash)).toBeNull();
  for (const bad of ["ftp://example.org/a", "http://example.org/a", "javascript://x", "https://", "https://exa mple.org", "https://example.org/é"]) expect(metadataProblem(bad, hash), bad).toMatch(/https:\/\/ or ipfs:\/\//);
});

test("the document of an asset needs both an address and a hash or neither", () => {
  expect(metadataProblem("", "")).toBeNull();
  expect(metadataProblem("https://example.org/a.json", "ab".repeat(32))).toBeNull();
  expect(metadataProblem("https://example.org/a.json", "")).not.toBeNull();
  expect(metadataProblem("", "ab".repeat(32))).not.toBeNull();
  expect(metadataProblem("https://example.org/a.json", "zz")).not.toBeNull();
  const { platform } = plugin({ kind: "asset-metadata-update", operation: { asset: GLD.id, metadata: { uri: "https://example.org/a.json", contentHash: "ab".repeat(32) } } });
  expect(assetMetadataRequest(platform, GLD, "https://example.org/a.json", "ab".repeat(32), false, "").memo).toBe("");
});

test("the four authority steps are four different transactions", async () => {
  for (const action of ["propose", "accept", "cancel", "renounce"] as const) {
    const { platform, asked } = plugin({ kind: `authority-${action}`, operation: { asset: GLD.id, role: 0, ...(action === "propose" ? { holder: FIRST } : {}) } });
    const shown = await review(authorityRequest(platform, action, GLD, FIRST, "", okAddress));
    expect(asked[0]!.name).toBe(`id_draft_authority_${action}`);
    expect(shown.title).toContain("GLD");
  }
  expect(() => authorityRequest(plugin({}).platform, "propose", GLD, "nonsense", "", okAddress)).toThrow();
});

test("time locks count their slots from the epoch and refuse a past or empty entry", async () => {
  const release = { epochUnix: 1_000, blockTime: 8 };
  expect(slotAt(1_080, release)).toBe(10);
  expect(slotAt(1_081, release)).toBe(11);
  expect(slotTime(11, release)).toBe(1_088);
  expect(() => timeLockTransferRequest(plugin({}).platform, GLD, [], "", release, okAddress)).toThrow(/at least one recipient/);
  expect(() => timeLockTransferRequest(plugin({}).platform, GLD, [{ recipient: FIRST, amount: "1", unlockSlot: 0 }], "", release, okAddress)).toThrow(/future/);
  const wire = [{ address: FIRST, amount: "100", unlockSlot: 99 }];
  const { platform } = plugin({ kind: "time-lock-transfer", operation: { asset: GLD.id, entries: wire } }, { escrowIds: [LOCK] });
  const shown = await review(timeLockTransferRequest(platform, GLD, [{ recipient: FIRST, amount: "1", unlockSlot: 99 }], "", release, okAddress));
  expect(shown.title).toMatch(/Lock/);
});

test("a claim takes up to 256 locks and refuses 257 before anything is drafted", () => {
  const { platform, asked } = plugin({});
  const ids = (count: number) => Array.from({ length: count }, (_, index) => index.toString(16).padStart(64, "0"));
  expect(() => timeLockClaimRequest(platform, GLD, ids(CLAIM_MAX), "")).not.toThrow();
  expect(() => timeLockClaimRequest(platform, GLD, ids(CLAIM_MAX + 1), "")).toThrow(/at most 256 locks/);
  expect(asked).toEqual([]);
});

test("claims name each lock once, by a 64 digit id", () => {
  const { platform } = plugin({});
  expect(() => timeLockClaimRequest(platform, GLD, [], "")).toThrow(/at least one lock/);
  expect(() => timeLockClaimRequest(platform, GLD, [LOCK, LOCK], "")).toThrow(/once/);
  expect(() => timeLockClaimRequest(platform, GLD, ["nope"], "")).toThrow(/64 digits/);
  expect(() => htlcClaimRequest(platform, GLD, LOCK, "short", "")).toThrow(/secret is 64 digits/);
  expect(() => htlcRefundRequest(platform, GLD, "x", "")).toThrow(/64 digits/);
});

test("a hash lock is checked against the hash, the amount and the expiry the holder typed", async () => {
  const operation = { asset: GLD.id, recipient: FIRST, amount: "200", hashLock: "bb".repeat(32), expiryHeight: 500 };
  const good = plugin({ kind: "htlc-lock", operation }, { escrowIds: [LOCK] });
  const shown = await review(htlcLockRequest(good.platform, GLD, FIRST, "2", "bb".repeat(32), 500, "", okAddress));
  expect(shown.title).toMatch(/hash/i);
  const wrong = plugin({ kind: "htlc-lock", operation: { ...operation, expiryHeight: 501 } }, { escrowIds: [LOCK] });
  await expect(review(htlcLockRequest(wrong.platform, GLD, FIRST, "2", "bb".repeat(32), 500, "", okAddress))).rejects.toThrow(/different transaction details/);
  expect(() => htlcLockRequest(good.platform, GLD, FIRST, "2", "nope", 500, "", okAddress)).toThrow(/64 digits/);
  expect(() => htlcLockRequest(good.platform, GLD, FIRST, "2", "bb".repeat(32), 0, "", okAddress)).toThrow(/expiry/);
  const claim = plugin({ kind: "htlc-claim", operation: { asset: GLD.id, lockId: LOCK, secret: "a5".repeat(32) } });
  expect(JSON.stringify((await review(htlcClaimRequest(claim.platform, GLD, LOCK, "a5".repeat(32), ""))).rows)).toMatch(/read it/);
  const refund = plugin({ kind: "htlc-refund", operation: { asset: GLD.id, lockId: LOCK } });
  await review(htlcRefundRequest(refund.platform, GLD, LOCK, ""));
});

test("an offer file is read by shape and anything else is refused", () => {
  const offer = { id: "dc".repeat(32), maker: FIRST, give: { asset: GLD.id, amount: "500" }, want: { asset: ROOT_REF.id, amount: "1" }, expiryHeight: 99, makerNonce: "3" };
  expect(parseOfferSummary(JSON.stringify(offer))).toMatchObject({ maker: FIRST, expiryHeight: 99, signers: [], carriedKey: false });
  for (const text of ["", "[]", "{", JSON.stringify({ ...offer, give: { asset: "x", amount: "1" } }), JSON.stringify({ ...offer, want: { asset: GLD.id, amount: "-1" } }), JSON.stringify({ ...offer, expiryHeight: "9" })]) {
    expect(() => parseOfferSummary(text)).toThrow(/could not be read/);
  }
});

test("taking a swap shows what is given and got in the names of the assets", async () => {
  const offerFile = JSON.stringify({ id: "dc".repeat(32), maker: FIRST, give: { asset: GLD.id, amount: "500" }, want: { asset: ROOT_REF.id, amount: "1000000000000000000" }, expiryHeight: 99, makerNonce: "3" });
  const offer = parseOfferSummary(offerFile);
  const { platform, asked } = plugin({ kind: "swap", operation: { offer: { id: offer.id, maker: FIRST, give: offer.give, want: offer.want, expiryHeight: 99, makerNonce: "3" } } });
  const shown = await review(swapTakerRequest(platform, offerFile, offer, { [GLD.id]: GLD }, ""));
  expect(asked.map(call => call.name)).toContain("id_check_offer_expiry");
  expect(asked.find(call => call.name === "id_draft_swap")!.args["offerFile"]).toBe(offerFile);
  expect(JSON.stringify(shown.rows)).toContain("5 GLD");
  expect(JSON.stringify(shown.rows)).toContain("1 ROOT");
});

test("key operations take other wallets' keys, show their key ids, and need two to five different members", async () => {
  const holder = { name: "Wallet 2", address: FIRST };
  const second = plugin({ kind: "second-key-register", operation: { keyId: "8e".repeat(32), scheme: 2 } });
  expect(secondKeyRequest(second.platform, 12, holder, "").memo).toBe("");
  const rotate = plugin({ kind: "key-rotate", operation: { target: "second", keyId: "9d".repeat(32), scheme: 2 } });
  expect(keyRotateRequest(rotate.platform, "second", 12, holder, "").memo).toBe("");
  const members = [{ ...holder, publicKey: "7f".repeat(32) }, { name: "Wallet 3", address: OWN, publicKey: "8e".repeat(32) }];
  const multi = plugin({ kind: "multisig-register", operation: { threshold: 2, memberCount: 2, members: ["7f".repeat(32), "8e".repeat(32)] } });
  expect(JSON.stringify((await review(multisigRequest(multi.platform, 2, members, ""))).rows)).toContain("can never be moved");
  expect(() => multisigRequest(multi.platform, 2, [members[0]!, { ...members[1]!, publicKey: members[0]!.publicKey }], "")).toThrow(/different key/);
  expect(() => multisigRequest(multi.platform, 3, members, "")).toThrow();
  expect(() => multisigRequest(multi.platform, 1, members.slice(0, 1), "")).toThrow();
});

// ---- the reads ----------------------------------------------------------------------------------------

function reader(answers: Record<string, unknown>): HeartwoodReader {
  return {
    networkName: "devnet", target: { relay: "http://relay", indexer: "http://indexer" }, configuration: async () => undefined,
    post: async (_base: string, route: string) => { if (!(route in answers)) throw new ChainError("unavailable", "no"); return answers[route]; },
  } as unknown as HeartwoodReader;
}

test("the release facts come from the network configuration and default to off", async () => {
  const on = await readRelease(reader({ "/network/configuration": { seedbed: { assets: true, time_locks: true, htlc: true, swaps: true }, epoch_unix: 1_700_000_000, milestone: { blockTime: 8, "timeLocks.minEntryWholeUnits": "5", "htlc.minLockBlocks": 100, "burn.minimumAmount": "1000" } } }));
  expect(on).toMatchObject({ assets: true, timeLocks: true, htlc: true, swaps: true, epochUnix: 1_700_000_000, blockTime: 8, minEntryWholeUnits: 5n, minLockBlocks: 100, burnMinimum: 1000n });
  const off = await readRelease(reader({ "/network/configuration": { epoch_unix: 1 } }));
  expect(off).toMatchObject({ assets: false, timeLocks: false, htlc: false, swaps: false, minEntryWholeUnits: null, minLockBlocks: null, blockTime: 8 });
  await expect(readRelease(reader({ "/network/configuration": { seedbed: {} } }))).rejects.toThrow();
});

test("the account record names how the account signs and refuses another address", async () => {
  const details = { address: OWN, nonce: "4", mempool_nonce: "4", block_identifier: { index: 20, hash: "cc".repeat(32) }, authentication: { state: "key_and_second", key_id: "ab".repeat(32), second_key_id: "8e".repeat(32) } };
  const record = await readAccountRecord(reader({ "/account/details": details }), OWN);
  expect(record.authentication).toMatchObject({ state: "key_and_second", keyId: "ab".repeat(32), secondKeyId: "8e".repeat(32) });
  expect(JSON.parse(record.signerJson).address).toBe(OWN);
  await expect(readAccountRecord(reader({ "/account/details": details }), FIRST)).rejects.toThrow();
  await expect(readAccountRecord(reader({ "/account/details": { ...details, authentication: { state: "other" } } }), OWN)).rejects.toThrow();
});

// ---- the history --------------------------------------------------------------------------------------

const item = (type: string, body: unknown, operations: unknown[] = [], sender = OWN) => ({
  block_identifier: { index: 12, hash: "cc".repeat(32) },
  transaction: { transaction_identifier: { hash: "dd".repeat(32) }, operations, metadata: { type_name: type, sender, fee: "40375000000000000", memo: "", body, finalized: true } },
});

test("every kind of transaction has a label and a readable headline", () => {
  const cases: [string, unknown, string][] = [
    ["BURN", { asset_id: GLD.id, amount: "300" }, "Burned"],
    ["ASSET_CREATE", { name: "Silver", symbol: "SLV", decimals: 2, supply: "100", metadata: null, distribution: [] }, "Asset created · SLV"],
    ["ASSET_METADATA_UPDATE", { asset_id: GLD.id, metadata: { uri: "https://example.org/a.json" } }, "Asset metadata changed"],
    ["AUTHORITY_PROPOSE", { asset_id: GLD.id, role: 0, holder: FIRST }, "Asset authority offered"],
    ["AUTHORITY_ACCEPT", { asset_id: GLD.id, role: 0 }, "Asset authority accepted"],
    ["AUTHORITY_CANCEL", { asset_id: GLD.id, role: 0 }, "Asset authority offer withdrawn"],
    ["AUTHORITY_RENOUNCE", { asset_id: GLD.id, role: 0 }, "Asset authority renounced"],
    ["ASSET_EXIT", { asset_id: GLD.id, amount: "500" }, "Asset exit"],
    ["TIME_LOCK_TRANSFER", { asset_id: GLD.id, entries: [{ recipient: FIRST, amount: "7", unlock_slot: 10 }] }, "Time-locked"],
    ["TIME_LOCK_CLAIM", { asset_id: GLD.id, lock_ids: [LOCK] }, "Time lock claimed"],
    ["HTLC_LOCK", { asset_id: GLD.id, recipient: FIRST, amount: "8", hash_lock: "bb".repeat(32), expiry_height: 900 }, "Hash lock"],
    ["HTLC_CLAIM", { asset_id: GLD.id, lock_id: LOCK, secret: "a5".repeat(32) }, "Hash lock claimed"],
    ["HTLC_REFUND", { asset_id: GLD.id, lock_id: LOCK }, "Hash lock refunded"],
    ["SWAP", { maker: FIRST, give_asset: GLD.id, give_amount: "5", want_asset: ROOT_REF.id, want_amount: "1", expiry_height: 9, maker_nonce: "3", offer_id: "dc".repeat(32) }, "Swap"],
    ["SECOND_KEY_REGISTER", { scheme: 2, key_id: "8e".repeat(32) }, "Second key registered"],
    ["KEY_ROTATE", { target: "second", scheme: 2, key_id: "9d".repeat(32) }, "Second key replaced"],
    ["MULTISIG_REGISTER", { threshold: 2, members: [{ scheme: 2, key_id: "7f".repeat(32) }, { scheme: 2, key_id: "8e".repeat(32) }] }, "Multisig registered · 2 of 2"],
  ];
  for (const [type, body, headline] of cases) {
    const row = describeTransaction(item(type, body), OWN, { epochUnix: 1_700_000_000, blockTime: 8 });
    expect(row, type).not.toBeNull();
    expect(row!.headline, type).toContain(headline);
    expect(row!.headline, type).not.toMatch(/undefined|\[object/);
    expect(typeLabel(type), type).not.toBe("");
    for (const line of row!.lines) expect(`${line.label}${line.value}`, type).not.toMatch(/undefined|\[object|NaN/);
  }
});

test("the members of a registered multisig are numbered from 1, as the Account keys page numbers them", () => {
  const row = describeTransaction(item("MULTISIG_REGISTER", { threshold: 2, members: [{ scheme: 2, key_id: "7f".repeat(32) }, { scheme: 2, key_id: "8e".repeat(32) }] }), OWN)!;
  expect(row.lines.map(line => line.label)).toEqual(expect.arrayContaining(["Member 1", "Member 2"]));
  expect(row.lines.map(line => line.label)).not.toContain("Member 0");
});

test("a transaction that is not understood is still listed with its type and never as nothing", () => {
  const row = describeTransaction(item("SOMETHING_NEW", {}), OWN);
  expect(row).not.toBeNull();
  expect(row!.headline).toContain("Something New");
});

test("an offer can only be open past the next block: a past block, the tip and tip + 1 are refused, tip + 2 is not", () => {
  const tip = 120n;
  for (const expiry of ["5", "120", "121"]) expect(offerExpiryProblem(expiry, tip), expiry).toMatch(/block 122 or later/);
  expect(offerExpiryProblem("122", tip)).toBeNull();
  expect(offerExpiryProblem("9999", tip)).toBeNull();
  expect(offerExpiryProblem("0", tip)).toMatch(/Enter the block/);
  expect(offerExpiryProblem("12x", tip)).toMatch(/Enter the block/);
  // Without a known tip only the form of the number is checked.
  expect(offerExpiryProblem("3", undefined)).toBeNull();
});

test("the opening time of a lock follows the chosen display calendar and always says UTC", async () => {
  const { unlockText } = await import("./activityDetail");
  const release = { epochUnix: 0, blockTime: 10 };
  // 2026-12-11 15:00 UTC; in IFC that day is Dec-09 (day 345 of the year; December starts on day 337).
  const slot = Date.UTC(2026, 11, 11, 15, 0) / 1000 / 10;
  expect(unlockText(slot, release, "iso")).toBe("2026-12-11 15:00 UTC");
  expect(unlockText(slot, release, "ifc")).toBe("2026-Dec-09 15:00 UTC");
  expect(unlockText(slot, undefined, "ifc")).toBe(`slot ${slot}`);
  expect(unlockText("x", release, "ifc")).toBe("?");
});
