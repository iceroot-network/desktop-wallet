import { useId, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Amount } from "./amount";
import { walletCopy as copy } from "./shared/wallet-ops/copy";
import { useVoteForm, withdrawVote } from "./shared/wallet-ops/forms";
import type { VoteRules, VoteEntry } from "./shared/wallet-ops/pqOperations";
import { useOperationRead } from "./useOperationRead";
import { WalletOperationFlow, type OperationScreenProps } from "./WalletOperationFlow";
import { VoteEntries, WalletSelect, type WalletPageProps } from "./WalletPages";
import { ValidatorTable } from "./ValidatorTable";
import { formatAmount, safeText } from "./walletData";
import "./wallet-operations.css";

type VotePageProps = Omit<OperationScreenProps, "onExit"> & {
  canSign: boolean; height?: bigint; signingPrompt?: ReactNode; wallet?: WalletPageProps | null;
};
type Options = Awaited<ReturnType<OperationScreenProps["operations"]["votingOptions"]>>;
type Action = "vote" | "withdraw" | null;

export function VotePage(props: VotePageProps) {
  const [action, setAction] = useState<Action>(null);
  const [revision, setRevision] = useState(0);
  const { value, error, retry } = useOperationRead(props.operations.votingOptions, copy.voteError, action === null ? props.height : undefined);
  const close = () => { setAction(null); setRevision(n => n + 1); retry(); };
  if (error || !value) return <section className="panel"><div className="panel-body operation-panel">
    {error ? <><p role="alert">{error}</p><button className="button button-secondary" onClick={retry}>Try again</button></>
      : <p role="status">{copy.reading}</p>}
  </div></section>;

  const allowed = !value.identity.validator && props.canSign;
  if (allowed && action === "withdraw") return <WalletOperationFlow {...props} title={copy.withdraw} form={withdrawVote} ready onExit={close}>
    <p className="flow-note">{copy.withdrawHelp}</p>
    <div className="operation-withdraw-votes" role="region" aria-label="Vote to withdraw" tabIndex={0}>
      <VoteEntries entries={value.identity.vote} validators={value.validators} />
    </div>
  </WalletOperationFlow>;

  return <VoteFlow key={revision} {...props} options={value} allowed={allowed} editing={action === "vote"} onAction={setAction} onExit={close} />;
}

/** Why Review is not available yet, in words that name the number still missing, or null when the choice is acceptable. */
export function voteGuidance(selected: number, rules: VoteRules, problem: string | null): string | null {
  if (selected < rules.minEntries) {
    const missing = rules.minEntries - selected;
    const noun = rules.minEntries === 1 ? "validator" : "validators";
    return `Select ${missing} more.\nMinimum ${rules.minEntries} ${noun} needed.`;
  }
  if (selected > rules.maxEntries) return `Review needs at most ${rules.maxEntries} validators: remove ${selected - rules.maxEntries}.`;
  return problem;
}

function shareRange(entries: readonly VoteEntry[]) {
  if (!entries.length) return "—";
  const values = entries.map(entry => entry.basisPoints);
  const low = Math.min(...values);
  const high = Math.max(...values);
  return (low / 100).toFixed(2) + (high === low ? "%" : `% – ${(high / 100).toFixed(2)}%`);
}

function VoteFlow(props: VotePageProps & {
  options: Options; editing: boolean; allowed: boolean; onAction: (action: Action) => void; onExit: () => void;
}) {
  const { options: { validators, rules, identity }, wallet, editing, allowed, onAction, onExit } = props;
  const view = wallet?.data.wallets.find(item => item.ref.id === wallet.selectedWalletId);
  const vote = useVoteForm(rules, validators);
  const eligible = new Set(validators.map(v => v.name));
  const current = identity.vote.filter(entry => eligible.has(entry.validator));
  const names = editing ? vote.names : current.map(entry => entry.validator);
  const ready = editing && vote.problem === null && vote.names.length > 0;
  const guidanceId = useId();
  const guidance = editing ? voteGuidance(names.length, rules, vote.problem) : null;
  function change(next: string[]) {
    onAction("vote");
    const selected = new Set(next);
    for (const name of vote.names) if (!selected.has(name)) vote.toggle(name, false);
    for (const name of next) if (!vote.names.includes(name)) vote.toggle(name, true);
  }

  const actions = editing ? <>
    <button type="button" onClick={onExit}>{copy.cancel}</button>
    <button type="button" disabled={!vote.names.length} onClick={() => change([])}>Clear choice</button>
    <div className="vt-review">
      <span className="vt-review-hint" role="status" id={guidanceId}>{guidance}</span>
      <button type="submit" className="button button-primary" disabled={!ready} aria-describedby={guidance ? guidanceId : undefined}>
        {copy.reviewTransaction} <ArrowRight size={16} />
      </button>
    </div>
  </> : <>
    {identity.vote.length > 0 && <button type="button" onClick={() => onAction("withdraw")}>{copy.withdraw}</button>}
    <button type="button" className="button button-primary" onClick={() => change([])}>{copy.voteTitle} <ArrowRight size={16} /></button>
  </>;
  const page = <div className="vt-page">
    <dl className="validator-metrics">
      <div><dt>Voting balance</dt>
        <dd title={!wallet?.hideBalances && view && wallet ? formatAmount(wallet.net, view.balance) : undefined}>
          {wallet?.hideBalances ? "••••" : wallet && view && !identity.validator
            ? Amount.format(view.balance, wallet.net.token.decimals, { maxFraction: 2, grouping: true }) : "—"}
          {" "}<small>{props.operations.ticker}</small>
        </dd>
      </div>
      <div>
        <dt>Selected validators</dt>
        <dd className="vt-selection">
          <span><strong>{names.length}</strong> <small>/ {rules.maxEntries}</small></span>
          {rules.maxEntries > 0 && <span className="vt-meter" title={`Minimum ${rules.minEntries} validators`}>
            <progress aria-label="Selected validators" value={names.length} max={rules.maxEntries}
              aria-valuetext={`${names.length} selected, minimum ${rules.minEntries}, maximum ${rules.maxEntries}`} />
            <i style={{ left: (rules.minEntries / rules.maxEntries * 100) + "%" }} />
          </span>}
        </dd>
      </div>
      <div><dt>Weight per validator</dt><dd>{editing ? ready ? shareRange(vote.form.entries) : "—" : shareRange(identity.vote)}</dd></div>
    </dl>
    {!allowed && (identity.validator ? <p>{copy.validatorCannotVote}</p>
      : <details className="vt-view-only"><summary>{safeText(props.walletName)} is view-only · Choose a signing wallet</summary>
        {props.signingPrompt ?? <p>Select a wallet that can sign to change its vote.</p>}
      </details>)}
    {!validators.length && <p>{copy.noValidators}</p>}
    <ValidatorTable directory={wallet?.data.validators ?? []} candidates={validators}
      net={wallet?.net} current={identity.vote} hideBalances={wallet?.hideBalances}
      choice={{ names, maximum: rules.maxEntries, change: allowed ? change : undefined }}
      actions={allowed && actions} />
    <div className="vt-context">
      <p>From <strong>{safeText(props.walletName)}</strong> · Choose {rules.minEntries}–{rules.maxEntries} validators. {copy.voteHelp}</p>
      {!editing && wallet && <WalletSelect {...wallet} />}
    </div>
    {current.length < identity.vote.length && <p role="status">Some validators in your current vote are unavailable. A new vote replaces the entire list.</p>}
    <details className="vt-current"><summary>{copy.voteCurrent} · {identity.vote.length}</summary>
      <VoteEntries entries={identity.vote} validators={validators} />
    </details>
  </div>;
  if (!allowed) return page;
  return <WalletOperationFlow {...props} title={copy.voteTitle} form={vote.form} ready={ready}
    voteTable={{ reviewAddresses: <details className="vt-current">
      <summary>Validator addresses · {vote.names.length}</summary>
      <VoteEntries entries={vote.form.entries} validators={validators} />
    </details> }}>
    {page}
  </WalletOperationFlow>;
}
