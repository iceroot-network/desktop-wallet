import { formatAmount, safeText, uptime } from "./walletData";
import type { WalletPageProps } from "./WalletPages";

/**
 * The network's validators in rank order, from the wallet data of the last block read. Names and
 * addresses come from the chain and are shown through `safeText`, each address in full. The page
 * builds no transaction (it imports nothing from session.ts): votes and validator actions are on
 * the Voting page (VotingPage.tsx).
 */
export function WalletGovernance(props: WalletPageProps) {
  const { net, data } = props;
  return <div className="demo-governance">
    <section className="panel"><div className="panel-head"><h2>Validators</h2><span>{data.validators.length}</span></div>
      {data.validators.map(validator => {
        const production = uptime(validator);
        return <div className="demo-validator-row" key={validator.name}><strong>{validator.rank === undefined ? "" : `${validator.rank}. `}{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code><span>{validator.status}</span><span>{props.hideBalances ? "••••" : formatAmount(net, validator.voteWeight)}</span><span>{production === null ? "No slots yet" : `${production}% of slots produced`} · {String(validator.production.produced)} blocks</span></div>;
      })}
    </section>
  </div>;
}
