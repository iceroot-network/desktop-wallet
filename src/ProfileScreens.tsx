import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, Globe2, Plus, Settings2, Snowflake, Trash2 } from "lucide-react";
import Brand from "./Brand";
import { Avatar, AvatarPicker, avatarName } from "./Avatar";
import { BackgroundMotionToggle, BackgroundPicker, WalletBackdrop, backgroundName } from "./Background";
import { Flow } from "./Flow";
import { IceLandscape } from "./Illustrations";
import type { UserProfile } from "./storage";
import "./profile-flows.css";

export function ProfileFlowScreen({ theme, backgroundId, backgroundMotion = false, children }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; children: ReactNode }) {
  return <div className="profile-flow-screen" data-theme={theme}>
    <WalletBackdrop backgroundId={backgroundId} motion={backgroundMotion} />
    <header className="profile-flow-top"><Brand /><span>Wallet preview · v0.1</span></header>
    <main className="profile-flow-main">{children}</main>
  </div>;
}

export function OnboardingFrame({ theme, children }: { theme: "light" | "dark"; children: ReactNode }) {
  return <div className="onboarding-shell" data-theme={theme}>
    <aside className="onboarding-aside"><div className="onboarding-brand"><Brand /></div><div className="onboarding-brand-card"><img src="/brand/iceroot-symbol.png" alt="IceRoot logo" /></div><IceLandscape /><div className="onboarding-art-copy"><span className="eyebrow">ROOTED IN POSSIBILITY</span><p>Your place in the network.</p></div></aside>
    <div className="onboarding-main"><div className="onboarding-top"><span>ICEROOT WALLET</span><span className="onboarding-version">Preview · v0.1</span></div><div className="onboarding-inner">{children}</div></div>
  </div>;
}

export function ProfileChooser({ theme, profiles, error, onSelect, onCreate, onRename, onRemove, onDemo, demoLoading = false }: { theme: "light" | "dark"; profiles: UserProfile[]; error: string | null; onSelect: (profile: UserProfile) => void; onCreate: () => void; onRename: (id: string, name: string) => void | Promise<void>; onRemove: (id: string) => void | Promise<void>; onDemo?: () => void; demoLoading?: boolean }) {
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
    } catch (reason) { setSaveError(`Could not save the change: ${String(reason)}`); }
    finally { setBusy(false); }
  }

  if (action) {
    const profile = action.profile;
    const removing = action.kind === "remove";
    return <ProfileFlowScreen theme={theme} backgroundId={profile.backgroundId} backgroundMotion={profile.backgroundMotion}>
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
              <div><dt>Network view</dt><dd>{profile.network === "mainnet" ? "Mainnet" : "Testnet"}</dd></div>
            </dl>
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

  return <OnboardingFrame theme={theme}><section className="onboarding-card profile-chooser">
      <h1>{profiles.length ? "Choose a profile" : "Welcome to IceRoot"}</h1>
      <p className="onboarding-lead">{profiles.length ? "Select a profile to open its wallets." : "Create a profile to get started."}</p>
      {profiles.length > 0 && <div className="profile-choices">{profiles.map(profile => <div className="profile-choice" key={profile.id}><button className="profile-choice-open" onClick={() => onSelect(profile)}><Avatar avatarId={profile.avatarId} name={profile.name} className="profile-preview-avatar" /><span><strong>{profile.name}</strong><small>{profile.network === "mainnet" ? "Mainnet" : "Testnet"} preview</small></span><ArrowRight size={17} /></button><div className="profile-choice-actions"><button className="icon-button" aria-label={`Rename ${profile.name}`} title="Rename profile" onClick={() => startAction("rename", profile)}><Settings2 size={16} /></button><button className="icon-button" aria-label={`Remove ${profile.name}`} title="Remove profile" onClick={() => startAction("remove", profile)}><Trash2 size={16} /></button></div></div>)}</div>}
      <button className="button button-primary onboarding-primary" onClick={onCreate}><Plus size={16} /> Create profile</button>
      {onDemo && <div className="profile-demo-entry"><button className="button button-secondary" disabled={demoLoading} onClick={onDemo}>{demoLoading ? "Opening demo…" : "Explore demo"} <ArrowRight size={16} /></button><p>Sample wallets, transfers and validators.</p></div>}
      {!profiles.length && <p className="onboarding-fine">Wallets and network features are previews. No keys or funds are created.</p>}
      {error && <p className="onboarding-error" role="alert">{error}</p>}
    </section></OnboardingFrame>;
}

export function Onboarding({ theme, onFinish, onBack }: { theme: "light" | "dark"; onFinish: (profileName: string, network: "mainnet" | "testnet", avatarId: string, backgroundId: string, backgroundMotion: boolean) => Promise<void>; onBack: () => void }) {
  const [step, setStep] = useState(0);
  const [profileName, setProfileName] = useState("");
  const [avatarId, setAvatarId] = useState("avatar-01");
  const [backgroundId, setBackgroundId] = useState("roots");
  const [backgroundMotion, setBackgroundMotion] = useState(false);
  const [network, setNetwork] = useState<"mainnet" | "testnet">("mainnet");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function changeStep(next: number) { if (!busy) { setError(""); setStep(next); } }
  function advance(event: FormEvent) { event.preventDefault(); if (profileName.trim()) changeStep(1); }
  async function finish() {
    if (busy || !profileName.trim()) return;
    setBusy(true); setError("");
    try { await onFinish(profileName.trim(), network, avatarId, backgroundId, backgroundMotion); }
    catch (reason) { setError(`Could not save the profile: ${String(reason)}`); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion}>
    <Flow title="Create profile" steps={[
      { id: "profile", title: "Profile", summary: profileName.trim() || "Your name" },
      { id: "appearance", title: "Appearance", summary: <span className="profile-appearance-summary"><Avatar avatarId={avatarId} name={profileName} /><span>{avatarName(avatarId)}<small>{backgroundName(backgroundId)}</small></span></span> },
      { id: "network", title: "Network", summary: network === "mainnet" ? "Mainnet" : "Testnet" },
      { id: "review", title: "Review" }
    ]} current={step} onStep={busy ? undefined : changeStep} onExit={busy ? undefined : onBack}>
      <div className="profile-flow-content" aria-busy={busy}>
        {step === 0 && <form onSubmit={advance}>
          <h2>What should we call you?</h2>
          <p className="profile-flow-lead">Your profile name stays on this device.</p>
          <label className="field"><span>Profile name</span><input required maxLength={80} value={profileName} onChange={event => setProfileName(event.target.value)} placeholder="e.g. Alex" autoComplete="off" /></label>
          <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={onBack}><ArrowLeft size={16} /> Profiles</button><button className="button button-primary" type="submit" disabled={!profileName.trim()}>Continue <ArrowRight size={16} /></button></div>
        </form>}
        {step === 1 && <>
          <div className="profile-appearance-intro"><Avatar avatarId={avatarId} name={profileName} className="profile-selected-avatar" /><div><h2>Make it yours.</h2><p className="profile-flow-lead">Choose a face and a place for your profile.</p></div></div>
          <section className="profile-appearance-section" aria-labelledby="profile-avatar-title"><h3 id="profile-avatar-title">Your avatar <span>{avatarName(avatarId)}</span></h3><AvatarPicker value={avatarId} onChange={setAvatarId} /></section>
          <section className="profile-appearance-section" aria-labelledby="profile-background-title"><h3 id="profile-background-title">Your background <span>{backgroundName(backgroundId)}</span></h3><BackgroundPicker value={backgroundId} onChange={setBackgroundId} />{backgroundId !== "plain" && <BackgroundMotionToggle value={backgroundMotion} onChange={setBackgroundMotion} />}</section>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" onClick={() => changeStep(2)}>Continue <ArrowRight size={16} /></button></div>
        </>}
        {step === 2 && <>
          <h2>Choose a network view.</h2>
          <p className="profile-flow-lead">This saves a preference only. You can switch it later.</p>
          <div className="onboarding-network-list">{(["mainnet", "testnet"] as const).map(item => <button key={item} className={network === item ? "selected" : ""} aria-pressed={network === item} onClick={() => setNetwork(item)}><span className="network-choice-icon">{item === "mainnet" ? <Globe2 size={22} /> : <Snowflake size={22} />}</span><span><strong>{item === "mainnet" ? "Mainnet" : "Testnet"}</strong><small>{item === "mainnet" ? "Mainnet not live" : "Public testnet not launched"}</small></span><span className="network-choice-radio">{network === item && <Check size={13} />}</span></button>)}</div>
          <p className="profile-flow-note">Both networks are unconnected previews.</p>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" onClick={() => changeStep(3)}>Review <ArrowRight size={16} /></button></div>
        </>}
        {step === 3 && <>
          <h2>Your profile, at a glance.</h2>
          <p className="profile-flow-lead">Check these details, then create your profile.</p>
          <div className="profile-review-identity"><Avatar avatarId={avatarId} name={profileName} className="profile-selected-avatar" /><div><strong>{profileName.trim()}</strong><span>{avatarName(avatarId)} · {backgroundName(backgroundId)}</span></div></div>
          <dl className="profile-flow-review"><div><dt>Profile name</dt><dd>{profileName.trim()}</dd></div><div><dt>Network</dt><dd>{network === "mainnet" ? "Mainnet" : "Testnet"} preview</dd></div></dl>
          <p className="profile-flow-note">No keys or funds are created.</p>
          {error && <p className="onboarding-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => changeStep(2)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={busy} onClick={finish}>{busy ? "Creating…" : "Create profile"} {!busy && <ArrowRight size={16} />}</button></div>
        </>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
