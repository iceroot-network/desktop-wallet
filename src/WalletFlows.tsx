import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, Check, KeyRound, ScanEye, Trash2, WalletMinimal, WifiOff } from "lucide-react";
import type { Network } from "./chainTypes";
import { EditableIcon } from "./WalletIcon";
import { Flow } from "./Flow";
import { afterPaint } from "./afterPaint";
import { errorText } from "./network";
import { pqErrorText } from "./pqKeys";
import { watchAddress } from "./keys";
import { useSavedAddress } from "./recipientNames";
import { localDisplayNames, localNameInput, type AlertRule, type Contact, type WalletReference } from "./storage";
import "./wallet-flows.css";

export type SetupStep = "choose" | "create" | "watch" | "import";
export type WalletAction =
  | { kind: "setup"; initial: SetupStep }
  | { kind: "contact"; contact?: Contact }
  | { kind: "renameWallet"; wallet: WalletReference }
  | { kind: "removeContact"; contact: Contact; reviewed: readonly Contact[] }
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
  | { kind: "removeContact"; id: string; reviewed: readonly Contact[] }
  | { kind: "reset"; password?: string };

/** A wallet action that no case of `save` handles; the type check proves there is none. */
function unhandledAction(_action: never): Error { return new Error("Your changes could not be saved."); }

/**
 * Tracking an address, contacts, renames, contact removals and clearing all data. Deleting a wallet
 * has its own flow (DeleteWalletFlows.tsx).
 *
 * A wallet with a key (create or import) is not made here: every account is post-quantum, so the
 * chooser hands those two to `onWallet`, which opens the password-protected flow of
 * CreateWallet.tsx. New and changed addresses are checked against the connected network.
 */
export function WalletActionFlow({ action, onSave, onExit, onWallet, net, theme, requireResetPassword = false }: { theme?: string; net: Network | null; action: WalletAction; onSave: (change: WalletChange) => Promise<void>; onExit: () => void; onWallet: (mode: "create" | "import") => void; requireResetPassword?: boolean }) {
  const [step, setStep] = useState(action.kind === "setup" && action.initial !== "choose" ? 1 : 0);
  const [mode, setMode] = useState<SetupStep>(action.kind === "setup" ? action.initial : "choose");
  const [name, setName] = useState(action.kind === "contact" ? action.contact?.name ?? "" : action.kind === "renameWallet" ? action.wallet.name : "");
  const [address, setAddress] = useState(action.kind === "contact" ? action.contact?.address ?? "" : "");
  const [contactIcon, setContactIcon] = useState(action.kind === "contact" ? action.contact?.icon : undefined);
  const [note, setNote] = useState(action.kind === "contact" ? action.contact?.note ?? "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordField = useRef<HTMLInputElement>(null);
  const isSetup = action.kind === "setup";
  const isContact = action.kind === "contact";
  const isRename = action.kind === "renameWallet";
  const destructive = !isSetup && !isContact && !isRename;
  const finalStep = isSetup ? 2 : 1;
  const completed = step === finalStep;
  // A saved destination is local data. Do not reinterpret it as a name on a different network.
  const unchanged = isContact && !!action.contact && !!address && address === action.contact.address;
  const destination = useSavedAddress(net, !completed && !unchanged && (isContact || (isSetup && mode === "watch" && step === 1)) ? address : "");
  const title = isSetup ? "Add a wallet" : isContact ? (action.contact ? "Edit contact" : "Add contact") : isRename ? "Rename wallet" : action.kind === "removeContact" ? "Remove contact" : "Clear local data";
  const selectedName = action.kind === "removeContact"
    ? localDisplayNames(action.reviewed, "Contact").get(action.contact.id) ?? action.contact.name
    : "All profiles";
  const resultTitle = isSetup ? "Address saved." : isContact ? "Contact saved." : isRename ? "Wallet renamed." : "Contact removed.";
  const steps = isSetup ? [
    { id: "type", title: "Wallet type", summary: mode === "watch" ? "Track an address" : "Choose how to begin" },
    { id: "details", title: "Details", summary: name || "Name your wallet" },
    { id: "ready", title: "Ready", summary: "Saved on this device" }
  ] : [{ id: "details", title: destructive ? "Review" : "Details", summary: destructive ? selectedName : name || "Make it yours" }, { id: "result", title: "Result", summary: destructive ? "Removal status" : "Save status" }];

  function begin(next: SetupStep) {
    // A wallet with a key is made by CreateWallet.tsx, outside this flow.
    if (next === "create" || next === "import") { onWallet(next); return; }
    setError(""); setMode(next); setStep(1);
  }

  async function save(event?: FormEvent) {
    event?.preventDefault(); if (busy || completed || destination.blocked) return;
    let change: WalletChange;
    setError("");
    try {
      if ((isContact || isSetup) && !net) throw new Error("Connect to the network first.");
      // One case per action kind: clearing all data runs only for the reset action itself, and a
      // kind added later without a case here fails the type check at `unhandledAction` and saves
      // nothing.
      switch (action.kind) {
        case "setup": {
          if (!name.trim() || mode !== "watch") return;
          change = { kind: "addWallet", wallet: { id: crypto.randomUUID(), name: name.trim(), createdAt: new Date().toISOString(), kind: "watch", address: watchAddress(net!, destination.address) } };
          break;
        }
        case "contact":
          if (!name.trim()) return;
          change = { kind: "saveContact", contact: { id: action.contact?.id ?? crypto.randomUUID(), name: name.trim(), address: unchanged ? address : watchAddress(net!, destination.address), note: note.trim(), ...(contactIcon ? { icon: contactIcon } : {}) } };
          break;
        case "renameWallet":
          if (!name.trim()) return;
          change = { kind: "renameWallet", id: action.wallet.id, name: name.trim() };
          break;
        case "removeContact": change = { kind: "removeContact", id: action.contact.id, reviewed: action.reviewed }; break;
        case "reset": {
          const password = passwordField.current?.value ?? "";
          if (requireResetPassword && !password) throw new Error("Enter your profile password to clear all data.");
          change = { kind: "reset", ...(requireResetPassword ? { password } : {}) };
          break;
        }
        default: throw unhandledAction(action);
      }
      setBusy(true);
      if (action.kind === "reset" && requireResetPassword) await afterPaint();
      await onSave(change);
      setStep(finalStep);
    } catch (reason) {
      setError(pqErrorText(reason, errorText(reason, "Your changes could not be saved")));
    } finally {
      if (passwordField.current) passwordField.current.value = "";
      setBusy(false);
    }
  }

  const removalNote = "This contact and its address note will be removed from this profile.";
  return <Flow title={title} steps={steps} current={step} onStep={busy || completed ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit} outcome={completed ? "success" : undefined}>
    {completed ? <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>{resultTitle}</h3><p>{destructive ? `${selectedName} was removed from this profile.` : isSetup ? "The address is saved. It can be read, never signed for." : "Your changes are saved on this device."}</p><div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div> : isSetup && step === 0 ? <div className="setup-options flow-options">
      {!net && <p className="flow-note setup-offline" role="status"><WifiOff size={15} /> Connect to the network to add a wallet. Its address is made for the network it is saved on.</p>}
      <button onClick={() => begin("create")}><span className="option-icon"><WalletMinimal size={21} /></span><strong>Create a wallet</strong><small>Write down a new recovery phrase</small><ArrowRight size={17} /></button>
      <button disabled={!net} onClick={() => begin("watch")}><span className="option-icon"><ScanEye size={21} /></span><strong>Track an address</strong><small>Read an address without its key</small><ArrowRight size={17} /></button>
      <button onClick={() => begin("import")}><span className="option-icon"><KeyRound size={21} /></span><strong>Import a wallet</strong><small>Use your recovery phrase</small><ArrowRight size={17} /></button>
    </div> : destructive ? <form className="flow-form" onSubmit={save}>
      <span className="flow-symbol danger-text"><Trash2 size={24} /></span>
      <h3 className="flow-question">{action.kind === "reset" ? "Clear every profile on this device?" : `Remove ${selectedName}?`}</h3>
      {action.kind === "reset" ? <ul className="guidance-list" aria-label="Before clearing local data">
        <li><strong>Save your recovery phrases.</strong> They’re the only way to open these wallets again.</li>
        <li><strong>Export metadata in Settings</strong> if you need a copy of your wallet references and contacts. The export leaves out recovery phrases.</li>
        <li><strong>Clearing data locks every open key</strong> and removes all profiles, encrypted vaults, wallet references, contacts, preferences and stored keystores from this device.</li>
      </ul> : <p className="flow-intro">{removalNote}</p>}
      {action.kind === "reset" && requireResetPassword && <label className="field"><span>Profile password</span><input ref={passwordField} type="password" autoComplete="current-password" disabled={busy} /></label>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button type="submit" className="button button-danger" disabled={busy}>{busy ? "Removing…" : title}</button></div>
    </form> : <form className="flow-form" onSubmit={save}>
      <p className="flow-intro">{isSetup ? "Keep an address in your profile to follow its balance and history." : isContact ? "Keep a name and address close." : "Choose a name you’ll recognize."}</p>
      <div className={isContact ? "contact-name-field" : undefined}>
        {isContact && <EditableIcon contact draft name={name.trim()} value={contactIcon} theme={theme}
          disabled={busy} onSave={setContactIcon} />}
        <label className="field"><span>{isContact ? "Name" : "Wallet name"}</span><input required maxLength={80} value={name} disabled={busy} onChange={event => setName(localNameInput(event.target.value))} placeholder={isContact ? "Contact name" : "e.g. Northern account"} /></label>
      </div>
      {(isContact || (isSetup && mode === "watch")) && <>
        <label className="field"><span>Address</span><input className="mono-input" required maxLength={200} value={address} disabled={busy}
          onChange={event => { setAddress(event.target.value); setError(""); }} placeholder="Enter an address or registered name"
          aria-describedby={destination.hintId} autoComplete="off" autoCapitalize="none" spellCheck={false} />{!unchanged && <small>Checked against the connected network before it is saved.</small>}</label>
        {destination.hint}
      </>}
      {isContact && <label className="field"><span>Note <em>optional</em></span><textarea maxLength={400} rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} placeholder="A reminder for yourself" /></label>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={() => isSetup ? setStep(0) : onExit()}>{isSetup ? "Back" : "Cancel"}</button><button type="submit" className="button button-primary" disabled={busy || !name.trim() || destination.blocked}>{busy ? "Saving…" : isContact ? "Save contact" : isRename ? "Save name" : mode === "watch" ? "Save address" : "Save wallet"}<ArrowRight size={16} /></button></div>
    </form>}
  </Flow>;
}
