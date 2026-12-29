// Account keys: how this account is signed, a second key, a replaced key, and a multisig account. A second key, a new key
// or a member is another wallet of this profile (its key is opened from the unlocked profile here). Every one of these
// changes who can move the funds, so each shows what it means, asks for an explicit confirmation, and goes through the
// wallet's own review and signing. The plugin makes the keys' proofs and the signer; this page never sees a key.

import { useCallback, useId, useState } from "react";
import { useOperationRead } from "./useOperationRead";
import { ChevronRight, KeyRound, KeySquare, RefreshCw, ShieldCheck, ShieldAlert, Users, WalletMinimal, type LucideIcon } from "lucide-react";
import "./account-keys.css";
import { isAccountKey, keyRotateRequest, multisigRequest, requireMultisigAccount, secondKeyRequest } from "./assetOps";
import { readAccountRecord, type AccountRecord, type AuthState } from "./chainReads";
import { accountKeyId, useKeyChoice } from "./keyChoice";
import { PqError, pqErrorText } from "./pqKeys";
import { Confirm, Facts, Loading, Memo, Note, RequestFlow, useChain, type DataProps } from "./requestKit";
import type { WalletReference } from "./storage";

export const stateWords = (record: Pick<AccountRecord, "authentication">): string => {
  const { state, threshold, members } = record.authentication;
  switch (state) {
    case "none": return "One key: the key of this wallet. This account has not sent a transaction yet.";
    case "key": return "One key authorizes transactions from this account.";
    case "key_and_second": return "Every transaction needs both the account key and the second key.";
    case "multisig": return threshold === undefined || !members.length
      ? "The network did not return the full signing requirements."
      : `Each transaction needs signatures from ${threshold} of the ${members.length} members.`;
  }
};

type View =
  | { kind: "home" }
  | { kind: "second" }
  | { kind: "rotate"; target: "account" | "second" }
  | { kind: "multisig" };

export function AccountKeysPage(props: DataProps) {
  const [view, setView] = useState<View>({ kind: "home" });
  const [refresh, setRefresh] = useState(0);
  const sub = {
    ...props,
    onExit: () => { setView({ kind: "home" }); setRefresh(value => value + 1); },
    // A key operation changes who signs: the signer made for the old keys no longer names them.
    onChanged: () => { void props.operations.dropSigner(); props.onChanged(); },
  };
  if (view.kind === "second") return <SecondKeyFlow {...sub} />;
  if (view.kind === "rotate") return <RotateFlow {...sub} target={view.target} />;
  if (view.kind === "multisig") return <MultisigFlow {...sub} />;
  return <KeysHome {...props} revision={(props.revision ?? 0) + refresh} onView={setView} />;
}

function KeysHome({ onView, ...props }: DataProps & { onView: (view: View) => void }) {
  const { operations } = props;
  const wallet = operations.wallet();
  const readAccount = useCallback(() => operations.read(reader => readAccountRecord(reader, wallet.address)),
    [operations, wallet.id, wallet.address, props.revision]);
  const { value: data, error, retry: refreshAccount } = useOperationRead(readAccount, "The account could not be read.",
    props.height, { discardOnError: true, resetOnChange: true });
  const others = operations.peers().filter(item => item.wallet.id !== wallet.id);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState("");
  const state: AuthState | undefined = data?.authentication.state;
  const anyOpen = operations.peers().some(item => item.open);

  async function unlock(item: WalletReference) {
    setBusy(true);
    try { await operations.unlockPeer(item); setNotes(before => ({ ...before, [item.id]: "" })); }
    catch (reason) {
      const message = reason instanceof PqError && reason.code === "LegacyWalletPasswordRequired"
        ? "Open this wallet in Wallets and choose Update this wallet. Then return to Account keys."
        : pqErrorText(reason, "The wallet could not be unlocked.");
      setNotes(before => ({ ...before, [item.id]: message }));
    }
    finally { setBusy(false); refreshAccount(); }
  }
  async function useKeys() {
    setBusy(true); setSigning("");
    try {
      const made = await operations.makeSigner();
      setSigning(`This account now signs with ${made.members.length === 1 ? "one key" : `${made.members.length} keys`} until the wallet locks.`);
    } catch (reason) {
      const missing = reason instanceof PqError && reason.code === "BuildRefused" && reason.details["problem"] === "missing-signers";
      setSigning(missing
        ? "The keys held do not sign this account. Unlock the wallets that hold them."
        : pqErrorText(reason, "The wallet could not do that."));
    } finally { setBusy(false); }
  }

  return <div className="key-workspace">
    <div className="key-overview">
      <section className="panel">
        <div className="panel-head key-summary">
          <span className="key-emblem" aria-hidden="true"><KeyRound size={23} /></span>
          <h2>{state === "multisig" ? "Multisig signing" : state === "key_and_second" ? "Two-key signing" : state ? "Single-key signing" : "Signing details"}</h2>
          <span className="key-wallet">{props.walletName}</span>
        </div>
        {!data && <Loading error={error} />}
        {data && <>
          <p>{stateWords(data)}</p>
          <Facts label="How this account is signed" rows={[
            { label: "Account", value: wallet.address, mono: true },
            ...(data.authentication.keyId ? [{ label: "Key ID", value: data.authentication.keyId, mono: true }] : []),
            ...(data.authentication.secondKeyId ? [{ label: "Second key ID", value: data.authentication.secondKeyId, mono: true }] : []),
            ...data.authentication.members.map(member => ({ label: `Member ${member.member + 1}`, value: member.keyId, mono: true })),
          ]} />
          {state !== "none" && state !== undefined && <>
            <div className="key-use">
              <p id="key-use-help">Unlock the wallets that hold these keys. You can use them to sign until the wallet locks.</p>
              <button className="button button-secondary" disabled={busy || !anyOpen} aria-describedby="key-use-help"
                onClick={() => void useKeys()}>Sign with the keys held</button>
            </div>
            {signing && <p role="status">{signing}</p>}
          </>}
        </>}
      </section>
      <section className="panel">
        <div className="panel-head"><h2><WalletMinimal size={19} aria-hidden="true" />Other signing wallets</h2>
          <span className="key-wallet">{others.length}</span>
        </div>
        {others.length === 0 && <p>Need another key? Create or import a signing wallet under <strong>Wallets</strong> to add a second key, replace a key or set up multisig.</p>}
        {others.length > 0 && <ul className="operation-assets">{others.map(({ wallet: item, open }) => <li key={item.id}>
          <div><strong>{item.name}</strong><code>{item.address}</code>{notes[item.id] && <small role="alert">{notes[item.id]}</small>}</div>
          {open ? <span>Unlocked</span> : <button className="button button-secondary" disabled={busy} aria-label={`Unlock ${item.name}`} onClick={() => void unlock(item)}>Unlock</button>}
        </li>)}</ul>}
      </section>
    </div>
    {data && <section className="panel key-changes">
      <div className="panel-head"><h2><ShieldCheck size={19} aria-hidden="true" />Change who signs</h2></div>
      <div className="key-methods">
        {(state === "none" || state === "key") && <KeyAction icon={KeySquare} label="Add a second key"
          hint="Require both keys for every transaction." onClick={() => onView({ kind: "second" })} />}
        {state !== "multisig" && <KeyAction icon={RefreshCw} label="Replace the account key"
          hint="Use another wallet’s key for this account." onClick={() => onView({ kind: "rotate", target: "account" })} />}
        {state === "key_and_second" && <KeyAction icon={RefreshCw} label="Replace the second key"
          hint="Keep the account key and change the other key." onClick={() => onView({ kind: "rotate", target: "second" })} />}
        <KeyAction icon={Users} label={state === "multisig" ? "Register the members again" : "Make this account multisig"}
          hint="Choose the members and how many must sign." onClick={() => onView({ kind: "multisig" })} />
      </div>
      <div className="key-caution"><ShieldAlert size={18} aria-hidden="true" />
        <p><strong>Keep the recovery words for every signing wallet.</strong> Review who can move your funds before you sign. Losing too many keys can permanently lock your funds.</p>
      </div>
    </section>}
  </div>;
}

function KeyAction({ icon: Icon, label, hint, onClick }: { icon: LucideIcon; label: string; hint: string; onClick: () => void }) {
  return <button type="button" aria-label={label} onClick={onClick}>
    <Icon size={18} aria-hidden="true" />
    <span><strong>{label}</strong><small>{hint}</small></span>
    <ChevronRight size={17} aria-hidden="true" />
  </button>;
}

function WalletChoice({ label, open, chosen, onChoose }: { label: string; open: readonly WalletReference[]; chosen: string; onChoose: (id: string) => void }) {
  if (open.length === 0) return <p className="flow-note">No other wallet is unlocked. Unlock it under Account keys first.</p>;
  return <label className="field"><span>{label}</span>
    <select value={chosen} onChange={event => onChoose(event.target.value)}>
      <option value="">Choose a wallet</option>
      {open.map(item => <option key={item.id} value={item.id}>{item.name} · {item.address.slice(0, 14)}…</option>)}
    </select>
  </label>;
}

function SecondKeyFlow(props: DataProps) {
  const { open, selection, chosen, setChosen, requireKey } = useKeyChoice(props.operations);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title="Add a second key" form={{ selection, understood, memo }} ready={!!selection && understood}
    make={() => secondKeyRequest(props.operations.platform, requireKey("Unlock the wallet that holds the second key."), memo)}>
    <Note>Starting with the next block, every transaction needs both this wallet’s key and the second key. If you lose either key, no one can move the funds.</Note>
    <WalletChoice label="Wallet that holds the second key" open={open} chosen={chosen} onChoose={setChosen} />
    <Confirm checked={understood} onChange={setUnderstood}>I understand that losing either key locks the funds for good</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function RotateFlow({ target, ...props }: DataProps & { target: "account" | "second" }) {
  const { open, selection, chosen, setChosen, requireKey } = useKeyChoice(props.operations);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title={target === "account" ? "Replace the account key" : "Replace the second key"} form={{ target, selection, understood, memo }} ready={!!selection && understood}
    make={() => keyRotateRequest(props.operations.platform, target, requireKey("Unlock the wallet that holds the new key."), memo)}>
    <Note>Your address stays the same. The old key stops working as soon as the change takes effect. Starting with the next block, you need the new key to sign. If you lose it, no one can move the funds.</Note>
    <WalletChoice label="Wallet that holds the new key" open={open} chosen={chosen} onChoose={setChosen} />
    <Confirm checked={understood} onChange={setUnderstood}>I understand that the old key stops working and the new key must be kept</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function MultisigFlow(props: DataProps) {
  const reasonId = useId();
  const self = props.operations.wallet();
  const { data, error } = useChain(props.operations, [self.address, props.height, props.revision], async reader => {
    const account = await readAccountRecord(reader, self.address);
    requireMultisigAccount(account);
    const candidates = await Promise.all(props.operations.peers().map(async ({ wallet }) => {
      const publicKey = wallet.publicKey;
      if (!publicKey) return {
        wallet, publicKey, keyId: "", reason: "This wallet has no saved public key. It cannot be selected as a member.",
      };
      const keyId = await accountKeyId(publicKey) ?? "";
      const reason = !keyId ? "This wallet’s key could not be checked."
        : isAccountKey(account, wallet.address, keyId) ? "This is already a key of this account." : "";
      return { wallet, publicKey, keyId, reason };
    }));
    return { source: props.operations, address: self.address, candidates };
  }, "The account keys could not be read.");
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [threshold, setThreshold] = useState(2);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  const candidates = data?.source === props.operations && data.address === self.address ? data.candidates : [];
  const members = candidates.flatMap(({ wallet, publicKey, keyId, reason }) =>
    publicKey && keyId && !reason && picked.includes(wallet.id)
      ? [{ id: wallet.id, name: wallet.name, address: wallet.address, publicKey, keyId }] : []);
  const need = Math.min(threshold, members.length);
  const stillHeld = () => {
    const peers = props.operations.peers();
    return members.every(member => peers.some(({ wallet }) => member.id === wallet.id && member.address === wallet.address
      && member.name === wallet.name && member.publicKey === wallet.publicKey));
  };
  return <RequestFlow {...props} title="Make this account multisig" form={{ picked: members.map(({ id, keyId }) => [id, keyId]), need, understood, memo }} ready={!error && members.length >= 2 && members.length <= 5 && understood}
    make={() => multisigRequest(props.operations.platform, need, members, memo, stillHeld)}>
    <Note>Choose 2 to 5 wallets from this profile and decide how many must sign each transaction. You can only select keys held in this profile. If you lose access to too many keys to reach that number, the funds are permanently locked.</Note>
    {(!data || error) && <Loading error={error} />}
    <ul className="operation-assets">{candidates.map(({ wallet, reason }, index) => <li key={wallet.id}>
      <label className="operation-choice"><input type="checkbox" aria-label={`Member ${wallet.name}`} disabled={!!error || !!reason}
        aria-describedby={reason ? `${reasonId}-${index}` : undefined} checked={!reason && picked.includes(wallet.id)}
        onChange={event => setPicked(event.target.checked ? [...picked, wallet.id] : picked.filter(id => id !== wallet.id))} />
        <span><strong>{wallet.name}</strong> <code>{wallet.address}</code>{reason && <small id={`${reasonId}-${index}`}>{reason}</small>}</span></label>
    </li>)}</ul>
    <label className="field"><span>Signatures needed</span>
      <select value={need} disabled={!!error || !members.length} onChange={event => setThreshold(Number(event.target.value))}>
        {!members.length && <option value={0}>Choose members first</option>}
        {Array.from({ length: members.length }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count} of {members.length}</option>)}
      </select>
    </label>
    <Confirm checked={understood} onChange={setUnderstood}>I understand that with fewer than the needed keys the funds are lost</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
