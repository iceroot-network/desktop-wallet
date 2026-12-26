// What an account can do with native assets besides sending them: burn some, take some out of the network (the
// destination is written in the memo), make a new asset, and manage the assets whose authority it holds or is offered
// (the document pointer, the authority offer, accept, withdraw, give up). Every transaction goes through the wallet's
// own review and signing (RequestFlow); no validator function is here.

import { useEffect, useId, useState } from "react";
import { X } from "lucide-react";
import { errorText } from "./network";
import { assetCreateRequest, assetDecimals, assetExitRequest, assetMetadataRequest, assetNameProblem, assetSymbolProblem, authorityRequest, burnAssetRequest, DISTRIBUTION_MAX, metadataProblem, METADATA_UNCHANGED, metadataUnchangedProblem, recipientAmount, type AssetRef, type AuthorityAction } from "./assetOps";
import { readAssetInfo, readAuthorityAssetsFrom, readCreatedAssetsFrom, type AssetInfo, type AssetListPage, type AuthorityRoleFilter } from "./chainReads";
import { Facts, Field, Loading, Memo, RecipientField, RequestFlow, Section, useChain, useListReader, type DataProps, type HeldAsset } from "./requestKit";
import { useRecipientNames } from "./recipientNames";
import { RecipientImport } from "./RecipientImport";
import { filled } from "./recipientList";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import type { HeartwoodReader } from "./shared/wallet-ops/heartwood";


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

export function CreateAsset({ onManageAsset, ...props }: DataProps & { onManageAsset?: (id: string) => void }) {
  const [form, setForm] = useState({ name: "", symbol: "", decimals: "6", supply: "", metadataUri: "", metadataHash: "" });
  const [rows, setRows] = useState<{ recipient: string; amount: string }[]>([]);
  const names = useRecipientNames(rows, props.operations.resolveName, props.operations.addressCheck, { ignoreBlankRows: true });
  const [memo, setMemo] = useState("");
  const set = (change: Partial<typeof form>) => setForm(before => ({ ...before, ...change }));
  const nameProblem = assetNameProblem(form.name);
  const symbolProblem = assetSymbolProblem(form.symbol);
  const metaProblem = metadataProblem(form.metadataUri, form.metadataHash);
  const decimals = assetDecimals(form.decimals);
  const amountProblems = rows.map((row, index) => row.amount.trim() && Number.isInteger(decimals)
    ? recipientAmount(row.amount, decimals, index).problem : null);
  const validRows = !names.rows.some(row => row.problem) && !amountProblems.some(Boolean);
  return <RequestFlow {...props} title="Create an asset" form={{ form, rows, memo }} ready={!nameProblem && !symbolProblem && form.supply.trim() !== "" && !metaProblem && validRows}
    recipients={names} make={distribution => assetCreateRequest(props.operations.platform, { ...form, distribution }, memo, props.operations.addressCheck)}
    sentAction={onManageAsset ? sent => {
      const createdId = sent.after?.find(row => row.label === "New asset id")?.value;
      return createdId && ASSET_ID.test(createdId)
        ? <button type="button" className="button button-secondary" onClick={() => onManageAsset(createdId)}>Manage asset authority</button>
        : null;
    } : undefined}>
    <p className="flow-note">A native asset has a fixed supply. You hold its authority and can change its document or hand the authority on. The supply cannot increase.</p>
    <Field label="Asset name" value={form.name} onChange={name => set({ name })} problem={form.name ? nameProblem : null} />
    <Field label="Symbol" value={form.symbol} onChange={symbol => set({ symbol })} problem={form.symbol ? symbolProblem : null} />
    <Field label="Decimals" value={form.decimals} onChange={decimals => set({ decimals })} maxLength={2} inputMode="numeric" />
    <Field label="Whole supply" value={form.supply} onChange={supply => set({ supply })} maxLength={60} inputMode="decimal" placeholder="0" />
    <h3>Initial distribution (optional)</h3>
    <p className="flow-note">Up to {DISTRIBUTION_MAX} initial recipients ({rows.length} of {DISTRIBUTION_MAX}).</p>
    <RecipientImport rows={rows} limit={DISTRIBUTION_MAX} decimals={decimals}
      resolve={props.operations.resolveName} check={props.operations.addressCheck}
      onAdd={incoming => setRows(before => [...before.filter(filled), ...incoming])} />
    {rows.map((row, index) => <fieldset className="operation-recipient" key={index}>
      <legend>Recipient {index + 1}</legend>
      <RecipientField label={`Recipient ${index + 1} address`} names={names} index={index} value={row.recipient} onChange={recipient => setRows(before => before.map((item, at) => at === index ? { ...item, recipient } : item))} />
      <Field label={`Amount for recipient ${index + 1}`} value={row.amount} problem={amountProblems[index]} onChange={amount => setRows(before => before.map((item, at) => at === index ? { ...item, amount } : item))} maxLength={60} inputMode="decimal" />
      <button type="button" className="button button-secondary" onClick={() => setRows(before => before.filter((_, at) => at !== index))}><X size={16} /> Remove recipient {index + 1}</button>
    </fieldset>)}
    {rows.length < DISTRIBUTION_MAX
      ? <button type="button" className="button button-secondary" onClick={() => setRows(before => before.length < DISTRIBUTION_MAX ? [...before, { recipient: "", amount: "" }] : before)}>Add recipient</button>
      : <p className="flow-note" role="status">Maximum of {DISTRIBUTION_MAX} initial recipients reached.</p>}
    <p className="flow-note">Each listed recipient receives their amount at issuance. Your wallet receives the remainder plus any amount you assign to its own address.</p>
    <h3>Document (optional)</h3>
    <Field label="Document address" value={form.metadataUri} onChange={metadataUri => set({ metadataUri })} placeholder="https://example.org/asset.json" />
    <Field label="Document content hash" value={form.metadataHash} onChange={metadataHash => set({ metadataHash })} mono maxLength={64} />
    {metaProblem && <p className="flow-error" role="alert">{metaProblem}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}

function usePagedAssets(
  props: Pick<DataProps, "operations">,
  deps: readonly unknown[],
  load: (reader: HeartwoodReader, from: number) => Promise<AssetListPage | { readonly supported: false }>,
  failure: string,
) {
  const lists = useListReader(props.operations);
  const first = useChain(lists, deps, reader => load(reader, 0), failure);
  const [more, setMore] = useState<AssetListPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => { setMore(null); setProblem(""); }, [first.data]);
  const unsupported = first.data !== null && "supported" in first.data && first.data.supported === false;
  const page0 = first.data && !unsupported ? (first.data as AssetListPage) : null;
  const assets = page0 ? [...page0.assets, ...(more?.assets ?? [])] : null;
  const next = more ? more.next : page0?.next ?? null;
  const total = more ? more.total : page0?.total ?? 0;
  const showMore = async () => {
    if (next === null || busy) return;
    setBusy(true); setProblem("");
    try {
      const page = await lists.read(reader => load(reader, next));
      if ("supported" in page && page.supported === false) return;
      const slice = page as AssetListPage;
      setMore(before => ({ assets: [...(before?.assets ?? []), ...slice.assets], next: slice.next, total: slice.total }));
    } catch (reason) { setProblem(errorText(reason, failure)); } finally { setBusy(false); }
  };
  return { assets, unsupported, error: first.error, next, total, busy, problem, showMore };
}

function AssetAuthorityList({
  prefix, assets, next, total, busy, problem, showMore, moreLabel, onOpen,
}: {
  prefix: string;
  assets: readonly AssetInfo[];
  next: number | null;
  total: number;
  busy: boolean;
  problem: string;
  showMore: () => Promise<void>;
  moreLabel: string;
  onOpen: (id: string) => void;
}) {
  return <>
    <ul className="operation-assets">{assets.map(asset => <li key={asset.id}>
      <div><strong>{safe(asset.symbol)} · {safe(asset.name)}</strong><code id={`${prefix}-${asset.id}`}>{asset.id}</code></div>
      <button className="button button-secondary" aria-label={`Manage ${asset.symbol}`} aria-describedby={`${prefix}-${asset.id}`} onClick={() => onOpen(asset.id)}>Manage</button>
    </li>)}</ul>
    {next !== null && <>
      <p className="flow-note" role="status">Showing {assets.length} of {total}.</p>
      <button type="button" className="button button-secondary" disabled={busy} onClick={() => { void showMore(); }}>{busy ? "Reading…" : moreLabel}</button>
      {problem && <p className="flow-error" role="alert">{problem}</p>}
    </>}
  </>;
}

export function MyAssets({ onOpen, onExit, ...props }: DataProps & { onOpen: (id: string) => void }) {
  const listId = useId();
  const address = props.operations.wallet().address;
  const deps = [address, props.height, props.revision];
  const created = usePagedAssets(props, deps, (reader, from) => readCreatedAssetsFrom(reader, address, from), "The issuance history for this wallet could not be read.");
  const loadAuthority = (role: AuthorityRoleFilter) => (reader: HeartwoodReader, from: number) => readAuthorityAssetsFrom(reader, address, role, from);
  const held = usePagedAssets(props, deps, loadAuthority("holder"), "Held asset authorities could not be read.");
  const pending = usePagedAssets(props, deps, loadAuthority("pending"), "Pending asset authority offers could not be read.");
  const [id, setId] = useState("");
  const typed = id.trim().toLowerCase();
  const authorityUnsupported = held.unsupported || pending.unsupported;
  return <Section title="Issuance history & authority" onExit={onExit}>
    <p className="flow-note">Open any asset by its id to accept an authority offered to you, or to manage one you hold.</p>
    <Field label="Asset id" value={id} onChange={setId} mono maxLength={64} />
    <button className="button button-secondary" disabled={!ASSET_ID.test(typed)} onClick={() => onOpen(typed)}>Open</button>
    {authorityUnsupported ? <>
      <h3>Held and pending authorities</h3>
      <p className="flow-note">This network node does not yet list authorities held by or offered to an account. Open a held or pending asset authority by its id above, from an Activity entry, from an asset receipt, or from Asset holdings.</p>
    </> : <>
      <h3>Pending authority offers</h3>
      {!pending.assets && <Loading error={pending.error} />}
      {pending.assets?.length === 0 && <p>No pending authority offers for this wallet.</p>}
      {pending.assets && pending.assets.length > 0 && <AssetAuthorityList prefix={`${listId}-pending`} assets={pending.assets} next={pending.next} total={pending.total} busy={pending.busy} problem={pending.problem} showMore={pending.showMore} moreLabel="Show more pending authorities" onOpen={onOpen} />}
      <h3>Authorities held</h3>
      {!held.assets && <Loading error={held.error} />}
      {held.assets?.length === 0 && <p>This wallet holds no discovered asset authorities.</p>}
      {held.assets && held.assets.length > 0 && <AssetAuthorityList prefix={`${listId}-held`} assets={held.assets} next={held.next} total={held.total} busy={held.busy} problem={held.problem} showMore={held.showMore} moreLabel="Show more held authorities" onOpen={onOpen} />}
    </>}
    <h3>Issuance history</h3>
    <p className="flow-note">This is the issuance history of assets created by this wallet, including assets whose authority it has since handed on. An asset created by another issuer is not listed here: open it by its id above or from Activity.</p>
    {!created.assets && <Loading error={created.error} />}
    {created.assets?.length === 0 && <p>This wallet has not made an asset.</p>}
    {created.assets && created.assets.length > 0 && <AssetAuthorityList prefix={`${listId}-created`} assets={created.assets} next={created.next} total={created.total} busy={created.busy} problem={created.problem} showMore={created.showMore} moreLabel="Show more issued assets" onOpen={onOpen} />}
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
  // The form starts with the document the asset has: that is not a mistake, so the sentence about it waits for an edit.
  const [edited, setEdited] = useState(false);
  const problem = remove ? null : metadataProblem(uri, hash) ?? metadataUnchangedProblem(info.metadata, uri, hash);
  const unchanged = !remove && info.metadata !== null && problem === METADATA_UNCHANGED;
  return <RequestFlow {...props} title={`Document of ${safe(info.symbol)}`} form={{ uri, hash, remove, memo }} ready={remove ? info.metadata !== null : uri.trim() !== "" && !problem}
    make={() => assetMetadataRequest(props.operations.platform, ref(info), uri, hash, remove, memo)}>
    <Facts label="The asset" rows={[{ label: "Asset id", value: info.id, mono: true }]} />
    <label className="operation-choice"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} /><span>Remove the document pointer</span></label>
    {!remove && <>
      <Field label="Document address" value={uri} onChange={value => { setEdited(true); setUri(value); }} placeholder="https://example.org/asset.json" />
      <Field label="Document content hash" value={hash} onChange={value => { setEdited(true); setHash(value); }} mono maxLength={64} />
      {problem && !(unchanged && !edited) && <p className="flow-error" role="alert">{problem}</p>}
      {unchanged && !edited && <p className="flow-note">Enter a new address or hash.</p>}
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
  const names = useRecipientNames(action === "propose" ? [{ recipient: holder, amount: "" }] : [], props.operations.resolveName, props.operations.addressCheck);
  return <RequestFlow {...props} title={`${AUTHORITY_TITLES[action]}: ${safe(info.symbol)}`} form={{ action, holder, memo }} ready={action !== "propose" || holder.trim() !== ""}
    recipients={names} make={entries => authorityRequest(props.operations.platform, action, ref(info), entries[0]?.recipient ?? "", memo, props.operations.addressCheck)}>
    <Facts label="The asset" rows={[{ label: "Asset id", value: info.id, mono: true }]} />
    {action === "propose" && <>
      <p className="flow-note">The other account takes the authority only by accepting it. Until then you keep it.</p>
      <RecipientField label="New holder address" value={holder} onChange={setHolder} names={names} />
    </>}
    {action === "renounce" && <p className="flow-note">This cannot be undone. Nobody will ever be able to change the document of this asset again.</p>}
    {action === "accept" && <p className="flow-note">You become the holder of the asset authority.</p>}
    {action === "cancel" && <p className="flow-note">The pending offer is withdrawn. You keep the authority.</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
