import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, CircleSlash, Check, CircleX, Plus, Wallet2, X } from "lucide-react";
import { Flow } from "./Flow";
import type { Contact, WalletReference } from "./storage";
import { validAddressReference } from "./storage";
import { MAX_MEMO_BYTES, MAX_TRANSFER_RECIPIENTS, memoBytes } from "./demoSession";
import "./wallet-flows.css";
import type { DemoTransferEntry, DemoTransferResult } from "./demoSession";

type Entry = { id: string; recipient: string; amount: string };
const entry = (): Entry => ({ id: crypto.randomUUID(), recipient: "", amount: "" });
const validAmount = (value: string) => value.length <= 40 && /^\d+(?:\.\d+)?$/.test(value) && /[1-9]/.test(value);
function totalAmount(values: string[]) {
  const places = Math.max(0, ...values.map(value => value.split(".")[1]?.length ?? 0));
  const total = values.reduce((sum, value) => {
    const [whole, fraction = ""] = value.split(".");
    return sum + BigInt(whole + fraction.padEnd(places, "0"));
  }, 0n).toString().padStart(places + 1, "0");
  return places ? `${total.slice(0, -places)}.${total.slice(-places)}`.replace(/\.?0+$/, "") : total;
}

export function SendFlow({ selected, contacts, privateMode, network, onExit, demoBalance, onTransfer, onActivity }: {
  selected: WalletReference | null; contacts: Contact[]; privateMode: boolean;
  network: "mainnet" | "testnet"; onExit: () => void; demoBalance?: number; onTransfer?: (entries: DemoTransferEntry[], memo: string) => DemoTransferResult; onActivity?: () => void;
}) {
  const [result, setResult] = useState<DemoTransferResult | null>(null);
  const [error, setError] = useState("");
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<"single" | "multiple">("single");
  const [single, setSingle] = useState<Entry>(entry);
  const [rows, setRows] = useState<Entry[]>(() => [entry(), entry()]);
  const [memo, setMemo] = useState("");
  const [showContacts, setShowContacts] = useState(false);
  const entries = mode === "single" ? [single] : rows;
  const memoTooLong = memoBytes(memo.trim()) > MAX_MEMO_BYTES;
  const canReview = entries.length > 0 && entries.length <= MAX_TRANSFER_RECIPIENTS && !memoTooLong && entries.every(row => validAddressReference(row.recipient.trim()) && validAmount(row.amount.trim()) && (!onTransfer || (/^DEMO-[A-Za-z0-9-]+$/.test(row.recipient.trim()) && /^\d+(?:\.\d{1,18})?$/.test(row.amount.trim()) && row.amount.trim().length <= 40)));
  const total = canReview ? totalAmount(entries.map(row => row.amount.trim())) : "—";
  const networkName = onTransfer ? "Offline demo" : network === "mainnet" ? "Mainnet preview" : "Testnet preview";
  useEffect(() => { setStep(0); setResult(null); }, [network, selected?.id]);
  function review(event: FormEvent) { event.preventDefault(); if (canReview) { setShowContacts(false); setStep(1); } }
  function updateRow(id: string, field: "recipient" | "amount", value: string) {
    setRows(current => current.map(row => row.id === id ? { ...row, [field]: value } : row));
  }
  function finish() {
    setError("");
    if (onTransfer) {
      try { setResult(onTransfer(entries.map(row => ({ recipient: row.recipient.trim(), amount: row.amount.trim() })), memo.trim())); }
      catch (reason) { setError(reason instanceof Error ? reason.message : "The demo could not be completed."); return; }
    }
    setStep(2);
  }
  function restart() { setResult(null); setError(""); setSingle(entry()); setRows([entry(), entry()]); setMemo(""); setMode("single"); setStep(0); }

  return <Flow title={onTransfer ? "Demo transfer" : "Send a transfer"} steps={[
    { id: "details", title: "Transfer details", summary: canReview ? <><strong>{total} ROOT</strong><span>{entries.length} {entries.length === 1 ? "recipient" : "recipients"}</span></> : "Choose who and how much" },
    { id: "review", title: "Review", summary: <><strong>{networkName}</strong><span>Check every detail</span></> },
    { id: "result", title: "Result", summary: step === 2 ? (result ? `Demo ${result.status}` : "Not sent") : "Transfer status" }
  ]} current={step} onStep={result?.status === "confirmed" ? undefined : setStep} onExit={onExit} exitLabel={step === 2 ? "Close" : "Cancel"} outcome={step === 2 ? result ? result.status === "confirmed" ? "success" : "error" : "neutral" : undefined}>
    {step === 0 && <form className="flow-form transfer-form" onSubmit={review}>
      <p className="flow-intro">Who would you like to send to?</p>
      <div className="segmented" role="group" aria-label="Transfer type"><button type="button" aria-pressed={mode === "single"} className={mode === "single" ? "selected" : ""} onClick={() => setMode("single")}>One recipient</button><button type="button" aria-pressed={mode === "multiple"} className={mode === "multiple" ? "selected" : ""} onClick={() => setMode("multiple")}>Multiple recipients</button></div>
      <div className="field"><span>From</span><div className="display-field"><span className="mini-avatar"><Wallet2 size={16} /></span><strong>{selected?.name ?? "No wallet selected"}</strong><small>{networkName}</small></div></div>
      {mode === "single" ? <>
        <div className="field"><label htmlFor="send-recipient">Recipient reference</label><div className="input-with-action"><input id="send-recipient" className="mono-input" required value={single.recipient} maxLength={200} onChange={event => setSingle(current => ({ ...current, recipient: event.target.value }))} placeholder={onTransfer ? "DEMO-ADDRESS-… or choose a contact" : "Enter an address reference"} autoComplete="off" spellCheck={false} /><button type="button" onClick={() => setShowContacts(!showContacts)} aria-label="Choose from contacts" aria-expanded={showContacts}><BookOpen size={18} /></button></div>
          {showContacts && <div className="contact-picker">{contacts.length ? contacts.map(contact => <button type="button" key={contact.id} onClick={() => { setSingle(current => ({ ...current, recipient: contact.address })); setShowContacts(false); }}><span className="mini-avatar">{contact.name.slice(0, 2).toUpperCase()}</span><span>{contact.name}<small>{privateMode ? "••••••••" : contact.address}</small></span></button>) : <p>No contacts saved yet.</p>}</div>}
        </div>
        <label className="field"><span>Amount</span><div className="amount-input"><input aria-label="Amount in ROOT" inputMode="decimal" maxLength={40} required value={single.amount} onChange={event => setSingle(current => ({ ...current, amount: event.target.value }))} placeholder="0.00" /><span>ROOT</span></div></label>
      </> : <div className="flow-recipients">{rows.map((row, index) => <div className="flow-recipient" key={row.id}><div className="flow-recipient-heading"><span>Recipient {index + 1}</span><button type="button" className="icon-button" disabled={rows.length === 1} aria-label={`Remove recipient ${index + 1}`} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}><X size={16} /></button></div><label className="field"><span>Address reference</span><input className="mono-input" aria-label={`Recipient ${index + 1}`} required maxLength={200} value={row.recipient} onChange={event => updateRow(row.id, "recipient", event.target.value)} placeholder="Enter an address reference" spellCheck={false} /></label><label className="field"><span>Amount · ROOT</span><input inputMode="decimal" aria-label={`Amount ${index + 1}`} required maxLength={40} value={row.amount} onChange={event => updateRow(row.id, "amount", event.target.value)} placeholder="0.00" /></label></div>)}<button type="button" className="text-link" disabled={rows.length >= MAX_TRANSFER_RECIPIENTS} onClick={() => setRows(current => current.length < MAX_TRANSFER_RECIPIENTS ? [...current, entry()] : current)}><Plus size={15} /> Add recipient</button>{rows.length >= MAX_TRANSFER_RECIPIENTS && <p className="flow-note">A transfer pays at most {MAX_TRANSFER_RECIPIENTS} recipients.</p>}</div>}
      <label className="field"><span>Memo <em>optional</em></span><textarea rows={2} maxLength={255} value={memo} onChange={event => setMemo(event.target.value)} placeholder="A note for this transfer" /></label>
      {memoTooLong && <p className="flow-error" role="alert">A memo holds at most {MAX_MEMO_BYTES} bytes. Some characters use more than one byte.</p>}
      <p className="flow-note">{onTransfer ? `Sample balance: ${privateMode ? "••••" : demoBalance?.toLocaleString("en-US")} ROOT. Use a DEMO- address; up to 18 decimal places.` : "Preview only. Nothing will be signed or sent."}</p>
      <div className="flow-actions"><button className="button button-ghost" type="button" onClick={onExit}>Cancel</button><button className="button button-primary" type="submit" disabled={!canReview}>Review transfer <ArrowRight size={16} /></button></div>
    </form>}
    {step === 1 && <div className="transfer-review">
      <div className="transfer-total"><span className="flow-symbol"><ArrowUpRight size={24} /></span><span className="eyebrow">TRANSFER AMOUNT</span><strong>{total} <small>ROOT</small></strong><span>{entries.length} {entries.length === 1 ? "recipient" : "recipients"} · {networkName}</span></div>
      <div className="flow-facts"><div><span>From</span><strong>{selected?.name ?? "No wallet selected"}</strong></div>{entries.map((row, index) => <div className="transfer-recipient-review" key={row.id}><span>To {entries.length > 1 ? index + 1 : ""}</span><div><code>{row.recipient.trim()}</code><strong>{row.amount.trim()} ROOT</strong></div></div>)}{memo.trim() && <div><span>Memo</span><strong>{memo.trim()}</strong></div>}<div><span>Network fee</span><strong>{onTransfer ? `${(entries.length * .1).toFixed(1)} ROOT · demo fee` : "Unavailable"}</strong></div></div>
      <p className="flow-note">{onTransfer ? "This changes sample balances for this session only. No real transaction is signed or sent." : "This is an unconnected preview. Address checks, fees, and signing are not available yet."}</p>{error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button className="button button-ghost" onClick={() => setStep(0)}><ArrowLeft size={16} /> Edit details</button><button className="button button-primary" onClick={finish}>{onTransfer ? "Confirm demo transfer" : "Check availability"} <ArrowRight size={16} /></button></div>
    </div>}
    {step === 2 && <div className="flow-result" role="status"><span className={`flow-result-icon ${result ? result.status === "failed" ? "failed" : "" : "neutral"}`}>{result ? result.status === "confirmed" ? <Check size={32} /> : <CircleX size={32} /> : <CircleSlash size={32} />}</span><span className="eyebrow">{result ? "DEMO RESULT" : "NOT SENT"}</span><h3>{result ? result.status === "confirmed" ? "Demo transfer confirmed." : "Demo transfer failed." : "Transfers aren’t available yet."}</h3><p>{result ? result.status === "confirmed" ? "Sample balances and activity have been updated. No real funds moved." : result.reason : "This preview cannot sign or broadcast to IceRoot. No transaction was created and no funds moved."}</p><div className="flow-result-detail"><strong>{total} ROOT</strong><span>{networkName} · {entries.length} {entries.length === 1 ? "recipient" : "recipients"}</span>{result?.status === "failed" && <span>No demo fee was charged.</span>}</div><div className="flow-actions">{result?.status !== "confirmed" && <button className="button button-ghost" onClick={() => { setResult(null); setStep(0); }}>Edit transfer</button>}<button className="button button-secondary" onClick={restart}>New transfer</button><button className="button button-primary" onClick={result && onActivity ? onActivity : onExit}>{result ? "View activity" : "Done"} <ArrowRight size={16} /></button></div></div>}

  </Flow>;
}
