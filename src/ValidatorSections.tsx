import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChainError } from "./shared/wallet-ops/heartwood";
import { TriangleAlert } from "lucide-react";
import { formatCalendarDate, formatCalendarTime, type CalendarMode } from "./calendar";
import type { Network } from "./chainTypes";
import { basisPointsText, ppmText, reliabilityReasonText } from "./validatorFigures";
import { replacedBy, type ReliabilityWindow, type RoundEntry, type ValidatorReads, type ValidatorRecord } from "./validatorReads";
import { HIDDEN, ReadAt, ReadStatus, durationText, failure, money, useQueueBusy, useRead } from "./validatorUi";
import { safeText } from "./walletData";

type SectionProps = { net: Network; reads: ValidatorReads; record: ValidatorRecord; appHeight: bigint; privacy: boolean; calendar?: CalendarMode; refresh: unknown };

/** Moves the focus to the section's heading when the page of its table changes (not when it first shows). */
function useHeadingFocus(page: number) {
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => { if (moved.current) heading.current?.focus(); moved.current = true; }, [page]);
  return heading;
}

function Pager({ page, last, onPage, chronological = true }: {
  page: number; last: number; onPage: (page: number) => void; chronological?: boolean;
}) {
  return <div className="flow-actions">
    <button type="button" className="button button-ghost" disabled={page === 1} onClick={() => onPage(page - 1)}>{chronological ? "Newer" : "Previous"}</button>
    <span>Page {page} of {last}</span>
    <button type="button" className="button button-ghost" disabled={page >= last} onClick={() => onPage(page + 1)}>{chronological ? "Older" : "Next"}</button>
  </div>;
}

// ---- production -----------------------------------------------------------------------------------

const MISSED_PAGE = 25;

/** Production: the slots the validator forged and missed over 30, 90 and 365 days, and the missed slots one by one. */
export function ProductionSection(props: SectionProps & { onRate: (ppm: number | null, reason: string | null) => void }) {
  const { reads, record, appHeight, calendar } = props;
  const address = record.address;
  const busy = useQueueBusy(reads.queue);
  const [page, setPage] = useState(1);
  const heading = useHeadingFocus(page);
  const figures = useRead(() => reads.reliability(address), address, props.refresh, "The production could not be read");
  const missed = useRead(() => reads.missedSlots(address, (page - 1) * MISSED_PAGE, MISSED_PAGE), `${address}:${page}`, page === 1 ? props.refresh : 0, "The missed slots could not be read");
  const { onRate } = props;
  useEffect(() => {
    if (figures.state.status !== "ready") return;
    const month = figures.state.data.windows.find(window => window.days === 30);
    onRate(month?.ppm ?? null, month?.reason ?? null);
  }, [figures.state, onRate]);
  const windows = figures.state.status === "ready" ? figures.state.data.windows : null;
  const slots = missed.state.status === "ready" ? missed.state.data : null;
  const last = slots === null ? 1 : Math.max(1, Math.ceil(slots.total / MISSED_PAGE));
  return <div className="validator-section">
    <h3 tabIndex={-1} ref={heading}>Production</h3>
    <ReadStatus state={figures.state} retry={figures.retry} reading="Reading the production…" busyNow={busy} />
    {windows && <table className="validator-table">
      <caption>Blocks forged and slots missed</caption>
      <thead><tr><th scope="col">Window</th><th scope="col" className="num">Forged</th><th scope="col" className="num">Missed</th><th scope="col">On a seat</th><th scope="col">Production</th></tr></thead>
      <tbody>{windows.map((window: ReliabilityWindow) => <tr key={window.days}>
        <th scope="row">{window.days} days</th><td className="num">{window.produced}</td><td className="num">{window.missed}</td><td>{durationText(window.seatedSeconds)}</td>
        <td>{window.ppm === null ? reliabilityReasonText(window.reason ?? undefined) : `${ppmText(window.ppm)} of assigned slots forged`}</td>
      </tr>)}</tbody>
    </table>}
    <ReadStatus state={missed.state} retry={missed.retry} reading="Reading the missed slots…" busyNow={busy} />
    {slots && slots.slots.length === 0 && <p className="flow-note">{page === 1 ? "No missed slots." : "No missed slots on this page."}</p>}
    {slots && slots.slots.length > 0 && <table className="validator-table">
      <caption>Missed slots, newest first</caption>
      <thead><tr><th scope="col">Slot</th><th scope="col">Time</th><th scope="col" className="num">Next block</th></tr></thead>
      <tbody>{slots.slots.map(slot => <tr key={slot.slot}><th scope="row">{slot.slot}</th><td>{formatCalendarTime(slot.timeMs, calendar)}</td><td className="num">{slot.nextBlock}</td></tr>)}</tbody>
    </table>}
    {slots && slots.total > MISSED_PAGE && <Pager page={page} last={last} onPage={setPage} />}
    {windows && figures.state.status === "ready" && <ReadAt stamp={figures.state.data.stamp} appHeight={appHeight} calendar={calendar} />}
  </div>;
}

// ---- rank over rounds -----------------------------------------------------------------------------

const ROUNDS_PAGE = 50;
const CHART_WIDTH = 600;
const CHART_HEIGHT = 140;
const CHART_PAD = 14;

/** The points of the rank chart, oldest round on the left and rank 1 on top, in whole pixels. */
export function chartPoints(rounds: readonly RoundEntry[]): { x: number; y: number; withinSeatLimit: boolean; round: number; rank: number }[] {
  const ordered = [...rounds].reverse();
  const ranks = ordered.map(entry => entry.rank);
  const best = Math.min(...ranks);
  const worst = Math.max(...ranks);
  const span = Math.max(1, worst - best);
  const across = CHART_WIDTH - 2 * CHART_PAD;
  const down = CHART_HEIGHT - 2 * CHART_PAD;
  return ordered.map((entry, index) => ({
    x: CHART_PAD + (ordered.length === 1 ? Math.floor(across / 2) : Math.floor((index * across) / (ordered.length - 1))),
    y: CHART_PAD + (worst === best ? Math.floor(down / 2) : Math.floor(((entry.rank - best) * down) / span)),
    withinSeatLimit: entry.withinSeatLimit, round: entry.round, rank: entry.rank,
  }));
}

/** A step line of the rank from round to round, drawn without a chart library. The table under it is its text. */
function RankChart({ rounds }: { rounds: readonly RoundEntry[] }) {
  if (rounds.length === 0) return null;
  const points = chartPoints(rounds);
  const path = points.map((point, index) => index === 0 ? `M${point.x} ${point.y}` : `H${point.x} V${point.y}`).join(" ");
  const first = points[0]!;
  const lastPoint = points[points.length - 1]!;
  const label = points.length === 1 ? `Rank ${first.rank} in round ${first.round}. The table below has every figure.`
    : `Rank over ${points.length} rounds, round ${first.round} to round ${lastPoint.round}: from rank ${first.rank} to rank ${lastPoint.rank}. Rank 1 is at the top. The table below has every figure.`;
  return <svg className="validator-chart" viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} role="img" aria-label={label}>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="2" />
    {points.map(point => <circle key={point.round} cx={point.x} cy={point.y} r="3.5" stroke="currentColor" strokeWidth="2" fill={point.withinSeatLimit ? "currentColor" : "none"} />)}
  </svg>;
}

type RoundPage = Awaited<ReturnType<ValidatorReads["rounds"]>>;

function validRounds(page: RoundPage, previous: readonly RoundEntry[]): boolean {
  if (page.rounds.length > ROUNDS_PAGE || previous.length + page.rounds.length > page.total) return false;
  if (!page.rounds.length) return page.total === 0;
  // A validator need not be ranked every round. Only the order, not the distance, is fixed.
  const last = previous.at(-1)?.round;
  return page.rounds.every(({ round }, i) => i ? round < page.rounds[i - 1].round : last === undefined || round < last);
}

/** Vote ranking over the rounds, newest first, with the rank as a chart. */
export function RoundsSection(props: SectionProps) {
  const { net, reads, record, appHeight, privacy, calendar } = props;
  const address = record.address;
  const busy = useQueueBusy(reads.queue);
  const first = useRead(async () => {
    const page = await reads.rounds(address, 0, ROUNDS_PAGE);
    if (!validRounds(page, [])) throw new ChainError("bad-answer", "The rounds could not be read");
    return page;
  }, address, props.refresh, "The rounds could not be read");
  const head = first.state.status === "ready" ? first.state.data : null;
  const [extended, setExtended] = useState<{ head: RoundPage; rows: readonly RoundEntry[] } | null>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<{ head: RoundPage; message: string; refresh?: boolean } | null>(null);
  const latest = useRef(head);
  const pending = useRef<object | null>(null);
  useLayoutEffect(() => {
    latest.current = head;
    if (!head) { pending.current = null; setReading(false); setExtended(null); setProblem(null); }
  }, [head]);
  useLayoutEffect(() => () => { pending.current = null; }, [address]);
  const shown = head ? extended?.head === head ? extended.rows : head.rounds : [];

  async function loadEarlier() {
    if (!head || pending.current) return;
    const attempt = {};
    pending.current = attempt;
    setReading(true);
    setProblem(null);
    let start = head;
    let rows = shown;
    try {
      // A new first page changes the meaning of every offset. Restart from that page at most once.
      for (let pass = 0; pass < 2; pass++) {
        const page = await reads.rounds(address, rows.length, ROUNDS_PAGE).catch(error => {
          if (latest.current === start) throw error;
          return null;
        });
        const current = latest.current;
        if (pending.current !== attempt || !current) return;
        if (current !== start) {
          start = current;
          rows = current.rounds;
          if (rows.length === current.total) return;
          continue;
        }
        if (!page) break;
        if (page.total !== start.total && validRounds(page, [])) {
          setProblem({ head: start, message: "The round list changed. Refresh the list and try again.", refresh: true });
          return;
        }
        if (page.total !== start.total || !validRounds(page, rows)) break;
        setExtended({ head: start, rows: [...rows, ...page.rounds] });
        return;
      }
      throw new ChainError("bad-answer", "The earlier rounds could not be read");
    } catch (error) {
      if (pending.current === attempt) setProblem({ head: start, message: failure(error, "The earlier rounds could not be read").message });
    } finally {
      if (pending.current === attempt) { pending.current = null; setReading(false); }
    }
  }
  return <div className="validator-section">
    <h3>Ranking history</h3>
    <ReadStatus state={first.state} retry={first.retry} reading="Reading the rounds…" busyNow={busy} />
    {head && shown.length === 0 && <p className="flow-note">No rounds yet. A validator has an entry for each round it was ranked in.</p>}
    {shown.length > 0 && <>
      <RankChart rounds={shown} />
      <table className="validator-table">
        <caption>Vote ranking by round, newest first. Filled dots mark ranks within the network’s seat limit.</caption>
        <thead><tr><th scope="col">Round</th><th scope="col">Snapshot</th><th scope="col" className="num">Rank</th><th scope="col">Within seat limit</th><th scope="col" className="num">Vote weight</th><th scope="col" className="num">Voters</th></tr></thead>
        <tbody>{shown.map(entry => <tr key={entry.round}>
          <th scope="row">{entry.round}</th><td>{formatCalendarTime(entry.timeMs, calendar)}</td><td className="num">{entry.rank}</td><td>{entry.withinSeatLimit ? "Yes" : "No"}</td>
          <td className="num">{money(net, entry.voteWeight, privacy)}</td><td className="num">{entry.voters}</td>
        </tr>)}</tbody>
      </table>
      {head && shown.length < head.total && <div className="flow-actions"><button type="button" className="button button-ghost" disabled={reading} onClick={() => { void loadEarlier(); }}>{reading ? "Reading…" : "Show earlier rounds"}</button></div>}
      {problem?.head === head && <p role="alert" className="flow-error">{problem.message}
        {problem.refresh && <> <button type="button" className="text-link" disabled={first.refreshing || reading}
          onClick={() => { setProblem(null); first.retry(); }}>Retry</button></>}
      </p>}
    </>}
    {head && <ReadAt stamp={head.stamp} appHeight={appHeight} calendar={calendar} />}
  </div>;
}

// ---- voters ---------------------------------------------------------------------------------------

const VOTERS_PAGE = 25;

/** The accounts whose vote names this validator, heaviest first. */
export function VotersSection(props: SectionProps) {
  const { net, reads, record, appHeight, privacy, calendar } = props;
  const address = record.address;
  const busy = useQueueBusy(reads.queue);
  const [page, setPage] = useState(1);
  const heading = useHeadingFocus(page);
  const voters = useRead(() => reads.voters(address, (page - 1) * VOTERS_PAGE, VOTERS_PAGE), `${address}:${page}`, page === 1 ? props.refresh : 0, "The voters could not be read");
  const data = voters.state.status === "ready" ? voters.state.data : null;
  return <div className="validator-section">
    <h3 tabIndex={-1} ref={heading}>Voters</h3>
    <ReadStatus state={voters.state} retry={voters.retry} reading="Reading the voters…" busyNow={busy} />
    {data && <p className="flow-note">{data.total === 1 ? "1 account votes" : `${data.total} accounts vote`} for this validator.</p>}
    {data && data.voters.length === 0 && <p className="flow-note">{page === 1 ? "No account votes for this validator yet." : "No voters on this page."}</p>}
    {data && data.voters.length > 0 && <table className="validator-table">
      <caption>Voters, heaviest first</caption>
      <thead><tr><th scope="col">Voter</th><th scope="col" className="num">Weight</th><th scope="col" className="num">Share of their vote</th><th scope="col">Counts</th></tr></thead>
      <tbody>{data.voters.map(voter => <tr key={voter.address}>
        <th scope="row"><code>{safeText(voter.address)}</code></th><td className="num">{privacy ? HIDDEN : money(net, voter.weight, false)}</td>
        <td className="num">{privacy ? HIDDEN : basisPointsText(voter.basisPoints)}</td>
        <td>{voter.counts ? "Yes" : "No: this account's balance is above the weight limit"}</td>
      </tr>)}</tbody>
    </table>}
    {data && data.total > VOTERS_PAGE && <Pager chronological={false} page={page} last={Math.max(1, Math.ceil(data.total / VOTERS_PAGE))} onPage={setPage} />}
    {data && <ReadAt stamp={data.stamp} appHeight={appHeight} calendar={calendar} />}
  </div>;
}

// ---- sharing --------------------------------------------------------------------------------------

const SHARING_PAGE = 10;

/** The interval of a declared term in words. */
export function intervalWord(days: number): string {
  return days === 1 ? "Daily" : days === 7 ? "Weekly" : `Every ${days} days`;
}

/** What the validator shares with its voters: the declared terms and what the indexer measured of the payouts. */
export function SharingSection(props: SectionProps & { onProfile: () => void }) {
  const { net, reads, record, appHeight, privacy, calendar } = props;
  const address = record.address;
  const busy = useQueueBusy(reads.queue);
  const terms = useRead(() => reads.terms(address), address, props.refresh, "The sharing terms could not be read");
  const [page, setPage] = useState(1);
  const heading = useHeadingFocus(page);
  const sharing = useRead(() => reads.sharing(address, (page - 1) * SHARING_PAGE, SHARING_PAGE), `${address}:${page}`, page === 1 ? props.refresh : 0, "The sharing measurement could not be read");
  const declared = terms.state.status === "ready" ? terms.state.data : null;
  const running = declared?.running;
  const measured = sharing.state.status === "ready" ? sharing.state.data : null;
  const replaced = declared ? replacedBy(declared.timeline) : [];
  const elsewhere = declared?.inForce && measured ? measured.intervals.some(interval => interval.state === "settling" && interval.payoutAddress !== declared.inForce!.payoutAddress) : false;
  return <div className="validator-section">
    <h3 tabIndex={-1} ref={heading}>Sharing</h3>
    <ReadStatus state={terms.state} retry={terms.retry} reading="Reading the terms…" busyNow={busy} />
    {declared && declared.timeline.length === 0 && <p className="flow-note">No sharing terms declared. <button type="button" className="text-link" onClick={props.onProfile}>Open validator profile to declare the reward share</button></p>}
    {(running || declared?.inForce) && <div className="validator-terms">
      {running && <section aria-label="Running interval">
        <h4>Running interval</h4>
        {running === "unknown" ? <p className="flow-note">The running interval could not be verified.</p> : <dl className="flow-facts">
          <div><dt>Shared with voters</dt><dd>{basisPointsText(running.terms.shareBasisPoints)}</dd></div>
          <div><dt>Payout interval</dt><dd>{intervalWord(running.terms.intervalDays)}</dd></div>
          <div><dt>Payout address</dt><dd><code>{safeText(running.terms.payoutAddress)}</code></dd></div>
          <div><dt>Period</dt><dd>{formatCalendarTime(running.startMs, calendar)} to {formatCalendarTime(running.endMs, calendar)}</dd></div>
        </dl>}
      </section>}
      {declared && declared.inForce && <section aria-label="Current declaration">
        <h4>Current declaration</h4>
        <dl className="flow-facts">
          <div><dt>Shared with voters</dt><dd>{basisPointsText(declared.inForce.shareBasisPoints)} shared with voters</dd></div>
          <div><dt>Payout interval</dt><dd>{intervalWord(declared.inForce.intervalDays)}</dd></div>
          <div><dt>Payout address</dt><dd><code>{safeText(declared.inForce.payoutAddress)}</code></dd></div>
          <div><dt>In force from</dt><dd>{formatCalendarTime(declared.inForce.effectiveFromMs, calendar)}</dd></div>
          <div><dt>Declared at height</dt><dd>{declared.inForce.declaredAt}</dd></div>
        </dl>
      </section>}
    </div>}
    {declared && declared.timeline.length > 0 && !declared.inForce && <p className="flow-note">The declared terms are not in force yet.</p>}
    {declared && (declared.timeline.length > 1 || (declared.timeline.length === 1 && !declared.inForce)) && <table className="validator-table">
      <caption>Declared terms, oldest first</caption>
      <thead><tr><th scope="col">Declared at height</th><th scope="col" className="num">Share</th><th scope="col">Payout interval</th><th scope="col">Payout address</th><th scope="col">In force from</th></tr></thead>
      <tbody>{declared.timeline.map((entry, at) => <tr key={`${entry.declaredAt}-${entry.effectiveFromMs}`}>
        <th scope="row">{entry.declaredAt}</th><td className="num">{basisPointsText(entry.shareBasisPoints)}</td><td>{intervalWord(entry.intervalDays)}</td><td><code>{safeText(entry.payoutAddress)}</code></td>
        <td>{replaced[at] == null ? formatCalendarTime(entry.effectiveFromMs, calendar) : `Never in force: replaced by the declaration at height ${replaced[at]}`}</td>
      </tr>)}</tbody>
    </table>}
    <h4>What the voters were paid</h4>
    <ReadStatus state={sharing.state} retry={sharing.retry} reading="Reading the measurement…" busyNow={busy} />
    {measured && measured.intervals.length === 0 && <p className="flow-note">{page === 1 ? "Nothing measured yet. An interval is measured once it has ended." : "No periods on this page."}</p>}
    {measured && measured.intervals.length > 0 && <>
      {measured.summary.closed === 0
        ? <p>No interval is closed yet, so there is no measured payout ratio.</p>
        : <p>Measured payout ratio, last 30 days: <strong>{ppmText(measured.summary.ratioPpm)}</strong>. {measured.summary.withShortfall} of {measured.summary.closed} closed intervals show a shortfall.</p>}
      <table className="validator-table">
        <caption>Sharing intervals, newest first</caption>
        <thead><tr><th scope="col">Period</th><th scope="col">State</th><th scope="col">Terms of the period</th><th scope="col" className="num">Pool</th><th scope="col" className="num">Owed</th><th scope="col" className="num">Expected by voters</th><th scope="col" className="num">Paid to voters</th><th scope="col" className="num">Shortfall</th><th scope="col" className="num">Measured ratio</th></tr></thead>
        <tbody>{measured.intervals.map(interval => <tr key={interval.startMs}>
          <th scope="row">{formatCalendarDate(interval.startMs, calendar)} to {formatCalendarDate(interval.endMs - 1, calendar)}</th>
          <td>{interval.state === "closed" ? "Closed" : "Settling"}</td>
          <td>{basisPointsText(interval.shareBasisPoints)} · {intervalWord(interval.intervalDays)} <code>{safeText(interval.payoutAddress)}</code></td>
          <td className="num">{money(net, interval.pool, privacy)}</td><td className="num">{money(net, interval.owed, privacy)}</td>
          <td className="num">{money(net, interval.expected, privacy)}</td><td className="num">{money(net, interval.credited, privacy)}</td>
          <td className="num">{money(net, interval.shortfall, privacy)}</td><td className="num">{ppmText(interval.ratioPpm)}</td>
        </tr>)}</tbody>
      </table>
      <ul className="validator-flags">{measured.intervals.filter(interval => interval.state === "closed" && interval.showsShortfall).map(interval => <li key={interval.startMs}>
        <TriangleAlert size={15} aria-hidden="true" /> <span>{formatCalendarDate(interval.startMs, calendar)}: {privacy ? "Voters were paid less than the declared share" : `Voters were paid ${money(net, interval.shortfall, false)} less than the declared share`}</span>
      </li>)}</ul>
      {measured.total > SHARING_PAGE && <p className="flow-note">Periods {(page - 1) * SHARING_PAGE + 1} to {(page - 1) * SHARING_PAGE + measured.intervals.length} of {measured.total} in the last 30 days.</p>}
      {elsewhere && <p className="flow-note">A settling period is paid from the address of its own terms, shown in the table, and that is not the address in force now.</p>}
      <p className="flow-note">A period is settling until it has ended and the same length of time has passed after it, which is when voters' payouts are counted. The indexer measures; it does not rank or judge.</p>
    </>}
    {measured && measured.total > SHARING_PAGE && <Pager page={page} last={Math.max(1, Math.ceil(measured.total / SHARING_PAGE))} onPage={setPage} />}
    {measured && <ReadAt stamp={measured.stamp} appHeight={appHeight} calendar={calendar} />}
  </div>;
}
