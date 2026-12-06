import { useState } from "react";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useVoteForm, withdrawVote } from "./shared/wallet-ops/forms";
import type { VoteRules, VoteEntry } from "./shared/wallet-ops/pqOperations";
import { useOperationRead } from "./useOperationRead";
import { WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";
import { safeText } from "./walletData";
import "./wallet-operations.css";

type VotePageProps = Omit<OperationScreenProps, "onExit"> & { canSign: boolean; height?: bigint };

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
            : !props.canSign ? <p>Select a wallet that can sign to change its vote.</p>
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

function VoteFlow(props: OperationScreenProps & { rules: VoteRules; validators: readonly { name: string; address: string }[] }) {
  const { validators, rules } = props;
  const vote = useVoteForm(rules, validators);
  return <WalletOperationFlow {...props} title={copy.voteTitle} form={vote.form} ready={vote.problem === null && vote.names.length > 0}>
    <p className="flow-note">{copy.voteHelp}</p>
    {validators.length > 0 ? <>
      <fieldset className="operation-choices">
        <legend>Active validators</legend>
        <div className="operation-choices-list">{validators.map(validator =>
          <label key={validator.name} className="operation-choice">
            <input type="checkbox" checked={vote.names.includes(validator.name)} onChange={event => vote.toggle(validator.name, event.target.checked)} />
            <span><strong>{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code></span>
          </label>
        )}</div>
      </fieldset>
      <p className="flow-note" aria-live="polite">{copy.voteSelected(vote.names.length)}{vote.problem && ` · ${vote.problem}`}</p>
    </> : <p>{copy.noValidators}</p>}
  </WalletOperationFlow>;
}
