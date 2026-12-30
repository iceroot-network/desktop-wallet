import { useState, type ReactNode } from "react";
import { ArrowRight, BookOpen, ExternalLink, Server } from "lucide-react";
import { openPublicPage } from "./openPage";
import { PUBLIC_PAGES } from "./publicPages";
import { ownValidator } from "./validator";
import { DirectoryError, InactivityNotice } from "./validatorUi";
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
  const [showGuide, setShowGuide] = useState(false);
  async function openGuide() {
    setShowGuide(!(await openPublicPage("validator-guide")).opened);
  }
  return <div className="validator-intro">
    <div>
      <h3>Ready to run a validator?</h3>
      <p>The wallet registers your validator’s public keys. It won’t start a node or guarantee a seat.</p>
      <ul className="guidance-list">
        <li><strong>Try Testnet first.</strong> Follow the guide to set up your relay and let it sync with the network.</li>
        <li><strong>After registration,</strong> install the node key on your relay and the consensus key on your forger, then start the forger.</li>
        <li><strong>Stay online.</strong> Monitor your relay and forger. Once votes earn you a seat, you’re responsible for signing blocks.</li>
      </ul>
      <button type="button" className="text-link validator-guide" onClick={() => void openGuide()}>
        <BookOpen size={17} aria-hidden="true" />Read the validator setup guide<ExternalLink size={14} aria-hidden="true" />
      </button>
      {showGuide && <p className="flow-note" role="status">Open this guide in your browser <code>{PUBLIC_PAGES.validatorGuide}</code></p>}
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

type ValidatorProfileProps = Omit<WalletPageProps, "data"> & {
  data: WalletPageProps["data"] | null;
  selected: WalletReference | null;
  actions?: ValidatorOperationProps;
  onOpenDashboard?: () => void;
};

export function ValidatorProfile(props: ValidatorProfileProps) {
  const { net, data, selected } = props;
  const view = data?.wallets.find(wallet => wallet.ref.id === selected?.id);
  const own = view && data ? ownValidator(view.info, data.validators) : undefined;
  let body: ReactNode;
  if (!data) body = null;
  else if (!selected) body = <p className="flow-note">No wallet yet, so there is no validator to show. Create, import or track a wallet first.</p>;
  else if (!view) body = <p className="flow-note">Select a wallet that can be read on this network.</p>;
  else if (data.directoryUnavailable) body = <DirectoryError retry={props.retryDirectory} />;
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
  return <div className="validator-profile">{data && <section className="panel validator-profile-summary">
    <div className="panel-head"><h2><Server aria-hidden="true" size={18} />This wallet's validator</h2>
      {selected && view && !data.directoryUnavailable && view.info.validatorName === undefined && <span className="validator-unregistered">Not registered</span>}
      <WalletSelect {...props} data={data} /></div>
    <div className="panel-body">
      {body}
      {own?.status === "resigned-temporary" && own.inactivity && !data.directoryUnavailable && <InactivityNotice details={own.inactivity} />}
    </div>
  </section>}
  {actions && selected && (view || !data) && <ValidatorActions key={selected.id} {...actions} walletName={selected.name} address={selected.address}
    status={own?.status} connectionPending={!data} directoryUnavailable={!data || data.directoryUnavailable} takenNames={new Set(data?.validators.map(validator => validator.name))}
    balancePending={view?.awaitingRefresh} balance={view?.awaitingRefresh ? null : view?.balance ?? null} hideBalances={!data || props.hideBalances} height={data?.height} />}
  </div>;
}
