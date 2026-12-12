// What an account can do with native assets besides sending them: burn some, take some out of the network (the
// destination is written in the memo), make a new asset, and manage the assets whose authority it holds or is offered
// (the document pointer, the authority offer, accept, withdraw, give up). Every transaction goes through the wallet's
// own review and signing (RequestFlow); no validator function is here.

import { useId, useState } from "react";
import { X } from "lucide-react";
import { assetCreateRequest, assetExitRequest, assetMetadataRequest, authorityRequest, burnAssetRequest, DISTRIBUTION_MAX, metadataProblem, type AssetRef, type AuthorityAction } from "./assetOps";
import { readAssetInfo, readCreatedAssets, type AssetInfo } from "./chainReads";
import { Facts, Field, Loading, Memo, RequestFlow, Section, useChain, type DataProps, type HeldAsset } from "./requestKit";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import { exactAmount } from "./shared/wallet-ops/pqOperations";


const ref = (asset: HeldAsset | AssetInfo): AssetRef => ({ id: asset.id, symbol: asset.symbol, decimals: asset.decimals });
const ASSET_ID = /^[0-9a-f]{64}$/;

export function BurnAsset({ asset, ...props }: DataProps & { asset: HeldAsset }) {
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const symbol = safe(asset.symbol);
  return <RequestFlow {...props} title={`Burn ${symbol}`} form={{ kind: "burn-asset", asset: asset.id, amount, memo }} ready={amount.trim() !== ""}
    make={() => burnAssetRequest(props.operations.platform, ref(asset), amount, memo)}>
    {!props.privateMode && <p className="flow-note">{copy.assetBalance(exactAmount(asset.balance ?? 0n, asset.decimals), symbol)}</p>}
    <p className="flow-note">Burning removes these units from the supply of {symbol} for good. The fee is paid in {props.operations.ticker}.</p>
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    <Field label={copy.amountIn(symbol)} value={amount} onChange={setAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

export function ExitAsset({ asset, ...props }: DataProps & { asset: HeldAsset }) {
  const [amount, setAmount] = useState("");
  const [destination, setDestination] = useState("");
  const symbol = safe(asset.symbol);
  return <RequestFlow {...props} title={`Take ${symbol} out of this network`} form={{ kind: "exit", asset: asset.id, amount, destination }} ready={amount.trim() !== "" && destination.trim() !== ""}
    make={() => assetExitRequest(props.operations.platform, ref(asset), amount, destination)}>
    {!props.privateMode && <p className="flow-note">{copy.assetBalance(exactAmount(asset.balance ?? 0n, asset.decimals), symbol)}</p>}
    <p className="flow-note">The units are taken from your balance here. The network does not check where they go: the destination you write is only recorded. A wrong destination loses the units.</p>
    <Facts label="The asset" rows={[{ label: "Asset id", value: asset.id, mono: true }]} />
    <Field label={copy.amountIn(symbol)} value={amount} onChange={setAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
    <label className="field"><span>Destination (required)</span><textarea rows={2} value={destination} onChange={event => setDestination(event.target.value)} /></label>
    <p className="flow-note">The destination is written as the memo of the transaction, so everybody can read it.</p>
  </RequestFlow>;
}

export function CreateAsset(props: DataProps) {
  const [form, setForm] = useState({ name: "", symbol: "", decimals: "6", supply: "", metadataUri: "", metadataHash: "" });
  const [rows, setRows] = useState<{ recipient: string; amount: string }[]>([]);
  const [memo, setMemo] = useState("");
  const set = (change: Partial<typeof form>) => setForm(before => ({ ...before, ...change }));
  const metaProblem = metadataProblem(form.metadataUri, form.metadataHash);
  return <RequestFlow {...props} title="Create an asset" form={{ form, rows, memo }} ready={form.name.trim() !== "" && form.symbol.trim() !== "" && form.supply.trim() !== "" && !metaProblem}
    make={() => assetCreateRequest(props.operations.platform, { ...form, distribution: rows }, memo, props.operations.addressCheck)}>
    <p className="flow-note">A native asset has a fixed supply. You hold its authority and can change its document or hand the authority on. The supply cannot increase.</p>
    <Field label="Asset name" value={form.name} onChange={name => set({ name })} maxLength={32} />
    <Field label="Symbol" value={form.symbol} onChange={symbol => set({ symbol })} maxLength={12} />
    <Field label="Decimals" value={form.decimals} onChange={decimals => set({ decimals })} maxLength={2} inputMode="numeric" />
    <Field label="Whole supply" value={form.supply} onChange={supply => set({ supply })} maxLength={60} inputMode="decimal" placeholder="0" />
    <h3>Initial distribution (optional)</h3>
    {rows.map((row, index) => <fieldset className="operation-recipient" key={index}>
      <legend>Recipient {index + 1}</legend>
      <Field label={`Recipient ${index + 1} address`} value={row.recipient} onChange={recipient => setRows(before => before.map((item, at) => at === index ? { ...item, recipient } : item))} mono />
      <Field label={`Amount for recipient ${index + 1}`} value={row.amount} onChange={amount => setRows(before => before.map((item, at) => at === index ? { ...item, amount } : item))} maxLength={60} inputMode="decimal" />
      <button type="button" className="button button-secondary" onClick={() => setRows(before => before.filter((_, at) => at !== index))}><X size={16} /> Remove recipient {index + 1}</button>
    </fieldset>)}
    {rows.length < DISTRIBUTION_MAX && <button type="button" className="button button-secondary" onClick={() => setRows(before => [...before, { recipient: "", amount: "" }])}>Add recipient</button>}
    <p className="flow-note">Each listed recipient receives their amount at issuance. Your wallet receives the remainder plus any amount you assign to its own address.</p>
    <h3>Document (optional)</h3>
    <Field label="Document address" value={form.metadataUri} onChange={metadataUri => set({ metadataUri })} placeholder="https://example.org/asset.json" />
    <Field label="Document content hash" value={form.metadataHash} onChange={metadataHash => set({ metadataHash })} mono maxLength={64} />
    {metaProblem && <p className="flow-error" role="alert">{metaProblem}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

export function MyAssets({ onOpen, onExit, ...props }: DataProps & { onOpen: (id: string) => void }) {
  const listId = useId();
  const address = props.operations.wallet().address;
  const { data, error } = useChain(props.operations, [address, props.height], reader => readCreatedAssets(reader, address), "The assets this wallet made could not be read.");
  const [id, setId] = useState("");
  const typed = id.trim().toLowerCase();
  return <Section title="Assets I manage" onExit={onExit}>
    <p className="flow-note">Open any asset by its id to accept an authority offered to you, or to change one you hold.</p>
    <Field label="Asset id" value={id} onChange={setId} mono maxLength={64} />
    <button className="button button-secondary" disabled={!ASSET_ID.test(typed)} onClick={() => onOpen(typed)}>Open</button>
    <h3>Made by this wallet</h3>
    <p className="flow-note">This is the history of what this wallet made, including assets whose authority it has since handed on. An asset whose authority was handed or offered to this wallet is not listed: open it by its id above.</p>
    {!data && <Loading error={error} />}
    {data?.length === 0 && <p>This wallet has not made an asset.</p>}
    {data && data.length > 0 && <ul className="operation-assets">{data.map(asset => <li key={asset.id}>
      <div><strong>{safe(asset.symbol)} · {safe(asset.name)}</strong><code id={`${listId}-${asset.id}`}>{asset.id}</code></div>
      <button className="button button-secondary" aria-label={`Manage ${asset.symbol}`} aria-describedby={`${listId}-${asset.id}`} onClick={() => onOpen(asset.id)}>Manage</button>
    </li>)}</ul>}
  </Section>;
}

type Manage = { kind: "home" } | { kind: "document" } | { kind: "authority"; action: AuthorityAction };

export function ManageAsset({ id, onExit, ...props }: DataProps & { id: string }) {
  const [step, setStep] = useState<Manage>({ kind: "home" });
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useChain(props.operations, [id, props.height, props.revision, refresh], reader => readAssetInfo(reader, id), "This asset could not be read.");
  if (!data) return <Section title="Asset" onExit={onExit}><Loading error={error} /></Section>;
  const done = () => { setStep({ kind: "home" }); setRefresh(value => value + 1); };
  if (step.kind === "document") return <DocumentFlow {...props} info={data} onExit={done} />;
  if (step.kind === "authority") return <AuthorityFlow {...props} info={data} action={step.action} onExit={done} />;
  const me = props.operations.wallet().address;
  const authority = data.authority;
  const holds = authority.kind === "held" && authority.holder === me;
  const pendingMe = authority.kind === "held" && authority.pending === me;
  return <Section title={`${safe(data.symbol)} · ${safe(data.name)}`} onExit={onExit}>
    <Facts label="The asset" rows={[
      { label: "Asset id", value: data.id, mono: true },
      { label: "Supply", value: `${exactAmount(data.supply, data.decimals)} ${data.symbol}`, note: `${data.decimals} decimals` },
      { label: "Authority", value: authority.kind === "held" ? authority.holder : authority.kind === "renounced" ? "Given up: nobody holds it" : "The protocol", mono: authority.kind === "held" },
      ...(authority.kind === "held" && authority.pending ? [{ label: "Offered to", value: authority.pending, mono: true }] : []),
      { label: "Document", value: data.metadata ? data.metadata.uri : "None", ...(data.metadata ? { note: `Content hash ${data.metadata.contentHash}` } : {}) },
    ]} />
    {holds && <div className="flow-actions">
      <button className="button button-secondary" onClick={() => setStep({ kind: "document" })}>Change the document</button>
      {authority.kind === "held" && !authority.pending && <button className="button button-secondary" onClick={() => setStep({ kind: "authority", action: "propose" })}>Offer the authority to another account</button>}
      {authority.kind === "held" && authority.pending && <button className="button button-secondary" onClick={() => setStep({ kind: "authority", action: "cancel" })}>Withdraw the authority offer</button>}
      <button className="button button-secondary" onClick={() => setStep({ kind: "authority", action: "renounce" })}>Give up the authority for good</button>
    </div>}
    {pendingMe && <div className="flow-actions"><button className="button button-primary" onClick={() => setStep({ kind: "authority", action: "accept" })}>Accept the authority</button></div>}
    {!holds && !pendingMe && <p className="flow-note">This wallet neither holds nor has been offered the authority of this asset.</p>}
  </Section>;
}

function DocumentFlow({ info, ...props }: DataProps & { info: AssetInfo }) {
  const [uri, setUri] = useState(info.metadata?.uri ?? "");
  const [hash, setHash] = useState(info.metadata?.contentHash ?? "");
  const [remove, setRemove] = useState(false);
  const [memo, setMemo] = useState("");
  const problem = remove ? null : metadataProblem(uri, hash);
  return <RequestFlow {...props} title={`Document of ${safe(info.symbol)}`} form={{ uri, hash, remove, memo }} ready={remove ? info.metadata !== null : uri.trim() !== "" && !problem}
    make={() => assetMetadataRequest(props.operations.platform, ref(info), uri, hash, remove, memo)}>
    <Facts label="The asset" rows={[{ label: "Asset id", value: info.id, mono: true }]} />
    <label className="operation-choice"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} /><span>Remove the document pointer</span></label>
    {!remove && <>
      <Field label="Document address" value={uri} onChange={setUri} placeholder="https://example.org/asset.json" />
      <Field label="Document content hash" value={hash} onChange={setHash} mono maxLength={64} />
      {problem && <p className="flow-error" role="alert">{problem}</p>}
    </>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

const AUTHORITY_TITLES: Record<AuthorityAction, string> = {
  propose: "Offer the authority", accept: "Accept the authority", cancel: "Withdraw the authority offer", renounce: "Give up the authority",
};

function AuthorityFlow({ info, action, ...props }: DataProps & { info: AssetInfo; action: AuthorityAction }) {
  const [holder, setHolder] = useState("");
  const [memo, setMemo] = useState("");
  return <RequestFlow {...props} title={`${AUTHORITY_TITLES[action]}: ${safe(info.symbol)}`} form={{ action, holder, memo }} ready={action !== "propose" || holder.trim() !== ""}
    make={() => authorityRequest(props.operations.platform, action, ref(info), holder, memo, props.operations.addressCheck)}>
    <Facts label="The asset" rows={[{ label: "Asset id", value: info.id, mono: true }]} />
    {action === "propose" && <>
      <p className="flow-note">The other account takes the authority only by accepting it. Until then you keep it.</p>
      <Field label="New holder address" value={holder} onChange={setHolder} mono />
    </>}
    {action === "renounce" && <p className="flow-note">This cannot be undone. Nobody will ever be able to change the document of this asset again.</p>}
    {action === "accept" && <p className="flow-note">You become the holder of the asset authority.</p>}
    {action === "cancel" && <p className="flow-note">The pending offer is withdrawn. You keep the authority.</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
