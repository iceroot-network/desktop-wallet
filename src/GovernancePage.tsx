import { useEffect, useMemo, useRef, useState } from "react";
import type { Draft, Resignation } from "@iceroot-network/sdk";
import type { Selection, VoteSnapshot } from "@iceroot-network/sdk/vote";
import { MODES, MODE_NAMES, MODE_TEXT, keepSelection, pickRange, planVote, readKeptSelection, readSnapshot, reviewLines, stalePicks, type Mode } from "./voteModes";
import { formatShare, mayVote, voteLimits, voterFor } from "./vote";
import { prepareRegistration, prepareResignation, prepareVote, type Sender } from "./session";
import { errorText } from "./network";
import { identityChecked, newestOnly } from "./lifecycle";
import { formatAmount, safeText, uptime } from "./walletData";
import { TransactionFlow } from "./TransactionFlow";
import { WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

type Operation = "vote" | "register" | Resignation;

const OPERATION_TITLES: Record<Operation, string> = {
  vote: "Vote for validators",
  register: "Register as a validator",
  temporary: "Resign for now",
  permanent: "Resign for good",
  revoke: "Revoke the resignation",
};

const RESIGNATION_TEXT: Record<Resignation, string> = {
  temporary: "The validator stops producing blocks and leaves its seat. It can revoke the resignation later.",
  permanent: "The validator stops for good. This cannot be undone.",
  revoke: "The validator returns from its temporary resignation and can be voted into a seat again.",
};

/**
 * Votes and validator actions of the selected wallet.
 *
 * The page reads a vote snapshot once per visit. A vote is chosen in one of the four modes of the
 * vote library, or by hand (the fifth choice), and signed through the review screen, which shows
 * every pick with its source and reasons. After a confirmed vote the wallet keeps the selection,
 * and each later visit checks it against a fresh snapshot: picks that no longer meet their
 * criteria are reported, never replaced.
 *
 * The choice itself is `planVote` (voteModes.ts), a pure function the browser and mobile wallets
 * call the same way; this component only holds the form and the snapshot. Names and addresses
 * from the chain are shown through `safeText`.
 */
export function WalletGovernance(props: WalletPageProps & { profileId: string; selected: WalletReference | null; onChanged: () => Promise<void>; onSelection: (walletId: string, kept?: string) => Promise<void> }) {
  const { net, data, selected } = props;
  const [snapshot, setSnapshot] = useState<VoteSnapshot | null>(null);
  const [reading, setReading] = useState(false);
  const [snapshotError, setSnapshotError] = useState("");
  const [operation, setOperation] = useState<Operation | null>(null);
  const [mode, setMode] = useState<Mode | "manual">("diversity");
  const range = pickRange(net);
  const [count, setCount] = useState(range.min);
  const [names, setNames] = useState<string[]>([]);
  const [registrationName, setRegistrationName] = useState("");
  // Read by `build` at call time: "Draw again" raises it and builds again.
  const draw = useRef(0);
  // The selection each vote draft was built from, so the review shows the picks of exactly the
  // draft on screen, and the confirmed one is kept. A manual vote maps to null.
  const selections = useRef(new WeakMap<Draft, Selection | null>());
  // The newest snapshot read wins: "Read validators again" while a read is on its way, or a read
  // that answers after the page changed network, never shows an older snapshot.
  const reads = useRef(newestOnly());
  useEffect(() => { const current = newestOnly(); reads.current = current; return () => current.stop(); }, [net]);

  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const voter = view ? voterFor(view.info, data.validators) : "ordinary";
  const signing = selected?.kind === "phrase" && view !== undefined;
  const canVote = signing && net.capabilities.has("vote") && mayVote(net, voter);
  const own = view?.info.validatorName === undefined ? undefined : data.validators.find(validator => validator.name === view.info.validatorName);
  // From the IceRoot genesis a validator cannot vote, so an account that votes cannot register.
  const canRegister = signing && net.capabilities.has("validator-registration") && view.info.validatorName === undefined && (voteLimits(net).validatorsMayVote || view.info.vote.length === 0);
  const resignations: Resignation[] = !signing || !own || !net.capabilities.has("validator-resignation") ? []
    : own.status === "resigned-permanent" ? [] : own.status === "resigned-temporary" ? ["revoke", "permanent"] : ["temporary", "permanent"];
  const kept = selected?.selection ? readKeptSelection(selected.selection) : null;
  const flagged = useMemo(() => kept && snapshot ? stalePicks(kept, snapshot) : null, [selected?.selection, snapshot]);
  const manualChoices = useMemo(() => [...(snapshot?.records ?? [])].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.name.localeCompare(b.name)), [snapshot]);

  function read() {
    // Nothing is read through a connection whose chain identity a failed read left unchecked, as
    // when a submitted vote's screen is left before the check (App.tsx): the page then closes.
    if (!identityChecked(net)) return;
    setReading(true); setSnapshotError("");
    reads.current.run(() => readSnapshot(net),
      fresh => { setSnapshot(fresh); setReading(false); },
      reason => { setSnapshot(null); setSnapshotError(errorText(reason, "The validators could not be read")); setReading(false); });
  }
  useEffect(() => { read(); }, [net]);

  function start(next: Operation) {
    draw.current = 0;
    setOperation(next);
  }

  /** Builds the draft of the current operation for `from`, the wallet's public key or address. */
  async function build(from: Sender): Promise<Draft> {
    if (operation === "register") return prepareRegistration(net, from, registrationName);
    if (operation !== "vote" && operation !== null) return prepareResignation(net, from, operation);
    if (!snapshot || !selected) throw new Error("Read the validators first.");
    const choice = mode === "manual" ? { mode, names } : { mode, count, draw: draw.current };
    const plan = planVote(net, snapshot, selected.address, choice, view?.info.vote ?? [], voter);
    const draft = await prepareVote(net, from, plan.entries);
    selections.current.set(draft, plan.selection);
    return draft;
  }

  function review(draft: Draft, rebuild: () => void) {
    if (operation === "register") return <p className="flow-note">The fee includes the network's registration surcharge.</p>;
    if (operation !== "vote") return null;
    const selection = selections.current.get(draft) ?? null;
    if (!selection) return <p className="flow-intro">{names.length ? `Signing replaces your current vote with these ${names.length} validators, shared evenly.` : "Signing withdraws your vote."}</p>;
    return <div className="vote-review">
      <h3>{MODE_NAMES[selection.mode]}: {selection.entries.length} validators</h3>
      {selection.topUpNotice && <p className="flow-note" role="note">{safeText(selection.topUpNotice)}</p>}
      {selection.sizeNotice && <p className="flow-note" role="note">{safeText(selection.sizeNotice)}</p>}
      {selection.snapshotSource === "relay-approximate" && <p className="flow-note">Validator data from the node at height {String(selection.snapshotHeight)}: production counts are lifetime figures, and no declarations or payouts are known yet.</p>}
      <ol className="vote-picks" aria-label="Picks">{reviewLines(selection).map(pick => <li key={pick.validator}><div><strong>{safeText(pick.validator)}</strong><span>{pick.share}</span><small>{pick.source}</small></div><ul aria-label={`Why ${safeText(pick.validator)}`}>{pick.reasons.map((reason, index) => <li key={index}>{safeText(reason)}</li>)}</ul></li>)}</ol>
      <div className="flow-actions"><button className="button button-secondary" onClick={() => { draw.current += 1; rebuild(); }}>Draw again</button></div>
      <p className="flow-intro">Signing replaces your current vote with these {selection.entries.length} validators.</p>
    </div>;
  }

  async function confirmed(_result: unknown, draft: Draft) {
    // Keep what `check` needs for the next visit; a manual vote or a withdrawal keeps nothing.
    const selection = selections.current.get(draft) ?? null;
    if (operation === "vote" && selected) await props.onSelection(selected.id, selection ? keepSelection(selection) : undefined);
    await props.onChanged();
  }

  if (operation && selected) return <TransactionFlow title={OPERATION_TITLES[operation]} net={net} profileId={props.profileId} wallet={selected} build={build} review={review} onConfirmed={confirmed} onExit={() => { setOperation(null); read(); }}>
    {operation === "vote" && <>
      <fieldset className="vote-modes"><legend>How should the wallet choose?</legend>
        {MODES.map(each => <label key={each} className="choice"><input type="radio" name="vote-mode" checked={mode === each} onChange={() => { setMode(each); draw.current = 0; }} /><span><strong>{MODE_NAMES[each]}</strong> {MODE_TEXT[each]}</span></label>)}
        <label className="choice"><input type="radio" name="vote-mode" checked={mode === "manual"} onChange={() => setMode("manual")} /><span><strong>Manual</strong> Choose the validators yourself; the vote is shared evenly.</span></label>
      </fieldset>
      {mode === "manual"
        ? <fieldset className="vote-manual"><legend>{names.length} chosen. Leave all unchecked to withdraw your vote.</legend>{manualChoices.map(record => <label key={record.name} className="choice"><input type="checkbox" checked={names.includes(record.name)} onChange={event => setNames(event.target.checked ? [...names, record.name] : names.filter(name => name !== record.name))} /><span><strong>{safeText(record.name)}</strong> {record.rank === null ? "No rank" : `Rank ${record.rank}`}</span></label>)}</fieldset>
        : <label className="field"><span>Number of validators ({range.min} to {range.max})</span><input type="number" min={range.min} max={range.max} value={count} onChange={event => { setCount(Math.min(range.max, Math.max(range.min, Math.floor(Number(event.target.value)) || range.min))); draw.current = 0; }} /></label>}
    </>}
    {operation === "register" && <label className="field"><span>Validator name</span><input value={registrationName} onChange={event => setRegistrationName(event.target.value)} autoComplete="off" spellCheck={false} /><small>The network decides which names it accepts; the review shows the fee.</small></label>}
    {operation !== "vote" && operation !== "register" && <p className="flow-intro">{RESIGNATION_TEXT[operation]}</p>}
  </TransactionFlow>;

  return <div className="demo-governance">
    <section className="panel">
      <div className="panel-head"><h2>Your vote</h2><WalletSelect {...props} /></div>
      <div className="panel-body">
      {!view ? <p>{selected?.kind === "workspace" ? "This preview entry has no address." : "Select a wallet that can be read on this network."}</p>
        : view.info.vote.length ? <ul className="vote-current">{view.info.vote.map(entry => <li key={entry.validator}><strong>{safeText(entry.validator)}</strong><span>{formatShare(entry.basisPoints)}</span></li>)}</ul>
        : <p>This wallet does not vote.</p>}
      {kept && <div className="vote-check" aria-label="Check of your kept selection">
        <p>Last selection: {MODE_NAMES[kept.mode]}, {kept.entries.length} validators, at height {kept.height}.</p>
        {flagged && (flagged.length ? <><ul className="vote-flagged">{flagged.map(line => <li key={line}>{safeText(line)}</li>)}</ul><p>Your vote stays as it is until you sign a new one.</p></> : <p>Every pick still meets its criteria.</p>)}
      </div>}
      {reading && <p role="status">Reading the validators…</p>}
      {snapshotError && <p role="alert">{snapshotError}</p>}
      <div className="flow-actions">
        <button className="button button-secondary" disabled={reading} onClick={() => void read()}>Read validators again</button>
        {canVote && <button className="button button-primary" disabled={!snapshot || reading} onClick={() => start("vote")}>Choose a vote</button>}
        {canRegister && <button className="button button-secondary" onClick={() => start("register")}>Register as a validator</button>}
        {resignations.map(kind => <button key={kind} className="button button-secondary" onClick={() => start(kind)}>{OPERATION_TITLES[kind]}</button>)}
      </div>
      {selected && selected.kind !== "phrase" && <p className="flow-note">Only a wallet opened with its recovery phrase can vote.</p>}
      {signing && !mayVote(net, voter) && <p className="flow-note">A validator's account cannot vote on this network.</p>}
      </div>
    </section>
    <section className="panel"><div className="panel-head"><h2>Validators</h2><span>{data.validators.length}</span></div>
      {data.validators.map(validator => {
        const production = uptime(validator);
        return <div className="demo-validator-row" key={validator.name}><strong>{validator.rank === undefined ? "" : `${validator.rank}. `}{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code><span>{validator.status}</span><span>{props.hideBalances ? "••••" : formatAmount(net, validator.voteWeight)}</span><span>{production === null ? "No slots yet" : `${production}% of slots produced`} · {String(validator.production.produced)} blocks</span></div>;
      })}
    </section>
  </div>;
}
