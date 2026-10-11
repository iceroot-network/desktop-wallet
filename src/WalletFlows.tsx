import { useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Check, KeyRound, ScanEye, Trash2, WalletMinimal, WifiOff } from "lucide-react";
import type { Network } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { errorText } from "./network";
import { newPhrase, openNewWallet, phraseFirstAddress, phraseProblem, releaseWallet, watchAddress } from "./keys";
import { useOnLock } from "./onLock";
import { PhraseCover } from "./PhraseCard";
import { PhraseGuard } from "./phraseGuard";
import { RecoveryPhraseLink } from "./RecoveryPhraseDialog";
import type { AlertRule, Contact, WalletReference } from "./storage";
import "./wallet-flows.css";

export type SetupStep = "choose" | "create" | "watch" | "import";
export type WalletAction =
  | { kind: "setup"; initial: SetupStep }
  | { kind: "contact"; contact?: Contact }
  | { kind: "renameWallet" | "removeWallet"; wallet: WalletReference }
  | { kind: "removeContact"; contact: Contact }
  | { kind: "reset" };
export type WalletChange =
  /**
   * `linked`: wallets above index 0 saved without a first address that the phrase just checked
   * gives: the wallet it was checked against, and any whose address it passed over. Each takes the
   * new wallet's first address (AccountsPage.tsx). `keepSelection`: the wallet in use stays as it
   * is (tracking from the Notifications page); every other add makes the new wallet the one in use.
   */
  | { kind: "addWallet"; wallet: WalletReference; linked?: readonly string[]; keepSelection?: true }
  | { kind: "saveContact"; contact: Contact }
  | { kind: "renameWallet"; id: string; name: string }
  /** A wallet's alert rule, or none with null (alerts.ts). */
  | { kind: "setAlerts"; id: string; alerts: AlertRule | null }
  | { kind: "removeWallet" | "removeContact"; id: string }
  | { kind: "reset" };

/** A wallet action that no case of `save` handles; the type check proves there is none. */
function unhandledAction(_action: never): Error { return new Error("Your changes could not be saved."); }

/** Three distinct word positions (0-based, ascending) the holder confirms after writing the phrase down. */
function confirmPositions(words: number): number[] {
  const picked = new Set<number>();
  const random = new Uint32Array(1);
  while (picked.size < 3) {
    crypto.getRandomValues(random);
    picked.add(random[0] % words);
  }
  return [...picked].sort((a, b) => a - b);
}

/**
 * A new phrase's words in order, as a numbered list named "Recovery phrase". They are not on the
 * page until the cover's button is used (PhraseCover): until then one placeholder per word stands in.
 * Whether they show is this component's own state, so each mount, as "Show the words again" or a
 * new start, comes covered. Once they show, focus moves to their list and `onReveal` is called.
 */
function NewPhraseWords({ words, onReveal }: { words: readonly string[]; onReveal: () => void }) {
  const [revealed, setRevealed] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  // In the commit that shows the words: the button that had focus is gone with the cover.
  useLayoutEffect(() => { if (revealed) list.current?.focus(); }, [revealed]);
  return revealed
    ? <ol ref={list} tabIndex={-1} className="phrase-words" aria-label="Recovery phrase">{words.map((word, at) => <li key={at}><code>{word}</code></li>)}</ol>
    : <PhraseCover onReveal={() => { setRevealed(true); onReveal(); }}><ol className="phrase-words" aria-hidden="true">{Array.from({ length: words.length }, (_, at) => <li key={at}><span className="phrase-placeholder" /></li>)}</ol></PhraseCover>;
}

/**
 * Adding a wallet (create, import or watch), contacts, renames and removals.
 *
 * Create and import derive the key with keys.ts, keep it open for the session, and save only the
 * address, its public key, its index and, above index 0, the phrase's first address: the phrase
 * lives in this component's state until the wallet is saved and is never written anywhere. A new
 * phrase's words reach the page only once their cover's button is used (`NewPhraseWords`), and its
 * words are asked only after that. Every address typed here is checked against the connected network.
 */
export function WalletActionFlow({ action, onSave, onExit, net }: { net: Network | null; action: WalletAction; onSave: (change: WalletChange) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(action.kind === "setup" && action.initial !== "choose" ? 1 : 0);
  const [mode, setMode] = useState<SetupStep>(action.kind === "setup" ? action.initial : "choose");
  const [name, setName] = useState(action.kind === "contact" ? action.contact?.name ?? "" : action.kind === "renameWallet" ? action.wallet.name : "");
  const [address, setAddress] = useState(action.kind === "contact" ? action.contact?.address ?? "" : "");
  const [note, setNote] = useState(action.kind === "contact" ? action.contact?.note ?? "" : "");
  // A new phrase for "create"; the typed phrase for "import". Cleared once the wallet is saved.
  const [phrase, setPhrase] = useState(() => action.kind === "setup" && action.initial === "create" ? newPhrase() : "");
  const [positions, setPositions] = useState(() => confirmPositions(24));
  const [index, setIndex] = useState(0);
  const [backedUp, setBackedUp] = useState(false);
  // Whether a new phrase's words were shown since they last came covered; "I’ve written it down"
  // waits for it. Each mount of `NewPhraseWords` starts covered, so this is reset wherever one starts.
  const [phraseShown, setPhraseShown] = useState(false);
  const [answers, setAnswers] = useState(["", "", ""]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isSetup = action.kind === "setup";
  const isContact = action.kind === "contact";
  const isRename = action.kind === "renameWallet";
  const destructive = !isSetup && !isContact && !isRename;
  const finalStep = isSetup ? 2 : 1;
  const completed = step === finalStep;
  // Creating or importing holds a recovery phrase until the wallet is saved: the inactivity lock
  // closes the flow, which drops it (onLock.ts).
  useOnLock(isSetup && !completed && (mode === "create" || mode === "import") ? "close" : null);
  const title = isSetup ? "Add a wallet" : isContact ? (action.contact ? "Edit contact" : "Add contact") : isRename ? "Rename wallet" : action.kind === "removeWallet" ? "Remove wallet" : action.kind === "removeContact" ? "Remove contact" : "Clear local data";
  const selectedName = action.kind === "removeWallet" ? action.wallet.name : action.kind === "removeContact" ? action.contact.name : "All profiles";
  const resultTitle = isSetup ? (mode === "watch" ? "Address saved." : "Wallet ready.") : isContact ? "Contact saved." : isRename ? "Wallet renamed." : action.kind === "removeWallet" ? "Wallet removed." : "Contact removed.";
  const steps = isSetup ? [
    { id: "type", title: "Wallet type", summary: mode === "create" ? "Create a wallet" : mode === "watch" ? "Track an address" : mode === "import" ? "Import a wallet" : "Choose how to begin" },
    { id: "details", title: "Details", summary: name || "Name your wallet" },
    { id: "ready", title: "Ready", summary: "Saved on this device" }
  ] : [{ id: "details", title: destructive ? "Review" : "Details", summary: destructive ? selectedName : name || "Make it yours" }, { id: "result", title: "Result", summary: destructive ? "Removal status" : "Save status" }];

  function begin(next: SetupStep) {
    setPhrase(next === "create" ? newPhrase() : "");
    setPositions(confirmPositions(24));
    setBackedUp(false); setPhraseShown(false); setAnswers(["", "", ""]); setIndex(0); setError("");
    setMode(next); setStep(1);
  }

  /** The wallet to add: its key is opened for the session, and only public fields are returned. */
  function newWallet(connected: Network, id: string): WalletReference {
    const base = { id, name: name.trim(), createdAt: new Date().toISOString() };
    if (mode === "watch") return { ...base, kind: "watch", address: watchAddress(connected, address) };
    if (mode === "create") {
      const words = phrase.split(" ");
      if (!backedUp || !positions.every((position, at) => answers[at].trim().toLowerCase() === words[position])) {
        throw new Error("Enter the requested words of your recovery phrase to confirm you wrote it down.");
      }
    }
    // The first open of a new wallet: its address is saved now, and every later open checks
    // against it (keys.ts, `openWallet`). The public key lets drafts be built with no key open.
    // Above index 0 the phrase's first address is kept too, computed from the phrase, so wallets of
    // one phrase are known as such (storage.ts, `firstAddress`).
    const firstAddress = index > 0 ? phraseFirstAddress(connected, phrase) : undefined;
    const account = openNewWallet(connected, id, phrase, { index });
    return { ...base, kind: "phrase", address: account.address, publicKey: account.publicKey, index, ...(firstAddress ? { firstAddress } : {}) };
  }

  async function save(event?: FormEvent) {
    event?.preventDefault(); if (busy || completed) return;
    let change: WalletChange;
    let openedId: string | undefined;
    setError("");
    try {
      if ((isContact || isSetup) && !net) throw new Error("Connect to the network first.");
      // One case per action kind: clearing all data runs only for the reset action itself, and a
      // kind added later without a case here fails the type check at `unhandledAction` and saves
      // nothing.
      switch (action.kind) {
        case "setup": {
          if (!name.trim() || mode === "choose") return;
          const id = crypto.randomUUID();
          if (mode !== "watch") openedId = id;
          change = { kind: "addWallet", wallet: newWallet(net!, id) };
          break;
        }
        case "contact":
          if (!name.trim()) return;
          change = { kind: "saveContact", contact: { id: action.contact?.id ?? crypto.randomUUID(), name: name.trim(), address: watchAddress(net!, address), note: note.trim() } };
          break;
        case "renameWallet":
          if (!name.trim()) return;
          change = { kind: "renameWallet", id: action.wallet.id, name: name.trim() };
          break;
        case "removeWallet": change = { kind: "removeWallet", id: action.wallet.id }; break;
        case "removeContact": change = { kind: "removeContact", id: action.contact.id }; break;
        case "reset": change = { kind: "reset" }; break;
        default: throw unhandledAction(action);
      }
      setBusy(true);
      await onSave(change);
      setPhrase(""); setAnswers(["", "", ""]); setStep(finalStep);
    } catch (reason) {
      // A wallet that was not saved keeps no open key.
      if (openedId) releaseWallet(openedId);
      setError(errorText(reason, "Your changes could not be saved"));
    } finally { setBusy(false); }
  }

  const importProblem = mode === "import" && phrase.trim() ? phraseProblem(phrase) : null;
  const removalNote = action.kind === "removeWallet"
    ? action.wallet.kind === "phrase" ? "Its name and address are removed from this profile and its key is released. The funds stay on the network; only its recovery phrase can open it again." : "The wallet's name and address are removed from this profile."
    : "This contact and its address note will be removed from this profile.";
  return <Flow title={title} steps={steps} current={step} onStep={busy || completed ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit} outcome={completed ? "success" : undefined}>
    {completed ? <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>{resultTitle}</h3><p>{destructive ? `${selectedName} was removed from this profile.` : isSetup ? (mode === "watch" ? "The address is saved. It can be read, never signed for." : "The wallet is open for this session. Next time, enter its recovery phrase when you sign.") : "Your changes are saved on this device."}</p><div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div> : isSetup && step === 0 ? <div className="setup-options flow-options">
      {!net && <p className="flow-note setup-offline" role="status"><WifiOff size={15} /> Connect to the network to add a wallet. Its address is made for the network it is saved on.</p>}
      <button disabled={!net} onClick={() => begin("create")}><span className="option-icon"><WalletMinimal size={21} /></span><strong>Create a wallet</strong><small>Write down a new recovery phrase</small><ArrowRight size={17} /></button>
      <button disabled={!net} onClick={() => begin("watch")}><span className="option-icon"><ScanEye size={21} /></span><strong>Track an address</strong><small>Read an address without its key</small><ArrowRight size={17} /></button>
      <button disabled={!net} onClick={() => begin("import")}><span className="option-icon"><KeyRound size={21} /></span><strong>Import a wallet</strong><small>Use your recovery phrase</small><ArrowRight size={17} /></button>
    </div> : destructive ? <div className="flow-form"><span className="flow-symbol danger-text"><Trash2 size={24} /></span><h3 className="flow-question">{action.kind === "reset" ? "Clear every profile on this device?" : `Remove ${selectedName}?`}</h3><p className="flow-intro">{action.kind === "reset" ? "This removes all profiles, wallet references, contacts, preferences and stored keystores, and releases every open key. Only their recovery phrases open those wallets again. Export a copy in Settings first if you need one." : removalNote}</p>{error && <p className="flow-error" role="alert">{error}</p>}<div className="flow-actions"><button className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button className="button button-danger" disabled={busy} onClick={() => save()}>{busy ? "Removing…" : title}</button></div></div> : <form className="flow-form" onSubmit={save}>
      <p className="flow-intro">{isSetup ? (mode === "watch" ? "Keep an address in your profile to follow its balance and history." : "Give your wallet a name.") : isContact ? "Keep a name and address close." : "Choose a name you’ll recognize."}</p>
      <label className="field"><span>{isContact ? "Name" : "Wallet name"}</span><input required maxLength={80} value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder={isContact ? "Contact name" : "e.g. Northern account"} /></label>
      {(isContact || (isSetup && mode === "watch")) && <label className="field"><span>Address</span><input className="mono-input" required maxLength={200} value={address} disabled={busy} onChange={event => setAddress(event.target.value)} placeholder="Paste an address" autoComplete="off" spellCheck={false} /><small>Checked against the connected network before it is saved.</small></label>}
      {isContact && <label className="field"><span>Note <em>optional</em></span><textarea maxLength={400} rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} placeholder="A reminder for yourself" /></label>}
      {isSetup && mode === "create" && (!backedUp
        ? <><PhraseGuard /><h3 className="flow-question">Save your recovery phrase</h3><p className="flow-intro">This is your wallet's <RecoveryPhraseLink variant="session" />. Write it down in the correct order and keep it in a secure place. Keep no digital copy: no screenshots, photos, files or copy and paste. Anyone who has your recovery phrase can access your wallet. Never share it with anyone. IceRoot cannot recover it. This wallet does not keep it, so you enter it again to sign after this session.</p><NewPhraseWords words={phrase.split(" ")} onReveal={() => setPhraseShown(true)} /><button type="button" className="button button-secondary" disabled={!phraseShown} onClick={() => setBackedUp(true)}>I’ve written it down</button></>
        : <>{positions.map((position, at) => <label className="field" key={position}><span>Word {position + 1}</span><input autoComplete="off" autoCapitalize="off" spellCheck={false} value={answers[at]} disabled={busy} onChange={event => setAnswers(answers.map((value, other) => at === other ? event.target.value : value))} /></label>)}<button type="button" className="text-link" onClick={() => { setPhraseShown(false); setBackedUp(false); }}>Show the words again</button></>)}
      {isSetup && mode === "import" && <label className="field"><span>Recovery phrase</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} disabled={busy} onChange={event => setPhrase(event.target.value)} /><small>{importProblem ?? "18, 21 or 24 words. Held for this session only, never saved."}</small></label>}
      {isSetup && mode === "import" && <label className="field"><span>Address index</span><input type="number" min={0} step={1} value={index} disabled={busy} onChange={event => setIndex(Math.max(0, Math.floor(Number(event.target.value) || 0)))} /><small>0 for the phrase's first address, 1 for the next one.</small></label>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={() => isSetup ? setStep(0) : onExit()}>{isSetup ? "Back" : "Cancel"}</button><button type="submit" className="button button-primary" disabled={busy || !name.trim() || (mode === "create" && isSetup && !backedUp)}>{busy ? "Saving…" : isContact ? "Save contact" : isRename ? "Save name" : mode === "watch" ? "Save address" : "Save wallet"}<ArrowRight size={16} /></button></div>
    </form>}
  </Flow>;
}
