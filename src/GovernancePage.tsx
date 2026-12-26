import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { REQUEST_TIMEOUT_MS } from "./heartwood";
import type { AccountInfo } from "./chainTypes";
import { accountDetails, canVote, heartwoodOf } from "./heartwoodNetwork";
import { CurrentVote, WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";
import { ValidatorTable, type Seating } from "./ValidatorTable";
import { DirectoryError } from "./validatorUi";

export function ValidatorVotingHint({ data, info }: { data: WalletPageProps["data"]; info: AccountInfo }) {
  if (data.directoryUnavailable || !info.validatorName || canVote(info)) return null;
  if (data.validators.some(item => item.address === info.address && item.status === "resigned-permanent")) return null;
  return <p className="flow-note">Validators vote from a separate wallet.</p>;
}

/** A rank at the cutoff does not prove that the validator holds a seat this round. */
function useSeating({ net, data }: WalletPageProps) {
  const reader = heartwoodOf(net)?.reader;
  const { validators } = data;
  const directoryBlock = data.directoryUnavailable ? undefined : data.directoryBlock;
  const [result, setResult] = useState<{
    reader: typeof reader; validators: typeof validators; block: string; seating: Seating | null;
  }>();
  useEffect(() => {
    setResult(last => reader && directoryBlock && last?.reader === reader ? last : undefined);
    if (!reader || !directoryBlock) return;
    let current = true;
    const finish = (seating: Seating | null) => {
      if (current) setResult({ reader, validators, block: directoryBlock, seating });
    };
    reader.roundValidators(directoryBlock).then(roster => {
      if (!current) return;
      const directory = new Map(validators.map(v => [v.address, v.name]));
      if (directory.size !== validators.length) return finish(null);
      for (const [address, name] of roster) {
        if (directory.get(address) !== name) return finish(null);
      }
      const seated = new Set(roster.keys());
      const standby = new Set(validators.filter(v => v.status === "active" && !seated.has(v.address)).map(v => v.address));
      finish({ seated, standby });
    }, () => finish(null));
    return () => { current = false; };
  }, [reader, directoryBlock, validators]);
  const available = reader && directoryBlock;
  const sameNetwork = available && result?.reader === reader ? result : undefined;
  const ready = sameNetwork && sameNetwork.block === directoryBlock && sameNetwork.validators === validators;
  // Never mix two blocks. Bound the previous snapshot even if every read is superseded.
  const previous = !ready && sameNetwork?.seating ? sameNetwork : undefined;
  useEffect(() => {
    if (!previous) return;
    const timeout = setTimeout(() => setResult(last => last === previous ? undefined : last), REQUEST_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [previous]);
  if (!available) return { validators, seating: null, pending: false };
  if (ready) return { validators, seating: sameNetwork.seating, pending: false };
  // A null result keeps the warning in place during a retry without holding back the new directory.
  return { validators: previous?.validators ?? validators, seating: sameNetwork?.seating, pending: true };
}

/** Read-only network directory. Registered and seated are different on this network. */
export function WalletGovernance(props: WalletPageProps & { selected: WalletReference | null; onVote?: () => void; directoryOnly?: boolean }) {
  const { net, data, selected, onVote } = props;
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const vote = view && !accountDetails(view.info)?.voteUnavailable ? view.info.vote : undefined;
  const { validators, seating, pending } = useSeating(props);
  const registered = validators.filter(validator => validator.status === "active").length;
  return <div className="vt-page">
    <dl className="validator-metrics" aria-busy={pending}>
      <div><dt>All validators</dt><dd>{data.directoryUnavailable ? "—" : validators.length}</dd></div>
      <div><dt>Registered</dt><dd>{data.directoryUnavailable ? "—" : registered}</dd></div>
      <div><dt>Seated</dt><dd>{seating?.seated.size ?? "—"}</dd></div>
      <div><dt>Standby</dt><dd className="vt-seat-count">{seating?.standby.size ?? "—"}<span className="spinner" aria-hidden="true" /></dd></div>
    </dl>
    {data.directoryUnavailable ? <DirectoryError retry={props.retryDirectory} /> : <>
      {seating === null && <p className="flow-note" role="status">Seat data unavailable.</p>}
      {selected?.kind === "phrase" && view && onVote && <ValidatorVotingHint data={data} info={view.info} />}
      <ValidatorTable key={props.selectedWalletId} net={net} directory={validators} seating={seating} current={vote}
        hideBalances={props.hideBalances}
        actions={selected?.kind === "phrase" && view && canVote(view.info) && onVote &&
          <button type="button" className="button button-primary" onClick={onVote}>Go to voting <ArrowRight size={16} /></button>} />
    </>}
    {!props.directoryOnly && <section className="panel vt-current">
      <div className="panel-head"><h2>This wallet's vote</h2>
        {vote && <span className="wt-badge">{vote.length} {vote.length === 1 ? "validator" : "validators"}</span>}<WalletSelect {...props} /></div>
      <div className="panel-body">
        {selected ? <CurrentVote view={view} validators={data.validators} /> : <p>No wallet yet, so there is no vote to show. Create or import a wallet to vote.</p>}
      </div>
    </section>}
  </div>;
}
