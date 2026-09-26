import { invoke, isTauri } from "@tauri-apps/api/core";

export type WalletReference = {
  id: string;
  name: string;
  kind: "workspace" | "watch";
  address: string;
  createdAt: string;
};

export type Contact = {
  id: string;
  name: string;
  address: string;
  note: string;
};

export type UserProfile = {
  id: string;
  name: string;
  avatarId?: string | null;
  backgroundId?: string | null;
  backgroundMotion?: boolean;
  createdAt: string;
  network: "mainnet" | "testnet";
  currency: "USD" | "EUR";
  hideBalances: boolean;
  selectedWalletId: string | null;
  wallets: WalletReference[];
  contacts: Contact[];
};

export type AppState = {
  version: 2;
  theme: "light" | "dark";
  userProfiles: UserProfile[];
};

export const emptyState: AppState = {
  version: 2,
  theme: "dark",
  userProfiles: []
};

const storageKey = "iceroot.wallet.preview.state.v1";
const legacyProfileId = "legacy-v1-profile";
const legacyCreatedAt = "1970-01-01T00:00:00.000Z";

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

export function validBackgroundId(value: unknown): value is string {
  return typeof value === "string" && ["roots", "glacier", "contours", "stars", "crystal", "plain", "aurora", "icefall", "frost", "tides", "orbit", "halo"].includes(value);
}

function validText(value: unknown, maxChars: number, allowEmpty = false, multiline = false): value is string {
  if (typeof value !== "string") return false;
  if ((!allowEmpty && !value.trim()) || [...value].length > maxChars) return false;
  return [...value].every(char => !/\p{Cc}/u.test(char) || (multiline && (char === "\n" || char === "\t")));
}

export function validAddressReference(value: string): boolean {
  return value.length > 0 && new TextEncoder().encode(value).length <= 256 && !/[\s\p{Cc}]/u.test(value);
}

function parseWallets(raw: unknown): WalletReference[] {
  if (!Array.isArray(raw) || raw.length > 100) invalid("Invalid wallet references. Existing data was not changed.");
  const ids = new Set<string>();
  return raw.map(value => {
    if (!isRecord(value) || !exactKeys(value, ["id", "name", "kind", "address", "createdAt"]) || !validId(value.id) || ids.has(value.id) || !validText(value.name, 80) || (value.kind !== "workspace" && value.kind !== "watch") || typeof value.address !== "string" || !validText(value.createdAt, 64) || (value.kind === "workspace" && value.address !== "") || (value.kind === "watch" && !validAddressReference(value.address))) {
      invalid("Invalid wallet reference. Existing data was not changed.");
    }
    ids.add(value.id);
    return { id: value.id, name: value.name, kind: value.kind, address: value.address, createdAt: value.createdAt };
  });
}

function parseContacts(raw: unknown): Contact[] {
  if (!Array.isArray(raw) || raw.length > 1000) invalid("Invalid contacts. Existing data was not changed.");
  const ids = new Set<string>();
  return raw.map(value => {
    if (!isRecord(value) || !exactKeys(value, ["id", "name", "address", "note"]) || !validId(value.id) || ids.has(value.id) || !validText(value.name, 80) || typeof value.address !== "string" || !validAddressReference(value.address) || !validText(value.note, 1000, true, true)) {
      invalid("Invalid contact. Existing data was not changed.");
    }
    ids.add(value.id);
    return { id: value.id, name: value.name, address: value.address, note: value.note };
  });
}

function validSelection(selectedWalletId: unknown, wallets: WalletReference[]): selectedWalletId is string | null {
  return selectedWalletId === null || (typeof selectedWalletId === "string" && wallets.some(wallet => wallet.id === selectedWalletId));
}

function parseUserProfile(raw: unknown): UserProfile {
  const keys = ["id", "name", "createdAt", "network", "currency", "hideBalances", "selectedWalletId", "wallets", "contacts"];
  const optionalKeys = ["avatarId", "backgroundId", "backgroundMotion"];
  if (!isRecord(raw) || !exactKeys(raw, [...keys, ...optionalKeys.filter(key => Object.hasOwn(raw, key))]) || !validId(raw.id) || !validText(raw.name, 80) || !validText(raw.createdAt, 64) || (raw.network !== "mainnet" && raw.network !== "testnet") || (raw.currency !== "USD" && raw.currency !== "EUR") || typeof raw.hideBalances !== "boolean" || (Object.hasOwn(raw, "avatarId") && raw.avatarId !== null && !validAvatarId(raw.avatarId)) || (Object.hasOwn(raw, "backgroundId") && raw.backgroundId !== null && !validBackgroundId(raw.backgroundId)) || (Object.hasOwn(raw, "backgroundMotion") && typeof raw.backgroundMotion !== "boolean")) {
    invalid("Invalid user profile. Existing data was not changed.");
  }
  const wallets = parseWallets(raw.wallets);
  const contacts = parseContacts(raw.contacts);
  if (!validSelection(raw.selectedWalletId, wallets)) invalid("Selected wallet is missing from its user profile. Existing data was not changed.");
  return {
    id: raw.id,
    name: raw.name,
    avatarId: typeof raw.avatarId === "string" ? raw.avatarId : null,
    backgroundId: Object.hasOwn(raw, "backgroundId") ? (typeof raw.backgroundId === "string" ? raw.backgroundId : null) : "roots",
    backgroundMotion: raw.backgroundMotion === true,
    createdAt: raw.createdAt,
    network: raw.network,
    currency: raw.currency,
    hideBalances: raw.hideBalances,
    selectedWalletId: raw.selectedWalletId,
    wallets,
    contacts
  };
}

function parseV2(raw: Record<string, unknown>): AppState {
  if (!exactKeys(raw, ["version", "theme", "userProfiles"]) || raw.version !== 2 || (raw.theme !== "light" && raw.theme !== "dark") || !Array.isArray(raw.userProfiles) || raw.userProfiles.length > 100) invalid();
  const ids = new Set<string>();
  const userProfiles = raw.userProfiles.map(value => {
    const profile = parseUserProfile(value);
    if (ids.has(profile.id)) invalid("Duplicate user profile ID. Existing data was not changed.");
    ids.add(profile.id);
    return profile;
  });
  return { version: 2, theme: raw.theme, userProfiles };
}

function migrateV1(raw: Record<string, unknown>): AppState {
  const bare = exactKeys(raw, ["version", "currency", "hideBalances", "selectedWalletId", "profiles", "contacts"]);
  const withOnboarding = exactKeys(raw, ["version", "profileName", "network", "currency", "hideBalances", "selectedWalletId", "profiles", "contacts"]);
  const withTheme = exactKeys(raw, ["version", "profileName", "network", "theme", "currency", "hideBalances", "selectedWalletId", "profiles", "contacts"]);
  if ((!bare && !withOnboarding && !withTheme) || (raw.currency !== "USD" && raw.currency !== "EUR") || typeof raw.hideBalances !== "boolean" || ((withOnboarding || withTheme) && (!((raw.profileName === null) || validText(raw.profileName, 80)) || (raw.network !== "mainnet" && raw.network !== "testnet"))) || (withTheme && raw.theme !== "light" && raw.theme !== "dark")) invalid();

  const wallets = parseWallets(raw.profiles);
  const contacts = parseContacts(raw.contacts);
  if (!validSelection(raw.selectedWalletId, wallets)) invalid("Selected wallet is missing. Existing data was not changed.");

  const name = withOnboarding || withTheme ? raw.profileName as string | null : null;
  const network = withOnboarding || withTheme ? raw.network as "mainnet" | "testnet" : "mainnet";
  const theme = withTheme ? raw.theme as "light" | "dark" : "dark";
  const shouldImport = name !== null || wallets.length > 0 || contacts.length > 0 || network !== "mainnet" || raw.currency !== "USD" || raw.hideBalances;
  if (!shouldImport) return { version: 2, theme, userProfiles: [] };

  return {
    version: 2,
    theme,
    userProfiles: [{
      id: legacyProfileId,
      name: name ?? "Imported profile",
      avatarId: null,
      backgroundId: "roots",
      backgroundMotion: false,
      createdAt: wallets[0]?.createdAt ?? legacyCreatedAt,
      network,
      currency: raw.currency,
      hideBalances: raw.hideBalances,
      selectedWalletId: raw.selectedWalletId,
      wallets,
      contacts
    }]
  };
}

function parseState(raw: unknown): AppState {
  if (!isRecord(raw)) invalid();
  if (raw.version === 2) return parseV2(raw);
  if (raw.version === 1) return migrateV1(raw);
  invalid();
}

export async function loadAppState(): Promise<AppState> {
  if (isTauri()) return parseState(await invoke("load_app_state"));
  const saved = window.localStorage.getItem(storageKey);
  return saved ? parseState(JSON.parse(saved)) : emptyState;
}

export async function saveAppState(state: AppState): Promise<void> {
  const projected = parseV2(state as unknown as Record<string, unknown>);
  if (isTauri()) {
    await invoke("save_app_state", { state: projected });
  } else {
    window.localStorage.setItem(storageKey, JSON.stringify(projected));
  }
}
