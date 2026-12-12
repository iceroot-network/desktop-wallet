import type { ReactNode } from "react";
import { ArrowRight, Server } from "lucide-react";
import { ownValidator } from "./validator";
import { STATUS_WORDS, formatAmount, safeText } from "./walletData";
import { WalletSelect, type WalletPageProps } from "./WalletPages";
import { ValidatorActions, type ValidatorActionsProps } from "./ValidatorActions";
import type { WalletReference } from "./storage";
import "./wallet-flows.css";
import "./validator-profile.css";

/**
 * Profile: what the network holds about the selected wallet's validator, read-only. The validator
 * is the list entry with the account's validator name under the account's own address
 * (validator.ts, `ownValidator`); an entry of that name under another address is not shown. Names
 * and the address come from the chain through `safeText`, the address in full. Privacy mode hides
 * the address and the vote weight. The page builds nothing and signs nothing (it imports nothing
 * from session.ts), so a tracked wallet shows its validator too.
 */
/** What the page needs to offer the validator operations: the wallet's operations and where to go after. Without it the page only reads. */
export type ValidatorOperationProps = Pick<ValidatorActionsProps, "operations" | "canSign" | "onVote" | "onActivity" | "onChanged" | "account">;

function ValidatorIntro() {
  return <div className="validator-intro">
    <div>
      <h3>Ready to run a validator?</h3>
      <p>Validators run nodes that sign blocks for IceRoot when they hold a seat.</p>
      <p className="flow-note">This wallet's account is not a validator.</p>
    </div>
    <svg className="validator-constellation" viewBox="0 0 232 108" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="116" cy="54" r="51" strokeDasharray="2 5" opacity=".5" />
      <path d="M4 76 42 28 116 54 173 19 218 65 181 91 116 54 67 92 4 76 M42 28 67 92 M173 19 181 91 M116 54 218 65 M116 54 4 76" opacity=".35" />
      <g fill="var(--surface-low)" strokeWidth="1.8">
        <circle cx="4" cy="76" r="3" /><circle cx="42" cy="28" r="6" /><circle cx="67" cy="92" r="4" />
        <circle cx="173" cy="19" r="4" /><circle cx="218" cy="65" r="6" /><circle cx="181" cy="91" r="3" />
        <path d="M116 20 146 37 146 71 116 88 86 71 86 37Z" />
      </g>
      <Server x={102} y={40} size={28} strokeWidth={1.5} />
    </svg>
  </div>;
}

export function ValidatorProfile(props: WalletPageProps & { selected: WalletReference | null; actions?: ValidatorOperationProps; onOpenDashboard?: () => void }) {
  const { net, data, selected } = props;
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const own = view ? ownValidator(view.info, data.validators) : undefined;
  let body: ReactNode;
  if (!selected) body = <p className="flow-note">No wallet yet, so there is no validator to show. Create, import or track a wallet first.</p>;
  else if (!view) body = <p className="flow-note">Select a wallet that can be read on this network.</p>;
  else if (view.info.validatorName === undefined) body = <ValidatorIntro />;
  else if (!own) body = <p className="flow-note">{`This account has the validator name ${safeText(view.info.validatorName)}, but the network's validator list does not show it under this account's address.`}</p>;
  else body = <dl className="flow-facts validator-profile-facts">
    <div><dt>Name</dt><dd>{safeText(own.name)}</dd></div>
    <div className="validator-profile-address"><dt>Address</dt><dd><code>{props.hideBalances ? "••••••••••••" : safeText(own.address)}</code></dd></div>
    <div><dt>Status</dt><dd className="validator-profile-status" data-status={own.status}>{STATUS_WORDS[own.status]}</dd></div>
    <div><dt>Rank</dt><dd>{own.rank === undefined ? "No rank" : String(own.rank)}</dd></div>
    <div><dt>Vote weight</dt><dd>{props.hideBalances ? "••••" : formatAmount(net, own.voteWeight)}</dd></div>
    {props.onOpenDashboard && <div className="validator-profile-dashboard"><dt>Blocks, rewards and production</dt><dd><button type="button" className="text-link" onClick={props.onOpenDashboard}>Open the Validator page <ArrowRight aria-hidden="true" size={15} /></button></dd></div>}
  </dl>;
  const { actions } = props;
  return <div className="validator-profile"><section className="panel validator-profile-summary">
    <div className="panel-head"><h2><Server aria-hidden="true" size={18} />This wallet's validator</h2><WalletSelect {...props} /></div>
    <div className="panel-body">{body}</div>
  </section>
  {actions && selected && view && <ValidatorActions key={selected.id} {...actions} walletName={selected.name} address={selected.address}
    status={own?.status} takenNames={new Set(data.validators.map(validator => validator.name))} balance={view.balance} hideBalances={props.hideBalances} height={data.height} />}
  </div>;
}
