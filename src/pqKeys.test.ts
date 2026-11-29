import { beforeEach, expect, test, vi } from "vitest";
import { lockAll } from "./keys";
import { anyPqOpen, exportKeystore, KEYSTORE_PRESETS, lockAllPq, lockWallet, newPhrase, passwordProblem as pqPasswordProblem, phraseProblem, pqErrorText, pqKeyFor, pqProfileJson, PqError, restoreFromKeystore, sealWallet, showPhrase, unlockWallet, weakerThanDesktop } from "./pqKeys";
import { passwordProblem as keysPasswordProblem } from "./keys";

// The plugin's commands are replaced by a fake that keeps what the real plugin keeps: held keys by
// number, keystores as hex with their header, and refusals shaped as the plugin's `{ code, message }`.
// The real commands are tested natively in the plugin's own crate; this file tests how the wallet uses
// them: which command, with what arguments, in what order, and what it keeps.
const native = vi.hoisted(() => ({ on: true, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => native.on, invoke: native.invoke }));

const PROFILE = pqProfileJson({ kind: "custom", relay: "http://127.0.0.1:27669/api" });
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
const PASSWORD = "correct horse battery";
const text = (bytes: unknown) => new TextDecoder().decode(Uint8Array.from(bytes as number[]));

type Held = { phrase: string; index: number };
type Store = { phrase: string; password: string; params: { memoryKib: number; iterations: number; parallelism: number }; kind: string };
let nextHandle = 1;
let held = new Map<number, Held>();
let stores = new Map<string, Store>();
let calls: { name: string; args: Record<string, unknown> }[] = [];
let gate: Promise<void> | null = null;

const addressOf = (phrase: string, index: number) => `tice1q${[...phrase].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 1_000_003, 7).toString(36)}x${index}`;
const refuse = (code: string, message: string) => Promise.reject({ code, message, details: {} });

function fake(command: string, args: Record<string, unknown>): Promise<unknown> {
  const name = command.replace("plugin:iceroot|", "");
  calls.push({ name, args });
  switch (name) {
    case "phrase_generate": return Promise.resolve(WORDS);
    case "phrase_check": {
      const words = text(args["text"]).trim().split(/\s+/);
      return Promise.resolve(JSON.stringify(words.length === 24 ? { ok: true, words: 24 } : { ok: false, words: words.length, reason: words.length === 12 ? "too-short" : "word-count" }));
    }
    case "id_key_from_phrase": {
      const phrase = text(args["phrase"]);
      const handle = nextHandle++;
      held.set(handle, { phrase, index: args["index"] as number });
      return Promise.resolve({ key: handle, address: addressOf(phrase, args["index"] as number), publicKey: "ab".repeat(8) });
    }
    case "keystore_encrypt": {
      const hex = `0${stores.size}`.padStart(8, "0").repeat(2);
      stores.set(hex, { phrase: text(args["phrase"]), password: text(args["password"]), params: JSON.parse(args["params"] as string), kind: "bip39-entropy" });
      return Promise.resolve(hex);
    }
    case "keystore_armor": return Promise.resolve(`irks:${args["keystore"] as string}`);
    case "keystore_dearmor": return Promise.resolve((args["text"] as string).replace(/^irks:/, ""));
    case "keystore_inspect": {
      const store = stores.get(args["keystore"] as string);
      return store ? Promise.resolve(JSON.stringify({ ...store.params, payloadKind: store.kind })) : refuse("InvalidKeystore", "not a keystore");
    }
    case "id_key_unlock": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "password wrong or keystore corrupt: Argon2id said so");
      const handle = nextHandle++;
      held.set(handle, { phrase: store.phrase, index: args["index"] as number });
      const answer = { key: handle, address: addressOf(store.phrase, args["index"] as number), publicKey: "cd".repeat(8) };
      return gate ? gate.then(() => answer) : Promise.resolve(answer);
    }
    case "id_key_release": held.delete(args["key"] as number); return Promise.resolve(null);
    case "keystore_decrypt": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "wrong");
      return Promise.resolve(Array.from(new TextEncoder().encode(store.phrase)));
    }
    case "keystore_reencrypt": {
      const store = stores.get(args["keystore"] as string);
      if (!store || store.password !== text(args["password"])) return refuse("WrongPasswordOrCorrupt", "wrong");
      const hex = `${stores.size}`.padStart(8, "0").repeat(2);
      stores.set(hex, { ...store, params: JSON.parse(args["params"] as string) });
      return Promise.resolve(hex);
    }
    default: return refuse("InvalidArgument", `no command ${name}`);
  }
}

beforeEach(() => {
  native.on = true; nextHandle = 1; held = new Map(); stores = new Map(); calls = []; gate = null;
  native.invoke.mockReset();
  native.invoke.mockImplementation(fake);
  lockAllPq();
  calls = [];
});

const named = (name: string) => calls.filter(call => call.name === name);

test("the presets are the keystore crate's: desktop 256 MiB x3 x4, mobile 128 MiB x3 x4, web 64 MiB x4 x4", () => {
  expect(KEYSTORE_PRESETS).toEqual({
    desktop: { memoryKib: 262_144, iterations: 3, parallelism: 4 },
    mobile: { memoryKib: 131_072, iterations: 3, parallelism: 4 },
    web: { memoryKib: 65_536, iterations: 4, parallelism: 4 }
  });
});

test("the password rule is the wallet's: 12 characters and at most 1024 bytes, as keys.ts says", () => {
  for (const password of ["", "short", "elevenchars", "twelve chars", "pässwörd-with-ümlauts", "x".repeat(1024), "x".repeat(1025), "é".repeat(600), "😀".repeat(12)]) {
    expect(pqPasswordProblem(password), password.slice(0, 12)).toBe(keysPasswordProblem(password));
  }
});

test("a profile for the keys names the relay and the pinned chain, and the older devnet has none", () => {
  expect(JSON.parse(pqProfileJson({ kind: "testnet", relay: "https://node.example.org:17669/api", indexer: "https://node.example.org:17670/api", nethash: "ab".repeat(32), chainId: "27668" }))).toEqual({
    id: "wallet", backend: "iceroot", api: { relays: ["https://node.example.org:17669/api"], indexer: "https://node.example.org:17670/api" },
    chain: { chainId: "27668", genesisHash: "ab".repeat(32) }, keyScheme: "slip10-mldsa65"
  });
  expect(JSON.parse(PROFILE).chain).toEqual({});
  expect(() => pqProfileJson({ kind: "devnet", relay: "http://127.0.0.1:6003/api" })).toThrow(PqError);
});

test("outside the desktop app every command refuses with a sentence", async () => {
  native.on = false;
  await expect(newPhrase()).rejects.toMatchObject({ code: "Unavailable" });
  expect(native.invoke).not.toHaveBeenCalled();
});

test("a new phrase comes from the plugin, and a typed one is checked by it with the words' own sentences", async () => {
  await expect(newPhrase()).resolves.toBe(WORDS);
  await expect(phraseProblem(WORDS)).resolves.toBeNull();
  await expect(phraseProblem("abandon ".repeat(12))).resolves.toMatch(/18, 21 or 24/);
  await expect(phraseProblem("abandon abandon")).resolves.toMatch(/has 2/);
  expect(named("phrase_check").every(call => Array.isArray(call.args["text"]))).toBe(true);
});

test("sealing writes the keystore at the desktop preset, opens it once more to the same address and leaves no key open", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  expect(sealed.address).toBe(addressOf(WORDS, 0));
  expect(sealed.keystore).toMatch(/^irks:[0-9a-f]+$/);
  expect(JSON.parse(named("keystore_encrypt")[0].args["params"] as string)).toEqual(KEYSTORE_PRESETS.desktop);
  expect(named("id_key_unlock")).toHaveLength(1);
  expect(held.size).toBe(0);
  expect(anyPqOpen()).toBe(false);
});

test("sealing refuses a short password and a bad phrase before any key is made", async () => {
  await expect(sealWallet(PROFILE, WORDS, "short")).rejects.toMatchObject({ code: "InvalidPassword" });
  await expect(sealWallet(PROFILE, "abandon ".repeat(12).trim(), PASSWORD)).rejects.toMatchObject({ code: "InvalidPhrase" });
  expect(named("id_key_from_phrase")).toHaveLength(0);
  expect(named("keystore_encrypt")).toHaveLength(0);
});

test("a phrase and a password cross only as arrays of bytes, never as text", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  await unlockWallet("w", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  await showPhrase(PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  const secrets = calls.flatMap(call => ["phrase", "password", ...(call.name === "phrase_check" ? ["text"] : [])].filter(key => key in call.args).map(key => [call.name, key, call.args[key]] as const));
  expect(secrets.length).toBeGreaterThan(6);
  for (const [name, key, value] of secrets) {
    expect(Array.isArray(value) && (value as unknown[]).every(byte => Number.isInteger(byte)), `${name}.${key}`).toBe(true);
  }
  // Nothing the page holds or is returned names the phrase or the password.
  expect(JSON.stringify(sealed)).not.toContain("abandon");
  expect(JSON.stringify(sealed)).not.toContain(PASSWORD);
});

test("unlocking opens the key natively, checks the saved address and holds the handle for the session", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const key = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  expect(key).toEqual({ handle: expect.any(Number), address: sealed.address, publicKey: "cd".repeat(8) });
  expect(pqKeyFor("w1")).toEqual(key);
  expect(anyPqOpen()).toBe(true);
  expect(named("id_key_unlock").at(-1)?.args["maxMemoryKib"]).toBe(262_144);
  expect(Object.keys(key).sort()).toEqual(["address", "handle", "publicKey"]);
});

test("a wrong password is a sentence without the plugin's text, and opens nothing", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const error = await unlockWallet("w1", PROFILE, sealed.keystore, "not the password!", { index: 0, address: sealed.address }).catch(reason => reason);
  expect(error).toBeInstanceOf(PqError);
  expect(error.code).toBe("WrongPasswordOrCorrupt");
  expect(error.message).toBe("The password is wrong, or this keystore is damaged.");
  expect(error.message).not.toContain("Argon2id");
  expect(pqKeyFor("w1")).toBeUndefined();
  expect(held.size).toBe(0);
});

test("a keystore of another wallet releases the key it opened and keeps the open one", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const first = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  const error = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: "tice1someoneelse" }).catch(reason => reason);
  expect(error.message).toBe("This keystore belongs to another wallet.");
  expect(pqKeyFor("w1")).toEqual(first);
  expect([...held.keys()]).toEqual([first.handle]);
});

test("unlocking again replaces the handle and releases the old one", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const first = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  const second = await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  expect(second.handle).not.toBe(first.handle);
  expect([...held.keys()]).toEqual([second.handle]);
});

test("a header that is not a preset of the format, or holds another payload, is refused before any derivation", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const hex = sealed.keystore.replace("irks:", "");
  const store = stores.get(hex) as Store;
  for (const edited of [{ ...store, params: { ...store.params, memoryKib: 524_288 } }, { ...store, params: { ...store.params, iterations: 9 } }, { ...store, kind: "ml-dsa-65-seed" }]) {
    stores.set(hex, edited);
    calls = [];
    await expect(unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address })).rejects.toMatchObject({ code: "ParamsOutOfRange" });
    await expect(showPhrase(PROFILE, sealed.keystore, PASSWORD)).rejects.toMatchObject({ code: "ParamsOutOfRange" });
    await expect(exportKeystore(sealed.keystore, PASSWORD)).rejects.toMatchObject({ code: "ParamsOutOfRange" });
    expect(named("id_key_unlock")).toHaveLength(0);
    expect(named("keystore_decrypt")).toHaveLength(0);
    expect(named("keystore_reencrypt")).toHaveLength(0);
  }
});

test("the holder's lock (lockAll of keys.ts) releases every open key and empties the session", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  await unlockWallet("w2", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  expect(held.size).toBe(2);
  calls = [];
  lockAll();
  expect(anyPqOpen()).toBe(false);
  expect(pqKeyFor("w1")).toBeUndefined();
  await vi.waitFor(() => expect(held.size).toBe(0));
  expect(named("id_key_release")).toHaveLength(2);
});

test("a lock while the key derives drops the new key and signs nothing", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  let finish = () => {};
  gate = new Promise<void>(resolve => { finish = resolve; });
  const pending = unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  await vi.waitFor(() => expect(named("id_key_unlock").length).toBeGreaterThan(1));
  // The auto-lock fires now; then the derivation answers.
  lockAll();
  finish();
  await expect(pending).rejects.toMatchObject({ code: "KeyReleased" });
  expect(pqKeyFor("w1")).toBeUndefined();
  await vi.waitFor(() => expect(held.size).toBe(0));
});

test("locking one wallet releases only its key", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  await unlockWallet("w1", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  const other = await unlockWallet("w2", PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  await lockWallet("w1");
  expect(pqKeyFor("w1")).toBeUndefined();
  expect(pqKeyFor("w2")).toEqual(other);
  expect([...held.keys()]).toEqual([other.handle]);
});

test("the backup shows the 24 words again behind the password, and only for the saved address", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const words = await showPhrase(PROFILE, sealed.keystore, PASSWORD, { index: 0, address: sealed.address });
  expect(words.join(" ")).toBe(WORDS);
  expect(words).toHaveLength(24);
  expect(held.size).toBe(0);
  await expect(showPhrase(PROFILE, sealed.keystore, PASSWORD, { index: 0, address: "tice1other" })).rejects.toMatchObject({ message: "This keystore belongs to another wallet." });
  await expect(showPhrase(PROFILE, sealed.keystore, "not the password!")).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
  expect(held.size).toBe(0);
});

test("exporting re-encrypts at the web preset under the same password, and the result opens at that preset", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const exported = await exportKeystore(sealed.keystore, PASSWORD);
  expect(JSON.parse(named("keystore_reencrypt")[0].args["params"] as string)).toEqual(KEYSTORE_PRESETS.web);
  expect(exported).not.toBe(sealed.keystore);
  const key = await unlockWallet("w9", PROFILE, exported, PASSWORD, { index: 0, address: sealed.address });
  expect(key.address).toBe(sealed.address);
  await expect(exportKeystore(sealed.keystore, "not the password!")).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
});

test("restoring from a keystore moves a weaker one to the desktop preset and leaves a desktop one alone", async () => {
  const sealed = await sealWallet(PROFILE, WORDS, PASSWORD);
  const web = await exportKeystore(sealed.keystore, PASSWORD);
  calls = [];
  const same = await restoreFromKeystore(PROFILE, sealed.keystore, PASSWORD);
  expect(same).toEqual({ address: sealed.address, publicKey: "cd".repeat(8), keystore: sealed.keystore, moved: false });
  expect(named("keystore_reencrypt")).toHaveLength(0);
  const moved = await restoreFromKeystore(PROFILE, web, PASSWORD);
  expect(moved.moved).toBe(true);
  expect(moved.address).toBe(sealed.address);
  expect(JSON.parse(named("keystore_reencrypt")[0].args["params"] as string)).toEqual(KEYSTORE_PRESETS.desktop);
  expect(held.size).toBe(0);
  await expect(restoreFromKeystore(PROFILE, web, "not the password!")).rejects.toMatchObject({ code: "WrongPasswordOrCorrupt" });
});

test("weaker means less memory, or the same memory with fewer passes: a keystore never moves to less memory", () => {
  expect(weakerThanDesktop(KEYSTORE_PRESETS.web)).toBe(true);
  expect(weakerThanDesktop(KEYSTORE_PRESETS.mobile)).toBe(true);
  expect(weakerThanDesktop(KEYSTORE_PRESETS.desktop)).toBe(false);
  expect(weakerThanDesktop({ memoryKib: 262_144, iterations: 2, parallelism: 4 })).toBe(true);
  expect(weakerThanDesktop({ memoryKib: 524_288, iterations: 2, parallelism: 4 })).toBe(false);
});

test("errors name no secret and no node or plugin text beyond the SDK's fixed message", async () => {
  native.invoke.mockImplementation(() => Promise.reject({ code: "SomethingNew", message: "fixed sdk message", details: {} }));
  const error = await newPhrase().catch(reason => reason);
  expect(error).toBeInstanceOf(PqError);
  expect(pqErrorText(error, "x")).toBe("fixed sdk message");
  native.invoke.mockImplementation(() => Promise.reject("a plain string"));
  const plain = await newPhrase().catch(reason => reason);
  expect(plain.message).toBe("The wallet could not do that.");
  expect(pqErrorText(undefined, "fallback")).toBe("fallback");
});
