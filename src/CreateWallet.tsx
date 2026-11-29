import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, KeyRound, WalletMinimal } from "lucide-react";
import type { ProfileSource } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { OnboardingFrame, ProfileFlowScreen } from "./ProfileScreens";
import { lockCount, MIN_PASSWORD_CHARS, newPhrase, passwordProblem, sealNewWallet } from "./keys";
import { keystoresPersist } from "./keystores";
import { afterPaint } from "./afterPaint";
import { errorText, offlineProfile, type NetworkSetting } from "./network";
import { pqSigningEnabled } from "./signing";
import { newPhrase as newPqPhrase, pqErrorText, pqProfileJson, sealWallet } from "./pqKeys";
import { placementsComplete, placementsCorrect, verifyChallenge } from "./phraseCheck";
import type { Placements, VerifyChallenge } from "./phraseCheck";
import { RecoveryPhraseLink } from "./RecoveryPhraseDialog";
import { PhraseCard } from "./PhraseCard";
import { PhraseGuard } from "./phraseGuard";
import type { WalletReference } from "./storage";
import "./create-wallet.css";

/** After a new profile is created: create its first wallet, import one, or skip. */
export function WalletWelcome({ theme, banner, name, notice, onCreate, onImport, onSkip }: { theme: "light" | "dark"; banner?: ReactNode; name: string; notice?: string; onCreate: () => void; onImport: () => void; onSkip: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <OnboardingFrame theme={theme} banner={banner}><section className="onboarding-card wallet-welcome">
    <h1 ref={heading} tabIndex={-1}>Welcome to IceRoot, <span className="wallet-welcome-name">{name}</span></h1>
    <p className="onboarding-lead">Add a wallet to this profile.</p>
    {notice && <p className="onboarding-note" role="status">{notice}</p>}
    <div className="setup-options wallet-welcome-options">
      <button onClick={onCreate}><span className="option-icon"><WalletMinimal size={21} /></span><strong>Create a new wallet</strong><small>A new 24-word recovery phrase that you write down, then a password</small><ArrowRight size={17} /></button>
      <button onClick={onImport}><span className="option-icon"><KeyRound size={21} /></span><strong>Import an existing wallet</strong><small>Use a recovery phrase you already have</small><ArrowRight size={17} /></button>
    </div>
    <button className="text-link wallet-welcome-skip" onClick={onSkip}>Skip for now, I'll add a wallet later <ArrowRight size={14} /></button>
  </section></OnboardingFrame>;
}

/**
 * The first wallet of a new profile: a new phrase from the SDK, written down (Backup), checked
 * (Verify), then sealed under a password (Password) as an SDK keystore (keys.ts, `sealNewWallet`),
 * which is opened once more to the phrase's own address before anything is written. The key is
 * derived from the profile alone, since the profile has not connected yet (network.ts,
 * `offlineProfile`). The phrase lives only in this component's state, from mount until it is
 * sealed; Backup puts its words on the page only once the card's button is used, each time the
 * step opens (PhraseCard.tsx), and Verify opens only after that. The password lives only in its two
 * inputs, read once at submit.
 * `onFinish` gets the public fields and the keystore text.
 */
export function CreateWalletFlow({ theme, banner, backgroundId, backgroundMotion, network, onFinish, onExit }: { theme: "light" | "dark"; banner?: ReactNode; backgroundId?: string | null; backgroundMotion?: boolean; network: NetworkSetting; onFinish: (wallet: WalletReference, keystore: string) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState("Main wallet");
  const [source, setSource] = useState<ProfileSource | null>(null);
  const [phrase, setPhrase] = useState("");
  // Whether Backup's card has shown its words since the step opened; "I’ve written it down" waits for it.
  const [phraseShown, setPhraseShown] = useState(false);
  const [challenge, setChallenge] = useState<VerifyChallenge | null>(null);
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
    // With post-quantum keys the phrase is made by the native plugin and sealed there; the page holds
    // its words only to show them (pqKeys.ts). The profile is built from the setting, with no node.
    if (pqSigningEnabled()) {
      Promise.all([newPqPhrase(), newPqPhrase()]).then(([fresh, decoy]) => {
        if (cancelled) return;
        setPhrase(fresh); setChallenge(verifyChallenge(fresh.split(" "), decoy.split(" ")));
      }, reason => { if (!cancelled) setError(pqErrorText(reason, "Could not prepare a recovery phrase")); });
      return () => { cancelled = true; };
    }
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
    // Leaving Backup unmounts its card, which comes back covered, so its words count as unseen again.
    if (step === 0 && next !== 0) setPhraseShown(false);
    setError(""); setStep(next);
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
    if (busy || (!source && !pqSigningEnabled()) || !checked || !nameReady || (!sealed && !passwordReady)) return;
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
        result = { id: crypto.randomUUID(), ...(pqSigningEnabled() ? await sealWallet(pqProfileJson(network), phrase, password) : sealNewWallet(source!, phrase, password)) };
      }
      catch (reason) { setError(pqSigningEnabled() ? pqErrorText(reason, "Could not protect the wallet") : errorText(reason, "Could not protect the wallet")); setBusy(false); return; }
      finally { clearPasswordFields(); }
      // Sealed and opened again: the phrase, its check and the placed words are no longer needed.
      setSealed(result); setPhrase(""); setChallenge(null); setPlacements({}); setAnnouncement("");
    }
    try {
      await onFinish({ id: result.id, name: name.trim(), kind: "phrase", address: result.address, publicKey: result.publicKey, index: 0, createdAt: new Date().toISOString() }, result.keystore);
    } catch (reason) { setError(errorText(reason, "Could not save the wallet")); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion} banner={banner}>
    <Flow title="Create a new wallet" steps={[
      { id: "phrase", title: "Backup", summary: `${words.length || 24} words` },
      { id: "verify", title: "Verify", summary: checked ? "Checked" : undefined },
      { id: "password", title: "Password" }
    ]} current={step} onStep={busy || sealed ? undefined : changeStep} onExit={busy ? undefined : onExit}>
      <div className="profile-flow-content" aria-busy={busy || (!phrase && !sealed)}>
        {step === 0 && <>
          <h2>Save your recovery phrase</h2>
          <p className="profile-flow-lead">This is your wallet's <RecoveryPhraseLink variant="keystore" />. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it.</p>
          <PhraseCard words={words} size={words.length || 24} pending={!error && <p className="profile-flow-note" role="status">Preparing a new recovery phrase…</p>} onReveal={() => setPhraseShown(true)} />
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={onExit}><ArrowLeft size={16} /> Back</button><button className="button button-primary" disabled={!phraseReady || !phraseShown} onClick={() => changeStep(1)}>I’ve written it down <ArrowRight size={16} /></button></div>
        </>}
        {step === 1 && <>
          <PhraseGuard />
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
