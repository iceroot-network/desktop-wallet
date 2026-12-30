import { ValidatorBadge } from "./ValidatorBadge";
import { shortAddress } from "./WalletPages";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Copy, ListFilter, Rows3, Rows4, Search } from "lucide-react";
import { Amount } from "./amount";
import type { Network, ValidatorInfo, ValidatorStatus } from "./chainTypes";
import { heartwoodOf } from "./heartwoodNetwork";
import { InfoDialog } from "./InfoDialog";
import type { VoteCandidate } from "./validatorReads";
import { voteUnavailableMessage } from "./voteAttestation";
import type { VoteEntry } from "./shared/wallet-ops/pqOperations";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { formatAmount, safeText, STATUS_WORDS, uptime } from "./walletData";
import "./validator-table.css";

type Candidate = VoteCandidate;
type Row = Candidate & { info?: ValidatorInfo };

function voteNotice(candidate: Candidate) {
  if (candidate.voteOffline) {
    return { label: "Vote unavailable", accessibleLabel: "Vote unavailable", description: voteUnavailableMessage([safeText(candidate.name)]) };
  }
  if (candidate.voteOffline === undefined && candidate.noAttestation) {
    return { label: "No attestation", accessibleLabel: "No recent attestation", description: "No recent attestation. The network may refuse a vote for this validator." };
  }
  return null;
}

type SortKey = "rank" | "name" | "status" | "weight" | "blocks" | "production" | "voters" | "relative";
type Filter = "all" | "seated" | ValidatorStatus;
export type Seating = { seated: ReadonlySet<string>; standby: ReadonlySet<string> };
type Choice = {
  names: readonly string[];
  change?: (names: string[]) => void;
  maximum: number;
  warning?: ReactNode;
};
type Props = {
  directory: readonly ValidatorInfo[];
  seating?: Seating | null;
  net?: Network;
  /** When editing, the relay's voting list alone determines who may be selected. */
  candidates?: readonly Candidate[];
  current?: readonly VoteEntry[];
  choice?: Choice;
  hideBalances?: boolean;
  actions?: ReactNode;
};

function sortValue({ name, info }: Row, key: SortKey) {
  switch (key) {
    case "rank": return info?.rank;
    case "name": return name;
    case "status": return info && STATUS_WORDS[info.status];
    case "relative":
    case "weight": return info?.voteWeight;
    case "voters": return info?.voters;
    case "blocks": return info?.production.produced;
    case "production": return info && uptime(info);
  }
}

// A constant number of slots keeps both arrows still as the window moves.
function pages(page: number, count: number) {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, null, count];
  if (page >= count - 3) return [1, null, count - 4, count - 3, count - 2, count - 1, count];
  return [1, null, page - 1, page, page + 1, null, count];
}

function PercentBar({ percent, title }: { percent: number; title: string }) {
  return <span className="vt-production" title={title}>
    <i aria-hidden="true"><b style={{ width: `${percent}%` }} /></i>{percent.toFixed(2)}%
  </span>;
}

function Production({ info }: { info: ValidatorInfo }) {
  const percent = uptime(info);
  return percent === null ? <>No slots yet</> :
    <PercentBar percent={percent} title={`Produced ${info.production.produced} ${info.production.produced === 1n ? "block" : "blocks"} · missed ${info.production.missed} ${info.production.missed === 1n ? "slot" : "slots"}`} />;
}

const relativeLabel = "Vote weight as a percentage of the largest vote weight in the directory";

export function ValidatorTable({ directory, seating, net, candidates, current, choice, hideBalances, actions }: Props) {
  const [query, setQuery] = useState("");
  const [requestedFilter, setFilter] = useState<Filter>("all");
  const filter = !choice && !seating && (requestedFilter === "seated" || requestedFilter === "standby") ? "all" : requestedFilter;
  const [onlySelected, setOnlySelected] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "rank", descending: false });
  const [compact, setCompact] = useState(!choice);
  const [requestedPage, setPage] = useState(1);
  const [detail, setDetail] = useState<Candidate | null>(null);
  const [copyMessage, setCopyMessage] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  // Size the scroll area only. A wrapped heading or banner must never change which ranks are on a page.
  useLayoutEffect(() => {
    const table = card.current;
    const content = table?.closest<HTMLElement>(".content");
    const tools = toolbar.current;
    if (!table || !content || !tools || !window.ResizeObserver) return;
    const fit = () => {
      const room = content.getBoundingClientRect().bottom - content.scrollTop - table.getBoundingClientRect().top;
      table.style.setProperty("--vt-tools-height", `${tools.getBoundingClientRect().height}px`);
      table.style.setProperty("--vt-room", `${Math.floor(room)}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    observer.observe(tools);
    for (const element of content.querySelectorAll(".page-frame > *, .vt-page > *")) {
      if (!element.contains(table)) observer.observe(element);
    }
    fit();
    return () => observer.disconnect();
  }, []);
  // The current relay supplies voters but no production counters. Do not imply missed slots.
  const production = directory.some(row => row.production.produced || row.production.missed || row.production.productivityBasisPoints !== undefined);
  const highest = directory.reduce((max, v) => v.voteWeight > max ? v.voteWeight : max, 0n);
  function relative(info: ValidatorInfo) {
    if (hideBalances) return "••••";
    if (!highest) return "—";
    return <PercentBar percent={Number(info.voteWeight * 10_000n / highest) / 100} title={relativeLabel} />;
  }
  const rows = useMemo(() => {
    const lookup = new Map(directory.map(info => [info.name, info]));
    return (candidates ?? directory).map((candidate: Candidate) => {
      const { name, address } = candidate;
      const info = lookup.get(name);
      return { name, address, voteOffline: candidate.voteOffline, noAttestation: candidate.noAttestation, info: info?.address === address ? info : undefined };
    });
  }, [directory, candidates]);
  const selected = useMemo(() => new Set(choice?.names), [choice?.names]);
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const members = !choice && (filter === "seated" || filter === "standby") ? seating?.[filter] : undefined;
    const list = rows.filter(row =>
      (!onlySelected || selected.has(row.name)) &&
      (members ? members.has(row.address) : filter === "all" || filter === row.info?.status) &&
      (!needle || row.name.toLowerCase().includes(needle) || row.address.toLowerCase().includes(needle)));
    // Rank is optional. Unknown values stay last in both directions.
    if ((sort.key === "weight" || sort.key === "relative") && hideBalances) return list;
    return list.sort((a, b) => {
      const left = sortValue(a, sort.key);
      const right = sortValue(b, sort.key);
      if (left == null || right == null) return Number(left == null) - Number(right == null);
      return (left === right ? 0 : left < right ? -1 : 1) * (sort.descending ? -1 : 1);
    });
  }, [rows, filter, needle, selected, onlySelected, sort, hideBalances, choice, seating]);
  // The status reports activeValidators in force at the tip, including after a milestone change.
  const seats = net && heartwoodOf(net)?.status.seats;
  const size = seats || Math.max(rows.length, 1);
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const page = Math.min(requestedPage, pageCount);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [page, size, sort, filter, onlySelected, needle]);
  const start = (page - 1) * size;
  const shown = filtered.slice(start, start + size);
  const pageSelected = shown.filter(row => selected.has(row.name)).length;
  const allSelected = shown.length > 0 && pageSelected === shown.length;
  const canSelect = !!choice?.change;
  const full = !!choice && selected.size >= choice.maximum;
  const pageNumbers = pages(page, pageCount);
  const active = detail && rows.find(row => row.name === detail.name && row.address === detail.address);
  const activeNotice = active && voteNotice(active);
  const currentShare = current?.find(entry => entry.validator === active?.name)?.basisPoints;
  const displayWeight = (info?: ValidatorInfo) => hideBalances ? "••••" : info && net ? formatAmount(net, info.voteWeight) : "—";

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
          search.current?.closest("[inert]") || (event.target instanceof Element && event.target.closest("input, select, textarea, [contenteditable]"))) return;
      event.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);

  function toggle(targets: readonly Candidate[], remove: boolean) {
    if (!choice?.change) return;
    const next = new Set(selected);
    for (const row of targets) {
      if (remove) next.delete(row.name);
      else if (next.size < choice.maximum) next.add(row.name);
    }
    choice.change([...next]);
  }
  function chooseFilter(value: Filter, picked = false) {
    setOnlySelected(picked);
    setFilter(value);
    setPage(1);
  }
  function tab(text: string, value: Filter, count: number | undefined, picked = false) {
    return <button type="button" aria-pressed={picked ? onlySelected : !onlySelected && filter === value}
      disabled={count === undefined} onClick={() => chooseFilter(value, picked)}>{text} <small>{count ?? "—"}</small></button>;
  }
  function heading(key: SortKey, title: string) {
    const disabled = (key === "weight" || key === "relative") && hideBalances;
    const chosen = !disabled && sort.key === key;
    const Icon = chosen ? sort.descending ? ArrowDown : ArrowUp : ChevronsUpDown;
    const column = key === "relative" ? "production" : key === "voters" ? "blocks" : key;
    return <th scope="col" className={`vt-${column}`} aria-sort={chosen ? sort.descending ? "descending" : "ascending" : undefined}>
      <button type="button" disabled={disabled} title={key === "production" ? "Lifetime share of assigned slots produced" : key === "relative" ? relativeLabel : undefined}
        onClick={() => {
          setSort({ key, descending: chosen ? !sort.descending : ["weight", "production", "blocks", "relative", "voters"].includes(key) });
          setPage(1);
        }}>{title}{!disabled && <Icon size={13} aria-hidden="true" />}</button>
    </th>;
  }

  return <section ref={card} className={`vt-card${compact ? " vt-compact" : ""}`}>
    <h2 className="vt-sr">{choice ? "Voting validators" : "Validator directory"}</h2>
    <div className="vt-scroll" ref={viewport} role="region" aria-label="Validator list" tabIndex={0}>
      <div className="vt-tools" ref={toolbar}>
        <div className="vt-tabs">
          {tab("All validators", "all", rows.length)}
          {choice ? tab("Selected", "all", selected.size, true) : <>
            {tab("Registered", "active", rows.filter(row => row.info?.status === "active").length)}
            {tab("Seated", "seated", seating?.seated.size)}
            {tab("Standby", "standby", seating?.standby.size)}
          </>}
        </div>
        <div className="vt-search-tools">
          <label className="vt-search"><Search size={16} aria-hidden="true" />
            <input type="search" ref={search} aria-label="Find a validator" autoComplete="off" spellCheck={false}
              placeholder="Search name or address" value={query}
              onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
              onChange={event => { setQuery(event.target.value); setPage(1); }} />
            {!query && <kbd>/</kbd>}
          </label>
          <label className="vt-filter"><ListFilter size={16} aria-hidden="true" />
            <select aria-label="Filter validators by status" value={filter} onChange={event => chooseFilter(event.target.value as Filter, onlySelected)}>
              <option value="all">Filters</option>
              {!choice && <option value="seated" disabled={!seating}>Seated</option>}
              {Object.entries(STATUS_WORDS).map(([status, label]) => choice && status === "standby" ? null :
                <option key={status} value={status} disabled={status === "standby" && !seating}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="vt-density" aria-label="Compact rows" title="Compact rows" aria-pressed={compact}
            onClick={() => setCompact(!compact)}>{compact ? <Rows4 size={16} /> : <Rows3 size={16} />}</button>
        </div>
      </div>
      <table aria-label={choice ? "Voting validators" : "Validator directory"}><thead><tr>
        {canSelect && <th scope="col" className="vt-check"><input type="checkbox" aria-label="Select validators on this page"
          ref={input => { if (input) input.indeterminate = !!pageSelected && !allSelected; }}
          checked={allSelected} disabled={!shown.length || (full && !pageSelected)}
          onChange={() => toggle(shown, allSelected || full)} /></th>}
        {heading("rank", "Rank")}{heading("name", "Validator")}{heading("status", "Status")}
        {heading("weight", net ? `Vote weight (${nativeTicker(net)})` : "Vote weight")}
        {production ? heading("blocks", "Blocks") : heading("voters", "Voters")}
        {production ? heading("production", "Production") : heading("relative", "Vs. highest")}
      </tr></thead>
      <tbody>{shown.map(row => {
        const { name, address, info } = row;
        const picked = selected.has(name);
        const notice = voteNotice(row);
        const boundary = !!seats && info?.rank === seats;
        return <tr key={address + name} className={picked ? "vt-picked" : undefined}
          data-seat-line={boundary && sort.key === "rank" ? sort.descending ? "above" : "below" : undefined}>
          {canSelect && <td className="vt-check"><input aria-label={`${safeText(name)} · ${safeText(address)}${notice ? ` · ${notice.accessibleLabel}` : ""}`} type="checkbox"
            checked={picked} disabled={full && !picked} onChange={() => toggle([row], picked)} /></td>}
          <td className="vt-rank">{info?.rank ?? "—"}{boundary &&
            <small title="Rank at the network’s seat limit. Actual seats can differ.">Seat line</small>}</td>
          <th scope="row" className="vt-name"><button type="button" aria-label={`Details for ${safeText(name)}`} title={safeText(address)}
            onClick={event => { opener.current = event.currentTarget; setCopyMessage(""); setDetail(row); }}>
            <ValidatorBadge address={address} />
            <span><strong>{safeText(name)}</strong><code>{safeText(shortAddress(address))}</code></span>
            <ChevronRight className="vt-chevron" size={16} aria-hidden="true" />
          </button></th>
          <td className="vt-status">{notice
            ? <span className="vote-unconfirmed" title={notice.description}>{notice.label}</span>
            : <span data-status={info?.status}>{info ? STATUS_WORDS[info.status] : "—"}</span>}</td>
          <td className="vt-weight" title={displayWeight(info)}>{hideBalances ? "••••" : info && net
            ? Amount.format(info.voteWeight, net.token.decimals, { grouping: true, maxFraction: 2 }) : "—"}</td>
          <td className="vt-blocks">{(production ? info?.production.produced : info?.voters)?.toLocaleString("en-US") ?? "—"}</td>
          <td className="vt-production">{!info ? "—" : production ? <Production info={info} /> : relative(info)}</td>
        </tr>;
      })}</tbody></table>
      {!shown.length && <p className="vt-empty" role="status">{needle ? `No validator matches “${safeText(query.trim())}”.` :
        onlySelected && !selected.size ? "No validators selected yet." : "No validators match this filter."}</p>}
    </div>
    <div className="vt-footer">
      {choice?.warning}
      <nav aria-label="Validator pages">
        <button type="button" aria-label="Previous page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
        {pageNumbers.map((number, i) => number === null ? <span key={`gap-${i}`} aria-hidden="true">…</span> :
          <button key={number} type="button" aria-label={`Page ${number}`} aria-current={number === page ? "page" : undefined} onClick={() => setPage(number)}>{number}</button>)}
        <button type="button" aria-label="Next page" disabled={page === pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
        <span className="vt-range" aria-live="polite">{filtered.length ? `${start + 1}–${start + shown.length}` : "0"} of {filtered.length}</span>
      </nav>
      {actions && <div className="vt-actions">{actions}</div>}
    </div>
    {choice && <div className={`vt-guidance${needle || filter !== "all" || onlySelected ? "" : " vt-sr"}`} aria-live="polite">
      <span>{selected.size} selected of {rows.length}{(needle || filter !== "all" || onlySelected) && ` · ${filtered.length} shown`}</span>
    </div>}
    {active && <InfoDialog title={safeText(active.name)} className="vt-details" closeLabel="Close"
      theme={opener.current?.closest<HTMLElement>("[data-theme]")?.dataset.theme}
      returnFocus={opener} onClose={() => setDetail(null)}>
      <div className="vt-address"><code>{safeText(active.address)}</code>
        <button type="button" className="icon-button" aria-label="Copy validator address" onClick={async () => {
          try { await navigator.clipboard.writeText(active.address); setCopyMessage("Address copied."); }
          catch { setCopyMessage("Copy unavailable. Select the address to copy it."); }
        }}><Copy size={17} /></button>
      </div>
      {copyMessage && <p role="status">{copyMessage}</p>}
      {activeNotice && <p className="vote-unconfirmed">{activeNotice.description}</p>}
      <dl>{active.info && <>
        <div><dt>Status</dt><dd>{STATUS_WORDS[active.info.status]}</dd></div>
        <div><dt>Rank</dt><dd>{active.info.rank ?? "No rank"}</dd></div>
        <div><dt>Vote weight</dt><dd>{displayWeight(active.info)}</dd></div>
        <div><dt>Voters</dt><dd>{active.info.voters.toLocaleString("en-US")}</dd></div>
        <div><dt>Weight vs. highest</dt><dd>{relative(active.info)}</dd></div>
        {production && <>
          <div><dt>Blocks produced</dt><dd>{active.info.production.produced.toLocaleString("en-US")}</dd></div>
          <div><dt>Lifetime block production</dt><dd><Production info={active.info} /></dd></div>
        </>}
      </>}
        <div><dt>Current vote</dt><dd>{currentShare === undefined ? "—" : `${(currentShare / 100).toFixed(2)}%`}</dd></div>
      </dl>
      {canSelect && <button type="button" className="button button-secondary" disabled={full && !selected.has(active.name)}
        onClick={() => { toggle([active], selected.has(active.name)); setDetail(null); }}>
        {selected.has(active.name) ? "Deselect validator" : "Select validator"}</button>}
    </InfoDialog>}
  </section>;
}
