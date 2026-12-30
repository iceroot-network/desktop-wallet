// A validator's own transactions beyond register and resign: change one of its two keys (to the key of another wallet of
// this profile that is open), and declare how its rewards are shared. Desktop only: the phone and browser wallets have
// no validator function. Each goes through the wallet's own review and signing.

import { useEffect, useState } from "react";
import { shareDeclareRequest, validatorUpdateRequest, type ValidatorSlot } from "./assetOps";
import { useKeyChoice } from "./keyChoice";
import { readRelease } from "./chainReads";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { nativeTicker } from "./shared/wallet-ops/ticker";
import { Confirm, Field, Memo, Note, RequestFlow, useRelease, useWholePaste, type DataProps } from "./requestKit";
import { estimatedActivationMs, payoutVoteSentence, readPayoutVote, shareDeclareMeaning, type PayoutVote } from "./shareDeclareText";

/**
 * Changing a validator key from the wallet is OFF for now. The flow below takes the new key from another unlocked wallet
 * and submits it, but exports no matching Heartwood key file for the node, and `heartwood key new` makes a different key:
 * the relay (node key) or the forger (consensus key) could be left without the key the chain expects. The code stays
 * for the day the wallet can also write the node's key file; until then the page offers nothing for it.
 */
export const VALIDATOR_KEY_CHANGE_AVAILABLE = false;
export const VALIDATOR_KEY_CHANGE_OFF_TEXT = "Changing a validator key from the wallet is not available yet. Your validator keeps its current keys.";

export function ValidatorUpdateFlow(props: DataProps) {
  const { open, selection, chosen, setChosen, requireKey } = useKeyChoice(props.operations);
  const [slot, setSlot] = useState<ValidatorSlot>("consensus");
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title="Change a key of your validator" form={{ slot, selection, understood, memo }} ready={!!selection && understood}
    make={() => validatorUpdateRequest(props.operations.platform, slot, requireKey("Unlock the wallet that holds the new key."), memo)}>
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

const UNVERIFIED_SURCHARGE = "The declaration surcharge could not be verified. Check the total fee before signing.";

export function ShareDeclareFlow(props: DataProps) {
  const self = props.operations.wallet();
  const [share, setShare] = useState("");
  const shareField = useWholePaste(share, setShare, 6);
  const [days, setDays] = useState(7);
  const [payout, setPayout] = useState(self.address);
  const [memo, setMemo] = useState("");
  const { release, error } = useRelease(props.operations, props.height);
  const surcharge = error ? null : release?.shareDeclareSurcharge ?? null;
  // Whether the account typed under "Paid from address" currently votes for this validator: a non-blocking warning, read for the address typed.
  const typed = payout.trim();
  const payoutValid = typed !== "" && props.operations.addressCheck(typed) === null;
  const [voteRead, setVoteRead] = useState<{ readonly payout: string; readonly answer: PayoutVote } | null>(null);
  useEffect(() => {
    if (!payoutValid || typed === self.address) return;
    let active = true;
    props.operations.read(reader => readPayoutVote(reader, self.address, typed)).then(
      answer => { if (active) setVoteRead({ payout: typed, answer }); },
      () => { if (active) setVoteRead({ payout: typed, answer: "unchecked" }); },
    );
    return () => { active = false; };
  }, [props.operations, self.address, typed, payoutValid]);
  const voteNote = payoutValid && voteRead?.payout === typed ? payoutVoteSentence(voteRead.answer) : null;
  return <RequestFlow {...props} title="Declare how your validator shares its rewards" form={{ share, days, payout, memo }} ready={share.trim() !== "" && payout.trim() !== ""}
    make={() => {
      const request = shareDeclareRequest(props.operations.platform, share, days, payout, memo, props.operations.addressCheck);
      // The review reads the vote again, so the sentence on it is as fresh as the review itself; until that read has answered, it says it could not be checked.
      let reviewVote: PayoutVote = payout.trim() === self.address ? "no-vote" : "unchecked";
      const estimate = estimatedActivationMs(Date.now(), days, release?.epochUnix ?? null);
      let reviewSurcharge: bigint | null = null;
      // The review says when the terms take effect and that the voters' payments are the validator's own to send.
      return { ...request,
        precheck: async (reader, address) => {
          await request.precheck?.(reader, address);
          reviewVote = await readPayoutVote(reader, address, payout.trim());
          // The draft supplies the full fee. Never add the separately displayed component to it.
          reviewSurcharge = await readRelease(reader).then(data => data.shareDeclareSurcharge ?? null, () => null);
        },
        check: (preview, extras) => {
          const review = request.check(preview, extras);
          const warning = payoutVoteSentence(reviewVote);
          const amount = reviewSurcharge !== null && reviewSurcharge <= BigInt(preview.fee) ? reviewSurcharge : null;
          const rows = review.rows.map(row => row.label === "What it means"
            ? { ...row, value: shareDeclareMeaning(days, estimate), note: amount === null ? UNVERIFIED_SURCHARGE : row.note }
            : row.label === "Paid from" && warning ? { ...row, note: warning } : row);
          if (amount !== null && amount > 0n) rows.push({
            label: "Declaration surcharge included in the fee",
            value: `${exactAmount(amount, 18)} ${nativeTicker(preview)}`,
          });
          return { ...review, rows };
        } };
    }}>
    <Note>A validator may pay a share of what it earns to the accounts that vote for it. Choose the share, how often it is paid and the address it is paid from.</Note>
    <Note>Declaring only records the terms. They take effect at an interval start at least 24 hours after the transaction is in a block, and you must send the voters' payments yourself, from the address you choose, which must hold the funds.</Note>
    {(release || error) && surcharge !== 0n && <Note>{surcharge === null ? UNVERIFIED_SURCHARGE
      : `The network fee includes a declaration surcharge of ${exactAmount(surcharge, 18)} ${props.operations.ticker}.`}</Note>}
    <Field label="Share for voters (percent)" {...shareField} inputMode="decimal" placeholder="0" />
    <label className="field"><span>Paid every</span>
      <select value={days} onChange={event => setDays(Number(event.target.value))}>
        <option value={1}>Day</option>
        <option value={7}>7 days</option>
      </select>
    </label>
    <Field label="Paid from address" value={payout} onChange={setPayout} mono />
    {voteNote && <p className="flow-note" role="status">{voteNote}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
