import { afterEach, beforeAll, expect, test } from "vitest";
import { Mnemonic, type Network } from "@iceroot-network/sdk";
import { accountFor, anyOpen, lockAll, openWallet, phraseProblem, releaseWallet, watchAddress } from "./keys";
import { recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(lockAll);

test("holds one key per wallet and releases it on lock", () => {
  const first = openWallet(net, "first", Mnemonic.generate(), { index: 0 });
  const second = openWallet(net, "second", Mnemonic.generate(), { index: 0 });
  expect(accountFor("first")).toBe(first);
  expect(anyOpen()).toBe(true);

  releaseWallet("first");
  expect(first.released).toBe(true);
  expect(accountFor("first")).toBeUndefined();
  expect(accountFor("second")).toBe(second);

  lockAll();
  // The address stays readable; the key is wiped and can no longer sign.
  expect(second.released).toBe(true);
  expect(anyOpen()).toBe(false);
});

test("refuses a phrase of another wallet and keeps the open key", () => {
  const account = openWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  expect(() => openWallet(net, "wallet", Mnemonic.generate(), { index: 0, address: account.address })).toThrow("belongs to another wallet");
  expect(accountFor("wallet")).toBe(account);
  expect(account.released).toBe(false);
});

test("reopens an address by its index, whatever the phrase's case and spacing", () => {
  const phrase = Mnemonic.generate();
  const first = openWallet(net, "first", phrase, { index: 0 });
  const next = openWallet(net, "next", phrase, { index: 1 });
  expect(next.address).not.toBe(first.address);
  const address = next.address;
  lockAll();
  const retyped = `  ${phrase.toUpperCase().split(" ").join("   ")}\n`;
  expect(openWallet(net, "next", retyped, { index: 1, address }).address).toBe(address);
});

test("explains a phrase that cannot give keys", () => {
  const words = Mnemonic.generate().split(" ");
  expect(phraseProblem(words.join(" "))).toBeNull();
  // A valid 12-word phrase, as older devnet identities used: too short for new keys.
  const twelve = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  expect(phraseProblem(twelve)).toBe("Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.");
  expect(phraseProblem(words.slice(0, 17).join(" "))).toBe("A recovery phrase has 18, 21 or 24 words; this one has 17.");
  expect(phraseProblem([...words.slice(0, 23), "notaword"].join(" "))).toBe("Word 24 is not a recovery phrase word.");
  expect(() => openWallet(net, "wallet", "too few words", { index: 0 })).toThrow();
  expect(accountFor("wallet")).toBeUndefined();
});

test("keeps only addresses of the connected network", () => {
  const account = openWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  expect(watchAddress(net, `  ${account.address} `)).toBe(account.address);
  expect(() => watchAddress(net, "DEMO-ADDRESS")).toThrow("not an address of the connected network");
  const typo = `${account.address.slice(0, -1)}${account.address.endsWith("x") ? "y" : "x"}`;
  expect(() => watchAddress(net, typo)).toThrow("not an address of the connected network");
});
