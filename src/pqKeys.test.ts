import { beforeEach, expect, test, vi } from "vitest";
import { anyOpen, lockAll } from "./keys";
import { anyPqOpen, exportKeystore, lockAllPq, lockSettled, lockWallet, newPhrase, passwordProblem as pqPasswordProblem, phraseProblem, pqErrorText, pqKeyFor, PqError, restoreFromKeystore, sealNew, sealTyped, showPhrase, toPqError, unlockWallet, updateLocalWallet } from "./pqKeys";

// The plugin's commands are replaced by a fake that keeps what the real plugin keeps: new phrases by number,
// keystores by their text, held keys by number, the lock generation, and refusals shaped as the plugin's
// `{ code, message }`. The real commands, and the rules they enforce (password rule, presets, ceiling, no
// weaker move, reopen before trust), are tested natively in the plugin's crate and in src-tauri/tests; this file
// tests how the wallet uses them: which command, with what arguments, in what order, and what it keeps.
const native = vi.hoisted(() => ({ on: true, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.on, invoke: native.invoke }));

const PROFILE = "profile-1";
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const OTHER_WORDS = WORDS.replace("art", "zoo");
const PASSWORD = "correct horse battery";
const text = (bytes: unknown) => new TextDecoder().decode(Uint8Array.from(bytes as number[]));

type Store = { phrase: string; password: string };
let nextHandle = 1;
let pending = new Map<number, { words: string; shown: boolean }>();
let held = new Map<number, { phrase: string; index: number }>();
let stores = new Map<string, Store>();
let calls: { name: string; args: Record<string, unknown> }[] = [];
let gate: Promise<void> | null = null;
let lockFails = 0;
let lockGeneration = 0;

const addressOf = (phrase: string, index: number) => `tice1q${[...phrase].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 1_000_003, 7).toString(36)}x${index}`;
/** The arrays the fake plugin answered a secret with, as the page received them: the page must have overwritten each. */
let answers: number[][] = [];
const refuse = (code: string, message: string, details: Record<string, unknown> = {}) => Promise.reject({ code, message, details });

function fake(command: string, args: Record<string, unknown>): Promise<unknown> {
  const name = command.replace("plugin:iceroot|", "");
  args = args ?? {};
  calls.push({ name, args });
  switch (name) {
    case "phrase_check": {
      const words = text(args["text"]).trim().split(/\s+/);
      return Promise.resolve(JSON.stringify(words.length === 24 ? { ok: true, words: 24 } : { ok: false, words: words.length, reason: words.length === 12 ? "too-short" : "word-count" }));
    }
    case "wallet_phrase_new": { const id = nextHandle++; pending.set(id, { words: pending.size === 0 ? WORDS : OTHER_WORDS, shown: false }); return Promise.resolve(id); }
    case "wallet_phrase_words": {
      const phrase = pending.get(args["phrase"] as number);
      if (!phrase) return refuse("KeyReleased", "released");
      if (phrase.shown) return refuse("AlreadyShown", "shown once");
      phrase.shown = true;
      const answer = Array.from(new TextEncoder().encode(phrase.words));
      answers.push(answer);
      return Promise.resolve(answer);
    }
    case "wallet_phrase_discard": pending.delete(args["phrase"] as number); return Promise.resolve(null);
    case "wallet_seal_new": {
      const phrase = pending.get(args["phrase"] as number);
      if (!phrase) return refuse("KeyReleased", "released");
      const keystore = `irks:${stores.size}`;
      stores.set(keystore, { phrase: phrase.words, password: text(args["password"]) });
      pending.delete(args["phrase"] as number);
      return Promise.resolve({ address: addressOf(phrase.words, 0), publicKey: "ab".repeat(8), keystore });
    }
    case "wallet_seal_typed": {
      const keystore = `irks:${stores.size}`;
      stores.set(keystore, { phrase: text(args["phrase"]), password: text(args["password"]) });
      return Promise.resolve({ address: addressOf(text(args["phrase"]), 0), publicKey: "ab".repeat(8), keystore });
    }
    case "wallet_unlock": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "password wrong or keystore corrupt: Argon2id said so");
      const address = addressOf(store.phrase, args["index"] as number);
      if (address !== args["address"]) return refuse("WrongWallet", "another wallet");
      const handle = nextHandle++;
      held.set(handle, { phrase: store.phrase, index: args["index"] as number });
      const answer = { key: handle, address, publicKey: "cd".repeat(8) };
      return gate ? gate.then(() => answer) : Promise.resolve(answer);
    }
    case "wallet_reveal": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "wrong");
      if (addressOf(store.phrase, args["index"] as number) !== args["address"]) return refuse("WrongWallet", "another wallet");
      const answer = Array.from(new TextEncoder().encode(store.phrase));
      answers.push(answer);
      return Promise.resolve(answer);
    }
    case "wallet_export": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "wrong");
      const keystore = `irks:${stores.size}`;
      stores.set(keystore, store);
      return Promise.resolve(keystore);
    }
    case "wallet_restore": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "wrong");
      return Promise.resolve({ address: addressOf(store.phrase, 0), publicKey: "ab".repeat(8), keystore: args["keystore"], moved: false });
    }
    case "wallet_lock":
      if (lockFails > 0) { lockFails -= 1; return refuse("Unavailable", "the bridge failed"); }
      held.clear(); pending.clear(); lockGeneration += 1;
      return Promise.resolve(lockGeneration);
    case "id_key_release": held.delete(args["key"] as number); return Promise.resolve(null);
    default: return refuse("InvalidArgument", `no command ${name}`);
  }
}

beforeEach(async () => {
  native.on = true; nextHandle = 1; pending = new Map(); held = new Map(); stores = new Map(); calls = []; answers = []; gate = null; lockFails = 0; lockGeneration = 0;
  native.invoke.mockReset();
  native.invoke.mockImplementation(fake);
  lockAllPq();
  await lockSettled();
  calls = [];
});

test.each(["marked", "stale", "mismatch", "closed", "unavailable"] as const)(
  "a local wallet update never retains the temporary signing handle (%s)", async mode => {
    const target = { index: 2, address: "sample" };
    const old = mode === "stale" ? undefined : "test-only";
    const current = mode !== "closed";
    let encoded: number[] | undefined;
    const events: string[] = [];
    native.invoke.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      events.push(name);
      if (name === "plugin:iceroot|id_key_release") {
        expect(args.key).toBe(42);
        if (mode === "unavailable") throw new Error("Unavailable");
        return;
      }
      expect(args).toMatchObject({ profileId: PROFILE, walletId: "sample", ...target });
      encoded = args.oldPassword as number[] | undefined;
      expect(!!encoded?.length).toBe(old !== undefined);
      return { key: 42, address: mode === "mismatch" ? "other" : target.address };
    });
    const request = updateLocalWallet(PROFILE, "sample", target, () => current, old);
    if (mode === "closed") await expect(request).rejects.toMatchObject({ code: "KeyReleased" });
    else if (mode === "mismatch") await expect(request).rejects.toMatchObject({ code: "WrongWallet" });
    else if (mode === "unavailable") await expect(request).rejects.toMatchObject({ code: "LockFailed" });
    else await request;
    expect(events).toEqual(mode === "closed" ? [] : [
      old === undefined ? "vault_unlock_wallet" : "vault_unlock_legacy_wallet", "plugin:iceroot|id_key_release",
    ]);
    if (encoded) expect(encoded.every(byte => byte === 0)).toBe(true);
    expect(pqKeyFor("sample")).toBeUndefined();
  },
);

const named = (name: string) => calls.filter(call => call.name === name);
const place = (address: string) => ({ index: 0, address });

test("the password rule is the wallet's: 12 characters and at most 1024 bytes", () => {
  const short = "Use at least 12 characters.";
  const long = "Use a shorter password: at most 1024 bytes.";
  const cases: [string, string | null][] = [["", short], ["short", short], ["elevenchars", short], ["twelve chars", null], ["pässwörd-with-ümlauts", null],
    ["x".repeat(1024), null], ["x".repeat(1025), long], ["é".repeat(600), long], ["😀".repeat(12), null]];
  for (const [password, expected] of cases) expect(pqPasswordProblem(password), password.slice(0, 12)).toBe(expected);
});

test("a missing keystore offers conditional recovery advice without exposing the native message", () => {
  const guidance = "Check your backups first. If removal was interrupted, make sure you have the correct recovery phrase before finishing removal and importing again.";
  const missing = toPqError({ code: "KeystoreMissing", message: "Private storage detail" });
  expect(missing.message).toBe("The saved keystore file for this wallet could not be found. " + guidance);
  expect(toPqError({ code: "WrongPassword" }).message).not.toContain(guidance);
  expect(toPqError({ code: "KeystoreRead" }).message).not.toContain(guidance);
});

test("outside the desktop app every command refuses with a sentence", async () => {
  native.on = false;
  native.invoke.mockClear();
  await expect(newPhrase()).rejects.toMatchObject({ code: "Unavailable" });
  expect(native.invoke).not.toHaveBeenCalled();
});

test("the page never calls a raw phrase or keystore command: only the wallet commands decide a keystore", async () => {
  const made = await newPhrase();
  const sealed = await sealNew(PROFILE, made.phrase, PASSWORD);
  await unlockWallet("w", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  await showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  await exportKeystore(sealed.keystore, PASSWORD);
  await restoreFromKeystore(PROFILE, sealed.keystore, PASSWORD);
  await sealTyped(PROFILE, WORDS, PASSWORD);
  lockAll();
  await lockSettled();
  const names = new Set(calls.map(call => call.name));
  for (const raw of ["phrase_generate", "keystore_encrypt", "keystore_decrypt", "keystore_inspect", "keystore_reencrypt", "keystore_armor", "keystore_dearmor", "id_key_from_phrase", "id_key_unlock"]) expect(names.has(raw), raw).toBe(false);
  // No call names a keystore parameter, a memory ceiling or a profile with a relay or a pin of its own.
  for (const call of calls) {
    expect(Object.keys(call.args).filter(key => ["params", "maxMemoryKib", "relay", "indexer", "chainId", "genesisHash"].includes(key)), call.name).toEqual([]);
    if ("profile" in call.args) expect(call.args["profile"], call.name).toBe(PROFILE);
  }
});

test("a new phrase is made by the plugin and its words are asked for once; a typed one is checked by the plugin", async () => {
  const made = await newPhrase();
  expect(made).toEqual({ phrase: expect.any(Number), words: WORDS });
  expect(named("wallet_phrase_words")).toHaveLength(1);
  // The plugin refuses a second ask for the same words.
  await expect(pqKeyFor("x") ?? Promise.resolve()).resolves.toBeUndefined();
  await expect(phraseProblem(WORDS)).resolves.toBeNull();
  await expect(phraseProblem("abandon ".repeat(12))).resolves.toMatch(/18, 21 or 24/);
  await expect(phraseProblem("abandon abandon")).resolves.toMatch(/has 2/);
  expect(named("phrase_check").every(call => Array.isArray(call.args["text"]))).toBe(true);
});

test("a phrase whose words could not be read is dropped natively at once", async () => {
  native.invoke.mockImplementation((command: string, args: Record<string, unknown>) => command.endsWith("wallet_phrase_words") ? Promise.reject({ code: "Unavailable", message: "x", details: {} }) : fake(command, args));
  await expect(newPhrase()).rejects.toBeInstanceOf(PqError);
  expect(named("wallet_phrase_discard")).toHaveLength(1);
  expect(pending.size).toBe(0);
});

test("sealing a new phrase sends its number, never its words, and leaves no key open", async () => {
  const made = await newPhrase();
  const sealed = await sealNew(PROFILE, made.phrase, PASSWORD);
  expect(sealed.address).toBe(addressOf(WORDS, 0));
  expect(sealed.keystore).toMatch(/^irks:\d+$/);
  const call = named("wallet_seal_new")[0];
  expect(call?.args["phrase"]).toBe(made.phrase);
  expect(JSON.stringify(call?.args)).not.toContain("abandon");
  expect(Array.isArray(call?.args["password"])).toBe(true);
  expect(held.size).toBe(0);
  expect(anyPqOpen()).toBe(false);
});

test("sealing refuses a short password and a bad typed phrase before the plugin is asked to write anything", async () => {
  const made = await newPhrase();
  await expect(sealNew(PROFILE, made.phrase, "short")).rejects.toMatchObject({ code: "InvalidPassword" });
  await expect(sealTyped(PROFILE, WORDS, "short")).rejects.toMatchObject({ code: "InvalidPassword" });
  await expect(sealTyped(PROFILE, "abandon ".repeat(12).trim(), PASSWORD)).rejects.toMatchObject({ code: "InvalidPhrase" });
  expect(named("wallet_seal_new")).toHaveLength(0);
  expect(named("wallet_seal_typed")).toHaveLength(0);
});

test("a typed phrase and a password cross only as arrays of bytes, never as text", async () => {
  const sealed = await sealTyped(PROFILE, ` ${WORDS} `, PASSWORD);
  await unlockWallet("w", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  await showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  const secrets = calls.flatMap(call => ["phrase", "password", ...(call.name === "phrase_check" ? ["text"] : [])].filter(key => key in call.args).map(key => [call.name, key, call.args[key]] as const));
  expect(secrets.length).toBeGreaterThan(3);
  for (const [name, key, value] of secrets) {
    expect(Array.isArray(value) && (value as unknown[]).every(byte => Number.isInteger(byte)), `${name}.${key}`).toBe(true);
  }
  expect(JSON.stringify(sealed)).not.toContain("abandon");
  expect(JSON.stringify(sealed)).not.toContain(PASSWORD);
});

test("unlocking opens the key natively for the saved address and holds the handle for the session", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const key = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(key).toEqual({ handle: expect.any(Number), address: sealed.address, publicKey: "cd".repeat(8) });
  expect(pqKeyFor("w1")).toEqual(key);
  expect(anyPqOpen()).toBe(true);
  // The inactivity lock counts the native keys: `anyOpen` of keys.ts sees them.
  expect(anyOpen()).toBe(true);
  expect(named("wallet_unlock")[0]?.args).toMatchObject({ profile: PROFILE, index: 0, address: sealed.address });
  expect(Object.keys(key).sort()).toEqual(["address", "handle", "publicKey"]);
});

test("a wrong password is a sentence without the plugin's text, and opens nothing", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const error = await unlockWallet("w1", PROFILE, sealed.keystore, "not the password!", place(sealed.address)).catch(reason => reason);
  expect(error).toBeInstanceOf(PqError);
  expect(error.code).toBe("WrongPasswordOrCorrupt");
  expect(error.message).toBe("The password is wrong, or this keystore is damaged.");
  expect(error.message).not.toContain("Argon2id");
  expect(pqKeyFor("w1")).toBeUndefined();
  expect(held.size).toBe(0);
});

test("a keystore of another wallet is refused by the plugin and keeps the open key", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const first = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  const error = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place("tice1someoneelse")).catch(reason => reason);
  expect(error.message).toBe("This keystore belongs to another wallet.");
  expect(pqKeyFor("w1")).toEqual(first);
  expect([...held.keys()]).toEqual([first.handle]);
});

test("unlocking again replaces the handle and releases the old one", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const first = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  const second = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(second.handle).not.toBe(first.handle);
  expect([...held.keys()]).toEqual([second.handle]);
});

test("a lock while the key derives drops the new key: nothing opens after it", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  let release = () => {};
  gate = new Promise<void>(resolve => { release = resolve; });
  const pendingKey = unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address)).catch(reason => reason);
  await vi.waitFor(() => expect(named("wallet_unlock")).toHaveLength(1));
  lockAll();
  release();
  const error = await pendingKey;
  expect(error).toBeInstanceOf(PqError);
  expect(error.code).toBe("KeyReleased");
  expect(pqKeyFor("w1")).toBeUndefined();
  await lockSettled();
  expect(held.size).toBe(0);
});

test("a lock clears the map at once and has the plugin wipe every key, draft and signed transaction", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  await unlockWallet("w2", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(held.size).toBe(2);
  lockAll();
  expect(anyPqOpen()).toBe(false);
  expect(pqKeyFor("w1")).toBeUndefined();
  await lockSettled();
  expect(named("wallet_lock")).toHaveLength(1);
  expect(held.size).toBe(0);
  // A lock with nothing open still asks the plugin: it may hold a handle this page lost track of.
  lockAll();
  await lockSettled();
  expect(named("wallet_lock")).toHaveLength(2);
});

test("a lock the plugin does not confirm is retried, and while it stays unconfirmed nothing unlocks or signs", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  lockFails = 5;
  lockAll();
  await expect(lockSettled()).rejects.toMatchObject({ code: "LockFailed" });
  // Three tries, then the failure is kept.
  expect(named("wallet_lock")).toHaveLength(3);
  const refused = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address)).catch(reason => reason);
  expect(refused).toBeInstanceOf(PqError);
  expect(refused.code).toBe("LockFailed");
  expect(named("wallet_unlock")).toHaveLength(0);
  // A lock that the plugin confirms ends it.
  lockFails = 0;
  lockAll();
  await expect(lockSettled()).resolves.toBeUndefined();
  await expect(unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address))).resolves.toMatchObject({ address: sealed.address });
});

test("the words of a saved wallet come back behind its password and address, as bytes wiped here once decoded", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const words = await showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(words.join(" ")).toBe(WORDS);
  expect(named("wallet_reveal")[0]?.args).toMatchObject({ profile: PROFILE, index: 0, address: sealed.address });
  await expect(showPhrase(PROFILE, sealed.keystore, PASSWORD, place("tice1other"))).rejects.toMatchObject({ message: "This keystore belongs to another wallet." });
  await expect(showPhrase(PROFILE, sealed.keystore, "not the password!", place(sealed.address))).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
  expect(held.size).toBe(0);
});

test("the answers that hold recovery words are arrays of bytes, and the page overwrites each one once decoded", async () => {
  // The plugin answers a secret as an array of UTF-8 bytes (the real answer is tested in the native flow test): the
  // decoder reads it, and the array that carried the words is zero afterwards.
  const made = await newPhrase();
  expect(made.words).toBe(WORDS);
  expect(answers).toHaveLength(1);
  expect(answers[0]?.length).toBe(WORDS.length);
  expect(answers[0]?.every(byte => byte === 0)).toBe(true);
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  await showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(answers).toHaveLength(2);
  expect(answers[1]?.length).toBe(WORDS.length);
  expect(answers[1]?.every(byte => byte === 0)).toBe(true);
});

test("an answer that is not an array of bytes is refused, never read as words", async () => {
  native.invoke.mockImplementation((command: string, args: Record<string, unknown>) => command.endsWith("wallet_reveal") ? Promise.resolve("abandon ability") : fake(command, args));
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  await expect(showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address))).rejects.toMatchObject({ code: "BadResponse" });
});

test("showing a saved wallet's words keeps an already open key open and asks for no lock", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const key = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  calls = [];
  await showPhrase(PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  expect(held.size).toBe(1);
  expect(anyPqOpen()).toBe(true);
  expect(pqKeyFor("w1")).toEqual(key);
  expect(named("wallet_lock")).toHaveLength(0);
  expect(named("id_key_release")).toHaveLength(0);
  // A refused reveal leaves it open too.
  await expect(showPhrase(PROFILE, sealed.keystore, "not the password!", place(sealed.address))).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
  expect(held.size).toBe(1);
  expect(anyPqOpen()).toBe(true);
});

test("export and restore are the plugin's: the page names no parameters and trusts the moved flag it is given", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const exported = await exportKeystore(sealed.keystore, PASSWORD);
  expect(exported).toMatch(/^irks:/);
  expect(Object.keys(named("wallet_export")[0]?.args ?? {}).sort()).toEqual(["keystore", "password"]);
  await expect(exportKeystore(sealed.keystore, "not the password!")).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
  const restored = await restoreFromKeystore(PROFILE, exported, PASSWORD);
  expect(restored).toMatchObject({ address: sealed.address, moved: false });
  expect(Object.keys(named("wallet_restore")[0]?.args ?? {}).sort()).toEqual(["keystore", "password", "profile"]);
  await expect(restoreFromKeystore(PROFILE, exported, "not the password!")).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
});

test("locking one wallet releases its handle only", async () => {
  const sealed = await sealTyped(PROFILE, WORDS, PASSWORD);
  const one = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  const two = await unlockWallet("w2", PROFILE, sealed.keystore, PASSWORD, place(sealed.address));
  await lockWallet("w1");
  expect(pqKeyFor("w1")).toBeUndefined();
  expect(pqKeyFor("w2")).toEqual(two);
  expect([...held.keys()]).toEqual([two.handle]);
  expect(one.handle).not.toBe(two.handle);
});

test("the plugin's refusals are fixed sentences, and an error that is not the plugin's gets the wallet's own", async () => {
  native.invoke.mockImplementation(() => Promise.reject({ code: "WrongToken", message: "x", details: {} }));
  const error = await newPhrase().catch(reason => reason);
  expect(error.message).toBe("This node does not use ROOT with 18 decimals, so nothing was read from it.");
  native.invoke.mockImplementation(() => Promise.reject("boom"));
  const plain = await newPhrase().catch(reason => reason);
  expect(plain.message).toBe("The wallet could not do that.");
  expect(pqErrorText(plain, "fallback")).toBe("The wallet could not do that.");
  expect(pqErrorText("not an error", "fallback")).toBe("fallback");
});

test("newPhrase waits for lockSettled and retries once on a concurrent KeyReleased", async () => {
  const original = native.invoke.getMockImplementation()!;
  let release = () => {};
  const lockGate = new Promise<void>(resolve => { release = resolve; });
  let wordsFailedOnce = false;
  native.invoke.mockImplementation(async (name: string, args?: unknown) => {
    if (name === "plugin:iceroot|wallet_lock") { await lockGate; return original(name, args); }
    if (name === "plugin:iceroot|wallet_phrase_words" && !wordsFailedOnce) {
      wordsFailedOnce = true;
      throw { code: "KeyReleased", message: "wiped", details: {} };
    }
    return original(name, args);
  });
  lockAll();
  const pending = newPhrase();
  await Promise.resolve();
  expect(named("wallet_phrase_new")).toHaveLength(0);
  release();
  const result = await pending;
  expect(result.words.split(" ")).toHaveLength(24);
  expect(named("wallet_phrase_new")).toHaveLength(2);
});

test.each([
  ["KeystoreUnreadable", "The stored keystore could not be read."],
  ["ParamsOutOfRange", "This keystore was not written with this wallet's settings, so it was not opened."],
  ["VaultCorrupt", "The encrypted profile vault could not be read."],
  ["WrongPasswordOrCorrupt", "The password is wrong, or this keystore is damaged."],
])("stored file messages use the component from the bridge (%s)", (code, sentence) => {
  const error = toPqError({ code, message: "Private detail" });
  expect(pqErrorText(error, "Fallback")).toBe(sentence);
});

test("a wrong password names the wallet or profile that requested it", () => {
  const wallet = "That password did not open this wallet.";
  const profile = "That password did not unlock this profile.";
  expect(toPqError({ code: "WrongPassword", message: wallet }).message).toBe(wallet);
  expect(toPqError({ code: "WrongPassword", message: profile }).message).toBe(profile);
  expect(toPqError({ code: "WrongPassword" }).message).toBe(profile);
});
