import { useCallback, useEffect, useMemo, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { heartwoodOf } from "./heartwoodNetwork";
import { HeartwoodReader } from "./shared/wallet-ops/heartwood";
import type { WalletReference } from "./storage";
import { ownValidator } from "./validator";
import { RewardsSection } from "./ValidatorRewards";
import { ppmText, reliabilityReasonText, seatText } from "./validatorFigures";
import { validatorReads, type SeatState, type ValidatorReads, type ValidatorRecord } from "./validatorReads";
import { ProductionSection, RoundsSection, SharingSection, VotersSection } from "./ValidatorSections";
import { DirectoryError, HIDDEN, InactivityNotice, ReadAt, ReadStatus, money, useQueueBusy, useRead, type ReadState } from "./validatorUi";
import { STATUS_WORDS, safeText } from "./walletData";
import { WalletSelect, type WalletPageProps } from "./WalletPages";
import "./validator-dashboard.css";

export type ValidatorSection = "overview" | "rewards" | "production" | "rounds" | "voters" | "sharing";
type SectionChoice = { initialSection?: ValidatorSection; onSection?: (section: ValidatorSection) => void };
const SECTIONS: readonly { readonly id: ValidatorSection; readonly label: string }[] = [
  { id: "overview", label: "Overview" }, { id: "rewards", label: "Rewards" }, { id: "production", label: "Production" },
  { id: "rounds", label: "Ranking history" }, { id: "voters", label: "Voters" }, { id: "sharing", label: "Sharing" },
];

/** Five minutes: how often the sums of the Rewards section are counted again. */
const TICK_MS = 300_000;

/** The reads of a connected network, or null when the network is not a node's. */
export function readsFor(net: object): ValidatorReads | null {
  const connected = heartwoodOf(net);
  return connected ? validatorReads(new HeartwoodReader(connected.reader.target, connected.reader.post)) : null;
}

/** The status of the record in words, with what a resignation means for the seat. */
function resignedNote(status: ValidatorRecord["status"]): string | null {
  if (status === "resigned-temporary") return "This validator has resigned for now. A validator that holds a seat keeps it and keeps forging until another validator replaces it, so its rewards continue. Revoke the resignation on the Validator profile page.";
  if (status === "resigned-permanent") return "This validator has resigned for good. A validator that holds a seat keeps it and keeps forging until another validator replaces it, so its rewards continue until then.";
  return null;
}

function Overview(props: { net: WalletPageProps["net"]; record: ValidatorRecord; seat: ReadState<SeatState | null>; refreshing: boolean; privacy: boolean; calendar: WalletPageProps["calendar"]; appHeight: bigint; rate: { ppm: number | null; reason: string | null } | null }) {
  const { record, privacy } = props;
  const seat = props.seat.status === "ready" ? props.seat.data : null;
  const ranking = record.ranking;
  const rank = ranking?.rank ?? null;
  const waiting = seat?.eligible === true && record.status === "active" && (ranking?.withinSeatLimit === true || seat.change === "entering");
  const seatUnavailable = seat === null && props.seat.status !== "loading";
  let seatWords = "Reading seat status…";
  if (seat) seatWords = seatText(seat, waiting);
  else if (seatUnavailable) seatWords = rank === null ? "Not ranked yet" : "Seat status unavailable";
  return <div className="validator-section">
    <h3>Overview</h3>
    <dl className="flow-facts validator-overview">
      <div><dt>Name</dt><dd>{safeText(record.name)}</dd></div>
      <div className="validator-address"><dt>Address</dt><dd><code>{privacy ? "••••••••••••" : safeText(record.address)}</code></dd></div>
      <div><dt>Status</dt><dd data-status={record.status}>{STATUS_WORDS[record.status]}</dd></div>
      <div><dt>Seat</dt><dd>{seatWords}</dd></div>
      <div><dt>Rank</dt><dd>{seat?.seated && seat.seatedRank != null ? `${seat.seatedRank} among the seated validators` : rank !== null ? `${rank} in the vote ranking` : "No rank yet"}</dd></div>
      <div><dt>Vote weight</dt><dd>{ranking ? money(props.net, ranking.voteWeight, privacy) : "None yet"}</dd></div>
      <div><dt>Voters</dt><dd>{ranking ? (privacy ? HIDDEN : String(ranking.voters)) : "None yet"}</dd></div>
      <div><dt>Production, last 30 days</dt><dd>{props.rate === null ? "Open Production to read it" : props.rate.ppm === null ? reliabilityReasonText(props.rate.reason ?? undefined) : `${ppmText(props.rate.ppm)} of assigned slots forged`}</dd></div>
      <div><dt>Registered at height</dt><dd>{record.registrationHeight}</dd></div>
      {record.softwareVersion && <div><dt>Software</dt><dd>{safeText(record.softwareVersion)}</dd></div>}
    </dl>
    {seatUnavailable && <p className="flow-note">The network’s round roster is unavailable.</p>}
    {props.refreshing && <p className="flow-note" role="status">Refreshing validator status…</p>}
    <ReadAt stamp={record.stamp} appHeight={props.appHeight} calendar={props.calendar} />
  </div>;
}

function Body(props: WalletPageProps & SectionChoice & { address: string; reads: ValidatorReads; cacheKey: string; onProfile: () => void }) {
  const { net, reads, address, onProfile } = props;
  const privacy = props.hideBalances === true;
  const height = props.data.height;
  const [section, setSection] = useState<ValidatorSection>(props.initialSection ?? "overview");
  function select(next: ValidatorSection) {
    setSection(next);
    props.onSection?.(next);
  }
  const [rate, setRate] = useState<{ ppm: number | null; reason: string | null } | null>(null);
  const [tick, setTick] = useState(0);
  const busy = useQueueBusy(reads.queue);
  useEffect(() => { const timer = setInterval(() => setTick(value => value + 1), TICK_MS); return () => clearInterval(timer); }, []);
  const record = useRead(() => reads.record(address), address, height, "The validator could not be read");
  const seat = useRead(() => reads.seat(address), address, height, "The seat could not be read");
  const onRate = useCallback((ppm: number | null, reason: string | null) => setRate({ ppm, reason }), []);
  const data = record.state.status === "ready" ? record.state.data : null;
  // A heavy section is read again when a new round starts, and so at most every round (424 seconds on a network of 53 slots).
  const round = data?.ranking?.round ?? 0;
  const common = { net, reads, appHeight: height, privacy, calendar: props.calendar };
  const note = data ? resignedNote(data.status) : null;
  return <div>
    <nav className="wallet-tabs" aria-label="Validator sections">{SECTIONS.map(item =>
      <button key={item.id} type="button" aria-pressed={section === item.id} className={section === item.id ? "active" : ""} onClick={() => select(item.id)}>{item.label}</button>)}</nav>
    <div className="validator-body">
      <ReadStatus state={record.state} retry={record.retry} reading="Reading the validator…" busyNow={busy} />
      {data?.inactivity ? <InactivityNotice details={data.inactivity} />
        : note && <p className="flow-note validator-banner" role="note">{note}</p>}
      {data && section === "overview" && <>
        <Overview net={net} record={data} seat={seat.state} refreshing={record.refreshing || seat.refreshing} privacy={privacy} calendar={props.calendar} appHeight={height} rate={rate} />
        {seat.state.status !== "loading" && <ReadStatus state={seat.state} retry={seat.retry} reading="" />}
      </>}
      {data && section === "rewards" && <RewardsSection {...common} record={data} cacheKey={props.cacheKey} tick={tick} />}
      {data && section === "production" && <ProductionSection {...common} record={data} refresh={round} onRate={onRate} />}
      {data && section === "rounds" && <RoundsSection {...common} record={data} refresh={round} />}
      {data && section === "voters" && <VotersSection {...common} record={data} refresh={height} />}
      {data && section === "sharing" && <SharingSection {...common} record={data} refresh={round} onProfile={onProfile} />}
    </div>
  </div>;
}

/**
 * Validator: how the selected wallet's validator is doing, read-only: its status and seat, the blocks it forged and
 * what they paid, its production, its rank over the rounds, its voters and what it shares with them. The page is for a
 * wallet whose account is a registered validator (`ownValidator`); only that wallet offers the dashboard. A tracked wallet
 * sees the same, as the page builds nothing and signs nothing (it imports nothing from session.ts). `reads` is the
 * reads of the connected network; a test gives its own.
 */
export function ValidatorDashboard(props: WalletPageProps & SectionChoice & { selected: WalletReference | null; reads?: ValidatorReads | null; cacheKey?: string; onProfile: () => void }) {
  const { net, data, selected } = props;
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const own = view ? ownValidator(view.info, data.validators) : undefined;
  const reads = useMemo(() => props.reads === undefined ? readsFor(net) : props.reads, [net, props.reads]);
  let body;
  if (!selected) body = <p className="flow-note">No wallet yet, so there is no validator to show. Create, import or track a wallet first.</p>;
  else if (!view) body = <p className="flow-note">Select a wallet that can be read on this network.</p>;
  else if (data.directoryUnavailable) body = <DirectoryError retry={props.retryDirectory} />;
  else if (!own) body = <p className="flow-note">This wallet's account is not a validator. <button type="button" className="text-link" onClick={props.onProfile}>Open validator profile</button></p>;
  else if (!reads) body = <p className="flow-note">Connect to the confirmed network to read this validator.</p>;
  else {
    const cacheKey = props.cacheKey ?? `${heartwoodOf(net)?.config.genesisHash ?? "network"}:${own.address}`;
    body = <Body key={JSON.stringify([net.chain.nethash, selected.id, own.address, cacheKey])}
      {...props} address={own.address} reads={reads} cacheKey={cacheKey} />;
  }
  return <div><section className="panel validator-panel">
    <div className="panel-head"><h2><ChartNoAxesCombined size={19} aria-hidden="true" />This wallet's validator</h2><WalletSelect {...props} /></div>
    <div className="panel-body">{body}</div>
  </section></div>;
}

