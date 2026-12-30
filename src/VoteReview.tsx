import { useEffect, useId, useRef, useState } from "react";
import { ChartPie, ChevronDown, Coins, Globe2, Hash, WalletMinimal } from "lucide-react";
import type { VoteEntry } from "./chainTypes";
import { bytes, walletCopy as copy } from "./shared/wallet-ops/copy";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import type { Review } from "./shared/wallet-ops/transferSession";
import { ValidatorBadge } from "./ValidatorBadge";
import type { VoteCandidate } from "./validatorReads";
import { voteUnavailableMessage } from "./voteAttestation";
import { safeText } from "./walletData";
import { formatShare } from "./WalletPages";
import { VoteRing, voteSlices } from "./WalletVoteSplit";
import "./vote-review.css";

/** Compare exact shares by name. An empty replacement is a withdrawal. */
export function unchangedVoteMessage(next: readonly VoteEntry[], current: readonly VoteEntry[]): string | null {
  if (!next.length || next.length !== current.length) return null;
  const shares = new Map(current.map(entry => [entry.validator, entry.basisPoints]));
  for (const entry of next) {
    if (shares.get(entry.validator) !== entry.basisPoints) return null;
    shares.delete(entry.validator);
  }
  return "This is already your current vote.";
}

export type VoteContext = {
  validators: readonly VoteCandidate[];
  replacesVote: boolean;
  flagged: readonly string[];
  remove: () => void;
  recheck: (signal: AbortSignal) => Promise<boolean>;
  refreshFailed: boolean;
  missingSelections: readonly string[];
  refused: (validator: unknown, names: readonly string[]) => Promise<string>;
};

type VoteReviewProps = Pick<VoteContext, "validators" | "replacesVote" | "flagged" | "remove" | "refreshFailed" | "missingSelections"> & {
  review: Extract<Review, { kind: "transaction" }>;
  refusal?: string;
  checkAgain: () => void;
};

/** Keep the top bar fixed even when a late warning appears above a long review. */
function showWarning(target: HTMLElement | null) {
  const page = target?.closest<HTMLElement>("main.content");
  if (!target || !page || !page.clientHeight) return;
  const box = target.getBoundingClientRect();
  const top = box.top - page.getBoundingClientRect().top - page.clientTop;
  if (top >= 0 && top + box.height <= page.clientHeight) return;
  // Center short warnings. Leave the start of a taller one in view.
  page.scrollTop += top - Math.max(0, (page.clientHeight - box.height) / 2);
}

export function VoteAlert({ validators, flagged, remove, refusal }: Pick<VoteReviewProps, "validators" | "flagged" | "remove" | "refusal">) {
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal) showWarning(alert.current);
  }, [refusal]);
  if (!flagged.length) return null;
  const offline = new Set(validators.filter(item => item.voteOffline).map(item => item.name));
  const unavailable = flagged.filter(name => offline.has(name));
  const missing = flagged.filter(name => !offline.has(name));
  return <div className="vote-alert" role="alert" ref={alert}>
    <span>{refusal || <>
      {unavailable.length > 0 && voteUnavailableMessage(unavailable.map(safeText))}
      {unavailable.length > 0 && missing.length > 0 && " "}
      {missing.length > 0 && <>No recent attestation for <strong>{missing.map(safeText).join(", ")}</strong>. The network may refuse this vote.</>}
    </>}</span>
    <button type="button" className="button button-secondary" onClick={remove}>Remove flagged validators</button>
  </div>;
}

export function VoteReview({ review, validators, replacesVote, flagged, remove, refusal, refreshFailed, missingSelections, checkAgain }: VoteReviewProps) {
  const [expanded, setExpanded] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const listId = useId();
  const warnings = useRef<HTMLDivElement>(null);
  const needsCheck = refreshFailed || flagged.length > 0;
  useEffect(() => {
    // The final check can stop signing while the expanded review is scrolled down.
    if (needsCheck && !refusal) showWarning(warnings.current);
  }, [needsCheck, refusal]);
  const { preview, shown } = review;
  // The vote operation has already checked these entries against the selection.
  // Keep the native draft order and exact shares, even when the picker was sorted differently.
  const { entries } = preview.operation as { entries: readonly VoteEntry[] };
  const byName = new Map(validators.map(item => [item.name, item]));
  const slices = voteSlices(entries);
  const shares = entries.map(entry => entry.basisPoints);
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  const ticker = nativeTicker(preview);

  return <section className="vote-review" aria-label={copy.reviewLabel}>
    <div className="vote-overview">
      <VoteRing slices={slices} highlight={highlight} setHighlight={setHighlight} />
      <div className="vote-stat">
        <span><ChartPie aria-hidden="true" />Vote split</span>
        <strong>{formatShare(low)}{low !== high && `–${formatShare(high)}`} <small>per validator</small></strong>
        <button className="vote-breakdown-toggle" type="button" aria-expanded={expanded} aria-controls={listId}
          onClick={() => { setExpanded(!expanded); setHighlight(null); }}>
          <span className="vote-stack" aria-hidden="true">
            {slices.slice(0, 5).map(({ validator }) => <ValidatorBadge key={validator} address={byName.get(validator)?.address ?? validator} />)}
          </span>
          {expanded ? "Hide validators" : `View all ${entries.length} validators`}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="vote-stat vote-cost">
        <span><Coins aria-hidden="true" />Total cost</span>
        <strong>{shown.total} <small>{ticker}</small></strong>
        <p>{shown.total === shown.fee ? "Network fee only" : `Network fee · ${shown.fee} ${ticker}`}</p>
      </div>
    </div>

    {needsCheck && <div ref={warnings}>
      {refreshFailed && !refusal && <div className="vote-alert" role="alert">
        <span>Could not verify every selected validator. Check again before signing.
          {missingSelections.map(name => <span key={name}> Could not verify the selection for {safeText(name)}.</span>)}
        </span>
        <button type="button" className="button button-secondary" onClick={checkAgain}>Check again</button>
      </div>}
      <VoteAlert validators={validators} flagged={flagged} remove={remove} refusal={refusal} />
    </div>}
    <div id={listId} hidden={!expanded} className="vote-breakdown" role="region" aria-label="Validator shares and addresses"
      tabIndex={0} onMouseLeave={() => setHighlight(null)}>
      {expanded && <ul>{slices.map(slice => {
        const candidate = byName.get(slice.validator);
        const address = candidate?.address;
        return <li key={slice.validator} className={highlight === slice.validator ? "highlighted" : ""}
          onMouseEnter={() => setHighlight(slice.validator)}>
          <ValidatorBadge address={address ?? slice.validator} />
          <strong>{slice.name}{flagged.includes(slice.validator) && <span className="vote-unconfirmed"> · {candidate?.voteOffline ? "Vote unavailable" : "No attestation"}</span>}</strong>
          <code>{address ? safeText(address) : "Address unavailable"}</code>
          <span>{slice.percent}</span>
          <small>{slice.basisPoints} basis points</small>
        </li>;
      })}</ul>}
    </div>

    <dl className="vote-facts">
      <div><dt><WalletMinimal aria-hidden="true" />From</dt><dd><code>{safeText(preview.sender)}</code></dd></div>
      <div><dt><Globe2 aria-hidden="true" />Network</dt><dd>{safeText(preview.network)} · Chain {preview.chainId}</dd></div>
      {preview.memo && <div><dt>Memo</dt><dd>{safeText(preview.memo)}<small>{bytes(preview.memo)} bytes, shown exactly as signed</small></dd></div>}
      <div><dt><Hash aria-hidden="true" />Transaction ID</dt><dd><code>{preview.id}</code></dd></div>
    </dl>
    <div className="vote-footnote">
      <span>{replacesVote ? "This replaces your current vote." : review.details.title}</span>
      <span>Nonce {preview.nonce}</span>
    </div>
  </section>;
}
