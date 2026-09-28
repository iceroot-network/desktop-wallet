import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Copy, Download, Eraser, Plus, TriangleAlert } from "lucide-react";
import { Flow } from "./Flow";
import { OnboardingFrame, ProfileFlowScreen } from "./ProfileScreens";
import { clearClipboard, clipboardClearSeconds, copyWithAutoClear } from "./clipboard";
import { placementsComplete, placementsCorrect, samplePhrase, verifyBank, verifySlots } from "./samplePhrase";
import type { Placements } from "./samplePhrase";
import "./create-wallet.css";

const minimumPasswordLength = 12;

export function WalletWelcome({ theme, name, onCreate, onSkip }: { theme: "light" | "dark"; name: string; onCreate: () => void; onSkip: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <OnboardingFrame theme={theme}><section className="onboarding-card wallet-welcome">
    <h1 ref={heading} tabIndex={-1}>Welcome to IceRoot, <span className="wallet-welcome-name">{name}</span></h1>
    <p className="onboarding-lead">Add a wallet to this profile.</p>
    <div className="setup-options wallet-welcome-options">
      <button onClick={onCreate}><span className="option-icon"><Plus size={22} /></span><strong>Create a new wallet</strong><small>A new recovery phrase, protected by a password</small><ArrowRight size={17} /></button>
      <button disabled><span className="option-icon"><Download size={22} /></span><strong>Import an existing wallet</strong><small>Use a recovery phrase you already have</small><ArrowRight size={17} /></button>
    </div>
    <button className="text-link wallet-welcome-skip" onClick={onSkip}>Skip for now <ArrowRight size={14} /></button>
    <p className="onboarding-fine">Wallets and network features are previews. No keys or funds are created.</p>
  </section></OnboardingFrame>;
}

export function CreateWalletFlow({ theme, backgroundId, backgroundMotion, onFinish, onExit }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; onFinish: () => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [clipboardStatus, setClipboardStatus] = useState("");
  const [placements, setPlacements] = useState<Placements>({});
  const [announcement, setAnnouncement] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bankButtons = useRef(new Map<string, HTMLButtonElement>());
  const verifyButton = useRef<HTMLButtonElement>(null);
  const focusAfterPlacement = useRef<string | null>(null);

  // Show a mismatch only once the confirmation stops being a prefix of the password.
  const mismatch = confirmation.length > 0 && !password.startsWith(confirmation);
  const passwordReady = password.length >= minimumPasswordLength && confirmation === password && acknowledged;
  const placedWords = new Set(Object.values(placements));

  // Placing or returning a word removes the focused button, so focus moves to where the next action is.
  useEffect(() => {
    const target = focusAfterPlacement.current;
    focusAfterPlacement.current = null;
    if (target === "verify") verifyButton.current?.focus();
    else if (target) bankButtons.current.get(target)?.focus();
  }, [placements]);

  function changeStep(next: number) { if (!busy) { setError(""); setStep(next); } }
  function submitPassword(event: FormEvent) { event.preventDefault(); if (passwordReady) changeStep(1); }
  async function copyPhrase() {
    try {
      await copyWithAutoClear(samplePhrase.join(" "), cleared => setClipboardStatus(cleared
        ? "Clipboard cleared automatically. Clipboard history may still keep a copy."
        : "The clipboard couldn’t be cleared automatically. Clear it yourself."));
      setClipboardStatus(`Copied. The clipboard clears in about ${clipboardClearSeconds} seconds.`);
    } catch { setClipboardStatus("Clipboard unavailable. Write the words down instead."); }
  }
  async function clearPhrase() {
    try { await clearClipboard(); setClipboardStatus("Clipboard cleared. Clipboard history may still keep a copy."); }
    catch { setClipboardStatus("The clipboard couldn’t be cleared. Clear it yourself."); }
  }
  function placeWord(word: string) {
    const slot = verifySlots.find(item => placements[item] === undefined);
    if (slot === undefined) return;
    const next = { ...placements, [slot]: word };
    focusAfterPlacement.current = placementsComplete(next) ? "verify" : verifyBank.find(item => item !== word && !placedWords.has(item)) ?? null;
    setError(""); setAnnouncement(`${word} placed as word ${slot + 1}.`); setPlacements(next);
  }
  function returnWord(slot: number) {
    const word = placements[slot];
    if (word === undefined) return;
    const next = { ...placements };
    delete next[slot];
    focusAfterPlacement.current = word;
    setError(""); setAnnouncement(`${word} returned to the bank.`); setPlacements(next);
  }
  async function verify() {
    if (busy || !placementsComplete(placements)) return;
    if (!placementsCorrect(placements)) { setError("Some words aren’t in the right place. Tap a placed word to return it to the bank."); return; }
    setBusy(true); setError("");
    try { await onFinish(); }
    catch (reason) { setError(`Could not save the wallet: ${String(reason)}`); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion}>
    <Flow title="Create a new wallet" steps={[
      { id: "password", title: "Password", summary: "Password set" },
      { id: "phrase", title: "Backup", summary: `${samplePhrase.length} words` },
      { id: "verify", title: "Verify" }
    ]} current={step} onStep={busy ? undefined : changeStep} onExit={busy ? undefined : onExit}>
      <div className="profile-flow-content" aria-busy={busy}>
        {step === 0 && <form onSubmit={submitPassword}>
          <h2>Create wallet</h2>
          <p className="profile-flow-lead">This password unlocks your encrypted vault on this device. We cannot recover it for you — pick something memorable and strong.</p>
          <div className="create-wallet-fields">
            <label className="field"><span>Password</span><input type="password" required minLength={minimumPasswordLength} maxLength={1024} value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" /><small>At least {minimumPasswordLength} characters.</small></label>
            <div>
              <label className="field"><span>Confirm password</span><input type="password" required maxLength={1024} value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="new-password" aria-invalid={mismatch || undefined} aria-describedby="create-wallet-mismatch" /></label>
              <small id="create-wallet-mismatch" className="create-wallet-mismatch" aria-live="polite">{mismatch ? "The passwords don’t match." : ""}</small>
            </div>
          </div>
          <label className={`create-wallet-ack${acknowledged ? " selected" : ""}`}><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /><span>If I lose this password, IceRoot cannot reset it</span></label>
          <p className="profile-flow-note">Preview: the password and recovery phrase are not stored.</p>
          <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={onExit}><ArrowLeft size={16} /> Back</button><button className="button button-primary" type="submit" disabled={!passwordReady}>Continue <ArrowRight size={16} /></button></div>
        </form>}
        {step === 1 && <>
          <h2>Recovery phrase</h2>
          <div className="phrase-card">
            <div className="phrase-card-head"><span className="eyebrow">{samplePhrase.length} WORDS</span><span className="preview-badge">Sample</span></div>
            <div className="phrase-grid-frame"><ol className="phrase-grid">{samplePhrase.map((word, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{word}</span></li>)}</ol></div>
            <div className="phrase-actions"><button className="button button-secondary" onClick={copyPhrase}><Copy size={15} /> Copy to clipboard</button><button className="button button-ghost" onClick={clearPhrase}><Eraser size={15} /> Clear clipboard</button></div>
            <p className="phrase-clipboard-note">Auto-clears ~{clipboardClearSeconds} s after copy, only while the wallet stays open. Clear your clipboard yourself if you paste the phrase elsewhere.</p>
            <p className="phrase-clipboard-status" role="status">{clipboardStatus}</p>
          </div>
          <div className="phrase-warning"><TriangleAlert size={18} aria-hidden="true" /><p>Write these words down on paper, in order, and keep them offline. Don’t screenshot them or save them to a file or the cloud. Anyone with these words controls your funds — IceRoot cannot recover them.</p></div>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" onClick={() => changeStep(2)}>I’ve written it down <ArrowRight size={16} /></button></div>
        </>}
        {step === 2 && <>
          <h2>Verify recovery phrase</h2>
          <p className="profile-flow-lead">Select the missing words in the correct order. Blurred slots are already filled — tap a placed word to return it to the bank.</p>
          <div className="phrase-grid-frame"><ol className="phrase-grid">{samplePhrase.map((word, index) => {
            const open = (verifySlots as readonly number[]).includes(index);
            const placed = placements[index];
            if (!open) return <li key={index} className="verify-filled"><span className="phrase-index">{index + 1}</span><span className="phrase-word verify-blurred" aria-hidden="true">{word}</span><span className="create-wallet-sr">Already filled</span></li>;
            if (placed === undefined) return <li key={index} className="verify-open"><span className="phrase-index">{index + 1}</span><span className="verify-placeholder">Empty</span></li>;
            return <li key={index} className="verify-placed"><button type="button" disabled={busy} onClick={() => returnWord(index)} aria-label={`Word ${index + 1}: ${placed}. Return it to the bank`}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{placed}</span></button></li>;
          })}</ol></div>
          <div className="word-bank" role="group" aria-label="Word bank">{verifyBank.map(word => placedWords.has(word)
            ? <span key={word} className="word-chip is-used" aria-hidden="true">{word}</span>
            : <button key={word} ref={element => { if (element) bankButtons.current.set(word, element); else bankButtons.current.delete(word); }} type="button" className="word-chip" disabled={busy || placementsComplete(placements)} onClick={() => placeWord(word)}>{word}</button>)}</div>
          <p className="create-wallet-sr" role="status">{announcement}</p>
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button><button ref={verifyButton} className="button button-primary" disabled={busy || !placementsComplete(placements)} onClick={verify}>{busy ? "Saving…" : "Verify phrase"} {!busy && <Check size={16} />}</button></div>
        </>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
