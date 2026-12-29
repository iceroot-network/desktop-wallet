import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { resolveBackground } from "./scenery";
import { Flow } from "./Flow";
import { Avatar, AvatarPicker, avatarName } from "./Avatar";
import { preferenceSaveError } from "./profileVault";
import { BackgroundMotionToggle, BackgroundPicker, backgroundName } from "./Background";

export function AppearanceFlow({ name, avatarId, backgroundId, backgroundMotion = false, onSave, onPreview, onExit }: {
  name: string; avatarId?: string | null; backgroundId?: string | null; backgroundMotion?: boolean;
  onSave: (avatarId: string | null, backgroundId: string | null | undefined, backgroundMotion: boolean) => Promise<void>;
  onPreview: (preview: { backgroundId: string; backgroundMotion: boolean } | null) => void; onExit: () => void;
}) {
  const [step, setStep] = useState(0);
  const [avatar, setAvatar] = useState(avatarId ?? null);
  const [background, setBackground] = useState<string | null | undefined>(backgroundId);
  const [motion, setMotion] = useState(backgroundMotion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => onPreview(null), [onPreview]);
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (avatar !== (avatarId ?? null) || background !== backgroundId || motion !== backgroundMotion) {
        await onSave(avatar, background, motion);
      }
      onPreview(null);
      setStep(2);
    }
    catch (reason) { setError(preferenceSaveError(reason, "Could not save your appearance. Please try again.")); }
    finally { setBusy(false); }
  }
  return <Flow title="Profile appearance" steps={[
    { id: "avatar", title: "Avatar", summary: avatar ? avatarName(avatar) : "Your initials" },
    { id: "background", title: "Background", summary: backgroundName(background) },
    { id: "saved", title: "Saved", summary: "Make yourself at home" }
  ]} current={step} onStep={busy || step === 2 ? undefined : setStep} onExit={busy ? undefined : onExit} exitLabel={step === 2 ? "Close" : "Cancel"} outcome={step === 2 ? "success" : undefined}>
    {step === 0 && <div className="flow-form"><p className="flow-intro">Choose a face for your profile.</p><AvatarPicker value={avatar} onChange={setAvatar} /><div className="flow-actions"><button className="button button-ghost" onClick={() => setAvatar(null)}>Use initials</button><button className="button button-primary" onClick={() => setStep(1)}>Choose background <ArrowRight size={16} /></button></div></div>}
    {step === 1 && <div className="flow-form"><p className="flow-intro">A quiet backdrop for your wallet.</p><BackgroundPicker value={background} onChange={id => { if (busy) return; setBackground(id === resolveBackground(backgroundId).id ? backgroundId : id); onPreview({ backgroundId: id, backgroundMotion: motion }); }} />{background !== "plain" && <BackgroundMotionToggle value={motion} disabled={busy} onChange={enabled => { setMotion(enabled); onPreview({ backgroundId: resolveBackground(background).id, backgroundMotion: enabled }); }} />}{error && <p className="flow-error" role="alert">{error}</p>}<div className="flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => setStep(0)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save appearance"}<Check size={16} /></button></div></div>}
    {step === 2 && <div className="flow-result"><Avatar avatarId={avatar} name={name} className="appearance-result-avatar" /><h3>Made yours.</h3><p>{backgroundName(background)} background{avatar ? ` · ${avatarName(avatar)} avatar` : " · Your initials"}</p><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div>}
  </Flow>;
}
