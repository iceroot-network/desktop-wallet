import { afterEach, beforeAll, expect, test } from "vitest";
import { Keys, Mnemonic, profiles, type Network } from "@iceroot-network/sdk";
import { accountFor, anyOpen, deriveAccount, legacyPhraseProblem, lockAll, openNewWallet, openWallet, phraseProblem, releaseWallet, watchAddress } from "./keys";
import { RELAY, recordedNetwork } from "./test/replay";

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(lockAll);

/** A valid 12-word phrase, as the identities made before the SDK have. */
const TWELVE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

test("holds one key per wallet and releases it on lock", () => {
  const first = openNewWallet(net, "first", Mnemonic.generate(), { index: 0 });
  const second = openNewWallet(net, "second", Mnemonic.generate(), { index: 0 });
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

test("refuses a phrase of another wallet, or the right phrase at another index, and keeps the open key", () => {
  const phrase = Mnemonic.generate();
  const account = openNewWallet(net, "wallet", phrase, { index: 0 });
  expect(() => openWallet(net, "wallet", Mnemonic.generate(), { index: 0, address: account.address })).toThrow("belongs to another wallet");
  // The right phrase at the wrong index gives a valid key of an address the holder never saw.
  expect(() => openWallet(net, "wallet", phrase, { index: 1, address: account.address })).toThrow("belongs to another wallet");
  expect(accountFor("wallet")).toBe(account);
  expect(account.released).toBe(false);
});

test("reopens an address by its index, whatever the phrase's case and spacing", () => {
  const phrase = Mnemonic.generate();
  const first = openNewWallet(net, "first", phrase, { index: 0 });
  const next = openNewWallet(net, "next", phrase, { index: 1 });
  expect(next.address).not.toBe(first.address);
  const address = next.address;
  lockAll();
  const retyped = `  ${phrase.toUpperCase().split(" ").join("   ")}\n`;
  expect(openWallet(net, "next", retyped, { index: 1, address }).address).toBe(address);
});

test("derives from a profile alone, as a sandbox page with no network does", () => {
  const phrase = Mnemonic.generate();
  // Never contacted: a profile only carries the devnet's address format and key scheme.
  const offline = profiles.devnet({ relays: [RELAY], nethash: net.chain.nethash });
  const here = deriveAccount(offline, phrase, { index: 0 });
  const connected = deriveAccount(net, phrase, { index: 0 });
  expect(here.address).toBe(connected.address);
  const other = deriveAccount(offline, phrase, { account: 1, index: 0 });
  expect(other.path).toBe("m/44'/1'/1'/0'/0'");
  expect(other.address).not.toBe(here.address);
  for (const account of [here, connected, other]) account.release();
});

test("imports a legacy identity only from 12 listed words, never from any text", () => {
  const profile = net.profile;
  const expected = Keys.fromLegacyPassphrase(TWELVE, profile);
  const legacy = deriveAccount(profile, `  ${TWELVE.toUpperCase().replaceAll(" ", "  ")} `, { scheme: "legacy-passphrase" });
  expect(legacy.address).toBe(expected.address);
  expect(legacy.legacy).toBe(true);
  // The same words under the new scheme are too short; the schemes are never guessed.
  expect(() => deriveAccount(profile, TWELVE, { index: 0 })).toThrow("Shorter phrases are not accepted");

  expect(legacyPhraseProblem(TWELVE)).toBeNull();
  expect(legacyPhraseProblem("correct horse battery staple")).toBe("An older identity's phrase has 12 words; this one has 4.");
  expect(legacyPhraseProblem(TWELVE.replace("about", "notaword"))).toBe("Word 12 is not a recovery phrase word.");
  expect(legacyPhraseProblem(TWELVE.replace("about", "abandon"))).toContain("not a valid recovery phrase");
  expect(legacyPhraseProblem(Mnemonic.generate())).toBe("An older identity's phrase has 12 words; this one has 24.");
  expect(() => deriveAccount(profile, "any text at all", { scheme: "legacy-passphrase" })).toThrow("has 12 words");
  for (const account of [expected, legacy]) account.release();
});

test("explains a phrase that cannot give keys", () => {
  const words = Mnemonic.generate().split(" ");
  expect(phraseProblem(words.join(" "))).toBeNull();
  // A valid 12-word phrase, as older devnet identities used: too short for new keys.
  expect(phraseProblem(TWELVE)).toBe("Use your 18, 21 or 24 word recovery phrase. Shorter phrases are not accepted.");
  expect(phraseProblem(words.slice(0, 17).join(" "))).toBe("A recovery phrase has 18, 21 or 24 words; this one has 17.");
  expect(phraseProblem([...words.slice(0, 23), "notaword"].join(" "))).toBe("Word 24 is not a recovery phrase word.");
  expect(() => openNewWallet(net, "wallet", "too few words", { index: 0 })).toThrow();
  expect(accountFor("wallet")).toBeUndefined();
});

test("keeps only addresses of the connected network", () => {
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  expect(watchAddress(net, `  ${account.address} `)).toBe(account.address);
  expect(() => watchAddress(net, "DEMO-ADDRESS")).toThrow("not an address of the connected network");
  const typo = `${account.address.slice(0, -1)}${account.address.endsWith("x") ? "y" : "x"}`;
  expect(() => watchAddress(net, typo)).toThrow("not an address of the connected network");
});
