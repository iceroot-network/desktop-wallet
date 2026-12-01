import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_KEYSTORE_CHARS, keystoresPersist, loadKeystore, removeAllKeystores, removeKeystore, removeProfileKeystores, saveKeystore } from "./keystores";
// The Rust side, as text through Vite's `?raw` import, to check both ceilings agree.
import rustText from "../src-tauri/src/lib.rs?raw";
import { KEYSTORE as keystore } from "./test/keystore";

// Keystores go through Tauri's `invoke` in the native app and stay in memory in the browser
// preview; `invoke` is replaced here, and localStorage is stubbed to catch any write.
const bridge = vi.hoisted(() => ({ native: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => bridge.native, invoke: bridge.invoke }));

const setItem = vi.fn();

beforeEach(() => {
  bridge.native = false; bridge.invoke.mockReset(); setItem.mockReset();
  vi.stubGlobal("window", { localStorage: { getItem: () => null, setItem } });
});
afterEach(async () => { bridge.native = false; await removeAllKeystores(); vi.unstubAllGlobals(); });

test("saves, loads and removes through the native commands with both ids", async () => {
  bridge.native = true;
  bridge.invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(keystore).mockResolvedValue(undefined);
  expect(keystoresPersist()).toBe(true);
  await saveKeystore("profile", "wallet", keystore);
  await expect(loadKeystore("profile", "wallet")).resolves.toBe(keystore);
  await removeKeystore("profile", "wallet");
  await removeProfileKeystores("profile");
  await removeAllKeystores();
  expect(bridge.invoke.mock.calls).toEqual([
    ["save_keystore", { profileId: "profile", walletId: "wallet", keystore }],
    ["load_keystore", { profileId: "profile", walletId: "wallet" }],
    ["remove_keystore", { profileId: "profile", walletId: "wallet" }],
    ["remove_profile_keystores", { profileId: "profile" }],
    ["remove_all_keystores"]
  ]);
});

test("a native command's refusal reaches the screens as an Error with its text", async () => {
  bridge.native = true;
  // Tauri rejects with the command's error text as a plain string.
  bridge.invoke.mockRejectedValue("Could not save the keystore: Access is denied. (os error 5)");
  for (const call of [() => saveKeystore("profile", "wallet", keystore), () => loadKeystore("profile", "wallet"), () => removeKeystore("profile", "wallet"), () => removeProfileKeystores("profile"), () => removeAllKeystores()]) {
    const reason = await call().then(() => null, (error: unknown) => error);
    expect(reason).toBeInstanceOf(Error);
    expect((reason as Error).message).toBe("Could not save the keystore: Access is denied. (os error 5)");
  }
});

test("refuses text that is not a keystore before anything is written", async () => {
  bridge.native = true;
  const phrase = "abandon ability able about above absent absorb abstract absurd abuse access accident";
  for (const text of [phrase, "irks:a b", "irks:", "IRKS:abc", `irks:${"a".repeat(MAX_KEYSTORE_CHARS)}`]) {
    await expect(saveKeystore("profile", "wallet", text)).rejects.toThrow("not a wallet keystore");
  }
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("refuses a stored text that is not a keystore", async () => {
  bridge.native = true;
  bridge.invoke.mockResolvedValue("{\"phrase\":\"abandon\"}");
  await expect(loadKeystore("profile", "wallet")).rejects.toThrow("could not be read");
  bridge.invoke.mockResolvedValue(null);
  await expect(loadKeystore("profile", "wallet")).resolves.toBeNull();
});

test("the browser preview keeps keystores in memory only, never in localStorage", async () => {
  expect(keystoresPersist()).toBe(false);
  await saveKeystore("profile", "wallet", keystore);
  await saveKeystore("other", "wallet", keystore);
  await expect(loadKeystore("profile", "wallet")).resolves.toBe(keystore);
  // The same text again is the keystore it already has; other text never replaces it.
  await expect(saveKeystore("profile", "wallet", keystore)).resolves.toBeUndefined();
  await expect(saveKeystore("profile", "wallet", `irks:${"Zz".repeat(20)}`)).rejects.toThrow("already has a keystore");
  await expect(loadKeystore("profile", "wallet")).resolves.toBe(keystore);
  await removeProfileKeystores("profile");
  await expect(loadKeystore("profile", "wallet")).resolves.toBeNull();
  await expect(loadKeystore("other", "wallet")).resolves.toBe(keystore);
  expect(setItem).not.toHaveBeenCalled();
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("the TypeScript and Rust ceilings agree", () => {
  expect(MAX_KEYSTORE_CHARS).toBe(1024);
  expect(rustText).toContain("const MAX_KEYSTORE_CHARS: usize = 1_024;");
});

/** The readable start of a keystore's text form: magic, format version, KDF and Argon2id cost parameters (big-endian). Read-only; the rest is the salt, the nonce and the sealed payload. */
function header(text: string) {
  const bytes = Uint8Array.from(atob(text.slice("irks:".length).replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return { magic: new TextDecoder().decode(bytes.slice(0, 4)), version: bytes[4], kdf: bytes[5], memoryKib: view.getUint32(6), iterations: view.getUint32(10), parallelism: view.getUint32(14), bytes: bytes.length };
}

test("the keystore these tests save is in the frozen format: version 1, Argon2id with the web preset's cost", () => {
  expect(header(keystore)).toEqual({ magic: "IRKS", version: 1, kdf: 1, memoryKib: 65536, iterations: 4, parallelism: 4, bytes: 108 });
});
