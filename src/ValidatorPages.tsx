import { useRef, useState } from "react";
import type { Resignation } from "@iceroot-network/sdk";
import { prepareRegistration, prepareResignation } from "./session";
import { ownValidator, registrationBlock, resignationState, revokeWait, validatorRules, type RegistrationBlock, type ResignationBlock, type ValidatorRules } from "./validator";
import { SECOND_KEY_TEXT } from "./vote";
import { STATUS_WORDS, safeText, type WalletData, type WalletView } from "./walletData";
import { TransactionFlow } from "./TransactionFlow";
import { WalletPanel, type WalletPageProps } from "./WalletPages";
import type { WalletReference } from "./storage";

const RESIGNATION_TITLES: Readonly<Record<Resignation, string>> = {
  temporary: "Resign for now",
  permanent: "Resign for good",
  revoke: "Revoke the resignation",
};

const RESIGNATION_TEXT: Readonly<Record<Resignation, string>> = {
  temporary: "The validator can no longer win a seat. It can revoke the resignation later.",
  permanent: "The validator can no longer win a seat. This cannot be undone.",
  revoke: "The validator can win a seat again from the next election check. A seat is not guaranteed.",
};

/**
 * Why the selected wallet cannot register, as a sentence. A validator's name goes through
 * `safeText`. An account with a validator name gets the sentence of its own entry in the network's
 * list: registered, resigned for good (no longer a validator, and still offered no new
 * registration, validator.ts `registrationBlock`), or not shown under the account's address.
 */
function registrationText(block: RegistrationBlock, view: WalletView | undefined, data: WalletData): string {
  switch (block) {
    case "no-key": return "This wallet holds no key. Select a wallet from a recovery phrase to register.";
    case "unread": return "Select a wallet that can be read on this network.";
    case "second-key": return SECOND_KEY_TEXT;
    case "unsupported": return "This network does not offer validator registration.";
    case "validator": {
      const name = safeText(view?.info.validatorName ?? "");
      const own = view ? ownValidator(view.info, data.validators) : undefined;
      if (!own) return `This account has the validator name ${name}, but the network's validator list does not show it under this account's address.`;
      return own.status === "resigned-permanent"
        ? `This account's validator ${name} resigned for good. The wallet offers no new registration for it.`
        : `This account is registered as the validator ${name}.`;
    }
    case "votes": return "Withdraw this account's vote before registering: on Voting, press 'Choose a vote', pick Manual and leave every validator unchecked. The network refuses a registration from an account that votes.";
  }
}

/** Why the selected wallet has no resignation to send, as a sentence. `name` is the account's validator name. */
function resignationText(block: ResignationBlock, name: string | undefined): string {
  switch (block) {
    case "no-key": return "This wallet holds no key. Select a wallet from a recovery phrase to resign.";
    case "unread": return "Select a wallet that can be read on this network.";
    case "second-key": return SECOND_KEY_TEXT;
    case "unsupported": return "This network does not offer validator resignation.";
    case "not-validator": return "This wallet's account is not a validator. Select a validator's wallet to resign.";
    case "unlisted": return `This account has the validator name ${safeText(name ?? "")}, but the network's validator list does not show it under this account's address, so no resignation is offered.`;
    case "resigned-permanent": return "Nothing more can be resigned or revoked.";
  }
}

/** When the network accepts a revoke, from the blocks it makes a temporary resignation last, or null where it sets none. */
function revokeText(wait: number | null): string | null {
  if (wait === null) return null;
  if (wait === 0) return "The network accepts a revoke only while it sees the validator's node running.";
  if (wait === 1) return "The network accepts a revoke 1 block or more after the resignation, and only while it sees the validator's node running.";
  return `The network accepts a revoke ${wait} blocks or more after the resignation, and only while it sees the validator's node running.`;
}

type ValidatorPageProps = WalletPageProps & { profileId: string; selected: WalletReference | null; onChanged: () => Promise<void> };

/** What `build` checks, as of the latest render. */
type LatestRead = { readonly rules: ValidatorRules; readonly data: WalletData };

/**
 * Registration: the selected wallet's registration as a validator under a name.
 *
 * Whether the wallet may register comes from validator.ts, which the sidebar asks too. The draft
 * is built with no key (session.ts) and signed through TransactionFlow's review, which shows
 * exactly the draft: one line per effect, the fee with the registration surcharge, and the total.
 * Once started, the flow stays open whatever the next read says, so a confirmed registration keeps
 * its result on screen. `build` asks validator.ts again with the latest read, also when a taken
 * nonce rebuilds the draft after "Sign and submit", so nothing is built for a wallet the latest
 * read no longer lets register. The typed name starts over for each wallet, below the Wallet
 * selector (WalletPanel).
 */
export function ValidatorRegister(props: ValidatorPageProps) {
  return <WalletPanel<true> {...props} heading="This wallet's validator" walletId={props.selected?.id}
    body={(flow, onFlow) => <RegisterBody {...props} open={flow !== null} setOpen={open => onFlow(open || null)} />} />;
}

/** Registration for the selected wallet: its panel's body, or the registration while `open`. */
function RegisterBody(props: ValidatorPageProps & { open: boolean; setOpen: (open: boolean) => void }) {
  const { net, data, selected, open, setOpen } = props;
  const [name, setName] = useState("");
  const rules = validatorRules(net);
  // Written on every render and read when `build` runs: a `build` created by an earlier render
  // (the one a "Sign and submit" click came from) still checks the latest read.
  const latest = useRef<LatestRead>({ rules, data });
  latest.current = { rules, data };
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const block = registrationBlock(rules, selected, view);
  if (open && selected) return <TransactionFlow title="Register as a validator" net={net} profileId={props.profileId} wallet={selected}
    build={async from => {
      const now = latest.current;
      const nowView = now.data.wallets.find(wallet => wallet.ref.id === selected.id);
      const nowBlock = registrationBlock(now.rules, selected, nowView);
      if (nowBlock !== null) throw new Error(registrationText(nowBlock, nowView, now.data));
      return prepareRegistration(net, from, name);
    }}
    review={() => <p className="flow-note">The fee includes the network's registration surcharge.</p>}
    onConfirmed={() => props.onChanged()} onExit={() => setOpen(false)}>
    <p className="flow-intro">Registering records a validator name for this account. The validator produces blocks only while its node runs and it holds a seat, and seats go to the validators with the most vote weight. Votes for it and a revoke of its resignation are accepted only while the network sees the validator's node running.</p>
    {!rules.validatorsMayVote && <p className="flow-note">Once registered, this account cannot vote on this network until its validator resigns for good.</p>}
    <label className="field"><span>Validator name</span><input value={name} onChange={event => setName(event.target.value)} autoComplete="off" spellCheck={false} /><small>The network decides which names it accepts; the review shows the fee.</small></label>
  </TransactionFlow>;
  return <div className="panel-body">
      {block === null
        ? <div className="flow-actions"><button className="button button-primary" onClick={() => setOpen(true)}>Register as a validator</button></div>
        : <p className="flow-note">{registrationText(block, view, data)}</p>}
  </div>;
}

/**
 * Resignation: the selected wallet's validator resigns for now or for good, or revokes a
 * resignation for now. The choices come from validator.ts: the validator's status in the network's
 * list, under the account's own name and address, and the network's capability. `build` asks
 * again with the latest read, also on a rebuild after a taken nonce, so a kind the latest read no
 * longer allows is not built. The network refuses a revoke while it has not seen the validator's
 * node running, and session.ts words that refusal; the revoke's Details step says how many blocks
 * the network makes a temporary resignation last first, from its rules. A resignation for good
 * needs a confirmation that `build` checks, so no draft exists without it, and its review repeats
 * that it cannot be undone. The confirmation survives "Edit details" and is cleared on leaving and
 * on every new choice, and it starts over for each wallet, below the Wallet selector (WalletPanel).
 */
export function ValidatorResign(props: ValidatorPageProps) {
  return <WalletPanel<Resignation> {...props} heading="This wallet's validator" walletId={props.selected?.id}
    body={(kind, setKind) => <ResignBody {...props} kind={kind} setKind={setKind} />} />;
}

/** Resignation for the selected wallet: its panel's body, or the resignation `kind` chosen for it. */
function ResignBody(props: ValidatorPageProps & { kind: Resignation | null; setKind: (kind: Resignation | null) => void }) {
  const { net, data, selected, kind, setKind } = props;
  const [sure, setSure] = useState(false);
  const rules = validatorRules(net);
  const latest = useRef<LatestRead & { readonly sure: boolean }>({ rules, data, sure });
  latest.current = { rules, data, sure };
  const view = data.wallets.find(wallet => wallet.ref.id === selected?.id);
  const state = resignationState(rules, selected, view, data.validators);
  const close = () => { setKind(null); setSure(false); };
  const waitNote = revokeText(revokeWait(net));
  if (kind && selected) return <TransactionFlow title={RESIGNATION_TITLES[kind]} net={net} profileId={props.profileId} wallet={selected}
    build={async from => {
      const now = latest.current;
      const nowView = now.data.wallets.find(wallet => wallet.ref.id === selected.id);
      if (!resignationState(now.rules, selected, nowView, now.data.validators).kinds.includes(kind)) throw new Error("This validator's status changed since you chose. Cancel and choose again.");
      // Nothing is built for a resignation for good until the holder confirmed it.
      if (kind === "permanent" && !now.sure) throw new Error("Confirm that the resignation is permanent before reviewing it.");
      return prepareResignation(net, from, kind);
    }}
    review={() => kind === "permanent" ? <p className="flow-note" role="note">{RESIGNATION_TEXT.permanent}</p> : null}
    onConfirmed={() => props.onChanged()} onExit={close}>
    <p className="flow-intro">{RESIGNATION_TEXT[kind]}</p>
    {kind === "revoke" && waitNote !== null && <p className="flow-note">{waitNote}</p>}
    {kind === "permanent" && <label className="choice"><input type="checkbox" checked={sure} onChange={event => setSure(event.target.checked)} /><span>I understand that a permanent resignation cannot be revoked.</span></label>}
  </TransactionFlow>;
  return <div className="panel-body">
      {state.own && <p>{`This wallet's validator: ${safeText(state.own.name)}, ${STATUS_WORDS[state.own.status]}.`}</p>}
      {state.block === null
        ? <div className="flow-actions">{state.kinds.map(each => <button key={each} className="button button-secondary" onClick={() => { setSure(false); setKind(each); }}>{RESIGNATION_TITLES[each]}</button>)}</div>
        : <p className="flow-note">{resignationText(state.block, view?.info.validatorName)}</p>}
  </div>;
}
