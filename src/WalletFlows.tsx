import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, Download, Eye, Plus, Trash2 } from "lucide-react";
import { Flow } from "./Flow";
import { validAddressReference } from "./storage";
import type { Contact, WalletReference } from "./storage";
import "./wallet-flows.css";

export type SetupStep = "choose" | "workspace" | "watch" | "import";
export type WalletAction =
  | { kind: "setup"; initial: SetupStep }
  | { kind: "contact"; contact?: Contact }
  | { kind: "renameWallet" | "removeWallet"; wallet: WalletReference }
  | { kind: "removeContact"; contact: Contact }
  | { kind: "reset" };
export type WalletChange =
  | { kind: "addWallet"; wallet: WalletReference }
  | { kind: "saveContact"; contact: Contact }
  | { kind: "renameWallet"; id: string; name: string }
  | { kind: "removeWallet" | "removeContact"; id: string }
  | { kind: "reset" };

export function WalletActionFlow({ action, onSave, onExit, demo = false }: { demo?: boolean; action: WalletAction; onSave: (change: WalletChange) => Promise<void>; onExit: () => void }) {
  const [step, setStep] = useState(action.kind === "setup" && action.initial !== "choose" ? 1 : 0);
  const [mode, setMode] = useState<SetupStep>(action.kind === "setup" ? action.initial : "choose");
  const [name, setName] = useState(action.kind === "contact" ? action.contact?.name ?? "" : action.kind === "renameWallet" ? action.wallet.name : "");
  const [address, setAddress] = useState(action.kind === "contact" ? action.contact?.address ?? "" : "");
  const [note, setNote] = useState(action.kind === "contact" ? action.contact?.note ?? "" : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isSetup = action.kind === "setup";
  const isContact = action.kind === "contact";
  const isRename = action.kind === "renameWallet";
  const destructive = !isSetup && !isContact && !isRename;
  const finalStep = isSetup ? 2 : 1;
  const completed = step === finalStep;
  const title = isSetup ? "Add a wallet" : isContact ? (action.contact ? "Edit contact" : "Add contact") : isRename ? "Rename wallet" : action.kind === "removeWallet" ? "Remove wallet" : action.kind === "removeContact" ? "Remove contact" : demo ? "Reset demo" : "Clear local data";
  const selectedName = action.kind === "removeWallet" ? action.wallet.name : action.kind === "removeContact" ? action.contact.name : "All profiles";
  const resultTitle = isSetup ? (mode === "watch" ? "Reference saved." : "Wallet preview created.") : isContact ? "Contact saved." : isRename ? "Wallet renamed." : action.kind === "removeWallet" ? "Wallet removed." : "Contact removed.";
  const steps = isSetup ? [
    { id: "type", title: "Wallet type", summary: mode === "workspace" ? "Create a preview" : mode === "watch" ? "Watch an address" : mode === "import" ? "Import a wallet" : "Choose how to begin" },
    { id: "details", title: "Details", summary: name || "Name your wallet" },
    { id: "ready", title: "Ready", summary: "Saved on this device" }
  ] : [{ id: "details", title: destructive ? "Review" : "Details", summary: destructive ? selectedName : name || "Make it yours" }, { id: "result", title: "Result", summary: destructive ? "Removal status" : "Save status" }];
  async function save(event?: FormEvent) {
    event?.preventDefault(); if (busy || completed) return;
    if ((isContact || (isSetup && mode === "watch")) && !validAddressReference(address.trim())) { setError("Use an address reference without spaces or control characters."); return; }
    let change: WalletChange;
    if (isSetup) {
      if (!name.trim() || (mode !== "workspace" && mode !== "watch")) return;
      change = { kind: "addWallet", wallet: { id: crypto.randomUUID(), name: name.trim(), kind: mode, address: mode === "watch" ? address.trim() : "", createdAt: new Date().toISOString() } };
    } else if (isContact) {
      if (!name.trim()) return;
      change = { kind: "saveContact", contact: { id: action.contact?.id ?? crypto.randomUUID(), name: name.trim(), address: address.trim(), note: note.trim() } };
    } else if (isRename) {
      if (!name.trim()) return;
      change = { kind: "renameWallet", id: action.wallet.id, name: name.trim() };
    } else if (action.kind === "removeWallet") change = { kind: "removeWallet", id: action.wallet.id };
    else if (action.kind === "removeContact") change = { kind: "removeContact", id: action.contact.id };
    else change = { kind: "reset" };
    setBusy(true); setError("");
    try { await onSave(change); setStep(finalStep); }
    catch { setError("Your changes could not be saved. Try again."); }
    finally { setBusy(false); }
  }
  return <Flow title={title} steps={steps} current={step} onStep={busy || completed ? undefined : next => { setStep(next); setError(""); }} onExit={busy ? undefined : onExit} outcome={completed ? "success" : undefined}>
    {completed ? <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>{resultTitle}</h3><p>{destructive ? `${selectedName} was removed from this profile.` : isSetup ? (mode === "watch" ? "Your address reference is saved. It has not been verified as an IceRoot address." : "Your local wallet name is ready. This preview has no keys or funds.") : demo ? "Your changes are saved for this demo session." : "Your changes are saved on this device."}</p><div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div> : isSetup && step === 0 ? <div className="setup-options flow-options">
      <button onClick={() => { setMode("workspace"); setStep(1); }}><span className="option-icon"><Plus size={22} /></span><strong>Create a wallet preview</strong><small>Preview only; no keys yet</small><ArrowRight size={17} /></button>
      <button onClick={() => { setMode("watch"); setStep(1); }}><span className="option-icon"><Eye size={22} /></span><strong>Watch an address</strong><small>Save an address reference</small><ArrowRight size={17} /></button>
      <button onClick={() => { setMode("import"); setStep(1); }}><span className="option-icon"><Download size={22} /></span><strong>Import a wallet</strong><small>Unavailable in this preview</small><ArrowRight size={17} /></button>
    </div> : isSetup && mode === "import" ? <div className="flow-result"><span className="flow-symbol"><Download size={26} /></span><h3>Import is unavailable.</h3><p>This preview cannot import keys or recovery phrases. Do not enter a recovery phrase here.</p><button className="button button-secondary" onClick={() => setStep(0)}><ArrowLeft size={16} /> Choose another option</button></div> : destructive ? <div className="flow-form"><span className="flow-symbol danger-text"><Trash2 size={24} /></span><h3 className="flow-question">{action.kind === "reset" ? demo ? "Reset this demo session?" : "Clear every profile on this device?" : `Remove ${selectedName}?`}</h3><p className="flow-intro">{action.kind === "reset" ? demo ? "This reloads the sample data. Your saved profiles stay unchanged." : "This removes all profiles, wallet previews, contacts, and preferences. Export a copy in Settings first if you need one." : action.kind === "removeWallet" ? "The local wallet name or watch reference will be removed. This preview stores no keys or funds." : "This contact and its address note will be removed from this profile."}</p>{error && <p className="flow-error" role="alert">{error}</p>}<div className="flow-actions"><button className="button button-ghost" disabled={busy} onClick={onExit}>Cancel</button><button className="button button-danger" disabled={busy} onClick={() => save()}>{busy ? "Removing…" : title}</button></div></div> : <form className="flow-form" onSubmit={save}>
      <p className="flow-intro">{isSetup ? (mode === "watch" ? "Keep an address reference in your profile." : "Give your wallet preview a name.") : isContact ? "Keep a name and address close." : "Choose a name you’ll recognize."}</p>
      <label className="field"><span>{isContact ? "Name" : "Wallet name"}</span><input required maxLength={80} value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder={isContact ? "Contact name" : "e.g. Northern account"} /></label>
      {(isContact || (isSetup && mode === "watch")) && <label className="field"><span>Address reference</span><input className="mono-input" required maxLength={200} value={address} disabled={busy} onChange={event => setAddress(event.target.value)} placeholder="Paste an address reference" autoComplete="off" spellCheck={false} /><small>Address formats are not verified in this preview.</small></label>}
      {isContact && <label className="field"><span>Note <em>optional</em></span><textarea maxLength={400} rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} placeholder="A reminder for yourself" /></label>}
      {isSetup && mode === "workspace" && <p className="flow-note">Creates a local name only. No keys or spendable address.</p>}
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={() => isSetup ? setStep(0) : onExit()}>{isSetup ? "Back" : "Cancel"}</button><button type="submit" className="button button-primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : isContact ? "Save contact" : isRename ? "Save name" : mode === "watch" ? "Save reference" : "Create preview"}<ArrowRight size={16} /></button></div>
    </form>}
  </Flow>;
}
