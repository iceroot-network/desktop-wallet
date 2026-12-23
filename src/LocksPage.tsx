// Locks: units held by the network for someone until a time (time locks) or until a secret is shown (hash locks). The
// account sees the locks it can claim, the locks it made, and makes new ones. Reading is from the node; every transaction
// goes through the wallet's own review and signing. A new secret exists only in this page's memory: it is shown once,
// to be copied, and is never saved or logged.

import { useEffect, useRef, useState } from "react";
import { ArrowRight, CalendarClock, Inbox, KeyRound } from "lucide-react";
import { errorText } from "./network";
import { CLAIM_MAX, htlcClaimRequest, htlcLockRequest, htlcRefundRequest, ROOT_ASSET_ID, shownAsset, timeLockClaimRequest, timeLockTransferRequest, type AssetRef } from "./assetOps";
import { unlockText } from "./activityDetail";
import { readAccountLocksFrom, readLock, slotAt, type AccountLock, type AssetRelease } from "./chainReads";
import { pqCommand, pqErrorText } from "./pqKeys";
import { AssetSelect, Confirm, Facts, Field, Loading, Memo, Note, RecipientField, RequestFlow, Section, Unavailable, useChain, useHeldAssets, useRelease, type DataProps } from "./requestKit";
import { useRecipientNames } from "./recipientNames";
import { RecipientImport } from "./RecipientImport";
import { filled } from "./recipientList";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import { resolveLocalTime, scheduleTimeMs, toLocalInput, toUtcInput, type TimeInputZone } from "./localTime";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import "./lock-swap.css";

type View =
  | { kind: "home" }
  | { kind: "time-lock" }
  | { kind: "htlc-lock" }
  | { kind: "claim"; locks: readonly AccountLock[] }
  | { kind: "htlc-claim"; lock: AccountLock }
  | { kind: "htlc-refund"; lock: AccountLock };

const refOf = (lock: AccountLock): AssetRef => ({ id: lock.asset.id, symbol: lock.asset.symbol, decimals: lock.asset.decimals });
/** A lock as the holder reads it: a lock of the native asset is written with the network's ticker (by the asset's id, never its symbol). */
const shownLock = (lock: AccountLock, ticker: string): AccountLock => ({ ...lock, asset: shownAsset(lock.asset, ticker) });
const lockLine = (lock: AccountLock) => `${exactAmount(lock.amount, lock.asset.decimals)} ${safe(lock.asset.symbol)}`;

export function LocksPage(props: DataProps) {
  const [view, setView] = useState<View>({ kind: "home" });
  const [refresh, setRefresh] = useState(0);
  const back = () => { setView({ kind: "home" }); setRefresh(value => value + 1); };
  const data = { ...props, onExit: back, revision: (props.revision ?? 0) + refresh };
  const { release } = useRelease(props.operations);
  if (release && !release.timeLocks && !release.htlc) return <Unavailable title="Locks" what="time locks or hash locks" onExit={props.onExit} />;
  switch (view.kind) {
    case "time-lock": return <TimeLockFlow {...data} />;
    case "htlc-lock": return <HtlcLockFlow {...data} />;
    case "claim": return <TimeLockClaimFlow {...data} locks={view.locks} />;
    case "htlc-claim": return <HtlcClaimFlow {...data} lock={view.lock} />;
    case "htlc-refund": return <HtlcRefundFlow {...data} lock={view.lock} />;
    default: return <LocksHome {...data} onView={setView} />;
  }
}

/**
 * The locks of one role. The node lists a hundred at a time and the first read takes three pages: what is beyond them is
 * reached with "Show more", and the screen says how many are shown of how many there are, so a lock outside the page
 * is never silently missing.
 */
function useLockList(props: DataProps, deps: readonly unknown[], role: "sender" | "recipient", failure: string) {
  const address = props.operations.wallet().address;
  const { ticker } = props.operations;
  const first = useChain(props.operations, deps, reader => readAccountLocksFrom(reader, address, { role }), failure);
  const [more, setMore] = useState<{ locks: AccountLock[]; next: number | null; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  // A new first read (another height, a refresh, another account) starts the list again.
  useEffect(() => { setMore(null); setProblem(""); }, [first.data]);
  const locks = first.data ? [...first.data.locks, ...(more?.locks ?? [])] : null;
  const next = more ? more.next : first.data?.next ?? null;
  const total = more ? more.total : first.data?.total ?? 0;
  const showMore = async () => {
    if (next === null || busy) return;
    setBusy(true); setProblem("");
    try {
      const page = await props.operations.read(reader => readAccountLocksFrom(reader, address, { role }, next));
      setMore(before => ({ locks: [...(before?.locks ?? []), ...page.locks], next: page.next, total: page.total }));
    } catch (reason) { setProblem(errorText(reason, failure)); } finally { setBusy(false); }
  };
  return { data: locks?.map(lock => shownLock(lock, ticker)) ?? null, error: first.error, next, total, busy, problem, showMore };
}

/** What is shown of how many, and the way to the rest: only when the node has more than the page on screen. */
function MoreLocks({ list }: { list: ReturnType<typeof useLockList> }) {
  if (list.next === null || !list.data) return null;
  return <>
    <p className="flow-note" role="status">Showing {list.data.length} of {list.total}.</p>
    <button className="button button-secondary" disabled={list.busy} onClick={() => { void list.showMore(); }}>{list.busy ? "Reading…" : "Show more locks"}</button>
    {list.problem && <p className="flow-error" role="alert">{list.problem}</p>}
  </>;
}

function LocksHome({ onView, ...props }: DataProps & { onView: (view: View) => void }) {
  const address = props.operations.wallet().address;
  const { ticker } = props.operations;
  const deps = [address, props.height, props.revision, ticker];
  const incoming = useLockList(props, deps, "recipient", "The locks you can claim could not be read.");
  const outgoing = useLockList(props, deps, "sender", "The locks you made could not be read.");
  const { release } = useRelease(props.operations);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const timeLocks = (incoming.data ?? []).filter(lock => lock.kind === "time-lock");
  const hashLocks = (incoming.data ?? []).filter(lock => lock.kind === "htlc");
  const picked = timeLocks.filter(lock => chosen.includes(lock.id));
  const oneAsset = new Set(picked.map(lock => lock.asset.id)).size === 1;
  const noLocks = [incoming, outgoing].every(list => list.data?.length === 0 && list.next === null && !list.error);
  const shownAmount = (lock: AccountLock) => props.privateMode ? `•••• ${safe(lock.asset.symbol)}` : lockLine(lock);
  return <div className="operation-asset-panels exchange-page">
    <Section title="How should your payment unlock?">
      <div className="exchange-options">
        <button type="button" className="exchange-choice" aria-labelledby="time-choice" aria-describedby="time-help" disabled={release !== null && !release.timeLocks} onClick={() => onView({ kind: "time-lock" })}>
          <span className="exchange-icon"><CalendarClock aria-hidden="true" /></span>
          <strong id="time-choice">Lock until a time</strong>
          <span id="time-help">Pick when each recipient can claim their payment. You can’t take it back.</span>
          <ArrowRight aria-hidden="true" />
        </button>
        <button type="button" className="exchange-choice" aria-labelledby="hash-choice" aria-describedby="hash-help" disabled={release !== null && !release.htlc} onClick={() => onView({ kind: "htlc-lock" })}>
          <span className="exchange-icon"><KeyRound aria-hidden="true" /></span>
          <strong id="hash-choice">Lock with a hash</strong>
          <span id="hash-help">The recipient needs a secret to claim before the deadline. After expiry is final, you can take back an unclaimed payment.</span>
          <ArrowRight aria-hidden="true" />
        </button>
      </div>
      {release !== null && (!release.timeLocks || !release.htlc) && <Note>{release.timeLocks ? "Hash locks are not on yet" : "Time locks are not on yet"} on this network.</Note>}
    </Section>
    {noLocks ? <section className="panel exchange-empty">
      <Inbox size={26} aria-hidden="true" />
      <div>
        <h2>No open locks yet</h2>
        <Note>Payments you lock and payments waiting for you will appear here.</Note>
      </div>
    </section> : <>
      <Section title="Time locks for you">
        {(!incoming.data || incoming.error) && <Loading error={incoming.error} />}
        {incoming.data && !incoming.error && timeLocks.length === 0 && <Note>No time locks to claim.</Note>}
        {timeLocks.length > 0 && <ul className="operation-assets">{timeLocks.map(lock => <li key={lock.id}>
          <div>
            <strong>{shownAmount(lock)}</strong>
            <code>Asset {lock.asset.id}</code>
            <code>Lock {lock.id}</code>
            <small>From {props.privateMode ? "••••" : lock.sender} · {lock.claimableNow ? "ready to claim" : "not open yet"}</small>
          </div>
          <label className="operation-choice"><input type="checkbox" aria-label={`Claim ${shownAmount(lock)} from lock ${lock.id.slice(0, 8)}`} checked={chosen.includes(lock.id)} onChange={event => setChosen(before => event.target.checked ? [...before, lock.id] : before.filter(id => id !== lock.id))} /><span>Claim</span></label>
        </li>)}</ul>}
        {timeLocks.length > 0 && <button className="button button-primary" disabled={picked.length === 0 || !oneAsset || picked.length > CLAIM_MAX} onClick={() => onView({ kind: "claim", locks: picked })}>Claim the chosen locks</button>}
        {picked.length > 0 && !oneAsset && <Note>Claim the locks of one asset at a time.</Note>}
        {picked.length > CLAIM_MAX && <Note>One claim takes at most {CLAIM_MAX} locks: you chose {picked.length}. Untick some and claim the rest in another step.</Note>}
      </Section>
      <Section title="Hash locks for you">
        {incoming.data && !incoming.error && hashLocks.length === 0 && <Note>No hash locks to claim.</Note>}
        {hashLocks.length > 0 && <ul className="operation-assets">{hashLocks.map(lock => <li key={lock.id}>
          <div><strong>{shownAmount(lock)}</strong><code>Asset {lock.asset.id}</code><code>Lock {lock.id}</code><small>From {props.privateMode ? "••••" : lock.sender}</small></div>
          <button className="button button-secondary" aria-label={`Claim hash lock ${lock.id.slice(0, 8)}`} onClick={() => onView({ kind: "htlc-claim", lock })}>Claim</button>
        </li>)}</ul>}
        <MoreLocks list={incoming} />
      </Section>
      <Section title="Locks you made">
        {(!outgoing.data || outgoing.error) && <Loading error={outgoing.error} />}
        {outgoing.data && !outgoing.error && outgoing.data.length === 0 && <Note>You have no open locks.</Note>}
        {outgoing.data && outgoing.data.length > 0 && <ul className="operation-assets">{outgoing.data.map(lock => <li key={`${lock.id}-${lock.role}`}>
          <div>
            <strong>{lock.kind === "htlc" ? "Hash lock" : "Time lock"} · {shownAmount(lock)}</strong>
            <code>Asset {lock.asset.id}</code>
            <code>Lock {lock.id}</code>
            <small>To {props.privateMode ? "••••" : lock.recipient}</small>
            {lock.kind === "time-lock" && <OpenTime {...props} id={lock.id} release={release} />}
          </div>
          {lock.kind === "htlc" && <button className="button button-secondary" aria-label={`Take back hash lock ${lock.id.slice(0, 8)}`} onClick={() => onView({ kind: "htlc-refund", lock })}>Take back</button>}
        </li>)}</ul>}
        <MoreLocks list={outgoing} />
      </Section>
    </>}
  </div>;
}

function OpenTime({ id, release, ...props }: DataProps & { id: string; release: AssetRelease | null }) {
  const { data } = useChain(props.operations, [id], reader => readLock(reader, id), "");
  return data?.unlockSlot != null ? <small>Opens {unlockText(data.unlockSlot, release ?? undefined)}</small> : null;
}


type TimeLockRow = { readonly recipient: string; readonly amount: string; readonly when: string; readonly offsetMinutes?: number };

function TimeLockFlow(props: DataProps) {
  const { assets, error } = useHeldAssets(props);
  const { release, error: releaseError } = useRelease(props.operations);
  const [assetId, setAssetId] = useState(ROOT_ASSET_ID);
  const [zone, setZone] = useState<TimeInputZone>("local");
  const [rows, setRows] = useState<TimeLockRow[]>([{ recipient: "", amount: "", when: toLocalInput(Date.now() + 3_600_000) }]);
  const [memo, setMemo] = useState("");
  const asset = assets.find(item => item.id === assetId) ?? assets[0]!;
  const switchZone = (next: TimeInputZone) => {
    if (next === zone) return;
    setRows(before => before.map(row => {
      try {
        const ms = scheduleTimeMs(row.when, zone, row.offsetMinutes);
        return { ...row, when: next === "utc" ? toUtcInput(ms) : toLocalInput(ms), offsetMinutes: undefined };
      } catch {
        return { ...row, offsetMinutes: undefined };
      }
    }));
    setZone(next);
  };
  const slotOf = (row: TimeLockRow): number => {
    if (!release) throw new Error("The network clock has not been read yet. Try again in a moment.");
    const ms = scheduleTimeMs(row.when, zone, row.offsetMinutes);
    if (ms <= Date.now()) throw new Error("Choose a date and time in the future.");
    return slotAt(ms / 1000, release);
  };
  const rowReady = (row: TimeLockRow) => {
    if (row.recipient.trim() === "" || row.amount.trim() === "" || row.when === "") return false;
    try { scheduleTimeMs(row.when, zone, row.offsetMinutes); return true; } catch { return false; }
  };
  const change = (index: number, next: Partial<TimeLockRow>) => setRows(before => before.map((row, at) => at === index ? { ...row, ...next } : row));
  const names = useRecipientNames(rows, props.operations.resolveName, props.operations.addressCheck);
  return <RequestFlow {...props} title="Lock until a time" form={{ assetId, zone, rows, memo }} ready={!!release && rows.every(rowReady)}
    recipients={names} make={entries => timeLockTransferRequest(props.operations.platform, asset, entries.map((entry, index) => ({ ...entry, unlockSlot: slotOf(rows[index]) })), memo, release ?? undefined, props.operations.addressCheck)}>
    <Note>The network holds each payment until the recipient claims it. Funds leave your balance when you send the transaction. <strong>You can’t take them back.</strong> You pay the fee in {props.operations.ticker}.</Note>
    {(error || releaseError) && <Loading error={error || releaseError} />}
    <AssetSelect assets={assets} value={asset.id} onChange={setAssetId} />
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    {release && <Note>{release.minEntryWholeUnits === null ? copy.lockMinimumNone : copy.lockMinimum(release.minEntryWholeUnits.toString(), safe(asset.symbol))}</Note>}
    <div className="flow-actions lock-source" role="group" aria-label="Time input zone">
      <button type="button" className="button button-secondary" aria-pressed={zone === "local"} onClick={() => switchZone("local")}>Local time</button>
      <button type="button" className="button button-secondary" aria-pressed={zone === "utc"} onClick={() => switchZone("utc")}>UTC</button>
    </div>
    <Note>Pick a time a few minutes ahead, after the current round ends. {zone === "utc" ? "Enter dates and times directly in UTC." : "For a repeated daylight-saving hour, choose the UTC offset or switch to UTC."} If it’s too soon, you’ll see the earliest time you can use.</Note>
    <RecipientImport rows={rows} limit={16} decimals={asset.decimals}
      resolve={props.operations.resolveName} check={props.operations.addressCheck} onAdd={incoming => {
        setRows(before => {
          const empty = before.filter(row => !filled(row));
          const added = incoming.map((row, index) => ({ ...(empty[index] ?? before[before.length - 1]), ...row }));
          return [...before.filter(filled), ...added];
        });
      }} />
    {rows.map((row, index) => {
      const suffix = rows.length > 1 ? ` ${index + 1}` : "";
      const localResolution = zone === "local" && row.when !== "" ? resolveLocalTime(row.when) : null;
      let opens = "";
      try { opens = release ? `Opens ${unlockText(slotOf(row), release)}` : ""; } catch { opens = ""; }
      return <fieldset className="operation-recipient" key={index}>
        <legend>{copy.recipient(suffix)}</legend>
        <RecipientField label={copy.recipientAddress(suffix)} value={row.recipient} onChange={recipient => change(index, { recipient })} names={names} index={index} />
        <Field label={copy.recipientAmountLabel(safe(asset.symbol), suffix)} value={row.amount} onChange={amount => change(index, { amount })} maxLength={60} inputMode="decimal" placeholder="0.00" />
        <label className="field"><span>{zone === "utc" ? `Opens at (UTC)${suffix}` : `Opens at${suffix}`}</span><input type="datetime-local" value={row.when} onChange={event => change(index, { when: event.target.value, offsetMinutes: undefined })} /></label>
        {localResolution?.kind === "skipped" && <p className="flow-error" role="alert">{localResolution.error}</p>}
        {localResolution?.kind === "repeated" && <>
          <label className="field"><span>{`UTC offset for repeated time${suffix}`}</span>
            <select value={row.offsetMinutes === undefined ? "" : String(row.offsetMinutes)} onChange={event => change(index, { offsetMinutes: event.target.value === "" ? undefined : Number(event.target.value) })}>
              <option value="">Choose which occurrence</option>
              {localResolution.options.map(option => <option key={option.offsetMinutes} value={String(option.offsetMinutes)}>{option.offsetLabel} ({option.utcLabel})</option>)}
            </select>
          </label>
          {row.offsetMinutes === undefined && <p className="flow-error" role="alert">{localResolution.error}</p>}
        </>}
        {opens && <small>{opens} (the network counts time in blocks of {release?.blockTime} seconds).</small>}
        {rows.length > 1 && <button type="button" className="button button-secondary" onClick={() => setRows(before => before.filter((_, at) => at !== index))}>{copy.removeRecipient(suffix)}</button>}
      </fieldset>;
    })}
    {rows.length < 16 && <button type="button" className="button button-secondary" onClick={() => setRows(before => [...before, { recipient: "", amount: "", when: before[before.length - 1]!.when, offsetMinutes: before[before.length - 1]!.offsetMinutes }])}>{copy.addRecipient}</button>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function TimeLockClaimFlow({ locks, ...props }: DataProps & { locks: readonly AccountLock[] }) {
  const [memo, setMemo] = useState("");
  const asset = refOf(locks[0]!);
  const ids = locks.map(lock => lock.id);
  return <RequestFlow {...props} title={`Claim locked ${safe(asset.symbol)}`} form={{ ids, memo }} ready={locks.every(lock => lock.claimableNow)}
    make={() => timeLockClaimRequest(props.operations.platform, asset, ids, memo)}>
    <Facts label="Locks to claim" rows={locks.map(lock => ({ label: lockLine(lock), value: lock.id, mono: true, note: lock.claimableNow ? "Ready to claim" : "Not open yet: the network refuses it until its time" }))} />
    {!locks.every(lock => lock.claimableNow) && <p className="flow-error" role="alert">A lock in this list is not open yet. Claim it once its time has come: the network refuses it before.</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function HtlcLockFlow(props: DataProps) {
  const { assets, error } = useHeldAssets(props);
  const { release } = useRelease(props.operations);
  const [assetId, setAssetId] = useState(ROOT_ASSET_ID);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [expiry, setExpiry] = useState("");
  const [mode, setMode] = useState<"new" | "paste">("new");
  const [secret, setSecret] = useState("");
  const [hash, setHash] = useState("");
  // The confirmation and the copy belong to ONE hash: they count only while that hash is the one on the page.
  const [savedHash, setSavedHash] = useState("");
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState<{ hash: string; text: string } | null>(null);
  // Which making of a secret is still wanted: an answer that arrives after a newer start, a new secret or a mode switch is dropped.
  const making = useRef(0);
  const [busy, setBusy] = useState(false);
  const [memo, setMemo] = useState("");
  const asset = assets.find(item => item.id === assetId) ?? assets[0]!;
  /** Back to nothing made, copied or confirmed; a secret still being made is no longer wanted. */
  function restart(next: "new" | "paste") {
    making.current += 1;
    setBusy(false); setMode(next); setSecret(""); setHash(""); setSavedHash(""); setCopied(null); setProblem("");
  }
  async function makeSecret() {
    const mine = ++making.current;
    setProblem(""); setSavedHash(""); setCopied(null); setSecret(""); setHash(""); setBusy(true);
    try {
      const made = await pqCommand<string>("id_htlc_secret_new");
      const locked = await pqCommand<string>("id_htlc_hash_lock", { secret: made });
      if (making.current !== mine) return;
      setSecret(made); setHash(locked);
    } catch (reason) { if (making.current === mine) setProblem(pqErrorText(reason, "A secret could not be made.")); }
    finally { if (making.current === mine) setBusy(false); }
  }
  const copiedNow = copied !== null && copied.hash === hash ? copied.text : "";
  const expiryHeight = /^\d+$/.test(expiry.trim()) ? Number(expiry) : 0;
  // The pool evaluates a new lock at the next block.
  const distance = release?.minLockBlocks;
  const estimate = props.height !== undefined && distance != null && Number.isSafeInteger(distance) && distance >= 0
    ? props.height + 1n + BigInt(distance) : null;
  // The precheck can see a newer block before the page refreshes.
  const [checked, setChecked] = useState<{ height: bigint | undefined; block: bigint } | null>(null);
  const earliest = checked && checked.height === props.height ? checked.block : estimate;
  const ready = recipient.trim() !== "" && amount.trim() !== "" && expiryHeight > 0 && /^[0-9a-fA-F]{64}$/.test(hash.trim()) && (mode === "paste" || savedHash === hash.trim());
  const names = useRecipientNames([{ recipient, amount }], props.operations.resolveName, props.operations.addressCheck);
  return <RequestFlow {...props} title="Lock with a hash" form={{ assetId, recipient, amount, expiry, hash, memo }} ready={ready}
    recipients={names} make={entries => htlcLockRequest(props.operations.platform, asset, entries[0].recipient, amount, hash, expiryHeight, memo,
      props.operations.addressCheck, block => setChecked({ height: props.height, block }))}>
    <Note>The recipient can claim before the expiry block by showing the secret that makes the hash. After the expiry is final you can take the units back. The fee is paid in {props.operations.ticker}.</Note>
    {error && <Loading error={error} />}
    <AssetSelect assets={assets} value={asset.id} onChange={setAssetId} />
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    <RecipientField label={copy.recipientAddress("")} value={recipient} onChange={setRecipient} names={names} />
    <Field label={copy.amountIn(safe(asset.symbol))} value={amount} onChange={setAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
    <Field label="Expiry block" value={expiry} onChange={setExpiry} inputMode="numeric" maxLength={10} />
    <Note>{props.height !== undefined && earliest === estimate ? `Current block: ${props.height.toLocaleString("en")}. ` : ""}{earliest !== null && earliest <= 0xffff_ffffn
      ? `Earliest expiry: block ${earliest.toLocaleString("en")}.` : "Choose a block well in the future."}</Note>
    <div className="flow-actions lock-source" role="group" aria-label="Hash lock source">
      <button type="button" className="button button-secondary" aria-pressed={mode === "new"} onClick={() => restart("new")}>New secret</button>
      <button type="button" className="button button-secondary" aria-pressed={mode === "paste"} onClick={() => restart("paste")}>I have a hash</button>
    </div>
    {mode === "new" && <>
      {!secret && <button className="button button-secondary" type="button" disabled={busy} onClick={() => void makeSecret()}>Make a secret</button>}
      {secret && <>
        <Note>Copy this secret now and keep it safe. It is shown only here and is not saved. You give it to the recipient when they should claim. Whoever holds it can claim the lock.</Note>
        <p><code aria-label="The secret">{secret}</code></p>
        <button className="button button-secondary" type="button" onClick={() => { const forHash = hash; void navigator.clipboard.writeText(secret).then(() => setCopied({ hash: forHash, text: "Secret copied." }), () => setCopied({ hash: forHash, text: copy.copyUnavailable })); }}>Copy the secret</button>
        {copiedNow && <p role="status">{copiedNow}</p>}
        <Confirm checked={savedHash === hash} onChange={value => setSavedHash(value ? hash : "")}>I have saved the secret</Confirm>
        <p><small>Hash lock <code>{hash}</code></small></p>
      </>}
    </>}
    {mode === "paste" && <Field label="Hash lock" value={hash} onChange={setHash} mono maxLength={64} />}
    {problem && <p className="flow-error" role="alert">{problem}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function HtlcClaimFlow({ lock, ...props }: DataProps & { lock: AccountLock }) {
  const [secret, setSecret] = useState("");
  const [memo, setMemo] = useState("");
  const detail = useChain(props.operations, [lock.id], reader => readLock(reader, lock.id), "The lock could not be read.");
  return <RequestFlow {...props} title={`Claim a hash lock of ${safe(lock.asset.symbol)}`} form={{ id: lock.id, secret, memo }} ready={/^[0-9a-fA-F]{64}$/.test(secret.trim())}
    make={() => htlcClaimRequest(props.operations.platform, refOf(lock), lock.id, secret, memo)}>
    <Facts label="The lock" rows={[
      { label: "Amount", value: lockLine(lock) }, { label: "Asset id", value: lock.asset.id, mono: true }, { label: "Lock id", value: lock.id, mono: true }, { label: "From", value: lock.sender, mono: true },
      ...(detail.data?.expiryHeight != null ? [{ label: "Claim before block", value: String(detail.data.expiryHeight) }] : []),
    ]} />
    <Note>Claiming writes the secret into the transaction, and then everybody can read it.</Note>
    <Field label="Secret" value={secret} onChange={setSecret} mono maxLength={64} />
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function HtlcRefundFlow({ lock, ...props }: DataProps & { lock: AccountLock }) {
  const [memo, setMemo] = useState("");
  const detail = useChain(props.operations, [lock.id, props.height], reader => readLock(reader, lock.id), "The lock could not be read.");
  const final = detail.data?.expiryFinal;
  return <RequestFlow {...props} title={`Take back a hash lock of ${safe(lock.asset.symbol)}`} form={{ id: lock.id, memo }} ready={final !== false}
    make={() => htlcRefundRequest(props.operations.platform, refOf(lock), lock.id, memo)}>
    <Facts label="The lock" rows={[
      { label: "Amount", value: lockLine(lock) }, { label: "Asset id", value: lock.asset.id, mono: true }, { label: "Lock id", value: lock.id, mono: true }, { label: "To", value: lock.recipient, mono: true },
      ...(detail.data?.expiryHeight != null ? [{ label: "Expires at block", value: String(detail.data.expiryHeight) }] : []),
    ]} />
    <Note>{final === false ? "The expiry is not final yet. The network refuses a refund until it is." : "The units come back to you once the expiry is final."}</Note>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
