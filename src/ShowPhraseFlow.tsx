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
import { RecoveryPhraseLink } from "./RecoveryPhraseDialog";
import type { WalletReference } from "./storage";
import "./wallet-flows.css";

const LOCKED_BEFORE = "The profile locked before the password was checked. Unlock it and try again.";

/** Whether this window is hidden or out of focus now, as far as the page has been told. */
function unattended(): boolean {
  return document.visibilityState === "hidden" || !document.hasFocus();
}

/**
 * The recovery phrase of a wallet, always gated behind re-entering the profile password
 * (`revealPhraseWithVault`). If the wallet still uses a pre-migration per-wallet password, asks for
 * that previous password alongside the profile password.
 * Passwords live only in uncontrolled refs and are wiped on every submit. Words are dropped
 * immediately on Back, exit, unmount, lock, blur, visibility hide, or print.
 */
export function ShowPhraseFlow({
  profileId,
  wallet,
  onExit,
}: {
  profileId: string;
  wallet: Pick<WalletReference, "id" | "name"> & Partial<Pick<WalletReference, "index" | "address">>;
  onExit: () => void;
}) {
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
      if (!password) throw new Error("Enter your profile password.");
      if (legacyPasswordNeeded && !legacyPassword) {
        throw new Error(`Enter the previous password of ${wallet.name}.`);
      }
      await afterPaint();
      if (!mounted.current) return;
      if (lockCount() !== locksBefore) throw new Error(LOCKED_BEFORE);
      const place = wallet.address === undefined ? undefined : { index: wallet.index ?? 0, address: wallet.address };
      if (place === undefined) throw new Error("This wallet has no saved address, so its recovery phrase cannot be checked against it.");
      const opened = await revealPhraseWithVault(profileId, wallet.id, password, place, legacyPassword);
      if (!mounted.current) return;
      if (lockCount() !== locksBefore) throw new Error(LOCKED_BEFORE);
      setLegacyPasswordNeeded(false);
      setWords(focusLost.current || unattended() ? null : opened);
      setStep(1);
    } catch (reason) {
      if (mounted.current) {
        if (reason instanceof PqError && reason.code === "LegacyWalletPasswordRequired") {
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
      <p className="flow-intro">Re-enter your profile password to show the recovery phrase of {wallet.name}. Check that no one can see your screen and that it is not shared or recorded.</p>
      <label className="field">
        <span>Profile password</span>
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
        <p className="flow-intro">This is your wallet's <RecoveryPhraseLink variant="keystore" />. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it.</p>
        <PhraseCard words={words} />
        <p className="flow-note">The words hide when you go back, when the profile locks, when you switch to another window or when printing starts. Showing them again asks for your profile password.</p>
      </> : <p className="flow-note" role="status">Hidden because this window lost focus or was hidden, printing started, or the profile locked. Enter your profile password to show the words again.</p>}
      <div className="flow-actions"><button ref={stepButton} type="button" className="button button-ghost" onClick={back}><ArrowLeft size={16} /> {words ? "Back" : "Enter the password again"}</button><button type="button" className="button button-primary" onClick={onExit}>Done <Check size={16} /></button></div>
    </div>}
  </Flow>;
}
