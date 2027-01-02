import { expect, test } from "vitest";
import { PqError } from "./shared/wallet-ops/errors";
import {
  ROOT_REF, assetCreateRequest, assetExitRequest, assetMetadataRequest, authorityRequest, burnAssetRequest, htlcClaimRequest, htlcLockRequest, htlcRefundRequest,
  CLAIM_MAX, keyRotateRequest, METADATA_UNCHANGED, metadataProblem, metadataUnchangedProblem, offerExpiryProblem, multisigRequest, parseOfferSummary, positiveUnits, secondKeyRequest, swapTakerRequest, timeLockClaimRequest, timeLockTransferRequest, validatorUpdateRequest,
  type AssetRef,
} from "./assetOps";
import { ChainError, type HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { readAccountRecord, readLock, readRelease, slotAt, slotTime } from "./chainReads";
import { describeTransaction, typeLabel, unlockText } from "./activityDetail";
import { readHistoryEntry } from "./heartwood";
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

const assetFields = { name: "Silver", symbol: "SLV", decimals: "2", supply: "1", metadataUri: "", metadataHash: "", distribution: [] };

test.each([
  ["bad-address", "1", "That address is not valid."],
  [FIRST, "1.234", "Enter an amount with up to 2 decimal places."],
  [FIRST, "0", "The amount must be more than zero."],
  [FIRST, "9".repeat(40), "The amount is too large."],
])("distribution errors preserve the visible row after a blank entry (%#)", (recipient, amount, message) => {
  const { platform, asked } = plugin({});
  const distribution = [{ recipient: " ", amount: "" }, { recipient, amount }];
  expect(() => assetCreateRequest(platform, { ...assetFields, distribution }, "", okAddress))
    .toThrow("Recipient 2: " + message);
  expect(asked).toHaveLength(0);
});

test.each(["", " ", "gold", "GO-LD", "G\u00d6LD", "A B", " GOLD", "GOLD ", "ABCDEFGHIJKLM"])("asset creation rejects symbol %j before drafting", symbol => {
  const { platform, asked } = plugin({});
  expect(() => assetCreateRequest(platform, { ...assetFields, symbol }, "", okAddress)).toThrow(/1 to 12.*A-Z.*0-9/);
  expect(asked).toHaveLength(0);
});

test.each(["", "   ", "A".repeat(33), "\u00e9".repeat(17), "\u00e9".repeat(16) + "A"])("asset creation rejects an invalid UTF-8 byte count for %j", name => {
  const { platform, asked } = plugin({});
  expect(() => assetCreateRequest(platform, { ...assetFields, name }, "", okAddress)).toThrow(/1 to 32 UTF-8 bytes/);
  expect(asked).toHaveLength(0);
});

test.each([["A", "0"], ["A".repeat(32), "A0123456789Z"], ["\u00e9".repeat(16), "GOLD9"]])("asset creation preserves valid fields %s and %s", async (name, symbol) => {
  const operation = { name, symbol, decimals: 2, supply: "100", metadata: null, distribution: [], creatorRemainder: "100" };
  const { platform, asked } = plugin({ kind: "asset-create", operation }, { createdAsset: "cc".repeat(32) });
  const shown = await review(assetCreateRequest(platform, { ...assetFields, name, symbol }, "", okAddress));
  expect(JSON.parse(asked.find(call => call.name === "id_draft_asset_create")!.args["spec"] as string)).toMatchObject({ name, symbol });
  expect(shown.title).toContain(symbol);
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
  const SECOND = OWN;
  const form = (recipients: { recipient: string; amount: string }[]) => ({ name: "Silver", symbol: "SLV", decimals: "2", supply: "1000", metadataUri: "", metadataHash: "", distribution: recipients });
  // The SDK sorts the distribution by the recipients' address bytes: FIRST before SECOND here, however they were typed.
  const operation = (second: string) => ({ name: "Silver", symbol: "SLV", decimals: 2, supply: "100000", metadata: null, distribution: [{ address: FIRST, amount: "1000" }, { address: SECOND, amount: second }], creatorRemainder: String(100000 - 1000 - Number(second)) });
  for (const typed of [[{ recipient: FIRST, amount: "10" }, { recipient: SECOND, amount: "20" }], [{ recipient: SECOND, amount: "20" }, { recipient: FIRST, amount: "10" }]]) {
    const { platform } = plugin({ kind: "asset-create", operation: operation("2000") }, { createdAsset: "cc".repeat(32) });
    const shown = await review(assetCreateRequest(platform, form(typed) as never, "", okAddress));
    const given = shown.rows.filter(row => row.label.startsWith("Given to"));
    expect(given.map(row => row.value)).toEqual([FIRST, SECOND]);
    expect(given.map(row => row.note?.split(" ")[0])).toEqual(["10", "20"]);
    expect(shown.rows.find(row => row.label === "Remainder to this wallet")?.value).toBe("970 SLV");
  }
  // A recipient or an amount that is not what was typed still refuses.
  const swapped = plugin({ kind: "asset-create", operation: operation("2500") }, { createdAsset: "cc".repeat(32) });
  await expect(review(assetCreateRequest(swapped.platform, form([{ recipient: SECOND, amount: "20" }, { recipient: FIRST, amount: "10" }]) as never, "", okAddress))).rejects.toThrow();
  // The same recipient twice cannot be in a distribution list.
  expect(() => assetCreateRequest(plugin({}).platform, form([{ recipient: FIRST, amount: "1" }, { recipient: ` ${FIRST} `, amount: "2" }]) as never, "", okAddress)).toThrow(/once/);
});

test("initial distribution supports 65 and 256 recipients and refuses 257 before drafting", async () => {
  const addr = (index: number) => `tice1recipient${String(index).padStart(4, "0")}`;
  for (const count of [65, 256]) {
    const distribution = Array.from({ length: count }, (_, index) => ({ recipient: addr(index), amount: "1" }));
    const wire = distribution.map(entry => ({ address: entry.recipient, amount: "100" }));
    const supply = 1000;
    const remainder = String((supply - count) * 100);
    const { platform, asked } = plugin(
      { kind: "asset-create", operation: { name: "Wide", symbol: "WIDE", decimals: 2, supply: String(supply * 100), metadata: null, distribution: wire, creatorRemainder: remainder } },
      { createdAsset: "dd".repeat(32) },
    );
    const shown = await review(assetCreateRequest(platform, { name: "Wide", symbol: "WIDE", decimals: "2", supply: String(supply), metadataUri: "", metadataHash: "", distribution }, "", okAddress));
    const spec = JSON.parse(asked.find(call => call.name === "id_draft_asset_create")!.args["spec"] as string);
    expect(spec.distribution).toHaveLength(count);
    expect(shown.rows.find(row => row.label === "Remainder to this wallet")?.value).toBe(`${supply - count} WIDE`);
  }
  const over = Array.from({ length: 257 }, (_, index) => ({ recipient: addr(index), amount: "1" }));
  const { platform, asked } = plugin({});
  expect(() => assetCreateRequest(platform, { name: "Wide", symbol: "WIDE", decimals: "2", supply: "1000", metadataUri: "", metadataHash: "", distribution: over }, "", okAddress)).toThrow(/at most 256 recipients/);
  expect(asked).toHaveLength(0);
});

test("asset creation review accounts for no, partial, full, and explicit creator self-allocation", async () => {
  const mk = (distribution: { recipient: string; amount: string }[], wire: { address: string; amount: string }[], creatorRemainder: string) => {
    const { platform } = plugin(
      { kind: "asset-create", operation: { name: "Silver", symbol: "SLV", decimals: 2, supply: "100000", metadata: null, distribution: wire, creatorRemainder } },
      { createdAsset: "ee".repeat(32) },
    );
    return review(assetCreateRequest(platform, { name: "Silver", symbol: "SLV", decimals: "2", supply: "1000", metadataUri: "", metadataHash: "", distribution }, "", okAddress));
  };
  // No distribution: whole supply to creator, no separate Total row needed.
  const none = await mk([], [], "100000");
  expect(none.rows.find(row => row.label === "Remainder to this wallet")).toMatchObject({ value: "1000 SLV", note: expect.stringMatching(/whole supply goes to this wallet/i) });
  expect(none.rows.find(row => row.label === "Total to this wallet")).toBeUndefined();

  // Partial distribution without creator listed: remainder only.
  const partial = await mk([{ recipient: FIRST, amount: "250" }], [{ address: FIRST, amount: "25000" }], "75000");
  expect(partial.rows.find(row => row.label === "Remainder to this wallet")?.value).toBe("750 SLV");
  expect(partial.rows.find(row => row.label === "Total to this wallet")).toBeUndefined();

  // Full distribution without creator listed: remainder 0.
  const fullOther = await mk([{ recipient: FIRST, amount: "1000" }], [{ address: FIRST, amount: "100000" }], "0");
  expect(fullOther.rows.find(row => row.label === "Remainder to this wallet")).toMatchObject({ value: "0 SLV", note: expect.stringMatching(/entire supply assigned to listed recipients/i) });
  expect(fullOther.rows.find(row => row.label === "Total to this wallet")).toBeUndefined();

  // Partial distribution with explicit creator self-allocation: remainder + self allocation shown clearly.
  const partialSelf = await mk(
    [{ recipient: FIRST, amount: "200" }, { recipient: OWN, amount: "150" }],
    [{ address: FIRST, amount: "20000" }, { address: OWN, amount: "15000" }],
    "65000",
  );
  expect(partialSelf.rows.find(row => row.label === "Remainder to this wallet")?.value).toBe("650 SLV");
  expect(partialSelf.rows.find(row => row.label === "Total to this wallet")).toMatchObject({
    value: "800 SLV",
    note: expect.stringContaining("650 remainder + 150 explicit allocation"),
  });
  expect(partialSelf.rows.find(row => row.value === OWN)?.note).toContain("this wallet");

  // Full distribution with explicit creator self-allocation: remainder 0, total = self allocation.
  const fullSelf = await mk(
    [{ recipient: FIRST, amount: "700" }, { recipient: OWN, amount: "300" }],
    [{ address: FIRST, amount: "70000" }, { address: OWN, amount: "30000" }],
    "0",
  );
  expect(fullSelf.rows.find(row => row.label === "Remainder to this wallet")?.value).toBe("0 SLV");
  expect(fullSelf.rows.find(row => row.label === "Total to this wallet")).toMatchObject({
    value: "300 SLV",
    note: expect.stringContaining("0 remainder + 300 explicit allocation"),
  });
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

function refusingLock(details: Record<string, unknown>) {
  const commands: string[] = [];
  const error = new PqError("BuildRefused", "The transfer could not be put together.", details);
  const platform: WalletPlatform = {
    lockSettled: async () => undefined,
    command: async name => { commands.push(name); throw error; },
  };
  return { platform, commands, error };
}

test.each([
  [GLD, "0.5", "50", "100", "1 GLD"],
  [{ ...ROOT_REF, symbol: "tROOT" }, "0.5", "500000000000000000", "1000000000000000000", "1 tROOT"],
  [{ ...GLD, decimals: 0 }, "1", "1", "2", "2 GLD"],
] as const)("time lock refusal identifies the affected recipient and asset (%#)", async (asset, amount, units, minimum, expected) => {
  const { platform, commands } = refusingLock({ problem: "time-lock-entry-below-minimum", amount: units, minimum });
  const entries = ["3", amount, amount].map(value => ({ recipient: FIRST, amount: value, unlockSlot: 99 }));
  await expect(review(timeLockTransferRequest(platform, asset, entries, "", undefined, okAddress)))
    .rejects.toThrow("Recipient 2: Enter at least " + expected + ".");
  expect(commands).toEqual(["id_check_time_lock_minimum"]);
});

test("a hash lock refusal gives a minimum the expiry field can accept", async () => {
  const { platform } = refusingLock({ problem: "htlc-expiry-too-soon", expiry: 146300, earliest: "146301" });
  const request = htlcLockRequest(platform, GLD, FIRST, "1", LOCK, 146300, "", okAddress);
  await expect(review(request)).rejects.toThrow("Enter block 146301 or later.");
});

test("hash lock refusal uses the fresh minimum from the plugin before drafting", async () => {
  const { platform, commands } = refusingLock({ problem: "htlc-expiry-too-soon", expiry: 941, earliest: "948" });
  const observed: bigint[] = [];
  const request = htlcLockRequest(platform, GLD, FIRST, "1", LOCK, 941, "", okAddress, block => observed.push(block));
  await expect(review(request)).rejects.toThrow("Enter block 948 or later.");
  expect(observed).toEqual([948n]);
  expect(commands).toEqual(["id_check_htlc_expiry"]);
});

test.each([
  { problem: "htlc-expiry-too-soon", expiry: 940, earliest: "unknown" },
  { problem: "htlc-expiry-too-soon", expiry: 940, earliest: "940" },
  { problem: "htlc-expiry-too-soon", expiry: 940, earliest: "4294967296" },
  { problem: "other" },
])("hash lock refusal preserves unverified errors (%#)", async details => {
  const { platform, error } = refusingLock(details);
  await expect(review(htlcLockRequest(platform, GLD, FIRST, "1", LOCK, 940, "", okAddress))).rejects.toBe(error);
});

test("time lock refusal never guesses a recipient from inconsistent details", async () => {
  const { platform, error } = refusingLock({ problem: "time-lock-entry-below-minimum", amount: "1", minimum: "100" });
  const entries = [{ recipient: FIRST, amount: "0.5", unlockSlot: 99 }];
  await expect(review(timeLockTransferRequest(platform, GLD, entries, "", undefined, okAddress))).rejects.toBe(error);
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
  expect(JSON.stringify(shown.rows)).toContain("5 GLD (asset eeee\u2026eeee, named by its creator)");
  expect(shown.rows.find(row => row.label === "You pay")!.value).toBe("1 ROOT");
  expect(shown.lookAlike).toBeUndefined();
  expect(shown.rows.some(row => row.label === "Check the asset")).toBe(false);
});

test("a swap side that is an asset named like the coin reads differently from the coin and needs the holder's confirmation", async () => {
  const FAKE_ROOT: AssetRef = { id: "cc".repeat(32), symbol: "ROOT", decimals: 18 };
  const offerFile = JSON.stringify({ id: "dc".repeat(32), maker: FIRST, give: { asset: FAKE_ROOT.id, amount: "1000000000000000000000" }, want: { asset: GLD.id, amount: "500" }, expiryHeight: 99, makerNonce: "3" });
  const offer = parseOfferSummary(offerFile);
  const { platform } = plugin({ kind: "swap", operation: { offer: { id: offer.id, maker: FIRST, give: offer.give, want: offer.want, expiryHeight: 99, makerNonce: "3" } } });
  const real = parseOfferSummary(JSON.stringify({ ...JSON.parse(offerFile), give: { asset: ROOT_REF.id, amount: "1000000000000000000000" } }));
  const realPlugin = plugin({ kind: "swap", operation: { offer: { id: real.id, maker: FIRST, give: real.give, want: real.want, expiryHeight: 99, makerNonce: "3" } } });
  const names = { [GLD.id]: GLD, [FAKE_ROOT.id]: FAKE_ROOT };
  const fake = await review(swapTakerRequest(platform, offerFile, offer, names, ""));
  const coin = await review(swapTakerRequest(realPlugin.platform, "file", real, names, ""));
  const get = (shown: { rows: readonly { label: string; value: string }[] }) => shown.rows.find(row => row.label === "You get")!.value;
  expect(get(coin)).toBe("1000 ROOT");
  expect(get(fake)).toBe("1000 ROOT (asset cccc\u2026cccc, named by its creator)");
  expect(get(fake)).not.toBe(get(coin));
  expect(coin.lookAlike).toBeUndefined();
  expect(fake.lookAlike).toContain("This is not the network's coin");
  expect(fake.rows.find(row => row.label === "Check the asset")!.value).toBe(fake.lookAlike);
  expect(fake.rows.find(row => row.label === "You get")!.note).toContain(FAKE_ROOT.id);
  // On the test network the coin is tROOT; an asset named TROOT, R00T or ROOT is flagged there too.
  for (const symbol of ["TROOT", "R00T", "ROOT", "TR00T1"]) {
    const look = { ...FAKE_ROOT, symbol };
    const shown = await review(swapTakerRequest(platform, offerFile, offer, { [GLD.id]: GLD, [look.id]: look }, "", "tROOT"));
    expect(shown.lookAlike).toBeDefined();
    expect(get(shown)).toContain(`${symbol} (asset cccc\u2026cccc, named by its creator)`);
  }
});

const freshKey = {
  name: "Wallet 2", address: FIRST, handle: 12,
  readId: async () => "8e".repeat(32), isCurrent: () => true,
};

test("key changes check the requested slot and ID field even when another field contains the right ID", async () => {
  const keyId = await freshKey.readId();
  const rotation = (operation: unknown) => keyRotateRequest(plugin({ kind: "key-rotate", operation }).platform, "second", freshKey, "");
  const update = (operation: unknown) => validatorUpdateRequest(plugin({ kind: "validator-update", operation }).platform, "node", freshKey, "");
  for (const request of [
    rotation({ target: "account", newKeyId: keyId }),
    rotation({ target: "second", keyId }),
    update({ slot: "consensus", keyId }),
    update({ slot: "node", newKeyId: keyId }),
    secondKeyRequest(plugin({ kind: "second-key-register", operation: { newKeyId: keyId } }).platform, freshKey, ""),
  ]) {
    await expect(review(request)).rejects.toThrow(/preview shows different transaction details/);
  }
});

test("an unavailable or malformed expected key ID stops a key change before a draft", async () => {
  for (const id of [null, "", "0".repeat(63), "AB".repeat(32), "zz".repeat(32)]) {
    const { platform, asked } = plugin({ kind: "second-key-register", operation: { keyId: id } });
    const request = secondKeyRequest(platform, { ...freshKey, readId: async () => id }, "");
    await expect(review(request)).rejects.toThrow(/key could not be checked/);
    expect(asked).toHaveLength(0);
  }
});

test("a failed key lookup cannot reuse a previously checked ID", async () => {
  let expected: string | null = await freshKey.readId();
  const { platform } = plugin({ kind: "second-key-register", operation: { keyId: expected } });
  const request = secondKeyRequest(platform, { ...freshKey, readId: async () => expected }, "");
  const made = await request.build(link, 9);
  expect(request.check(made.preview, made).rows).toContainEqual(expect.objectContaining({ value: expected }));
  expected = null;
  await expect(request.build(link, 9)).rejects.toThrow(/key could not be checked/);
  expect(() => request.check(made.preview, made)).toThrow(/preview shows different transaction details/);
});

test("releasing the selected key while building invalidates the pending preview", async () => {
  const keyId = await freshKey.readId();
  const { platform } = plugin({ kind: "key-rotate", operation: { target: "account", newKeyId: keyId } });
  let current = true;
  const request = keyRotateRequest(platform, "account", { ...freshKey, isCurrent: () => current }, "");
  const made = await request.build(link, 9);
  current = false;
  expect(() => request.check(made.preview, made)).toThrow(/preview shows different transaction details/);
});

test("multisig checks the IDs of two to five different members in order", async () => {
  const holder = { name: "Wallet 2", address: FIRST };
  const members = [
    { ...holder, publicKey: "11".repeat(1952), keyId: "7f".repeat(32) },
    { name: "Wallet 3", address: OWN, publicKey: "22".repeat(1952), keyId: "8e".repeat(32) },
  ];
  const operation = { threshold: 2, memberCount: 2, members: members.map(member => member.keyId) };
  const multi = plugin({ kind: "multisig-register", operation });
  let available = true;
  const held = () => available;
  const request = multisigRequest(multi.platform, 2, members, "", held);
  const account = { address: OWN, nonce: "4", mempool_nonce: "4", block_identifier: { index: 20 },
    authentication: { state: "key", key_id: "bc".repeat(32) } };
  await request.precheck!(reader({ "/account/details": account }), OWN);
  expect(JSON.stringify((await review(request)).rows)).toContain("can never be moved");
  expect(multi.asked[0].args["members"]).toBe(JSON.stringify(members.map(m => m.publicKey)));
  for (const change of [{ block_identifier: { index: 19 } }, { nonce: "5" }, { mempool_nonce: "5" }]) {
    await expect(request.verifyMembers!(reader({ "/account/details": { ...account, ...change } }), OWN)).rejects.toThrow(/details changed/);
  }
  available = false;
  await expect(request.verifyMembers!(reader({ "/account/details": account }), OWN)).rejects.toThrow(/key could not be checked/);
  available = true;
  await expect(request.verifyMembers!(reader({ "/account/details": account }), OWN)).resolves.toBeUndefined();
  for (const shown of [
    [members[1].keyId, members[0].keyId],
    [members[0].keyId, "cd".repeat(32)],
    [members[0].keyId, members[0].keyId],
  ]) {
    operation.members = shown;
    await expect(review(request)).rejects.toThrow(/preview shows different transaction details/);
  }
  expect(() => multisigRequest(multi.platform, 2, [members[0], { ...members[1], keyId: members[0].keyId }], "", held)).toThrow();
  expect(() => multisigRequest(multi.platform, 2, [members[0], { ...members[1], keyId: "" }], "", held)).toThrow();
  expect(() => multisigRequest(multi.platform, 2, [members[0]!, { ...members[1]!, publicKey: members[0]!.publicKey }], "", held)).toThrow(/different key/);
  expect(() => multisigRequest(multi.platform, 3, members, "", held)).toThrow();
  expect(() => multisigRequest(multi.platform, 1, members.slice(0, 1), "", held)).toThrow();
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

test("the name fees are the network's minimum fee times the bytes it adds for the name, and unknown when it states none", async () => {
  const configuration = (milestone: Record<string, unknown>) => reader({ "/network/configuration": { seedbed: {}, epoch_unix: 1, milestone } });
  const listed = await readRelease(configuration({ "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": { nameRegister: 4_000_000, nameClaim: 2_000_000 } }));
  expect(listed.nameRegisterSurcharge).toBe(125_000_000_000_000_000_000n);
  expect(listed.nameClaimSurcharge).toBe(62_500_000_000_000_000_000n);
  // A schedule that lists no such name adds nothing; no schedule at all is not a fee of zero.
  const unlisted = await readRelease(configuration({ "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": { nameClaim: 4_000_000 } }));
  expect(unlisted).toMatchObject({ nameRegisterSurcharge: 0n, nameClaimSurcharge: 125_000_000_000_000_000_000n });
  for (const milestone of [{}, { "dynamicFees.addonBytes": { nameRegister: 4_000_000 } }, { "dynamicFees.minFee": "31250000000000" }, { "dynamicFees.minFee": "31250000000000", "dynamicFees.addonBytes": [] }]) {
    expect(await readRelease(configuration(milestone))).toMatchObject({ nameRegisterSurcharge: null, nameClaimSurcharge: null });
  }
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

test.each(["TIME_LOCK_CLAIM", "HTLC_CLAIM", "HTLC_REFUND"])(
  "a lock payment is received only by the credited wallet for %s", type => {
    const op = (kind: string, address: string, value: string) => ({ type: kind, account: { address }, amount: { value } });
    const check = (operations: unknown[], sender = OWN) => {
      const row = item(type, { lock_ids: [LOCK], lock_id: LOCK }, [op("FEE", sender, "-1"), ...operations], sender);
      Object.assign(row.transaction.metadata, { nonce: "3" });
      const history = readHistoryEntry(row, OWN)!;
      const detail = describeTransaction(row, OWN)!;
      expect(detail.direction).toBe(history.direction);
      expect(detail.sender).toBe(sender);
      expect(detail.fee).toBe(history.fee);
      return detail;
    };
    expect(check([op(type, OWN, "50")]).direction).toBe("received");
    expect(check([op(type, OWN, "50")], FIRST).direction).toBe("received");
    expect(check([op(type, FIRST, "50")]).direction).toBe("sent");
    expect(check([op(type, FIRST, "50")], FIRST).direction).toBe("other");
    expect(check([op("FEE", OWN, "50")]).direction).toBe("sent");
    expect(check([op("TRANSFER", OWN, "50")]).direction).toBe("sent");
    for (const value of ["0", "-1", "01", "invalid", "9".repeat(40)]) {
      expect(check([op(type, OWN, value)]).direction).toBe("sent");
    }
    if (type === "TIME_LOCK_CLAIM") {
      const multi = check([op(type, FIRST, "90"), op(type, OWN, "10")]);
      expect(multi.headline).toContain("10 base units");
    }
  },
);

test.each([[0, 1, "0%"], [1, 7, "0.01%"], [2550, 1, "25.5%"], [10000, 7, "100%"]] as const)(
  "historical sharing keeps the terms of the declaration at %i basis points", (share, interval, label) => {
    const terms = { share_basis_points: share, interval_days: interval, payout: FIRST };
    const row = describeTransaction(item("SHARE_DECLARE", terms), OWN)!;
    expect(row.headline).toBe("Reward share declared · " + label);
    expect(row.lines).toContainEqual(expect.objectContaining({ label: "Paid every", value: interval === 1 ? "1 day" : "7 days" }));
    expect(row.lines).toContainEqual(expect.objectContaining({ label: "Paid from", address: FIRST, value: FIRST }));
  },
);

test("historical sharing omits only unsupported or missing terms", () => {
  const read = (terms: object) => describeTransaction(item("SHARE_DECLARE", terms), OWN)!;
  for (const share of [-1, 1.5, "1500", 10001, null]) {
    const row = read({ share_basis_points: share, interval_days: 7, payout: FIRST });
    expect(row.headline).toBe("Reward share declared");
    expect(row.lines).toHaveLength(2);
  }
  for (const payout of [null, "not an address", " " + FIRST, FIRST.slice(0, -1)]) {
    const row = read({ share_basis_points: 500, interval_days: 2, payout });
    expect(row.headline).toBe("Reward share declared · 5%");
    expect(row.lines).toEqual([]);
  }
  expect(read({})).toMatchObject({ headline: "Reward share declared", lines: [] });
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
  for (const type of ["ASSET_METADATA_UPDATE", "AUTHORITY_PROPOSE", "AUTHORITY_ACCEPT", "AUTHORITY_CANCEL", "AUTHORITY_RENOUNCE"] as const) {
    const row = describeTransaction(item(type, { asset_id: GLD.id, holder: FIRST, metadata: null }), OWN)!;
    expect(row.assetId, type).toBe(GLD.id);
    expect(row.lines.some(line => line.label === "Asset id" && line.value === GLD.id), type).toBe(true);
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

test("an offer fails closed without a height, enforces the exclusive tip+1 boundary, and rejects u32 overflow", () => {
  const tip = 120n;
  for (const expiry of ["5", "120", "121"]) {
    const problem = offerExpiryProblem(expiry, tip);
    expect(problem, expiry).toMatch(/first block that excludes the offer/i);
    expect(problem, expiry).toMatch(/block 122 or later/);
  }
  expect(offerExpiryProblem("122", tip)).toBeNull();
  expect(offerExpiryProblem("9999", tip)).toBeNull();
  expect(offerExpiryProblem("4294967295", tip)).toBeNull();
  expect(offerExpiryProblem("4294967296", tip)).toMatch(/4,294,967,295/);
  expect(offerExpiryProblem("9999999999", tip)).toMatch(/4,294,967,295/);
  expect(offerExpiryProblem("0", tip)).toMatch(/first block that excludes the offer/i);
  expect(offerExpiryProblem("12x", tip)).toMatch(/first block that excludes the offer/i);
  // Missing tip fails closed so an already unusable offer cannot be prepared.
  expect(offerExpiryProblem("122", undefined)).toMatch(/current block height is unavailable/i);
});

test("the opening time of a lock follows the chosen display calendar and always says UTC", () => {
  const release = { epochUnix: 0, blockTime: 10 };
  // 2026-12-11 15:00 UTC; in IFC that day is Dec-09 (day 345 of the year; December starts on day 337).
  const slot = Date.UTC(2026, 11, 11, 15, 0) / 1000 / 10;
  expect(unlockText(slot, release, "iso")).toBe("2026-12-11 15:00 UTC");
  expect(unlockText(slot, release, "ifc")).toBe("2026-Dec-09 15:00 UTC");
  expect(unlockText(slot, undefined, "ifc")).toBe(`slot ${slot}`);
  expect(unlockText("x", release, "ifc")).toBe("?");
});

test("a document change that names the document the asset already has is told apart before it is built", () => {
  const current = { uri: "https://example.org/a.json", contentHash: "ab".repeat(32) };
  expect(METADATA_UNCHANGED).toBe("The document of this asset is already the one entered.");
  expect(metadataUnchangedProblem(current, "https://example.org/a.json", "ab".repeat(32))).toBe(METADATA_UNCHANGED);
  expect(metadataUnchangedProblem(current, " https://example.org/a.json ", " " + "AB".repeat(32))).toBe(METADATA_UNCHANGED);
  expect(metadataUnchangedProblem(current, "https://example.org/b.json", "ab".repeat(32))).toBeNull();
  expect(metadataUnchangedProblem(current, "https://example.org/a.json", "cd".repeat(32))).toBeNull();
  expect(metadataUnchangedProblem(current, "", "")).toBeNull();
  expect(metadataUnchangedProblem(current, "https://example.org/a.json", "")).toBeNull();
  expect(metadataUnchangedProblem(null, "https://example.org/a.json", "ab".repeat(32))).toBeNull();
});

test("only display a lock date within the network clock and calendar ranges", () => {
  const release = { epochUnix: 1_700_000_000, blockTime: 8 };
  const last = Math.floor(0xffffffff / release.blockTime);
  expect(unlockText(last, release)).toContain(" UTC");
  expect(unlockText(last + 1, release)).toBe(`slot ${last + 1}`);
  expect(unlockText(5, { ...release, epochUnix: Number.MAX_SAFE_INTEGER })).toBe("slot 5");
  expect(unlockText(-1, release)).toBe("?");
});

test("a lock detail accepts the last unsigned slot but rejects an oversized one", async () => {
  const detail = (slot: number) => readLock(reader({
    "/lock": { lock: { lock_id: LOCK, kind: "time-lock", state: "open", unlock_slot: slot } },
  }), LOCK);
  expect((await detail(0xffffffff)).unlockSlot).toBe(0xffffffff);
  await expect(detail(0x100000000)).rejects.toBeInstanceOf(ChainError);
});

test("a lock detail validates expiry_height bounds and required kind fields while allowing missing terms", async () => {
  const htlc = (extra: Record<string, unknown>) => readLock(reader({
    "/lock": { lock: { lock_id: LOCK, kind: "htlc", state: "open", ...extra } },
  }), LOCK);
  const valid = await htlc({ hash_lock: "aa".repeat(32), expiry_height: 0xffffffff });
  expect(valid.expiryHeight).toBe(0xffffffff);
  expect(valid.terms).toBeNull();
  await expect(htlc({ hash_lock: "aa".repeat(32), expiry_height: 0x100000000 })).rejects.toBeInstanceOf(ChainError);
  await expect(htlc({ expiry_height: 100 })).rejects.toBeInstanceOf(ChainError);
  await expect(htlc({ hash_lock: "aa".repeat(32) })).rejects.toBeInstanceOf(ChainError);
  await expect(readLock(reader({
    "/lock": { lock: { lock_id: LOCK, kind: "time-lock", state: "open" } },
  }), LOCK)).rejects.toBeInstanceOf(ChainError);
});

test("asset creation keeps supply and distribution in base units when the precision cannot be trusted", () => {
  const amounts = (decimals: unknown, operations: unknown[] = []) => {
    const row = describeTransaction(item("ASSET_CREATE", {
      symbol: "GLD", decimals, supply: "1", distribution: [{ recipient: FIRST, amount: "1" }],
    }, operations), OWN)!;
    return row.lines.filter(line => line.label === "Supply" || line.label === "Given to").map(line => line.value);
  };
  for (const invalid of [19, -1, 1.5, "2", null, undefined]) {
    expect(amounts(invalid)).toEqual(["1 base units", `${FIRST} · 1 base units`]);
  }
  expect(amounts(0)).toEqual(["1 GLD", `${FIRST} · 1 GLD`]);
  expect(amounts(18)).toEqual(["0.000000000000000001 GLD", `${FIRST} · 0.000000000000000001 GLD`]);
  const issued = [{ amount: { currency: { symbol: "GLD", decimals: 2, metadata: { asset_id: GLD.id } } } }];
  expect(amounts(undefined, issued)[0]).toBe("0.01 GLD");
  expect(amounts(19, issued)[0]).toBe("1 base units");
});
