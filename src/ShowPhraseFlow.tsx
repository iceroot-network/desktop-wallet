import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { Flow } from "./Flow";
import { keystorePhrase, lockCount, subscribeLocks } from "./keys";
import { loadKeystore } from "./keystores";
import { afterPaint } from "./afterPaint";
import { errorText, offlineProfile, type NetworkSetting } from "./network";
import { pqSigningEnabled } from "./signing";
import { pqErrorText, showPhrase } from "./pqKeys";
import { useOnLock } from "./onLock";
import { PhraseCard } from "./PhraseCard";
import { RecoveryPhraseLink } from "./RecoveryPhraseDialog";
import type { WalletReference } from "./storage";
import "./wallet-flows.css";

const NO_KEYSTORE = "No encrypted copy of this wallet's recovery phrase is kept on this device. Use the words you wrote down.";
const LOCKED_BEFORE = "The wallets locked before the password was checked. Enter it again to show the words.";
const UNREADABLE = "Its recovery phrase cannot be shown here. Use the words you wrote down.";

/** Whether this window is hidden or out of focus now, as far as the page has been told. */
function unattended(): boolean {
  return document.visibilityState === "hidden" || !document.hasFocus();
}

/**
 * The recovery phrase of a wallet that keeps it in a keystore (keystores.ts), shown again behind its
 * password: Password, then Recovery phrase. The keystore text is read once when the flow opens, as
 * the signing flow reads it (TransactionFlow.tsx). The password is read once at submit and the field
 * cleared at once; React state never holds it. It is asked every time: an open key gives no way to
 * the phrase, and showing the words opens no key (keys.ts, `keystorePhrase`). The words live in this
 * component's state only; the card puts them on the page only once its button is used, and offers
 * them for no copy (PhraseCard.tsx). Covered or shown, they are dropped on Back, exit and
 * unmount, on any lock (keys.ts, `subscribeLocks`), and when the window loses focus, is hidden or
 * prints. Those listeners live as long as the flow, so a focus change that waited behind the key
 * derivation is still heard; a submit after which focus was lost shows the hidden state. The
 * inactivity lock closes the flow (onLock.ts, "close"). Nothing here is written anywhere.
 */
export function ShowPhraseFlow({ profileId, wallet, network, onExit }: { profileId: string; wallet: Pick<WalletReference, "id" | "name"> & Partial<Pick<WalletReference, "index" | "address">>; network: NetworkSetting; onExit: () => void }) {
  const [step, setStep] = useState(0);
  // The keystore text: undefined while it is read, null when there is none or it cannot be read.
  const [keystore, setKeystore] = useState<string | null | undefined>(undefined);
  const [readError, setReadError] = useState("");
  const [words, setWords] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // True only inside Back's first render: the Recovery phrase step renders nothing, so the step that
  // folds away keeps neither the words nor the hidden state, which tells of a trigger that did not run.
  const [returning, setReturning] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  // The Recovery phrase step's first button: Back, or "Enter the password again" once the words hid.
  const stepButton = useRef<HTMLButtonElement>(null);
  // Set at once, not at the next render as `busy` is: a second submit starts no second key derivation.
  const working = useRef(false);
  // True from the first effect until unmount: a step that waited while the flow closed stops.
  const mounted = useRef(false);
  // Set by a blur, a hidden window or a print; cleared when a submit starts.
  const focusLost = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useOnLock("close");
  // On from the commit that mounts the flow, as onLock.ts sets its request. The words leave the DOM
  // before `lockAll` returns. Where a lock runs inside App's own effects (App.tsx), React cannot
  // flush there: it warns in development and renders this hide at the end of the same effect flush,
  // before anything is painted.
  useLayoutEffect(() => subscribeLocks(() => { flushSync(() => setWords(null)); }), []);
  // `blur` on the window itself, not captured: a field that loses focus inside the page is not one.
  // These run only from the window's and the document's own events, outside any render or commit,
  // so `flushSync` takes the words out of the DOM before the listener returns; without it, an
  // update from `beforeprint` or `visibilitychange` renders at default priority in a later task.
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
  // A hide in place can take the focused element away with the words: the intro's link, or the
  // dialog it opened. Focus then moves to the step's button instead of falling back to the page. A
  // passive effect, so it runs after the dialog's own cleanup has taken `inert` off the page.
  useEffect(() => {
    if (step !== 1 || words || returning) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || !focused.isConnected) stepButton.current?.focus();
  }, [step, words, returning]);
  useEffect(() => {
    let cancelled = false;
    loadKeystore(profileId, wallet.id).then(
      text => { if (!cancelled) setKeystore(text); },
      reason => { if (!cancelled) { setKeystore(null); setReadError(errorText(reason, "The wallet's keystore could not be read")); } });
    return () => { cancelled = true; };
  }, [profileId, wallet.id]);

  async function show(event: FormEvent) {
    // First: the CSP's form-action 'none' refuses a real submission (tauri.conf.json).
    event.preventDefault();
    if (working.current || typeof keystore !== "string") return;
    working.current = true;
    const password = passwordField.current?.value ?? "";
    if (passwordField.current) passwordField.current.value = "";
    const locksBefore = lockCount();
    focusLost.current = false;
    setBusy(true); setError("");
    try {
      const pq = pqSigningEnabled();
      const source = pq ? null : await offlineProfile(network);
      // The key derivation blocks this thread for about a second (natively, with post-quantum keys, it
      // does not): the status is painted first.
      await afterPaint();
      if (!mounted.current) return;
      // A hidden window can hold the paint past the inactivity lock: nothing shows after a lock.
      if (lockCount() !== locksBefore) throw new Error(LOCKED_BEFORE);
      const place = wallet.address === undefined ? undefined : { index: wallet.index ?? 0, address: wallet.address };
      if (pq && place === undefined) throw new Error("This wallet has no saved address, so its recovery phrase cannot be checked against it.");
      const opened = pq ? await showPhrase(profileId, keystore, password, place!) : keystorePhrase(source!, keystore, password, place);
      // The native answer took time too: a lock meanwhile shows nothing.
      if (!mounted.current) return;
      if (lockCount() !== locksBefore) throw new Error(LOCKED_BEFORE);
      // Hidden instead when focus was lost meanwhile, heard (`focusLost`) or not heard yet (`unattended`).
      setWords(focusLost.current || unattended() ? null : opened);
      setStep(1);
    } catch (reason) {
      if (mounted.current) setError(pqSigningEnabled() ? pqErrorText(reason, "Could not show the recovery phrase") : errorText(reason, "Could not show the recovery phrase"));
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  /**
   * Back to the password. The words and the rest of the Recovery phrase step leave the page first,
   * so the step that folds away shows none of them (Flow.tsx, `PaneContent`).
   */
  function back() {
    flushSync(() => { setWords(null); setReturning(true); });
    setError(""); setStep(0); setReturning(false);
  }

  return <Flow title={`Recovery phrase of ${wallet.name}`} steps={[{ id: "password", title: "Password" }, { id: "phrase", title: "Recovery phrase" }]} current={step}
    onStep={busy ? undefined : next => { if (next === 0) back(); }} onExit={busy ? undefined : onExit} exitLabel={step === 1 ? "Close" : "Cancel"}>
    {step === 0 ? <form className="flow-form" onSubmit={show}>
      {keystore === undefined && <p className="flow-note" role="status">Looking for the wallet’s keystore…</p>}
      {keystore === null && <p className="flow-error" role="alert">{readError ? `${readError} ${UNREADABLE}` : NO_KEYSTORE}</p>}
      {typeof keystore === "string" && <>
        <p className="flow-intro">Enter the password of {wallet.name} to show its recovery phrase. Check that no one can see your screen and that it is not shared or recorded.</p>
        <label className="field"><span>Password of {wallet.name}</span><input ref={passwordField} type="password" autoComplete="off" disabled={busy} /><small>Shows the words on this screen only. The wallet's key is not opened. The field is emptied as soon as you submit, and the password is never stored.</small></label>
      </>}
      {busy && <p className="flow-note" role="status">Opening the keystore…</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button>{typeof keystore === "string" && <button type="submit" className="button button-primary" disabled={busy}>Show recovery phrase <ArrowRight size={16} /></button>}</div>
    </form> : returning ? null : <div className="flow-form">
      {words ? <>
        <p className="flow-intro">This is your wallet's <RecoveryPhraseLink variant="keystore" />. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it.</p>
        {wallet.address === undefined && <p className="flow-note">This keystore is not matched to a saved wallet; check the address after you import the words.</p>}
        <PhraseCard words={words} />
        <p className="flow-note">The words hide when you go back, when the wallets lock, when you switch to another window or when printing starts. Showing them again asks for the password.</p>
      </> : <p className="flow-note" role="status">Hidden because this window lost focus or was hidden, printing started, or the wallets locked. Enter the password to show the words again.</p>}
      <div className="flow-actions"><button ref={stepButton} type="button" className="button button-ghost" onClick={back}><ArrowLeft size={16} /> {words ? "Back" : "Enter the password again"}</button><button type="button" className="button button-primary" onClick={onExit}>Done <Check size={16} /></button></div>
    </div>}
  </Flow>;
}
