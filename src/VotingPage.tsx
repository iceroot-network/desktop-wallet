import { useEffect, useMemo, useRef, useState } from "react";
import type { Draft } from "@iceroot-network/sdk";
import type { Selection, ValidatorRecord, VoteSnapshot } from "@iceroot-network/sdk/vote";
import { MODES, MODE_NAMES, MODE_TEXT, keepSelection, pickRange, planVote, readKeptSelection, readSnapshot, reviewLines, stalePicks, type Mode } from "./voteModes";
import { SECOND_KEY_TEXT, hasSecondKey, mayVote, voterFor } from "./vote";
import { prepareVote, type Sender } from "./session";
import { errorText } from "./network";
import { identityChecked, newestOnly, sameNames } from "./lifecycle";
import { STATUS_WORDS, safeText } from "./walletData";
import { TransactionFlow } from "./TransactionFlow";
import { CurrentVote, WalletPanel, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

type Operation = "vote";

const OPERATION_TITLES: Record<Operation, string> = {
  vote: "Choose a vote",
};

/** A Manual row's standing: its rank, or for a resigned validator without one, its status in words. */
function standing(record: ValidatorRecord): string {
  if (record.rank !== null) return `Rank ${record.rank}`;
  return record.status === "resigned-temporary" || record.status === "resigned-permanent" ? STATUS_WORDS[record.status] : "No rank";
}

/**
 * The selected wallet's vote.
 *
 * The page reads a vote snapshot once per visit. A vote is chosen in one of the four modes of the
 * vote library, or by hand (the fifth choice), and signed through the review screen, which shows
 * every pick with its source and reasons. After a confirmed vote the wallet keeps the selection,
 * and while the selection's validators are still exactly the ones the account votes for, each
 * later visit checks it against a fresh snapshot: picks that no longer meet their criteria are
 * reported, never replaced.
 *
 * The choice itself is `planVote` (voteModes.ts), a pure function the browser and mobile wallets
 * call the same way; this component only holds the form and the snapshot. Names and addresses
 * from the chain are shown through `safeText`. The form and the snapshot start over for each
 * wallet, below the Wallet selector (WalletPanel).
 */
export function WalletVoting(props: VotingProps) {
  return <WalletPanel<Operation> {...props} heading="This wallet's vote" walletId={props.selected?.id}
    body={(operation, onOperation) => <VotingBody {...props} operation={operation} onOperation={onOperation} />} />;
}

type VotingProps = WalletPageProps & { profileId: string; selected: WalletReference | null; onChanged: () => Promise<void>; onSelection: (walletId: string, kept?: string) => Promise<void> };

/** Voting for the selected wallet: its panel's body, or `operation`, the flow open for it. */
function VotingBody(props: VotingProps & { operation: Operation | null; onOperation: (operation: Operation | null) => void }) {
  const { net, data, selected, operation, onOperation } = props;
  const [snapshot, setSnapshot] = useState<VoteSnapshot | null>(null);
  const [reading, setReading] = useState(false);
  const [snapshotError, setSnapshotError] = useState("");
  const [mode, setMode] = useState<Mode | "manual">("diversity");
  const range = pickRange(net);
  const [count, setCount] = useState(range.min);
  const [names, setNames] = useState<string[]>([]);
  // Read by `build` at call time: "Draw again" raises it and builds again.
  const draw = useRef(0);
  // The selection each vote draft was built from, so the review shows the picks of exactly the
  // draft on screen, and the confirmed one is kept. A manual vote maps to null.
  const selections = useRef(new WeakMap<Draft, Selection | null>());
  // The address each name has in the snapshot a vote draft was built from, kept with the draft as
  // its selection is: the review shows it under each pick. A newer snapshot read while the review
  // shows changes nothing there. The vote itself names validators only.
  const pickAddresses = useRef(new WeakMap<Draft, ReadonlyMap<string, string>>());
  // The newest snapshot read wins: "Read validators again" while a read is on its way, or a read
  // that answers after the page changed network, never shows an older snapshot.
  const reads = useRef(newestOnly());
  useEffect(() => { const current = newestOnly(); reads.current = current; return () => current.stop(); }, [net]);

  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const voter = view ? voterFor(view.info, data.validators) : "ordinary";
  const signing = selected?.kind === "phrase" && view !== undefined;
  // An account with a second key is offered no vote, as on the My validator pages; TransactionFlow
  // still refuses such a draft at its review.
  const secondKey = signing && hasSecondKey(view.info);
  const canVote = signing && !secondKey && net.capabilities.has("vote") && mayVote(net, voter);
  const kept = selected?.selection ? readKeptSelection(selected.selection) : null;
  const flagged = useMemo(() => kept && snapshot ? stalePicks(kept, snapshot) : null, [selected?.selection, snapshot]);
  const manualChoices = useMemo(() => [...(snapshot?.records ?? [])].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.name.localeCompare(b.name)), [snapshot]);

  function read() {
    // Nothing is read through a connection whose chain identity a failed read left unchecked, as
    // when a submitted vote's screen is left before the check (App.tsx): the page then closes.
    if (!identityChecked(net)) return;
    setReading(true); setSnapshotError("");
    reads.current.run(() => readSnapshot(net),
      fresh => {
        setSnapshot(fresh);
        setNames(current => current.filter(name => fresh.records.some(record => record.name === name)));
        setReading(false);
      },
      reason => { setSnapshot(null); setSnapshotError(errorText(reason, "The validators could not be read")); setReading(false); });
  }
  useEffect(() => { read(); }, [net]);

  function start(next: Operation) {
    draw.current = 0;
    onOperation(next);
  }

  /** Builds the draft of the current operation for `from`, the wallet's public key or address. */
  async function build(from: Sender): Promise<Draft> {
    if (!snapshot || !selected) throw new Error("Read the validators first.");
    const choice = mode === "manual" ? { mode, names } : { mode, count, draw: draw.current };
    const plan = planVote(net, snapshot, selected.address, choice, view?.info.vote ?? [], voter);
    const draft = await prepareVote(net, from, plan.entries);
    selections.current.set(draft, plan.selection);
    pickAddresses.current.set(draft, new Map(snapshot.records.map(record => [record.name, record.address])));
    return draft;
  }

  function review(draft: Draft, rebuild: () => void) {
    if (operation !== "vote") return null;
    const selection = selections.current.get(draft) ?? null;
    const addresses = pickAddresses.current.get(draft);
    const picked = draft.summary.operation.kind === "vote" ? draft.summary.operation.entries.length : 0;
    if (!selection) return <p className="flow-intro">{picked ? `Signing replaces your current vote with these ${picked} validators, shared evenly.` : "Signing withdraws your vote."}</p>;
    return <div className="vote-review">
      <h3>{MODE_NAMES[selection.mode]}: {selection.entries.length} validators</h3>
      {selection.topUpNotice && <p className="flow-note" role="note">{safeText(selection.topUpNotice)}</p>}
      {selection.sizeNotice && <p className="flow-note" role="note">{safeText(selection.sizeNotice)}</p>}
      {selection.snapshotSource === "relay-approximate" && <p className="flow-note">Validator data from the node at height {String(selection.snapshotHeight)}: production counts are lifetime figures, and no declarations or payouts are known yet.</p>}
      <ol className="vote-picks" aria-label="Picks">{reviewLines(selection).map(pick => {
        const address = addresses?.get(pick.validator);
        return <li key={pick.validator}><div><strong>{safeText(pick.validator)}</strong><span>{pick.share}</span><small>{pick.source}</small></div>{address !== undefined && <code>{safeText(address)}</code>}<ul aria-label={`Why ${safeText(pick.validator)}`}>{pick.reasons.map((reason, index) => <li key={index}>{safeText(reason)}</li>)}</ul></li>;
      })}</ol>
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

  if (operation && selected) return <TransactionFlow title={OPERATION_TITLES[operation]} net={net} profileId={props.profileId} wallet={selected} build={build} review={review} onConfirmed={confirmed} onExit={() => onOperation(null)}>
    {operation === "vote" && <>
      <fieldset className="vote-modes"><legend>How should the wallet choose?</legend>
        {snapshot?.source === "relay-approximate" && <p className="flow-note">This node reports lifetime production only, and no declarations or payouts. So Diversity spreads by rank band alone, Reliability uses lifetime production, and Maximum Rewards and Support Newcomers top up from Diversity.</p>}
        {MODES.map(each => <label key={each} className="choice"><input type="radio" name="vote-mode" checked={mode === each} onChange={() => { setMode(each); draw.current = 0; }} /><span><strong>{MODE_NAMES[each]}</strong> {MODE_TEXT[each]}</span></label>)}
        <label className="choice"><input type="radio" name="vote-mode" checked={mode === "manual"} onChange={() => setMode("manual")} /><span><strong>Manual</strong> Choose the validators yourself; the vote is shared evenly.</span></label>
      </fieldset>
      {mode === "manual"
        ? <fieldset className="vote-manual"><legend>{names.length} chosen. Leave all unchecked to withdraw your vote.</legend><p className="flow-note">Only the validators a vote may name now are listed; Validators lists them all.</p>{manualChoices.map(record => <label key={record.name} className="choice"><input type="checkbox" checked={names.includes(record.name)} onChange={event => setNames(event.target.checked ? [...names, record.name] : names.filter(name => name !== record.name))} /><span><strong>{safeText(record.name)}</strong> {standing(record)}<code>{safeText(record.address)}</code></span></label>)}</fieldset>
        : <label className="field"><span>Number of validators ({range.min} to {range.max})</span><input type="number" min={range.min} max={range.max} value={count} onChange={event => { setCount(Math.min(range.max, Math.max(range.min, Math.floor(Number(event.target.value)) || range.min))); draw.current = 0; }} /></label>}
    </>}
  </TransactionFlow>;

  return <div className="panel-body">
      <CurrentVote view={view} validators={data.validators} />
      {kept && view && sameNames(kept.entries.map(entry => entry.validator), view.info.vote.map(entry => entry.validator)) && <div className="vote-check" aria-label="Check of your kept selection">
        <p>Last selection: {MODE_NAMES[kept.mode]}, {kept.entries.length} validators, at height {kept.height}.</p>
        {flagged && (flagged.length ? <><ul className="vote-flagged">{flagged.map(line => <li key={line}>{safeText(line)}</li>)}</ul><p>Your vote stays as it is until you sign a new one.</p></> : <p>Every pick still meets its criteria.</p>)}
      </div>}
      {reading && <p role="status">Reading the validators…</p>}
      {snapshotError && <p role="alert">{snapshotError}</p>}
      <div className="flow-actions">
        <button className="button button-secondary" disabled={reading} onClick={() => void read()}>Read validators again</button>
        {canVote && <button className="button button-primary" disabled={!snapshot || reading} onClick={() => start("vote")}>Choose a vote</button>}
      </div>
      {selected && selected.kind !== "phrase" && <p className="flow-note">This wallet holds no key. Select a wallet from a recovery phrase to vote.</p>}
      {secondKey && <p className="flow-note">{SECOND_KEY_TEXT}</p>}
      {signing && !mayVote(net, voter) && <p className="flow-note">A validator's account cannot vote on this network until its validator resigns for good.</p>}
  </div>;
}
