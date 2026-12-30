import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useOperationRead } from "./useOperationRead";
import { ArrowRight, ArrowUpRight, BookOpen, Copy, Plus, Wallet2, X } from "lucide-react";
import type { Network } from "./chainTypes";
import { Flow } from "./Flow";
import { afterPaint } from "./afterPaint";
import { lockCount, subscribeLocks } from "./keys";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { heartwoodOf } from "./heartwoodNetwork";
import { identityChecked } from "./lifecycle";
import type { NetworkSetting } from "./network";
import { useOnLock } from "./onLock";
import { PqError, openLegacyVaultKey, openVaultKey, pqErrorText, pqKeyFor } from "./pqKeys";
import {
  closeLink, draftTransfer, formatBaseUnits, formKey, openLink, previewProblem, releaseDraft, releaseSigned, sendNeedsNewDraft,
  sendOutcomeUnknown, sendWasAdmitted, signDraft, stateText, submitSigned, transactionState, transferOutputs, trustedChain, TRANSFER_LIMITS,
  type Output, type PqLink, type TransferEntry, type TransferPreview, type TxState
} from "./pqSend";
import { keepUncertainty, MAY_HAVE_BEEN_RECEIVED, sentenceFor } from "./pqSentences";
import { sentenceFor as nativeSentenceFor } from "./shared/wallet-ops/pqSentences";
import { MaxAmount, MultipleMax, type MaxQuote } from "./MaxAmount";
import { checkedFee, MAX_CHANGED } from "./maxTransfer";
import { RecipientAddress, RecipientHint, useRecipientNames, type RecipientNames } from "./recipientNames";
import { RecipientImport } from "./RecipientImport";
import { filled } from "./recipientList";
import { clearSendForm, saveSendForm, savedSendForm } from "./sendForm";
import { watchFinality } from "./shared/wallet-ops/finalityWatch";
import { WatchStopped } from "./WatchStopped";
import { TransactionReminderNotice, useReminderProtection } from "./TransactionReminderNotice";
import { holdUnresolved, settleUnresolved, unresolvedSend } from "./shared/wallet-ops/transferSession";
import { ContactIcon, WalletIcon } from "./WalletIcon";
import "./transfer-pages.css";
import { localDisplayNames, type Contact, type WalletReference } from "./storage";
import type { AccountOperations } from "./walletOperations";
import { shortAddress } from "./WalletPages";
import { addressProblem, formatAmount, safeText } from "./walletData";
import "./wallet-flows.css";

// Navigation can replace the form while the first call is still waiting on the bridge.
const SUBMITTING = "A payment is still being submitted. Wait for the result before sending again.";
const sending = new Set<string>();
const listeners = new Set<() => void>();
function subscribePayments(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

async function submitOnce(account: string, submit: () => Promise<void>) {
  if (sending.has(account)) return;
  sending.add(account);
  try {
    listeners.forEach(notify => notify());
    await submit();
  } finally {
    sending.delete(account);
    listeners.forEach(notify => notify());
  }
}

type Entry = TransferEntry & { id: string };
const entry = (): Entry => ({ id: crypto.randomUUID(), recipient: "", amount: "" });
const bytes = (text: string) => new TextEncoder().encode(text).length;

type RecipientGroup = { label: string; items: readonly (WalletReference | Contact)[] };

function RecipientField({ row, number, groups, sender, privateMode, recipients, open, toggle, onAddress, net }: {
  row: Entry; number?: number; groups: readonly RecipientGroup[]; sender: WalletReference; privateMode: boolean; net: Network;
  recipients: RecipientNames; open: boolean; toggle: () => void; onAddress: (address: string) => void;
}) {
  const id = number ? `send-recipient-${row.id}` : "send-recipient";
  const label = number ? `Recipient ${number}` : "Recipient address";
  const resolved = recipients.rows[(number ?? 1) - 1];
  const { problem } = resolved;
  const hintId = problem ? `${id}-error` : `${id}-name`;
  const pickerLabel = "Choose from contacts and wallets" + (number ? ` for recipient ${number}` : "");
  const matches = privateMode || open || !row.recipient || problem ? [] :
    row.recipient === sender.address ? [sender] :
      groups.flatMap(group => group.items.filter(item => item.address === row.recipient));
  // A saved alias does not change which wallet owns or tracks the address.
  const wallets = matches.filter(item => "kind" in item);
  const match = wallets.length === 1 ? wallets[0] : matches.length === 1 ? matches[0] : null;
  const field = useRef<HTMLInputElement>(null);

  return <div className="field" onKeyDown={event => {
    if (open && event.key === "Escape") { toggle(); field.current?.focus(); }
  }}>
    <label htmlFor={id}>{number ? "Address" : label}</label>
    <div className="input-with-action">
      <input id={id} ref={field} aria-label={number ? label : undefined} className="mono-input" value={row.recipient}
        maxLength={200} onChange={event => onAddress(event.target.value)} autoComplete="off" spellCheck={false}
        aria-invalid={!!problem} aria-describedby={problem || resolved.name ? hintId : undefined}
        autoCapitalize="none" placeholder="Enter an address or registered name" />
      <button type="button" onClick={toggle} aria-label={pickerLabel} title={pickerLabel} aria-expanded={open}><BookOpen size={18} /></button>
    </div>
    <RecipientHint row={resolved} number={number} id={hintId} retry={recipients.retry} />
    {open && <div className="contact-picker">
      {groups.map(group => <div key={group.label} role="group" aria-label={group.label}>
        <h4>{group.label}</h4>
        {group.items.map(item => {
          const Icon = "kind" in item ? WalletIcon : ContactIcon;
          const unavailable = addressProblem(net, item.address) !== null;
          return <button type="button" key={item.id} disabled={unavailable} onClick={() => { onAddress(item.address); field.current?.focus(); }}>
            <span className="mini-avatar" aria-hidden="true"><Icon name={item.name} value={item.icon} /></span>
            <span>{item.name}<small>{privateMode ? "••••••••" : item.address}</small>
              {unavailable && <small>Unavailable on this network.</small>}</span>
          </button>;
        })}
        {!group.items.length && <p>No contacts saved yet.</p>}
      </div>)}
    </div>}
    {match && <div className="send-contact" role="status">
      <span className="mini-avatar" aria-hidden="true">{"kind" in match
        ? <WalletIcon name={match.name} value={match.icon} /> : <ContactIcon name={match.name} value={match.icon} />}</span>
      {"kind" in match ? match.kind === "watch" ? "Tracked wallet" : "My wallet" : "Saved as"} <strong>{match.name}</strong>
    </div>}
  </div>;
}

/** What the holder confirms: the plugin's preview, the payments it was made from and the amounts in ROOT. */
type Review = {
  readonly draft: number;
  readonly preview: TransferPreview;
  readonly outputs: readonly Output[];
  readonly requiredUnits: bigint;
  /** `formKey` of the form the preview was made from. */
  readonly form: string;
  readonly memo: string;
  /** Display amounts from the verified transfer preview. */
  readonly shown: {
    readonly payments: readonly string[];
    readonly sum: string;
    readonly fee: string;
    readonly floor: string;
    readonly required: string;
    readonly netDebit: string;
  };
};

/** The transaction that went to the network, and where it stands. */
type Sent = { readonly id: string; readonly address: string; readonly netDebit: string };

/**
 * A transfer of ROOT with a post-quantum key (Details, Review, Result). The key never reaches this page:
 * the wallet's open key is a handle (pqKeys.ts) and the plugin builds, previews, signs and sends.
 *
 * - Details: one or more recipients with amounts and one memo. "Review transaction" opens the key when it is
 *   locked (the password is read once and cleared), then has the plugin build the transfer at the network's
 *   fee floor and preview it from the unsigned bytes.
 * - Review: exactly the preview: id, operation, sender, every recipient and amount, fee and floor, nonce,
 *   memo, network. Never a signature. The preview belongs to one form: leaving the Review step for the
 *   details drops the draft, and "Sign and send" signs only if the form is still the one the preview was
 *   made from and the preview still says what the form said; otherwise the draft is dropped and a new
 *   review is needed. The plugin then signs only that draft and refuses when the signed bytes read back
 *   differently from the preview.
 * - Result: the transaction id and where it stands: waiting, in a block, final.
 */
export function PqSendFlow({ profileId, selected, wallets = [], onFrom, fromPending, contacts, privateMode, net, setting, balance: readBalance, height, operations, signer, onAssets, onChanged, onActivity, onExit }: {
  profileId: string; selected: WalletReference | null; contacts: Contact[]; privateMode: boolean; net: Network; setting: NetworkSetting;
  wallets?: readonly WalletReference[]; onFrom?: (id: string) => void; fromPending?: boolean;
  /** A pending profile refresh has no amount to show or use for a maximum. */
  balance?: bigint | null; height?: bigint; operations?: Pick<AccountOperations, "assetBalances" | "balance"> & Partial<Pick<AccountOperations, "resolveName" | "reminders">>;
  /** The key that signs this account's next transaction (a rotated, second-key or multisig account is signed by the account signer, not the wallet's own key). */
  signer?: () => Promise<number | undefined>; onAssets?: () => void; onChanged: () => Promise<void>; onActivity?: () => void; onExit: () => void;
}) {
  const balance = readBalance ?? undefined;
  // The chain this screen sends on: an unanswered send is kept for it, so that the same address on another network neither raises nor clears the warning.
  const chain = trustedChain(setting);
  const account = JSON.stringify([chain?.chainId, chain?.genesisHash, selected?.address]);
  const submitting = useSyncExternalStore(subscribePayments, () => sending.has(account));
  // What was typed before the page went away and came back (sendForm.ts); never a password or a preview.
  const [restored] = useState(() => savedSendForm(profileId, selected?.id ?? "", setting));
  const nameHistory = useRef(restored?.nameHistory ?? new Map<string, string>()).current;
  const [mode, setMode] = useState<"single" | "multiple">(restored?.mode ?? "single");
  const [single, setSingle] = useState<Entry>(() => restored?.single ?? entry());
  const [rows, setRows] = useState<Entry[]>(() => restored ? [...restored.rows] : [entry(), entry()]);
  const [memo, setMemo] = useState(restored?.memo ?? "");
  // Set when a lock released the key while this form was open: the form stays and asks for the password.
  const [lockedNotice, setLockedNotice] = useState(false);
  const [picker, setPicker] = useState<string | null>(null);
  const [max, setMax] = useState<MaxQuote>(restored?.max ?? null);
  const [review, setReview] = useState<Review | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [txState, setTxState] = useState<TxState>({ kind: "waiting" });
  const [watchStopped, setWatchStopped] = useState(false);
  const [watchRound, setWatchRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  // A send that failed with its signed transaction kept: it may be sent again, or dropped.
  const [kept, setKept] = useState(false);
  // A second screen must reflect the result when the original submission finishes.
  const reminders = useMemo(() => selected?.kind === "phrase" ? operations?.reminders?.() : undefined,
    [operations, profileId, selected?.id, selected?.kind, account]);
  const unknown = reminders?.unresolved ?? (selected !== null && unresolvedSend(selected.address, chain) !== undefined);
  const [copied, setCopied] = useState("");
  // Shown only if this wallet still uses a pre-migration per-wallet password.
  const [legacyPasswordNeeded, setLegacyPasswordNeeded] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const accountNow = useRef(operations);
  accountNow.current = operations;
  const link = useRef<PqLink | null>(null);
  const signed = useRef<number | null>(null);
  // The network's coin as the wallet writes it ("tROOT" on the test network): decided by the chain, never by the node's own word for its token.
  const symbol = nativeTicker(net, setting);
  const walletId = selected?.id ?? "";
  const [, relock] = useState(0);
  const reviewNow = useRef<Review | null>(null);
  reviewNow.current = review;
  const sentNow = useRef(false);
  sentNow.current = sent !== null;
  const unknownNow = useRef(false);
  unknownNow.current = unknown;
  const locked = selected !== null && pqKeyFor(walletId) === undefined;
  // The form asked for the lock to close the screen at every step but a sent transaction's outcome.
  const askNow = useOnLock(sent ? "keep" : "stay");

  // A lock (the holder's, the inactivity lock, a switch) shows at once: the wallet asks for its password again.
  // The form stays where it is with what was typed. A review is dropped, since the plugin wipes its draft with
  // the key, and a signed transaction kept after a failed send goes the same way; a step in progress ends by
  // itself and a sent transaction's outcome stays on screen.
  useEffect(() => subscribeLocks(() => {
    relock(count => count + 1);
    if (sentNow.current) return;
    reminders?.invalidate();
    if (working.current) return;
    setLockedNotice(true);
    const held = reviewNow.current;
    if (held) { setReview(null); setKept(false); void releaseDraft(held.draft).catch(() => undefined); }
    if (signed.current !== null) {
      const handle = signed.current; signed.current = null;
      void releaseSigned(handle).catch(() => undefined);
      // After an answer that never came the node may hold the transaction: nothing is promised.
      setError(unknownNow.current ? MAY_HAVE_BEEN_RECEIVED : "Nothing was sent.");
    }
    askNow("stay");
  }), [askNow, reminders]);

  // The details are kept in memory while this page is open, so that a gate that closes and reopens the page
  // does not empty them (sendForm.ts). A sent transfer ends them.
  useEffect(() => {
    if (!selected) return;
    if (sent) clearSendForm(); else saveSendForm(profileId, selected.id, setting, { mode, single, rows, memo, max, nameHistory });
  }, [profileId, selected, setting, sent, mode, single, rows, memo, max, nameHistory]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Closing the link drops every draft and signed transaction made on it, natively.
      if (link.current) void closeLink(link.current.link);
      link.current = null;
    };
  }, []);

  useEffect(() => {
    setLegacyPasswordNeeded(false);
  }, [profileId, selected?.id]);

  // The navigation callback can change on every render. Only its availability matters here.
  const assets = onAssets && selected?.kind === "phrase" ? operations?.assetBalances : undefined;
  const readAssetHint = useCallback(async () => assets ? (await assets()).some(item => item.balance > 0n) : false,
    [assets, net, profileId, walletId, selected?.address]);
  const { value: hasCustomAssets } = useOperationRead(readAssetHint, "", height, { discardOnError: true, resetOnChange: true });

  // Where the sent transaction stands, read from the indexer until it is final (or the network has no finality), or until
  // the watch gives up: then the screen says so, and "Check again" starts it over.
  useEffect(() => {
    if (!sent) return;
    const reader = heartwoodOf(net)?.reader;
    if (!reader) return;
    setWatchStopped(false);
    // Reads every 4 s for a minute, then every 10 s, for 30 minutes: finality can come 14.4 minutes after inclusion.
    return watchFinality({
      read: () => transactionState(reader, sent.address, sent.id),
      onState: state => {
        setTxState(state);
        if (state.kind !== "waiting" && reminders?.unresolved) void reminders.included(sent.id);
      },
      onStopped: () => setWatchStopped(true),
    });
  }, [sent, net, watchRound, reminders]);

  // Number the complete list before filtering out tracked wallets or the sender.
  const walletChoices = useMemo(() => {
    const labels = localDisplayNames(wallets, "Wallet");
    return wallets.map(wallet => ({ ...wallet, name: labels.get(wallet.id) ?? wallet.name }));
  }, [wallets]);
  const contactChoices = useMemo(() => {
    const labels = localDisplayNames(contacts, "Contact");
    return contacts.map(entry => ({ ...entry, name: labels.get(entry.id) ?? entry.name }));
  }, [contacts]);

  const entries: readonly Entry[] = mode === "single" ? [single] : rows;
  const details = JSON.stringify([mode, entries, memo]);
  const reminderBlocked = useReminderProtection(reminders, details);
  const recipients = useRecipientNames(entries, operations?.resolveName, text => addressProblem(net, text), {
    editing: !sent && !review, history: nameHistory, allEntries: [single, ...rows],
  });

  if (!selected) return <section className="simple-empty-page"><span className="simple-empty-icon"><Wallet2 size={27} /></span><h2>No wallet yet</h2><p>Create or import a wallet to send.</p></section>;
  if (selected.kind !== "phrase") return <section className="simple-empty-page"><span className="simple-empty-icon"><Wallet2 size={27} /></span><h2>{selected.name} cannot send</h2><p>This wallet tracks an address without its key. To send from it, delete it and import its recovery phrase as a wallet.</p></section>;

  const memoTooLong = bytes(memo.trim()) > TRANSFER_LIMITS.maxMemoBytes;
  const needsAddress = !recipients.ready;
  const needsAmount = entries.some(row => !row.amount.trim());
  const senderLabel = walletChoices.find(wallet => wallet.id === selected.id)?.name ?? selected.name;
  const senders = walletChoices.filter(wallet => wallet.kind === "phrase");
  const own = senders.filter(wallet => wallet.address !== selected.address);
  const tracked = walletChoices.filter(wallet => wallet.kind === "watch");
  const groups: RecipientGroup[] = [
    ...(own.length ? [{ label: "My wallets", items: own }] : []),
    ...(tracked.length ? [{ label: "Tracked wallets", items: tracked }] : []),
    { label: "Contacts", items: contactChoices },
  ];
  const changeSender = (id: string) => {
    if (busy || fromPending || !onFrom || id === walletId || !senders.some(wallet => wallet.id === id)) return;
    // Explicit switches keep typed details. The new wallet must calculate its own amount and build its own draft.
    if (!savedSendForm(profileId, id, setting)) {
      saveSendForm(profileId, id, setting, { mode, single: max ? { ...single, amount: "" } : single, rows, memo, max: null, nameHistory });
    }
    onFrom(id);
  };
  const editing = () => { setPicker(null); setError(""); };
  const refreshMax = () => {
    if (!max) return;
    setSingle(current => ({ ...current, amount: "" }));
    setMax("refresh");
  };
  const updateRow = (id: string, field: "recipient" | "amount", value: string) => setRows(current => current.map(row => row.id === id ? { ...row, [field]: value } : row));
  const recipientField = (row: Entry, index?: number) => <RecipientField
    sender={{ ...selected, name: senderLabel }}
    row={row} number={index === undefined ? undefined : index + 1} groups={groups} privateMode={privateMode} net={net}
    recipients={recipients} open={picker === row.id} toggle={() => setPicker(picker === row.id ? null : row.id)}
    onAddress={value => {
      editing();
      if (index === undefined) {
        refreshMax();
        setSingle(current => ({ ...current, recipient: value }));
      } else updateRow(row.id, "recipient", value);
    }} />;
  // A change of a field after a review needs a new one: the screen is the details again, with no draft.
  // `unknown` stays: dropping a review settles nothing about a try that got no answer.
  const dropReview = async (current: Review | null) => { setReview(null); setKept(false); if (current) await releaseDraft(current.draft); };

  async function step(run: () => Promise<void>, refresh?: AbortSignal) {
    if (working.current || sending.has(account)) return;
    // An automatic quote may run while the holder types. It never opens a key
    // or advances to review, and a new edit cancels it.
    if (refresh) return run();
    working.current = true;
    setBusy(true); setError(""); setStatus("Working with the network…");
    try { await run(); } finally { working.current = false; if (mounted.current) setBusy(false); }
  }

  async function spendableBalance(quoting = false): Promise<bigint> {
    const unavailable = "The available balance could not be checked.";
    let amount: bigint | undefined;
    try { amount = await operations?.balance(); }
    catch {
      // An account read may include private details. Only show a fixed message.
      throw new Error(quoting ? "Balance unavailable." : unavailable);
    }
    if (typeof amount !== "bigint" || amount < 0n || amount >= 1n << 128n) throw new Error(unavailable);
    return amount;
  }

  function requireFunds(available: bigint, required: bigint) {
    if (available < required) {
      const message = nativeSentenceFor("NotSent", { refusal: "insufficient_balance" }, "send")!;
      throw new Error(message.replace("ROOT", symbol));
    }
  }

  const prepare = (fillMax = false, refresh?: AbortSignal) => step(async () => {
    const beforeLock = lockCount();
    const stillOpen = () => mounted.current && lockCount() === beforeLock && identityChecked(net) && operations === accountNow.current
      && (!refresh || (!refresh.aborted && !working.current));
    const useMax = mode === "single" && (fillMax || max !== null);
    if (!refresh) setPicker(null);
    // A failed calculation must never leave a previous amount ready for review.
    if (fillMax && !refresh) {
      setSingle(current => ({ ...current, amount: "" }));
      setMax(null);
    }
    // Nothing is built through a connection whose chain identity a failed read left unchecked.
    if (!identityChecked(net) || needsAddress) return;
    // An earlier try of this address that got no answer is looked up first: nothing new is drafted before the chain is asked.
    if (reminders && !fillMax && !refresh && (!await reminders.review(formKey(entries, memo)) || !stillOpen())) return;
    const earlier = reminders ? undefined : unresolvedSend(selected.address, chain);
    const reader = heartwoodOf(net)?.reader;
    if (earlier !== undefined && reader) {
      let state: TxState;
      try { state = await transactionState(reader, selected.address, earlier); }
      catch (reason) { if (stillOpen()) setError(keepUncertainty(pqErrorText(reason, "The transfer could not be prepared.", symbol), true)); return; }
      if (!stillOpen()) return;
      if (state.kind !== "waiting") {
        // The chain answered for that transaction: it is settled, and this press drafts nothing.
        settleUnresolved(selected.address, earlier, chain);
        setError(sentenceFor("NotSent", { refusal: "already_confirmed" }, "send")!);
        return;
      }
    }
    let pendingDraft: number | undefined;
    try {
      // Transfer amounts are fixed-width u128 values. One base unit gives the exact fee for
      // this recipient, memo and signer without risking an overflow from adding the fee.
      if (recipients.listNotice && !fillMax) setStatus(recipients.listNotice);
      const addressed = recipients.named && !fillMax ? await recipients.prepare(stillOpen) : recipients.payments;
      if (!stillOpen()) return;
      if (!addressed) { refreshMax(); return; }
      const paymentsToBuild = fillMax ? [{ ...addressed[0], amount: await formatBaseUnits("1") }] : addressed;
      const outputs = await transferOutputs(paymentsToBuild, text => addressProblem(net, text), symbol);
      if (!stillOpen()) return;
      if (memoTooLong) throw new Error(`A memo holds at most ${TRANSFER_LIMITS.maxMemoBytes} bytes. Some characters use more than one byte.`);
      const pin = trustedChain(setting);
      if (pin === null) throw new Error("This network's chain is not confirmed yet. Confirm the network first.");
      let key = pqKeyFor(walletId);
      if (!key) {
        if (refresh) return;
        const place = { index: selected.index ?? 0, address: selected.address };
        const oldPassword = legacyPasswordNeeded ? (passwordField.current?.value ?? "") : undefined;
        if (passwordField.current) passwordField.current.value = "";
        if (legacyPasswordNeeded && !oldPassword) {
          throw new Error(`Enter the previous password of ${senderLabel} to update it to your profile password.`);
        }
        setStatus("Opening the wallet…");
        const before = lockCount();
        await afterPaint();
        if (lockCount() !== before) throw new Error("The profile locked before the key opened. Nothing was signed.");
        if (!mounted.current) return;
        try {
          key = legacyPasswordNeeded
            ? await openLegacyVaultKey(walletId, profileId, oldPassword!, place)
            : await openVaultKey(walletId, profileId, place);
        } catch (unlockError) {
          if (unlockError instanceof PqError && unlockError.code === "LegacyWalletPasswordRequired") {
            setLegacyPasswordNeeded(true);
          }
          throw unlockError;
        }
        setLegacyPasswordNeeded(false);
        relock(count => count + 1);
        setLockedNotice(false);
        setStatus("Working with the network…");
      }
      if (!stillOpen()) return;
      if (!link.current) {
        const opened = await openLink(profileId);
        if (!stillOpen()) { void closeLink(opened.link); return; }
        link.current = opened;
      }
      const form = formKey(entries, memo);
      const signing = signer ? await signer() : undefined;
      if (!stillOpen()) return;
      const made = await draftTransfer(link.current.link, signing ?? key.handle, outputs, memo);
      pendingDraft = made.draft;
      if (!stillOpen()) return;
      const problem = previewProblem(made.preview, outputs, memo, selected.address, pin, link.current, symbol);
      if (problem) throw new Error(`${problem} Nothing was signed.`);
      const networkFee = checkedFee(made.preview);
      const spendable = await spendableBalance(useMax);
      if (!stillOpen()) return;
      if (useMax) {
        const amount = spendable - networkFee;
        if (amount <= 0n) throw new Error("The available balance does not cover the network fee and a transfer.");
        // Review uses a new draft for the actual payment. Never advance with an amount
        // that changed after the user pressed Review, even if the new fee is lower.
        if (fillMax || !max || max === "refresh" || max.fee !== made.preview.fee || amount.toString() !== outputs[0].amount) {
          const display = await formatBaseUnits(amount.toString());
          if (!stillOpen()) return;
          setSingle(current => ({ ...current, amount: display }));
          setMax({ fee: made.preview.fee, height, balance });
          if (!fillMax) setError(keepUncertainty(MAX_CHANGED, unknownNow.current));
          else if (unknownNow.current) setError(MAY_HAVE_BEEN_RECEIVED);
          return;
        }
      }
      // All outputs must be funded before the sender receives any credits back.
      let sum = 0n;
      let returned = 0n;
      for (const line of made.preview.operation.outputs) {
        const amount = BigInt(line.amount);
        sum += amount;
        if (line.address === made.preview.sender) returned += amount;
      }
      const requiredUnits = sum + networkFee;
      requireFunds(spendable, requiredUnits);
      const requiredText = formatBaseUnits(requiredUnits.toString());
      const [payments, paid, fee, floor, required, netDebit] = await Promise.all([
        Promise.all(made.preview.operation.outputs.map(line => formatBaseUnits(line.amount))),
        formatBaseUnits(sum.toString()), formatBaseUnits(made.preview.fee), formatBaseUnits(made.preview.feeFloor),
        requiredText, returned === 0n ? requiredText : formatBaseUnits((requiredUnits - returned).toString()),
      ]);
      if (!stillOpen()) return;
      pendingDraft = undefined;
      setReview({ draft: made.draft, preview: made.preview, outputs, requiredUnits, form, memo: memo.trim(), shown: { payments, sum: paid, fee, floor, required, netDebit } });
      if (unknownNow.current) setError(MAY_HAVE_BEEN_RECEIVED);
    } catch (reason) {
      if (refresh && !stillOpen()) return;
      if (useMax && stillOpen()) {
        setSingle(current => ({ ...current, amount: "" }));
        setMax(null);
      }
      setError(keepUncertainty(pqErrorText(reason, "The transfer could not be prepared.", symbol), unknownNow.current));
    } finally {
      if (pendingDraft !== undefined) await releaseDraft(pendingDraft);
    }
  }, refresh);

  const confirm = () => step(async () => {
    if (!review || !link.current || (recipients.named && recipients.blocked)) return;
    // The preview belongs to one form. Anything else was changed since: no signing, a new review.
    if (formKey(entries, memo) !== review.form) {
      await dropReview(review);
      setError("The details changed after the preview. Nothing was signed: review the transfer again.");
      return;
    }
    const problem = previewProblem(review.preview, review.outputs, review.memo, selected.address, trustedChain(setting), link.current, symbol);
    if (problem) { await dropReview(review); setError(`${problem} Nothing was signed.`); return; }
    const before = lockCount();
    const active = () => mounted.current && before === lockCount() && identityChecked(net) && operations === accountNow.current;
    const changed = "The wallet or connection changed. Review the transfer again.";
    try {
      if (!active()) throw new Error(changed);
      const available = await spendableBalance();
      if (!active()) throw new Error(changed);
      requireFunds(available, review.requiredUnits);
    } catch (reason) {
      await dropReview(review);
      setError(keepUncertainty(pqErrorText(reason, changed, symbol), unknownNow.current));
      return;
    }
    if (recipients.named) {
      setStatus(recipients.listNotice || "Checking registered names…");
      const unchanged = await recipients.verify(active);
      if (!active()) {
        await dropReview(review);
        setError(keepUncertainty(changed, unknownNow.current));
        return;
      }
      if (!unchanged) { refreshMax(); return; }
    }
    await submitOnce(account, async () => {
      if (!reminders) return signAndSubmit(review);
      const started = await reminders.sign(review.form, review.preview.id, async () => {
        if (active()) await signAndSubmit(review);
        else if (mounted.current) await dropReview(review);
      });
      if (!started && mounted.current) await dropReview(review);
    });
  });

  async function signAndSubmit(review: Review) {
    askNow("keep");
    let id: string;
    try {
      // The plugin signs this draft only and reads the signed bytes back: a difference from the preview
      // refuses here (`PreviewMismatch`), and nothing is sent.
      const made = await signDraft(review.draft);
      signed.current = made.signed;
      id = made.id;
      if (id !== review.preview.id) throw new Error("The signed transaction is not the one that was shown, so it was not sent.");
    } catch (reason) {
      askNow("stay");
      if (signed.current !== null) { await releaseSigned(signed.current); signed.current = null; }
      await dropReview(review);
      setError(pqErrorText(reason, "The transaction could not be signed.", symbol));
      return;
    }
    await sendSigned(id, review);
  }

  /** Sends the signed transaction; a failure keeps it for another try, or says to review again. */
  async function sendSigned(id: string, from: Review) {
    const handle = signed.current;
    if (handle === null || !link.current) return;
    const address = selected!.address;
    const previous = reminders ? undefined : unresolvedSend(address, chain);
    if (!reminders) holdUnresolved(address, id, chain);
    setStatus("Sending to the network…");
    try {
      if (reminders) {
        const send = () => submitSigned(handle);
        const transmitted = kept ? await reminders.retry(id, send) : await reminders.submit(id, send);
        if (!transmitted) {
          signed.current = null;
          await releaseSigned(handle);
          if (mounted.current) { askNow("stay"); await dropReview(null); }
          return;
        }
        if (!mounted.current) return;
      } else await submitSigned(handle);
    } catch (reason) {
      if (reminders && !mounted.current) return;
      if (sendWasAdmitted(reason)) {
        await releaseSigned(handle);
      } else {
        if (!reminders && !sendOutcomeUnknown(reason) && unresolvedSend(address, chain) === id) {
          if (previous !== undefined) holdUnresolved(address, previous, chain);
          else settleUnresolved(address, id, chain);
        }
        const outstanding = reminders ? undefined : unresolvedSend(address, chain);
        const maybeSent = reminders?.unresolved ?? (outstanding !== undefined);
        if (sendNeedsNewDraft(reason)) {
          await releaseSigned(handle); signed.current = null;
          askNow("stay");
          await dropReview(null);
          setError(keepUncertainty(pqErrorText(reason, "The network did not take the transaction.", symbol), maybeSent));
        } else {
          // Retrying only these signed bytes cannot apply the same payment twice.
          setKept(true);
          // The first timeout already explains this retry. Also warn about any earlier unanswered payment.
          const earlier = maybeSent && (reminders ? unknown || !sendOutcomeUnknown(reason) : previous !== undefined || outstanding !== id);
          setError(keepUncertainty(pqErrorText(reason, "The transaction could not be sent.", symbol), earlier));
        }
        return;
      }
    }
    signed.current = null;
    if (!reminders) settleUnresolved(address, id, chain);
    setReview(null); setKept(false);
    setSent({ id, address, netDebit: from.shown.netDebit });
    setTxState({ kind: "waiting" });
    void onChanged().catch(() => undefined);
  }

  const resend = () => step(async () => {
    if (review) await submitOnce(account, () => sendSigned(review.preview.id, review));
  });

  const cancelSend = async () => {
    if (signed.current !== null) { await releaseSigned(signed.current); signed.current = null; }
    askNow("stay");
    await dropReview(review);
    // After an answer that never came the node may hold the transaction: nothing is promised.
    setError(unknown ? (reminders ? "" : MAY_HAVE_BEEN_RECEIVED) : "Nothing was sent.");
  };

  const exit = () => { clearSendForm(); onExit(); };
  const copy = (text: string, label: string) => { void navigator.clipboard.writeText(text).then(() => setCopied(label), () => setCopied("Clipboard unavailable")); };

  const stage = sent ? 2 : review ? 1 : 0;
  const notice = !busy && !sent && submitting ? SUBMITTING : error || (!reminders && !busy && !sent && unknown ? MAY_HAVE_BEEN_RECEIVED : "");
  const ready = !needsAddress && !needsAmount && !memoTooLong;
  const askLegacyPassword = locked && legacyPasswordNeeded;

  return <Flow title="Send a transfer" steps={[{ id: "details", title: "Details" }, { id: "review", title: "Review" }, { id: "result", title: "Result" }]} current={stage} onExit={busy ? undefined : exit} exitLabel={sent ? "Close" : "Cancel"}>
    <fieldset disabled={busy} className={`flow-form transaction-fields${stage === 0 ? " send-details" : ""}`}>
      <TransactionReminderNotice gate={reminders} stage={sent ? "sent" : kept ? "retry" : review ? "review" : "details"}
        form={details} privateMode={privateMode} disabled={busy || submitting} ready={ready}
        onActivity={onActivity} onReview={() => void prepare()} />
      {stage === 0 && <>
        <div className="field send-source">
          <div className="display-field">
            <span className="wallet-avatar" aria-hidden="true"><WalletIcon name={selected.name} value={selected.icon} /></span>
            <div><span>From</span>{onFrom && senders.length > 1
              ? <select aria-label="From wallet" disabled={fromPending} value={walletId} onChange={event => changeSender(event.target.value)}>
                {senders.map(wallet => <option value={wallet.id} key={wallet.id}>{wallet.name}{privateMode ? "" : ` · ${shortAddress(wallet.address)}`}</option>)}
              </select>
              : <strong>{senderLabel}</strong>}</div>
            <small>{privateMode ? "••••" : readBalance === null ? "Updating…" : balance === undefined ? "Balance unavailable" : `${formatAmount(net, balance)} available`}</small>
          </div>
          {!privateMode && balance !== undefined && <small>{height === undefined ? "Read from the network." : `Read at block ${height.toLocaleString("en")}.`} The network fee is paid on top of what you send. Recent transfers may not appear in this balance yet.</small>}
        </div>
        <div className="send-to">
          <h3>Who are you sending to?</h3>
          <div className="segmented" role="group" aria-label="Transfer type">
            <button type="button" aria-pressed={mode === "single"} className={mode === "single" ? "selected" : ""} onClick={() => { editing(); setMode("single"); }}>One recipient</button>
            <button type="button" aria-pressed={mode === "multiple"} className={mode === "multiple" ? "selected" : ""} onClick={() => { editing(); refreshMax(); setMode("multiple"); }}>Multiple recipients</button>
          </div>
        </div>
        {hasCustomAssets && onAssets && <p className="flow-note">This wallet also holds IceRoot native assets. <button type="button" className="text-link" onClick={onAssets}>Send from Assets <ArrowRight size={14} /></button></p>}
        {mode === "single" ? <>
          {recipientField(single)}
          <div className="field">
            <label htmlFor="send-amount">Amount</label>
            <MaxAmount quote={max} ticker={symbol} disabled={needsAddress || memoTooLong || !operations || submitting || busy || !!fromPending} unlocked={!locked}
              recipient={recipients.rows[0].address} memo={memo} height={height} balance={balance}
              privateMode={privateMode} onMax={refresh => void prepare(true, refresh)}>
              <div className="amount-input"><input id="send-amount" aria-label={`Amount in ${symbol}`} inputMode="decimal" maxLength={60}
                value={single.amount} onChange={event => {
                  editing(); setMax(null); setSingle(current => ({ ...current, amount: event.target.value }));
                }} placeholder="0.00" /><span>{symbol}</span></div>
            </MaxAmount>
          </div>
        </> : <div className="flow-recipients">
          <MultipleMax />
          {!busy && recipients.checking && recipients.listNotice && <p role="status">{recipients.listNotice}</p>}
          <RecipientImport rows={rows} limit={TRANSFER_LIMITS.maxRecipients} decimals={net.token.decimals}
            resolve={operations?.resolveName} check={text => addressProblem(net, text)} onAdd={incoming => {
              editing();
              const added = incoming.map(row => ({ ...entry(), ...row }));
              setRows(before => [...before.filter(filled), ...added]);
            }} />
          {rows.map((row, index) => <div className="flow-recipient" key={row.id}>
            <div className="flow-recipient-heading">
              <span>Recipient {index + 1}</span>
              <button type="button" className="icon-button" disabled={rows.length === 1} aria-label={`Remove recipient ${index + 1}`}
                onClick={() => { editing(); setRows(current => current.filter(item => item.id !== row.id)); }}><X size={16} /></button>
            </div>
            {recipientField(row, index)}
            <label className="field"><span>Amount · {symbol}</span><input inputMode="decimal" aria-label={`Amount in ${symbol} for recipient ${index + 1}`}
              maxLength={60} value={row.amount} onChange={event => { editing(); updateRow(row.id, "amount", event.target.value); }} placeholder="0.00" /></label>
          </div>)}
          <button type="button" className="text-link" disabled={rows.length >= TRANSFER_LIMITS.maxRecipients}
            onClick={() => { editing(); setRows(current => current.length < TRANSFER_LIMITS.maxRecipients ? [...current, entry()] : current); }}>
            <Plus size={15} /> Add recipient
          </button>
        </div>}
        <div className="field">
          <label htmlFor="send-memo">Memo <em>optional</em></label>
          <textarea id="send-memo" aria-describedby="send-memo-help" rows={2} value={memo} onChange={event => { editing(); refreshMax(); setMemo(event.target.value); }} placeholder="A note for this transfer" />
          <small id="send-memo-help">Memos are public. Keep personal details out. <span>{bytes(memo.trim())} of {TRANSFER_LIMITS.maxMemoBytes} bytes</span></small>
        </div>
        {memoTooLong && <p className="flow-error" role="alert">A memo holds at most {TRANSFER_LIMITS.maxMemoBytes} bytes. Some characters use more than one byte.</p>}
        {lockedNotice && locked && <p className="flow-note" role="status">Your details are kept. Click Review transaction to continue.</p>}
        {askLegacyPassword && <label className="field"><span>Previous password of {senderLabel}</span><input ref={passwordField} type="password" autoComplete="off" /><small>Enter this wallet’s previous password once to update it to your profile password.</small></label>}
        <div className="send-review">
          <p className="flow-note">Check the address, amount and network fee on the next step. Nothing is sent before you confirm.</p>
          <button className="button button-primary" disabled={submitting || reminderBlocked || !ready} onClick={() => void prepare()}>Review transaction <ArrowRight size={16} aria-hidden="true" /></button>
        </div>
      </>}
      {stage === 1 && review && <div className="transfer-review">
        <div className="transfer-total"><span className="flow-symbol"><ArrowUpRight size={24} /></span><span className="eyebrow">TRANSFER AMOUNT</span><strong>{review.shown.sum} {symbol}</strong><span>{review.preview.operation.outputs.length} {review.preview.operation.outputs.length === 1 ? "recipient" : "recipients"} · one transaction</span></div>
        <p className="flow-intro">This is exactly what you sign:</p>
        <dl className="flow-facts" aria-label="What you sign">
          <div><dt>Operation</dt><dd>Transfer of {symbol}</dd></div>
          <div><dt>Transaction id</dt><dd><code>{review.preview.id}</code></dd></div>
          <div><dt>From</dt><dd><code>{review.preview.sender}</code></dd></div>
          {review.preview.operation.outputs.map((line, index) => <div key={index}><dt>{review.preview.operation.outputs.length === 1 ? "To" : `To (${index + 1})`}</dt><dd><RecipientAddress name={recipients.named ? recipients.reviewed?.[index]?.name : undefined} address={safeText(line.address)} /><small>{review.shown.payments[index]} {symbol} · {line.amount} base units</small></dd></div>)}
          <div><dt>Memo</dt><dd>{review.preview.memo === "" ? "No memo" : safeText(review.preview.memo)}{review.preview.memo !== "" && <small>{bytes(review.preview.memo)} bytes, shown exactly as signed</small>}</dd></div>
          <div><dt>Network fee</dt><dd>{review.shown.fee} {symbol}<small>The network's fee floor ({review.shown.floor} {symbol}); this wallet pays the floor.</small></dd></div>
          <div><dt>Nonce</dt><dd>{review.preview.nonce}</dd></div>
          <div><dt>Network</dt><dd>{safeText(review.preview.network)} · chain {review.preview.chainId}</dd></div>
          <div><dt>Required balance</dt><dd>{review.shown.required} {symbol}</dd></div>
          <div><dt>Net debit</dt><dd>{review.shown.netDebit} {symbol}</dd></div>
        </dl>
        {!kept && recipients.named && recipients.warning}
        {kept
          ? <div className="flow-actions"><button className="button button-secondary" onClick={() => void cancelSend()}>Do not send</button><button className="button button-primary" disabled={submitting} onClick={() => void resend()}>Send again</button></div>
          : <div className="flow-actions"><button className="button button-secondary" onClick={() => { void dropReview(review); setError(unknown ? MAY_HAVE_BEEN_RECEIVED : ""); }}>Edit details</button><button className="button button-primary" disabled={submitting || (recipients.named && recipients.blocked)} onClick={() => void confirm()}>Sign and send</button></div>}
      </div>}
      {stage === 2 && sent && <div className="flow-result send-result" role="status">
        <h3>{stateText(txState)}</h3>
        <code>{sent.id}</code>
        {watchStopped && <WatchStopped onAgain={() => setWatchRound(round => round + 1)} />}
        <p>{txState.kind === "waiting"
          ? `If included, ${sent.netDebit} ${symbol} will leave the account, fee included.`
          : `${sent.netDebit} ${symbol} left the account, fee included.`}</p>
        <div className="flow-actions">
          <button className="button button-secondary" onClick={() => copy(sent.id, "Transaction id copied")}><Copy size={16} /> Copy id</button>
          {onActivity && <button className="button button-secondary" onClick={onActivity}>View activity <ArrowRight size={16} /></button>}
          <button className="button button-primary" onClick={exit}>Done</button>
        </div>
        {copied && <p role="status">{copied}</p>}
      </div>}
      {busy && <p role="status">{status}</p>}
      {notice && <p className="flow-error" role="alert">{notice}</p>}
    </fieldset>
  </Flow>;
}
