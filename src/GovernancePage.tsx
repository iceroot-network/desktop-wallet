import { ArrowRight } from "lucide-react";
import { CurrentVote, WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";
import { ValidatorTable } from "./ValidatorTable";

export function ValidatorVotingHint({ data, address }: { data: WalletPageProps["data"]; address: string }) {
  if (data.validators.some(item => item.address === address && item.status === "resigned-permanent")) return null;
  return <p className="flow-note">Validators vote from a separate wallet.</p>;
}

/** Read-only network directory. Registered and seated are different on this network. */
export function WalletGovernance(props: WalletPageProps & { selected: WalletReference | null; onVote?: () => void; directoryOnly?: boolean }) {
  const { net, data, selected, onVote } = props;
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const registered = data.validators.filter(validator => validator.status === "active").length;
  return <div className="vt-page">
    <dl className="validator-metrics">
      <div><dt>All validators</dt><dd>{data.validators.length}</dd></div>
      <div><dt>Registered</dt><dd>{registered}</dd></div>
    </dl>
    {selected?.kind === "phrase" && view?.info.validatorName && onVote && <ValidatorVotingHint data={data} address={selected.address} />}
    <ValidatorTable key={props.selectedWalletId} net={net} directory={data.validators} current={view?.info.vote}
      hideBalances={props.hideBalances}
      actions={selected?.kind === "phrase" && view && !view.info.validatorName && onVote &&
        <button type="button" className="button button-primary" onClick={onVote}>Go to voting <ArrowRight size={16} /></button>} />
    {!props.directoryOnly && <section className="panel vt-current">
      <div className="panel-head"><h2>This wallet's vote</h2>
        {view && <span className="wt-badge">{view.info.vote.length} {view.info.vote.length === 1 ? "validator" : "validators"}</span>}<WalletSelect {...props} /></div>
      <div className="panel-body">
        {selected ? <CurrentVote view={view} validators={data.validators} /> : <p>No wallet yet, so there is no vote to show. Create or import a wallet to vote.</p>}
      </div>
    </section>}
  </div>;
}
