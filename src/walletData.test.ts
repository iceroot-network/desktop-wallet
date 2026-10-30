import { beforeAll, expect, test } from "vitest";
import { Address, Mnemonic, type Network, type ValidatorInfo } from "@iceroot-network/sdk";
import { STATUS_WORDS, addressProblem, formatAmount, historyOf, loadWalletData, productionText, safeText, uptime } from "./walletData";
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
  // The devnet has 53 genesis validators; the directory is read with pages of 100.
  expect(data.validators.length).toBeGreaterThanOrEqual(53);
  expect(requests).toContain("GET /delegates?page=1&limit=100");
  expect(data.height).toBeGreaterThan(0n);
  expect(data.unreadable).toEqual([]);
});

test("asks the node for its height, unless the watch has just read it", async () => {
  const statusRequests = () => requests.filter(request => request === "GET /node/status").length;
  const refs = [{ id: "w", name: "W", address: recordedAddresses()[0] }];
  const before = statusRequests();
  expect((await loadWalletData(net, refs)).height).toBe(net.height);
  expect(statusRequests()).toBe(before + 1);
  expect((await loadWalletData(net, refs, { afterWatch: true })).height).toBe(net.height);
  expect(statusRequests()).toBe(before + 1);
});

test("reads an address the chain has never seen as an empty account", async () => {
  const account = net.keys.fromPhrase(Mnemonic.generate());
  const data = await loadWalletData(net, [{ id: "new", name: "New", address: account.address }]);
  expect(data.wallets[0].balance).toBe(0n);
  expect(data.wallets[0].info.vote).toEqual([]);
  account.release();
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
  // The devnet test's wallet: its funding, received, and its transfer to two recipients, sent.
  const transfer = page.records.find(record => record.details.kind === "transfer" && record.details.recipients.length === 2);
  expect(transfer).toMatchObject({ direction: "sent", status: "confirmed", sender: address });
  expect(transfer?.block?.height).toBeGreaterThan(0n);
  expect(page.records.some(record => record.direction === "received")).toBe(true);
  expect(page.hasNext).toBe(false);
});

test("formats amounts from base units with the network's decimals and symbol", () => {
  expect(formatAmount(net, 123_456_789_012n)).toBe(`1,234.56789012 ${net.token.symbol}`);
  expect(formatAmount(net, 900_719_925_474_099_300n)).toBe(`9,007,199,254.740993 ${net.token.symbol}`);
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

test("escapes chain text exactly as the SDK escapes the lines of what is signed", async () => {
  // A memo is shown twice: in a draft's review lines, escaped by the SDK, and in the history,
  // escaped by safeText. Both must read the same.
  const memo = "rent \u202Efor\u202C  May\u00A0\u200Bnow\\ \t end";
  const account = net.keys.fromPhrase(Mnemonic.generate());
  try {
    const draft = await net.build.transfer({ from: account.publicKey, to: [{ address: Address.parse(recordedAddresses()[0], net), amount: 1n }], memo });
    expect(draft.summary.lines).toContain(`Memo: ${safeText(memo)}`);
  } finally {
    account.release();
  }
});

test("words each validator status as the pages show it", () => {
  expect(STATUS_WORDS).toEqual({ active: "active", standby: "on standby", "resigned-temporary": "resigned for now", "resigned-permanent": "resigned for good" });
});

test("words a validator's lifetime production from its produced blocks and assigned slots", async () => {
  const [validator] = (await loadWalletData(net, [])).validators;
  const at = (produced: bigint, missed: bigint): ValidatorInfo => ({ ...validator, production: { ...validator.production, produced, missed } });
  expect(productionText(at(98n, 2n))).toBe("98% of slots produced · 98 blocks");
  expect(productionText(at(1204n, 0n))).toBe("100% of slots produced · 1204 blocks");
  expect(productionText(at(0n, 0n))).toBe("No slots yet · 0 blocks");
  expect(productionText(at(0n, 3n))).toBe("0% of slots produced · 0 blocks");
});
