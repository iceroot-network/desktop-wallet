import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { lockAll, registerOpenCheck } from "../keys";
import { PqError } from "../pqKeys";
import {
  emptyProfileIndex,
  networkDisplayLabel,
  type ProfileIndex,
  type ProfileSummary,
  type UnlockedProfileData,
  type UserProfile,
} from "../storage";
import type * as ProfileVaultModule from "../profileVault";

export const TEST_PASSWORD = "test-profile-passphrase";

type VaultRecord = {
  profile: UserProfile;
  password: string;
  legacyWalletIds: string[];
};

function summaryOf(profile: UserProfile, requiresMigration: boolean): ProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    avatarId: profile.avatarId ?? null,
    backgroundId: profile.backgroundId ?? "roots",
    backgroundMotion: profile.backgroundMotion === true,
    createdAt: profile.createdAt,
    networkLabel: networkDisplayLabel(profile.network),
    requiresMigration,
  };
}

/**
 * In-memory test double for `src/profileVault.ts` used by App-level tests.
 * Keeps every vault strictly in memory and exposes spies for each vault IPC command.
 */
export function createVaultHarness() {
  let theme: "light" | "dark" = "dark";
  let unlockedId: string | null = null;
  const vaults = new Map<string, VaultRecord>();
  const legacy = new Map<string, UserProfile>();

  const buildIndex = (): ProfileIndex => ({
    version: 3,
    theme,
    profiles: [
      ...[...vaults.values()].map(entry => summaryOf(entry.profile, false)),
      ...[...legacy.values()].map(profile => summaryOf(profile, true)),
    ],
  });

  const mocks = {
    loadIndex: vi.fn<() => Promise<ProfileIndex>>(),
    saveTheme: vi.fn<(next: "light" | "dark") => Promise<"light" | "dark">>(),
    create: vi.fn<(profile: UserProfile, password: string) => Promise<UnlockedProfileData>>(),
    unlock: vi.fn<(profileId: string, password: string) => Promise<UnlockedProfileData>>(),
    lock: vi.fn<() => Promise<void>>(),
    save: vi.fn<(profile: UserProfile) => Promise<UnlockedProfileData>>(),
    verify: vi.fn<(profileId: string, password: string) => Promise<void>>(),
    changePassword: vi.fn<(profileId: string, oldPassword: string, newPassword: string) => Promise<void>>(),
    rename: vi.fn<(profileId: string, newName: string, password: string) => Promise<ProfileIndex>>(),
    remove: vi.fn<(profileId: string, auth: { readonly password?: string; readonly forceConfirmName?: string }) => Promise<ProfileIndex>>(),
    resetAll: vi.fn<(auth: { readonly profileId?: string; readonly password?: string; readonly confirmReset: boolean }) => Promise<ProfileIndex>>(),
    sealNew: vi.fn<(profileId: string, walletId: string, phrase: number) => Promise<{ address: string; publicKey: string }>>(),
    sealTyped: vi.fn<(profileId: string, walletId: string, phrase: string) => Promise<{ address: string; publicKey: string }>>(),
    revealPhrase: vi.fn<(profileId: string, walletId: string, password: string, place: { index: number; address: string }, legacyPassword?: string) => Promise<readonly string[]>>(),
    legacyInfo: vi.fn<(profileId: string) => Promise<ProfileVaultModule.LegacyProfileInfo>>(),
    migrateBegin: vi.fn<(profileId: string, newPassword: string) => Promise<ProfileVaultModule.MigrateBeginResult>>(),
    migrateWallet: vi.fn<(profileId: string, walletId: string, oldPassword: string) => Promise<ProfileVaultModule.MigrateWalletResult>>(),
  };

  function installDefaults() {
    mocks.loadIndex.mockImplementation(async () => structuredClone(buildIndex()));
    mocks.saveTheme.mockImplementation(async next => {
      theme = next;
      return next;
    });
    mocks.create.mockImplementation(async (profile, password) => {
      if ([...password].length < 12) throw new PqError("InvalidPassword", "Use at least 12 characters.");
      if (vaults.has(profile.id) || legacy.has(profile.id)) throw new PqError("ProfileExists", "A profile with this ID already exists.");
      vaults.set(profile.id, { profile: structuredClone(profile), password, legacyWalletIds: [] });
      unlockedId = profile.id;
      return { profile: structuredClone(profile), legacyPasswordWalletIds: [] };
    });
    mocks.unlock.mockImplementation(async (profileId, password) => {
      if (legacy.has(profileId)) throw new PqError("LegacyProfile", "This profile needs a profile password before it can be unlocked.");
      const entry = vaults.get(profileId);
      if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
      if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
      unlockedId = profileId;
      return { profile: structuredClone(entry.profile), legacyPasswordWalletIds: [...entry.legacyWalletIds] };
    });
    mocks.lock.mockImplementation(async () => {
      unlockedId = null;
      lockAll();
    });
    mocks.save.mockImplementation(async profile => {
      if (unlockedId !== profile.id) throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
      const entry = vaults.get(profile.id);
      if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
      const validIds = new Set(profile.wallets.map(wallet => wallet.id));
      entry.profile = structuredClone(profile);
      entry.legacyWalletIds = entry.legacyWalletIds.filter(id => validIds.has(id));
      return { profile: structuredClone(entry.profile), legacyPasswordWalletIds: [...entry.legacyWalletIds] };
    });
    mocks.verify.mockImplementation(async (profileId, password) => {
      const entry = vaults.get(profileId);
      if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
      if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
    });
    mocks.changePassword.mockImplementation(async (profileId, oldPassword, newPassword) => {
      if ([...newPassword].length < 12) throw new PqError("InvalidPassword", "Use at least 12 characters.");
      if (unlockedId !== profileId) throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
      const entry = vaults.get(profileId);
      if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
      if (entry.password !== oldPassword) throw new PqError("WrongPassword", "That password did not unlock this profile.");
      entry.password = newPassword;
    });
    mocks.rename.mockImplementation(async (profileId, newName, password) => {
      const entry = vaults.get(profileId);
      if (!entry) throw new PqError("ProfileNotFound", "That profile was not found.");
      if (entry.password !== password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
      entry.profile = { ...entry.profile, name: newName.trim() };
      return structuredClone(buildIndex());
    });
    mocks.remove.mockImplementation(async (profileId, auth) => {
      const entry = vaults.get(profileId);
      if (entry) {
        const forced = auth.forceConfirmName !== undefined && auth.forceConfirmName === entry.profile.name;
        if (!forced && entry.password !== auth.password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
        vaults.delete(profileId);
        if (unlockedId === profileId) unlockedId = null;
        return structuredClone(buildIndex());
      }
      const old = legacy.get(profileId);
      if (old) {
        if (auth.forceConfirmName !== old.name) throw new PqError("InvalidArgument", "Type the exact profile name to remove this profile.");
        legacy.delete(profileId);
        return structuredClone(buildIndex());
      }
      throw new PqError("ProfileNotFound", "That profile was not found.");
    });
    mocks.resetAll.mockImplementation(async auth => {
      if (!auth.confirmReset) throw new PqError("InvalidArgument", "Reset confirmation is required.");
      if (auth.profileId && vaults.has(auth.profileId)) {
        const entry = vaults.get(auth.profileId)!;
        if (entry.password !== auth.password) throw new PqError("WrongPassword", "That password did not unlock this profile.");
      }
      vaults.clear();
      legacy.clear();
      theme = "dark";
      unlockedId = null;
      return emptyProfileIndex;
    });
    mocks.legacyInfo.mockImplementation(async profileId => {
      const old = legacy.get(profileId);
      if (!old) throw new PqError("ProfileNotFound", "That profile was not found.");
      return {
        id: old.id,
        name: old.name,
        avatarId: old.avatarId ?? null,
        backgroundId: old.backgroundId ?? "roots",
        backgroundMotion: old.backgroundMotion === true,
        networkLabel: networkDisplayLabel(old.network),
        wallets: old.wallets.filter(w => w.kind === "phrase").map(w => ({ id: w.id, name: w.name, address: w.address, index: w.index ?? 0, hasKeystore: true })),
      };
    });
    mocks.migrateBegin.mockImplementation(async (profileId, newPassword) => {
      if ([...newPassword].length < 12) throw new PqError("InvalidPassword", "Use at least 12 characters.");
      const old = legacy.get(profileId);
      if (!old) throw new PqError("ProfileNotFound", "That profile was not found.");
      legacy.delete(profileId);
      vaults.set(profileId, { profile: structuredClone(old), password: newPassword, legacyWalletIds: [] });
      unlockedId = profileId;
      return { profile: structuredClone(old), autoMatchedWalletIds: [], remainingLegacyWalletIds: [] };
    });
    mocks.migrateWallet.mockImplementation(async (profileId, walletId) => {
      const entry = vaults.get(profileId);
      if (!entry || unlockedId !== profileId) throw new PqError("VaultLocked", "This profile is locked. Unlock it to continue.");
      entry.legacyWalletIds = entry.legacyWalletIds.filter(id => id !== walletId);
      return { remainingLegacyWalletIds: [...entry.legacyWalletIds] };
    });
  }

  installDefaults();

  function reset() {
    theme = "dark";
    unlockedId = null;
    vaults.clear();
    legacy.clear();
    for (const fn of Object.values(mocks)) fn.mockReset();
    installDefaults();
  }

  function seed(
    state: { theme?: "light" | "dark"; userProfiles?: readonly UserProfile[]; legacyProfiles?: readonly UserProfile[] },
    password = TEST_PASSWORD,
  ) {
    theme = state.theme ?? "dark";
    unlockedId = null;
    vaults.clear();
    legacy.clear();
    for (const profile of state.userProfiles ?? []) {
      vaults.set(profile.id, { profile: structuredClone(profile), password, legacyWalletIds: [] });
    }
    for (const profile of state.legacyProfiles ?? []) {
      legacy.set(profile.id, structuredClone(profile));
    }
  }

  function asModule(real: typeof ProfileVaultModule): typeof ProfileVaultModule {
    return {
      ...real,
      isProfileVaultUnlocked: () => unlockedId !== null,
      loadProfileIndex: mocks.loadIndex,
      saveAppTheme: mocks.saveTheme,
      createProfileVault: mocks.create,
      unlockProfileVault: mocks.unlock,
      lockProfileVault: mocks.lock,
      saveUnlockedProfile: mocks.save,
      verifyProfilePassword: mocks.verify,
      changeProfilePassword: mocks.changePassword,
      renameLockedProfile: mocks.rename,
      removeProfileVault: mocks.remove,
      resetAllProfiles: mocks.resetAll,
      sealNewWithVault: mocks.sealNew,
      sealTypedWithVault: mocks.sealTyped,
      revealPhraseWithVault: mocks.revealPhrase,
      loadLegacyProfileInfo: mocks.legacyInfo,
      beginProfileMigration: mocks.migrateBegin,
      migrateLegacyWallet: mocks.migrateWallet,
    };
  }

  return {
    mocks,
    seed,
    reset,
    asModule,
    currentTheme: () => theme,
    currentProfile: (id: string) => vaults.get(id)?.profile,
    ticker: "ROOT", isUnlocked: () => unlockedId !== null,
    setUnlocked: (id: string | null) => { unlockedId = id; },
    lastSavedProfile: () => mocks.save.mock.calls.at(-1)?.[0],
  };
}

/** Shared per-test-file vault test double, wired into `anyOpen()` for inactivity-lock tests. */
export const testVault = createVaultHarness();
registerOpenCheck(() => testVault.isUnlocked());

/**
 * Clicks a locked profile on ProfileChooser, enters its password on ProfileUnlockScreen, and unlocks it.
 */
export async function unlockFromChooser(name: string | RegExp = "Test profile", password = TEST_PASSWORD): Promise<void> {
  const label = typeof name === "string" ? await screen.findByText(name) : (await screen.findAllByRole("button", { name })).find(button => button.classList.contains("profile-choice-open"))!;
  fireEvent.click(label.closest("button")!);
  const field = await screen.findByLabelText<HTMLInputElement>(/^Profile password/);
  fireEvent.change(field, { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock profile" }));
}
