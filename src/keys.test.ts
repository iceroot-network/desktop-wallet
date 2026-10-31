import { afterEach, beforeAll, expect, test, vi, type Mock } from "vitest";
import { Account, Keys, Mnemonic, profiles, type Network } from "@iceroot-network/sdk";
import { encrypt, armor, inspect } from "@iceroot-network/sdk/keystore";
import { accountFor, anyOpen, deriveAccount, keystorePhrase, legacyPhraseProblem, lockAll, lockCount, openKeystoreWallet, openNewWallet, openNextAddress, openWallet, passwordProblem, phraseFirstAddress, phraseProblem, releaseWallet, sealNewWallet, subscribeLocks, subscribeReleaseFailures, watchAddress } from "./keys";
import { MAX_KEYSTORE_CHARS } from "./keystores";
import { RELAY, recordedNetwork } from "./test/replay";

// `encrypt` as the SDK has it, unless a test makes it seal another phrase, as a faulty writer
// would, to see what refuses that keystore. `decrypt` as the SDK has it, recording the phrase bytes
// it gives back (with a spy on their `fill`) and the password it was given, to see what is wiped.
const writer = vi.hoisted(() => ({ phrase: null as string | null }));
const opened = vi.hoisted(() => [] as { phrase: Uint8Array; password: unknown; fill: { mock: { calls: unknown[][] } } }[]);
vi.mock("@iceroot-network/sdk/keystore", async original => {
  const real = await original<typeof import("@iceroot-network/sdk/keystore")>();
  return {
    ...real,
    encrypt: (...[phrase, password, params]: Parameters<typeof real.encrypt>) => real.encrypt(writer.phrase ?? phrase, password, params),
    decrypt: (...[keystore, password, options]: Parameters<typeof real.decrypt>) => {
      const result = real.decrypt(keystore, password, options);
      opened.push({ phrase: result.phrase, password, fill: vi.spyOn(result.phrase, "fill") });
      return result;
    },
  };
});

let net: Network;
beforeAll(async () => { ({ net } = await recordedNetwork()); });
afterEach(() => { lockAll(); writer.phrase = null; opened.length = 0; });

/** A valid 12-word phrase, as the identities made before the SDK have. */
const TWELVE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** What every release throws inside `withFailingReleases`. */
const FAILURE = new Error("the key could not be wiped");

/**
 * Runs `run` while every `Account.release` fails as the SDK's does when a wipe throws: the key is
 * forgotten first, so the account is released and signs nothing more, and then the release throws.
 * Releasing an account again does nothing and throws nothing, as in the SDK, so a key released twice
 * is told once. `heard` is a `subscribeReleaseFailures` listener; `released` lists each account
 * whose release was called, in order. Timers are fake, so the errors thrown on tasks of their own
 * wait to be counted. A prototype spy fails every account's release, so keys a test needs open are
 * opened before this.
 */
function withFailingReleases(run: (heard: Mock<() => void>, released: () => Account[]) => void): void {
  const real = Account.prototype.release;
  vi.useFakeTimers();
  const heard = vi.fn<() => void>();
  const stop = subscribeReleaseFailures(heard);
  const spy = vi.spyOn(Account.prototype, "release").mockImplementation(function (this: Account) {
    const held = !this.released;
    real.call(this);
    if (held) throw FAILURE;
  });
  const released = () => {
    const accounts = spy.mock.contexts.filter((context): context is Account => context instanceof Account);
    expect(accounts).toHaveLength(spy.mock.contexts.length);
    return accounts;
  };
  try { run(heard, released); }
  finally {
    const contexts = [...spy.mock.contexts];
    spy.mockRestore(); stop(); vi.useRealTimers();
    // Releasing again does nothing in the SDK; this only keeps a failed test from leaving a key open.
    for (const context of contexts) if (context instanceof Account) context.release();
  }
}

/** Runs `run` with releases that succeed, then checks that no listener was told and nothing was thrown later. */
function withSucceedingReleases(run: () => void): void {
  vi.useFakeTimers();
  const heard = vi.fn<() => void>();
  const stop = subscribeReleaseFailures(heard);
  try {
    run();
    expect(heard).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { stop(); vi.useRealTimers(); }
}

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

test("a key whose release throws stops neither the other releases nor the lock, and its error is thrown later", () => {
  vi.useFakeTimers();
  const first = openNewWallet(net, "first", Mnemonic.generate(), { index: 0 });
  const second = openNewWallet(net, "second", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(first, "release").mockImplementation(() => { throw failure; });
  try {
    const before = lockCount();
    expect(() => lockAll()).not.toThrow();
    expect(second.released).toBe(true);
    expect([accountFor("first"), accountFor("second")]).toEqual([undefined, undefined]);
    expect(anyOpen()).toBe(false);
    expect(lockCount()).toBe(before + 1);
    // Reported on a task of its own, where no caller waits for it.
    expect(() => vi.runAllTimers()).toThrow(failure);
  } finally { release.mockRestore(); first.release(); vi.useRealTimers(); }
});

test("a wallet whose open key cannot be released is forgotten, and opening it again holds the new key", () => {
  vi.useFakeTimers();
  const old = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(old, "release").mockImplementation(() => { throw failure; });
  try {
    expect(() => releaseWallet("wallet")).not.toThrow();
    expect(accountFor("wallet")).toBeUndefined();
    expect(() => vi.runAllTimers()).toThrow(failure);

    // Opening a wallet replaces its open key: a release that throws there leaves no key unheld.
    const again = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    const next = vi.spyOn(again, "release").mockImplementation(() => { throw failure; });
    try {
      const fresh = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
      expect(accountFor("wallet")).toBe(fresh);
      expect(() => vi.runAllTimers()).toThrow(failure);
    } finally { next.mockRestore(); again.release(); }
  } finally { release.mockRestore(); old.release(); vi.useRealTimers(); }
});

test("a failed release is told to its listeners once the lock has finished, and only then", () => {
  vi.useFakeTimers();
  const heard: { open: boolean; locks: number }[] = [];
  const stop = subscribeReleaseFailures(() => heard.push({ open: anyOpen(), locks: lockCount() }));
  const listenerFailure = new Error("a listener failed");
  const stopThrowing = subscribeReleaseFailures(() => { throw listenerFailure; });
  const account = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(account, "release").mockImplementation(() => { throw failure; });
  try {
    // A lock whose releases all succeed tells nothing.
    openNewWallet(net, "other", Mnemonic.generate(), { index: 0 });
    releaseWallet("other");
    expect(heard).toEqual([]);

    const before = lockCount();
    lockAll();
    expect(heard).toEqual([{ open: false, locks: before + 1 }]);
    // The release error first, then the listener's, each on its own task: neither stopped the lock
    // or the other listener.
    expect(vi.getTimerCount()).toBe(2);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(failure);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(listenerFailure);
    expect(vi.getTimerCount()).toBe(0);

    stop(); stopThrowing();
    const again = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    const next = vi.spyOn(again, "release").mockImplementation(() => { throw failure; });
    try {
      lockAll();
      expect(heard).toHaveLength(1);
      expect(() => vi.runAllTimers()).toThrow(failure);
    } finally { next.mockRestore(); again.release(); }
  } finally { stop(); stopThrowing(); release.mockRestore(); account.release(); vi.useRealTimers(); }
});

test("a failed release of one wallet's key, or of the key a reopened wallet replaces, is told once the wallet is forgotten", () => {
  vi.useFakeTimers();
  // Whether the wallet still held a key when each listener call came.
  const held: boolean[] = [];
  const stop = subscribeReleaseFailures(() => held.push(accountFor("wallet") !== undefined));
  const old = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const failure = new Error("the key could not be wiped");
  const release = vi.spyOn(old, "release").mockImplementation(() => { throw failure; });
  try {
    releaseWallet("wallet");
    expect(held).toEqual([false]);
    expect(() => vi.runAllTimers()).toThrow(failure);

    // Opening the wallet again releases the key it replaces first.
    const again = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    const next = vi.spyOn(again, "release").mockImplementation(() => { throw failure; });
    try {
      const fresh = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
      expect(held).toEqual([false, false]);
      expect(accountFor("wallet")).toBe(fresh);
      expect(() => vi.runAllTimers()).toThrow(failure);
    } finally { next.mockRestore(); again.release(); }
  } finally { stop(); release.mockRestore(); old.release(); vi.useRealTimers(); }
});

test("a lock listener hears every lock once the keys are released and the count moved on, until it stops", () => {
  const heard: { open: boolean; locks: number }[] = [];
  const stop = subscribeLocks(() => heard.push({ open: anyOpen(), locks: lockCount() }));
  try {
    openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    const before = lockCount();
    lockAll();
    expect(heard).toEqual([{ open: false, locks: before + 1 }]);
    // A lock with no key open is still a lock.
    lockAll();
    expect(heard).toHaveLength(2);
    // Releasing one wallet is not a lock.
    openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    releaseWallet("wallet");
    expect(heard).toHaveLength(2);
  } finally { stop(); }
  lockAll();
  expect(heard).toHaveLength(2);
});

test("a lock listener that throws stops neither the other listeners nor the lock, and is not a failed release", () => {
  vi.useFakeTimers();
  const failure = new Error("a listener failed");
  const order: string[] = [];
  const stopThrowing = subscribeLocks(() => { order.push("throwing"); throw failure; });
  const stopSecond = subscribeLocks(() => order.push("second"));
  const releaseFailures = vi.fn();
  const stopReleaseFailures = subscribeReleaseFailures(releaseFailures);
  try {
    openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
    const before = lockCount();
    expect(() => lockAll()).not.toThrow();
    expect(order).toEqual(["throwing", "second"]);
    expect(anyOpen()).toBe(false);
    expect(lockCount()).toBe(before + 1);
    expect(releaseFailures).not.toHaveBeenCalled();
    expect(() => vi.runAllTimers()).toThrow(failure);
  } finally { stopThrowing(); stopSecond(); stopReleaseFailures(); vi.useRealTimers(); }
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

test("a phrase of another wallet is refused, and a failed release of its key is told", () => {
  const saved = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  const phrase = Mnemonic.generate();
  withFailingReleases((heard, released) => {
    expect(() => openWallet(net, "wallet", phrase, { index: 0, address: saved.address })).toThrow("This recovery phrase belongs to another wallet.");
    expect(heard).toHaveBeenCalledOnce();
    // Only the refused key was released, and it can sign nothing; the open key stays as it was.
    const accounts = released();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].address).not.toBe(saved.address);
    expect(accounts[0].released).toBe(true);
    expect(accountFor("wallet")).toBe(saved);
    expect(saved.released).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("a phrase of another wallet is refused without telling the listeners when its key is released", () => {
  const saved = openNewWallet(net, "wallet", Mnemonic.generate(), { index: 0 });
  withSucceedingReleases(() => {
    expect(() => openWallet(net, "wallet", Mnemonic.generate(), { index: 0, address: saved.address })).toThrow("This recovery phrase belongs to another wallet.");
    expect(accountFor("wallet")).toBe(saved);
  });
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

test("the next address of a saved wallet is the import's address at that index", () => {
  const phrase = Mnemonic.generate();
  const saved = openNewWallet(net, "saved", phrase, { index: 0 });
  const imported = openNewWallet(net, "imported", phrase, { index: 1 });
  const next = openNextAddress(net, "next", phrase, { index: 0, address: saved.address, firstAddress: saved.address }, 1);
  expect([next.account.address, next.account.publicKey]).toEqual([imported.address, imported.publicKey]);
  expect(next.firstAddress).toBe(saved.address);
  expect(accountFor("next")).toBe(next.account);
  // From a saved wallet above index 0, the first address still comes from the phrase, with or
  // without one kept on that wallet.
  const atFour = openNewWallet(net, "atFour", phrase, { index: 4 });
  const later = openNextAddress(net, "later", phrase, { index: 1, address: imported.address, firstAddress: saved.address }, 4);
  expect([later.account.address, later.account.publicKey]).toEqual([atFour.address, atFour.publicKey]);
  expect(later.firstAddress).toBe(saved.address);
  const unlinked = openNextAddress(net, "unlinked", phrase, { index: 4, address: atFour.address }, 5);
  expect(unlinked.firstAddress).toBe(saved.address);
  expect(phraseFirstAddress(net, phrase)).toBe(saved.address);
  // Each new wallet holds its own key; the others stay as they were.
  expect([accountFor("later"), accountFor("unlinked"), accountFor("saved")]).toEqual([later.account, unlinked.account, saved]);
});

test("a phrase that does not open the saved wallet derives nothing at the next index", () => {
  const phrase = Mnemonic.generate();
  const saved = deriveAccount(net, phrase, { index: 0 });
  const address = saved.address;
  saved.release();
  const derive = vi.spyOn(Keys, "fromPhrase");
  try {
    expect(() => openNextAddress(net, "next", Mnemonic.generate(), { index: 0, address }, 1)).toThrow("This recovery phrase belongs to another wallet.");
    // The right phrase checked at another index is refused too.
    expect(() => openNextAddress(net, "next", phrase, { index: 2, address }, 3)).toThrow("This recovery phrase belongs to another wallet.");
    // Only the proofs ran.
    expect(derive.mock.calls.map(([, , options]) => options?.index)).toEqual([0, 2]);
  } finally { derive.mockRestore(); }
  expect(accountFor("next")).toBeUndefined();
  expect(anyOpen()).toBe(false);
});

test("a saved wallet whose kept first address its phrase does not give opens nothing at the next index", () => {
  const phrase = Mnemonic.generate();
  const atTwo = deriveAccount(net, phrase, { index: 2 });
  const address = atTwo.address;
  atTwo.release();
  // Edited metadata: the wallet at index 2 keeps another phrase's first address.
  const other = phraseFirstAddress(net, Mnemonic.generate());
  const derive = vi.spyOn(Keys, "fromPhrase");
  try {
    expect(() => openNextAddress(net, "next", phrase, { index: 2, address, firstAddress: other }, 3)).toThrow("This phrase does not match the other addresses in this group. Nothing was saved.");
    // The proof and the first address ran; nothing was derived at index 3.
    expect(derive.mock.calls.map(([, , options]) => options?.index)).toEqual([2, 0]);
  } finally { derive.mockRestore(); }
  expect(accountFor("next")).toBeUndefined();
  expect(anyOpen()).toBe(false);
  // Control: with the phrase's own first address, the same wallet opens its next address.
  const opened = openNextAddress(net, "next", phrase, { index: 2, address, firstAddress: phraseFirstAddress(net, phrase) }, 3);
  expect(accountFor("next")).toBe(opened.account);
});

test("a phrase's first address is still given when its key cannot be released, and the failed release is told", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  let first: string | undefined;
  withFailingReleases((heard, released) => {
    expect(() => { first = phraseFirstAddress(net, phrase); }).not.toThrow();
    expect(first).toBe(address);
    expect(heard).toHaveBeenCalledOnce();
    const accounts = released();
    expect(accounts.map(account => account.address)).toEqual([address]);
    expect(accounts[0].released).toBe(true);
    expect(anyOpen()).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("the next address still opens when the key that proves the phrase cannot be released, and the failed release is told", () => {
  const phrase = Mnemonic.generate();
  const reference = deriveAccount(net, phrase, { index: 0 });
  const address = reference.address;
  reference.release();
  let next: ReturnType<typeof openNextAddress> | undefined;
  withFailingReleases((heard, released) => {
    expect(() => { next = openNextAddress(net, "next", phrase, { index: 0, address }, 1); }).not.toThrow();
    expect(next?.firstAddress).toBe(address);
    expect(accountFor("next")).toBe(next?.account);
    expect(next?.account.released).toBe(false);
    expect(heard).toHaveBeenCalledOnce();
    // Only the proof key, of the reference address, was released.
    const accounts = released();
    expect(accounts.map(account => account.address)).toEqual([address]);
    expect(accounts[0].released).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("a phrase that does not open the saved wallet is still refused when its proof key cannot be released, and the failed release is told", () => {
  const reference = deriveAccount(net, Mnemonic.generate(), { index: 0 });
  const address = reference.address;
  reference.release();
  const phrase = Mnemonic.generate();
  withFailingReleases((heard, released) => {
    const derive = vi.spyOn(Keys, "fromPhrase");
    try {
      expect(() => openNextAddress(net, "next", phrase, { index: 0, address }, 1)).toThrow("This recovery phrase belongs to another wallet.");
      // Only the proof ran: nothing was derived at the next index.
      expect(derive.mock.calls.map(([, , options]) => options?.index)).toEqual([0]);
    } finally { derive.mockRestore(); }
    expect(accountFor("next")).toBeUndefined();
    expect(heard).toHaveBeenCalledOnce();
    const accounts = released();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].address).not.toBe(address);
    expect(accounts[0].released).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("the next address opens, or another wallet's phrase is refused, without telling the listeners when the proof key is released", () => {
  const phrase = Mnemonic.generate();
  const reference = deriveAccount(net, phrase, { index: 0 });
  const address = reference.address;
  reference.release();
  withSucceedingReleases(() => {
    const next = openNextAddress(net, "next", phrase, { index: 0, address }, 1);
    expect(accountFor("next")).toBe(next.account);
    expect(() => openNextAddress(net, "other", Mnemonic.generate(), { index: 0, address }, 1)).toThrow("This recovery phrase belongs to another wallet.");
    expect(accountFor("other")).toBeUndefined();
  });
});

test("a phrase's first address is given without telling the listeners when its key is released", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  withSucceedingReleases(() => {
    expect(phraseFirstAddress(net, phrase)).toBe(address);
  });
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
  expect(() => watchAddress(net, "NOT-AN-ADDRESS")).toThrow("not an address of the connected network");
  const typo = `${account.address.slice(0, -1)}${account.address.endsWith("x") ? "y" : "x"}`;
  expect(() => watchAddress(net, typo)).toThrow("not an address of the connected network");
});

const PASSWORD = "correct horse battery";

test("seals a phrase so its password opens the same address, and the keystore holds no word of it", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const expected = derived.address;
  derived.release();
  const sealed = sealNewWallet(net, phrase, PASSWORD);
  expect(sealed.address).toBe(expected);
  expect(sealed.keystore.startsWith("irks:")).toBe(true);
  expect(sealed.keystore.length).toBeLessThanOrEqual(MAX_KEYSTORE_CHARS);
  const header = inspect(sealed.keystore);
  expect([header.payloadKind, header.memoryKib, header.iterations, header.parallelism]).toEqual(["bip39-entropy", 65536, 4, 4]);
  const words = phrase.split(" ");
  for (let i = 0; i < words.length - 1; i++) expect(sealed.keystore).not.toContain(`${words[i]} ${words[i + 1]}`);
  const account = openKeystoreWallet(net, "wallet", sealed.keystore, PASSWORD, { index: 0, address: expected });
  expect(account.address).toBe(expected);
  expect(accountFor("wallet")).toBe(account);
});

test("a wrong password opens nothing and holds no key", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  const keystore = armor(encrypt(phrase, PASSWORD, "web"));
  expect(() => openKeystoreWallet(net, "wallet", keystore, "wrong password here", { index: 0, address })).toThrow(expect.objectContaining({ code: "WrongPasswordOrCorrupt" }));
  expect(accountFor("wallet")).toBeUndefined();
});

test("another wallet's keystore is refused by the saved address", () => {
  const saved = deriveAccount(net, Mnemonic.generate(), { index: 0 });
  const address = saved.address;
  saved.release();
  const other = armor(encrypt(Mnemonic.generate(), PASSWORD, "web"));
  expect(() => openKeystoreWallet(net, "wallet", other, PASSWORD, { index: 0, address })).toThrow("This keystore belongs to another wallet.");
  expect(accountFor("wallet")).toBeUndefined();
});

test("another wallet's keystore is refused, and a failed release of its key is told", () => {
  const saved = deriveAccount(net, Mnemonic.generate(), { index: 0 });
  const address = saved.address;
  saved.release();
  const other = armor(encrypt(Mnemonic.generate(), PASSWORD, "web"));
  withFailingReleases((heard, released) => {
    expect(() => openKeystoreWallet(net, "wallet", other, PASSWORD, { index: 0, address })).toThrow("This keystore belongs to another wallet.");
    expect(heard).toHaveBeenCalledOnce();
    // Only the refused key was released, and it can sign nothing; the wallet holds no key.
    const accounts = released();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].address).not.toBe(address);
    expect(accounts[0].released).toBe(true);
    expect(accountFor("wallet")).toBeUndefined();
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("another wallet's keystore is refused without telling the listeners when its key is released", () => {
  const saved = deriveAccount(net, Mnemonic.generate(), { index: 0 });
  const address = saved.address;
  saved.release();
  const other = armor(encrypt(Mnemonic.generate(), PASSWORD, "web"));
  withSucceedingReleases(() => {
    expect(() => openKeystoreWallet(net, "wallet", other, PASSWORD, { index: 0, address })).toThrow("This keystore belongs to another wallet.");
    expect(accountFor("wallet")).toBeUndefined();
  });
});

test("refuses a keystore whose parameters are not the wallet's preset, before any work", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  // Within the format's bounds and the memory cap, but more passes than the wallet writes.
  const edited = armor(encrypt(phrase, PASSWORD, { memoryKib: 65536, iterations: 5, parallelism: 4 }));
  expect(() => openKeystoreWallet(net, "wallet", edited, PASSWORD, { index: 0, address })).toThrow("was not written with this wallet's settings");
  expect(accountFor("wallet")).toBeUndefined();
  // The SDK itself would open it: the refusal is the wallet's header check.
  const opened = Keys.fromKeystore(edited, PASSWORD, net, { index: 0, maxMemoryKib: 65536 });
  expect(opened.address).toBe(address);
  opened.release();
});

test("the header check refuses each parameter that differs from the preset before the SDK opens anything", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  const open = vi.spyOn(Keys, "fromKeystore");
  try {
    for (const params of [{ memoryKib: 32768, iterations: 4, parallelism: 4 }, { memoryKib: 65536, iterations: 3, parallelism: 4 }, { memoryKib: 65536, iterations: 4, parallelism: 2 }]) {
      const keystore = armor(encrypt(phrase, PASSWORD, params));
      expect(() => openKeystoreWallet(net, "wallet", keystore, PASSWORD, { index: 0, address })).toThrow("was not written with this wallet's settings");
    }
    expect(open).not.toHaveBeenCalled();
    // Control: a keystore written with the preset reaches the SDK.
    openKeystoreWallet(net, "wallet", armor(encrypt(phrase, PASSWORD, "web")), PASSWORD, { index: 0, address });
    expect(open).toHaveBeenCalledOnce();
  } finally { open.mockRestore(); }
});

test("a new keystore that does not open to the phrase's own address is never returned", () => {
  writer.phrase = Mnemonic.generate();
  expect(() => sealNewWallet(net, Mnemonic.generate(), PASSWORD)).toThrow("This keystore belongs to another wallet.");
  // Control: the same writer, sealing the phrase it is given, returns the keystore.
  writer.phrase = null;
  expect(sealNewWallet(net, Mnemonic.generate(), PASSWORD).keystore).toMatch(/^irks:/);
});

test("a new wallet is still sealed when its keys cannot be released, and each failed release is told", () => {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  let sealed: ReturnType<typeof sealNewWallet> | undefined;
  withFailingReleases((heard, released) => {
    expect(() => { sealed = sealNewWallet(net, phrase, PASSWORD); }).not.toThrow();
    expect(sealed?.address).toBe(address);
    // The phrase's key and the key that proves the keystore: two keys of the same address, not one
    // key released twice; both released, both told.
    expect(heard).toHaveBeenCalledTimes(2);
    const accounts = released();
    expect(accounts.map(account => account.address)).toEqual([address, address]);
    expect(new Set(accounts).size).toBe(2);
    expect(accounts.every(account => account.released)).toBe(true);
    expect(vi.getTimerCount()).toBe(2);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
  // The keystore returned opens to the phrase's address.
  const account = openKeystoreWallet(net, "wallet", sealed?.keystore ?? "", PASSWORD, { index: 0, address });
  expect(account.address).toBe(address);
});

test("a new keystore that opens to another address is still refused when its keys cannot be released, and each failed release is told", () => {
  writer.phrase = Mnemonic.generate();
  const phrase = Mnemonic.generate();
  withFailingReleases((heard, released) => {
    expect(() => sealNewWallet(net, phrase, PASSWORD)).toThrow("This keystore belongs to another wallet.");
    expect(heard).toHaveBeenCalledTimes(2);
    const accounts = released();
    expect(accounts).toHaveLength(2);
    expect(accounts[1].address).not.toBe(accounts[0].address);
    expect(accounts.every(account => account.released)).toBe(true);
    expect(vi.getTimerCount()).toBe(2);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(() => vi.advanceTimersToNextTimer()).toThrow(FAILURE);
    expect(vi.getTimerCount()).toBe(0);
  });
});

test("a new wallet is sealed, or its faulty keystore refused, without telling the listeners when its keys are released", () => {
  withSucceedingReleases(() => {
    expect(sealNewWallet(net, Mnemonic.generate(), PASSWORD).keystore).toMatch(/^irks:/);
    writer.phrase = Mnemonic.generate();
    expect(() => sealNewWallet(net, Mnemonic.generate(), PASSWORD)).toThrow("This keystore belongs to another wallet.");
  });
});

/** A phrase, its address at index 0 and its keystore under PASSWORD, as a created wallet keeps them. */
function keystoreWallet() {
  const phrase = Mnemonic.generate();
  const derived = deriveAccount(net, phrase, { index: 0 });
  const address = derived.address;
  derived.release();
  return { phrase, address, keystore: armor(encrypt(phrase, PASSWORD, "web")) };
}

const allZero = (bytes: Uint8Array) => bytes.length > 0 && bytes.every(byte => byte === 0);

test("the right password shows the keystore's words, wipes the phrase bytes and the password, and opens no key", () => {
  const { phrase, address, keystore } = keystoreWallet();
  const words = keystorePhrase(net, keystore, PASSWORD, { index: 0, address });
  expect(words).toEqual(phrase.split(" "));
  expect(opened).toHaveLength(1);
  const [{ phrase: bytes, password, fill }] = opened;
  expect(allZero(bytes)).toBe(true);
  expect(fill.mock.calls).toContainEqual([0]);
  // The password went to the SDK as bytes, which it wipes once used.
  expect(password).toBeInstanceOf(Uint8Array);
  expect(allZero(password as Uint8Array)).toBe(true);
  expect(anyOpen()).toBe(false);
});

test("a wrong password shows nothing and derives no key", () => {
  const { address, keystore } = keystoreWallet();
  const derive = vi.spyOn(Keys, "fromPhrase");
  try {
    expect(() => keystorePhrase(net, keystore, "wrong password here", { index: 0, address })).toThrow(expect.objectContaining({ code: "WrongPasswordOrCorrupt" }));
    expect(derive).not.toHaveBeenCalled();
  } finally { derive.mockRestore(); }
  expect(anyOpen()).toBe(false);
});

test("another wallet's keystore under the same password is refused by the saved address, its bytes wiped all the same", () => {
  const { address } = keystoreWallet();
  const other = keystoreWallet();
  expect(() => keystorePhrase(net, other.keystore, PASSWORD, { index: 0, address })).toThrow("This keystore belongs to another wallet.");
  expect(opened).toHaveLength(1);
  expect(allZero(opened[0].phrase)).toBe(true);
  expect(opened[0].fill.mock.calls).toContainEqual([0]);
  expect(anyOpen()).toBe(false);
});

test("showing the words tells the listeners when the key that proves the address cannot be released", () => {
  vi.useFakeTimers();
  const { phrase, address, keystore } = keystoreWallet();
  const heard = vi.fn();
  const stop = subscribeReleaseFailures(heard);
  const failure = new Error("the key could not be wiped");
  const fromPhrase = Keys.fromPhrase;
  const proofs: { release: () => void; restore: () => void }[] = [];
  const derive = vi.spyOn(Keys, "fromPhrase").mockImplementation((...args: Parameters<typeof Keys.fromPhrase>) => {
    const account = fromPhrase.apply(Keys, args);
    const release = account.release.bind(account);
    const spy = vi.spyOn(account, "release").mockImplementation(() => { throw failure; });
    proofs.push({ release, restore: () => spy.mockRestore() });
    return account;
  });
  try {
    expect(keystorePhrase(net, keystore, PASSWORD, { index: 0, address })).toEqual(phrase.split(" "));
    expect(proofs).toHaveLength(1);
    expect(heard).toHaveBeenCalledOnce();
    expect(() => vi.runAllTimers()).toThrow(failure);
  } finally {
    stop(); derive.mockRestore();
    for (const proof of proofs) { proof.restore(); proof.release(); }
    vi.useRealTimers();
  }
});

test("a keystore whose header is not the wallet's preset is refused before it is opened", () => {
  const { phrase, address } = keystoreWallet();
  const edited = armor(encrypt(phrase, PASSWORD, { memoryKib: 65536, iterations: 5, parallelism: 4 }));
  expect(() => keystorePhrase(net, edited, PASSWORD, { index: 0, address })).toThrow("was not written with this wallet's settings");
  expect(opened).toHaveLength(0);
});

test("showing the words leaves an open key of the wallet as it was", () => {
  const { phrase, address, keystore } = keystoreWallet();
  const account = openKeystoreWallet(net, "wallet", keystore, PASSWORD, { index: 0, address });
  expect(keystorePhrase(net, keystore, PASSWORD, { index: 0, address })).toEqual(phrase.split(" "));
  expect(accountFor("wallet")).toBe(account);
  expect(account.released).toBe(false);
});

test("refuses a short or too long password before any key derivation", () => {
  const phrase = Mnemonic.generate();
  expect(() => sealNewWallet(net, phrase, "short")).toThrow("Use at least 12 characters.");
  expect(() => sealNewWallet(net, phrase, "é".repeat(513))).toThrow("at most 1024 bytes");
});

test("the password check wipes the UTF-8 copy it measures, whether it takes the password or refuses it", () => {
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    // 12 characters, the fewest a new keystore takes, so the check goes on to measure the bytes.
    expect(passwordProblem("twelve chars")).toBeNull();
    // 1,025 bytes: one more than the SDK takes for a password.
    expect(passwordProblem("x".repeat(1025))).toBe("Use a shorter password: at most 1024 bytes.");
    // The copy each answer was measured on holds only zeros once the check has answered.
    const copies = encode.mock.results.flatMap(result => (result.type === "return" ? [result.value] : []));
    expect(copies.map(copy => copy.length)).toEqual([12, 1025]);
    expect(copies.map(allZero)).toEqual([true, true]);
  } finally { encode.mockRestore(); }
});
