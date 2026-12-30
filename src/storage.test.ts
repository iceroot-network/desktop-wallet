import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nextPhrase } from "./test/phrases";
import { contactsAfterRemoval, loadAppState, parseProfileIndex, parseUserProfile, saveAppState, type AppState, type WalletReference } from "./storage";
import { walletIconIds } from "./walletIcons";
import { defaultNetwork } from "./network";
import { lockAll } from "./keys";
import indexFixture from "./test/fixtures/upgrade-0.1.10/app-state.json";
import vaultFixture from "./test/fixtures/upgrade-0.1.10/vault-payload.json";

// Storage writes through Tauri's `invoke` in the native app and to localStorage in the browser
// preview; both are replaced here so the test can read exactly what would be written.
const bridge = vi.hoisted(() => ({ native: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => bridge.native, invoke: bridge.invoke }));

test("numbered contact removal refuses a changed list or destination", () => {
  const first = { id: "first", name: "Desk", address: "one", note: "" };
  const second = { id: "second", name: "Desk", address: "two", note: "" };
  const reviewed = [first, second];
  expect(contactsAfterRemoval([{ ...first }, { ...second }], reviewed, second.id)).toEqual([first]);
  for (const changed of [[second, first], [second], [first, { ...second, address: "other" }], [first, { ...second, name: "Other" }]]) {
    expect(() => contactsAfterRemoval(changed, reviewed, second.id)).toThrow("Your changes could not be saved");
  }
  expect(() => contactsAfterRemoval(reviewed, reviewed, "unknown")).toThrow("Your changes could not be saved");
  expect(reviewed).toEqual([first, second]);
});

let saved: string | null;
beforeEach(() => {
  saved = null; bridge.native = false; bridge.invoke.mockReset();
  vi.stubGlobal("window", { localStorage: { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } } });
});
afterEach(() => { lockAll(); vi.unstubAllGlobals(); });

function profileWith(wallets: WalletReference[]): AppState {
  return { version: 2, theme: "dark", userProfiles: [{ id: "profile", name: "Profile", network: { ...defaultNetwork, nethash: "ab".repeat(32) }, createdAt: "2026-01-01", currency: "USD", hideBalances: false, selectedWalletId: wallets[0]?.id ?? null, contacts: [], wallets }] };
}

test("local names must already be valid when read from storage", () => {
  const [profile] = profileWith([]).userProfiles;
  expect(() => parseUserProfile({ ...profile, name: "Two\twords" })).toThrow();
  expect(parseUserProfile({ ...profile, name: "Two  words" }).name).toBe("Two  words");
});

test("the profile accepts 1,000 contacts and refuses the next entry", () => {
  const [profile] = profileWith([]).userProfiles;
  const contacts = Array.from({ length: 1001 }, (_, i) => ({
    id: `c${i}`, name: `Contact ${i}`, address: `dAddress${i}`, note: "",
  }));
  expect(parseUserProfile({ ...profile, contacts: contacts.slice(0, 1000) }).contacts).toHaveLength(1000);
  expect(() => parseUserProfile({ ...profile, contacts })).toThrow("Invalid contacts.");
});

test("contact portraits, presets and labels round-trip alongside contacts with automatic initials", async () => {
  const state = profileWith([]);
  const profile = state.userProfiles[0];
  const legacy = { id: "old", name: "Anna Lee", address: "dAnna", note: "No customization" };
  const portraits = Array.from({ length: 24 }, (_, i) => `avatar-${String(i + 1).padStart(2, "0")}`);
  const custom = [...portraits, ...walletIconIds, "AM", "A1", "2B", "09"].map((icon, i) => ({
    id: `c${i}`, name: `Contact ${i}`, address: `dAddress${i}`, note: "", icon,
  }));
  profile.contacts = [legacy, ...custom];
  await saveAppState(state);
  const [loaded] = (await loadAppState()).userProfiles;
  expect(loaded.contacts).toStrictEqual(profile.contacts);
  expect(loaded.contacts[0]).not.toHaveProperty("icon");
});

test("contacts reject malformed icons and extra fields before writing metadata", async () => {
  const state = profileWith([]);
  const profile = state.userProfiles[0];
  const contact = { id: "c", name: "Anna Lee", address: "dAnna", note: "" };
  for (const icon of [null, undefined, 1, {}, [], "", "A", "abc", "aa", "Ａ1", "01\n", "avatar-00", "avatar-1", "avatar-25", "../gem", "gem.svg", "unknown"]) {
    expect(() => parseUserProfile({ ...profile, contacts: [{ ...contact, icon }] })).toThrow("Invalid contact");
  }
  expect(() => parseUserProfile({ ...profile, contacts: [{ ...contact, icon: "gem", avatarId: "avatar-01" }] })).toThrow("Invalid contact");
  expect(() => parseUserProfile({ ...profile, contacts: [contact, { ...contact, icon: "gem" }] })).toThrow("Invalid contact");
  profile.contacts = [{ ...contact, icon: "avatar-25" }];
  await expect(saveAppState(state)).rejects.toThrow("Invalid contact");
  expect(saved).toBeNull();
  bridge.native = true;
  await expect(saveAppState(state)).rejects.toThrow("Invalid contact");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("wallet icons and the legacy greeting badge round-trip independently of the profile avatar and balance privacy", async () => {
  expect(new Set(walletIconIds).size).toBe(24);
  const wallets = [...walletIconIds, "AM", "A1", "2B", "09"].map((icon, i): WalletReference => ({
    id: `w${i}`, name: `Wallet ${i}`, kind: i % 2 ? "watch" : "phrase", address: `dAddress${i}`, createdAt: "2026-01-01", icon,
  }));
  const state = profileWith(wallets);
  const profile = state.userProfiles[0];
  profile.avatarId = "avatar-04";
  profile.badge = "AM";
  profile.hideName = true;
  await saveAppState(state);
  const [loaded] = (await loadAppState()).userProfiles;
  expect(loaded.wallets).toStrictEqual(wallets);
  expect(loaded).toMatchObject({ badge: "AM", avatarId: "avatar-04", hideName: true, hideBalances: false });
  profile.badge = "piggy-bank";
  profile.hideName = false;
  profile.hideBalances = true;
  await saveAppState(state);
  expect((await loadAppState()).userProfiles[0]).toMatchObject({ badge: "piggy-bank", avatarId: "avatar-04", hideName: false, hideBalances: true });
});

test("legacy metadata keeps its missing fields and public summaries refuse wallet-only preferences", () => {
  const wallet: WalletReference = { id: "w", name: "Watch", kind: "watch", address: "dAddress", createdAt: "2026-01-01" };
  const legacy = parseUserProfile(profileWith([wallet]).userProfiles[0]);
  expect(legacy).not.toHaveProperty("badge");
  expect(legacy).not.toHaveProperty("hideName");
  expect(legacy.wallets[0]).not.toHaveProperty("icon");
  const summary = { id: legacy.id, name: legacy.name, createdAt: legacy.createdAt, networkLabel: "Testnet", requiresMigration: false };
  const readSummary = (extra: Record<string, unknown>) =>
    parseProfileIndex({ version: 3, theme: "dark", profiles: [{ ...summary, ...extra }] }).profiles[0];
  expect(readSummary({})).not.toHaveProperty("hideName");
  for (const hideName of [false, true]) expect(readSummary({ hideName })).toMatchObject({ name: legacy.name, hideName });
  for (const extra of [{ badge: "AM" }, { icon: "gem" }, { hideName: null }, { hideName: undefined }, { hideName: "true" }, { hideName: 1 }]) {
    expect(() => readSummary(extra)).toThrow("Invalid profile summary");
  }
});

test("rejects malformed wallet icons, greeting badges and name privacy before any write", async () => {
  const wallet: WalletReference = { id: "w", name: "Watch", kind: "watch", address: "dAddress", createdAt: "2026-01-01" };
  const state = profileWith([wallet]);
  const profile = state.userProfiles[0];
  for (const bad of [null, undefined, 12, [], {}, "", "A", "ABC", "aM", "Ab", "Ａ1", "X ", "AM\n", "🚀", "avatar-02", "rocket.svg", "../vault"]) {
    expect(() => parseUserProfile({ ...profile, badge: bad })).toThrow("Invalid user profile");
    for (const kind of ["watch", "phrase"]) {
      expect(() => parseUserProfile({ ...profile, wallets: [{ ...wallet, kind, icon: bad }] })).toThrow("Invalid wallet reference");
    }
  }
  for (const hideName of [null, undefined, "true", 1, []]) {
    expect(() => parseUserProfile({ ...profile, hideName })).toThrow("Invalid user profile");
  }
  wallet.icon = "rocket";
  wallet.index = 0;
  await expect(saveAppState(state)).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBeNull();
  bridge.native = true;
  profile.badge = "invalid";
  await expect(saveAppState(state)).rejects.toThrow("Invalid user profile");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("writes addresses and indices while keys are open, never the phrase", async () => {
  const phrase = nextPhrase();
  const account = { address: "tice1qwallet", publicKey: "ab".repeat(8) };
  const state = profileWith([{ id: "wallet", name: "Wallet", kind: "phrase", address: account.address, publicKey: account.publicKey, index: 3, createdAt: "2026-01-01" }]);

  await saveAppState(state);
  expect(saved).not.toContain(phrase);
  expect(saved).not.toContain(phrase.split(" ").slice(0, 3).join(" "));
  expect((await loadAppState()).userProfiles[0].wallets[0]).toMatchObject({ kind: "phrase", address: account.address, publicKey: account.publicKey, index: 3 });

  bridge.native = true;
  await saveAppState(state);
  expect(bridge.invoke).toHaveBeenCalledWith("save_app_state", { state: expect.objectContaining({ version: 2 }) });
  expect(JSON.stringify(bridge.invoke.mock.calls)).not.toContain(phrase);
});

test("refuses a field it does not know, such as a phrase, before anything is written", async () => {
  const state = profileWith([{ id: "wallet", name: "Wallet", kind: "phrase", address: "dAddress", index: 0, createdAt: "2026-01-01" }]);
  Object.assign(state.userProfiles[0].wallets[0], { phrase: nextPhrase() });
  await expect(saveAppState(state)).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBeNull();
  bridge.native = true;
  await expect(saveAppState(state)).rejects.toThrow("Invalid wallet reference");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("keeps each wallet kind to its own fields", async () => {
  const cases: WalletReference[] = [
    { id: "w", name: "Signing", kind: "phrase", address: "", createdAt: "2026-01-01" },
    { id: "w", name: "Watch", kind: "watch", address: "dAddress", index: 0, createdAt: "2026-01-01" },
    { id: "w", name: "Watch", kind: "watch", address: "dAddress", publicKey: `02${"ab".repeat(32)}`, createdAt: "2026-01-01" },
    { id: "w", name: "Signing", kind: "phrase", address: "dAddress", publicKey: `02${"AB".repeat(32)}`, createdAt: "2026-01-01" },
    Object.assign<WalletReference, { kind: string }>({ id: "w", name: "Preview", kind: "watch", address: "dAddress", createdAt: "2026-01-01" }, { kind: "workspace" }),
    { id: "w", name: "Signing", kind: "phrase", address: "dAddress", index: 2 ** 31, createdAt: "2026-01-01" },
    { id: "w", name: "Signing", kind: "phrase", address: "dAddress", selection: "x".repeat(20_000), createdAt: "2026-01-01" },
  ];
  for (const wallet of cases) await expect(saveAppState(profileWith([wallet]))).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBeNull();
});

test("keeps a first address only on a phrase wallet above index 0, never its own", async () => {
  const next: WalletReference = { id: "w", name: "Next", kind: "phrase", address: "dAddress", index: 1, firstAddress: "dFirst", createdAt: "2026-01-01" };
  await saveAppState(profileWith([next]));
  expect((await loadAppState()).userProfiles[0].wallets[0]).toEqual(next);
  saved = null;
  const cases: WalletReference[] = [
    // A wallet at index 0 is its own first address.
    { ...next, index: 0 },
    // A wallet saved without an index counts as index 0.
    { id: "w", name: "No index", kind: "phrase", address: "dAddress", firstAddress: "dFirst", createdAt: "2026-01-01" },
    { ...next, firstAddress: "dAddress" },
    { ...next, firstAddress: "d First" },
    { ...next, firstAddress: "" },
    Object.assign({ ...next }, { firstAddress: 5 }),
    { id: "w", name: "Tracked", kind: "watch", address: "dAddress", firstAddress: "dFirst", createdAt: "2026-01-01" },
    Object.assign<WalletReference, { kind: string }>({ id: "w", name: "Preview", kind: "watch", address: "", firstAddress: "dFirst", createdAt: "2026-01-01" }, { kind: "workspace" }),
  ];
  for (const wallet of cases) await expect(saveAppState(profileWith([wallet]))).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBeNull();
  // A file holding one is refused as it is read, and left as it is.
  saved = JSON.stringify(profileWith([{ ...next, index: 0 }]));
  const original = saved;
  await expect(loadAppState()).rejects.toThrow("Invalid wallet reference");
  expect(saved).toBe(original);
});

test("refuses a wallet of a kind it does not know as it reads and as it saves, and leaves the file as it is", async () => {
  const watch: WalletReference = { id: "entry", name: "Entry", kind: "watch", address: "dAddress", createdAt: "2026-01-01" };
  // The control: the same wallet as a tracked address loads.
  saved = JSON.stringify(profileWith([watch]));
  expect((await loadAppState()).userProfiles[0].wallets[0]).toEqual(watch);
  // Only the kind differs; then a keyless entry with no address.
  const changes: { kind: string; address?: string }[] = [{ kind: "workspace" }, { kind: "workspace", address: "" }];
  for (const change of changes) {
    const entry = Object.assign<WalletReference, { kind: string; address?: string }>({ ...watch }, change);
    saved = JSON.stringify(profileWith([entry]));
    const original = saved;
    await expect(loadAppState()).rejects.toThrow("Invalid wallet reference");
    expect(saved).toBe(original);
    saved = null;
    await expect(saveAppState(profileWith([entry]))).rejects.toThrow("Invalid wallet reference");
    expect(saved).toBeNull();
    bridge.native = true;
    await expect(saveAppState(profileWith([entry]))).rejects.toThrow("Invalid wallet reference");
    expect(bridge.invoke).not.toHaveBeenCalled();
    bridge.native = false;
  }
});

test("refuses a file of the first metadata version as it reads it, and leaves it as it is", async () => {
  saved = JSON.stringify(profileWith([]));
  await expect(loadAppState()).resolves.toMatchObject({ version: 2 });
  saved = JSON.stringify({ version: 1, currency: "EUR", hideBalances: true, selectedWalletId: null, profiles: [], contacts: [] });
  const original = saved;
  await expect(loadAppState()).rejects.toThrow("Unsupported or invalid wallet metadata");
  expect(saved).toBe(original);
});

test("refuses a network stored as a word as it reads and as it saves, and leaves the file as it is", async () => {
  const old = profileWith([]);
  Object.assign(old.userProfiles[0], { avatarId: "avatar-02", contacts: [{ id: "contact", name: "Contact", address: "reference", note: "Keep" }] });
  saved = JSON.stringify(old);
  // The same file with the devnet setting loads, with its avatar and contact note.
  const loaded = await loadAppState();
  expect(loaded.userProfiles[0].network).toEqual(old.userProfiles[0].network);
  expect(loaded.userProfiles[0].avatarId).toBe("avatar-02");
  expect(loaded.userProfiles[0].contacts[0].note).toBe("Keep");
  for (const word of ["mainnet", "testnet", { mainnet: null }]) {
    const stored = profileWith([]);
    Object.assign(stored.userProfiles[0], { network: word });
    saved = JSON.stringify(stored);
    const original = saved;
    await expect(loadAppState()).rejects.toThrow("Invalid user profile");
    expect(saved).toBe(original);
    saved = null;
    await expect(saveAppState(stored)).rejects.toThrow("Invalid user profile");
    expect(saved).toBeNull();
    bridge.native = true;
    await expect(saveAppState(stored)).rejects.toThrow("Invalid user profile");
    expect(bridge.invoke).not.toHaveBeenCalled();
    bridge.native = false;
  }
});

test("accepts only a network the picker writes, and no record of the removed legacy devnet", async () => {
  const state = profileWith([]);
  state.userProfiles[0].network = { kind: "devnet", relay: "http://127.0.0.1:6003/api" } as never;
  await expect(saveAppState(state)).rejects.toThrow("Invalid user profile");
  state.userProfiles[0].network = { ...defaultNetwork, nethash: "AB".repeat(32) };
  await expect(saveAppState(state)).rejects.toThrow("Invalid user profile");
  expect(saved).toBeNull();
});

test("saves and reads a network of the picker: relay, optional indexer, and the pinned genesis hash and chain id", async () => {
  const state = profileWith([]);
  const pinned = { kind: "custom", relay: "http://127.0.0.1:27669/api", indexer: "http://127.0.0.1:28670/api", nethash: "6c".repeat(32), chainId: "27668" } as const;
  state.userProfiles[0].network = pinned;
  await saveAppState(state);
  expect((await loadAppState()).userProfiles[0].network).toEqual(pinned);
  for (const network of [
    { kind: "testnet", relay: "https://node.example.org:17669/api" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", chainId: "18446744073709551615" },
  ] as const) {
    state.userProfiles[0].network = network;
    await saveAppState(state);
    expect((await loadAppState()).userProfiles[0].network).toEqual(network);
  }
});

test("refuses a network of the picker that is not exactly in the form the picker writes", async () => {
  const state = profileWith([]);
  const bad: Record<string, unknown>[] = [
    { kind: "custom", relay: "127.0.0.1:27669" },
    { kind: "custom", relay: "http://127.0.0.1:27669" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api/" },
    { kind: "custom", relay: "http://user@127.0.0.1:27669/api" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", indexer: "28670" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", nethash: "AB".repeat(32) },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", chainId: "0" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", chainId: "18446744073709551616" },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", chainId: 27668 },
    { kind: "custom", relay: "http://127.0.0.1:27669/api", proxy: "http://127.0.0.1:9" },
    { kind: "mainnet", relay: "http://127.0.0.1:27669/api" },
    // The legacy devnet kind is gone, whatever it names.
    { kind: "devnet", relay: "http://127.0.0.1:6003/api" },
    { kind: "devnet", relay: "http://127.0.0.1:6003/api", indexer: "http://127.0.0.1:6004/api" },
    { kind: "devnet", relay: "http://127.0.0.1:6003/api", chainId: "27668" },
  ];
  for (const network of bad) {
    state.userProfiles[0].network = network as never;
    await expect(saveAppState(state), JSON.stringify(network)).rejects.toThrow("Invalid user profile");
  }
  expect(saved).toBeNull();
});

const oldIndex = {
  ...indexFixture,
  profiles: indexFixture.profiles.map(({ vaultVersion: _version, ...profile }) => ({ ...profile, requiresMigration: false })),
};

test("0.1.10 profile and chooser metadata keep their exact values and fields", async () => {
  const profile = parseUserProfile(vaultFixture.profile);
  expect(profile).toStrictEqual(vaultFixture.profile);
  expect(parseProfileIndex(oldIndex)).toStrictEqual(oldIndex);
  const state: AppState = { version: 2, theme: "light", userProfiles: [profile] };
  saved = JSON.stringify(state);
  expect(await loadAppState()).toStrictEqual(state);
  await saveAppState(state);
  expect(JSON.parse(saved)).toStrictEqual(state);
  expect(await loadAppState()).toStrictEqual(state);

  const changed = { ...profile, name: "Rainy Day Savings" };
  await saveAppState({ ...state, userProfiles: [changed] });
  expect((await loadAppState()).userProfiles[0]).toStrictEqual({ ...profile, name: changed.name, backgroundId: "glacier" });
});

test.each([
  { hideName: null }, { hideName: "true" }, { backgroundId: "invalid" },
])("the index parser refuses corrupt fields %o", bad => {
  expect(() => parseProfileIndex({ ...oldIndex, profiles: [{ ...oldIndex.profiles[0], ...bad }] })).toThrow(/Existing data was not changed/);
});

test("browser metadata with malformed JSON is refused and left untouched", async () => {
  saved = '{"version":2,';
  await expect(loadAppState()).rejects.toThrow(/Existing data was not changed/);
  expect(saved).toBe('{"version":2,');
});
