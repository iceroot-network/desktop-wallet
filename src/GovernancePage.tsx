import { STATUS_WORDS, formatAmount, safeText, uptime } from "./walletData";
import { CurrentVote, WalletSelect, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

/**
 * The network's validators in rank order, from the wallet data of the last block read. Names and
 * addresses come from the chain and are shown through `safeText`, each address in full. The page
 * builds no transaction (it imports nothing from session.ts): votes are on the Voting page
 * (VotingPage.tsx), and registration and resignation on the My validator group's pages
 * (ValidatorPages.tsx).
 *
 * Above them, the selected wallet's current vote, read-only, for any wallet the network can read.
 * The app passes `onVoting`, which opens Voting, only while the profile holds a wallet that can sign.
 */
export function WalletGovernance(props: WalletPageProps & { selected: WalletReference | null; onVoting?: () => void }) {
  const { net, data, selected } = props;
  return <div>
    <section className="panel"><div className="panel-head"><h2>This wallet's vote</h2><WalletSelect {...props} /></div><div className="panel-body">
      {selected ? <CurrentVote view={data.wallets.find(wallet => wallet.ref.id === selected.id)} validators={data.validators} /> : <p>No wallet yet, so there is no vote to show. Create or import a wallet to vote.</p>}
      {props.onVoting && <div className="flow-actions"><button className="button button-secondary" onClick={props.onVoting}>Open Voting</button></div>}
    </div></section>
    <section className="panel"><div className="panel-head"><h2>Validator directory</h2><span>{data.validators.length}</span></div>
      {data.validators.map(validator => {
        const production = uptime(validator);
        return <div className="validator-row" key={validator.name}><strong>{validator.rank === undefined ? "" : `${validator.rank}. `}{safeText(validator.name)}</strong><code>{safeText(validator.address)}</code><span>{STATUS_WORDS[validator.status]}</span><span>{props.hideBalances ? "••••" : formatAmount(net, validator.voteWeight)}</span><span>{production === null ? "No slots yet" : `${production}% of slots produced`} · {String(validator.production.produced)} blocks</span></div>;
      })}
    </section>
  </div>;
}
