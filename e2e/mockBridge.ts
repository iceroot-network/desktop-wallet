// A MOCK of the desktop app's native side, for the browser run. It stands in for `window.__TAURI_INTERNALS__`
// so the page believes it runs inside the app: the app-state and keystore commands, `node_request` (which reads
// the real devnet, so balances and history are real) and the plugin's post-quantum commands.
//
// WHAT THIS PROVES: only the screens and the page's own logic: the create, receive, send and restore flows
// call the commands in the right order with the right arguments, show what the (fake) draft says and handle
// each answer. WHAT IT DOES NOT PROVE: any key, signature or transaction. No cryptography runs here: the
// "keystore" is plain data, keys map to public test addresses, and the "sent" transaction is
// recorded and NEVER broadcast. The native side is proven by src-tauri/tests/native_flow.rs (restore and a live
// transfer through the real plugin commands); the two are different proofs and neither stands in for the other.
import type { Page } from "@playwright/test";

/** One call the page made, with the names of its arguments and the kind of each, never a value. */
export type BridgeCall = { readonly command: string; readonly args: Readonly<Record<string, string>> };

export type BridgeOptions = {
  /** The default funded public address mock keys answer with, so balances and history are the node's own. */
  readonly address: string;
  readonly portal?: boolean;
  /** The first submit of a signed transaction gets no answer (a timeout); the transaction is not recorded as sent. */
  readonly unansweredSend?: boolean;
  /** Include a second signing wallet, a tracked wallet and a contact for offline transfer tests. */
  readonly transfer?: { other: string; tracked: string; contact: string };
  /** Seed a signing wallet and return this plugin error for votes that include the named validator. */
  readonly voteRefusal?: {
    validator: string;
    error: { code: "NotSent"; message: string; details: { reason: string; refusal: string } };
  };
  /** Synthetic display data for a design-only run. This mode disables mock signing and key handling. */
  readonly preview?: { readonly contacts: readonly { id: string; name: string; address: string; note: string }[] };
};

type MockReminder = { sender: string; chainId: string; genesisHash: string; transactionId: string };
type MockScope = Omit<MockReminder, "transactionId"> & { walletId: string };
type ReminderRequest =
  | { kind: "affected"; walletIds: string[] }
  | { kind: "list"; scope: MockScope }
  | { kind: "record" | "resolve"; scope: MockScope; transactionId: string; revision: string };
type ReminderMemory = (profileId: string | null, items?: MockReminder[]) => Promise<MockReminder[]>;

/** Installs the mock before any page script runs. */
export async function installBridge(page: Page, options: BridgeOptions) {
  // Keep synthetic vault entries in this test only. Reloading the page clears frontend memory.
  const reminders = new Map<string, MockReminder[]>();
  await page.exposeFunction("__mockReminders", (id: string | null, items?: MockReminder[]) => {
    if (id === null) { reminders.clear(); return []; }
    if (items) reminders.set(id, items);
    return reminders.get(id) ?? [];
  });
  await page.addInitScript(source, options);
}

/** The calls made so far, in order. */
export async function bridgeCalls(page: Page): Promise<BridgeCall[]> {
  return await page.evaluate(() => (window as unknown as { __bridge: { calls: BridgeCall[] } }).__bridge.calls);
}

/** The keystore texts the page asked the mock to save (the native side keeps them in files). */
export async function bridgeKeystores(page: Page): Promise<string[]> {
  return await page.evaluate(() => Object.entries(window.localStorage).filter(([name]) => name.startsWith("bridge-keystore/")).map(([, value]) => value));
}

/** Everything the page itself keeps in its browser storage (the mock's keystore and vault files left out), as one text. */
export async function bridgePageStorage(page: Page): Promise<string> {
  return await page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage].map(area =>
    Object.entries(area).filter(([name]) => !name.startsWith("bridge-keystore/") && !name.startsWith("bridge-vault/"))
  )));
}

type MockTransaction = { id: string; memo: string | null } & (
  { asset?: string; outputs: { address: string; amount: string }[] } | { entries: { validator: string; basisPoints: number }[] }
);

/** The transactions the mock accepted (none left the machine). */
export async function bridgeSent(page: Page): Promise<MockTransaction[]> {
  return await page.evaluate(() => (window as unknown as { __bridge: { sent: MockTransaction[] } }).__bridge.sent);
}

/** The code of the mock, run in the page. It takes `options` and is a plain function so it serialises. */
function source(options: BridgeOptions) {
  const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual".split(" ");
  const store = window.localStorage;
  const calls: { command: string; args: Record<string, string> }[] = [];
  const sent: MockTransaction[] = [];
  const reminders = (window as unknown as { __mockReminders: ReminderMemory }).__mockReminders;
  let reminderSession = 0;
  let revision = 0;
  const keys = new Map<number, { index: number; address: string }>();
  const drafts = new Map<number, MockTransaction>();
  const signed = new Map<number, MockTransaction>();
  let counter = 0;
  let unanswered = false;
  const next = () => (counter += 1);
  const fail = (code: string, message = code) => Promise.reject({ code, message, details: {} });
  const kind = (value: unknown) => Array.isArray(value) ? (value.every(item => typeof item === "number") ? "bytes" : "array") : value === null ? "null" : typeof value;
  const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const utf8 = (text: string) => new TextEncoder().encode(text);
  const text = (bytes: ArrayLike<number>) => new TextDecoder().decode(Uint8Array.from(bytes as number[]));
  const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const unb64 = (value: string) => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
  const publicKey = "ab".repeat(1952);
  const pending = new Map<number, { words: string; shown: boolean }>();
  const links = new Map<number, { chainId: string; genesisHash: string; pinned: boolean }>();

  const keystoreText = (phrase: string, password: string) => `irks:${b64(utf8(JSON.stringify({ phrase, password })))}`;
  const readKeystore = (value: string): { phrase: string; password: string } => JSON.parse(text(unb64(value.slice(5))));

  const amountParse = (value: string) => {
    const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(value);
    if (!match) return fail("InvalidAmount", "not an amount");
    const base = (BigInt(match[1]!) * 10n ** 18n + BigInt((match[2] ?? "").padEnd(18, "0"))).toString();
    return Promise.resolve({ baseUnits: base, display: amountFormat(base) });
  };
  const amountFormat = (units: string) => {
    const whole = BigInt(units) / 10n ** 18n;
    const fraction = (BigInt(units) % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : `${whole}`;
  };

  const info = (index: number, address = options.address) => {
    const handle = next();
    keys.set(handle, { index, address });
    return { key: handle, address, publicKey };
  };
  const stateKey = "bridge-app-state";
  const indexKey = "bridge-profile-index";
  type MockNetwork = { mode: string; label?: string; relay: string; indexer?: string; chainId?: string; nethash?: string; networkName?: string };
  type MockWallet = { id: string; name: string; kind: string; address: string; index?: number };
  type MockProfile = {
    id: string;
    name: string;
    avatarId?: string | null;
    backgroundId?: string | null;
    backgroundMotion?: boolean;
    createdAt: string;
    network: MockNetwork;
    wallets: MockWallet[];
  };
  type MockSummary = {
    id: string;
    name: string;
    avatarId: string | null;
    backgroundId: string;
    backgroundMotion: boolean;
    createdAt: string;
    networkLabel: string;
    requiresMigration: boolean;
  };
  type MockIndex = { version: 3; theme: "light" | "dark"; profiles: MockSummary[] };
  type MockVaultRecord = { profile: MockProfile; password: string; legacyPasswordWalletIds: string[] };

  let unlockedVault: { profileId: string; password: string; profile: MockProfile; legacyPasswordWalletIds: string[] } | null = null;

  const networkLabelFor = (network: MockNetwork): string => {
    if (network.mode === "mainnet") return "Mainnet";
    if (network.mode === "testnet") return "Testnet";
    if (network.mode === "devnet") return "Devnet";
    return network.networkName?.trim() || network.label?.trim() || "Custom";
  };
  const summaryFor = (profile: MockProfile, requiresMigration: boolean): MockSummary => ({
    id: profile.id,
    name: profile.name,
    avatarId: profile.avatarId ?? null,
    backgroundId: profile.backgroundId ?? "roots",
    backgroundMotion: profile.backgroundMotion === true,
    createdAt: profile.createdAt,
    networkLabel: networkLabelFor(profile.network),
    requiresMigration,
  });
  const readIndex = (): MockIndex => {
    const saved = store.getItem(indexKey);
    if (saved) return JSON.parse(saved) as MockIndex;
    const legacy = store.getItem(stateKey);
    if (legacy) {
      const parsed = JSON.parse(legacy) as { theme?: "light" | "dark"; userProfiles?: MockProfile[] };
      return {
        version: 3,
        theme: parsed.theme === "light" ? "light" : "dark",
        profiles: (parsed.userProfiles ?? []).map(profile => summaryFor(profile, true)),
      };
    }
    return { version: 3, theme: "dark", profiles: [] };
  };
  const writeIndex = (index: MockIndex) => { store.setItem(indexKey, JSON.stringify(index)); };
  const readVault = (profileId: string): MockVaultRecord | null => {
    const raw = store.getItem(`bridge-vault/${profileId}`);
    return raw ? JSON.parse(text(unb64(raw))) as MockVaultRecord : null;
  };
  const writeVault = (profileId: string, record: MockVaultRecord) => {
    store.setItem(`bridge-vault/${profileId}`, b64(utf8(JSON.stringify(record))));
  };
  const removeProfileKeystores = (profileId: string) => {
    const prefix = `bridge-keystore/${profileId}/`;
    for (const key of Object.keys(store)) if (key.startsWith(prefix)) store.removeItem(key);
  };
  const readLegacyProfiles = (): MockProfile[] => {
    const legacy = store.getItem(stateKey);
    if (!legacy) return [];
    return (JSON.parse(legacy) as { userProfiles?: MockProfile[] }).userProfiles ?? [];
  };
  const writeLegacyProfiles = (profiles: MockProfile[]) => {
    const legacy = store.getItem(stateKey);
    const parsed = legacy ? JSON.parse(legacy) as { version?: number; theme?: string } : { version: 2, theme: "dark" };
    store.setItem(stateKey, JSON.stringify({ ...parsed, userProfiles: profiles }));
  };

  function draft(args: Record<string, unknown>, kind: "transfer" | "vote") {
    const key = keys.get(Number(args.key));
    if (!key) return fail("KeyReleased");
    const link = links.get(Number(args.link));
    if (!link?.pinned) return fail("ChainNotPinned");
    const operation = kind === "transfer"
      ? { outputs: JSON.parse(String(args.outputs)), ...(args.asset ? { asset: String(args.asset) } : {}) }
      : { entries: JSON.parse(String(args.entries)) };
    const memo = (args.memo as string | null) ?? null;
    const id = hex(crypto.getRandomValues(new Uint8Array(32)));
    const handle = next();
    drafts.set(handle, { id, ...operation, memo });
    const preview = { id, kind, sender: key.address, nonce: "7", fee: "1000000000000000", feeFloor: "1000000000000000", memo: memo ?? "", operation, network: "devnet", chainId: link.chainId, genesisHash: link.genesisHash };
    return { draft: handle, preview: JSON.stringify(preview) };
  }

  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    sign_validator_portal: args => options.portal && keys.has(Number(args.key)) && args.profileId === unlockedVault?.profileId ? "cd".repeat(3309) : fail("InvalidSignIn"),
    load_app_state: () => { const saved = store.getItem(stateKey); return saved ? JSON.parse(saved) : { version: 2, theme: "dark", userProfiles: [] }; },
    save_app_state: args => { store.setItem(stateKey, JSON.stringify(args.state)); return null; },
    load_profile_index: () => readIndex(),
    save_app_theme: args => {
      const theme = args.theme === "light" ? "light" : "dark";
      const index = readIndex();
      index.theme = theme;
      writeIndex(index);
      return theme;
    },
    profile_create: args => {
      if (options.portal || options.preview || options.voteRefusal || options.transfer) {
        const wallet = { id: "sample-wallet", name: "Main wallet", kind: "phrase", address: options.address, createdAt: "2026-12-01T12:00:00Z" };
        const wallets = [wallet];
        const contacts = options.transfer
          ? [{ id: "contact", name: "Harbour", address: options.transfer.contact, note: "" }]
          : options.preview?.contacts ?? [];
        if (options.transfer) {
          wallets.push({ ...wallet, id: "second", name: "Reserve", address: options.transfer.other });
          wallets.push({ ...wallet, id: "tracked", name: "Studio", address: options.transfer.tracked, kind: "watch" });
        }
        args = { ...args, profile: { ...(args.profile as MockProfile), selectedWalletId: wallet.id, wallets, contacts } };
      }
      const profile = args.profile as MockProfile;
      const password = text(args.password as number[]);
      if ([...password].length < 12) return fail("InvalidPassword");
      const index = readIndex();
      if (index.profiles.some(entry => entry.id === profile.id)) return fail("ProfileExists");
      if ((options.portal || options.voteRefusal || options.transfer) && !options.preview) {
        for (const wallet of profile.wallets.filter(entry => entry.kind === "phrase")) {
          store.setItem(`bridge-keystore/${profile.id}/${wallet.id}`, keystoreText(WORDS.join(" "), password));
        }
      }
      const record: MockVaultRecord = { profile, password, legacyPasswordWalletIds: [] };
      writeVault(profile.id, record);
      index.profiles.push(summaryFor(profile, false));
      writeIndex(index);
      unlockedVault = { profileId: profile.id, password, profile, legacyPasswordWalletIds: [] };
      return { profile, legacyPasswordWalletIds: [], reminderSession: String(++reminderSession) };
    },
    profile_unlock: args => {
      const profileId = String(args.profileId);
      const password = text(args.password as number[]);
      const record = readVault(profileId);
      if (!record) return readLegacyProfiles().some(p => p.id === profileId) ? fail("LegacyProfile") : fail("ProfileNotFound");
      if (record.password !== password) return fail("WrongPassword");
      unlockedVault = { profileId, password, profile: record.profile, legacyPasswordWalletIds: [...record.legacyPasswordWalletIds] };
      return { profile: record.profile, legacyPasswordWalletIds: [...record.legacyPasswordWalletIds], reminderSession: String(++reminderSession) };
    },
    transaction_reminders: async args => {
      const { profileId, session } = args;
      if (!unlockedVault || profileId !== unlockedVault.profileId || session !== String(reminderSession)) return fail("VaultLocked");
      const profile = unlockedVault.profile;
      const request = args.request as ReminderRequest;
      const reply = (result: unknown) => ({ profileId, session, result });
      const items = await reminders(profileId);
      const wallets = profile.wallets.filter(wallet => wallet.kind === "phrase");
      if (request.kind === "affected") {
        const affected = wallets.some(wallet => request.walletIds.includes(wallet.id) && items.some(item => item.sender === wallet.address));
        return reply({ kind: "affected", affected });
      }
      const { scope } = request;
      const { sender, chainId, genesisHash } = scope;
      if (!wallets.some(wallet => wallet.id === scope.walletId && wallet.address === sender) ||
          chainId !== profile.network.chainId || genesisHash !== profile.network.nethash) return fail("InvalidArgument");
      const matches = (item: MockReminder) => item.sender === sender && item.chainId === chainId && item.genesisHash === genesisHash;
      const ids = items.filter(matches).map(item => item.transactionId);
      if (request.kind === "list") return reply({ kind: "listed", scope, revision: String(revision), ids });
      const { transactionId } = request;
      if (request.revision !== String(revision)) return fail("InvalidArgument");
      const existed = ids.includes(transactionId);
      if (request.kind === "record") {
        if (!existed) await reminders(profileId, [...items, { sender, chainId, genesisHash, transactionId }]);
        return reply({ kind: "recorded", scope, transactionId, existed, revision: String(++revision) });
      }
      if (request.kind !== "resolve" || !existed) return fail("InvalidArgument");
      await reminders(profileId, items.filter(item => !matches(item) || item.transactionId !== transactionId));
      return reply({ kind: "resolved", scope, transactionId, revision: String(++revision) });
    },
    configure_system_lock: () => null,
    profile_lock: () => {
      unlockedVault = null;
      keys.clear();
      drafts.clear();
      signed.clear();
      pending.clear();
      return null;
    },
    profile_save: args => {
      const profile = args.profile as MockProfile;
      if (!unlockedVault || unlockedVault.profileId !== profile.id) return fail("VaultLocked");
      const validIds = new Set(profile.wallets.map(wallet => wallet.id));
      const legacyIds = unlockedVault.legacyPasswordWalletIds.filter(id => validIds.has(id));
      unlockedVault = { ...unlockedVault, profile, legacyPasswordWalletIds: legacyIds };
      writeVault(profile.id, { profile, password: unlockedVault.password, legacyPasswordWalletIds: legacyIds });
      const index = readIndex();
      index.profiles = index.profiles.map(entry => entry.id === profile.id ? summaryFor(profile, false) : entry);
      writeIndex(index);
      return { profile, legacyPasswordWalletIds: legacyIds };
    },
    profile_verify_password: args => {
      const profileId = String(args.profileId);
      const password = text(args.password as number[]);
      const record = readVault(profileId);
      if (!record) return fail("ProfileNotFound");
      if (record.password !== password) return fail("WrongPassword");
      return null;
    },
    profile_change_password: args => {
      const profileId = String(args.profileId);
      const oldPassword = text(args.oldPassword as number[]);
      const newPassword = text(args.newPassword as number[]);
      if ([...newPassword].length < 12) return fail("InvalidPassword");
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      const record = readVault(profileId);
      if (!record) return fail("ProfileNotFound");
      if (record.password !== oldPassword) return fail("WrongPassword");
      const prefix = `bridge-keystore/${profileId}/`;
      for (const key of Object.keys(store)) {
        if (!key.startsWith(prefix)) continue;
        const parsed = readKeystore(store.getItem(key)!);
        if (parsed.password === oldPassword) store.setItem(key, keystoreText(parsed.phrase, newPassword));
      }
      record.password = newPassword;
      writeVault(profileId, record);
      unlockedVault.password = newPassword;
      return null;
    },
    profile_rename_locked: args => {
      const profileId = String(args.profileId);
      const newName = String(args.newName).trim();
      const password = text(args.password as number[]);
      const record = readVault(profileId);
      if (!record) return fail("ProfileNotFound");
      if (record.password !== password) return fail("WrongPassword");
      record.profile.name = newName;
      writeVault(profileId, record);
      if (unlockedVault?.profileId === profileId) unlockedVault.profile.name = newName;
      const index = readIndex();
      index.profiles = index.profiles.map(entry => entry.id === profileId ? { ...entry, name: newName } : entry);
      writeIndex(index);
      return index;
    },
    profile_remove: async args => {
      const profileId = String(args.profileId);
      const record = readVault(profileId);
      if (record) {
        const forced = typeof args.forceConfirmName === "string" && args.forceConfirmName === record.profile.name;
        if (!forced) {
          if (!Array.isArray(args.password)) return fail("InvalidArgument");
          if (record.password !== text(args.password as number[])) return fail("WrongPassword");
        }
        store.removeItem(`bridge-vault/${profileId}`);
        removeProfileKeystores(profileId);
      } else {
        const legacy = readLegacyProfiles();
        const found = legacy.find(profile => profile.id === profileId);
        if (!found) return fail("ProfileNotFound");
        if (args.forceConfirmName !== found.name) return fail("InvalidArgument");
        writeLegacyProfiles(legacy.filter(profile => profile.id !== profileId));
        removeProfileKeystores(profileId);
      }
      await reminders(profileId, []);
      if (unlockedVault?.profileId === profileId) unlockedVault = null;
      const index = readIndex();
      index.profiles = index.profiles.filter(entry => entry.id !== profileId);
      writeIndex(index);
      return index;
    },
    profile_reset_all: async args => {
      if (args.confirmReset !== true) return fail("InvalidArgument");
      if (typeof args.profileId === "string") {
        const record = readVault(args.profileId);
        if (record && (!Array.isArray(args.password) || record.password !== text(args.password as number[]))) return fail("WrongPassword");
      }
      await reminders(null);
      for (const key of Object.keys(store)) {
        if (key.startsWith("bridge-vault/") || key.startsWith("bridge-keystore/") || key === stateKey || key === indexKey) store.removeItem(key);
      }
      unlockedVault = null;
      keys.clear();
      drafts.clear();
      signed.clear();
      pending.clear();
      return { version: 3, theme: "dark", profiles: [] };
    },
    vault_seal_new_wallet: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      const held = pending.get(Number(args.phrase));
      if (!held) return fail("KeyReleased");
      pending.delete(Number(args.phrase));
      store.setItem(`bridge-keystore/${profileId}/${walletId}`, keystoreText(held.words, unlockedVault.password));
      return { address: options.address, publicKey };
    },
    vault_seal_typed_wallet: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      store.setItem(`bridge-keystore/${profileId}/${walletId}`, keystoreText(text(args.phrase as number[]), unlockedVault.password));
      return { address: options.address, publicKey };
    },
    vault_unlock_wallet: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      const raw = store.getItem(`bridge-keystore/${profileId}/${walletId}`);
      if (!raw) return fail("KeystoreMissing");
      const parsed = readKeystore(raw);
      if (parsed.password !== unlockedVault.password) {
        return unlockedVault.legacyPasswordWalletIds.includes(walletId) ? fail("LegacyWalletPasswordRequired") : fail("WrongPasswordOrCorrupt");
      }
      const address = options.transfer && walletId === "second" ? options.transfer.other : options.address;
      if (args.address !== address) return fail("WrongWallet");
      return info(Number(args.index), address);
    },
    vault_unlock_legacy_wallet: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      const raw = store.getItem(`bridge-keystore/${profileId}/${walletId}`);
      if (!raw) return fail("KeystoreMissing");
      const parsed = readKeystore(raw);
      if (parsed.password !== text(args.oldPassword as number[])) return fail("WrongPasswordOrCorrupt");
      if (args.address !== options.address) return fail("WrongWallet");
      store.setItem(`bridge-keystore/${profileId}/${walletId}`, keystoreText(parsed.phrase, unlockedVault.password));
      unlockedVault.legacyPasswordWalletIds = unlockedVault.legacyPasswordWalletIds.filter(id => id !== walletId);
      writeVault(profileId, { profile: unlockedVault.profile, password: unlockedVault.password, legacyPasswordWalletIds: unlockedVault.legacyPasswordWalletIds });
      return info(Number(args.index));
    },
    vault_reveal_phrase: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      if (text(args.password as number[]) !== unlockedVault.password) return fail("WrongPassword");
      const raw = store.getItem(`bridge-keystore/${profileId}/${walletId}`);
      if (!raw) return fail("KeystoreMissing");
      const parsed = readKeystore(raw);
      const checkPassword = Array.isArray(args.legacyWalletPassword) ? text(args.legacyWalletPassword as number[]) : unlockedVault.password;
      if (parsed.password !== checkPassword) {
        return unlockedVault.legacyPasswordWalletIds.includes(walletId) && !Array.isArray(args.legacyWalletPassword)
          ? fail("LegacyWalletPasswordRequired")
          : fail("WrongPasswordOrCorrupt");
      }
      return args.address === options.address ? Array.from(utf8(parsed.phrase)) : fail("WrongWallet");
    },
    profile_legacy_info: args => {
      const profileId = String(args.profileId);
      const found = readLegacyProfiles().find(profile => profile.id === profileId);
      if (!found) return fail("ProfileNotFound");
      return {
        id: found.id,
        name: found.name,
        avatarId: found.avatarId ?? null,
        backgroundId: found.backgroundId ?? "roots",
        backgroundMotion: found.backgroundMotion === true,
        networkLabel: networkLabelFor(found.network),
        wallets: found.wallets.filter(w => w.kind === "phrase").map(w => ({
          id: w.id,
          name: w.name,
          address: w.address,
          index: w.index ?? 0,
          hasKeystore: store.getItem(`bridge-keystore/${profileId}/${w.id}`) !== null,
        })),
      };
    },
    profile_migrate_begin: args => {
      const profileId = String(args.profileId);
      const newPassword = text(args.newPassword as number[]);
      if ([...newPassword].length < 12) return fail("InvalidPassword");
      const legacy = readLegacyProfiles();
      const found = legacy.find(profile => profile.id === profileId);
      if (!found) return fail("ProfileNotFound");
      const autoMatchedWalletIds: string[] = [];
      const remainingLegacyWalletIds: string[] = [];
      for (const wallet of found.wallets.filter(w => w.kind === "phrase")) {
        const raw = store.getItem(`bridge-keystore/${profileId}/${wallet.id}`);
        if (!raw) continue;
        if (readKeystore(raw).password === newPassword) autoMatchedWalletIds.push(wallet.id);
        else remainingLegacyWalletIds.push(wallet.id);
      }
      writeVault(profileId, { profile: found, password: newPassword, legacyPasswordWalletIds: remainingLegacyWalletIds });
      writeLegacyProfiles(legacy.filter(profile => profile.id !== profileId));
      const index = readIndex();
      index.profiles = index.profiles.map(entry => entry.id === profileId ? summaryFor(found, false) : entry);
      if (!index.profiles.some(entry => entry.id === profileId)) index.profiles.push(summaryFor(found, false));
      writeIndex(index);
      unlockedVault = { profileId, password: newPassword, profile: found, legacyPasswordWalletIds: remainingLegacyWalletIds };
      return { profile: found, autoMatchedWalletIds, remainingLegacyWalletIds, reminderSession: String(++reminderSession) };
    },
    profile_migrate_wallet: args => {
      const profileId = String(args.profileId);
      const walletId = String(args.walletId);
      if (!unlockedVault || unlockedVault.profileId !== profileId) return fail("VaultLocked");
      const raw = store.getItem(`bridge-keystore/${profileId}/${walletId}`);
      if (!raw) return fail("KeystoreMissing");
      const parsed = readKeystore(raw);
      if (parsed.password !== text(args.oldPassword as number[])) return fail("WrongPasswordOrCorrupt");
      store.setItem(`bridge-keystore/${profileId}/${walletId}`, keystoreText(parsed.phrase, unlockedVault.password));
      unlockedVault.legacyPasswordWalletIds = unlockedVault.legacyPasswordWalletIds.filter(id => id !== walletId);
      writeVault(profileId, { profile: unlockedVault.profile, password: unlockedVault.password, legacyPasswordWalletIds: unlockedVault.legacyPasswordWalletIds });
      return { remainingLegacyWalletIds: [...unlockedVault.legacyPasswordWalletIds] };
    },
    save_keystore: args => { store.setItem(`bridge-keystore/${args.profileId}/${args.walletId}`, String(args.keystore)); return null; },
    load_keystore: args => store.getItem(`bridge-keystore/${args.profileId}/${args.walletId}`),
    remove_keystore: args => { store.removeItem(`bridge-keystore/${args.profileId}/${args.walletId}`); return null; },
    remove_profile_keystores: args => { removeProfileKeystores(String(args.profileId)); return null; },
    remove_all_keystores: () => {
      for (const key of Object.keys(store)) if (key.startsWith("bridge-keystore/")) store.removeItem(key);
      return null;
    },
    list_orphan_keystores: () => [],
    node_request: async args => {
      const request = args.request as { base: string; method: string; target: string; headers: [string, string][]; body: string | null };
      const answer = await fetch(`${request.base}${request.target}`, { method: request.method, headers: request.headers, body: request.body ?? undefined });
      return { status: answer.status, headers: [...answer.headers], body: Array.from(new Uint8Array(await answer.arrayBuffer())) };
    },
    "plugin:iceroot|phrase_check": args => JSON.stringify(text(args.text as number[]).trim().split(/\s+/).length === 24 ? { ok: true, words: 24 } : { ok: false, words: 0, reason: "word-count" }),
    // A new phrase is held by the (mock) plugin; its words are given once, and it is sealed by its number.
    "plugin:iceroot|wallet_phrase_new": () => { const handle = next(); pending.set(handle, { words: WORDS.join(" "), shown: false }); return handle; },
    "plugin:iceroot|wallet_phrase_words": args => {
      const held = pending.get(Number(args.phrase));
      if (!held) return fail("KeyReleased");
      if (held.shown) return fail("AlreadyShown");
      held.shown = true;
      return Array.from(utf8(held.words));
    },
    "plugin:iceroot|wallet_phrase_discard": args => { pending.delete(Number(args.phrase)); return null; },
    "plugin:iceroot|wallet_seal_new": args => {
      const held = pending.get(Number(args.phrase));
      if (!held) return fail("KeyReleased");
      const password = text(args.password as number[]);
      if ([...password].length < 12) return fail("InvalidPassword");
      pending.delete(Number(args.phrase));
      return { address: options.address, publicKey, keystore: keystoreText(held.words, password) };
    },
    "plugin:iceroot|wallet_seal_typed": args => {
      const password = text(args.password as number[]);
      if ([...password].length < 12) return fail("InvalidPassword");
      return { address: options.address, publicKey, keystore: keystoreText(text(args.phrase as number[]), password) };
    },
    "plugin:iceroot|wallet_unlock": args => {
      const store = readKeystore(String(args.keystore));
      if (store.password !== text(args.password as number[])) return fail("WrongPasswordOrCorrupt");
      if (args.address !== options.address) return fail("WrongWallet");
      return info(Number(args.index));
    },
    "plugin:iceroot|wallet_reveal": args => {
      const store = readKeystore(String(args.keystore));
      if (store.password !== text(args.password as number[])) return fail("WrongPasswordOrCorrupt");
      return args.address === options.address ? Array.from(utf8(store.phrase)) : fail("WrongWallet");
    },
    "plugin:iceroot|wallet_export": args => {
      const store = readKeystore(String(args.keystore));
      return store.password === text(args.password as number[]) ? keystoreText(store.phrase, store.password) : fail("WrongPasswordOrCorrupt");
    },
    "plugin:iceroot|wallet_restore": args => {
      const store = readKeystore(String(args.keystore));
      return store.password === text(args.password as number[]) ? { address: options.address, publicKey, keystore: String(args.keystore), moved: false } : fail("WrongPasswordOrCorrupt");
    },
    // The native lock: every key, draft and signed transaction is gone before it answers.
    "plugin:iceroot|wallet_lock": () => { keys.clear(); drafts.clear(); signed.clear(); pending.clear(); return 1; },
    "plugin:iceroot|id_key_release": args => { keys.delete(Number(args.key)); return null; },
    // The link takes the relay and the pin from the active unlocked profile vault (or legacy saved state), as the real plugin does.
    "plugin:iceroot|id_link_open": async args => {
      const targetId = String(args.profile);
      const profile = (unlockedVault && unlockedVault.profileId === targetId ? unlockedVault.profile : undefined)
        ?? readLegacyProfiles().find(item => item.id === targetId);
      if (!profile) return fail("InvalidProfile");
      const configuration = await (await fetch(`${profile.network.relay}/network/configuration`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ network_identifier: { blockchain: "iceroot", network: "devnet" } }) })).json();
      const pinned = profile.network.chainId !== undefined && profile.network.nethash !== undefined;
      links.set(Number(next()), { chainId: String(configuration.chain_id), genesisHash: String(configuration.genesis_hash), pinned });
      return { link: counter, network: configuration.network, chainId: String(configuration.chain_id), genesisHash: String(configuration.genesis_hash), hrp: "tice", token: { symbol: "ROOT", decimals: 18 }, pinned };
    },
    "plugin:iceroot|id_link_close": () => null,
    // A funded account that has sent before uses an account signer even with only one key.
    "plugin:iceroot|id_account_signer": args => {
      const link = links.get(Number(args.link));
      if (!link?.pinned) return fail("ChainNotPinned");
      const details = JSON.parse(String(args.details)) as { address: string; authentication: { state: string } };
      const handles = args.keys as number[];
      const held = handles.length === 1 ? keys.get(handles[0]!) : undefined;
      if (!held || details.address !== held.address || details.authentication.state !== "key") {
        return fail("BuildRefused");
      }
      const signer = info(held.index, held.address);
      return { key: signer.key, address: signer.address, state: details.authentication.state, members: [] };
    },
    "plugin:iceroot|id_amount_parse": args => amountParse(String(args.text)),
    "plugin:iceroot|id_amount_format": args => amountFormat(String(args.baseUnits)),
    "plugin:iceroot|id_draft_transfer": args => draft(args, "transfer"),
    "plugin:iceroot|id_draft_asset_transfer": args => draft(args, "transfer"),
    "plugin:iceroot|id_draft_vote": args => draft(args, "vote"),
    "plugin:iceroot|id_draft_sign": args => {
      const draft = drafts.get(Number(args.draft));
      if (!draft) return fail("KeyReleased");
      const handle = next();
      signed.set(handle, draft);
      return { signed: handle, id: draft.id, summary: "mock" };
    },
    "plugin:iceroot|id_draft_release": args => { drafts.delete(Number(args.draft)); return null; },
    // The mock never broadcasts: the transaction is only recorded for the test to read.
    "plugin:iceroot|id_signed_submit": args => {
      const held = signed.get(Number(args.signed));
      if (!held) return fail("KeyReleased");
      if (options.unansweredSend && !unanswered) { unanswered = true; return fail("Timeout", "no answer"); }
      const refusal = options.voteRefusal;
      if (refusal && "entries" in held && held.entries.some(entry => entry.validator === refusal.validator)) {
        return Promise.reject(refusal.error);
      }
      sent.push(held);
      return { id: held.id, broadcast: true };
    },
    "plugin:iceroot|id_signed_release": args => { signed.delete(Number(args.signed)); return null; }
  };

  const internals = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => next(),
    unregisterCallback: () => undefined,
    convertFileSrc: (path: string) => path,
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      if (options.preview && /draft|sign|submit|broadcast|phrase|wallet_key|vault_unlock_wallet|seal_|keystore/.test(command)) {
        throw Error("Disabled in the offline design preview");
      }
      calls.push({ command, args: Object.fromEntries(Object.entries(args).map(([name, value]) => [name, kind(value)])) });
      const handler = handlers[command];
      if (!handler) return Promise.reject(`mock bridge: no command ${command}`);
      return await handler(args);
    }
  };
  Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: internals, __bridge: { calls, sent } });
}
