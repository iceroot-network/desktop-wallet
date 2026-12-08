import { useState, type ReactNode } from "react";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useVoteForm, withdrawVote } from "./shared/wallet-ops/forms";
import type { VoteRules, VoteEntry } from "./shared/wallet-ops/pqOperations";
import { useOperationRead } from "./useOperationRead";
import { WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";
import { safeText } from "./walletData";
import "./wallet-operations.css";

type VotePageProps = Omit<OperationScreenProps, "onExit"> & { canSign: boolean; height?: bigint; signingPrompt?: ReactNode };

export function VotePage(props: VotePageProps) {
  const [action, setAction] = useState<"vote" | "withdraw" | null>(null);
  const { value, error, retry } = useOperationRead(props.operations.votingOptions, copy.voteError, action === null ? props.height : undefined);
  const close = () => { setAction(null); retry(); };
  if (value && action === "vote") return <VoteFlow {...props} rules={value.rules} validators={value.validators} onExit={close} />;
  if (value && action === "withdraw") return <WalletOperationFlow {...props} title={copy.withdraw} form={withdrawVote} ready onExit={close}>
    <p className="flow-note">{copy.withdrawHelp}</p>
    <div className="operation-withdraw-votes" role="region" aria-label="Vote to withdraw" tabIndex={0}><VoteEntries entries={value.identity.vote} /></div>
  </WalletOperationFlow>;

  return <section className="panel">
    <div className="panel-head"><h2>{copy.voteCurrent}</h2><span>{props.walletName}</span></div>
    <div className="panel-body operation-panel">
      {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>
        : !value ? <p role="status">{copy.reading}</p>
        : <>
          {value.identity.validator ? <p>{copy.validatorCannotVote}</p>
            : !props.canSign ? (props.signingPrompt ?? <p>Select a wallet that can sign to change its vote.</p>)
            : <div className="flow-actions">
              <button className="button button-primary" onClick={() => setAction("vote")}>{copy.voteTitle}</button>
              {value.identity.vote.length > 0 && <button className="button button-secondary" onClick={() => setAction("withdraw")}>{copy.withdraw}</button>}
            </div>}
          <VoteEntries entries={value.identity.vote} />
        </>}
    </div>
  </section>;
}

function VoteEntries({ entries }: { entries: readonly VoteEntry[] }) {
  return entries.length
    ? <ul className="vote-current">{entries.map(entry => <li key={entry.validator}><strong>{safeText(entry.validator)}</strong><span>{entry.basisPoints / 100}%</span></li>)}</ul>
    : <p>This wallet does not vote.</p>;
}

/** Why Review is not available yet, in words that name the number still missing, or null when the choice is acceptable. */
export function voteGuidance(selected: number, rules: VoteRules, problem: string | null): string | null {
  if (problem === null && selected > 0) return null;
  if (selected < rules.minEntries) {
    const missing = rules.minEntries - selected;
    return `Review opens once you choose at least ${rules.minEntries} validators: ${missing} more needed.`;
  }
  if (selected > rules.maxEntries) return `Review needs at most ${rules.maxEntries} validators: remove ${selected - rules.maxEntries}.`;
  return problem;
}

function VoteFlow(props: OperationScreenProps & { rules: VoteRules; validators: readonly { name: string; address: string }[] }) {
  const { validators, rules } = props;
  const vote = useVoteForm(rules, validators);
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const shown = needle === "" ? validators : validators.filter(validator => validator.name.toLowerCase().includes(needle) || validator.address.toLowerCase().includes(needle));
  const guidance = voteGuidance(vote.names.length, rules, vote.problem);
  return <WalletOperationFlow {...props} title={copy.voteTitle} form={vote.form} ready={vote.problem === null && vote.names.length > 0}>
    <p className="flow-note">{copy.voteHelp}</p>
    {validators.length > 0 ? <>
      <fieldset className="operation-choices">
        <legend>Active validators</legend>
        <div className="operation-choices-tools">
          <label className="field operation-choices-search"><span>Find a validator</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name or address" autoComplete="off" spellCheck={false} /></label>
          <button type="button" className="button button-secondary" disabled={vote.names.length === 0} onClick={() => { for (const name of vote.names) vote.toggle(name, false); }}>Clear choice</button>
        </div>
        <div className="operation-choices-list">{shown.map(validator =>
          <label key={validator.name} className="operation-choice">
            <input type="checkbox" checked={vote.names.includes(validator.name)} onChange={event => vote.toggle(validator.name, event.target.checked)} />
            <span><strong>{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code></span>
          </label>
        )}{shown.length === 0 && <p className="operation-choices-empty" role="status">No validator matches “{safeText(search.trim())}”.</p>}</div>
      </fieldset>
      <p className="flow-note" aria-live="polite">{copy.voteSelected(vote.names.length)} of {validators.length}{needle !== "" && ` · ${shown.length} shown`}</p>
      {guidance && <p className="flow-note operation-choices-guidance" role="status">{guidance}</p>}
    </> : <p>{copy.noValidators}</p>}
  </WalletOperationFlow>;
}
