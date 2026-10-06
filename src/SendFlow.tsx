import { useState } from "react";
import { ArrowRight, ArrowUpRight, BookOpen, Plus, Wallet2, X } from "lucide-react";
import type { Network } from "@iceroot-network/sdk";
import type { Contact, WalletReference } from "./storage";
import { memoBytes, prepareTransfer, transferLimits } from "./session";
import { formatAmount } from "./walletData";
import { TransactionFlow } from "./TransactionFlow";
import "./wallet-flows.css";

type Entry = { id: string; recipient: string; amount: string };
const entry = (): Entry => ({ id: crypto.randomUUID(), recipient: "", amount: "" });

/**
 * A transfer to one or more recipients with one memo: one transaction, one id and one fee,
 * however many recipients it pays. The recipient and memo limits come from the network; the
 * addresses and amounts are checked by `prepareTransfer` when the holder asks for the review.
 */
export function SendFlow({ profileId, selected, contacts, privateMode, net, balance, onChanged, onActivity, onExit }: {
  profileId: string; selected: WalletReference | null; contacts: Contact[]; privateMode: boolean; net: Network;
  balance?: bigint; onChanged: () => Promise<void>; onActivity?: () => void; onExit: () => void;
}) {
  const [mode, setMode] = useState<"single" | "multiple">("single");
  const [single, setSingle] = useState<Entry>(entry);
  const [rows, setRows] = useState<Entry[]>(() => [entry(), entry()]);
  const [memo, setMemo] = useState("");
  const [showContacts, setShowContacts] = useState(false);
  const { maxRecipients, maxMemoBytes } = transferLimits(net);
  const symbol = net.token.symbol;

  if (!selected) return <section className="simple-empty-page"><span className="simple-empty-icon"><Wallet2 size={27} /></span><h2>No wallet yet</h2><p>Create or import a wallet to send.</p></section>;
  if (selected.kind !== "phrase") return <section className="simple-empty-page"><span className="simple-empty-icon"><Wallet2 size={27} /></span><h2>{selected.name} cannot send</h2><p>{selected.kind === "watch" ? "This wallet tracks an address without its key. To send from it, remove it and import its recovery phrase as a wallet." : "This entry comes from the earlier preview and has no key. Remove it, then create or import a wallet."}</p></section>;

  const entries = mode === "single" ? [single] : rows;
  const memoTooLong = memoBytes(memo.trim()) > maxMemoBytes;
  const updateRow = (id: string, field: "recipient" | "amount", value: string) => setRows(current => current.map(row => row.id === id ? { ...row, [field]: value } : row));

  return <TransactionFlow
    title="Send a transfer"
    net={net}
    profileId={profileId}
    wallet={selected}
    build={from => prepareTransfer(net, from, entries, memo)}
    review={draft => <div className="transfer-total"><span className="flow-symbol"><ArrowUpRight size={24} /></span><span className="eyebrow">TRANSFER AMOUNT</span><strong>{formatAmount(net, draft.summary.amount)}</strong><span>{entries.length} {entries.length === 1 ? "recipient" : "recipients"} · one transaction</span></div>}
    onConfirmed={onChanged}
    onExit={onExit}
    resultActions={onActivity && <button className="button button-secondary" onClick={onActivity}>View activity <ArrowRight size={16} /></button>}>
    <p className="flow-intro">Who would you like to send to?</p>
    <div className="segmented" role="group" aria-label="Transfer type"><button type="button" aria-pressed={mode === "single"} className={mode === "single" ? "selected" : ""} onClick={() => setMode("single")}>One recipient</button><button type="button" aria-pressed={mode === "multiple"} className={mode === "multiple" ? "selected" : ""} onClick={() => setMode("multiple")}>Multiple recipients</button></div>
    <div className="field"><span>From</span><div className="display-field"><span className="mini-avatar"><Wallet2 size={16} /></span><strong>{selected.name}</strong><small>{privateMode ? "••••" : balance === undefined ? "Balance unavailable" : `${formatAmount(net, balance)} available`}</small></div></div>
    {mode === "single" ? <>
      <div className="field"><label htmlFor="send-recipient">Recipient address</label><div className="input-with-action"><input id="send-recipient" className="mono-input" value={single.recipient} maxLength={200} onChange={event => setSingle(current => ({ ...current, recipient: event.target.value }))} placeholder="Enter an address or choose a contact" autoComplete="off" spellCheck={false} /><button type="button" onClick={() => setShowContacts(!showContacts)} aria-label="Choose from contacts" aria-expanded={showContacts}><BookOpen size={18} /></button></div>
        {showContacts && <div className="contact-picker">{contacts.length ? contacts.map(contact => <button type="button" key={contact.id} onClick={() => { setSingle(current => ({ ...current, recipient: contact.address })); setShowContacts(false); }}><span className="mini-avatar">{contact.name.slice(0, 2).toUpperCase()}</span><span>{contact.name}<small>{privateMode ? "••••••••" : contact.address}</small></span></button>) : <p>No contacts saved yet.</p>}</div>}
      </div>
      <label className="field"><span>Amount</span><div className="amount-input"><input aria-label={`Amount in ${symbol}`} inputMode="decimal" maxLength={40} value={single.amount} onChange={event => setSingle(current => ({ ...current, amount: event.target.value }))} placeholder="0.00" /><span>{symbol}</span></div></label>
    </> : <div className="flow-recipients">{rows.map((row, index) => <div className="flow-recipient" key={row.id}><div className="flow-recipient-heading"><span>Recipient {index + 1}</span><button type="button" className="icon-button" disabled={rows.length === 1} aria-label={`Remove recipient ${index + 1}`} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}><X size={16} /></button></div><label className="field"><span>Address</span><input className="mono-input" aria-label={`Recipient ${index + 1}`} maxLength={200} value={row.recipient} onChange={event => updateRow(row.id, "recipient", event.target.value)} placeholder="Enter an address" autoComplete="off" spellCheck={false} /></label><label className="field"><span>Amount · {symbol}</span><input inputMode="decimal" aria-label={`Amount ${index + 1}`} maxLength={40} value={row.amount} onChange={event => updateRow(row.id, "amount", event.target.value)} placeholder="0.00" /></label></div>)}<button type="button" className="text-link" disabled={rows.length >= maxRecipients} onClick={() => setRows(current => current.length < maxRecipients ? [...current, entry()] : current)}><Plus size={15} /> Add recipient</button>{rows.length >= maxRecipients && <p className="flow-note">A transfer pays at most {maxRecipients} recipients on this network.</p>}</div>}
    <label className="field"><span>Memo <em>optional</em></span><textarea rows={2} value={memo} onChange={event => setMemo(event.target.value)} placeholder="A note for this transfer" /><small>{memoBytes(memo.trim())} of {maxMemoBytes} bytes</small></label>
    {memoTooLong && <p className="flow-error" role="alert">A memo holds at most {maxMemoBytes} bytes. Some characters use more than one byte.</p>}
    <p className="flow-note">The review shows the network fee and exactly what you sign. Nothing is sent before you confirm.</p>
  </TransactionFlow>;
}
