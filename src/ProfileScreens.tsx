import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowRightLeft, Check, Coins, Lock, Plus, Send, Settings2, ShieldAlert, Trash2 } from "lucide-react";
import type { NetworkSetting } from "./network";
import { networkLabel } from "./NetworkMenu";
import { NetworkPicker } from "./NetworkPicker";
import Brand from "./Brand";
import { Avatar, AvatarPicker, avatarName } from "./Avatar";
import { BackgroundMotionToggle, BackgroundPicker, WalletBackdrop, backgroundName } from "./Background";
import { Flow } from "./Flow";
import { localDisplayNames, localNameInput, MAX_DEVICE_PROFILES, PROFILE_LIMIT_NOTICE, type ProfileSummary } from "./storage";
import { ConsentDocumentButton } from "./ConsentDocument";
import { APP_VERSION } from "./appVersion";
import { visibleNetworkChoices } from "./networks";
import { pickerLead } from "./networkText";
import { lockCount, MIN_PASSWORD_CHARS } from "./keys";
import { passwordProblem, pqErrorText } from "./pqKeys";
import { afterPaint } from "./afterPaint";
import "./profile-flows.css";

/** `banner`, when given, shows above the screen's content: an app-wide notice, such as an alert. */
export function ProfileFlowScreen({ theme, backgroundId, backgroundMotion = false, banner, controls, children }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; banner?: ReactNode; controls?: ReactNode; children: ReactNode }) {
  return <div className="profile-flow-screen" data-theme={theme}>
    <WalletBackdrop backgroundId={backgroundId} motion={backgroundMotion} />
    <header className={controls ? "profile-flow-top with-controls" : "profile-flow-top"}>
      <Brand /><span>Wallet · v{APP_VERSION}</span>{controls}
    </header>
    <main className="profile-flow-main">{banner}{children}</main>
  </div>;
}

/** `banner`, when given, shows above the screen's content: an app-wide notice, such as an alert. */
export function OnboardingFrame({ theme, banner, children }: { theme: "light" | "dark"; banner?: ReactNode; children: ReactNode }) {
  return <div className="onboarding-shell" data-theme={theme}>
    <aside className="onboarding-aside">
      <div className="onboarding-brand"><Brand /></div>
      <div className="onboarding-art-copy">
        <span className="eyebrow">POST-QUANTUM ASSET CONTINUITY</span>
        <p>Build on ice. Root when you’re ready.</p>
      </div>
    </aside>
    <div className="onboarding-main"><div className="onboarding-top"><span>ICEROOT WALLET</span><span className="onboarding-version">v{APP_VERSION}</span></div><div className="onboarding-inner">{banner}{children}</div></div>
  </div>;
}

const welcomePoints = [
  { icon: Coins, title: "Launch without contracts", line: "Fixed-supply native assets, created by a protocol operation." },
  { icon: Send, title: "Pay many in one transfer", line: "One transfer can pay up to 256 recipients." },
  { icon: ArrowRightLeft, title: "Migrate in, move on", line: "Certified arrivals, recorded exits. The record continues." }
];

export type RemoveProfileAuth = { readonly password?: string; readonly forceConfirmName?: string };

/** Keep the chosen portrait, but never derive initials or an accessible label from a hidden name. */
export function LockedProfileAvatar({ profile, className }: { profile: ProfileSummary; className: string }) {
  if (profile.hideName && !profile.avatarId) {
    return <span className={`profile-avatar ${className}`} aria-hidden="true"><Lock size="45%" /></span>;
  }
  return <Avatar avatarId={profile.avatarId} name={profile.hideName ? "" : profile.name} className={className} />;
}

export function ProfileChooser({
  theme,
  banner,
  profiles,
  error,
  setupNotice,
  onSelect,
  onCreate,
  onOrphans,
  onRename,
  onRemove,
}: {
  theme: "light" | "dark";
  banner?: ReactNode;
  profiles: ProfileSummary[];
  error: string | null;
  setupNotice?: { text: string; dismiss: () => void };
  onSelect: (profile: ProfileSummary) => void;
  onCreate: () => void;
  onOrphans?: () => void;
  onRename: (id: string, name: string, password: string) => void | Promise<void>;
  onRemove: (id: string, auth: RemoveProfileAuth) => void | Promise<void>;
}) {
  const [action, setAction] = useState<{ kind: "rename" | "remove"; profile: ProfileSummary; choices: ProfileSummary[] } | null>(null);
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState("");
  const [forgotPassword, setForgotPassword] = useState(false);
  const nameHint = useId();
  const [confirmName, setConfirmName] = useState("");
  const [showName, setShowName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);

  const hidden = profiles.filter(profile => profile.hideName);
  const neutral = (profile: ProfileSummary) => hidden.length === 1 ? "Hidden profile"
    : `Hidden profile ${hidden.findIndex(entry => entry.id === profile.id) + 1}`;
  // Count all positions, but never use a hidden name when resolving visible collisions.
  const labels = localDisplayNames(profiles.map(row => row.hideName ? { id: row.id, name: neutral(row) } : row), "Profile");
  const label = (profile: ProfileSummary) => profile.hideName ? neutral(profile) : labels.get(profile.id) ?? profile.name;
  const currentAction = useRef<typeof action>(null);
  useLayoutEffect(() => {
    if (action && (action.choices.length !== profiles.length || action.choices.some((row, index) => {
      const current = profiles[index]!;
      return row.id !== current.id || row.name !== current.name || row.hideName !== current.hideName
        || row.createdAt !== current.createdAt || row.requiresMigration !== current.requiresMigration;
    }))) {
      setAction(null);
      setConfirmName("");
      return;
    }
    currentAction.current = action;
    return () => { currentAction.current = null; };
  }, [action, profiles]);

  function startAction(kind: "rename" | "remove", profile: ProfileSummary) {
    setAction({ kind, profile, choices: profiles });
    setStep(1);
    setDraft(kind === "rename" && !profile.hideName ? profile.name : "");
    setShowName(false);
    setForgotPassword(profile.requiresMigration);
    setConfirmName("");
    setSaveError("");
  }

  function reviewName(event: FormEvent) {
    event.preventDefault();
    if (draft.trim()) setStep(2);
  }

  async function saveAction(event?: FormEvent) {
    event?.preventDefault();
    if (!action || busy) return;
    if (action.kind === "rename" && !draft.trim()) return;
    const password = passwordField.current?.value ?? "";
    if (action.kind === "rename" && !password) {
      setSaveError("Enter your profile password to rename this profile.");
      return;
    }
    if (action.kind === "remove") {
      if (forgotPassword || action.profile.requiresMigration) {
        if (confirmName.trim() !== action.profile.name) {
          setSaveError("Type the exact profile name to remove this profile.");
          return;
        }
      } else if (!password) {
        setSaveError("Enter your profile password to remove this profile.");
        return;
      }
    }
    setBusy(true);
    setSaveError("");
    try {
      const before = lockCount();
      await afterPaint();
      if (currentAction.current !== action) return;
      if (lockCount() !== before) throw new Error("The profile locked. Try again.");
      if (action.kind === "remove") {
        const auth: RemoveProfileAuth = forgotPassword || action.profile.requiresMigration
          ? { forceConfirmName: confirmName.trim() }
          : { password };
        await onRemove(action.profile.id, auth);
      } else {
        await onRename(action.profile.id, draft.trim(), password);
      }
      setAction(null);
    } catch (reason) {
      setSaveError(pqErrorText(reason, "Could not save the change."));
    } finally {
      if (passwordField.current) passwordField.current.value = "";
      setBusy(false);
    }
  }

  if (action) {
    const profile = action.profile;
    const removing = action.kind === "remove";
    const useNameConfirm = removing && (forgotPassword || profile.requiresMigration);
    const nameMatches = confirmName.trim() === profile.name;
    const confirmationName = !profile.hideName || showName ? profile.name : null;
    return <ProfileFlowScreen theme={theme} backgroundId={profile.backgroundId} backgroundMotion={profile.backgroundMotion} banner={banner}>
      <Flow title={removing ? "Remove profile" : "Rename profile"} current={step}
        steps={removing
          ? [{ id: "profiles", title: "Profiles", summary: label(profile) }, { id: "remove", title: "Remove profile" }]
          : [{ id: "profiles", title: "Profiles", summary: label(profile) }, { id: "name", title: "New name", summary: draft.trim() }, { id: "review", title: "Confirm" }]}
        onStep={busy ? undefined : next => next === 0 ? setAction(null) : setStep(next)} onExit={busy ? undefined : () => setAction(null)}>
        <div className="profile-flow-content" aria-busy={busy}>
          {removing ? <form onSubmit={saveAction}>
            <span className="profile-flow-emblem profile-flow-emblem-danger"><Trash2 size={26} /></span>
            <h2>Remove <bdi className="profile-removal-name">{label(profile)}</bdi>?</h2>
            <p className="profile-flow-lead">This removes the encrypted profile vault, its saved data, and any stored wallet keystores from this device.</p>
            <dl className="profile-flow-review">
              <div><dt>Profile</dt><dd><bdi className="profile-removal-name">{label(profile)}</bdi></dd></div>
              <div><dt>Network</dt><dd>{profile.networkLabel}</dd></div>
            </dl>
            <p className="profile-flow-note">Any wallets in this profile will only be recoverable using their written recovery phrases. This cannot be undone.</p>
            {useNameConfirm ? (
              <>
                <label className="field">
                  <span>Type {confirmationName === null ? "the profile name" : <bdi className="profile-removal-name">{confirmationName}</bdi>} to confirm removal</span>
                  <input
                    key="confirm-name"
                    aria-describedby={confirmationName === null ? undefined : nameHint}
                    aria-invalid={!!confirmName && !nameMatches || undefined}
                    autoCapitalize="none"
                    value={confirmName}
                    disabled={busy}
                    onChange={event => setConfirmName(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                {confirmationName !== null && <p className="profile-flow-note" id={nameHint}>
                  Enter the profile name exactly as shown, including spaces.
                  {Array.from(confirmationName).some(char => char !== " " && /[\p{M}\p{Z}\p{Cf}]/u.test(char)) &&
                    <> <span>Select the exact name, then copy and paste it into the field.</span></>}
                </p>}
                {profile.hideName && <button type="button" className="text-link profile-remove-fallback"
                  aria-expanded={showName} disabled={busy} onClick={() => {
                    if (showName) setConfirmName("");
                    setShowName(!showName);
                  }}>
                  {showName ? "Hide name" : "Show name"}
                </button>}
              </>
            ) : (
              <label className="field">
                <span>Profile password</span>
                <input key="password" ref={passwordField} type="password" autoComplete="current-password" disabled={busy} />
              </label>
            )}
            {!profile.requiresMigration && (
              <button
                type="button"
                className="text-link profile-remove-fallback"
                disabled={busy}
                onClick={() => {
                  setForgotPassword(current => !current);
                  setConfirmName("");
                  setShowName(false);
                  setSaveError("");
                }}
              >
                {forgotPassword ? "Use profile password instead" : "Forgot password? Remove from device"}
              </button>
            )}
            {(saveError || error) && <p className="onboarding-error" role="alert">{saveError || error}</p>}
            <div className="profile-flow-actions">
              <button type="button" className="button button-ghost" disabled={busy} onClick={() => setAction(null)}>Keep profile</button>
              <button type="submit" className="button button-danger" disabled={busy || (useNameConfirm && !nameMatches)}>
                {busy ? "Removing…" : "Remove profile"}
              </button>
            </div>
          </form> : step === 1 ? <form onSubmit={reviewName}>
            <h2>A new name.</h2>
            <p className="profile-flow-lead">Make your profile easy to recognize.</p>
            <label className="field"><span>Profile name</span><input required maxLength={80} value={draft} onChange={event => setDraft(localNameInput(event.target.value))} autoComplete="off" /></label>
            <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={() => setAction(null)}><ArrowLeft size={16} /> Profiles</button><button className="button button-primary" type="submit" disabled={!draft.trim()}>Continue <ArrowRight size={16} /></button></div>
          </form> : <form onSubmit={saveAction}>
            <h2>Confirm the new name.</h2>
            <dl className="profile-flow-review"><div><dt>Current name</dt><dd>{label(profile)}</dd></div><div><dt>New name</dt><dd>{draft.trim()}</dd></div></dl>
            <label className="field">
              <span>Profile password</span>
              <input ref={passwordField} type="password" autoComplete="current-password" disabled={busy} />
              <small>Required to update the encrypted profile vault.</small>
            </label>
            {(saveError || error) && <p className="onboarding-error" role="alert">{saveError || error}</p>}
            <div className="profile-flow-actions">
              <button type="button" className="button button-ghost" disabled={busy} onClick={() => setStep(1)}><ArrowLeft size={16} /> Back</button>
              <button type="submit" className="button button-primary" disabled={busy}>{busy ? "Saving…" : "Save name"} {!busy && <Check size={16} />}</button>
            </div>
          </form>}
        </div>
      </Flow>
    </ProfileFlowScreen>;
  }

  return <OnboardingFrame theme={theme} banner={banner}><section className="onboarding-card profile-chooser"
    onClickCapture={event => { if (event.target instanceof Element && event.target.closest("button")) setupNotice?.dismiss(); }}>
      <h1>{profiles.length ? "Welcome back" : "Welcome to IceRoot"}</h1>
      <p className="onboarding-lead">{profiles.length ? "Choose a profile to unlock and continue." : "Post-quantum from the first block. Finality that never rewinds. A lean ledger built to launch, preserve and move digital assets. Make yourself at home."}</p>
      {setupNotice && !error && <p className="onboarding-lead" role="status">{setupNotice.text}</p>}
      {!profiles.length && <ul className="welcome-points">{welcomePoints.map(point => <li key={point.title}><span className="welcome-point-icon" aria-hidden="true"><point.icon size={17} /></span><span><strong>{point.title}</strong><small>{point.line}</small></span></li>)}</ul>}
      {profiles.length > 0 && <div className="profile-choices">{profiles.map(profile => <div className="profile-choice" key={profile.id}>
        <button className="profile-choice-open" onClick={() => onSelect(profile)}>
          <LockedProfileAvatar profile={profile} className="profile-preview-avatar" />
          <span>
            <strong className="profile-choice-name">{label(profile)}</strong>
            <small className="profile-choice-meta">
              {profile.requiresMigration
                ? <><span className="profile-upgrade-badge"><ShieldAlert size={12} aria-hidden="true" /> Upgrade needed</span> · {profile.networkLabel}</>
                : <><Lock size={12} aria-hidden="true" /> {profile.networkLabel}</>}
            </small>
          </span>
          <ArrowRight size={17} />
        </button>
        <div className="profile-choice-actions">
          {!profile.requiresMigration && <button className="icon-button" aria-label={`Rename ${label(profile)}`} title="Rename profile" onClick={() => startAction("rename", profile)}><Settings2 size={16} /></button>}
          <button className="icon-button" aria-label={`Remove ${label(profile)}`} title="Remove profile" onClick={() => startAction("remove", profile)}><Trash2 size={16} /></button>
        </div>
      </div>)}</div>}
      {profiles.length >= MAX_DEVICE_PROFILES
        ? <p className="onboarding-lead" role="status">{PROFILE_LIMIT_NOTICE}</p>
        : <button className="button button-primary onboarding-primary" onClick={onCreate}><Plus size={16} /> Create profile</button>}
      {onOrphans && <button className="button button-ghost" onClick={onOrphans}>Show unused keystores</button>}
      {!profiles.length && <p className="onboarding-fine">Your profile metadata and wallet recovery phrases stay on this device, encrypted under your profile password. Keys open in memory when needed and are released when the profile locks.</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}
    </section></OnboardingFrame>;
}

export function Onboarding({
  devMode = false,
  onToggleDevMode,
  theme,
  banner,
  onFinish,
  onBack,
}: {
  devMode?: boolean;
  onToggleDevMode?: () => void;
  theme: "light" | "dark";
  banner?: ReactNode;
  onFinish: (profileName: string, network: NetworkSetting, avatarId: string, backgroundId: string, backgroundMotion: boolean, password: string) => Promise<void>;
  onBack: () => void;
}) {
  const [step, setStep] = useState(0);
  const [profileName, setProfileName] = useState("");
  const [avatarId, setAvatarId] = useState("avatar-01");
  const [backgroundId, setBackgroundId] = useState("alpine");
  const [backgroundMotion, setBackgroundMotion] = useState(false);
  const [network, setNetwork] = useState<NetworkSetting | null>(null);
  // Whether the network was kept without reading its node: the profile then has no pin yet.
  const [unread, setUnread] = useState(false);
  const [passwordCheck, setPasswordCheck] = useState<{ problem: string | null; matches: boolean; mismatch: boolean }>({
    problem: null,
    matches: false,
    mismatch: false,
  });
  const [passwordAck, setPasswordAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);
  const confirmField = useRef<HTMLInputElement>(null);

  function clearPasswordFields() {
    for (const field of [passwordField.current, confirmField.current]) if (field) field.value = "";
    setPasswordCheck({ problem: null, matches: false, mismatch: false });
  }

  function changeStep(next: number) {
    if (busy) return;
    if (step === 3 && next !== 3) clearPasswordFields();
    setError("");
    setStep(next);
  }

  function advance(event: FormEvent) { event.preventDefault(); if (profileName.trim()) changeStep(1); }

  function checkPassword() {
    const password = passwordField.current?.value ?? "";
    const confirmation = confirmField.current?.value ?? "";
    setPasswordCheck({
      problem: password ? passwordProblem(password) : null,
      matches: password !== "" && password === confirmation,
      mismatch: confirmation !== "" && password !== confirmation,
    });
  }

  const passwordReady = passwordCheck.problem === null && passwordCheck.matches && passwordAck;

  async function finish(event: FormEvent) {
    event.preventDefault();
    if (busy || !profileName.trim() || !network || !passwordReady) return;
    const password = passwordField.current?.value ?? "";
    setBusy(true);
    setError("");
    try {
      const before = lockCount();
      await afterPaint();
      if (lockCount() !== before) throw new Error("The profile locked. Try again.");
      await onFinish(profileName.trim(), network, avatarId, backgroundId, backgroundMotion, password);
    } catch (reason) {
      setError(pqErrorText(reason, "Could not save the profile."));
      setBusy(false);
    } finally {
      clearPasswordFields();
    }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion} banner={banner}>
    <Flow title="Create profile" steps={[
      { id: "profile", title: "Profile", summary: profileName.trim() || "Your name" },
      { id: "appearance", title: "Appearance", summary: <span className="profile-appearance-summary"><Avatar avatarId={avatarId} name={profileName} /><span>{avatarName(avatarId)}<small>{backgroundName(backgroundId)}</small></span></span> },
      { id: "network", title: "Network", summary: network ? `${networkLabel(network)}, ${network.relay.replace(/^https?:\/\//, "").replace(/\/api$/, "")}` : "Select network" },
      { id: "password", title: "Password & create" }
    ]} current={step} onStep={busy ? undefined : changeStep} onExit={busy ? undefined : onBack}>
      <div className="profile-flow-content" aria-busy={busy}>
        {step === 0 && <form onSubmit={advance}>
          <h2>What should we call you?</h2>
          <p className="profile-flow-lead">Your profile name stays on this device.</p>
          <label className="field"><span>Profile name</span><input required maxLength={80} value={profileName} onChange={event => setProfileName(localNameInput(event.target.value))} placeholder="A name or nickname" autoComplete="off" /></label>
          <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={onBack}><ArrowLeft size={16} /> Profiles</button><button className="button button-primary" type="submit" disabled={!profileName.trim()}>Continue <ArrowRight size={16} /></button></div>
          <p className="profile-consent">By continuing, you agree to IceRoot's <ConsentDocumentButton name="Terms of Use" /> and <ConsentDocumentButton name="Privacy Notice" />.</p>
          {error && <p className="onboarding-error" role="alert">{error}</p>}
        </form>}
        {step === 1 && <>
          <div className="profile-appearance-intro"><Avatar avatarId={avatarId} name={profileName} className="profile-selected-avatar" /><div><h2>Make it yours.</h2><p className="profile-flow-lead">Choose a face and a place for your profile.</p></div></div>
          <section className="profile-appearance-section" aria-labelledby="profile-avatar-title"><h3 id="profile-avatar-title">Your avatar <span>{avatarName(avatarId)}</span></h3><AvatarPicker value={avatarId} onChange={setAvatarId} /></section>
          <section className="profile-appearance-section" aria-labelledby="profile-background-title"><h3 id="profile-background-title">Your background <span>{backgroundName(backgroundId)}</span></h3><BackgroundPicker value={backgroundId} onChange={setBackgroundId} />{backgroundId !== "plain" && <BackgroundMotionToggle value={backgroundMotion} onChange={setBackgroundMotion} />}</section>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" onClick={() => changeStep(2)}>Continue <ArrowRight size={16} /></button></div>
        </>}
        {step === 2 && <>
          <div className="profile-network-heading">
            <h2>Select network.</h2>
            {onToggleDevMode && <button type="button" className="profile-network-mode" role="switch" aria-checked={devMode}
              onClick={() => { setNetwork(null); setUnread(false); onToggleDevMode(); }}>
              Dev mode<span className={devMode ? "toggle on" : "toggle"} aria-hidden="true"><span /></span>
            </button>}
          </div>
          <p className="profile-flow-lead">{pickerLead(visibleNetworkChoices(devMode))}</p>
          <NetworkPicker key={String(devMode)} devMode={devMode} initial={network} confirmLabel="Continue" onConfirm={picked => { setNetwork({ ...picked }); setUnread(false); changeStep(3); }} onOffline={picked => { setNetwork({ ...picked }); setUnread(true); changeStep(3); }} />
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button></div>
        </>}
        {step === 3 && <form onSubmit={finish}>
          <h2>Protect your profile.</h2>
          <p className="profile-flow-lead">Choose one password to encrypt this profile and all wallets you create or import inside it.</p>
          <div className="profile-review-identity"><Avatar avatarId={avatarId} name={profileName} className="profile-selected-avatar" /><div><strong>{profileName.trim()}</strong><span>{avatarName(avatarId)} · {backgroundName(backgroundId)} · {network ? networkLabel(network) : ""}</span></div></div>
          {unread && <p className="profile-flow-note">The node was not reached, so the network is kept as chosen. The wallet pins the node's identity the first time it connects, and says Not connected until then.</p>}
          <div className="create-wallet-fields">
            <label className="field">
              <span>Profile password</span>
              <input ref={passwordField} type="password" autoComplete="new-password" disabled={busy} onChange={checkPassword} />
              <small>{passwordCheck.problem ?? `At least ${MIN_PASSWORD_CHARS} characters.`}</small>
            </label>
            <label className="field">
              <span>Confirm profile password</span>
              <input ref={confirmField} type="password" autoComplete="new-password" disabled={busy} onChange={checkPassword} />
              {passwordCheck.mismatch && <small>The passwords do not match.</small>}
            </label>
          </div>
          <label className={`create-wallet-ack${passwordAck ? " selected" : ""}`}>
            <input type="checkbox" checked={passwordAck} disabled={busy} onChange={event => setPasswordAck(event.target.checked)} />
            <span>If I forget this password, my profile cannot be unlocked and only my recovery phrases can open my wallets</span>
          </label>
          <p className="profile-flow-note">No wallets or funds are created yet. Your password is never stored and cannot be reset.</p>
          {busy && <p className="profile-flow-note" role="status">Securing your profile…</p>}
          {error && <p className="onboarding-error" role="alert">{error}</p>}
          <div className="profile-flow-actions">
            <button type="button" className="button button-ghost" disabled={busy} onClick={() => changeStep(2)}><ArrowLeft size={16} /> Back</button>
            <button type="submit" className="button button-primary" disabled={busy || !network || !passwordReady}>{busy ? "Creating…" : "Create profile"} {!busy && <ArrowRight size={16} />}</button>
          </div>
        </form>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
