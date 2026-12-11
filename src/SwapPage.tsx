// Swaps. A maker writes an offer (give one asset, want another, until a block) and signs it into an offer file that
// they share with the taker; the offer is bound to the maker's confirmed nonce, so any transaction the maker sends
// first cancels it. A taker pastes an offer file, reads what it says, and signs the swap that takes it, which moves both
// sides in one step. The plugin builds, previews and signs both; this page checks every preview against the form.

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { subscribeLocks } from "./keys";
import { assetUnits, exactAmount } from "./shared/wallet-ops/pqOperations";
import { closeLink, openLink, previewChainProblem, readDraft, releaseDraft } from "./shared/wallet-ops/pqSend";
import type { PqLink, TrustedChain } from "./shared/wallet-ops/pqSend";
import { parseOfferSummary, ROOT_ASSET_ID, rootRef, swapTakerRequest, type AssetRef, type OfferSummary } from "./assetOps";
import { readAccountRecord, readAssetInfo } from "./chainReads";
import { pqCommand, pqErrorText } from "./pqKeys";
import { refuseOfferShort } from "./requestGuards";
import { AssetSelect, Facts, Field, Loading, Memo, Note, RequestFlow, Section, Unavailable, useHeldAssets, useRelease, type DataProps } from "./requestKit";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import { walletPlatform } from "./walletPlatform";
import "./wallet-flows.css";

type View = "home" | "make" | "take";

export function SwapPage(props: DataProps) {
  const [view, setView] = useState<View>("home");
  const { release } = useRelease(props.operations);
  const data = { ...props, onExit: () => setView("home") };
  if (release && !release.swaps) return <Unavailable title="Swap" what="swaps" onExit={props.onExit} />;
  if (view === "make") return <MakeOffer {...data} />;
  if (view === "take") return <TakeOffer {...data} />;
  return <Section title="Swap">
    <Note>A swap trades one asset for another between two accounts in one step: both sides move, or nothing does.</Note>
    <div className="flow-actions">
      <button className="button button-secondary" onClick={() => setView("make")}>Make an offer</button>
      <button className="button button-secondary" onClick={() => setView("take")}>Take an offer</button>
    </div>
  </Section>;
}

const OTHER = "other";
const isId = (text: string) => /^[0-9a-f]{64}$/.test(text);

type Review = {
  readonly draft: number; readonly link: PqLink; readonly id: string; readonly carry: boolean; readonly names: Record<string, AssetRef>;
  readonly terms: { give: { asset: string; amount: string }; want: { asset: string; amount: string }; expiryHeight: number; makerNonce: string };
};

function MakeOffer(props: DataProps) {
  const { operations } = props;
  const wallet = operations.wallet();
  const { assets, error } = useHeldAssets(props);
  const { release } = useRelease(operations);
  const [giveId, setGiveId] = useState(ROOT_ASSET_ID);
  const [giveAmount, setGiveAmount] = useState("");
  const [wantPick, setWantPick] = useState(OTHER);
  const [wantOther, setWantOther] = useState("");
  const [wantAmount, setWantAmount] = useState("");
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [file, setFile] = useState("");
  const [copied, setCopied] = useState("");
  const held = useRef<{ draft: number | null; link: number | null }>({ draft: null, link: null });

  async function dispose() {
    const { draft, link } = held.current;
    held.current = { draft: null, link: null };
    if (draft !== null) await releaseDraft(walletPlatform, draft);
    if (link !== null) await closeLink(walletPlatform, link);
  }
  // A lock wipes the keys and the drafts with them: the review goes, what was typed stays.
  useEffect(() => {
    const unsubscribe = subscribeLocks(() => { void dispose(); setReview(null); setBusy(false); });
    return () => { unsubscribe(); void dispose(); };
  }, []);

  const give = assets.find(item => item.id === giveId) ?? assets[0]!;
  const wantId = wantPick === OTHER ? wantOther.trim().toLowerCase() : wantPick;

  async function prepare() {
    setBusy(true); setProblem("");
    try {
      operations.requireIdentity();
      if (!operations.isUnlocked()) await operations.unlock(() => true);
      const pin = operations.pin();
      if (pin === null) throw new Error("This network's chain is not confirmed yet. Confirm the network first.");
      if (!isId(wantId)) throw new Error("Choose the asset you want, or enter its id (64 digits, 0 to 9 and a to f).");
      if (wantId === give.id) throw new Error("Give and want must be two different assets.");
      const want: AssetRef = wantId === ROOT_ASSET_ID ? rootRef(operations.ticker) : assets.find(item => item.id === wantId) ?? await operations.read(reader => readAssetInfo(reader, wantId));
      const giveUnits = assetUnits(giveAmount.trim(), give.decimals);
      const wantUnits = assetUnits(wantAmount.trim(), want.decimals);
      if (BigInt(giveUnits) === 0n || BigInt(wantUnits) === 0n) throw new Error("Both amounts must be more than zero.");
      if (!/^\d+$/.test(expiry.trim()) || Number(expiry) < 1) throw new Error("Enter the block the offer stays open until.");
      if (props.height !== undefined && BigInt(expiry.trim()) <= props.height) throw new Error("That block has passed already. Enter a block in the future.");
      // An offer of more than the account holds is refused here, before anything is drafted.
      await refuseOfferShort(query => operations.read(query), wallet.address, give, BigInt(giveUnits));
      const record = await operations.read(reader => readAccountRecord(reader, wallet.address));
      const terms = { give: { asset: give.id, amount: giveUnits }, want: { asset: want.id, amount: wantUnits }, expiryHeight: Number(expiry), makerNonce: record.nonce.toString() };
      await dispose();
      // The account's current record says which keys sign the offer (a rotated, second-key or multisig account is not signed by this wallet's own key alone).
      const key = await operations.signingKey(record);
      if (key === undefined) throw new Error("The wallet is locked. Review again to continue.");
      const link = await openLink(walletPlatform, operations.profileId);
      held.current.link = link.link;
      const made = await readDraft<{ kind: string; id: string; maker: string; give: { asset: string; amount: string }; want: { asset: string; amount: string }; expiryHeight: number; makerNonce: string } & TrustedChain>(
        walletPlatform, "id_draft_offer", { link: link.link, key, terms: JSON.stringify(terms) });
      held.current.draft = made.draft;
      const shown = made.preview;
      const why = previewChainProblem(shown, pin, link);
      if (why) throw new Error(`${why} Nothing was signed.`);
      if (shown.kind !== "offer" || shown.maker !== wallet.address || shown.give?.asset !== terms.give.asset || shown.give?.amount !== terms.give.amount
        || shown.want?.asset !== terms.want.asset || shown.want?.amount !== terms.want.amount || shown.expiryHeight !== terms.expiryHeight || shown.makerNonce !== terms.makerNonce
        || !/^[0-9a-f]{64}$/.test(shown.id)) throw new Error("The preview shows a different offer. Nothing was signed.");
      setReview({ draft: made.draft, link, terms, id: shown.id, carry: record.authentication.state === "none", names: { [give.id]: give, [want.id]: want } });
    } catch (reason) { await dispose(); setProblem(pqErrorText(reason, "The offer could not be prepared.")); } finally { setBusy(false); }
  }

  async function sign(current: Review) {
    setBusy(true); setProblem("");
    try {
      await walletPlatform.lockSettled();
      const made = await pqCommand<{ offer: string }>("id_offer_sign", { draft: current.draft, carryKey: current.carry });
      // The draft is spent. The file must read as the offer that was shown.
      held.current.draft = null;
      const read = parseOfferSummary(await pqCommand<string>("id_offer_read", { link: current.link.link, offerFile: made.offer }));
      if (read.id !== current.id || read.maker !== wallet.address || read.give.asset !== current.terms.give.asset || read.give.amount !== current.terms.give.amount
        || read.want.asset !== current.terms.want.asset || read.want.amount !== current.terms.want.amount || read.expiryHeight !== current.terms.expiryHeight || read.makerNonce !== current.terms.makerNonce) {
        throw new Error("The signed offer is not the one that was shown. Do not share it.");
      }
      setFile(made.offer);
      setReview(null);
      await dispose();
    } catch (reason) { await dispose(); setReview(null); setProblem(pqErrorText(reason, "The offer could not be signed.")); } finally { setBusy(false); }
  }

  if (file) {
    return <Section title="Offer signed">
      <div role="status"><h3>Share this offer with the taker</h3></div>
      <Note>Anyone who holds this file can take the offer until it expires. It stops working as soon as this account sends another transaction.</Note>
      <label className="field"><span>Offer file</span><textarea className="mono" readOnly rows={6} value={file} /></label>
      <div className="flow-actions">
        <button className="button button-secondary" type="button" onClick={() => { void navigator.clipboard.writeText(file).then(() => setCopied("Offer copied."), () => setCopied(copy.copyUnavailable)); }}><Copy size={16} /> Copy the offer</button>
        <button className="button button-primary" type="button" onClick={props.onExit}>{copy.done}</button>
      </div>
      {copied && <p role="status">{copied}</p>}
    </Section>;
  }

  if (review) {
    const side = (item: { asset: string; amount: string }) => { const asset = review.names[item.asset]!; return `${exactAmount(BigInt(item.amount), asset.decimals)} ${safe(asset.symbol)}`; };
    const cancel = () => { void dispose(); setReview(null); };
    return <Section title="Review the offer">
      <p className="flow-intro">{copy.reviewIntro}</p>
      <Facts label={copy.reviewLabel} rows={[
        { label: "Operation", value: "Offer a swap (signed, not sent)" },
        { label: "Maker", value: wallet.address, mono: true },
        { label: "You give", value: side(review.terms.give), note: `Asset id ${review.terms.give.asset}` },
        { label: "You want", value: side(review.terms.want), note: `Asset id ${review.terms.want.asset}` },
        { label: "Open until block", value: String(review.terms.expiryHeight) },
        { label: "Your account's nonce", value: review.terms.makerNonce, note: "The offer works only while this account sends nothing else." },
        { label: "Offer id", value: review.id, mono: true },
        { label: "Fee", value: "None: the taker pays the fee" },
      ]} />
      <Note>Signing writes the offer into a file you share. Nothing is sent to the network and you pay no fee.</Note>
      <div className="flow-actions">
        <button className="button button-secondary" type="button" disabled={busy} onClick={cancel}>{copy.edit}</button>
        <button className="button button-primary" type="button" disabled={busy} onClick={() => void sign(review)}>Sign the offer</button>
      </div>
      {problem && <p className="flow-error" role="alert">{problem}</p>}
    </Section>;
  }

  return <Section title="Make an offer" onExit={props.onExit}>
    <form className="flow-form" onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <Note>Say what you give and what you want. The offer is a file you share with the taker; nothing is sent to the network until somebody takes it.</Note>
      {error && <Loading error={error} />}
      <AssetSelect assets={assets} value={give.id} onChange={setGiveId} label="You give" />
      <Facts label="The asset you give" rows={[{ label: "Asset id", value: give.id, mono: true }]} />
      <Field label={`Amount you give in ${safe(give.symbol)}`} value={giveAmount} onChange={setGiveAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
      <label className="field"><span>You want</span>
        <select value={wantPick} onChange={event => setWantPick(event.target.value)}>
          <option value={OTHER}>Another asset (enter its id)</option>
          {assets.filter(item => item.id !== give.id).map(item => <option key={item.id} value={item.id}>{safe(item.symbol)}{item.id === ROOT_ASSET_ID ? "" : ` · ${item.id.slice(0, 8)}…`}</option>)}
        </select>
      </label>
      {wantPick === OTHER && <Field label="Asset id you want" value={wantOther} onChange={setWantOther} mono maxLength={64} />}
      <Field label="Amount you want" value={wantAmount} onChange={setWantAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
      <Field label="Offer stays open until block" value={expiry} onChange={setExpiry} inputMode="numeric" maxLength={10} />
      <Note>{props.height !== undefined ? `Current block: ${props.height.toLocaleString("en")}. ` : ""}{release ? `A block takes ${release.blockTime} seconds.` : ""} The offer is bound to this account's current transaction number. If this account sends anything else first, the offer stops working.</Note>
      {problem && <p className="flow-error" role="alert">{problem}</p>}
      <button className="button button-primary" type="submit" disabled={busy || giveAmount.trim() === "" || wantAmount.trim() === "" || expiry.trim() === "" || (wantPick === OTHER && wantOther.trim() === "")}>{busy ? "Working…" : "Review the offer"}</button>
    </form>
  </Section>;
}

type Taken = { readonly file: string; readonly offer: OfferSummary; readonly names: Record<string, AssetRef> };

function TakeOffer(props: DataProps) {
  const [text, setText] = useState("");
  const [taken, setTaken] = useState<Taken | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function read() {
    setBusy(true); setProblem("");
    try {
      props.operations.requireIdentity();
      const file = text.trim();
      const link = await openLink(walletPlatform, props.operations.profileId);
      let offer: OfferSummary;
      try { offer = parseOfferSummary(await pqCommand<string>("id_offer_read", { link: link.link, offerFile: file })); } finally { await closeLink(walletPlatform, link.link); }
      const names: Record<string, AssetRef> = { [ROOT_ASSET_ID]: rootRef(props.operations.ticker) };
      for (const id of [offer.give.asset, offer.want.asset]) if (!names[id]) names[id] = await props.operations.read(reader => readAssetInfo(reader, id));
      setTaken({ file, offer, names });
    } catch (reason) { setProblem(pqErrorText(reason, "This offer could not be read.")); } finally { setBusy(false); }
  }

  if (taken) return <TakeReview {...props} onExit={() => setTaken(null)} taken={taken} />;
  return <Section title="Take an offer" onExit={props.onExit}>
    <form className="flow-form" onSubmit={event => { event.preventDefault(); void read(); }}>
      <Note>Paste the offer file the maker gave you. You see what it says before you sign anything.</Note>
      <label className="field"><span>Offer file</span><textarea className="mono" rows={6} value={text} onChange={event => setText(event.target.value)} autoCapitalize="none" spellCheck={false} /></label>
      {problem && <p className="flow-error" role="alert">{problem}</p>}
      <button className="button button-primary" type="submit" disabled={busy || text.trim() === ""}>{busy ? "Reading…" : "Read the offer"}</button>
    </form>
  </Section>;
}

function TakeReview({ taken, ...props }: DataProps & { taken: Taken }) {
  const [memo, setMemo] = useState("");
  const { offer, names } = taken;
  const open = props.height === undefined || props.height + 1n < BigInt(offer.expiryHeight);
  const mine = offer.maker === props.operations.wallet().address;
  const line = (side: { asset: string; amount: string }) => { const asset = names[side.asset]!; return `${exactAmount(BigInt(side.amount), asset.decimals)} ${safe(asset.symbol)}`; };
  return <RequestFlow {...props} title="Take the offer" form={{ id: offer.id, memo }} ready={open && !mine}
    make={() => swapTakerRequest(props.operations.platform, taken.file, offer, names, memo, props.operations.ticker)}>
    <Facts label="The offer" rows={[
      { label: "Maker", value: offer.maker, mono: true },
      { label: "You get", value: line(offer.give), note: `Asset id ${offer.give.asset}` },
      { label: "You pay", value: line(offer.want), note: `Asset id ${offer.want.asset}` },
      { label: "Open until block", value: String(offer.expiryHeight) },
      { label: "Offer id", value: offer.id, mono: true },
    ]} />
    {mine && <p className="flow-error" role="alert">This is your own offer. You cannot take it.</p>}
    {!open && <p className="flow-error" role="alert">This offer has expired.</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
