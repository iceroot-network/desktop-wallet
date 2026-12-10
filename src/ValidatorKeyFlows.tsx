// A validator's own transactions beyond register and resign: change one of its two keys (to the key of another wallet of
// this profile that is open), and declare how its rewards are shared. Desktop only: the phone and browser wallets have
// no validator function. Each goes through the wallet's own review and signing.

import { useState } from "react";
import { shareDeclareRequest, validatorUpdateRequest, type ValidatorSlot } from "./assetOps";
import { pqKeyFor } from "./pqKeys";
import { Confirm, Field, Memo, Note, RequestFlow, type DataProps } from "./requestKit";

export function ValidatorUpdateFlow(props: DataProps) {
  const self = props.operations.wallet();
  const open = props.operations.peers().filter(item => item.open && item.wallet.id !== self.id).map(item => item.wallet);
  const [slot, setSlot] = useState<ValidatorSlot>("consensus");
  const [chosen, setChosen] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  const wallet = open.find(item => item.id === chosen);
  return <RequestFlow {...props} title="Change a key of your validator" form={{ slot, chosen, understood, memo }} ready={!!wallet && understood}
    make={() => { const key = wallet && pqKeyFor(wallet.id); if (!wallet || !key) throw new Error("Unlock the wallet that holds the new key."); return validatorUpdateRequest(props.operations.platform, slot, key.handle, wallet, memo); }}>
    <Note>A validator has two keys: the consensus key that signs blocks and the node key that names the node to its peers. Choose the key to change and the wallet that holds the new one. The new key must come from a wallet that has never been used on the network: a key that an account already uses is refused.</Note>
    <label className="field"><span>Key to change</span>
      <select value={slot} onChange={event => setSlot(event.target.value as ValidatorSlot)}>
        <option value="consensus">Consensus key</option>
        <option value="node">Node key</option>
      </select>
    </label>
    {open.length === 0
      ? <p className="flow-note">No other wallet is unlocked. Unlock it under Account keys first.</p>
      : <label className="field"><span>Wallet that holds the new key</span>
        <select value={chosen} onChange={event => setChosen(event.target.value)}>
          <option value="">Choose a wallet</option>
          {open.map(item => <option key={item.id} value={item.id}>{item.name} · {item.address.slice(0, 14)}…</option>)}
        </select>
      </label>}
    <Confirm checked={understood} onChange={setUnderstood}>I understand that the node must run with the new key, or it stops signing</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

export function ShareDeclareFlow(props: DataProps) {
  const self = props.operations.wallet();
  const [share, setShare] = useState("");
  const [days, setDays] = useState(7);
  const [payout, setPayout] = useState(self.address);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title="Declare how your validator shares its rewards" form={{ share, days, payout, memo }} ready={share.trim() !== "" && payout.trim() !== ""}
    make={() => shareDeclareRequest(props.operations.platform, share, days, payout, memo, props.operations.addressCheck)}>
    <Note>A validator may pay a share of what it earns to the accounts that vote for it. Choose the share, how often it is paid and the address it is paid from.</Note>
    <Field label="Share for voters (percent)" value={share} onChange={setShare} maxLength={6} inputMode="decimal" placeholder="0" />
    <label className="field"><span>Paid every</span>
      <select value={days} onChange={event => setDays(Number(event.target.value))}>
        <option value={1}>Day</option>
        <option value={7}>7 days</option>
      </select>
    </label>
    <Field label="Paid from address" value={payout} onChange={setPayout} mono />
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
