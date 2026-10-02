import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Eraser, KeyRound, TriangleAlert, WalletMinimal } from "lucide-react";
import type { ProfileSource } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { OnboardingFrame, ProfileFlowScreen } from "./ProfileScreens";
import { clearClipboard } from "./clipboard";
import { lockCount, MIN_PASSWORD_CHARS, newPhrase, passwordProblem, sealNewWallet } from "./keys";
import { keystoresPersist } from "./keystores";
import { afterPaint } from "./afterPaint";
import { errorText, offlineProfile, type NetworkSetting } from "./network";
import { placementsComplete, placementsCorrect, verifyChallenge } from "./phraseCheck";
import type { Placements, VerifyChallenge } from "./phraseCheck";
import type { WalletReference } from "./storage";
import "./create-wallet.css";

/** After a new profile is created: create its first wallet, import one, or skip. */
export function WalletWelcome({ theme, name, notice, onCreate, onImport, onSkip }: { theme: "light" | "dark"; name: string; notice?: string; onCreate: () => void; onImport: () => void; onSkip: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <OnboardingFrame theme={theme}><section className="onboarding-card wallet-welcome">
    <h1 ref={heading} tabIndex={-1}>Welcome to IceRoot, <span className="wallet-welcome-name">{name}</span></h1>
    <p className="onboarding-lead">Add a wallet to this profile.</p>
    {notice && <p className="onboarding-note" role="status">{notice}</p>}
    <div className="setup-options wallet-welcome-options">
      <button onClick={onCreate}><span className="option-icon"><WalletMinimal size={21} /></span><strong>Create a new wallet</strong><small>A new 24-word recovery phrase that you write down, then a password</small><ArrowRight size={17} /></button>
      <button onClick={onImport}><span className="option-icon"><KeyRound size={21} /></span><strong>Import an existing wallet</strong><small>Use a recovery phrase you already have</small><ArrowRight size={17} /></button>
    </div>
    <button className="text-link wallet-welcome-skip" onClick={onSkip}>Skip for now <ArrowRight size={14} /></button>
    <p className="onboarding-fine">Devnet tokens have no value. A new wallet keeps its recovery phrase only encrypted under its password.</p>
  </section></OnboardingFrame>;
}

/**
 * The first wallet of a new profile: a new phrase from the SDK, written down (Backup), checked
 * (Verify), then sealed under a password (Password) as an SDK keystore (keys.ts, `sealNewWallet`),
 * which is opened once more to the phrase's own address before anything is written. The key is
 * derived from the profile alone, since the profile has not connected yet (network.ts,
 * `offlineProfile`). The phrase lives only in this component's state, from mount until it is
 * sealed; the password only in its two inputs, read once at submit. `onFinish` gets the public
 * fields and the keystore text.
 */
export function CreateWalletFlow({ theme, backgroundId, backgroundMotion, network, onFinish, onExit }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; network: NetworkSetting; onFinish: (wallet: WalletReference, keystore: string) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState("Main wallet");
  const [acknowledged, setAcknowledged] = useState(false);
  const [source, setSource] = useState<ProfileSource | null>(null);
  const [phrase, setPhrase] = useState("");
  const [challenge, setChallenge] = useState<VerifyChallenge | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState("");
  const [placements, setPlacements] = useState<Placements>({});
  const [announcement, setAnnouncement] = useState("");
  const [checked, setChecked] = useState(false);
  const [passwordCheck, setPasswordCheck] = useState<{ problem: string | null; matches: boolean; mismatch: boolean }>({ problem: null, matches: false, mismatch: false });
  const [passwordAck, setPasswordAck] = useState(false);
  // What sealing gave, kept for another try after a failed save: the wallet's id, public fields and
  // the keystore text. Another try saves the same keystore under the same id, so a keystore file a
  // failed save left behind is still this wallet's.
  const [sealed, setSealed] = useState<{ id: string; address: string; publicKey: string; keystore: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bankButtons = useRef(new Map<string, HTMLButtonElement>());
  const verifyButton = useRef<HTMLButtonElement>(null);
  const focusAfterPlacement = useRef<string | null>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const confirmField = useRef<HTMLInputElement>(null);

  // A new phrase from the SDK, once its WebAssembly module is loaded. The decoys of the verify
  // step are words of another new phrase.
  useEffect(() => {
    let cancelled = false;
    offlineProfile(network).then(profile => {
      if (cancelled) return;
      const fresh = newPhrase();
      setSource(profile); setPhrase(fresh); setChallenge(verifyChallenge(fresh.split(" "), newPhrase().split(" ")));
    }, reason => { if (!cancelled) setError(errorText(reason, "Could not prepare a recovery phrase")); });
    return () => { cancelled = true; };
  }, []);

  const words = phrase ? phrase.split(" ") : [];
  const slots = challenge?.slots ?? [];
  const bank = challenge?.bank ?? [];
  const phraseReady = words.length > 0;
  const nameReady = name.trim().length > 0;
  const passwordReady = passwordCheck.problem === null && passwordCheck.matches && passwordAck;
  const complete = challenge !== null && placementsComplete(slots, placements);
  const placedWords = new Set(Object.values(placements));

  // Placing or returning a word removes the focused button, so focus moves to where the next action is.
  useEffect(() => {
    const target = focusAfterPlacement.current;
    focusAfterPlacement.current = null;
    if (target === "verify") verifyButton.current?.focus();
    else if (target) bankButtons.current.get(target)?.focus();
  }, [placements]);

  function changeStep(next: number) {
    if (busy) return;
    // Leaving the password step unmounts its inputs, so what was checked of them goes with them.
    if (step === 2 && next !== 2) setPasswordCheck({ problem: null, matches: false, mismatch: false });
    setError(""); setStep(next);
  }
  async function clearPhrase() {
    try { await clearClipboard(); setClipboardStatus("Clipboard cleared. Clipboard history may still keep a copy."); }
    catch { setClipboardStatus("The clipboard couldn’t be cleared. Clear it yourself."); }
  }
  function placeWord(word: string) {
    const slot = slots.find(item => placements[item] === undefined);
    if (slot === undefined) return;
    const next = { ...placements, [slot]: word };
    focusAfterPlacement.current = placementsComplete(slots, next) ? "verify" : bank.find(item => item !== word && !placedWords.has(item)) ?? null;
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
  /** Checks the placed words. Nothing is derived or written here: that waits for the password. */
  function verify() {
    if (busy || !complete) return;
    if (!placementsCorrect(words, slots, placements)) { setError("Some words aren’t in the right place. Tap a placed word to return it to the bank."); return; }
    setChecked(true); setAnnouncement(""); changeStep(2);
  }
  /** Checks both inputs as they are typed; state keeps only whether they pass, and whether a typed confirmation differs. */
  function checkPassword() {
    const password = passwordField.current?.value ?? "";
    const confirmation = confirmField.current?.value ?? "";
    setPasswordCheck({ problem: password ? passwordProblem(password) : null, matches: password !== "" && password === confirmation, mismatch: confirmation !== "" && password !== confirmation });
  }
  function clearPasswordFields() {
    for (const field of [passwordField.current, confirmField.current]) if (field) field.value = "";
    setPasswordCheck({ problem: null, matches: false, mismatch: false });
  }
  async function protect(event: FormEvent) {
    event.preventDefault();
    if (busy || !source || !checked || !nameReady || (!sealed && !passwordReady)) return;
    setBusy(true); setError("");
    let result = sealed;
    if (!result) {
      const password = passwordField.current?.value ?? "";
      // Argon2id runs twice on this thread (write, then open once more): "Securing…" is painted first.
      const locksBefore = lockCount();
      await afterPaint();
      try {
        // A hidden window can hold the paint past the inactivity lock, which ends wallet creation.
        if (lockCount() !== locksBefore) throw new Error("The wallets locked before this wallet was protected. Nothing was saved.");
        result = { id: crypto.randomUUID(), ...sealNewWallet(source, phrase, password) };
      }
      catch (reason) { setError(errorText(reason, "Could not protect the wallet")); setBusy(false); return; }
      finally { clearPasswordFields(); }
      // Sealed and opened again: the phrase, its check and the placed words are no longer needed.
      setSealed(result); setPhrase(""); setChallenge(null); setPlacements({}); setAnnouncement("");
    }
    try {
      await onFinish({ id: result.id, name: name.trim(), kind: "phrase", address: result.address, publicKey: result.publicKey, index: 0, createdAt: new Date().toISOString() }, result.keystore);
    } catch (reason) { setError(errorText(reason, "Could not save the wallet")); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion}>
    <Flow title="Create a new wallet" steps={[
      { id: "phrase", title: "Backup", summary: `${words.length || 24} words` },
      { id: "verify", title: "Verify", summary: checked ? "Checked" : undefined },
      { id: "password", title: "Password" }
    ]} current={step} onStep={busy || sealed ? undefined : changeStep} onExit={busy ? undefined : onExit}>
      <div className="profile-flow-content" aria-busy={busy || (!phrase && !sealed)}>
        {step === 0 && <>
          <h2>Recovery phrase</h2>
          <p className="profile-flow-lead">These 24 words are the only way to recover this wallet. Next you check them, then set a password that encrypts them on this device.</p>
          <div className="phrase-card">
            <div className="phrase-card-head"><span className="eyebrow">{words.length || 24} WORDS</span></div>
            {phraseReady
              ? <div className="phrase-grid-frame"><ol className="phrase-grid" aria-label="Recovery phrase">{words.map((word, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{word}</span></li>)}</ol></div>
              : !error && <p className="profile-flow-note" role="status">Preparing a new recovery phrase…</p>}
            <div className="phrase-actions"><button className="button button-ghost" onClick={clearPhrase}><Eraser size={15} /> Clear clipboard</button></div>
            <p className="phrase-clipboard-note">The words are not offered for copying: other programs on this device can read the clipboard. If you copied them anyway, clear it. Clipboard history may still keep a copy.</p>
            <p className="phrase-clipboard-status" role="status">{clipboardStatus}</p>
          </div>
          <div className="phrase-warning"><TriangleAlert size={18} aria-hidden="true" /><p>Write these words down on paper, in order, and keep them offline. Don’t screenshot them or save them to a file or the cloud. Anyone with these words controls your funds, and IceRoot cannot recover them.</p></div>
          <label className={`create-wallet-ack${acknowledged ? " selected" : ""}`}><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /><span>If I lose the recovery phrase, IceRoot cannot recover this wallet</span></label>
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={onExit}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={!phraseReady || !acknowledged} onClick={() => changeStep(1)}>I’ve written it down <ArrowRight size={16} /></button></div>
        </>}
        {step === 1 && <>
          <h2>Verify recovery phrase</h2>
          <p className="profile-flow-lead">Select the missing words in the correct order. Blurred slots are already filled; tap a placed word to return it to the bank.</p>
          <div className="phrase-grid-frame"><ol className="phrase-grid">{words.map((word, index) => {
            const open = slots.includes(index);
            const placed = placements[index];
            if (!open) return <li key={index} className="verify-filled"><span className="phrase-index">{index + 1}</span><span className="phrase-word verify-blurred" aria-hidden="true">{word}</span><span className="create-wallet-sr">Already filled</span></li>;
            if (placed === undefined) return <li key={index} className="verify-open"><span className="phrase-index">{index + 1}</span><span className="verify-placeholder">Empty</span></li>;
            return <li key={index} className="verify-placed"><button type="button" onClick={() => returnWord(index)} aria-label={`Word ${index + 1}: ${placed}. Return it to the bank`}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{placed}</span></button></li>;
          })}</ol></div>
          <div className="word-bank" role="group" aria-label="Word bank">{bank.map(word => placedWords.has(word)
            ? <span key={word} className="word-chip is-used" aria-hidden="true">{word}</span>
            : <button key={word} ref={element => { if (element) bankButtons.current.set(word, element); else bankButtons.current.delete(word); }} type="button" className="word-chip" disabled={complete} onClick={() => placeWord(word)}>{word}</button>)}</div>
          <p className="create-wallet-sr" role="status">{announcement}</p>
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button ref={verifyButton} className="button button-primary" disabled={!complete} onClick={verify}>Verify phrase <Check size={16} /></button></div>
        </>}
        {step === 2 && <form onSubmit={protect}>
          <h2>Set a password</h2>
          <p className="profile-flow-lead">The password encrypts this wallet’s recovery phrase on this device, and you enter it to sign. It is never stored and cannot be reset: without it, only the written-down words open this wallet.</p>
          <div className="create-wallet-fields">
            <label className="field"><span>Wallet name</span><input required maxLength={80} disabled={busy} value={name} onChange={event => setName(event.target.value)} /></label>
            <label className="field"><span>Password</span><input ref={passwordField} type="password" autoComplete="new-password" disabled={busy || sealed !== null} onChange={checkPassword} /><small>{passwordCheck.problem ?? `At least ${MIN_PASSWORD_CHARS} characters.`}</small></label>
            <label className="field"><span>Confirm password</span><input ref={confirmField} type="password" autoComplete="new-password" disabled={busy || sealed !== null} onChange={checkPassword} />{passwordCheck.mismatch && <small>The passwords do not match.</small>}</label>
          </div>
          <label className={`create-wallet-ack${passwordAck ? " selected" : ""}`}><input type="checkbox" checked={passwordAck} disabled={busy || sealed !== null} onChange={event => setPasswordAck(event.target.checked)} /><span>If I forget this password, only the recovery phrase can open this wallet</span></label>
          <p className="profile-flow-note">{sealed
            ? "The recovery phrase is encrypted under your password. Save the wallet to finish."
            : "Kept on this device: the wallet’s name, address and public key, and its recovery phrase encrypted under this password. The password is not kept."}</p>
          {!keystoresPersist() && <p className="profile-flow-note">[preview] The browser preview keeps this keystore only until the page reloads.</p>}
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" type="button" disabled={busy || sealed !== null} onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" type="submit" disabled={busy || !nameReady || (!sealed && !passwordReady)}>{busy ? (sealed ? "Saving…" : "Securing…") : sealed ? "Save wallet" : "Create wallet"} {!busy && <Check size={16} />}</button></div>
        </form>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
