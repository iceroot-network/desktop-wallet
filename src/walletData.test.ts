import { beforeAll, expect, test, vi } from "vitest";
import type { AssetId, Network, ValidatorInfo } from "./chainTypes";
import { BadResponse } from "./iceRootErrors";
import { STATUS_WORDS, addressProblem, formatAmount, historyOf, loadWalletData, productionText, safeText, uptime } from "./walletData";
import { RECORDED } from "./test/heartwoodReplay";
import { recordedAddresses, recordedHistories, recordedNetwork } from "./test/replay";

let net: Network;
let requests: string[];
beforeAll(async () => { ({ net, requests } = await recordedNetwork()); });

test("reads each wallet's balance in base units and every page of validators", async () => {
  const addresses = recordedAddresses();
  const refs = addresses.map((address, index) => ({ id: `w${index}`, name: `Wallet ${index}`, address }));
  const data = await loadWalletData(net, refs);
  expect(data.wallets.map(wallet => wallet.ref.address)).toEqual(addresses);
  for (const wallet of data.wallets) {
    expect(typeof wallet.balance).toBe("bigint");
    expect(wallet.balance).toBe(wallet.info.balances.find(balance => balance.asset === net.token.assetId)?.amount ?? 0n);
  }
  // The recorded directory lists two validators; the read ends at the page that adds no new name.
  expect(data.validators.map(validator => validator.name)).toEqual(RECORDED.validators.validators.map(validator => validator.name));
  expect(requests).toContain("POST /validator/list");
  expect(data.height).toBe(BigInt(RECORDED.status.current_block_identifier.index));
  expect(data.unreadable).toEqual([]);
});

test("wallet and first directory requests share one round trip after the block check", async () => {
  const { net: local } = await recordedNetwork();
  const address = recordedAddresses()[0];
  const account = await local.accounts.get(address);
  const first = await local.validators.list();
  const roundTrip = () => new Promise<void>(resolve => setTimeout(resolve, 50));
  vi.spyOn(local.accounts, "get").mockImplementation(async () => { await roundTrip(); return account; });
  vi.spyOn(local.validators, "list").mockImplementation(async () => { await roundTrip(); return { ...first, hasNext: false }; });
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const read = loadWalletData(local, [{ id: "w", name: "Wallet", address }], { afterWatch: true });
    await vi.runAllTimersAsync();
    const data = await read;
    expect(Date.now() - start).toBe(50);
    expect(data.wallets[0].info).toBe(account);
    expect(data.validators).toEqual(first.items);
  } finally {
    vi.useRealTimers();
  }
});

test("deduplicates identical addresses within one read, preserving references and refreshing next time", async () => {
  const { net: local } = await recordedNetwork();
  const address = recordedAddresses()[0];
  const refs = [{ id: "a", name: "A", address }, { id: "b", name: "B", address }];
  const info = await local.accounts.get(address);
  const get = vi.spyOn(local.accounts, "get")
    .mockResolvedValueOnce({ ...info, balances: [{ asset: local.token.assetId, amount: 2n }] })
    .mockResolvedValueOnce({ ...info, balances: [{ asset: local.token.assetId, amount: 7n }] });
  const first = await loadWalletData(local, refs);
  expect(first.wallets.map(view => view.ref)).toEqual(refs);
  expect(first.wallets.map(view => view.balance)).toEqual([2n, 2n]);
  expect(get).toHaveBeenCalledTimes(1);
  const next = await loadWalletData(local, refs, { afterWatch: true });
  expect(next.wallets.map(view => view.balance)).toEqual([7n, 7n]);
  expect(get).toHaveBeenCalledTimes(2);
});

test("a failed status check prevents both reads and a failed first page cannot reuse previous data", async () => {
  const { net: local } = await recordedNetwork();
  const refs = [{ id: "a", name: "A", address: recordedAddresses()[0] }];
  vi.spyOn(local, "refresh").mockRejectedValueOnce(new Error("status failed"));
  const get = vi.spyOn(local.accounts, "get");
  const list = vi.spyOn(local.validators, "list");
  await expect(loadWalletData(local, refs)).rejects.toThrow("status failed");
  expect(get).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  await loadWalletData(local, refs);
  list.mockRejectedValueOnce(new Error("directory failed"));
  await expect(loadWalletData(local, refs)).rejects.toThrow("directory failed");
});

test("account failures take precedence and stop directory pagination", async () => {
  const { net: local } = await recordedNetwork();
  const refs = [{ id: "a", name: "A", address: recordedAddresses()[0] }];
  const page = await local.validators.list();
  const failure = new Error("account failed");
  vi.spyOn(local.accounts, "get").mockRejectedValue(failure);
  const list = vi.spyOn(local.validators, "list").mockRejectedValueOnce(new Error("directory failed"))
    .mockResolvedValue({ ...page, hasNext: true });
  await expect(loadWalletData(local, refs)).rejects.toBe(failure);
  await expect(loadWalletData(local, refs)).rejects.toBe(failure);
  expect(list).toHaveBeenCalledTimes(2);
});

test("reads each balance under the network's own token asset id, not a fixed name", async () => {
  const [address] = recordedAddresses();
  const recorded = await net.accounts.get(address);
  const root = "ROOT" as AssetId;
  const other = "OTHER" as AssetId;
  const original = net.token;
  Object.defineProperty(net, "token", { value: { ...original, assetId: other }, configurable: true, writable: true });
  const get = vi.spyOn(net.accounts, "get").mockResolvedValue({
    ...recorded,
    balances: [{ asset: root, amount: 7n }, { asset: other, amount: 42n }],
  });
  try {
    const data = await loadWalletData(net, [{ id: "w0", name: "Wallet", address }]);
    expect(data.wallets[0]?.balance).toBe(42n);
  } finally {
    Object.defineProperty(net, "token", { value: original, configurable: true, writable: true });
    get.mockRestore();
  }
});

/**
 * The directory read of `loadWalletData` from a relay that answers each page with
 * `pages(page)`: those names, each on an entry of the recorded directory whose `voters`
 * numbers the entries served, so a test can tell which entry of a name was kept. The relay
 * serves at most 50 pages, so a read that does not end fails at once. Gives what the read
 * returned or threw, and the options of each page it asked for.
 */
async function readDirectoryFrom(pages: (page: number) => { readonly names: readonly string[]; readonly hasNext: boolean }) {
  const [entry] = (await net.validators.list({ page: 1, limit: 100 })).items;
  const asked: unknown[] = [];
  let served = 0n;
  const list = vi.spyOn(net.validators, "list").mockImplementation(async (options = {}) => {
    asked.push(options);
    if (asked.length > 50) throw new Error("the relay serves at most 50 pages");
    const page = options.page ?? 1;
    const { names, hasNext } = pages(page);
    const items = names.map(name => { served += 1n; return { ...entry, name, voters: served }; });
    return { items, page, pageCount: page, total: served, totalIsEstimate: false, hasNext };
  });
  try {
    return { data: await loadWalletData(net, []), error: undefined, asked };
  } catch (error) {
    return { data: undefined, error, asked };
  } finally {
    list.mockRestore();
  }
}

/** An error's code and details when it is the SDK's `BadResponse`, or the error itself. */
const refusal = (error: unknown) => (error instanceof BadResponse ? { code: error.code, details: error.details } : error);

/** `count` new validator names, numbered from `from`. */
const newNames = (count: number, from: number) => Array.from({ length: count }, (_, index) => `validator-${from + index}`);

test("ends the validator directory read at a page that adds no new name, though the relay says a next page exists", async () => {
  // Every page holds the same two validators and says that a next page exists.
  const { data, error, asked } = await readDirectoryFrom(() => ({ names: ["alpha", "beta"], hasNext: true }));
  expect(error).toBeUndefined();
  expect(data?.validators.map(validator => validator.name)).toEqual(["alpha", "beta"]);
  expect(asked).toEqual([{ page: 1, limit: 100 }, { page: 2, limit: 100 }]);
});

test("keeps the first entry of each validator name, in the order the node lists them", async () => {
  const { data, error } = await readDirectoryFrom(page => (page === 1 ? { names: ["alpha", "beta", "alpha"], hasNext: true } : { names: ["beta", "gamma"], hasNext: false }));
  expect(error).toBeUndefined();
  // Served in this order: alpha 1, beta 2, alpha 3, beta 4, gamma 5.
  expect(data?.validators.map(validator => [validator.name, validator.voters])).toEqual([["alpha", 1n], ["beta", 2n], ["gamma", 5n]]);
});

test("refuses a page of validators with more items than the read asked for", async () => {
  const { error, asked } = await readDirectoryFrom(page => (page === 1 ? { names: newNames(100, 1), hasNext: true } : { names: newNames(101, 101), hasNext: false }));
  expect(refusal(error)).toEqual({ code: "BadResponse", details: { reason: "page-too-long", page: 2 } });
  expect(asked).toHaveLength(2);
});

test("refuses a directory of more than 2,000 validators, and reads one of 2,000", async () => {
  // 21 pages of 100 new names.
  const tooMany = await readDirectoryFrom(page => ({ names: newNames(100, (page - 1) * 100 + 1), hasNext: page < 21 }));
  expect(refusal(tooMany.error)).toEqual({ code: "BadResponse", details: { reason: "too-many", limit: 2_000 } });
  expect(tooMany.asked).toHaveLength(21);
  // 2,000 names are read; a 2,001st is refused.
  const full = await readDirectoryFrom(page => ({ names: newNames(100, (page - 1) * 100 + 1), hasNext: page < 20 }));
  expect(full.error).toBeUndefined();
  expect(full.data?.validators).toHaveLength(2_000);
  const oneMore = await readDirectoryFrom(page => (page <= 20 ? { names: newNames(100, (page - 1) * 100 + 1), hasNext: true } : { names: newNames(1, 2_001), hasNext: false }));
  expect(refusal(oneMore.error)).toEqual({ code: "BadResponse", details: { reason: "too-many", limit: 2_000 } });
});

test("asks the node for its height, unless the watch has just read it", async () => {
  const statusRequests = () => requests.filter(request => request === "POST /network/status").length;
  const refs = [{ id: "w", name: "W", address: recordedAddresses()[0] }];
  const before = statusRequests();
  expect((await loadWalletData(net, refs)).height).toBe(net.height);
  expect(statusRequests()).toBe(before + 1);
  expect((await loadWalletData(net, refs, { afterWatch: true })).height).toBe(net.height);
  expect(statusRequests()).toBe(before + 1);
});

test("reads an address the chain has never seen as an empty account", async () => {
  // A validator's address: the recording holds no account at it.
  const unseen = recordedAddresses()[1];
  const data = await loadWalletData(net, [{ id: "new", name: "New", address: unseen }]);
  expect(data.wallets[0].balance).toBe(0n);
  expect(data.wallets[0].info.vote).toEqual([]);
});

test("lists a wallet whose address is not of this network instead of failing the read", async () => {
  const [address] = recordedAddresses();
  const data = await loadWalletData(net, [{ id: "ok", name: "Ok", address }, { id: "old", name: "Old", address: "NOT-AN-ADDRESS-2" }]);
  expect(data.wallets.map(wallet => wallet.ref.id)).toEqual(["ok"]);
  expect(data.unreadable).toEqual([{ ref: expect.objectContaining({ id: "old" }), problem: expect.stringContaining("not an address of the connected network") }]);
});

test("reads a page of history, newest first, with the transfer's recipients", async () => {
  const [address] = recordedHistories();
  const page = await historyOf(net, address);
  // The recording's funded account sent two transfers, each to two recipients; the node lists three in all.
  expect(page.records).toHaveLength(2);
  expect(page.records[0].block!.height).toBeGreaterThanOrEqual(page.records[1].block!.height);
  for (const record of page.records) {
    expect(record).toMatchObject({ direction: "sent", status: "confirmed", sender: address });
    expect(record.details.kind === "transfer" ? record.details.recipients.map(recipient => recipient.amount) : []).toEqual([2_000n * 10n ** 18n, 2_000n * 10n ** 18n]);
  }
  expect(page.records[0].block?.height).toBeGreaterThan(0n);
  // Three transactions are listed in all, so a next page exists.
  expect(page.hasNext).toBe(true);
  // An address with no history has an empty page.
  expect((await historyOf(net, recordedAddresses()[1])).records).toEqual([]);
});

test("formats amounts from base units with the network's decimals and symbol", () => {
  expect(formatAmount(net, 1_234_560_000_000_000_000_000n)).toBe(`1,234.56 ${net.token.symbol}`);
  expect(formatAmount(net, 123_456_789_012n)).toBe(`0.000000123456789012 ${net.token.symbol}`);
  expect(formatAmount(net, 9_007_199_254_740_993_000_000_000_000n)).toBe(`9,007,199,254.740993 ${net.token.symbol}`);
});

test("checks addresses against the network and computes production from assigned slots", () => {
  const [address] = recordedAddresses();
  expect(addressProblem(net, address)).toBeNull();
  expect(addressProblem(net, "NOT-AN-ADDRESS")).toContain("not an address of the connected network");
  expect(uptime({ production: { produced: 3n, missed: 1n } } as ValidatorInfo)).toBe(75);
  expect(uptime({ production: { produced: 0n, missed: 0n } } as ValidatorInfo)).toBeNull();
});

test("shows chain text without characters that reorder or split it", () => {
  // A memo that would show "evil" backwards after a right-to-left override.
  expect(safeText("pay \u202Elive\u202C now")).toBe("pay \\u{202E}live\\u{202C} now");
  expect(safeText("line\nbreak\u2028and\ttab")).toBe("line\\u{000A}break\\u{2028}and\\u{0009}tab");
  expect(safeText("back\\slash")).toBe("back\\\\slash");
  expect(safeText("genesis_12 · 雪")).toBe("genesis_12 · 雪");
  // Invisible format characters, spaces other than the ASCII space, and runs of ASCII spaces.
  expect(safeText("zero\u200Bwidth\u00ADsoft")).toBe("zero\\u{200B}width\\u{00AD}soft");
  expect(safeText("no\u00A0break\u2003em")).toBe("no\\u{00A0}break\\u{2003}em");
  expect(safeText("one space, then  two")).toBe("one space, then\\u{0020}\\u{0020}two");
});

// The refused code points of the asset specification (heartwood-core docs/spec/assets.md, section 3): 22 ranges, 4,245 code points.
const HIDDEN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001F], [0x007F, 0x009F], [0x00AD, 0x00AD], [0x034F, 0x034F], [0x061C, 0x061C], [0x115F, 0x1160], [0x17B4, 0x17B5],
  [0x180B, 0x180F], [0x200B, 0x200F], [0x2028, 0x2029], [0x202A, 0x202E], [0x2060, 0x206F], [0x2800, 0x2800], [0x3164, 0x3164],
  [0xFE00, 0xFE0F], [0xFEFF, 0xFEFF], [0xFFA0, 0xFFA0], [0xFFF0, 0xFFF8], [0xFFF9, 0xFFFB], [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A],
  [0xE0000, 0xE0FFF],
];

test("a memo of 42 followed by any hidden code point is never shown as 42 followed by that code point", () => {
  let checked = 0;
  for (const [low, high] of HIDDEN_RANGES) {
    for (let code = low; code <= high; code += 1) {
      const memo = `42${String.fromCodePoint(code)}`;
      expect(safeText(memo)).not.toBe(memo);
      expect(safeText(memo)).not.toBe("42");
      expect(safeText(memo).startsWith("42\\u{")).toBe(true);
      checked += 1;
    }
  }
  expect(checked).toBe(4245);
  // Ordinary text is untouched.
  expect(safeText("Hello, world 123 ñ é 日本語 é")).toBe("Hello, world 123 ñ é 日本語 é");
  expect(safeText("42\u3164")).toBe("42\\u{3164}");
  expect(safeText("42\u2800")).toBe("42\\u{2800}");
  expect(safeText("42\uFE0F")).toBe("42\\u{FE0F}");
});

test("every escape ends with a brace, so two different memos never read the same", () => {
  // A code point above U+FFFF and a private-use code point followed by a digit used to read alike (`\\uE0100`).
  const astral = safeText(`42${String.fromCodePoint(0xE0100)}`);
  const short = safeText(`42${String.fromCodePoint(0xE010)}0`);
  expect(astral).toBe("42\\u{E0100}");
  expect(short).toBe("42\\u{E010}0");
  expect(astral).not.toBe(short);
  expect(safeText(`a${String.fromCodePoint(0x1F600)}`)).toBe(`a${String.fromCodePoint(0x1F600)}`);
  // Every code point is either left as it is, a doubled backslash or one escape of four to six hexadecimal digits in braces.
  // They are read in chunks, one per call, each code point followed by a bar (which no escape contains and which is left as it is).
  let escaped = 0;
  for (let start = 0; start <= 0x10FFFF; start += 0x4000) {
    const codes: number[] = [];
    for (let code = start; code < Math.min(start + 0x4000, 0x110000); code += 1) if (code !== 0x7C) codes.push(code);
    const shown = safeText(codes.map(code => `${String.fromCodePoint(code)}|`).join("")).split("|");
    shown.pop();
    expect(shown.length).toBe(codes.length);
    codes.forEach((code, index) => {
      const char = String.fromCodePoint(code);
      if (shown[index] === char) return;
      const ok = shown[index] === "\\\\" || (/^\\u\{[0-9A-F]{4,6}\}$/.test(shown[index]!) && Number.parseInt(shown[index]!.slice(3, -1), 16) === code);
      if (!ok) throw new Error(`U+${code.toString(16)} is shown as ${shown[index]}`);
      escaped += 1;
    });
  }
  expect(escaped).toBeGreaterThan(100_000);
});

test("escapes a memo as the review lines of what is signed escape it", () => {
  // The same memo is shown in a draft's review lines and in the history. The SDK's lines escape it as
  // `safeText` does: the escaped form below is the one the SDK wrote for this memo, recorded once.
  const memo = "rent \u202Efor\u202C  May\u00A0\u200Bnow\\ \t end";
  expect(safeText(memo)).toBe("rent \\u{202E}for\\u{202C}\\u{0020}\\u{0020}May\\u{00A0}\\u{200B}now\\\\ \\u{0009} end");
});

test("words each validator status as the pages show it", () => {
  expect(STATUS_WORDS).toEqual({ active: "registered", standby: "on standby", "resigned-temporary": "resigned for now", "resigned-permanent": "resigned for good" });
});

test("words a validator's lifetime production from its produced blocks and assigned slots", async () => {
  const [validator] = (await loadWalletData(net, [])).validators;
  const at = (produced: bigint, missed: bigint): ValidatorInfo => ({ ...validator, production: { ...validator.production, produced, missed } });
  expect(productionText(at(98n, 2n))).toBe("98% of slots produced · 98 blocks");
  expect(productionText(at(1204n, 0n))).toBe("100% of slots produced · 1204 blocks");
  expect(productionText(at(0n, 0n))).toBe("No slots yet · 0 blocks");
  expect(productionText(at(0n, 3n))).toBe("0% of slots produced · 0 blocks");
});
