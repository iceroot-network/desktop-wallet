import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, ShieldCheck } from "lucide-react";
import { Flow } from "./Flow";
import { ProfileFlowScreen } from "./ProfileScreens";
import { afterPaint } from "./afterPaint";
import { lockCount, MIN_PASSWORD_CHARS } from "./keys";
import { passwordProblem, pqErrorText } from "./pqKeys";
import {
  beginProfileMigration,
  loadLegacyProfileInfo,
  migrateLegacyWallet,
  type LegacyProfileInfo,
  type LegacyWalletInfo,
} from "./profileVault";
import type { ProfileSummary, UnlockedProfileData, UserProfile } from "./storage";

/**
 * Guided 2-step legacy v2 -> v3 profile upgrade:
 *   Step 0: Set a profile password (cancelling leaves disk untouched).
 *   Step 1: Optionally update any existing wallets whose old password differed from the chosen
 *           profile password, or skip to upgrade them lazily on first use.
 */
export function MigrateProfileFlow({
  theme,
  banner,
  profile,
  onComplete,
  onCancel,
}: {
  theme: "light" | "dark";
  banner?: ReactNode;
  profile: ProfileSummary;
  onComplete: (unlocked: UnlockedProfileData) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  const [info, setInfo] = useState<LegacyProfileInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [passwordCheck, setPasswordCheck] = useState<{ problem: string | null; matches: boolean; mismatch: boolean }>({
    problem: null,
    matches: false,
    mismatch: false,
  });
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [migratedProfile, setMigratedProfile] = useState<UserProfile | null>(null);
  const [autoMatchedCount, setAutoMatchedCount] = useState(0);
  const [remainingIds, setRemainingIds] = useState<string[]>([]);
  const [walletBusyId, setWalletBusyId] = useState<string | null>(null);
  const [walletErrors, setWalletErrors] = useState<Record<string, string>>({});

  const passwordField = useRef<HTMLInputElement>(null);
  const confirmField = useRef<HTMLInputElement>(null);
  const walletPasswordRefs = useRef(new Map<string, HTMLInputElement>());
  const mounted = useRef(true);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const failed = () => { if (current) setLoadError("Could not inspect this profile."); };
    loadLegacyProfileInfo(profile.id).then(
      loaded => {
        if (!current) return;
        if (loaded?.id !== profile.id || !Array.isArray(loaded.wallets) ||
            loaded.wallets.some(wallet => typeof wallet?.hasKeystore !== "boolean")) {
          failed();
          return;
        }
        setInfo(loaded);
      },
      failed,
    );
    return () => { current = false; mounted.current = false; };
  }, [profile.id]);

  function checkPassword() {
    const password = passwordField.current?.value ?? "";
    const confirmation = confirmField.current?.value ?? "";
    setPasswordCheck({
      problem: password ? passwordProblem(password) : null,
      matches: password !== "" && password === confirmation,
      mismatch: confirmation !== "" && password !== confirmation,
    });
  }

  function clearStep0Fields() {
    if (passwordField.current) passwordField.current.value = "";
    if (confirmField.current) confirmField.current.value = "";
    setPasswordCheck({ problem: null, matches: false, mismatch: false });
  }

  const inspected = info?.id === profile.id && !loadError;
  const step0Ready = inspected && passwordCheck.problem === null && passwordCheck.matches && ack;

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (busy || !step0Ready) return;
    const password = passwordField.current?.value ?? "";
    setBusy(true);
    setError("");
    try {
      const before = lockCount();
      await afterPaint();
      if (lockCount() !== before) throw new Error("The profile locked. Try again.");
      const result = await beginProfileMigration(profile.id, password);
      if (!mounted.current || before !== lockCount()) return;
      if (result.remainingLegacyWalletIds.length === 0) {
        onComplete({ profile: result.profile, legacyPasswordWalletIds: [] });
        return;
      }
      setMigratedProfile(result.profile);
      setAutoMatchedCount(result.autoMatchedWalletIds.length);
      setRemainingIds([...result.remainingLegacyWalletIds]);
      setStep(1);
    } catch (reason) {
      if (mounted.current) setError(pqErrorText(reason, "Could not set the profile password."));
    } finally {
      clearStep0Fields();
      if (mounted.current) setBusy(false);
    }
  }

  async function submitWalletUpgrade(event: FormEvent, wallet: LegacyWalletInfo) {
    event.preventDefault();
    if (walletBusyId !== null) return;
    const field = walletPasswordRefs.current.get(wallet.id);
    const oldPassword = field?.value ?? "";
    if (!oldPassword) {
      setWalletErrors(current => ({ ...current, [wallet.id]: "Enter this wallet's previous password." }));
      return;
    }
    setWalletBusyId(wallet.id);
    setWalletErrors(current => ({ ...current, [wallet.id]: "" }));
    try {
      const before = lockCount();
      await afterPaint();
      if (lockCount() !== before) throw new Error("The profile locked. Try again.");
      const result = await migrateLegacyWallet(profile.id, wallet.id, oldPassword);
      if (!mounted.current || before !== lockCount()) return;
      const next = [...result.remainingLegacyWalletIds];
      setRemainingIds(next);
      if (next.length === 0 && migratedProfile) {
        onComplete({ profile: migratedProfile, legacyPasswordWalletIds: [] });
      }
    } catch (reason) {
      if (mounted.current) {
        setWalletErrors(current => ({
          ...current,
          [wallet.id]: pqErrorText(reason, "That password did not open this wallet."),
        }));
      }
    } finally {
      if (field) field.value = "";
      if (mounted.current) setWalletBusyId(null);
    }
  }

  const remainingWallets = (info?.wallets ?? []).filter(wallet => remainingIds.includes(wallet.id));
  const steps = [
    { id: "password", title: "Set profile password" },
    { id: "wallets", title: "Update existing wallets" },
  ];

  return (
    <ProfileFlowScreen
      theme={theme}
      backgroundId={profile.backgroundId}
      backgroundMotion={profile.backgroundMotion}
      banner={banner}
    >
      <Flow
        title={profile.hideName ? "Upgrade hidden profile" : `Upgrade ${profile.name}`}
        steps={steps}
        current={step}
        onExit={busy || walletBusyId !== null || step === 1 ? undefined : onCancel}
        exitLabel="Back"
      >
        <div className="profile-flow-content" aria-busy={busy || walletBusyId !== null || (!info && !loadError)}>
          {step === 0 ? (
            <form onSubmit={submitPassword}>
              <span className="profile-flow-emblem"><ShieldCheck size={26} /></span>
              <p className="profile-flow-lead">
                IceRoot Wallet now encrypts your profile metadata and wallets under one profile password.
                If you reuse an existing wallet password here, matching wallets update automatically.
              </p>
              {loadError && <p className="onboarding-error" role="alert">{loadError}</p>}
              {inspected && info.wallets.some(wallet => !wallet.hasKeystore) && <p className="onboarding-error" role="alert">
                Some wallet files could not be found on this device. If you have them, cancel and restore them before upgrading. The new profile password will not update missing files. Keep your previous passwords and recovery phrases.
              </p>}
              <div className="create-wallet-fields">
                <label className="field">
                  <span>Profile password</span>
                  <input
                    ref={passwordField}
                    type="password"
                    autoComplete="new-password"
                    disabled={busy}
                    onChange={checkPassword}
                  />
                  <small>{passwordCheck.problem ?? `At least ${MIN_PASSWORD_CHARS} characters.`}</small>
                </label>
                <label className="field">
                  <span>Confirm profile password</span>
                  <input
                    ref={confirmField}
                    type="password"
                    autoComplete="new-password"
                    disabled={busy}
                    onChange={checkPassword}
                  />
                  {passwordCheck.mismatch && <small>The passwords do not match.</small>}
                </label>
              </div>
              <label className={`create-wallet-ack${ack ? " selected" : ""}`}>
                <input
                  type="checkbox"
                  checked={ack}
                  disabled={busy}
                  onChange={event => setAck(event.target.checked)}
                />
                <span>If I forget this profile password, it cannot be reset. Only my recovery phrases can recover my wallets.</span>
              </label>
              {busy && <p className="profile-flow-note" role="status">Encrypting profile…</p>}
              {error && <p className="onboarding-error" role="alert">{error}</p>}
              <div className="profile-flow-actions">
                <button type="button" className="button button-ghost" disabled={busy} onClick={onCancel}>
                  <ArrowLeft size={16} /> Cancel
                </button>
                <button type="submit" className="button button-primary" disabled={busy || !step0Ready}>
                  {busy ? "Securing…" : "Set profile password"} {!busy && <ArrowRight size={16} />}
                </button>
              </div>
            </form>
          ) : (
            <div>
              <p className="profile-flow-lead">
                Your profile is now encrypted under your new profile password.
                {autoMatchedCount > 0 && ` ${autoMatchedCount} ${autoMatchedCount === 1 ? "wallet already matched" : "wallets already matched"} automatically.`}
                {" "}Enter the previous password for any remaining wallet below, or skip and update it the next time you sign.
              </p>
              <div className="migrate-wallet-list">
                {remainingWallets.map(wallet => {
                  const rowBusy = walletBusyId === wallet.id;
                  const rowError = walletErrors[wallet.id];
                  return (
                    <form
                      key={wallet.id}
                      className="migrate-wallet-item"
                      onSubmit={event => { void submitWalletUpgrade(event, wallet); }}
                    >
                      <div className="migrate-wallet-head">
                        <strong>{wallet.name}</strong>
                        <code>{wallet.address}</code>
                      </div>
                      <label className="field">
                        <span>Previous password of {wallet.name}</span>
                        <input
                          ref={element => {
                            if (element) walletPasswordRefs.current.set(wallet.id, element);
                            else walletPasswordRefs.current.delete(wallet.id);
                          }}
                          type="password"
                          autoComplete="off"
                          disabled={walletBusyId !== null}
                        />
                      </label>
                      {rowError && <p className="onboarding-error" role="alert">{rowError}</p>}
                      <button type="submit" className="button button-secondary" disabled={walletBusyId !== null}>
                        {rowBusy ? "Updating…" : "Update wallet"} {!rowBusy && <Check size={15} />}
                      </button>
                    </form>
                  );
                })}
              </div>
              <div className="profile-flow-actions">
                <button
                  type="button"
                  className="button button-ghost"
                  disabled={walletBusyId !== null || !migratedProfile}
                  onClick={() => {
                    if (migratedProfile) onComplete({ profile: migratedProfile, legacyPasswordWalletIds: remainingIds });
                  }}
                >
                  Skip for now <ArrowRight size={16} />
                </button>
              </div>
            </div>
          )}
        </div>
      </Flow>
    </ProfileFlowScreen>
  );
}
