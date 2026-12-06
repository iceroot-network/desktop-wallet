import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowRightLeft, Check, Coins, Plus, Send, Settings2, Trash2 } from "lucide-react";
import type { NetworkSetting } from "./network";
import { networkLabel } from "./NetworkMenu";
import { NetworkPicker } from "./NetworkPicker";
import Brand from "./Brand";
import { Avatar, AvatarPicker, avatarName } from "./Avatar";
import { BackgroundMotionToggle, BackgroundPicker, WalletBackdrop, backgroundName } from "./Background";
import { Flow } from "./Flow";
import { IceLandscape } from "./Illustrations";
import type { UserProfile } from "./storage";
import { ConsentDocumentButton } from "./ConsentDocument";
import { APP_VERSION } from "./appVersion";
import { pickerLead } from "./networkText";
import "./profile-flows.css";

/** `banner`, when given, shows above the screen's content: an app-wide notice, such as an alert. */
export function ProfileFlowScreen({ theme, backgroundId, backgroundMotion = false, banner, children }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; banner?: ReactNode; children: ReactNode }) {
  return <div className="profile-flow-screen" data-theme={theme}>
    <WalletBackdrop backgroundId={backgroundId} motion={backgroundMotion} />
    <header className="profile-flow-top"><Brand /><span>Wallet · v{APP_VERSION}</span></header>
    <main className="profile-flow-main">{banner}{children}</main>
  </div>;
}

/** `banner`, when given, shows above the screen's content: an app-wide notice, such as an alert. */
export function OnboardingFrame({ theme, banner, children }: { theme: "light" | "dark"; banner?: ReactNode; children: ReactNode }) {
  return <div className="onboarding-shell" data-theme={theme}>
    <aside className="onboarding-aside"><div className="onboarding-brand"><Brand /></div><div className="onboarding-brand-card"><img src="/brand/iceroot-symbol.png" alt="IceRoot logo" /></div><IceLandscape /><div className="onboarding-art-copy"><span className="eyebrow">POST-QUANTUM ASSET CONTINUITY</span><p>Build on ice. Root when you’re ready.</p></div></aside>
    <div className="onboarding-main"><div className="onboarding-top"><span>ICEROOT WALLET</span><span className="onboarding-version">v{APP_VERSION}</span></div><div className="onboarding-inner">{banner}{children}</div></div>
  </div>;
}

const welcomePoints = [
  { icon: Coins, title: "Launch without contracts", line: "Fixed-supply native assets, created by a protocol operation." },
  { icon: Send, title: "Pay many in one transfer", line: "One transfer can pay up to 256 recipients." },
  { icon: ArrowRightLeft, title: "Migrate in, move on", line: "Certified arrivals, recorded exits. The record continues." }
];

export function ProfileChooser({ theme, banner, profiles, error, onSelect, onCreate, onOrphans, onRename, onRemove }: { theme: "light" | "dark"; banner?: ReactNode; profiles: UserProfile[]; error: string | null; onSelect: (profile: UserProfile) => void; onCreate: () => void; onOrphans?: () => void; onRename: (id: string, name: string) => void | Promise<void>; onRemove: (id: string) => void | Promise<void> }) {
  const [action, setAction] = useState<{ kind: "rename" | "remove"; profile: UserProfile } | null>(null);
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");

  function startAction(kind: "rename" | "remove", profile: UserProfile) {
    setAction({ kind, profile }); setStep(1); setDraft(profile.name); setSaveError("");
  }
  function reviewName(event: FormEvent) {
    event.preventDefault();
    if (draft.trim()) setStep(2);
  }
  async function saveAction() {
    if (!action || busy || (action.kind === "rename" && !draft.trim())) return;
    setBusy(true); setSaveError("");
    try {
      if (action.kind === "remove") await onRemove(action.profile.id);
      else await onRename(action.profile.id, draft.trim());
      setAction(null);
    } catch (reason) { setSaveError(`Could not save the change: ${reason instanceof Error ? reason.message : String(reason)}`); }
    finally { setBusy(false); }
  }

  if (action) {
    const profile = action.profile;
    const removing = action.kind === "remove";
    return <ProfileFlowScreen theme={theme} backgroundId={profile.backgroundId} backgroundMotion={profile.backgroundMotion} banner={banner}>
      <Flow title={removing ? "Remove profile" : "Rename profile"} current={step}
        steps={removing
          ? [{ id: "profiles", title: "Profiles", summary: profile.name }, { id: "remove", title: "Remove profile" }]
          : [{ id: "profiles", title: "Profiles", summary: profile.name }, { id: "name", title: "New name", summary: draft.trim() }, { id: "review", title: "Review" }]}
        onStep={busy ? undefined : next => next === 0 ? setAction(null) : setStep(next)} onExit={busy ? undefined : () => setAction(null)}>
        <div className="profile-flow-content" aria-busy={busy}>
          {removing ? <>
            <span className="profile-flow-emblem profile-flow-emblem-danger"><Trash2 size={26} /></span>
            <h2>Remove {profile.name}?</h2>
            <p className="profile-flow-lead">This removes the profile and its saved data from this device.</p>
            <dl className="profile-flow-review">
              <div><dt>Wallets</dt><dd>{profile.wallets.length}</dd></div>
              <div><dt>Contacts</dt><dd>{profile.contacts.length}</dd></div>
              <div><dt>Network view</dt><dd>{networkLabel(profile.network)}</dd></div>
            </dl>
            {profile.wallets.some(wallet => wallet.kind === "phrase") && <p className="profile-flow-note">Any stored keystores of its wallets are deleted too. A wallet protected with a password then opens only with its recovery phrase.</p>}
            <p className="profile-flow-note">This cannot be undone.</p>
            {(saveError || error) && <p className="onboarding-error" role="alert">{saveError || error}</p>}
            <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => setAction(null)}>Keep profile</button><button className="button button-danger" disabled={busy} onClick={saveAction}>{busy ? "Removing…" : "Remove profile"}</button></div>
          </> : step === 1 ? <form onSubmit={reviewName}>
            <h2>A new name.</h2>
            <p className="profile-flow-lead">Make your profile easy to recognize.</p>
            <label className="field"><span>Profile name</span><input required maxLength={80} value={draft} onChange={event => setDraft(event.target.value)} autoComplete="off" /></label>
            <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={() => setAction(null)}><ArrowLeft size={16} /> Profiles</button><button className="button button-primary" type="submit" disabled={!draft.trim()}>Review <ArrowRight size={16} /></button></div>
          </form> : <>
            <h2>Review the new name.</h2>
            <dl className="profile-flow-review"><div><dt>Current name</dt><dd>{profile.name}</dd></div><div><dt>New name</dt><dd>{draft.trim()}</dd></div></dl>
            {(saveError || error) && <p className="onboarding-error" role="alert">{saveError || error}</p>}
            <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => setStep(1)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={busy} onClick={saveAction}>{busy ? "Saving…" : "Save name"} {!busy && <Check size={16} />}</button></div>
          </>}
        </div>
      </Flow>
    </ProfileFlowScreen>;
  }

  return <OnboardingFrame theme={theme} banner={banner}><section className="onboarding-card profile-chooser">
      <h1>{profiles.length ? "Welcome back" : "Welcome to IceRoot"}</h1>
      <p className="onboarding-lead">{profiles.length ? "Choose a profile to pick up where you left off." : "Post-quantum from the first block. Finality that never rewinds. A lean ledger built to launch, preserve and move digital assets. Make yourself at home."}</p>
      {!profiles.length && <ul className="welcome-points">{welcomePoints.map(point => <li key={point.title}><span className="welcome-point-icon" aria-hidden="true"><point.icon size={17} /></span><span><strong>{point.title}</strong><small>{point.line}</small></span></li>)}</ul>}
      {profiles.length > 0 && <div className="profile-choices">{profiles.map(profile => <div className="profile-choice" key={profile.id}><button className="profile-choice-open" onClick={() => onSelect(profile)}><Avatar avatarId={profile.avatarId} name={profile.name} className="profile-preview-avatar" /><span><strong>{profile.name}</strong><small>{networkLabel(profile.network)} · {profile.wallets.length} {profile.wallets.length === 1 ? "wallet" : "wallets"}</small></span><ArrowRight size={17} /></button><div className="profile-choice-actions"><button className="icon-button" aria-label={`Rename ${profile.name}`} title="Rename profile" onClick={() => startAction("rename", profile)}><Settings2 size={16} /></button><button className="icon-button" aria-label={`Remove ${profile.name}`} title="Remove profile" onClick={() => startAction("remove", profile)}><Trash2 size={16} /></button></div></div>)}</div>}
      <button className="button button-primary onboarding-primary" onClick={onCreate}><Plus size={16} /> Create profile</button>
      {onOrphans && <button className="button button-ghost" onClick={onOrphans}>Show unused keystores</button>}
      {!profiles.length && <p className="onboarding-fine">Keys are opened in memory to add a wallet or to sign, and released when the wallets lock. A wallet created with a password keeps its recovery phrase on this device, encrypted under that password.</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}
    </section></OnboardingFrame>;
}

export function Onboarding({ theme, banner, onFinish, onBack }: { theme: "light" | "dark"; banner?: ReactNode; onFinish: (profileName: string, network: NetworkSetting, avatarId: string, backgroundId: string, backgroundMotion: boolean) => Promise<void>; onBack: () => void }) {
  const [step, setStep] = useState(0);
  const [profileName, setProfileName] = useState("");
  const [avatarId, setAvatarId] = useState("avatar-01");
  const [backgroundId, setBackgroundId] = useState("roots");
  const [backgroundMotion, setBackgroundMotion] = useState(false);
  const [network, setNetwork] = useState<NetworkSetting | null>(null);
  // Whether the network was kept without reading its node: the profile then has no pin yet.
  const [unread, setUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function changeStep(next: number) { if (!busy) { setError(""); setStep(next); } }
  function advance(event: FormEvent) { event.preventDefault(); if (profileName.trim()) changeStep(1); }
  async function finish() {
    if (busy || !profileName.trim() || !network) return;
    setBusy(true); setError("");
    try { await onFinish(profileName.trim(), network, avatarId, backgroundId, backgroundMotion); }
    catch (reason) { setError(`Could not save the profile: ${String(reason)}`); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion} banner={banner}>
    <Flow title="Create profile" steps={[
      { id: "profile", title: "Profile", summary: profileName.trim() || "Your name" },
      { id: "appearance", title: "Appearance", summary: <span className="profile-appearance-summary"><Avatar avatarId={avatarId} name={profileName} /><span>{avatarName(avatarId)}<small>{backgroundName(backgroundId)}</small></span></span> },
      { id: "network", title: "Network", summary: network ? `${networkLabel(network)}, ${network.relay.replace(/^https?:\/\//, "").replace(/\/api$/, "")}` : "Select network" },
      { id: "review", title: "Review" }
    ]} current={step} onStep={busy ? undefined : changeStep} onExit={busy ? undefined : onBack}>
      <div className="profile-flow-content" aria-busy={busy}>
        {step === 0 && <form onSubmit={advance}>
          <h2>What should we call you?</h2>
          <p className="profile-flow-lead">Your profile name stays on this device.</p>
          <label className="field"><span>Profile name</span><input required maxLength={80} value={profileName} onChange={event => setProfileName(event.target.value)} placeholder="A name or nickname" autoComplete="off" /></label>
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
          <h2>Select network.</h2>
          <p className="profile-flow-lead">{pickerLead()}</p>
          <NetworkPicker initial={network} confirmLabel="Review" onConfirm={picked => { setNetwork({ ...picked }); setUnread(false); changeStep(3); }} onOffline={picked => { setNetwork({ ...picked }); setUnread(true); changeStep(3); }} />
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button></div>
        </>}
        {step === 3 && <>
          <h2>Your profile, at a glance.</h2>
          <p className="profile-flow-lead">Check these details, then create your profile.</p>
          <div className="profile-review-identity"><Avatar avatarId={avatarId} name={profileName} className="profile-selected-avatar" /><div><strong>{profileName.trim()}</strong><span>{avatarName(avatarId)} · {backgroundName(backgroundId)}</span></div></div>
          <dl className="profile-flow-review"><div><dt>Profile name</dt><dd>{profileName.trim()}</dd></div><div><dt>Network</dt><dd>{network ? networkLabel(network) : ""}</dd></div></dl>
          {unread && <p className="profile-flow-note">The node was not reached, so the network is kept as chosen. The wallet pins the node's identity the first time it connects, and says Not connected until then.</p>}
          <p className="profile-flow-note">No keys or funds are created.</p>
          {error && <p className="onboarding-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => changeStep(2)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={busy || !network} onClick={finish}>{busy ? "Creating…" : "Create profile"} {!busy && <ArrowRight size={16} />}</button></div>
        </>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
