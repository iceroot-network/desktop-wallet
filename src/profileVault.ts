// Typed IPC bridge for the unified profile vault commands in `src-tauri/src/lib.rs`.
//
// In Tauri, every profile's metadata is encrypted at rest under its profile password in
// `vaults/p-<hex>.irvault`, while `app-state.json` stores only non-sensitive profile summaries.
// Outside Tauri (browser preview), vaults live strictly in this module's memory and are never
// persisted to browser storage.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { lockAll, lockCount, registerOpenCheck } from "./keys";
import {
  PqError,
  enqueueNativeLock,
  forgetOpenWalletKeys,
  lockSettled,
  passwordProblem,
  revealed,
  secret,
  toPqError,
  type PqPlace,
} from "./pqKeys";
import {
  emptyProfileIndex,
  MAX_DEVICE_PROFILES,
  networkDisplayLabel,
  PROFILE_LIMIT_NOTICE,
  parseProfileIndex,
  parseUnlockedProfile,
  parseUserProfile,
  type ProfileIndex,
  type ProfileSummary,
  type UnlockedProfileData,
  type UserProfile,
} from "./storage";

export { secret };

/** Explain a local save failure without including the device's error message. */
export function preferenceSaveError(reason: unknown, fallback: string): string {
  return reason instanceof PqError && reason.code === "IoError"
    ? "Could not save this change on this device. Check available disk space and file permissions, then try again."
    : fallback;
}

export type VaultSealedWallet = {
  readonly address: string;
  readonly publicKey: string;
};

export type LegacyWalletInfo = {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly index: number;
  readonly hasKeystore: boolean;
};

export type LegacyProfileInfo = {
  readonly id: string;
  readonly name: string;
  readonly avatarId?: string | null;
  readonly backgroundId?: string | null;
  readonly backgroundMotion?: boolean;
  readonly networkLabel: string;
  readonly wallets: readonly LegacyWalletInfo[];
};

export type MigrateBeginResult = {
  readonly profile: UserProfile;
  readonly autoMatchedWalletIds: readonly string[];
  readonly remainingLegacyWalletIds: readonly string[];
};

export type MigrateWalletResult = {
  readonly remainingLegacyWalletIds: readonly string[];
};

type VaultSession = Readonly<{ profileId: string; generation: string | null }>;
let activeVault: VaultSession | null = null;

/** Retain the identity of this opening, even if the same profile is reopened later. */
export function currentVaultSession(profileId: string): VaultSession | null {
  return activeVault?.profileId === profileId ? activeVault : null;
}

function activate(profileId: string, generation?: unknown) {
  activeVault = Object.freeze({
    profileId,
    generation: typeof generation === "string" && /^[1-9][0-9]{0,19}$/.test(generation) ? generation : null,
  });
}

function opened(raw: { reminderSession?: unknown }): UnlockedProfileData {
  const { reminderSession, ...payload } = raw;
  const result = parseUnlockedProfile(payload);
  activate(result.profile.id, reminderSession);
  return result;
}

/** Whether a profile vault is currently unlocked in this session. */
export function isProfileVaultUnlocked(): boolean {
  return activeVault !== null;
}

registerOpenCheck(isProfileVaultUnlocked);

async function vaultInvoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (reason) {
    throw toPqError(reason, "read");
  }
}

// ---- In-memory preview fallback (!isTauri()): zero secrets in browser storage ----

type PreviewEntry = {
  profile: UserProfile;
  password: string;
  legacyWalletIds: string[];
};

let previewTheme: "light" | "dark" = "dark";
const previewVaults = new Map<string, PreviewEntry>();
const previewLegacy = new Map<string, UserProfile>();

function summaryOf(profile: UserProfile, requiresMigration: boolean): ProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    ...(profile.hideName === undefined ? {} : { hideName: profile.hideName }),
    avatarId: profile.avatarId ?? null,
    backgroundId: profile.backgroundId ?? "roots",
    backgroundMotion: profile.backgroundMotion === true,
    createdAt: profile.createdAt,
    networkLabel: networkDisplayLabel(profile.network),
    requiresMigration,
  };
}

function previewIndex(): ProfileIndex {
  return {
    version: 3,
    theme: previewTheme,
    profiles: [
      ...[...previewVaults.values()].map(entry => summaryOf(entry.profile, false)),
      ...[...previewLegacy.values()].map(profile => summaryOf(profile, true)),
    ],
  };
}

/** Test-only helper to reset the in-memory browser preview vault store between test cases. */
export function resetPreviewVaultForTests(): void {
  activeVault = null;
  previewTheme = "dark";
  previewVaults.clear();
  previewLegacy.clear();
}

export async function loadProfileIndex(): Promise<ProfileIndex> {
  if (isTauri()) return parseProfileIndex(await vaultInvoke("load_profile_index"));
  return previewIndex();
}

export async function saveAppTheme(theme: "light" | "dark"): Promise<"light" | "dark"> {
  if (isTauri()) return vaultInvoke<"light" | "dark">("save_app_theme", { theme });
  previewTheme = theme;
  return theme;
}

// Recheck on both sides of IPC. A system lock can land while waiting for a
// previous wipe, or while the native side is opening the vault.
async function openSession<T>(open: () => Promise<T>): Promise<T> {
  const before = lockCount();
  await lockSettled();
  if (before !== lockCount()) throw new PqError("VaultLocked", "The profile locked. Try again.");
  const result = await open();
  if (before !== lockCount()) {
    await lockProfileVault();
    throw new PqError("VaultLocked", "The profile locked. Try again.");
  }
  return result;
}

export async function createProfileVault(profile: UserProfile, password: string): Promise<UnlockedProfileData> {
  const checked = parseUserProfile(profile);
  const problem = passwordProblem(password);
  if (problem) throw new PqError("InvalidPassword", problem);
  if (isTauri()) {
    return opened(await openSession(() => vaultInvoke<{ reminderSession?: unknown }>("profile_create", {
      profile: checked,
      password: secret(password),
    })));
  }
  if (previewVaults.has(checked.id) || previewLegacy.has(checked.id)) {
    throw new PqError("ProfileExists", "A profile with this ID already exists.");
  }
  if (previewVaults.size + previewLegacy.size >= MAX_DEVICE_PROFILES) throw new Error(PROFILE_LIMIT_NOTICE);
  previewVaults.set(checked.id, { profile: structuredClone(checked), password, legacyWalletIds: [] });
  activate(checked.id);
  return { profile: structuredClone(checked), legacyPasswordWalletIds: [] };
}

export async function unlockProfileVault(profileId: string, password: string): Promise<UnlockedProfileData> {
  if (isTauri()) {
    return opened(await openSession(() => vaultInvoke<{ reminderSession?: unknown }>("profile_unlock", {
      profileId,
      password: secret(password),
    })));
  }
  if (previewLegacy.has(profileId)) {
    throw new PqError("LegacyProfile", "This profile needs a profile password before it can be unlocked.");
  }
  const entry = previewVaults.get(profileId);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
  activate(profileId);
  return { profile: structuredClone(entry.profile), legacyPasswordWalletIds: [...entry.legacyWalletIds] };
}

/**
 * Locks wallet keys AND the active profile vault in order on the shared native lock chain.
 * Distinct from `lockAll()` in `keys.ts`, which locks wallet keys only.
 */
export async function lockProfileVault(): Promise<void> {
  activeVault = null;
  lockAll();
  await enqueueNativeLock(async () => {
    await invoke("profile_lock");
  });
}

export async function saveUnlockedProfile(profile: UserProfile): Promise<UnlockedProfileData> {
  const checked = parseUserProfile(profile);
  if (isTauri()) {
    return parseUnlockedProfile(await vaultInvoke("profile_save", { profile: checked }));
  }
  if (activeVault?.profileId !== checked.id) {
    throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
  }
  const entry = previewVaults.get(checked.id);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  const validIds = new Set(checked.wallets.map(wallet => wallet.id));
  entry.profile = structuredClone(checked);
  entry.legacyWalletIds = entry.legacyWalletIds.filter(id => validIds.has(id));
  return { profile: structuredClone(entry.profile), legacyPasswordWalletIds: [...entry.legacyWalletIds] };
}

export async function verifyProfilePassword(profileId: string, password: string): Promise<void> {
  if (isTauri()) {
    await vaultInvoke("profile_verify_password", { profileId, password: secret(password) });
    return;
  }
  const entry = previewVaults.get(profileId);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
}

export async function changeProfilePassword(profileId: string, oldPassword: string, newPassword: string): Promise<void> {
  const problem = passwordProblem(newPassword);
  if (problem) throw new PqError("InvalidPassword", problem);
  if (isTauri()) {
    const before = lockCount();
    await lockSettled();
    if (before !== lockCount()) throw new PqError("VaultLocked", "The profile locked. Try again.");
    await vaultInvoke("profile_change_password", {
      profileId,
      oldPassword: secret(oldPassword),
      newPassword: secret(newPassword),
    });
    // The native change closed the old keys. A later session owns its own entries.
    if (before === lockCount()) forgetOpenWalletKeys();
    return;
  }
  if (activeVault?.profileId !== profileId) {
    throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
  }
  const entry = previewVaults.get(profileId);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  if (entry.password !== oldPassword) throw new PqError("WrongPassword", "That password did not unlock this profile.");
  entry.password = newPassword;
}

export async function renameLockedProfile(profileId: string, newName: string, password: string): Promise<ProfileIndex> {
  if (isTauri()) {
    return parseProfileIndex(await vaultInvoke("profile_rename_locked", {
      profileId,
      newName,
      password: secret(password),
    }));
  }
  const entry = previewVaults.get(profileId);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
  entry.profile = { ...entry.profile, name: newName.trim() };
  return previewIndex();
}

export async function removeProfileVault(
  profileId: string,
  auth: { readonly password?: string; readonly forceConfirmName?: string },
): Promise<ProfileIndex> {
  if (isTauri()) {
    const next = parseProfileIndex(await vaultInvoke("profile_remove", {
      profileId,
      password: auth.password !== undefined ? secret(auth.password) : null,
      forceConfirmName: auth.forceConfirmName ?? null,
    }));
    if (activeVault?.profileId === profileId) {
      activeVault = null;
    }
    return next;
  }
  const entry = previewVaults.get(profileId);
  if (entry) {
    const forced = auth.forceConfirmName !== undefined && auth.forceConfirmName === entry.profile.name;
    if (!forced) {
      if (auth.password === undefined) throw new PqError("InvalidArgument", "Enter the profile password or confirm the exact profile name.");
      if (entry.password !== auth.password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
    }
    previewVaults.delete(profileId);
    if (activeVault?.profileId === profileId) {
      activeVault = null;
    }
    return previewIndex();
  }
  const legacy = previewLegacy.get(profileId);
  if (legacy) {
    if (auth.forceConfirmName !== legacy.name) throw new PqError("InvalidArgument", "Type the exact profile name to remove this profile.");
    previewLegacy.delete(profileId);
    return previewIndex();
  }
  throw new PqError("ProfileNotFound", "That profile was not found.");
}

export function resetNeedsRecovery(error: unknown): error is PqError {
  return error instanceof PqError && (error.code === "ResetCleanupPending" || error.code === "ResetRestorePending");
}

export async function resetAllProfiles(auth: {
  readonly profileId?: string;
  readonly password?: string;
  readonly confirmReset: boolean;
}): Promise<ProfileIndex> {
  if (!auth.confirmReset) throw new PqError("InvalidArgument", "Reset confirmation is required.");
  if (!auth.profileId || !auth.password) throw new PqError("InvalidArgument", "Enter your profile password to clear all data.");
  if (isTauri()) {
    try {
      const next = parseProfileIndex(await vaultInvoke("profile_reset_all", {
        profileId: auth.profileId,
        password: secret(auth.password),
        confirmReset: true,
      }));
      activeVault = null;
      return next;
    } catch (error) {
      if (resetNeedsRecovery(error)) {
        activeVault = null;
      }
      throw error;
    }
  }
  const entry = previewVaults.get(auth.profileId);
  if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
  if (entry.password !== auth.password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
  previewVaults.clear();
  previewLegacy.clear();
  previewTheme = "dark";
  activeVault = null;
  return emptyProfileIndex;
}

export async function sealNewWithVault(profileId: string, walletId: string, phrase: number): Promise<VaultSealedWallet> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  await lockSettled();
  return vaultInvoke<VaultSealedWallet>("vault_seal_new_wallet", { profileId, walletId, phrase });
}

export async function sealTypedWithVault(profileId: string, walletId: string, phrase: string): Promise<VaultSealedWallet> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  await lockSettled();
  return vaultInvoke<VaultSealedWallet>("vault_seal_typed_wallet", {
    profileId,
    walletId,
    phrase: secret(phrase.trim()),
  });
}

export async function revealPhraseWithVault(
  profileId: string,
  walletId: string,
  password: string,
  place: PqPlace,
  legacyWalletPassword?: string,
): Promise<readonly string[]> {
  if (!isTauri()) throw new PqError("Unavailable", "Post-quantum keys need the desktop app.");
  await lockSettled();
  const bytes = await vaultInvoke<number[]>("vault_reveal_phrase", {
    profileId,
    walletId,
    password: secret(password),
    legacyWalletPassword: legacyWalletPassword !== undefined ? secret(legacyWalletPassword) : null,
    index: place.index,
    address: place.address,
  });
  return revealed(bytes).split(" ");
}

export async function loadLegacyProfileInfo(profileId: string): Promise<LegacyProfileInfo> {
  if (isTauri()) return vaultInvoke<LegacyProfileInfo>("profile_legacy_info", { profileId });
  const legacy = previewLegacy.get(profileId);
  if (!legacy) throw new PqError("ProfileNotFound", "That profile was not found.");
  return {
    id: legacy.id,
    name: legacy.name,
    avatarId: legacy.avatarId ?? null,
    backgroundId: legacy.backgroundId ?? "roots",
    backgroundMotion: legacy.backgroundMotion === true,
    networkLabel: networkDisplayLabel(legacy.network),
    wallets: legacy.wallets
      .filter(wallet => wallet.kind === "phrase")
      .map(wallet => ({ id: wallet.id, name: wallet.name, address: wallet.address, index: wallet.index ?? 0, hasKeystore: false })),
  };
}

export async function beginProfileMigration(profileId: string, newPassword: string): Promise<MigrateBeginResult> {
  const problem = passwordProblem(newPassword);
  if (problem) throw new PqError("InvalidPassword", problem);
  if (isTauri()) {
    const raw = await openSession(() => vaultInvoke<MigrateBeginResult & { reminderSession?: unknown }>("profile_migrate_begin", {
      profileId,
      newPassword: secret(newPassword),
    }));
    const profile = parseUserProfile(raw.profile);
    activate(profile.id, raw.reminderSession);
    return {
      profile,
      autoMatchedWalletIds: [...raw.autoMatchedWalletIds],
      remainingLegacyWalletIds: [...raw.remainingLegacyWalletIds],
    };
  }
  const legacy = previewLegacy.get(profileId);
  if (!legacy) throw new PqError("ProfileNotFound", "That profile was not found.");
  previewLegacy.delete(profileId);
  previewVaults.set(profileId, { profile: structuredClone(legacy), password: newPassword, legacyWalletIds: [] });
  activate(profileId);
  return { profile: structuredClone(legacy), autoMatchedWalletIds: [], remainingLegacyWalletIds: [] };
}

export async function migrateLegacyWallet(profileId: string, walletId: string, oldPassword: string): Promise<MigrateWalletResult> {
  if (isTauri()) {
    await lockSettled();
    return vaultInvoke<MigrateWalletResult>("profile_migrate_wallet", {
      profileId,
      walletId,
      oldPassword: secret(oldPassword),
    });
  }
  const entry = previewVaults.get(profileId);
  if (!entry || activeVault?.profileId !== profileId) {
    throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
  }
  entry.legacyWalletIds = entry.legacyWalletIds.filter(id => id !== walletId);
  return { remainingLegacyWalletIds: [...entry.legacyWalletIds] };
}
