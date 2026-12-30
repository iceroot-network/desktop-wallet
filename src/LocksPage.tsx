// Locks: units held by the network for someone until a time (time locks) or until a secret is shown (hash locks). The
// account sees the locks it can claim, the locks it made, and makes new ones. Reading is from the node; every transaction
// goes through the wallet's own review and signing. A new secret exists only in this page's memory: it is shown once,
// to be copied, and is never saved or logged.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarClock, Inbox, KeyRound } from "lucide-react";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import { useOperationRead } from "./useOperationRead";
import { CLAIM_MAX, EXPIRED_HASH_LOCK, LOCK_CLOCK_ERROR, OLD_BLOCK_WARNING, UNVERIFIED_LOCK, readLockClock, readSelectedTimeLocks, htlcClaimRequest, htlcLockRequest, htlcRefundRequest, sameLockTerms, shownAsset, timeLockClaimRequest, timeLockTransferRequest, verifiedHashLock, type AssetRef } from "./assetOps";
import { unlockText } from "./activityDetail";
import { readAccountLocksFrom, readLock, readRelease, readTimeLockPage, slotAt, type AccountLock, type AssetRelease, type LockDetail } from "./chainReads";
import { pqCommand, pqErrorText } from "./pqKeys";
import { AssetSelect, Confirm, Facts, Field, Loading, Memo, Note, RecipientField, RequestFlow, Section, Unavailable, settingsRead, useHeldAssets, useListReader, usePagedList, useRelease, useWholePaste, type DataProps } from "./requestKit";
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
  | { kind: "claim"; locks: readonly AccountLock[]; visible: number }
  | { kind: "htlc-claim"; lock: AccountLock }
  | { kind: "htlc-refund"; lock: AccountLock };

const refOf = (lock: AccountLock): AssetRef => ({ id: lock.asset.id, symbol: lock.asset.symbol, decimals: lock.asset.decimals });
/** A lock as the holder reads it: a lock of the native asset is written with the network's ticker (by the asset's id, never its symbol). */
const shownLock = (lock: AccountLock, ticker: string): AccountLock => ({ ...lock, asset: shownAsset(lock.asset, ticker) });
const lockLine = (lock: AccountLock) => `${exactAmount(lock.amount, lock.asset.decimals)} ${safe(lock.asset.symbol)}`;

export function LocksPage(props: DataProps) {
  const [view, setView] = useState<View>({ kind: "home" });
  const { id, address } = props.operations.wallet();
  const openings = useMemo<Openings>(() => ({ times: new Map(), tried: new Set(), remaining: DIRECT_LIMIT }),
    [props.operations, id, address]);
  const [refresh, setRefresh] = useState(0);
  const back = () => { setView({ kind: "home" }); setRefresh(value => value + 1); };
  const data = { ...props, onExit: back, revision: (props.revision ?? 0) + refresh };
  const { release } = useRelease(props.operations, props.height);
  if (release && !release.timeLocks && !release.htlc) return <Unavailable title="Locks" what="time locks or hash locks" onExit={props.onExit} />;
  switch (view.kind) {
    case "time-lock": return <TimeLockFlow {...data} />;
    case "htlc-lock": return <HtlcLockFlow {...data} />;
    case "claim": return <TimeLockClaimFlow {...data} locks={view.locks} visible={view.visible} openings={openings} release={release} />;
    case "htlc-claim": return <HtlcClaimFlow {...data} lock={view.lock} />;
    case "htlc-refund": return <HtlcRefundFlow {...data} lock={view.lock} />;
    default: return <LocksHome {...data} onView={setView} openings={openings} release={release} />;
  }
}

/**
 * The locks of one role. The node lists a hundred at a time and the first read takes three pages: what is beyond them is
 * reached with "Show more", and the screen says how many are shown of how many there are, so a lock outside the page
 * is never silently missing.
 */
function useLockList(props: DataProps, role: "sender" | "recipient", failure: string) {
  const address = props.operations.wallet().address;
  const load = useCallback(async (reader: HeartwoodReader, from: number) => {
    const { locks, next, total } = await readAccountLocksFrom(reader, address, { role }, from);
    return { rows: locks, next, total };
  }, [address, role]);
  const list = usePagedList(props, load, failure);
  const ticker = props.operations.ticker;
  const data = useMemo(() => list.data?.map(lock => shownLock(lock, ticker)) ?? null, [list.data, ticker]);
  return { ...list, data };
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

function LocksHome({ onView, openings, release, ...props }: DataProps & OpeningProps & { onView: (view: View) => void }) {
  const incoming = useLockList(props, "recipient", "The locks you can claim could not be read.");
  const outgoing = useLockList(props, "sender", "The locks you made could not be read.");
  const opens = useOpeningTimes(props, openings, release, incoming.data, outgoing.data);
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
            {!lock.claimableNow && opens(lock) && <small>{opens(lock)}</small>}
          </div>
          <label className="operation-choice"><input type="checkbox" aria-label={`Claim ${shownAmount(lock)} from lock ${lock.id.slice(0, 8)}`} checked={chosen.includes(lock.id)} onChange={event => setChosen(before => event.target.checked ? [...before, lock.id] : before.filter(id => id !== lock.id))} /><span>Claim</span></label>
        </li>)}</ul>}
        {timeLocks.length > 0 && <button className="button button-primary" disabled={picked.length === 0 || !oneAsset || picked.length > CLAIM_MAX} onClick={() => onView({ kind: "claim", locks: picked, visible: timeLocks.length })}>Claim the chosen locks</button>}
        {picked.length > 0 && !oneAsset && <Note>Claim the locks of one asset at a time.</Note>}
        {picked.length > CLAIM_MAX && <Note>One claim takes at most {CLAIM_MAX} locks: you chose {picked.length}. Untick some and claim the rest in another step.</Note>}
      </Section>
      <Section title="Hash locks for you">
        {incoming.data && !incoming.error && hashLocks.length === 0 && <Note>No hash locks to claim.</Note>}
        {hashLocks.length > 0 && <ul className="operation-assets">{hashLocks.map(lock => <li key={lock.id}>
          <div><strong>{shownAmount(lock)}</strong><code>Asset {lock.asset.id}</code><code>Lock {lock.id}</code><small>From {props.privateMode ? "••••" : lock.sender}</small></div>
          {!lock.claimableNow && <small>{EXPIRED_HASH_LOCK}</small>}
          <button className="button button-secondary" disabled={!lock.claimableNow} aria-label={`Claim hash lock ${lock.id.slice(0, 8)}`} onClick={() => onView({ kind: "htlc-claim", lock })}>Claim</button>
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
            {lock.kind === "time-lock" && opens(lock) && <small>{opens(lock)}</small>}
          </div>
          {lock.kind === "htlc" && <button className="button button-secondary" aria-label={`Take back hash lock ${lock.id.slice(0, 8)}`} onClick={() => onView({ kind: "htlc-refund", lock })}>Take back</button>}
        </li>)}</ul>}
        <MoreLocks list={outgoing} />
      </Section>
    </>}
  </div>;
}

// Keep verified slots for one visit. These are display hints only, never inputs to a claim.
const DIRECT_LIMIT = 8;
type Opening = Pick<LockDetail, "terms" | "unlockSlot" | "unlockTime">;
type Openings = { times: Map<string, Opening>; tried: Set<string>; remaining: number; height?: bigint };
type OpeningProps = { openings: Openings; release: AssetRelease | null };

function useOpeningTimes(
  props: DataProps, cache: Openings, release: AssetRelease | null,
  incoming: readonly AccountLock[] | null, outgoing: readonly AccountLock[] | null = null,
) {
  const { height, operations } = props;
  const address = operations.wallet().address;
  const lists = useListReader(operations);
  const [snapshot, setSnapshot] = useState({ cache, times: cache.times });

  useEffect(() => {
    let stopped = false;
    if (!incoming?.length && !outgoing?.length) return;
    // Queue this work behind list reads. A slow reply may fill this visit's cache, but not another wallet's view.
    void lists.read(async reader => {
      if (stopped) return;
      if (cache.height !== height) {
        cache.height = height;
        cache.tried.clear();
        cache.remaining = DIRECT_LIMIT;
      }
      const times = new Map(cache.times);
      for (const role of ["recipient", "sender"] as const) {
        const rows = (role === "recipient" ? incoming : outgoing) ?? [];
        const wanted = new Map<string, AccountLock>();
        for (const row of rows) {
          if (row.kind !== "time-lock" || (role === "recipient" && row.claimableNow)) continue;
          const saved = times.get(row.id);
          if (saved?.terms && sameLockTerms(saved.terms, row)) continue;
          if (!cache.tried.has(row.id)) wanted.set(row.id, row);
        }
        if (stopped || !wanted.size) continue;
        const remember = (detail: LockDetail) => {
          const row = wanted.get(detail.id);
          if (!row || detail.kind !== "time-lock" || detail.state !== "open" || detail.unlockSlot === null ||
              !detail.terms || !sameLockTerms(detail.terms, row)) return;
          const { terms, unlockSlot, unlockTime } = detail;
          times.set(row.id, { terms, unlockSlot, unlockTime });
          wanted.delete(row.id);
        };
        try {
          if (wanted.size > DIRECT_LIMIT && reader.target.indexer !== null) {
            // The indexer lists newest first, the relay oldest first. Jump to the visible range after page one.
            const pages = Math.ceil(rows.length / 100) + 1;
            let offset = 0;
            for (let i = 0; i < pages && wanted.size && !stopped; i++) {
              const page = await readTimeLockPage(reader, address, role, offset);
              for (const detail of page.locks) remember(detail);
              if (page.next === null) break;
              offset = Math.max(page.next, page.total - rows.length);
            }
            if (!stopped) for (const id of wanted.keys()) cache.tried.add(id);
          } else {
            // Small selections and networks without an indexer use a bounded number of serial relay reads.
            for (const id of wanted.keys()) {
              if (stopped || !cache.remaining) break;
              cache.remaining -= 1;
              cache.tried.add(id);
              remember(await readLock(reader, id));
            }
          }
        } catch {
          // Keep the list usable and retry missing times on a later block.
          for (const id of wanted.keys()) cache.tried.add(id);
        }
      }
      cache.times = times;
      if (!stopped) setSnapshot({ cache, times });
    }).catch(() => { /* Connection changed or cancelled. */ });
    return () => { stopped = true; };
  }, [lists, address, height, cache, incoming, outgoing]);

  return (lock: AccountLock) => {
    const time = snapshot.cache === cache ? snapshot.times.get(lock.id) : undefined;
    if (!time?.terms || time.unlockSlot === null || !sameLockTerms(time.terms, lock)) return "";
    const clock = release?.blockTimeKnown ? release : undefined;
    if (clock && time.unlockTime !== null && time.unlockTime !== clock.blockTime * time.unlockSlot) return "";
    return `Opens ${unlockText(time.unlockSlot, clock)}`;
  };
}

type TimeLockRow = { readonly recipient: string; readonly amount: string; readonly when: string; readonly offsetMinutes?: number };

function TimeLockFlow(props: DataProps) {
  const { assets, asset, selectAsset, error } = useHeldAssets(props);
  const readClock = useCallback(() => props.operations.read(async reader => {
    const release = await readRelease(reader);
    if (!release.blockTimeKnown) throw new Error(LOCK_CLOCK_ERROR);
    return { parameters: release, age: await readLockClock(reader) };
  }), [props.operations]);
  const clock = useOperationRead(readClock, LOCK_CLOCK_ERROR, undefined, { ...settingsRead, retryBlock: props.height });
  const release = clock.value?.parameters;
  const [zone, setZone] = useState<TimeInputZone>("local");
  const [rows, setRows] = useState<TimeLockRow[]>([{ recipient: "", amount: "", when: toLocalInput(Date.now() + 3_600_000) }]);
  const [memo, setMemo] = useState("");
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
    if (ms <= Date.now()) throw new Error("This time has passed on your device clock. Check your clock and choose a future time.");
    return slotAt(ms / 1000, release);
  };
  const rowReady = (row: TimeLockRow) => {
    if (row.recipient.trim() === "" || row.amount.trim() === "" || row.when === "") return false;
    try { scheduleTimeMs(row.when, zone, row.offsetMinutes); return true; } catch { return false; }
  };
  const change = (index: number, next: Partial<TimeLockRow>) => setRows(before => before.map((row, at) => at === index ? { ...row, ...next } : row));
  const names = useRecipientNames(rows, props.operations.resolveName, props.operations.addressCheck);
  return <RequestFlow {...props} title="Lock until a time" form={{ assetId: asset.id, zone, rows, memo }} ready={!!release && rows.every(rowReady)}
    recipients={names} make={entries => timeLockTransferRequest(props.operations.platform, asset, entries.map((entry, index) => ({ ...entry, unlockSlot: slotOf(rows[index]) })), memo, release ?? undefined, props.operations.addressCheck)}>
    <Note>The network holds each payment until the recipient claims it. Funds leave your balance when you send the transaction. <strong>You can’t take them back.</strong> You pay the fee in {props.operations.ticker}.</Note>
    {error && <Loading error={error} />}
    <AssetSelect assets={assets} value={asset.id} onChange={selectAsset} />
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    {release && <Note>{release.minEntryWholeUnits === null ? copy.lockMinimumNone : copy.lockMinimum(release.minEntryWholeUnits.toString(), safe(asset.symbol))}</Note>}
    {clock.error && <p className="flow-error" role="alert">{LOCK_CLOCK_ERROR} <button type="button" className="text-link" onClick={clock.retry}>Retry</button></p>}
    {clock.value?.age === "old" && <p className="flow-note" role="status">{OLD_BLOCK_WARNING}</p>}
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

function TimeLockClaimFlow({ locks, visible, openings, release, ...props }: DataProps & OpeningProps & { locks: readonly AccountLock[]; visible: number }) {
  const lists = useListReader(props.operations);
  const address = props.operations.wallet().address;
  const read = useMemo(() => {
    // Stop polling once every selected lock has opened. Review and signing run independent checks.
    let opened = locks.every(lock => lock.claimableNow && lock.recipient === address) ? locks : null;
    return async (stopped: () => boolean) => {
      if (opened) return opened;
      const current = await lists.read(reader => readSelectedTimeLocks(reader, address, refOf(locks[0]!), locks.map(lock => lock.id), { locks, visible }));
      if (!stopped() && current.every(lock => lock.claimableNow)) opened = current;
      return current;
    };
  }, [lists, address, locks, visible]);
  const status = useOperationRead(read, UNVERIFIED_LOCK, props.height, { discardOnError: true, resetOnChange: true });
  const rows = status.value ?? locks;
  const ready = !!status.value && rows.every(lock => lock.claimableNow);
  const opens = useOpeningTimes(props, openings, release, rows);
  const [memo, setMemo] = useState("");
  const asset = refOf(locks[0]!);
  const ids = locks.map(lock => lock.id);
  return <RequestFlow {...props} title={`Claim locked ${safe(asset.symbol)}`} form={{ ids, memo }} ready={ready}
    make={() => timeLockClaimRequest(props.operations.platform, asset, ids, memo, { locks, visible })}>
    <Facts label="Locks to claim" rows={rows.map(lock => ({ id: lock.id, label: lockLine(lock), value: lock.id, mono: true,
      note: status.error ? "" : lock.claimableNow ? "Ready to claim" : opens(lock) || "Not open yet: the network refuses it until its time" }))} />
    {status.error ? <p className="flow-error" role="alert">{UNVERIFIED_LOCK} <button type="button" className="text-link" onClick={status.retry}>Retry</button></p>
      : !rows.every(lock => lock.claimableNow) && <p className="flow-error" role="alert">A lock in this list is not open yet. Claim it once its time has come: the network refuses it before.</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function HtlcLockFlow(props: DataProps) {
  const { assets, asset, selectAsset, error } = useHeldAssets(props);
  const { release } = useRelease(props.operations, props.height);
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [expiry, setExpiry] = useState("");
  const [mode, setMode] = useState<"new" | "paste">("new");
  const [secret, setSecret] = useState("");
  const [hash, setHash] = useState("");
  const hashField = useWholePaste(hash, setHash, 64);
  // The confirmation and the copy belong to ONE hash: they count only while that hash is the one on the page.
  const [savedHash, setSavedHash] = useState("");
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState<{ hash: string; text: string } | null>(null);
  // Which making of a secret is still wanted: an answer that arrives after a newer start, a new secret or a mode switch is dropped.
  const making = useRef(0);
  const [busy, setBusy] = useState(false);
  const [memo, setMemo] = useState("");
  /** Back to nothing made, copied or confirmed; a secret still being made is no longer wanted. */
  function restart(next: "new" | "paste") {
    making.current += 1;
    setBusy(false); setMode(next); setSecret(""); hashField.onChange(""); setSavedHash(""); setCopied(null); setProblem("");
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
  const digits = /^\d+$/.test(expiry);
  const expiryHeight = digits ? Number(expiry) : 0;
  const expiryProblem = !expiry ? null : !digits ? "Enter the block number using digits only."
    : expiry.length > 10 || expiryHeight < 1 || expiryHeight > 0xffff_ffff ? "Enter a valid expiry block." : null;
  // The pool evaluates a new lock at the next block.
  const distance = release?.minLockBlocks;
  const estimate = props.height !== undefined && distance != null && Number.isSafeInteger(distance) && distance >= 0
    ? props.height + 1n + BigInt(distance) : null;
  // The precheck can see a newer block before the page refreshes.
  const [checked, setChecked] = useState<{ height: bigint | undefined; block: bigint } | null>(null);
  const earliest = checked && checked.height === props.height ? checked.block : estimate;
  const ready = recipient.trim() !== "" && amount.trim() !== "" && !expiryProblem && expiryHeight > 0 && /^[0-9a-fA-F]{64}$/.test(hash.trim()) && (mode === "paste" || savedHash === hash.trim());
  const names = useRecipientNames([{ recipient, amount }], props.operations.resolveName, props.operations.addressCheck);
  return <RequestFlow {...props} title="Lock with a hash" form={{ assetId: asset.id, recipient, amount, expiry, hash, memo }} ready={ready}
    recipients={names} make={entries => htlcLockRequest(props.operations.platform, asset, entries[0].recipient, amount, hash, expiryHeight, memo,
      props.operations.addressCheck, block => setChecked({ height: props.height, block }))}>
    <Note>The recipient can claim before the expiry block by showing the secret that makes the hash. After the expiry is final you can take the units back. The fee is paid in {props.operations.ticker}.</Note>
    {error && <Loading error={error} />}
    <AssetSelect assets={assets} value={asset.id} onChange={selectAsset} />
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    <RecipientField label={copy.recipientAddress("")} value={recipient} onChange={setRecipient} names={names} />
    <Field label={copy.amountIn(safe(asset.symbol))} value={amount} onChange={setAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
    {/* Leave room for an invalid extra digit so the browser cannot turn a long entry into a valid prefix. */}
    <Field label="Expiry block" value={expiry} onChange={setExpiry} inputMode="numeric" problem={expiryProblem} />
    <Note>{props.height !== undefined && earliest === estimate ? `Current block: ${props.height}. ` : ""}{earliest !== null && earliest <= 0xffff_ffffn
      ? `Earliest expiry: block ${earliest}.` : "Choose a block well in the future."}</Note>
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
      {mode === "paste" && <Field label="Hash lock" {...hashField} mono />}
    {problem && <p className="flow-error" role="alert">{problem}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function useHashLock(props: DataProps, lock: AccountLock, role: "sender" | "recipient") {
  const { operations } = props;
  const address = operations.wallet().address;
  const read = useCallback(() => operations.read(reader => readLock(reader, lock.id)), [operations, lock]);
  const detail = useOperationRead(read, UNVERIFIED_LOCK, props.height, { discardOnError: true, resetOnChange: true });
  const verified = detail.value !== null && verifiedHashLock(detail.value, address, role, lock.asset, lock);
  return { detail, verified };
}

function HtlcClaimFlow({ lock, ...props }: DataProps & { lock: AccountLock }) {
  const [secret, setSecret] = useState("");
  const secretField = useWholePaste(secret, setSecret, 64);
  const [memo, setMemo] = useState("");
  const { detail, verified } = useHashLock(props, lock, "recipient");
  const expired = verified && detail.value?.expiryFinal === true;
  return <RequestFlow {...props} title={`Claim a hash lock of ${safe(lock.asset.symbol)}`} form={{ id: lock.id, secret, memo }} ready={verified && !expired && /^[0-9a-fA-F]{64}$/.test(secret.trim())}
    make={() => htlcClaimRequest(props.operations.platform, refOf(lock), lock.id, secret, memo, lock)}>
    <Facts label="The lock" rows={[
      { label: "Amount", value: lockLine(lock) }, { label: "Asset id", value: lock.asset.id, mono: true }, { label: "Lock id", value: lock.id, mono: true }, { label: "From", value: lock.sender, mono: true },
      ...(verified && detail.value?.expiryHeight != null ? [{ label: "Claim before block", value: String(detail.value.expiryHeight) }] : []),
    ]} />
    {expired && <p className="flow-error" role="alert">{EXPIRED_HASH_LOCK}</p>}
    {!verified && <Loading error={detail.error || detail.value ? UNVERIFIED_LOCK : ""} />}
    <Note>Claiming writes the secret into the transaction, and then everybody can read it.</Note>
    <Field label="Secret" {...secretField} mono />
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function HtlcRefundFlow({ lock, ...props }: DataProps & { lock: AccountLock }) {
  const [memo, setMemo] = useState("");
  const { detail, verified } = useHashLock(props, lock, "sender");
  const final = verified ? detail.value?.expiryFinal : null;
  return <RequestFlow {...props} title={`Take back a hash lock of ${safe(lock.asset.symbol)}`} form={{ id: lock.id, memo }} ready={final === true}
    make={() => htlcRefundRequest(props.operations.platform, refOf(lock), lock.id, memo, lock)}>
    <Facts label="The lock" rows={[
      { label: "Amount", value: lockLine(lock) }, { label: "Asset id", value: lock.asset.id, mono: true }, { label: "Lock id", value: lock.id, mono: true }, { label: "To", value: lock.recipient, mono: true },
      ...(verified && detail.value?.expiryHeight != null ? [{ label: "Expires at block", value: String(detail.value.expiryHeight) }] : []),
    ]} />
    {!verified && <Loading error={detail.error || detail.value ? UNVERIFIED_LOCK : ""} />}
    <Note>{final === false ? "The expiry is not final yet. The network refuses a refund until it is." : "The units come back to you once the expiry is final."}</Note>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
