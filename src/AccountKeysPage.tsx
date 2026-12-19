// Account keys: how this account is signed, a second key, a replaced key, and a multisig account. A second key, a new key
// or a member is another wallet of this profile (its key is opened from the unlocked profile here). Every one of these
// changes who can move the funds, so each shows what it means, asks for an explicit confirmation, and goes through the
// wallet's own review and signing. The plugin makes the keys' proofs and the signer; this page never sees a key.

import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { ChevronRight, KeyRound, KeySquare, RefreshCw, ShieldCheck, ShieldAlert, Users, WalletMinimal, type LucideIcon } from "lucide-react";
import "./account-keys.css";
import { isAccountKey, keyRotateRequest, multisigRequest, secondKeyRequest } from "./assetOps";
import { readAccountRecord, type AccountRecord, type AuthState } from "./chainReads";
import { pqErrorText, pqKeyFor } from "./pqKeys";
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
  const [tick, setTick] = useState(0);
  const { data, error } = useChain(operations, [wallet.address, props.height, props.revision, tick], reader => readAccountRecord(reader, wallet.address), "The account could not be read.");
  const others = operations.peers().filter(item => item.wallet.id !== wallet.id);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState("");
  const state: AuthState | undefined = data?.authentication.state;
  const anyOpen = operations.peers().some(item => item.open);

  async function unlock(item: WalletReference) {
    setBusy(true);
    try { await operations.unlockPeer(item); setNotes(before => ({ ...before, [item.id]: "" })); }
    catch (reason) { setNotes(before => ({ ...before, [item.id]: pqErrorText(reason, "The wallet could not be unlocked.") })); }
    finally { setBusy(false); setTick(value => value + 1); }
  }
  async function useKeys() {
    setBusy(true); setSigning("");
    try {
      const made = await operations.makeSigner();
      setSigning(`This account now signs with ${made.members.length === 1 ? "one key" : `${made.members.length} keys`} until the wallet locks.`);
    } catch (reason) { setSigning(pqErrorText(reason, "The keys held do not sign this account. Unlock the wallets that hold them.")); } finally { setBusy(false); }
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
        <p>For a second or replacement key, create an empty wallet under <strong>Wallets</strong> just for that key. Never use its address to receive.</p>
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

/** The other wallets whose key is open, to choose one. */
function useChoice(props: DataProps) {
  const [chosen, setChosen] = useState("");
  const open = props.operations.peers().filter(item => item.open && item.wallet.id !== props.operations.wallet().id).map(item => item.wallet);
  return { open, wallet: open.find(item => item.id === chosen), chosen, setChosen };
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
  const { open, wallet, chosen, setChosen } = useChoice(props);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title="Add a second key" form={{ chosen, understood, memo }} ready={!!wallet && understood}
    make={() => { const key = wallet && pqKeyFor(wallet.id); if (!wallet || !key) throw new Error("Unlock the wallet that holds the second key."); return secondKeyRequest(props.operations.platform, key.handle, wallet, memo); }}>
    <Note>Starting with the next block, every transaction needs both this wallet’s key and the second key. If you lose either key, no one can move the funds.</Note>
    <WalletChoice label="Wallet that holds the second key" open={open} chosen={chosen} onChoose={setChosen} />
    <Confirm checked={understood} onChange={setUnderstood}>I understand that losing either key locks the funds for good</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function RotateFlow({ target, ...props }: DataProps & { target: "account" | "second" }) {
  const { open, wallet, chosen, setChosen } = useChoice(props);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title={target === "account" ? "Replace the account key" : "Replace the second key"} form={{ target, chosen, understood, memo }} ready={!!wallet && understood}
    make={() => { const key = wallet && pqKeyFor(wallet.id); if (!wallet || !key) throw new Error("Unlock the wallet that holds the new key."); return keyRotateRequest(props.operations.platform, target, key.handle, wallet, memo); }}>
    <Note>Your address stays the same. The old key stops working as soon as the change takes effect. Starting with the next block, you need the new key to sign. If you lose it, no one can move the funds.</Note>
    <WalletChoice label="Wallet that holds the new key" open={open} chosen={chosen} onChoose={setChosen} />
    <Confirm checked={understood} onChange={setUnderstood}>I understand that the old key stops working and the new key must be kept</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function MultisigFlow(props: DataProps) {
  const self = props.operations.wallet();
  const { data, error } = useChain(props.operations, [self.address, props.height, props.revision], async reader => {
    const account = await readAccountRecord(reader, self.address);
    const { state, keyId, secondKeyId } = account.authentication;
    if (((state === "key" || state === "key_and_second") && !keyId) || (state === "key_and_second" && !secondKeyId)) {
      throw new Error("The network did not return the full signing requirements.");
    }
    const wallets = props.operations.peers().map(item => item.wallet).filter(item => item.publicKey !== undefined);
    return Promise.all(wallets.map(async wallet => {
      const id = keyId || secondKeyId ? await invoke<string>("account_key_id", { publicKey: wallet.publicKey }).catch(() => null) : undefined;
      const reason = id === null ? "This wallet’s key could not be checked."
        : isAccountKey(account, wallet.address, id) ? "This is already a key of this account." : "";
      return { wallet, reason };
    }));
  }, "The account keys could not be read.");
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [threshold, setThreshold] = useState(2);
  const [understood, setUnderstood] = useState(false);
  const [memo, setMemo] = useState("");
  const candidates = error ? [] : data ?? [];
  const members = candidates.filter(({ wallet, reason }) => !reason && picked.includes(wallet.id)).map(item => item.wallet);
  const need = Math.min(threshold, members.length);
  return <RequestFlow {...props} title="Make this account multisig" form={{ picked: members.map(item => item.id), need, understood, memo }} ready={members.length >= 2 && members.length <= 5 && understood}
    make={() => multisigRequest(props.operations.platform, need, members.map(item => ({ name: item.name, address: item.address, publicKey: item.publicKey! })), memo)}>
    <Note>Choose 2 to 5 wallets from this profile and decide how many must sign each transaction. You can only select keys held in this profile. If you lose access to too many keys to reach that number, the funds are permanently locked.</Note>
    {(!data || error) && <Loading error={error} />}
    <ul className="operation-assets">{candidates.map(({ wallet, reason }) => <li key={wallet.id}>
      <label className="operation-choice"><input type="checkbox" aria-label={`Member ${wallet.name}`} disabled={!!reason} checked={!reason && picked.includes(wallet.id)}
        onChange={event => setPicked(event.target.checked ? [...picked, wallet.id] : picked.filter(id => id !== wallet.id))} />
        <span><strong>{wallet.name}</strong> <code>{wallet.address}</code>{reason && <small>{reason}</small>}</span></label>
    </li>)}</ul>
    <label className="field"><span>Signatures needed</span>
      <select value={need} disabled={!members.length} onChange={event => setThreshold(Number(event.target.value))}>
        {!members.length && <option value={0}>Choose members first</option>}
        {Array.from({ length: members.length }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count} of {members.length}</option>)}
      </select>
    </label>
    <Confirm checked={understood} onChange={setUnderstood}>I understand that with fewer than the needed keys the funds are lost</Confirm>
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
