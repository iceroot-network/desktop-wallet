// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyOpen } from "./keys";
import { PqError, lockSettled, openVaultKey, pqKeyFor } from "./pqKeys";
import vaultFixture from "./test/fixtures/upgrade-0.1.10/vault-payload.json";
import { parseUnlockedProfile, PIN_NOT_CHANGED, type ProfileIndex, type UserProfile } from "./storage";

const tauriMocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  invoke: vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<unknown>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => tauriMocks.isTauri(),
  invoke: (cmd: string, args?: Record<string, unknown>) => tauriMocks.invoke(cmd, args),
}));

import {
  beginProfileMigration,
  changeProfilePassword,
  createProfileVault,
  isProfileVaultUnlocked,
  loadLegacyProfileInfo,
  loadProfileIndex,
  lockProfileVault,
  migrateLegacyWallet,
  removeProfileVault,
  renameLockedProfile,
  resetAllProfiles,
  resetPreviewVaultForTests,
  revealPhraseWithVault,
  saveAppTheme,
  saveUnlockedProfile,
  sealNewWithVault,
  sealTypedWithVault,
  secret,
  unlockProfileVault,
  verifyProfilePassword,
} from "./profileVault";

function sampleProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "profile-1",
    name: "Savings",
    avatarId: null,
    backgroundId: "roots",
    backgroundMotion: false,
    network: { kind: "custom", relay: "http://127.0.0.1:4103/api" },
    currency: "USD",
    hideBalances: false,
    selectedWalletId: null,
    wallets: [],
    contacts: [],
    createdAt: "2026-01-01",
    ...overrides,
  };
}

function sampleIndex(profiles: ProfileIndex["profiles"] = []): ProfileIndex {
  return {
    version: 3,
    theme: "dark",
    profiles,
  };
}

function asUtf8Bytes(text: string): number[] {
  return Array.from(new TextEncoder().encode(text));
}

beforeEach(() => {
  tauriMocks.isTauri.mockReturnValue(true);
  tauriMocks.invoke.mockReset();
  resetPreviewVaultForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(async () => {
  tauriMocks.invoke.mockResolvedValue(undefined);
  await lockProfileVault();
  resetPreviewVaultForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("profileVault in Tauri desktop mode", () => {
  test("secret encodes UTF-8 strings into byte arrays", () => {
    expect(secret("pass-123-é")).toEqual(asUtf8Bytes("pass-123-é"));
  });

  test("loadProfileIndex and saveAppTheme call their native commands", async () => {
    const index = sampleIndex([{
      id: "profile-1",
      name: "Savings",
      avatarId: "avatar-01",
      backgroundId: "roots",
      backgroundMotion: false,
      createdAt: "2026-01-01",
      networkLabel: "Devnet",
      requiresMigration: false,
    }]);
    tauriMocks.invoke.mockResolvedValueOnce(index).mockResolvedValueOnce("light");

    await expect(loadProfileIndex()).resolves.toEqual(index);
    await expect(saveAppTheme("light")).resolves.toBe("light");

    expect(tauriMocks.invoke).toHaveBeenNthCalledWith(1, "load_profile_index", {});
    expect(tauriMocks.invoke).toHaveBeenNthCalledWith(2, "save_app_theme", { theme: "light" });
  });

  test("createProfileVault, unlockProfileVault, and lockProfileVault pass passwords as UTF-8 bytes and track open vault state", async () => {
    const profile = sampleProfile();
    tauriMocks.invoke.mockImplementation(async (cmd) => {
      if (cmd === "profile_create" || cmd === "profile_unlock") {
        return { profile, legacyPasswordWalletIds: ["legacy-1"] };
      }
      return undefined;
    });

    expect(isProfileVaultUnlocked()).toBe(false);
    expect(anyOpen()).toBe(false);

    const created = await createProfileVault(profile, "vault-password-123");
    expect(created.profile).toEqual(profile);
    expect(created.legacyPasswordWalletIds).toEqual(["legacy-1"]);
    expect(isProfileVaultUnlocked()).toBe(true);
    expect(anyOpen()).toBe(true);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_create", {
      profile,
      password: asUtf8Bytes("vault-password-123"),
    });

    await lockProfileVault();
    expect(isProfileVaultUnlocked()).toBe(false);
    expect(anyOpen()).toBe(false);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("plugin:iceroot|wallet_lock", undefined);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_lock", undefined);

    const unlocked = await unlockProfileVault("profile-1", "vault-password-123");
    expect(unlocked.profile).toEqual(profile);
    expect(isProfileVaultUnlocked()).toBe(true);
    expect(anyOpen()).toBe(true);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_unlock", {
      profileId: "profile-1",
      password: asUtf8Bytes("vault-password-123"),
    });
  });

  test("a lock during native unlock invalidates its response and leaves no open session", async () => {
    let finish!: () => void;
    tauriMocks.invoke.mockImplementation(async command => {
      if (command !== "profile_unlock") return;
      await new Promise<void>(resolve => { finish = resolve; });
      return { profile: sampleProfile(), legacyPasswordWalletIds: [] };
    });
    const pending = unlockProfileVault("profile-1", "vault-password-123");
    await vi.waitFor(() => expect(finish).toBeDefined());
    await lockProfileVault();
    finish();
    await expect(pending).rejects.toMatchObject({ code: "VaultLocked" });
    expect(isProfileVaultUnlocked()).toBe(false);
    expect(tauriMocks.invoke.mock.calls.at(-1)?.[0]).toBe("profile_lock");
  });

  test.each(["success", "failure", "late", "session changed"] as const)(
    "password rotation invalidates only the previous session entries (%s)", async mode => {
      const place = { index: 0, address: "example" };
      let finish!: () => void;
      const delayed = new Promise<void>(resolve => { finish = resolve; });
      let number = 0;
      let started = false;
      tauriMocks.invoke.mockImplementation(async cmd => {
        if (cmd === "vault_unlock_wallet") {
          const key = ++number;
          if (key === 2 && mode === "late") await delayed;
          return { key, address: place.address, publicKey: "example" };
        }
        if (cmd === "profile_change_password") {
          started = true;
          if (mode === "failure") throw { code: "WrongPassword" };
          if (mode === "session changed") await delayed;
        }
        return undefined;
      });
      const first = await openVaultKey("one", "sample", place);
      const second = openVaultKey("two", "sample", place);
      await vi.waitFor(() => expect(number).toBe(2));
      if (mode !== "late") await second;
      const changing = changeProfilePassword("sample", "example previous value", "example future value");
      if (mode === "failure") {
        await expect(changing).rejects.toMatchObject({ code: "WrongPassword" });
        expect(pqKeyFor("one")).toBe(first);
        expect(pqKeyFor("two")).toBe(await second);
        return;
      }
      if (mode === "session changed") {
        await vi.waitFor(() => expect(started).toBe(true));
        await lockProfileVault();
        const current = await openVaultKey("one", "next", place);
        finish();
        await changing;
        expect(pqKeyFor("one")).toBe(current);
        return;
      }
      await changing;
      if (mode === "late") {
        finish();
        await expect(second).rejects.toMatchObject({ code: "KeyReleased" });
        expect(tauriMocks.invoke).toHaveBeenCalledWith("plugin:iceroot|id_key_release", { key: 2 });
      }
      expect(pqKeyFor("one")).toBeUndefined();
      expect(pqKeyFor("two")).toBeUndefined();
      expect(number).toBe(2);
      expect(tauriMocks.invoke.mock.calls.some(([cmd]) => cmd === "profile_lock" || cmd === "plugin:iceroot|wallet_lock")).toBe(false);
      expect((await openVaultKey("one", "sample", place)).handle).toBe(3);
    },
  );

  test("createProfileVault and changeProfilePassword reject short passwords before crossing IPC", async () => {
    await expect(createProfileVault(sampleProfile(), "too-short")).rejects.toMatchObject({
      code: "InvalidPassword",
    });
    await expect(changeProfilePassword("profile-1", "current-pass-123", "short")).rejects.toMatchObject({
      code: "InvalidPassword",
    });
    expect(tauriMocks.invoke).not.toHaveBeenCalled();
  });

  test("lockProfileVault serializes onto the shared native lock chain and surfaces lock failure via lockSettled", async () => {
    const order: string[] = [];
    tauriMocks.invoke.mockImplementation(async (cmd) => {
      order.push(cmd);
      if (cmd === "profile_lock") throw { code: "LockFailed", message: "native lock failed" };
      return undefined;
    });

    await lockProfileVault();
    expect(order[0]).toBe("plugin:iceroot|wallet_lock");
    expect(order.slice(1)).toEqual(["profile_lock", "profile_lock", "profile_lock"]);
    await expect(lockSettled()).rejects.toMatchObject({ code: "LockFailed" });

    // Recovery lock clears the failed lock gate.
    tauriMocks.invoke.mockResolvedValue(undefined);
    await lockProfileVault();
    await expect(lockSettled()).resolves.toBeUndefined();
  });

  test.each(["ResetCleanupPending", "ResetRestorePending"])("an interrupted reset (%s) closes the bridge session", async code => {
    const profile = sampleProfile();
    tauriMocks.invoke.mockResolvedValueOnce({ profile, legacyPasswordWalletIds: [] });
    const input = "synthetic-input-only";
    await unlockProfileVault(profile.id, input);
    expect(isProfileVaultUnlocked()).toBe(true);
    tauriMocks.invoke.mockRejectedValueOnce({ code });
    await expect(resetAllProfiles({
      profileId: profile.id, password: input, confirmReset: true,
    })).rejects.toMatchObject({ code });
    expect(isProfileVaultUnlocked()).toBe(false);
  });

  test("profile management commands send passwords as byte arrays and never raw strings", async () => {
    const profile = sampleProfile();
    const empty = sampleIndex();
    tauriMocks.invoke.mockImplementation(async (cmd) => {
      if (cmd === "profile_create" || cmd === "profile_save") return { profile, legacyPasswordWalletIds: [] };
      if (cmd === "profile_rename_locked" || cmd === "profile_remove" || cmd === "profile_reset_all") return empty;
      return undefined;
    });

    await createProfileVault(profile, "vault-password-123");
    await saveUnlockedProfile(profile);
    await verifyProfilePassword("profile-1", "vault-password-123");
    await changeProfilePassword("profile-1", "vault-password-123", "rotated-password-456");
    await renameLockedProfile("profile-1", "Renamed", "rotated-password-456");
    await removeProfileVault("profile-1", { password: "rotated-password-456" });
    expect(isProfileVaultUnlocked()).toBe(false);

    await removeProfileVault("profile-2", { forceConfirmName: "Backup" });
    await resetAllProfiles({ profileId: "profile-3", password: "rotated-password-456", confirmReset: true });

    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_save", { profile });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_verify_password", {
      profileId: "profile-1",
      password: asUtf8Bytes("vault-password-123"),
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_change_password", {
      profileId: "profile-1",
      oldPassword: asUtf8Bytes("vault-password-123"),
      newPassword: asUtf8Bytes("rotated-password-456"),
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_rename_locked", {
      profileId: "profile-1",
      newName: "Renamed",
      password: asUtf8Bytes("rotated-password-456"),
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_remove", {
      profileId: "profile-1",
      password: asUtf8Bytes("rotated-password-456"),
      forceConfirmName: null,
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_remove", {
      profileId: "profile-2",
      password: null,
      forceConfirmName: "Backup",
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_reset_all", {
      profileId: "profile-3",
      password: asUtf8Bytes("rotated-password-456"),
      confirmReset: true,
    });
  });

  test("wallet vault commands seal, reveal, and migrate using byte arrays and wipe returned reveal bytes", async () => {
    const profile = sampleProfile();
    const returnedPhraseBytes = asUtf8Bytes("alpha beta gamma");
    tauriMocks.invoke.mockImplementation(async (cmd) => {
      if (cmd === "vault_seal_new_wallet") return { address: "IR1new", publicKey: "pk-new" };
      if (cmd === "vault_seal_typed_wallet") return { address: "IR1typed", publicKey: "pk-typed" };
      if (cmd === "vault_reveal_phrase") return returnedPhraseBytes;
      if (cmd === "profile_legacy_info") {
        return { id: "legacy-1", name: "Old", networkLabel: "Devnet", wallets: [] };
      }
      if (cmd === "profile_migrate_begin") {
        return { profile, autoMatchedWalletIds: ["w1"], remainingLegacyWalletIds: ["w2"] };
      }
      if (cmd === "profile_migrate_wallet") {
        return { remainingLegacyWalletIds: [] };
      }
      return undefined;
    });

    await expect(sealNewWithVault("profile-1", "w1", 7)).resolves.toEqual({ address: "IR1new", publicKey: "pk-new" });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("vault_seal_new_wallet", {
      profileId: "profile-1",
      walletId: "w1",
      phrase: 7,
    });

    await expect(sealTypedWithVault("profile-1", "w2", "  word1 word2  ")).resolves.toEqual({
      address: "IR1typed",
      publicKey: "pk-typed",
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("vault_seal_typed_wallet", {
      profileId: "profile-1",
      walletId: "w2",
      phrase: asUtf8Bytes("word1 word2"),
    });

    const words = await revealPhraseWithVault(
      "profile-1",
      "w2",
      "vault-password-123",
      { index: 0, address: "IR1typed" },
      "old-wallet-pass-123",
    );
    expect(words).toEqual(["alpha", "beta", "gamma"]);
    expect(returnedPhraseBytes.every(byte => byte === 0)).toBe(true);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("vault_reveal_phrase", {
      profileId: "profile-1",
      walletId: "w2",
      password: asUtf8Bytes("vault-password-123"),
      legacyWalletPassword: asUtf8Bytes("old-wallet-pass-123"),
      index: 0,
      address: "IR1typed",
    });

    await loadLegacyProfileInfo("legacy-1");
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_legacy_info", { profileId: "legacy-1" });

    const migrated = await beginProfileMigration("legacy-1", "migrated-password-123");
    expect(migrated.autoMatchedWalletIds).toEqual(["w1"]);
    expect(migrated.remainingLegacyWalletIds).toEqual(["w2"]);
    expect(isProfileVaultUnlocked()).toBe(true);
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_migrate_begin", {
      profileId: "legacy-1",
      newPassword: asUtf8Bytes("migrated-password-123"),
    });

    await expect(migrateLegacyWallet("profile-1", "w2", "old-wallet-pass-123")).resolves.toEqual({
      remainingLegacyWalletIds: [],
    });
    expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_migrate_wallet", {
      profileId: "profile-1",
      walletId: "w2",
      oldPassword: asUtf8Bytes("old-wallet-pass-123"),
    });
  });

  test("maps structured native errors including TooManyAttempts countdown, PinNotChanged, VaultLocked, and LegacyWalletPasswordRequired", async () => {
    tauriMocks.invoke.mockRejectedValueOnce({ code: "TooManyAttempts", message: "Too many wrong password attempts. Try again in 8 seconds." });
    await expect(unlockProfileVault("profile-1", "wrong-password-123")).rejects.toSatisfy((error: unknown) =>
      error instanceof PqError && error.code === "TooManyAttempts" && error.message === "Too many wrong password attempts. Try again in 8 seconds.",
    );

    tauriMocks.invoke.mockRejectedValueOnce({ code: "PinNotChanged", message: "anything" });
    await expect(saveUnlockedProfile(sampleProfile())).rejects.toSatisfy((error: unknown) =>
      error instanceof PqError && error.code === "PinNotChanged" && error.message === PIN_NOT_CHANGED,
    );

    tauriMocks.invoke.mockRejectedValueOnce({ code: "LegacyWalletPasswordRequired", message: "old password" });
    await expect(revealPhraseWithVault("profile-1", "w1", "vault-password-123", { index: 0, address: "IR1a" })).rejects.toSatisfy((error: unknown) =>
      error instanceof PqError && error.code === "LegacyWalletPasswordRequired" && error.message.includes("previous wallet password"),
    );

    tauriMocks.invoke.mockRejectedValueOnce({ code: "VaultLocked", message: "locked" });
    await expect(saveUnlockedProfile(sampleProfile())).rejects.toSatisfy((error: unknown) =>
      error instanceof PqError && error.code === "VaultLocked" && error.message.includes("locked"),
    );

    tauriMocks.invoke.mockRejectedValueOnce({ code: "WrongPassword", message: "bad" });
    await expect(verifyProfilePassword("profile-1", "wrong")).rejects.toSatisfy((error: unknown) =>
      error instanceof PqError && error.code === "WrongPassword" && error.message === "That password did not unlock this profile.",
    );
  });
});

describe("profileVault in browser preview mode (!isTauri)", () => {
  beforeEach(() => {
    tauriMocks.isTauri.mockReturnValue(false);
  });

  test("profile capacity rejects a new preview entry without changing existing entries", async () => {
    for (let i = 0; i < 100; i++) {
      await createProfileVault(sampleProfile({ id: "slot" + i }), "preview-password-123");
    }
    const before = await loadProfileIndex();
    expect(before.profiles).toHaveLength(100);
    await expect(createProfileVault(sampleProfile({ id: "extra" }), "preview-password-123"))
      .rejects.toThrow("This device already has 100 profiles.");
    expect(await loadProfileIndex()).toEqual(before);
  });

  test("wallet and contact icons, legacy badge and hidden name survive a lock without changing the public avatar", async () => {
    const profile = sampleProfile({ avatarId: "avatar-12", wallets: [
      { id: "held", name: "Main", kind: "phrase", address: "dMain", createdAt: "2026-01-01", index: 0 },
      { id: "watch", name: "Tracked", kind: "watch", address: "dWatch", createdAt: "2026-01-01" },
    ] });
    await createProfileVault(profile, "preview-password-123");
    const wallets = profile.wallets.map(wallet => ({ ...wallet, icon: wallet.kind === "phrase" ? "tree-pine" : "T1" }));
    const contacts = ["avatar-24", "heart", "01"].map((icon, i) => ({
      id: `contact-${i}`, name: `Contact ${i}`, address: `dContact${i}`, note: "", icon,
    }));
    const changed = { ...profile, badge: "AM", hideName: true, wallets, contacts };
    await saveUnlockedProfile(changed);
    await lockProfileVault();
    const [summary] = (await loadProfileIndex()).profiles;
    expect(summary).toMatchObject({ name: profile.name, avatarId: profile.avatarId, hideName: true });
    for (const key of ["badge", "wallets", "contacts"]) expect(summary).not.toHaveProperty(key);
    expect((await unlockProfileVault(profile.id, "preview-password-123")).profile).toStrictEqual(changed);
    await saveUnlockedProfile(profile);
    await lockProfileVault();
    expect((await loadProfileIndex()).profiles[0]).not.toHaveProperty("hideName");
    expect((await unlockProfileVault(profile.id, "preview-password-123")).profile).toStrictEqual(profile);
  });

  test("reset requires a current profile, confirmation and its password", async () => {
    const profile = sampleProfile();
    const input = "synthetic-input-only";
    await createProfileVault(profile, input);
    const confirmed = { profileId: profile.id, password: input, confirmReset: true };
    for (const change of [{ confirmReset: false }, { profileId: undefined }, { profileId: "missing" }, { password: undefined }]) {
      await expect(resetAllProfiles({ ...confirmed, ...change })).rejects.toBeInstanceOf(PqError);
      expect((await loadProfileIndex()).profiles).toHaveLength(1);
    }
    expect((await resetAllProfiles(confirmed)).profiles).toHaveLength(0);
  });

  test("manages profile lifecycle purely in memory with zero writes to browser storage", async () => {
    const profile = sampleProfile();
    expect(await loadProfileIndex()).toEqual({ version: 3, theme: "dark", profiles: [] });

    await saveAppTheme("light");
    expect((await loadProfileIndex()).theme).toBe("light");

    const created = await createProfileVault(profile, "preview-password-123");
    expect(created.profile.name).toBe("Savings");
    expect(isProfileVaultUnlocked()).toBe(true);

    // Save edit while unlocked
    const updated = await saveUnlockedProfile({ ...profile, name: "Savings updated" });
    expect(updated.profile.name).toBe("Savings updated");

    // Lock, verify save rejects when locked, wrong password fails, right password unlocks
    await lockProfileVault();
    expect(isProfileVaultUnlocked()).toBe(false);
    await expect(saveUnlockedProfile(profile)).rejects.toMatchObject({ code: "VaultLocked" });
    await expect(unlockProfileVault(profile.id, "wrong-password-123")).rejects.toMatchObject({ code: "WrongPassword" });

    const unlocked = await unlockProfileVault(profile.id, "preview-password-123");
    expect(unlocked.profile.name).toBe("Savings updated");
    expect(isProfileVaultUnlocked()).toBe(true);

    // Change password and verify old password no longer works
    await changeProfilePassword(profile.id, "preview-password-123", "new-preview-pass-456");
    await verifyProfilePassword(profile.id, "new-preview-pass-456");
    await expect(verifyProfilePassword(profile.id, "preview-password-123")).rejects.toMatchObject({ code: "WrongPassword" });

    // Rename and remove
    const renamed = await renameLockedProfile(profile.id, "Vaulted", "new-preview-pass-456");
    expect(renamed.profiles[0]?.name).toBe("Vaulted");

    const afterRemove = await removeProfileVault(profile.id, { forceConfirmName: "Vaulted" });
    expect(afterRemove.profiles).toEqual([]);
    expect(isProfileVaultUnlocked()).toBe(false);

    // Re-create and reset all
    await createProfileVault(profile, "preview-password-123");
    const afterReset = await resetAllProfiles({ profileId: profile.id, password: "preview-password-123", confirmReset: true });
    expect(afterReset.profiles).toEqual([]);
    expect(isProfileVaultUnlocked()).toBe(false);

    // Native-only vault wallet operations refuse outside Tauri
    await expect(sealNewWithVault(profile.id, "w1", 1)).rejects.toMatchObject({ code: "Unavailable" });
    await expect(sealTypedWithVault(profile.id, "w1", "word1 word2")).rejects.toMatchObject({ code: "Unavailable" });
    await expect(revealPhraseWithVault(profile.id, "w1", "preview-password-123", { index: 0, address: "IR1a" })).rejects.toMatchObject({
      code: "Unavailable",
    });

    // Zero data persisted to localStorage or sessionStorage
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(tauriMocks.invoke).not.toHaveBeenCalled();
  });
});

test("a 0.1.10 unlocked profile is read and saved without any new fields", async () => {
  const unlocked = { profile: vaultFixture.profile, legacyPasswordWalletIds: [] };
  expect(parseUnlockedProfile(unlocked)).toStrictEqual(unlocked);

  tauriMocks.invoke.mockImplementation(async cmd => cmd === "profile_unlock" || cmd === "profile_save" ? unlocked : undefined);
  const loaded = await unlockProfileVault(unlocked.profile.id, "test profile passphrase");
  expect(loaded).toStrictEqual(unlocked);
  expect(await saveUnlockedProfile(loaded.profile)).toStrictEqual(unlocked);
  expect(tauriMocks.invoke).toHaveBeenCalledWith("profile_save", { profile: unlocked.profile });
});
