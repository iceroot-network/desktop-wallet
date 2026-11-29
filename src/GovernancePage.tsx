import { STATUS_WORDS, formatAmount, productionText, safeText } from "./walletData";
import { CurrentVote, WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

/**
 * The network's validators in rank order, from the wallet data of the last block read. Names and
 * addresses come from the chain and are shown through `safeText`, each address in full. The page
 * builds no transaction. Above them, the selected wallet's current vote, read-only, for any wallet
 * the network can read.
 */
export function WalletGovernance(props: WalletPageProps & { selected: WalletReference | null }) {
  const { net, data, selected } = props;
  return <div>
    <section className="panel"><div className="panel-head"><h2>This wallet's vote</h2><WalletSelect {...props} /></div><div className="panel-body">
      {selected ? <CurrentVote view={data.wallets.find(wallet => wallet.ref.id === selected.id)} validators={data.validators} /> : <p>No wallet yet, so there is no vote to show. Create or import a wallet to vote.</p>}
    </div></section>
    <section className="panel"><div className="panel-head"><h2>Validator directory</h2><span>{data.validators.length}</span></div>
      {data.validators.map(validator => <div className="validator-row" key={validator.name}><strong>{validator.rank === undefined ? "" : `${validator.rank}. `}{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code><span>{STATUS_WORDS[validator.status]}</span><span>Vote weight {props.hideBalances ? "••••" : formatAmount(net, validator.voteWeight)}</span><span>Lifetime block production {productionText(validator)}</span></div>)}
    </section>
  </div>;
}
