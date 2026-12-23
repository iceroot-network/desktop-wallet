import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { Flow } from "./Flow";
import { lockCount, subscribeLocks } from "./keys";
import { afterPaint } from "./afterPaint";
import { PqError, pqErrorText } from "./pqKeys";
import { revealPhraseWithVault } from "./profileVault";
import { useOnLock } from "./onLock";
import { PhraseCard } from "./PhraseCard";
import { RecoveryPhraseGuidance } from "./RecoveryPhraseDialog";
import type { WalletReference } from "./storage";
import "./wallet-flows.css";

const LOCKED_BEFORE = "The profile locked before the password was checked. Unlock it and try again.";

/** Whether this window is hidden or out of focus now, as far as the page has been told. */
function unattended(): boolean {
  return document.visibilityState === "hidden" || !document.hasFocus();
}

/**
 * Saved wallets require the profile password, a matching address and any previous wallet password.
 * An unused keystore has its own password and no saved address to compare.
 * Passwords live only in uncontrolled refs and are wiped on every submit. Words are dropped
 * immediately on Back, exit, unmount, lock, blur, visibility hide, or print.
 */
export function ShowPhraseFlow({
  profileId,
  wallet,
  revealOrphan,
  onExit,
}: {
  profileId: string;
  wallet: Pick<WalletReference, "id" | "name"> & Partial<Pick<WalletReference, "index" | "address">>;
  revealOrphan?: (password: string) => Promise<readonly string[]>;
  onExit: () => void;
}) {
  const passwordName = revealOrphan ? "the keystore password" : "your profile password";
  const lockedBefore = revealOrphan ? "The wallet locked before the keystore opened. Try again." : LOCKED_BEFORE;
  const [step, setStep] = useState(0);
  const [words, setWords] = useState<readonly string[] | null>(null);
  const [legacyPasswordNeeded, setLegacyPasswordNeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [returning, setReturning] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  const legacyPasswordField = useRef<HTMLInputElement>(null);
  const stepButton = useRef<HTMLButtonElement>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const focusLost = useRef(false);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useOnLock("close");
  useLayoutEffect(() => subscribeLocks(() => { flushSync(() => setWords(null)); }), []);
  useLayoutEffect(() => {
    const lose = () => { focusLost.current = true; flushSync(() => setWords(null)); };
    const hidden = () => { if (document.visibilityState === "hidden") lose(); };
    window.addEventListener("blur", lose);
    window.addEventListener("beforeprint", lose);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", lose);
      window.removeEventListener("beforeprint", lose);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  useEffect(() => {
    if (step !== 1 || words || returning) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || !focused.isConnected) stepButton.current?.focus();
  }, [step, words, returning]);

  async function show(event: FormEvent) {
    event.preventDefault();
    if (working.current) return;
    working.current = true;
    const password = passwordField.current?.value ?? "";
    const legacyPassword = legacyPasswordNeeded ? (legacyPasswordField.current?.value ?? "") : undefined;
    if (passwordField.current) passwordField.current.value = "";
    if (legacyPasswordField.current) legacyPasswordField.current.value = "";
    const locksBefore = lockCount();
    focusLost.current = false;
    setBusy(true);
    setError("");
    try {
      if (!password) throw new Error(`Enter ${passwordName}.`);
      if (legacyPasswordNeeded && !legacyPassword) {
        throw new Error(`Enter the previous password of ${wallet.name}.`);
      }
      await afterPaint();
      if (!mounted.current) return;
      if (lockCount() !== locksBefore) throw new Error(lockedBefore);
      let opened: readonly string[];
      if (revealOrphan) {
        opened = await revealOrphan(password);
      } else {
        if (wallet.address === undefined) throw new Error("This wallet has no saved address, so its recovery phrase cannot be checked against it.");
        const place = { index: wallet.index ?? 0, address: wallet.address };
        opened = await revealPhraseWithVault(profileId, wallet.id, password, place, legacyPassword);
      }
      if (!mounted.current) return;
      if (lockCount() !== locksBefore) throw new Error(lockedBefore);
      setLegacyPasswordNeeded(false);
      setWords(focusLost.current || unattended() ? null : opened);
      setStep(1);
    } catch (reason) {
      if (mounted.current) {
        if (!revealOrphan && reason instanceof PqError && reason.code === "LegacyWalletPasswordRequired") {
          setLegacyPasswordNeeded(true);
        }
        setError(pqErrorText(reason, "Could not show the recovery phrase"));
      }
    } finally {
      if (passwordField.current) passwordField.current.value = "";
      if (legacyPasswordField.current) legacyPasswordField.current.value = "";
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function back() {
    flushSync(() => { setWords(null); setReturning(true); });
    setError(""); setStep(0); setReturning(false);
  }

  return <Flow title={`Recovery phrase of ${wallet.name}`} steps={[{ id: "password", title: "Password" }, { id: "phrase", title: "Recovery phrase" }]} current={step}
    onStep={busy ? undefined : next => { if (next === 0) back(); }} onExit={busy ? undefined : onExit} exitLabel={step === 1 ? "Close" : "Cancel"}>
    {step === 0 ? <form className="flow-form" onSubmit={show}>
      <p className="flow-intro">{revealOrphan ? "Enter the password used to save this keystore." : `Re-enter your profile password to show the recovery phrase of ${wallet.name}.`} Check that no one can see your screen and that it is not shared or recorded.</p>
      <label className="field">
        <span>{revealOrphan ? "Keystore password" : "Profile password"}</span>
        <input ref={passwordField} type="password" autoComplete="off" disabled={busy} />
        <small>Shows the words on this screen only. The field is emptied as soon as you submit, and the password is never stored.</small>
      </label>
      {legacyPasswordNeeded && (
        <label className="field">
          <span>Previous password of {wallet.name}</span>
          <input ref={legacyPasswordField} type="password" autoComplete="off" disabled={busy} />
          <small>This wallet still uses its previous per-wallet password.</small>
        </label>
      )}
      {busy && <p className="flow-note" role="status">Verifying password…</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button type="submit" className="button button-primary" disabled={busy}>Show recovery phrase <ArrowRight size={16} /></button></div>
    </form> : returning ? null : <div className="flow-form">
      {words ? <>
        <RecoveryPhraseGuidance className="flow-intro" />
        {revealOrphan && <p className="flow-note">These words come from the keystore alone. There is no saved address to check them against. Compare the words with your written copy.</p>}
        <PhraseCard words={words} />
        <p className="flow-note">The words hide when you go back, when the profile locks, when you switch to another window or when printing starts. Showing them again asks for {passwordName}.</p>
      </> : <p className="flow-note" role="status">Hidden because this window lost focus or was hidden, printing started, or the profile locked. Enter {passwordName} to show the words again.</p>}
      <div className="flow-actions"><button ref={stepButton} type="button" className="button button-ghost" onClick={back}><ArrowLeft size={16} /> {words ? "Back" : "Enter the password again"}</button><button type="button" className="button button-primary" onClick={onExit}>Done <Check size={16} /></button></div>
    </div>}
  </Flow>;
}
