import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Copy, Download, Eraser, Plus, TriangleAlert } from "lucide-react";
import type { ProfileSource } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { OnboardingFrame, ProfileFlowScreen } from "./ProfileScreens";
import { clearClipboard, clipboardClearSeconds, copyWithAutoClear } from "./clipboard";
import { deriveAccount, newPhrase } from "./keys";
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
      <button onClick={onCreate}><span className="option-icon"><Plus size={22} /></span><strong>Create a new wallet</strong><small>A new 24-word recovery phrase that you write down</small><ArrowRight size={17} /></button>
      <button onClick={onImport}><span className="option-icon"><Download size={22} /></span><strong>Import an existing wallet</strong><small>Use a recovery phrase you already have</small><ArrowRight size={17} /></button>
    </div>
    <button className="text-link wallet-welcome-skip" onClick={onSkip}>Skip for now <ArrowRight size={14} /></button>
    <p className="onboarding-fine">Devnet tokens have no value. The wallet never saves a recovery phrase.</p>
  </section></OnboardingFrame>;
}

/**
 * The first wallet of a new profile, created as the wallet page's "Create a wallet" does
 * (WalletFlows.tsx): a new phrase from the SDK, written down and checked, then only the address,
 * its public key and its index are saved. The key is derived from the profile alone, since the
 * profile has not connected yet (network.ts, `offlineProfile`), and released at once: signing
 * asks for the phrase again. The phrase lives only in this component's state.
 */
export function CreateWalletFlow({ theme, backgroundId, backgroundMotion, network, onFinish, onExit }: { theme: "light" | "dark"; backgroundId?: string | null; backgroundMotion?: boolean; network: NetworkSetting; onFinish: (wallet: WalletReference) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState("Main wallet");
  const [acknowledged, setAcknowledged] = useState(false);
  const [source, setSource] = useState<ProfileSource | null>(null);
  const [phrase, setPhrase] = useState("");
  const [challenge, setChallenge] = useState<VerifyChallenge | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState("");
  const [placements, setPlacements] = useState<Placements>({});
  const [announcement, setAnnouncement] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bankButtons = useRef(new Map<string, HTMLButtonElement>());
  const verifyButton = useRef<HTMLButtonElement>(null);
  const focusAfterPlacement = useRef<string | null>(null);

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
  const detailsReady = name.trim().length > 0 && acknowledged && words.length > 0;
  const complete = challenge !== null && placementsComplete(slots, placements);
  const placedWords = new Set(Object.values(placements));

  // Placing or returning a word removes the focused button, so focus moves to where the next action is.
  useEffect(() => {
    const target = focusAfterPlacement.current;
    focusAfterPlacement.current = null;
    if (target === "verify") verifyButton.current?.focus();
    else if (target) bankButtons.current.get(target)?.focus();
  }, [placements]);

  function changeStep(next: number) { if (!busy) { setError(""); setStep(next); } }
  function submitDetails(event: FormEvent) { event.preventDefault(); if (detailsReady) changeStep(1); }
  async function copyPhrase() {
    try {
      await copyWithAutoClear(phrase, cleared => setClipboardStatus(cleared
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
  async function verify() {
    if (busy || !source || !complete) return;
    if (!placementsCorrect(words, slots, placements)) { setError("Some words aren’t in the right place. Tap a placed word to return it to the bank."); return; }
    setBusy(true); setError("");
    try {
      // The first address of the phrase (index 0). Only public fields are kept; the key is wiped.
      const account = deriveAccount(source, phrase, { index: 0 });
      let wallet: WalletReference;
      try {
        wallet = { id: crypto.randomUUID(), name: name.trim(), kind: "phrase", address: account.address, publicKey: account.publicKey, index: 0, createdAt: new Date().toISOString() };
      } finally { account.release(); }
      await onFinish(wallet);
      setPhrase("");
    } catch (reason) { setError(errorText(reason, "Could not save the wallet")); setBusy(false); }
  }

  return <ProfileFlowScreen theme={theme} backgroundId={backgroundId} backgroundMotion={backgroundMotion}>
    <Flow title="Create a new wallet" steps={[
      { id: "wallet", title: "Wallet", summary: name.trim() || "Name your wallet" },
      { id: "phrase", title: "Backup", summary: `${words.length || 24} words` },
      { id: "verify", title: "Verify" }
    ]} current={step} onStep={busy ? undefined : changeStep} onExit={busy ? undefined : onExit}>
      <div className="profile-flow-content" aria-busy={busy || !phrase}>
        {step === 0 && <form onSubmit={submitDetails}>
          <h2>Create wallet</h2>
          <p className="profile-flow-lead">The next step shows a new recovery phrase: 24 words that are the only way to open this wallet. The wallet never saves them; you enter them again when you sign.</p>
          <div className="create-wallet-fields">
            <label className="field"><span>Wallet name</span><input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
          </div>
          <label className={`create-wallet-ack${acknowledged ? " selected" : ""}`}><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /><span>If I lose the recovery phrase, IceRoot cannot recover this wallet</span></label>
          <p className="profile-flow-note">Only the wallet’s name, address and public key are kept on this device.</p>
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" type="button" onClick={onExit}><ArrowLeft size={16} /> Back</button><button className="button button-primary" type="submit" disabled={!detailsReady}>{phrase ? <>Continue <ArrowRight size={16} /></> : error ? "Continue" : "Preparing…"}</button></div>
        </form>}
        {step === 1 && <>
          <h2>Recovery phrase</h2>
          <div className="phrase-card">
            <div className="phrase-card-head"><span className="eyebrow">{words.length} WORDS</span></div>
            <div className="phrase-grid-frame"><ol className="phrase-grid" aria-label="Recovery phrase">{words.map((word, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{word}</span></li>)}</ol></div>
            <div className="phrase-actions"><button className="button button-secondary" onClick={copyPhrase}><Copy size={15} /> Copy to clipboard</button><button className="button button-ghost" onClick={clearPhrase}><Eraser size={15} /> Clear clipboard</button></div>
            <p className="phrase-clipboard-note">Auto-clears ~{clipboardClearSeconds} s after copy, only while the wallet stays open. Clear your clipboard yourself if you paste the phrase elsewhere.</p>
            <p className="phrase-clipboard-status" role="status">{clipboardStatus}</p>
          </div>
          <div className="phrase-warning"><TriangleAlert size={18} aria-hidden="true" /><p>Write these words down on paper, in order, and keep them offline. Don’t screenshot them or save them to a file or the cloud. Anyone with these words controls your funds, and IceRoot cannot recover them.</p></div>
          <div className="profile-flow-actions"><button className="button button-ghost" onClick={() => changeStep(0)}><ArrowLeft size={16} /> Back</button><button className="button button-primary" onClick={() => changeStep(2)}>I’ve written it down <ArrowRight size={16} /></button></div>
        </>}
        {step === 2 && <>
          <h2>Verify recovery phrase</h2>
          <p className="profile-flow-lead">Select the missing words in the correct order. Blurred slots are already filled; tap a placed word to return it to the bank.</p>
          <div className="phrase-grid-frame"><ol className="phrase-grid">{words.map((word, index) => {
            const open = slots.includes(index);
            const placed = placements[index];
            if (!open) return <li key={index} className="verify-filled"><span className="phrase-index">{index + 1}</span><span className="phrase-word verify-blurred" aria-hidden="true">{word}</span><span className="create-wallet-sr">Already filled</span></li>;
            if (placed === undefined) return <li key={index} className="verify-open"><span className="phrase-index">{index + 1}</span><span className="verify-placeholder">Empty</span></li>;
            return <li key={index} className="verify-placed"><button type="button" disabled={busy} onClick={() => returnWord(index)} aria-label={`Word ${index + 1}: ${placed}. Return it to the bank`}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{placed}</span></button></li>;
          })}</ol></div>
          <div className="word-bank" role="group" aria-label="Word bank">{bank.map(word => placedWords.has(word)
            ? <span key={word} className="word-chip is-used" aria-hidden="true">{word}</span>
            : <button key={word} ref={element => { if (element) bankButtons.current.set(word, element); else bankButtons.current.delete(word); }} type="button" className="word-chip" disabled={busy || complete} onClick={() => placeWord(word)}>{word}</button>)}</div>
          <p className="create-wallet-sr" role="status">{announcement}</p>
          {error && <p className="onboarding-error create-wallet-error" role="alert">{error}</p>}
          <div className="profile-flow-actions"><button className="button button-ghost" disabled={busy} onClick={() => changeStep(1)}><ArrowLeft size={16} /> Back</button><button ref={verifyButton} className="button button-primary" disabled={busy || !complete} onClick={verify}>{busy ? "Saving…" : "Verify phrase"} {!busy && <Check size={16} />}</button></div>
        </>}
      </div>
    </Flow>
  </ProfileFlowScreen>;
}
