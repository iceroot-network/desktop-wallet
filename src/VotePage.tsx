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
import { refusedVote, voteBlocked } from "./voteAttestation";
import { unchangedVoteMessage, VoteAlert } from "./VoteReview";
import { formatAmount, safeText } from "./walletData";
import "./wallet-operations.css";

type VotePageProps = Omit<OperationScreenProps, "onExit"> & {
  canSign: boolean; height?: bigint; signingPrompt?: ReactNode; wallet?: WalletPageProps | null;
};
type Options = Awaited<ReturnType<OperationScreenProps["operations"]["votingOptions"]>>;
type Action = "vote" | "withdraw" | null;

// Only local labels preserve complete keycaps, pictograph selectors and recognized joins.
const localEmoji = (() => {
  const presentation = /[0-9#*]\uFE0F\u20E3|(?=\p{Emoji})\p{Extended_Pictographic}\uFE0F/u;
  try {
    return new RegExp(String.raw`(\p{RGI_Emoji_ZWJ_Sequence}|${presentation.source})`, "v");
  } catch {
    // Older webviews cannot verify joined sequences. Keep their joiners visible.
    return new RegExp(`(${presentation.source})`, "u");
  }
})();

function localWalletLabel(name: string) {
  return name.split(localEmoji)
    .map((part, index) => index % 2 === 1 ? part : safeText(part)).join("");
}

export function VotePage(props: VotePageProps) {
  const [revision, setRevision] = useState(0);
  return <VotePageRead key={revision} {...props} onClose={() => setRevision(n => n + 1)} />;
}

function VotePageRead({ onClose, ...props }: VotePageProps & { onClose: () => void }) {
  const [action, setAction] = useState<Action>(null);
  const { value, error, retry } = useOperationRead(props.operations.votingOptions, copy.voteError,
    action === null ? props.height : undefined, { discardOnError: action === null });
  const readError = error && <div className="error-banner" role="alert">{error}<button type="button" onClick={retry}>Try again</button></div>;
  if (!value || (error && action === null)) return <section className="panel"><div className="panel-body operation-panel">
    {readError || <p role="status">{copy.reading}</p>}
  </div></section>;

  const allowed = value.identity.canVote && props.canSign;
  if (allowed && action === "withdraw") return <>{readError}<WalletOperationFlow {...props} title={copy.withdraw} form={withdrawVote} ready onExit={onClose}>
    <p className="flow-note">{copy.withdrawHelp}</p>
    <div className="operation-withdraw-votes" role="region" aria-label="Vote to withdraw" tabIndex={0}>
      <VoteEntries entries={value.identity.vote} validators={value.validators} />
    </div>
  </WalletOperationFlow></>;

  return <>{readError}<VoteFlow {...props} options={value} allowed={allowed} editing={action === "vote"} onAction={setAction} onExit={onClose} /></>;
}

/**
 * The fewest validators a vote can name: the network's own minimum, or more when the cap on one validator's share asks
 * for it. The shares are as even as whole basis points allow, so n validators fit under a cap of c basis points
 * exactly when n is at least 10000 / c, rounded up.
 */
export function voteMinimum(rules: VoteRules): number {
  const forShare = rules.maxBasisPointsPerValidator > 0 ? Math.ceil(10_000 / rules.maxBasisPointsPerValidator) : 0;
  return Math.max(rules.minEntries, forShare);
}

const validatorsNoun = (count: number) => count === 1 ? "validator" : "validators";

/** Why Review is not available yet, in words that name the number still missing, or null when the choice is acceptable. */
export function voteGuidance(selected: number, rules: VoteRules, problem: string | null): string | null {
  const minimum = voteMinimum(rules);
  if (selected < minimum) return `Select ${minimum - selected} more.\nMinimum ${minimum} ${validatorsNoun(minimum)} needed.`;
  if (selected > rules.maxEntries) return `Review needs at most ${rules.maxEntries} validators: remove ${selected - rules.maxEntries}.`;
  return problem;
}

/** Whether some validator in the draft would get more than the share the network allows. */
const overCap = (entries: readonly VoteEntry[], rules: VoteRules) => entries.some(entry => entry.basisPoints > rules.maxBasisPointsPerValidator);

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
  const { options: { validators: listed, rules, identity }, wallet, editing, allowed, onAction, onExit } = props;
  const [checked, setChecked] = useState<Options["validators"] | null>(null);
  // A failed read cannot identify individual validators. Keep only the general warning in that case.
  const [missingSelections, setMissingSelections] = useState<readonly string[] | null>([]);
  const validators = checked ?? listed;
  const view = wallet?.data.wallets.find(item => item.ref.id === wallet.selectedWalletId);
  const vote = useVoteForm(rules, validators);
  const eligible = new Set(validators.map(v => v.name));
  const current = identity.vote.filter(entry => eligible.has(entry.validator));
  const names = editing ? vote.names : current.map(entry => entry.validator);
  const flagged = names.filter(name => validators.some(item => item.name === name && voteBlocked(item)));
  const unverified = missingSelections ?? names;
  const verifiedFlags = flagged.filter(name => !unverified.includes(name));
  const remove = (targets: readonly string[]) => change(names.filter(name => !targets.includes(name)));

  // Keep the draft identities and shares fixed. Only a fresh match for both
  // the name and the address can confirm a selected validator.
  async function refresh() {
    const latest = await props.operations.votingValidators();
    const byName = new Map(latest.map(item => [item.name, item]));
    const verified = new Set<string>();
    const updated = validators.map(item => {
      const fresh = byName.get(item.name);
      if (fresh?.address !== item.address) return item;
      verified.add(item.name);
      return fresh;
    });
    return { updated, missing: names.filter(name => !verified.has(name)) };
  }
  async function refused(validator: unknown, signedNames: readonly string[]) {
    const identified = signedNames.length === 1 || validators.some(item =>
      signedNames.includes(item.name) && (item.name === validator || item.address === validator));
    const latest = identified ? validators : await refresh().then(result => result.updated, () => validators);
    const result = refusedVote(validator, signedNames, latest);
    // A named refusal takes precedence over an earlier successful check.
    setChecked(latest.map(item => {
      if (!result.flagged.includes(item.name)) return item;
      return item.voteOffline === undefined ? { ...item, noAttestation: true } : { ...item, voteOffline: true };
    }));
    return result.message;
  }
  async function recheck(signal: AbortSignal) {
    try {
      const { updated, missing } = await refresh();
      if (signal.aborted) return false;
      setChecked(updated);
      setMissingSelections(missing);
      return !missing.length && !updated.some(item => names.includes(item.name) && voteBlocked(item));
    } catch {
      if (!signal.aborted) setMissingSelections(null);
      return false;
    }
  }
  const problem = vote.problem ?? unchangedVoteMessage(vote.form.entries, identity.vote);
  const ready = editing && problem === null && vote.names.length > 0;
  const guidanceId = useId();
  const guidance = editing ? voteGuidance(names.length, rules, problem) : null;
  const minimum = voteMinimum(rules);
  const tooFew = names.length < minimum;
  const shareOver = editing && overCap(vote.form.entries, rules);
  function change(next: string[]) {
    // An earlier directory read can still finish after the first selection.
    if (next.length && !checked) setChecked(validators);
    onAction("vote");
    const selected = new Set(next);
    for (const name of vote.names) if (!selected.has(name)) vote.toggle(name, false);
    for (const name of next) if (!vote.names.includes(name)) vote.toggle(name, true);
  }

  const actions = (blocked: boolean) => editing ? <>
    <button type="button" onClick={onExit}>{copy.cancel}</button>
    <button type="button" disabled={!vote.names.length} onClick={() => change([])}>Clear choice</button>
    <div className="vt-review">
      <span className="vt-review-hint" role="status" id={guidanceId}>{guidance}</span>
      <button type="submit" className="button button-primary" disabled={!ready || blocked} aria-describedby={guidance ? guidanceId : undefined}>
        {copy.reviewTransaction} <ArrowRight size={16} />
      </button>
    </div>
  </> : <>
    {identity.vote.length > 0 && <button type="button" onClick={() => onAction("withdraw")}>{copy.withdraw}</button>}
    <button type="button" className="button button-primary" onClick={() => change([])}>{copy.voteTitle} <ArrowRight size={16} /></button>
  </>;
  const walletLabel = localWalletLabel(props.walletName);
  const page = (blocked: boolean) => <div className="vt-page">
    <dl className="validator-metrics vt-summary">
      <div><dt>Voting balance</dt>
        <dd title={!wallet?.hideBalances && view && !view.awaitingRefresh && wallet ? formatAmount(wallet.net, view.balance) : undefined}>
          {wallet?.hideBalances ? "••••" : view?.awaitingRefresh ? "Updating…" : wallet && view && identity.canVote
            ? Amount.format(view.balance, wallet.net.token.decimals, { maxFraction: 2, grouping: true }) : "—"}
          {" "}<small>{props.operations.ticker}</small>
        </dd>
      </div>
      <div>
        <dt>Selected validators</dt>
        <dd className="vt-selection">
          <span><strong>{names.length}</strong> <small>/ {rules.maxEntries}</small></span>
          {rules.maxEntries > 0 && <span className="vt-meter" title={`Minimum ${minimum} ${validatorsNoun(minimum)}`}>
            <progress aria-label="Selected validators" value={names.length} max={rules.maxEntries}
              aria-valuetext={`${names.length} selected, minimum ${minimum}, maximum ${rules.maxEntries}`} />
            <i style={{ left: (minimum / rules.maxEntries * 100) + "%" }} />
          </span>}
        </dd>
        {editing && allowed && <dd className="vt-minimum" data-met={!tooFew}>
          <span>{tooFew ? `Select at least ${minimum} ${validatorsNoun(minimum)}` : `At least ${minimum} ${validatorsNoun(minimum)} selected`}</span>
          <span className="vt-minimum-count">{Math.min(names.length, minimum)} / {minimum}</span>
        </dd>}
      </div>
      <div><dt>{editing ? "Draft share per validator" : "Weight per validator"}</dt>
        <dd className={shareOver ? "vt-share-over" : undefined}
          title={shareOver ? `One validator can receive at most ${rules.maxBasisPointsPerValidator / 100}% of your vote.` : undefined}>
          {shareRange(editing ? vote.form.entries : identity.vote)}</dd>
      </div>
    </dl>
    {!allowed && (!identity.canVote ? <p>{copy.validatorCannotVote}</p>
      : <details className="vt-view-only"><summary>{walletLabel} is view-only · Choose a signing wallet</summary>
        {props.signingPrompt ?? <p>Select a wallet that can sign to change its vote.</p>}
      </details>)}
    {!validators.length && <p>{copy.noValidators}</p>}
    <ValidatorTable directory={wallet?.data.validators ?? []} candidates={validators}
      net={wallet?.net} current={identity.vote} hideBalances={wallet?.hideBalances}
      choice={{ names, maximum: rules.maxEntries, change: allowed ? change : undefined,
        warning: allowed && <VoteAlert validators={validators} flagged={flagged} remove={() => remove(flagged)} /> }}
      actions={allowed && actions(blocked)} />
    <div className="vt-context">
      <p>From <strong>{walletLabel}</strong> · Choose {minimum}–{rules.maxEntries} validators. {copy.voteHelp}</p>
      {!editing && wallet && <WalletSelect {...wallet} />}
    </div>
    {current.length < identity.vote.length && <p role="status">Some validators in your current vote are unavailable. A new vote replaces the entire list.</p>}
    <details className="vt-current"><summary>{copy.voteCurrent} · {identity.vote.length}</summary>
      <VoteEntries entries={identity.vote} validators={validators} />
    </details>
  </div>;
  if (!allowed) return page(false);
  return <WalletOperationFlow {...props} title={copy.voteTitle} form={vote.form} ready={ready}
    voteTable={{ validators, replacesVote: identity.vote.length > 0, refused, recheck,
      flagged: verifiedFlags, remove: () => remove(verifiedFlags), refreshFailed: unverified.length > 0,
      missingSelections: missingSelections?.filter(name => names.includes(name)) ?? [] }}>
    {(_max, _busy, blocked) => page(blocked)}
  </WalletOperationFlow>;
}
