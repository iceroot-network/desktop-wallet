import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadAppState, saveAppState, type AppState, type WalletReference } from "./storage";
import { defaultNetwork } from "./network";
import cases from "./test/alert-rules.json";

// The alert rule a wallet reference may hold. src/test/alert-rules.json lists rules each validator
// accepts or refuses; `alert_rules_follow_the_shared_cases` in src-tauri/src/lib.rs reads the same
// file. The refusals of an unknown key and of a `null` bound are also written out here, so they hold
// whatever the shared file lists.
//
// Storage writes through Tauri's `invoke` in the native app and to localStorage in the browser
// preview; both are replaced here, and the native side keeps what it was given as JSON text.
const bridge = vi.hoisted(() => ({ native: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => bridge.native, invoke: bridge.invoke }));

let saved: string | null;
let native: string | null;
beforeEach(() => {
  saved = null; native = null; bridge.native = false; bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (command: string, args?: { state: unknown }) => {
    if (command === "save_app_state") { native = JSON.stringify(args?.state); return args?.state; }
    if (command === "load_app_state") return native === null ? null : JSON.parse(native);
    throw new Error(`unexpected command ${command}`);
  });
  vi.stubGlobal("window", { localStorage: { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } } });
});
afterEach(() => { vi.unstubAllGlobals(); });

const ADDRESS = "dZ1W1GsDCSyhR148oMhuHy3PkhnnSGCqVn";
const phraseWallet = (): WalletReference => ({ id: "w1", name: "Signing", kind: "phrase", address: ADDRESS, createdAt: "2026-09-25T00:00:00.000Z", index: 1, publicKey: `02${"ab".repeat(32)}` });
const watchWallet = (): WalletReference => ({ id: "w1", name: "Tracked", kind: "watch", address: ADDRESS, createdAt: "2026-09-25T00:00:00.000Z" });

/** `wallet` holding `rule` as its `alerts`, whatever the rule's shape. */
function withRule(wallet: WalletReference, rule: unknown): WalletReference {
  return Object.assign<WalletReference, { alerts: unknown }>(wallet, { alerts: rule });
}

function profileWith(wallet: WalletReference): AppState {
  return { version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Profile", avatarId: null, backgroundId: "roots", backgroundMotion: false, createdAt: "2026-01-01", network: { ...defaultNetwork, nethash: "ab".repeat(32) }, currency: "USD", hideBalances: false, selectedWalletId: wallet.id, wallets: [wallet], contacts: [] }] };
}

/** Saves `state` and loads it again: in the browser preview, then through the native commands. */
async function roundTrips(state: AppState): Promise<unknown[]> {
  const kept: unknown[] = [];
  bridge.native = false;
  await saveAppState(state);
  kept.push((await loadAppState()).userProfiles[0].wallets[0].alerts);
  bridge.native = true;
  await saveAppState(state);
  kept.push((await loadAppState()).userProfiles[0].wallets[0].alerts);
  bridge.native = false;
  return kept;
}

/** Whether `state` is refused before anything is written, in the browser preview and natively, and refused when read back from either. */
async function expectRefused(state: AppState) {
  saved = null; native = null; bridge.invoke.mockClear();
  bridge.native = false;
  await expect(saveAppState(state)).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBeNull();
  bridge.native = true;
  await expect(saveAppState(state)).rejects.toThrow("Invalid wallet reference");
  expect(bridge.invoke).not.toHaveBeenCalled();
  // A file that already holds it is refused on load too.
  const text = JSON.stringify(state);
  native = text;
  await expect(loadAppState()).rejects.toThrow("Invalid wallet reference");
  bridge.native = false;
  saved = text;
  await expect(loadAppState()).rejects.toThrow("Invalid wallet reference");
}

test("the shared cases list rules to accept and rules to refuse", () => {
  expect(cases.accepted.length).toBeGreaterThan(0);
  expect(cases.refused.length).toBeGreaterThan(0);
});

test("every accepted rule round-trips on a phrase and a tracked wallet, in the preview and natively", async () => {
  for (const rule of cases.accepted) {
    for (const wallet of [phraseWallet(), watchWallet()]) {
      expect(await roundTrips(profileWith(withRule(wallet, rule)))).toEqual([rule, rule]);
    }
  }
});

test("every refused rule is refused on a phrase and a tracked wallet before anything is written", async () => {
  for (const rule of cases.refused) {
    for (const wallet of [phraseWallet(), watchWallet()]) await expectRefused(profileWith(withRule(wallet, rule)));
  }
});

test("a rule with a key of its own, or with a null bound, is refused, while the plain rule loads", async () => {
  const plain = { direction: "both", minUnits: "1" };
  for (const wallet of [phraseWallet(), watchWallet()]) {
    expect(await roundTrips(profileWith(withRule(wallet, plain)))).toEqual([plain, plain]);
    await expectRefused(profileWith(withRule(wallet, { direction: "both", minUnits: "1", note: "never saved" })));
    await expectRefused(profileWith(withRule(wallet, { direction: "both", minUnits: null, maxUnits: "5" })));
  }
});

test("a tracked wallet with a rule still holds no signing field", async () => {
  const rule = { direction: "both", minUnits: "1" };
  // The control: the same tracked wallet with its rule alone loads.
  expect(await roundTrips(profileWith(withRule(watchWallet(), rule)))).toEqual([rule, rule]);
  for (const field of [{ index: 0 }, { publicKey: `02${"ab".repeat(32)}` }, { firstAddress: "dFirstAddress" }, { selection: "{}" }]) {
    await expectRefused(profileWith(withRule({ ...watchWallet(), ...field }, rule)));
  }
});

test("an entry of the removed workspace kind is refused with a rule too", async () => {
  const rule = { direction: "both", minUnits: "1" };
  await expectRefused(profileWith(withRule(Object.assign<WalletReference, { kind: string }>(watchWallet(), { kind: "workspace" }), rule)));
});

test("a file without rules loads, and saving it again writes the same text, with no alerts key", async () => {
  const text = JSON.stringify(profileWith(phraseWallet()));
  saved = text;
  const loaded = await loadAppState();
  expect(saved).toBe(text);
  expect(Object.hasOwn(loaded.userProfiles[0].wallets[0], "alerts")).toBe(false);
  await saveAppState(loaded);
  expect(saved).toBe(text);
  expect(saved).not.toContain("alerts");
});
