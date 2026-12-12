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
  expect(safeText("pay \u202Elive\u202C now")).toBe("pay \\u202Elive\\u202C now");
  expect(safeText("line\nbreak\u2028and\ttab")).toBe("line\\u000Abreak\\u2028and\\u0009tab");
  expect(safeText("back\\slash")).toBe("back\\\\slash");
  expect(safeText("genesis_12 · 雪")).toBe("genesis_12 · 雪");
  // Invisible format characters, spaces other than the ASCII space, and runs of ASCII spaces.
  expect(safeText("zero\u200Bwidth\u00ADsoft")).toBe("zero\\u200Bwidth\\u00ADsoft");
  expect(safeText("no\u00A0break\u2003em")).toBe("no\\u00A0break\\u2003em");
  expect(safeText("one space, then  two")).toBe("one space, then\\u0020\\u0020two");
});

test("escapes a memo as the review lines of what is signed escape it", () => {
  // The same memo is shown in a draft's review lines and in the history. The SDK's lines escape it as
  // `safeText` does: the escaped form below is the one the SDK wrote for this memo, recorded once.
  const memo = "rent \u202Efor\u202C  May\u00A0\u200Bnow\\ \t end";
  expect(safeText(memo)).toBe("rent \\u202Efor\\u202C\\u0020\\u0020May\\u00A0\\u200Bnow\\\\ \\u0009 end");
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
