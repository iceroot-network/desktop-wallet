import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowRight, Check, Plus, WifiOff } from "lucide-react";
import type { Network } from "@iceroot-network/sdk";
import { Flow } from "./Flow";
import { errorText } from "./network";
import { accountFor, lockCount, openNewWallet, openNextAddress, phraseProblem, releaseWallet } from "./keys";
import { useOnLock } from "./onLock";
import { indexOf, passOver, phraseGroups, type PhraseGroup } from "./accounts";
import { MAX_INDEX, type WalletReference } from "./storage";
import type { WalletChange } from "./WalletFlows";
import "./wallet-flows.css";

/** An address in privacy mode, as the wallet band and Contacts show it. */
const HIDDEN_ADDRESS = "••••••••••••";
/** The longest wallet name the metadata file accepts, in characters (storage.ts). */
const MAX_NAME_CHARS = 80;
const LAST_INDEX_NOTE = "This phrase has no next address: index 2147483647 is the last one.";
const LOCKED_NOTE = "The wallets locked before this address was saved. Nothing was saved; enter the phrase again.";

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
    {/* A wallet at the last index has no next address to group it: it shows only the last-index note. */}
    {group.firstAddress === null && group.nextIndex !== null && <p className="flow-note">Saved before addresses were grouped by phrase. Adding its next address groups it.</p>}
    {/* A wallet saved without a first address may share its phrase with others not grouped with it. */}
    {group.wallets.length === 1 && group.firstAddress !== null && <p className="flow-note">This phrase has one address here so far.</p>}
    {group.nextIndex === null && <p className="flow-note">{LAST_INDEX_NOTE}</p>}
  </section>;
}

/** The name the new address is offered: its reference wallet's name and its index, within the name limit. */
function defaultName(name: string, index: number): string {
  const suffix = ` ${index}`;
  return `${[...name].slice(0, MAX_NAME_CHARS - suffix.length).join("")}${suffix}`;
}

/**
 * The key the check opened: the new wallet's id, address index and public fields, the wallets it
 * links when saved, and the lock count when it opened.
 */
type Opened = { readonly id: string; readonly index: number; readonly address: string; readonly publicKey: string; readonly firstAddress: string; readonly linked: readonly string[]; readonly locks: number };

/** Whether the key the check opened is still open: no lock released it since (keys.ts, `lockCount`). */
function stillOpen(opened: Opened | null): opened is Opened {
  return opened !== null && lockCount() === opened.locks && accountFor(opened.id) !== undefined;
}

/**
 * Opens, as the key of `id`, the first address of the group's phrase from `index` on that the
 * profile's `wallets` do not hold. The phrase must first give the group's saved addresses (keys.ts,
 * `openNextAddress`). Each address the profile holds as a tracked address, as a wallet saved
 * without a first address, or as a wallet grouped under the first address the phrase gave is
 * passed over (accounts.ts, `passOver`), and the next index opens under the same id, which
 * releases the key before it. The wallets to link are the group's own wallet when it has no first
 * address, and those passed over that were saved without one. Throws the last-index note when the
 * last index is passed over too; the caller then releases `id`.
 */
function openFreeAddress(net: Network, id: string, phrase: string, group: PhraseGroup, wallets: readonly WalletReference[], index: number): Omit<Opened, "locks"> {
  const reference = group.wallets[0];
  const linked = group.firstAddress === null ? [reference.id] : [];
  const proven = openNextAddress(net, id, phrase, { index: indexOf(reference), address: reference.address, firstAddress: group.firstAddress }, index);
  let account = proven.account;
  let at = index;
  // Each pass needs a wallet holding the address, and each index has its own address: the loop
  // ends within one pass per wallet of the profile.
  for (let passed = passOver(wallets, account.address, proven.firstAddress); passed; passed = passOver(wallets, account.address, proven.firstAddress)) {
    linked.push(...passed);
    if (at === MAX_INDEX) throw new Error(LAST_INDEX_NOTE);
    at += 1;
    account = openNewWallet(net, id, phrase, { index: at });
  }
  return { id, index: at, address: account.address, publicKey: account.publicKey, firstAddress: proven.firstAddress, linked };
}

/**
 * The next address of one phrase: Recovery phrase, Review, Result.
 *
 * The phrase must give the group's lowest-index saved address, and the group's first address when
 * it is known, before the next key is derived (keys.ts, `openNextAddress`); it is cleared as soon
 * as it has, before the review shows. An address the profile already holds as a tracked address, as
 * a wallet saved without a first address, or as a wallet grouped under the phrase's first address is
 * passed over for the one after it (`openFreeAddress`). The key the check opened is held under the
 * new wallet's id while the address is reviewed, and released on Back, on exit, on unmount and when
 * saving fails. A lock releases it too: before Save, nothing is saved and the phrase is asked
 * again; during the save, the save is left to finish and its outcome shows. Once saved, the wallet
 * is open for the session, as after an import. Only public fields are saved; the wallets saved
 * without a first address that the phrase gives are named in `linked`, in the same change, so
 * they take the one the phrase gave only when the new wallet is saved. The review shows the full
 * address being saved, in privacy mode too: what is shown is what is saved.
 */
export function AddAddressFlow({ group, wallets, net, onSave, onExit }: { group: PhraseGroup; wallets: readonly WalletReference[]; net: Network | null; onSave: (change: WalletChange) => Promise<void>; onExit: () => void }) {
  const reference = group.wallets[0];
  const index = group.nextIndex;
  const [phrase, setPhrase] = useState("");
  const [opened, setOpened] = useState<Opened | null>(null);
  // The name typed for the new wallet; until one is, its reference wallet's name and its index.
  const [name, setName] = useState<string | null>(null);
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
      next = { ...openFreeAddress(net, id, phrase, group, wallets, index), locks: lockCount() };
    } catch (reason) {
      // A key the check opened before it failed is not kept.
      releaseWallet(id);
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
  /** The name the new wallet is saved with: the one typed, or its reference wallet's name and its index. */
  const nameOf = (key: Opened) => name ?? defaultName(reference.name, key.index);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !opened || !nameOf(opened).trim()) return;
    setError("");
    // A lock since the check released the key: nothing is saved, and the phrase is asked again.
    if (!stillOpen(opened)) { back(); setError(LOCKED_NOTE); return; }
    setBusy(true);
    try {
      await onSave({ kind: "addWallet", wallet: { id: opened.id, name: nameOf(opened).trim(), kind: "phrase", address: opened.address, publicKey: opened.publicKey, index: opened.index, firstAddress: opened.firstAddress, createdAt: new Date().toISOString() },
        ...(opened.linked.length ? { linked: opened.linked } : {}) });
      // Saved: the key is the wallet's now, open for the session.
      pending.current = null;
      setDone(true);
    } catch (reason) {
      // A wallet that was not saved keeps no open key.
      back();
      setError(errorText(reason, "Your changes could not be saved"));
    } finally { setBusy(false); }
  }

  // The review shows while the key the check opened is open, and while its save is in flight, with
  // every control disabled: a lock during the save leaves it to finish, and only its outcome says
  // whether the wallet was saved. The result says the key is open only while it is, and otherwise
  // that its phrase is asked to sign.
  const reviewing = !done && opened !== null && (busy || stillOpen(opened));
  const step = done ? 2 : reviewing ? 1 : 0;
  const problem = phrase.trim() ? phraseProblem(phrase) : null;
  // A lock that released the key the check opened, before it was saved, leaves the review for the
  // phrase, and says why: as the Save it ends (`save`), or by itself, as a reconnect does.
  const phraseError = error || (!done && opened !== null && !reviewing ? LOCKED_NOTE : "");
  return <Flow title="Add the next address" steps={[{ id: "phrase", title: "Recovery phrase" }, { id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={step}
    onStep={busy || done ? undefined : next => { if (next === 0) back(); }} onExit={busy ? undefined : exit} exitLabel={done ? "Close" : "Cancel"} outcome={done ? "success" : undefined}>
    {done ? <div className="flow-result" role="status"><span className="flow-result-icon"><Check size={32} /></span><h3>Wallet ready.</h3>{stillOpen(opened) ? <p>The wallet is open for this session. Next time, enter its recovery phrase when you sign.</p> : <p>The wallet is saved. Enter its recovery phrase when you sign.</p>}<div className="flow-actions"><button className="button button-primary" onClick={onExit}>Done <ArrowRight size={16} /></button></div></div>
    : reviewing && opened ? <form className="flow-form" onSubmit={save}>
      <p className="flow-intro">{`This is address ${opened.index} of the same phrase. Name it, then save it to this profile.`}</p>
      <dl className="flow-facts">
        <div><dt>Address index</dt><dd>{opened.index}</dd></div>
        <div><dt>Address</dt><dd><code>{opened.address}</code></dd></div>
      </dl>
      <label className="field"><span>Wallet name</span><input required maxLength={MAX_NAME_CHARS} value={nameOf(opened)} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      {error && <p className="flow-error" role="alert">{error}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" disabled={busy} onClick={back}>Back</button><button type="submit" className="button button-primary" disabled={busy || !nameOf(opened).trim()}>{busy ? "Saving…" : "Save address"}<ArrowRight size={16} /></button></div>
    </form>
    : <form className="flow-form" onSubmit={check}>
      <p className="flow-intro">{`Enter the recovery phrase of ${reference.name}. It must give ${reference.name}'s address before the next address is made, and it is not kept.`}</p>
      <label className="field"><span>Recovery phrase</span><textarea autoComplete="off" autoCapitalize="off" spellCheck={false} value={phrase} onChange={event => setPhrase(event.target.value)} /><small>{problem ?? "18, 21 or 24 words. Held for this session only, never saved."}</small></label>
      {phraseError && <p className="flow-error" role="alert">{phraseError}</p>}
      <div className="flow-actions"><button type="button" className="button button-ghost" onClick={exit}>Cancel</button><button type="submit" className="button button-primary">Check the phrase<ArrowRight size={16} /></button></div>
    </form>}
  </Flow>;
}
