import { useEffect, useRef, useState } from "react";
import type { CalendarMode } from "./calendar";
import { formatCalendarTime } from "./calendar";
import type { Network } from "./chainTypes";
import { rewardsActive, utcDayCount, utcDayLabel } from "./validatorFigures";
import { countDays, daysBack, sinceRegistration, windowTotal, type DayTotal } from "./validatorTotals";
import type { ValidatorReads, ValidatorRecord } from "./validatorReads";
import { ReadAt, ReadStatus, STALE_READ, failure, money, temporaryReadFailure, useQueueBusy, useRead } from "./validatorUi";

const PAGE = 25;
/** The days counted when the section opens, and how many more one press of "Count more" adds. */
const FIRST_DAYS = 30;
const MORE_DAYS = 60;

type Totals = {
  readonly tipTimeMs: number;
  /** The height of the newest indexed block the run counted to. */
  readonly tipHeight: number;
  readonly registeredMs: number;
  /** The days this run counts, newest first. */
  readonly target: number;
  readonly counted: ReadonlyMap<number, DayTotal>;
  readonly running: boolean;
};

/**
 * Rewards: the blocks the validator forged, newest first, with what each paid into its account, and the sums of
 * what it received for today, the last 7 and 30 UTC days and since it registered. The sums are exact (bigint) and are
 * read in the background, a day at a time.
 */
export function RewardsSection(props: {
  net: Network; reads: ValidatorReads; record: ValidatorRecord; appHeight: bigint; privacy: boolean; calendar?: CalendarMode; cacheKey: string; tick: number;
}) {
  const { net, reads, record, appHeight, privacy, calendar } = props;
  const address = record.address;
  const [page, setPage] = useState(1);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const busy = useQueueBusy(reads.queue);
  const list = useRead(() => reads.rewardBlocks(address, { offset: (page - 1) * PAGE, limit: PAGE }), `${address}:${page}`, page === 1 ? appHeight : 0, "The blocks could not be read");
  const tiers = useRead(() => reads.rewardTiers(), address, 0, "The network's reward could not be read");
  useEffect(() => { if (moved.current) heading.current?.focus(); moved.current = true; }, [page]);

  // The sums: one run per address, per "Count more", per "Retry" and per tick (five minutes); a run still going when one of them comes is stopped and started again.
  const [depth, setDepth] = useState(FIRST_DAYS);
  const [totals, setTotals] = useState<Totals | null>(null);
  // A failed refresh may reuse only a completed run, with its original block and time window.
  const complete = useRef<Totals | null>(null);
  const [recounting, setRecounting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; target: number } | null>(null);
  const [totalsError, setTotalsError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    complete.current = null;
    setTotals(null); setTotalsError(null); setDepth(FIRST_DAYS);
  }, [address, record.registrationHeight, props.cacheKey]);
  useEffect(() => {
    let stopped = false;
    const cancelled = () => stopped;
    const keepPrevious = complete.current !== null;
    setRecounting(keepPrevious);
    setProgress(null);
    if (!keepPrevious) { setTotalsError(null); setTotals(null); }
    void (async () => {
      const head = await reads.rewardBlocks(address, { offset: 0, limit: 1 }, cancelled);
      if (stopped) return;
      const tipTimeMs = head.stamp.timeMs;
      const finalized = (await reads.finalizedHeight(cancelled)) ?? Math.max(1, head.stamp.height - 100);
      if (stopped) return;
      const finalTimeMs = await reads.blockTime(Math.max(1, Math.min(finalized, head.stamp.height)), cancelled);
      if (stopped) return;
      const registeredMs = await reads.blockTime(Math.max(1, record.registrationHeight), cancelled);
      if (stopped) return;
      const available = utcDayCount(registeredMs, tipTimeMs);
      const target = Math.max(1, Math.min(depth, available));
      const days = daysBack(tipTimeMs, target);
      const period = { tipTimeMs, tipHeight: head.stamp.height, registeredMs, target };
      if (!keepPrevious) setTotals({ ...period, counted: new Map(), running: true });
      else setProgress({ done: 0, target });
      const counted = await countDays(reads, address, days, {
        key: props.cacheKey, tipTimeMs, finalTimeMs, stopped: cancelled,
        onDay: partial => {
          if (stopped) return;
          if (keepPrevious) setProgress({ done: partial.size, target });
          else setTotals({ ...period, counted: new Map(partial), running: true });
        },
      });
      if (stopped) return;
      complete.current = { ...period, counted, running: false };
      setTotals(complete.current);
      setRecounting(false); setTotalsError(null);
    })().catch(error => {
      if (stopped) return;
      setRecounting(false);
      if (!temporaryReadFailure(error)) complete.current = null;
      setTotals(complete.current);
      setTotalsError(failure(error, "The totals could not be counted"));
    });
    return () => { stopped = true; };
    // The run is wanted again after an address, a depth, a press of "Retry" or a tick of five minutes.
  }, [address, depth, again, props.tick, reads, record.registrationHeight, props.cacheKey]);

  const active = tiers.state.status === "ready" ? rewardsActive(tiers.state.data) : null;
  const today = totals ? windowTotal(totals.counted, totals.tipTimeMs, 1, totals.registeredMs) : null;
  const week = totals ? windowTotal(totals.counted, totals.tipTimeMs, 7, totals.registeredMs) : null;
  const month = totals ? windowTotal(totals.counted, totals.tipTimeMs, 30, totals.registeredMs) : null;
  const since = totals ? sinceRegistration(totals.counted, totals.tipTimeMs, totals.registeredMs) : null;
  const countedNow = totals ? Math.min(totals.target, totals.counted.size) : 0;
  const view = (value: { received: bigint; complete: boolean } | null) => value === null ? "…" : `${money(net, value.received, privacy)}${value.complete ? "" : " so far"}`;
  const page1 = list.state.status === "ready" ? list.state.data : null;
  const lastPage = page1 === null ? 1 : Math.max(1, Math.ceil(page1.total / PAGE));

  return <div className="validator-section">
    <h3 tabIndex={-1} ref={heading}>Rewards</h3>
    {active === false && <p className="flow-note" role="note">Block rewards are not active yet on this network, so a validator receives only fees for now. An empty list is normal at first.</p>}
    <dl className="validator-totals" aria-label="What this validator received">
      <div><dt>Today (UTC)</dt><dd>{view(today)}</dd></div>
      <div><dt>Last 7 days</dt><dd>{view(week)}</dd></div>
      <div><dt>Last 30 days</dt><dd>{view(month)}</dd></div>
      <div><dt>Since registration</dt><dd>{view(since)}</dd></div>
    </dl>
    {recounting && <p className="flow-note" role="status">{progress
      ? `Counting rewards for ${progress.done} of ${progress.target} UTC ${progress.target === 1 ? "day" : "days"}.`
      : "Updating…"}</p>}
    <p className="flow-note" aria-live="polite" aria-busy={recounting}>
      {totalsError ? <span role="alert">{totalsError.message} {totals && STALE_READ}{" "}
          {!totalsError.notFound && <button type="button" className="text-link" disabled={recounting} onClick={() => setAgain(value => value + 1)}>Retry</button>}</span>
        : recounting ? null
          : totals?.running ? `Counting: ${countedNow} of ${totals.target} ${totals.target === 1 ? "day" : "days"}${busy ? ". The indexer is busy. Trying again." : ""}`
          : totals ? `Counted ${totals.target} UTC ${totals.target === 1 ? "day" : "days"}. Days are UTC days; the last 7 and 30 days include today.` : "Counting the days…"}
      {!totalsError && totals && !totals.running && since && !since.complete && <> <button type="button" className="text-link" disabled={recounting} onClick={() => setDepth(value => value + MORE_DAYS)}>Count more</button></>}
    </p>
    <ReadStatus state={list.state} retry={list.retry} reading="Reading the blocks…" busyNow={busy} />
    {page1 && page1.blocks.length === 0 && <p className="flow-note">{page === 1 ? "No blocks yet. A validator forges blocks once it holds a seat." : "No blocks on this page."}</p>}
    {page1 && page1.blocks.length > 0 && <table className="validator-table">
      <caption>Blocks forged by this validator, newest first</caption>
      <thead><tr><th scope="col">Block</th><th scope="col">Time</th><th scope="col">Round</th><th scope="col" className="num">Block reward</th><th scope="col" className="num">Fees</th><th scope="col" className="num">Received</th></tr></thead>
      <tbody>{page1.blocks.map(block => <tr key={block.height}>
        <th scope="row">{block.height}</th><td>{formatCalendarTime(block.timeMs, calendar)}</td><td>{block.round}</td>
        <td className="num">{money(net, block.reward, privacy)}</td><td className="num">{money(net, block.fees, privacy)}</td><td className="num">{money(net, block.received, privacy)}</td>
      </tr>)}</tbody>
    </table>}
    <p className="flow-note">Received is what reached this account after Development and Ecosystem Funding and the burned part of the fees. A jailed validator's block reward is withheld; only fees are paid.</p>
    {page1 && <div className="flow-actions">
      <button type="button" className="button button-ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button>
      <span>Page {page} of {lastPage}</span>
      <button type="button" className="button button-ghost" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>Older</button>
    </div>}
    {page1 && <ReadAt stamp={page1.stamp} appHeight={appHeight} calendar={calendar} />}
    {totals && <p className="flow-note">Counted from {utcDayLabel(daysBack(totals.tipTimeMs, totals.target).at(-1)?.start ?? totals.tipTimeMs)} to block {totals.tipHeight}.</p>}
  </div>;
}
