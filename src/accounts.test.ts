import { expect, test } from "vitest";
import { firstAddressOf, passOver, phraseGroups } from "./accounts";
import { MAX_INDEX, type WalletReference } from "./storage";

const at = (id: string, index: number | undefined, address: string, firstAddress?: string): WalletReference =>
  ({ id, name: id, kind: "phrase", address, createdAt: "2026-01-01", ...(index === undefined ? {} : { index }), ...(firstAddress ? { firstAddress } : {}) });
const tracked: WalletReference = { id: "tracked", name: "Tracked", kind: "watch", address: "dTracked", createdAt: "2026-01-01" };

test("groups phrase wallets by first address, lowest index first, without tracked addresses", () => {
  const groups = phraseGroups([at("third", 3, "dThird", "dFirst"), tracked, at("first", 0, "dFirst"), at("other", undefined, "dOther"), at("fifth", 5, "dFifth", "dFirst")]);
  expect(groups.map(group => [group.firstAddress, group.wallets.map(wallet => wallet.id), group.nextIndex])).toEqual([["dFirst", ["first", "third", "fifth"], 6], ["dOther", ["other"], 1]]);
});

test("a wallet saved without an index is at index 0, as signing reads it, and is its own first address", () => {
  expect(firstAddressOf(at("bare", undefined, "dBare"))).toBe("dBare");
  expect(firstAddressOf(at("next", 1, "dNext", "dBare"))).toBe("dBare");
  expect(firstAddressOf(tracked)).toBeNull();
});

test("a wallet above index 0 saved without a first address stands alone", () => {
  expect(phraseGroups([at("a", 2, "dA"), at("b", 5, "dB")]).map(group => [group.firstAddress, group.wallets.map(wallet => wallet.id), group.nextIndex])).toEqual([[null, ["a"], 3], [null, ["b"], 6]]);
});

test("the wallets of one phrase are grouped without the one at index 0, and the next index follows the highest", () => {
  // Imports at 0 and 5: indices 1 to 4 are not offered; the next address is 6.
  expect(phraseGroups([at("five", 5, "dFive", "dGone")]).map(group => [group.firstAddress, group.nextIndex])).toEqual([["dGone", 6]]);
});

test("a phrase at the last index has no next address", () => {
  expect(phraseGroups([at("last", MAX_INDEX, "dLast", "dFirst")])[0].nextIndex).toBeNull();
  expect(phraseGroups([at("before", MAX_INDEX - 1, "dBefore", "dFirst")])[0].nextIndex).toBe(MAX_INDEX);
});

test("a profile without a phrase wallet has no group", () => {
  expect(phraseGroups([tracked])).toEqual([]);
});

test("the next address passes over a tracked address, a wallet saved without a first address and a wallet grouped under the phrase's first address, and links only the one saved without it", () => {
  const wallets = [at("first", 0, "dFirst"), at("old", 2, "dOld"), tracked, at("grouped", 3, "dGrouped", "dFirst"), at("bare", undefined, "dBare")];
  expect(passOver(wallets, "dFree", "dFirst")).toBeNull();
  expect(passOver(wallets, "dOld", "dFirst")).toEqual(["old"]);
  expect(passOver(wallets, "dTracked", "dFirst")).toEqual([]);
  // A wallet grouped under the first address the phrase gave is of this phrase already: passed over, and not linked.
  expect(passOver(wallets, "dGrouped", "dFirst")).toEqual([]);
  // Any other wallet is never passed over: the save refuses an address the profile holds. That is a
  // wallet grouped under another first address, and a wallet at index 0, whatever first address is given.
  expect(passOver(wallets, "dGrouped", "dOther")).toBeNull();
  expect(passOver(wallets, "dFirst", "dOther")).toBeNull();
  expect(passOver(wallets, "dFirst", "dFirst")).toBeNull();
  expect(passOver(wallets, "dBare", "dBare")).toBeNull();
  // Two wallets with one address are passed over only when each of them can be.
  expect(passOver([...wallets, { ...tracked, id: "twin", address: "dOld" }], "dOld", "dFirst")).toEqual(["old"]);
  expect(passOver([...wallets, at("twin", 4, "dOld", "dFirst")], "dOld", "dFirst")).toEqual(["old"]);
  expect(passOver([...wallets, at("twin", 4, "dOld", "dOther")], "dOld", "dFirst")).toBeNull();
});
