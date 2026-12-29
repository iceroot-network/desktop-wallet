// Profile metadata: names, appearance, the network setting with its pinned identity, wallet
// references, contacts and preferences. Never a recovery phrase, a keystore or a key: the parsers
// below accept only the fields they list, so a stray secret field is refused before anything is
// written. A wallet's keystore lives apart from this state (keystores.ts).
//
// Desktop only: the native app keeps this state in `app-state.json` in the app data directory
// through the Tauri commands of `src-tauri/src/lib.rs`, which validate it again in Rust. The
// browser preview (`npm run dev`) keeps it in `localStorage`, which is acceptable only because it
// holds no secret.
//
// Porting: the browser wallet keeps its settings in its own extension storage, and its identity
// metadata (scheme, account, index, public key) next to its encrypted vault; the mobile wallet
// keeps them in its preferences, with the hosted endpoint's token.
// Each keeps the same kind of references and the pinned identity, and a key only in the SDK's
// keystore format once it adopts it (keystore.md).

import { validBackgroundId } from "./scenery";
import { validWalletIcon } from "./walletIcons";
export { validBackgroundId };
import type { NetworkSetting } from "./network";
import { validNodeBase } from "./networks";
import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * Which confirmed transfers of a wallet raise an alert (alerts.ts): those in `direction` whose
 * amount, in base units of the network's token written as decimal text, is within the bounds.
 * Both bounds are inclusive, at least one is set, and a missing one leaves that side open.
 */
export type AlertRule = {
  direction: "incoming" | "outgoing" | "both";
  minUnits?: string;
  maxUnits?: string;
};

/** One wallet of a profile. The address is public; the key is held in keys.ts for the session only. */
export type WalletReference = {
  id: string;
  name: string;
  /** Optional two-character label or local preset, available to both wallet kinds. */
  icon?: string;
  /**
   * `phrase`: a wallet whose key comes from its recovery phrase, opened from its keystore with its
   * password when it has one (keystores.ts), otherwise from the phrase entered each session; it
   * can sign. `watch`: an address only, read but never signed for.
   */
  kind: "phrase" | "watch";
  /** The address on the connected network. */
  address: string;
  createdAt: string;
  /** `phrase` wallets: the address index within the phrase, at account 0. */
  index?: number;
  /**
   * `phrase` wallets: the public key (lowercase hex), public like the address. Drafts are built
   * from it with no key open (session.ts, `senderOf`); a wallet saved without it builds from its
   * address, which works once the account has sent a transaction.
   */
  publicKey?: string;
  /**
   * `phrase` wallets above index 0: the address at index 0 of the same phrase, at account 0,
   * computed from the phrase when the wallet was added. Wallets with the same first address come
   * from one phrase; a wallet at index 0 is its own first address and keeps none. Public, like the
   * address.
   */
  firstAddress?: string;
  /** `phrase` wallets: the last vote selection it signed, as an earlier version kept it. Kept as stored so old files stay readable and unchanged; no longer read. */
  selection?: string;
  /** `phrase` and `watch` wallets: the rule of the transfers that raise an alert. */
  alerts?: AlertRule;
};

export type Contact = {
  id: string;
  name: string;
  address: string;
  note: string;
  /** A bundled portrait, icon preset or two-character label. Omit to show initials. */
  icon?: string;
};

export type UserProfile = {
  id: string;
  name: string;
  /** Preserve the previous greeting badge on save. The greeting now uses avatarId. */
  badge?: string;
  avatarId?: string | null;
  backgroundId?: string | null;
  backgroundMotion?: boolean;
  createdAt: string;
  network: NetworkSetting;
  currency: "USD" | "EUR";
  hideBalances: boolean;
  hideName?: boolean;
  selectedWalletId: string | null;
  wallets: WalletReference[];
  contacts: Contact[];
};

export type AppState = {
  version: 2;
  theme: "light" | "dark";
  userProfiles: UserProfile[];
};

/** Non-sensitive profile entry displayed on the locked profile chooser. */
export type ProfileSummary = {
  id: string;
  name: string;
  /** Display preference only. Rename and removal still use the original name. */
  hideName?: boolean;
  avatarId?: string | null;
  backgroundId?: string | null;
  backgroundMotion?: boolean;
  createdAt: string;
  networkLabel: string;
  requiresMigration: boolean;
};

/** Public profile index (v3) stored unencrypted in app-state.json. */
export type ProfileIndex = {
  version: 3;
  theme: "light" | "dark";
  profiles: ProfileSummary[];
};

/** Full profile payload returned after unlocking or creating a profile vault. */
export type UnlockedProfileData = {
  profile: UserProfile;
  legacyPasswordWalletIds: string[];
};

export const emptyState: AppState = {
  version: 2,
  theme: "dark",
  userProfiles: []
};

export const emptyProfileIndex: ProfileIndex = {
  version: 3,
  theme: "dark",
  profiles: []
};

/** Non-sensitive network label shown on locked profile tiles (never exposes private custom URLs). */
export function networkDisplayLabel(network: NetworkSetting): string {
  if (network.kind === "testnet") return "Testnet";
  if (network.relay === "https://api-devnet.iceroot.com/api") return "Devnet";
  return "Custom network";
}

const storageKey = "iceroot.wallet.preview.state.v1";

function invalid(message = "Unsupported or invalid wallet metadata. Existing data was not changed."): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  return Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

export function validAvatarId(value: unknown): value is string {
  return typeof value === "string" && /^avatar-(0[1-9]|1[0-9]|2[0-4])$/.test(value);
}

export function validContactIcon(value: unknown): value is string {
  return validAvatarId(value) || validWalletIcon(value);
}

/** Use the full list position in display text only. Never use these labels as record identifiers. */
export function localDisplayNames(entries: readonly { id: string; name: string }[], kind: "Contact" | "Profile" | "Wallet") {
  const normalized = (text: string) => text.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();
  const names = entries.map(entry => normalized(entry.name));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  const numbered = entries.map((entry, index) => `${entry.name} · ${kind} ${index + 1}`);
  // A saved name may itself look like another entry's numbered label.
  const reserved = new Set(numbered.map(normalized));
  return new Map(entries.map((entry, index) => {
    const name = names[index]!;
    return [entry.id, repeated.has(name) || reserved.has(name) ? numbered[index]! : entry.name] as const;
  }));
}

/** Recheck the list inside the profile write, before applying a numbered confirmation. */
export function contactsAfterRemoval(current: readonly Contact[], reviewed: readonly Contact[], id: string): Contact[] {
  if (current.length !== reviewed.length || !reviewed.some(row => row.id === id)
      || current.some((row, index) => {
        const prior = reviewed[index]!;
        return row.id !== prior.id || row.address !== prior.address || row.name !== prior.name
          || row.note !== prior.note || row.icon !== prior.icon;
      })) throw new Error("Your changes could not be saved");
  return current.filter(row => row.id !== id);
}

/** Normalize only text being entered for a local profile, wallet or contact name. */
export function localNameInput(value: string): string {
  return value.replace(/\p{Cc}/gu, " ");
}

function validText(value: unknown, maxChars: number, allowEmpty = false, multiline = false): value is string {
  if (typeof value !== "string") return false;
  if ((!allowEmpty && !value.trim()) || [...value].length > maxChars) return false;
  return [...value].every(char => !/\p{Cc}/u.test(char) || (multiline && (char === "\n" || char === "\t")));
}

export function validAddressReference(value: string): boolean {
  return value.length > 0 && new TextEncoder().encode(value).length <= 256 && !/[\s\p{Cc}]/u.test(value);
}

/** The largest address index of a derivation path: 2^31 - 1. */
export const MAX_INDEX = 2_147_483_647;
/** A kept selection was about 3 KB for 53 picks. It is only validated and passed on now. */
const MAX_SELECTION_CHARS = 16_384;

/** A public key as lowercase hex: 66 digits on today's devnet, larger for later key schemes. */
function validPublicKey(value: unknown): value is string {
  return typeof value === "string" && value.length % 2 === 0 && value.length <= 4096 && /^[0-9a-f]+$/.test(value);
}

/** Base units as decimal text: no sign, no leading zero, at most 2^128 - 1 (`parse_units` in lib.rs). */
const MAX_UNITS = (1n << 128n) - 1n;
function validUnits(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]{0,38})$/.test(value) && BigInt(value) <= MAX_UNITS;
}

/** A rule with only its own fields, a known direction, at least one bound, and min <= max. */
function validAlertRule(value: unknown): value is AlertRule {
  if (!isRecord(value)) return false;
  const bounds = ["minUnits", "maxUnits"].filter(key => Object.hasOwn(value, key));
  if (bounds.length === 0 || !exactKeys(value, ["direction", ...bounds])) return false;
  if (value.direction !== "incoming" && value.direction !== "outgoing" && value.direction !== "both") return false;
  if (!bounds.every(key => validUnits(value[key]))) return false;
  return bounds.length === 1 || BigInt(value.minUnits as string) <= BigInt(value.maxUnits as string);
}

export const MAX_PROFILE_WALLETS = 100;
export const MAX_PROFILE_CONTACTS = 1_000;
export const MAX_DEVICE_PROFILES = 100;
export const PROFILE_LIMIT_NOTICE = `This device already has ${MAX_DEVICE_PROFILES} profiles.`;

function parseWallets(raw: unknown): WalletReference[] {
  if (!Array.isArray(raw) || raw.length > MAX_PROFILE_WALLETS) invalid("Invalid wallet references. Existing data was not changed.");
  const ids = new Set<string>();
  return raw.map(value => {
    const optional = ["index", "publicKey", "firstAddress", "selection", "alerts", "icon"].filter(key => isRecord(value) && Object.hasOwn(value, key));
    // A tracked address may hold an alert rule and icon, never a signing field.
    const signing = optional.filter(key => key !== "alerts" && key !== "icon");
    if (!isRecord(value) || !exactKeys(value, ["id", "name", "kind", "address", "createdAt", ...optional]) || !validId(value.id) || ids.has(value.id) || !validText(value.name, 80) || !validText(value.createdAt, 64) || typeof value.address !== "string") {
      invalid("Invalid wallet reference. Existing data was not changed.");
    }
    const validIndex = value.index === undefined || (Number.isSafeInteger(value.index) && (value.index as number) >= 0 && (value.index as number) <= MAX_INDEX);
    const validKept = value.selection === undefined || (typeof value.selection === "string" && value.selection.length <= MAX_SELECTION_CHARS);
    const validKey = value.publicKey === undefined || validPublicKey(value.publicKey);
    // A first address belongs to a wallet above index 0, and is never the wallet's own address.
    const validFirst = value.firstAddress === undefined || (typeof value.firstAddress === "string" && typeof value.index === "number" && value.index > 0
      && validAddressReference(value.firstAddress) && value.firstAddress !== value.address);
    const validAlerts = !Object.hasOwn(value, "alerts") || validAlertRule(value.alerts);
    const valid = value.kind === "phrase" ? validAddressReference(value.address) && validIndex && validKey && validFirst && validKept && validAlerts
      : value.kind === "watch" ? validAddressReference(value.address) && signing.length === 0 && validAlerts
      : false;
    if (!valid || (Object.hasOwn(value, "icon") && !validWalletIcon(value.icon))) invalid("Invalid wallet reference. Existing data was not changed.");
    ids.add(value.id);
    return {
      id: value.id, name: value.name, kind: value.kind as WalletReference["kind"], address: value.address, createdAt: value.createdAt,
      ...(Object.hasOwn(value, "icon") && typeof value.icon === "string" ? { icon: value.icon } : {}),
      ...(typeof value.index === "number" ? { index: value.index } : {}),
      ...(typeof value.publicKey === "string" ? { publicKey: value.publicKey } : {}),
      ...(typeof value.firstAddress === "string" ? { firstAddress: value.firstAddress } : {}),
      ...(typeof value.selection === "string" ? { selection: value.selection } : {}),
      ...(validAlertRule(value.alerts) ? { alerts: { direction: value.alerts.direction, ...(value.alerts.minUnits !== undefined ? { minUnits: value.alerts.minUnits } : {}),
        ...(value.alerts.maxUnits !== undefined ? { maxUnits: value.alerts.maxUnits } : {}) } } : {})
    };
  });
}

function parseContacts(raw: unknown): Contact[] {
  if (!Array.isArray(raw) || raw.length > MAX_PROFILE_CONTACTS) invalid("Invalid contacts. Existing data was not changed.");
  const ids = new Set<string>();
  return raw.map(value => {
    const hasIcon = isRecord(value) && Object.hasOwn(value, "icon");
    if (!isRecord(value) || !exactKeys(value, ["id", "name", "address", "note", ...(hasIcon ? ["icon"] : [])])
      || !validId(value.id) || ids.has(value.id) || !validText(value.name, 80)
      || typeof value.address !== "string" || !validAddressReference(value.address)
      || !validText(value.note, 1000, true, true) || (hasIcon && !validContactIcon(value.icon))) {
      invalid("Invalid contact. Existing data was not changed.");
    }
    ids.add(value.id);
    return {
      id: value.id, name: value.name, address: value.address, note: value.note,
      ...(hasIcon && typeof value.icon === "string" ? { icon: value.icon } : {}),
    };
  });
}

function validSelection(selectedWalletId: unknown, wallets: WalletReference[]): selectedWalletId is string | null {
  return selectedWalletId === null || (typeof selectedWalletId === "string" && wallets.some(wallet => wallet.id === selectedWalletId));
}

/**
 * The profile's network: accepted only as `{ kind: "testnet" | "custom", relay, indexer?, nethash?, chainId? }` with
 * node addresses of the exact form `checkEndpoint` writes (`networks.ts`). Once pinned, `nethash` is 64 lowercase hex
 * digits and `chainId` decimal text from 1 to 2^64 - 1. Any other value, a word included, is refused and never
 * replaced (rules.md, rule 14). A record of the removed legacy devnet is refused like any other unknown record.
 *
 * Desktop only: `validate_network` in `src-tauri/src/lib.rs` checks the same records again, and
 * `node_request` sends only to an address a saved profile names. A mobile wallet checks against its
 * hosted HTTPS endpoint instead.
 */
function validNetwork(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const pinned = (Object.hasOwn(value, "nethash") ? ["nethash"] : []).concat(Object.hasOwn(value, "chainId") ? ["chainId"] : []);
  const pinOk = (value.nethash === undefined || (typeof value.nethash === "string" && /^[a-f0-9]{64}$/.test(value.nethash)))
    && (value.chainId === undefined || (typeof value.chainId === "string" && /^[1-9][0-9]{0,19}$/.test(value.chainId) && BigInt(value.chainId) < (1n << 64n)));
  if (value.kind !== "testnet" && value.kind !== "custom") return false;
  const indexer = Object.hasOwn(value, "indexer") ? ["indexer"] : [];
  return exactKeys(value, ["kind", "relay", ...indexer, ...pinned]) && validNodeBase(value.relay) && (value.indexer === undefined || validNodeBase(value.indexer)) && pinOk;
}

export function parseUserProfile(raw: unknown): UserProfile {
  const keys = ["id", "name", "createdAt", "network", "currency", "hideBalances", "selectedWalletId", "wallets", "contacts"];
  const optionalKeys = ["avatarId", "badge", "backgroundId", "backgroundMotion", "hideName"];
  if (!isRecord(raw) || !exactKeys(raw, [...keys, ...optionalKeys.filter(key => Object.hasOwn(raw, key))])
    || !validId(raw.id) || !validText(raw.name, 80) || !validText(raw.createdAt, 64) || !validNetwork(raw.network)
    || (raw.currency !== "USD" && raw.currency !== "EUR") || typeof raw.hideBalances !== "boolean"
    || (Object.hasOwn(raw, "hideName") && typeof raw.hideName !== "boolean")
    || (Object.hasOwn(raw, "badge") && !validWalletIcon(raw.badge))
    || (Object.hasOwn(raw, "avatarId") && raw.avatarId !== null && !validAvatarId(raw.avatarId))
    || (Object.hasOwn(raw, "backgroundId") && raw.backgroundId !== null && !validBackgroundId(raw.backgroundId))
    || (Object.hasOwn(raw, "backgroundMotion") && typeof raw.backgroundMotion !== "boolean")) {
    invalid("Invalid user profile. Existing data was not changed.");
  }
  const wallets = parseWallets(raw.wallets);
  const contacts = parseContacts(raw.contacts);
  if (!validSelection(raw.selectedWalletId, wallets)) invalid("Selected wallet is missing from its user profile. Existing data was not changed.");
  return {
    id: raw.id,
    name: raw.name,
    ...(Object.hasOwn(raw, "badge") && typeof raw.badge === "string" ? { badge: raw.badge } : {}),
    avatarId: typeof raw.avatarId === "string" ? raw.avatarId : null,
    backgroundId: Object.hasOwn(raw, "backgroundId") ? (typeof raw.backgroundId === "string" ? raw.backgroundId : null) : "roots",
    backgroundMotion: raw.backgroundMotion === true,
    createdAt: raw.createdAt,
    network: raw.network as NetworkSetting,
    currency: raw.currency,
    hideBalances: raw.hideBalances,
    ...(Object.hasOwn(raw, "hideName") && typeof raw.hideName === "boolean" ? { hideName: raw.hideName } : {}),
    selectedWalletId: raw.selectedWalletId,
    wallets,
    contacts
  };
}

function parseProfileSummary(raw: unknown): ProfileSummary {
  const keys = ["id", "name", "createdAt", "networkLabel", "requiresMigration"];
  const optionalKeys = ["avatarId", "backgroundId", "backgroundMotion", "hideName"];
  if (!isRecord(raw) || !exactKeys(raw, [...keys, ...optionalKeys.filter(key => Object.hasOwn(raw, key))])
    || !validId(raw.id) || !validText(raw.name, 80) || !validText(raw.createdAt, 64)
    || !validText(raw.networkLabel, 40) || typeof raw.requiresMigration !== "boolean"
    || (Object.hasOwn(raw, "hideName") && typeof raw.hideName !== "boolean")
    || (Object.hasOwn(raw, "avatarId") && raw.avatarId !== null && !validAvatarId(raw.avatarId))
    || (Object.hasOwn(raw, "backgroundId") && raw.backgroundId !== null && !validBackgroundId(raw.backgroundId))
    || (Object.hasOwn(raw, "backgroundMotion") && typeof raw.backgroundMotion !== "boolean")) {
    invalid("Invalid profile summary. Existing data was not changed.");
  }
  return {
    id: raw.id,
    name: raw.name,
    ...(Object.hasOwn(raw, "hideName") && typeof raw.hideName === "boolean" ? { hideName: raw.hideName } : {}),
    avatarId: typeof raw.avatarId === "string" ? raw.avatarId : null,
    backgroundId: Object.hasOwn(raw, "backgroundId") ? (typeof raw.backgroundId === "string" ? raw.backgroundId : null) : "roots",
    backgroundMotion: raw.backgroundMotion === true,
    createdAt: raw.createdAt,
    networkLabel: raw.networkLabel,
    requiresMigration: raw.requiresMigration
  };
}

export function parseProfileIndex(raw: unknown): ProfileIndex {
  if (!isRecord(raw) || !exactKeys(raw, ["version", "theme", "profiles"]) || raw.version !== 3 || (raw.theme !== "light" && raw.theme !== "dark") || !Array.isArray(raw.profiles) || raw.profiles.length > MAX_DEVICE_PROFILES) {
    invalid();
  }
  const ids = new Set<string>();
  const profiles = raw.profiles.map(value => {
    const summary = parseProfileSummary(value);
    if (ids.has(summary.id)) invalid("Duplicate user profile ID. Existing data was not changed.");
    ids.add(summary.id);
    return summary;
  });
  return { version: 3, theme: raw.theme, profiles };
}

export function parseUnlockedProfile(raw: unknown): UnlockedProfileData {
  if (!isRecord(raw) || !exactKeys(raw, ["profile", "legacyPasswordWalletIds"]) || !Array.isArray(raw.legacyPasswordWalletIds) || !raw.legacyPasswordWalletIds.every(validId)) {
    invalid("Invalid unlocked profile data.");
  }
  return {
    profile: parseUserProfile(raw.profile),
    legacyPasswordWalletIds: [...raw.legacyPasswordWalletIds]
  };
}

function parseV2(raw: Record<string, unknown>): AppState {
  if (!exactKeys(raw, ["version", "theme", "userProfiles"]) || raw.version !== 2 || (raw.theme !== "light" && raw.theme !== "dark") || !Array.isArray(raw.userProfiles) || raw.userProfiles.length > MAX_DEVICE_PROFILES) invalid();
  const ids = new Set<string>();
  const userProfiles = raw.userProfiles.map(value => {
    const profile = parseUserProfile(value);
    if (ids.has(profile.id)) invalid("Duplicate user profile ID. Existing data was not changed.");
    ids.add(profile.id);
    return profile;
  });
  return { version: 2, theme: raw.theme, userProfiles };
}

function parseState(raw: unknown): AppState {
  if (!isRecord(raw)) invalid();
  if (raw.version === 2) return parseV2(raw);
  invalid();
}

export async function loadAppState(): Promise<AppState> {
  if (isTauri()) return parseState(await invoke("load_app_state"));
  const saved = window.localStorage.getItem(storageKey);
  if (!saved) return emptyState;
  let parsed: unknown;
  try { parsed = JSON.parse(saved); }
  catch { invalid(); }
  return parseState(parsed);
}

/**
 * What the desktop app answers a save when the holder kept the old network pin in its own dialog
 * (`PIN_NOT_CHANGED` in src-tauri/src/lib.rs; a test there keeps the two equal). Nothing was saved.
 */
export const PIN_NOT_CHANGED = "The pinned network was not changed.";

/** Whether `error` is that answer. */
export function isPinDeclined(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes(PIN_NOT_CHANGED);
}

export async function saveAppState(state: AppState): Promise<void> {
  const projected = parseV2(state as unknown as Record<string, unknown>);
  if (isTauri()) {
    await invoke("save_app_state", { state: projected });
  } else {
    window.localStorage.setItem(storageKey, JSON.stringify(projected));
  }
}
