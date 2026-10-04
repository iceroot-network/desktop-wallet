import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowRight, Check, Plus, WifiOff } from "lucide-react";
import type { Network } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { errorText } from "./network";
import { accountFor, lockCount, openNextAddress, phraseProblem, releaseWallet } from "./keys";
import { useOnLock } from "./onLock";
import { indexOf, phraseGroups, type PhraseGroup } from "./accounts";
import type { WalletReference } from "./storage";
import type { WalletChange } from "./WalletFlows";
import "./wallet-flows.css";

/** An address in privacy mode, as the wallet band and Contacts show it. */
const HIDDEN_ADDRESS = "••••••••••••";
/** The longest wallet name the metadata file accepts, in characters (storage.ts). */
const MAX_NAME_CHARS = 80;

/**
 * The profile's recovery-phrase wallets by phrase and address index, with their full addresses,
 * hidden in privacy mode as the wallet band hides them. A tracked address has no phrase and is
 * never listed; without a phrase wallet the page shows nothing. Each phrase offers its next
 * address (`onAdd`) while the network is connected: an address is made for the network it is
 * saved on.
 */
export function AccountsPage({ wallets, hideBalances, net, onAdd }: { wallets: readonly WalletReference[]; hideBalances: boolean; net: Network | null; onAdd: (group: PhraseGroup) => void }) {
  const groups = phraseGroups(wallets);
  if (!groups.length) return null;
  return <div className="accounts-page">
    {!net && <p className="flow-note setup-offline" role="status"><WifiOff size={15} /> Connect to the network to add a wallet. Its address is made for the network it is saved on.</p>}
    {groups.map(group => <PhraseGroupPanel key={group.firstAddress ?? group.wallets[0].id} group={group} hideBalances={hideBalances} canAdd={net !== null} onAdd={() => onAdd(group)} />)}
    <p className="flow-note accounts-explainer">An address index numbers the addresses of one recovery phrase: 0 is its first address, 1 the next one. Each address is its own account, with its own balance.</p>
  </div>;
}

/**
 * One phrase: its wallets by address index, each with its name and full address on lines of their
 * own. Its add button takes the group's heading as its description, so each phrase's button names
 * the phrase it adds to.
 */
function PhraseGroupPanel({ group, hideBalances, canAdd, onAdd }: { group: PhraseGroup; hideBalances: boolean; canAdd: boolean; onAdd: () => void }) {
  const id = useId();
  const reference = group.wallets[0];
  return <section className="panel accounts-group" aria-labelledby={id}>
    <div className="panel-head"><h2 id={id}>{`${reference.name}'s recovery phrase`}</h2>
      {group.nextIndex !== null && <button type="button" className="button button-secondary" aria-describedby={id} disabled={!canAdd} onClick={onAdd}><Plus size={16} /> Add the next address</button>}</div>
    <dl className="flow-facts accounts-facts">{group.wallets.map(wallet => <div key={wallet.id}>
      <dt>{`Address index ${indexOf(wallet)}`}</dt>
      <dd><strong>{wallet.name}</strong><code>{hideBalances ? HIDDEN_ADDRESS : wallet.address}</code></dd>
    </div>)}</dl>
    {group.firstAddress === null && <p className="flow-note">Saved before addresses were grouped by phrase. Adding its next address groups it.</p>}
    {group.wallets.length === 1 && <p className="flow-note">This phrase has one address here so far.</p>}
    {group.nextIndex === null && <p className="flow-note">This phrase has no next address: index 2147483647 is the last one.</p>}
  </section>;
}

/** The name the new address is offered: its reference wallet's name and its index, within the name limit. */
function defaultName(name: string, index: number): string {
  const suffix = ` ${index}`;
  return `${[...name].slice(0, MAX_NAME_CHARS - suffix.length).join("")}${suffix}`;
}

/** The key the check opened: the new wallet's id and public fields, and the lock count when it opened. */
type Opened = { readonly id: string; readonly address: string; readonly publicKey: string; readonly firstAddress: string; readonly locks: number };

/** Whether the key the check opened is still open: no lock released it since (keys.ts, `lockCount`). */
function stillOpen(opened: Opened | null): opened is Opened {
  return opened !== null && lockCount() === opened.locks && accountFor(opened.id) !== undefined;
}

/**
 * The next address of one phrase: Recovery phrase, Review, Result.
 *
 * The phrase must give the group's lowest-index saved address, and the group's first address when
 * it is known, before the next key is derived (keys.ts, `openNextAddress`); it is cleared as soon
 * as it has, before the review shows. The key the check opened is held under the new wallet's id
 * while the address is reviewed, and released on Back, on exit, on unmount and when saving fails.
 * A lock releases it too, and then nothing is saved and the phrase is asked again. Once saved, the
 * wallet is open for the session, as after an import. Only public fields are saved; a reference
 * wallet saved without a first address is named in `linked`, so it takes the one the phrase gave.
 */
export function AddAddressFlow({ group, net, hideBalances, onSave, onExit }: { group: PhraseGroup; net: Network | null; hideBalances: boolean; onSave: (change: WalletChange) => Promise<void>; onExit: () => void }) {
  const reference = group.wallets[0];
  const index = group.nextIndex;
  const [phrase, setPhrase] = useState("");
  const [opened, setOpened] = useState<Opened | null>(null);
  const [name, setName] = useState(() => index === null ? "" : defaultName(reference.name, index));
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The id whose key the check opened, until its wallet is saved.
  const pending = useRef<string | null>(null);
  const release = () => { if (pending.current) releaseWallet(pending.current); pending.current = null; };
  useEffect(() => release, []);
  // Until the address is saved the flow holds a phrase or the key of an unsaved wallet: the
  // inactivity lock closes it, which drops both (onLock.ts).
  useOnLock(done ? null : "close");
  if (index === null) return null;

  function check(event: FormEvent) {
    event.preventDefault();
    if (busy || index === null) return;
    setError("");
    if (!net) { setError("Connect to the network first."); return; }
    release(); setOpened(null);
    const id = crypto.randomUUID();
    let next: Opened;
    try {
      const { account, firstAddress } = openNextAddress(net, id, phrase, { index: indexOf(reference), address: reference.address, firstAddress: group.firstAddress }, index);
      next = { id, address: account.address, publicKey: account.publicKey, firstAddress, locks: lockCount() };
    } catch (reason) {
      setError(errorText(reason, "The wallet could not be opened"));
      return;
    }
    pending.current = id;
    // The phrase is cleared, and rendered empty, before the review shows: the step that folds
    // away keeps what it last rendered (Flow.tsx), which then holds no phrase.
    flushSync(() => setPhrase(""));
    setOpened(next);
  }
  function back() { release(); setOpened(null); setError(""); }
  function exit() { release(); onExit(); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !opened || index === null || !name.trim()) return;
    setError("");
    // A lock since the check released the key: nothing is saved, and the phrase is asked again.
    if (!stillOpen(opened)) { back(); return; }
    setBusy(true);
    try {
      await onSave({ kind: "addWallet", wallet: { id: opened.id, name: name.trim(), kind: "phrase", address: opened.address, publicKey: opened.publicKey, index, firstAddress: opened.firstAddress, createdAt: new Date().toISOString() },
        ...(group.firstAddress === null ? { linked: reference.id } : {}) });
      // Saved: the key is the wallet's now, open for the session.
      pending.current = null;
      setDone(true);
    } catch (reason) {
      // A wallet that was not saved keeps no open key.
      back();
      setError(errorText(reason, "Your changes could not be saved"));
    } finally { setBusy(false); }
  }

  // The review shows only while the key the check opened is open; the result says it is open only
  // while it is.
  const reviewing = !done && stillOpen(opened);
  const step = done ? 2 : reviewing ? 1 : 0;
  const problem = phrase.trim() ? phraseProblem(phrase) : null;
  return <Flow title="Add the next address" steps={[{ id: "phrase", title: "Recovery phrase" }, { id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={step}
    onStep={busy || done ? undefined : next => { if (next === 0) back(); }} onExit={busy ? undefined : exit} exitLabel={done ? "Close" : "Cancel"} outcome={done ? "success" : undefined}>
    {done ? <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>Wallet ready.</h3>{stillOpen(opened) && <p>The wallet is open for this session. Next time, enter its recovery phrase when you sign.</p>}<div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div>
    : reviewing && opened ? <form className="flow-form" onSubmit={save}>
      <p className="flow-intro">{`This is address ${index} of the same phrase. Name it, then save it to this profile.`}</p>
      <dl className="flow-facts">
        <div><dt>Address index</dt><dd>{index}</dd></div>
        <div><dt>Address</dt><dd><code>{hideBalances ? HIDDEN_ADDRESS : opened.address}</code></dd></div>
      </dl>
      <label className="field"><span>Wallet name</span><input required maxLength={MAX_NAME_CHARS} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={back}>Back</button><button type="submit" className="button button-primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : "Save address"}<ArrowRight size={16} /></button></div>
    </form>
    : <form className="flow-form" onSubmit={check}>
      <p className="flow-intro">{`Enter the recovery phrase of ${reference.name}. It must give ${reference.name}'s address before address ${index} is made, and it is not kept.`}</p>
      <label className="field"><span>Recovery phrase</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} onChange={event => setPhrase(event.target.value)} /><small>{problem ?? "18, 21 or 24 words. Held for this session only, never saved."}</small></label>
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" onClick={exit}>Cancel</button><button type="submit" className="button button-primary">Check the phrase<ArrowRight size={16} /></button></div>
    </form>}
  </Flow>;
}
