// Swaps. A maker writes an offer (give one asset, want another, until a block) and signs it into an offer file that
// they share with the taker; the offer is bound to the maker's confirmed nonce, so any transaction the maker sends
// first cancels it. A taker pastes an offer file, reads what it says, and signs the swap that takes it, which moves both
// sides in one step. The plugin builds, previews and signs both; this page checks every preview against the form.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Copy, FilePenLine, FileSearch, Link2 } from "lucide-react";
import { SwapConnect } from "./SwapConnect";
import { ChainError, TIMED_OUT_TEXT } from "./heartwood";
import { errorText } from "./network";
import { subscribeLocks } from "./keys";
import { useOnLock } from "./onLock";
import { assetUnits, exactAmount } from "./shared/wallet-ops/pqOperations";
import { LOOK_ALIKE_CONFIRM, lookAlikeWarning, valueText } from "./shared/wallet-ops/assetText";
import { closeLink, openLink, previewChainProblem, readDraft, releaseDraft } from "./shared/wallet-ops/pqSend";
import type { PqLink, TrustedChain } from "./shared/wallet-ops/pqSend";
import { OFFER_EXPIRED, OFFER_UNVERIFIED, offerExpiryProblem, parseOfferSummary, ROOT_ASSET_ID, rootRef, swapTakerRequest, type AssetRef, type OfferSummary } from "./assetOps";
import { readAccountRecord, readAssetInfo, requireNoPending } from "./chainReads";
import { pqErrorText, walletUpdateHint } from "./pqKeys";
import { PreSignRefusal, refuseOfferShort } from "./requestGuards";
import { AssetSelect, Confirm, Facts, Field, Loading, Memo, Note, RequestFlow, Section, Unavailable, useAssetChoice, useHeldAssets, useRelease, useWholePaste, type DataProps } from "./requestKit";
import { walletCopy as copy, safe } from "./shared/wallet-ops/copy";
import { operationMessage } from "./walletData";
import "./wallet-flows.css";
import "./lock-swap.css";

type View = "connect" | "home" | "make" | "take";

export function SwapPage(props: DataProps) {
  const [view, setView] = useState<View>("home");
  const { release } = useRelease(props.operations, props.height);
  const data = { ...props, onExit: () => setView("home") };
  if (release && !release.swaps) return <Unavailable title="Swap" what="swaps" onExit={props.onExit} />;
  if (view === "connect" || view === "make") {
    const { operations } = props;
    const wallet = operations.wallet();
    const key = JSON.stringify([operations.profileId, wallet.id, wallet.address, operations.pin()]);
    return view === "connect" ? <SwapConnect key={key} {...data} /> : <MakeOffer key={key} {...data} />;
  }
  if (view === "take") return <TakeOffer {...data} />;
  return <div className="operation-asset-panels exchange-page">
    <Section title="How would you like to swap?">
      <div className="exchange-options">
        {props.operations.ticker === "tROOT" && <button type="button" className="exchange-choice swap-connect" aria-labelledby="connect-choice" aria-describedby="connect-help" onClick={() => setView("connect")}>
          <span className="exchange-icon"><Link2 aria-hidden="true" /></span>
          <strong id="connect-choice">Connect to Swap</strong>
          <span id="connect-help">Paste a Desktop link from swap.iceroot.com. Review each Testnet request here.</span>
          <ArrowRight aria-hidden="true" />
        </button>}
        <button type="button" className="exchange-choice" aria-labelledby="make-choice" aria-describedby="make-help" onClick={() => setView("make")}>
          <span className="exchange-icon"><FilePenLine aria-hidden="true" /></span>
          <strong id="make-choice">Make an offer</strong>
          <span id="make-help">Choose what to give, what you’d like in return and when your offer expires.</span>
          <ArrowRight aria-hidden="true" />
        </button>
        <button type="button" className="exchange-choice" aria-labelledby="take-choice" aria-describedby="take-help" onClick={() => setView("take")}>
          <span className="exchange-icon"><FileSearch aria-hidden="true" /></span>
          <strong id="take-choice">Take an offer</strong>
          <span id="take-help">Already have an offer? Paste the file contents to check the terms before you sign.</span>
          <ArrowRight aria-hidden="true" />
        </button>
      </div>
    </Section>
    <Section title="How a swap works">
      <ol className="swap-steps">
        <li>
          <strong>Sign the offer</strong>
          The maker signs an offer file. No assets move and there’s no fee yet.
        </li>
        <li>
          <strong>Share the file</strong>
          Anyone with the file can accept until it expires or the maker sends another transaction.
        </li>
        <li>
          <strong>Exchange both assets</strong>
          The taker reviews, signs and pays the network fee. Both assets move together or neither moves.
        </li>
      </ol>
    </Section>
  </div>;
}

const OTHER = "other";
const isId = (text: string) => /^[0-9a-f]{64}$/.test(text);

type Review = {
  readonly makerHeight: number;
  readonly authentication: string;
  readonly draft: number; readonly link: PqLink; readonly id: string; readonly carry: boolean; readonly names: Record<string, AssetRef>;
  readonly terms: { give: { asset: string; amount: string }; want: { asset: string; amount: string }; expiryHeight: number; makerNonce: string };
};

type OfferAttempt = { draft: number | null; link: number | null };

function MakeOffer(props: DataProps) {
  const { operations } = props;
  const wallet = operations.wallet();
  const { assets, asset: give, selectAsset, error } = useHeldAssets(props);
  const { release } = useRelease(operations, props.height);
  const [giveAmount, setGiveAmount] = useState("");
  const wanted = useAssetChoice(assets.filter(item => item.id !== give.id));
  const wantPick = wanted.picked?.id ?? OTHER;
  const [wantOther, setWantOther] = useState("");
  const wantField = useWholePaste(wantOther, setWantOther, 64);
  const [wantAmount, setWantAmount] = useState("");
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [file, setFile] = useState("");
  const askNow = useOnLock(file ? "keep" : null);
  const [copied, setCopied] = useState("");
  const [lookAlikeSeen, setLookAlikeSeen] = useState(false);
  // An operation owns its handles until a lock, cancellation or navigation detaches it.
  const held = useRef<OfferAttempt | null>(null);
  const pageHeight = useRef(props.height);
  useLayoutEffect(() => { pageHeight.current = props.height; }, [props.height]);

  async function dispose() {
    if (!held.current) return;
    const { draft, link } = held.current;
    held.current = null;
    if (draft !== null) await releaseDraft(operations.platform, draft);
    if (link !== null) await closeLink(operations.platform, link);
  }
  // A lock wipes the keys and the drafts with them: the review goes, what was typed stays.
  useEffect(() => {
    const unsubscribe = subscribeLocks(() => {
      askNow(null);
      void dispose();
      setFile(""); setCopied(""); setReview(null); setBusy(false);
    });
    return () => { unsubscribe(); void dispose(); };
  }, []);

  // Invalidate a staged review as soon as the chain reaches the block before expiry.
  useEffect(() => {
    if (!review || busy || props.height === undefined) return;
    const why = offerExpiryProblem(String(review.terms.expiryHeight), props.height);
    if (why) {
      void dispose();
      setReview(null);
      setProblem(why);
    }
  }, [review, busy, props.height]);

  const wantId = wantPick === OTHER ? wantOther.trim().toLowerCase() : wantPick;

  async function readLiveHeight(): Promise<bigint> {
    let status: { readonly height?: unknown } | null = null;
    const unknownHeight = "Could not verify the current block height. Please try again.";
    try { status = await operations.read(reader => reader.status()); }
    catch (reason) {
      if (reason instanceof ChainError) {
        if (reason.code === "rate-limited") throw new Error(errorText(reason, unknownHeight));
        if (reason.code === "unavailable" && reason.details["reason"] === "timeout") throw new Error(TIMED_OUT_TEXT);
      }
      throw new Error(unknownHeight);
    }
    if (!status || typeof status.height !== "number" || !Number.isSafeInteger(status.height) || status.height < 0) {
      throw new Error(unknownHeight);
    }
    const height = BigInt(status.height);
    return pageHeight.current !== undefined && pageHeight.current > height ? pageHeight.current : height;
  }

  async function prepare() {
    if (held.current) return;
    const attempt: OfferAttempt = { draft: null, link: null };
    held.current = attempt;
    const active = () => held.current === attempt;
    setBusy(true); setProblem("");
    try {
      operations.requireIdentity();
      if (!operations.isUnlocked()) await operations.unlock(active);
      if (!active()) return;
      const pin = operations.pin();
      if (pin === null) throw new Error("This network's chain is not confirmed yet. Confirm the network first.");
      if (!isId(wantId)) throw new Error("Choose the asset you want, or enter its id (64 digits, 0 to 9 and a to f).");
      if (wantId === give.id) throw new Error("Give and want must be two different assets.");
      const matches = assets.filter(item => item.id === wantId);
      const want = matches[0] ?? await operations.read(reader => readAssetInfo(reader, wantId));
      if (!active()) return;
      const picked = wanted.picked;
      if (matches.length > 1 || (picked && (want.symbol !== picked.symbol || want.decimals !== picked.decimals))) {
        throw new PreSignRefusal(copy.assetsError);
      }
      const giveUnits = assetUnits(giveAmount.trim(), give.decimals);
      const wantUnits = assetUnits(wantAmount.trim(), want.decimals);
      if (BigInt(giveUnits) === 0n || BigInt(wantUnits) === 0n) throw new Error("Both amounts must be more than zero.");
      const liveHeight = await readLiveHeight();
      if (!active()) return;
      const expiryProblem = offerExpiryProblem(expiry, liveHeight);
      if (expiryProblem) throw new Error(expiryProblem);
      // An offer of more than the account holds is refused here, before anything is drafted.
      await refuseOfferShort(query => operations.read(query), wallet.address, give, BigInt(giveUnits));
      if (!active()) return;
      const record = await operations.read(reader => readAccountRecord(reader, wallet.address));
      if (!active()) return;
      requireNoPending(record, "Make the offer");
      const freshHeight = BigInt(record.height) > liveHeight ? BigInt(record.height) : liveHeight;
      const freshExpiryProblem = offerExpiryProblem(expiry, freshHeight);
      if (freshExpiryProblem) throw new Error(freshExpiryProblem);
      const terms = { give: { asset: give.id, amount: giveUnits }, want: { asset: want.id, amount: wantUnits }, expiryHeight: Number(expiry), makerNonce: record.nonce.toString() };
      // The account's current record says which keys sign the offer (a rotated, second-key or multisig account is not signed by this wallet's own key alone).
      const key = await operations.signingKey(record);
      if (!active()) return;
      if (key === undefined) throw new Error("The wallet is locked. Review again to continue.");
      const link = await openLink(operations.platform, operations.profileId);
      if (!active()) return closeLink(operations.platform, link.link);
      attempt.link = link.link;
      const made = await readDraft<{ kind: string; id: string; maker: string; give: { asset: string; amount: string }; want: { asset: string; amount: string }; expiryHeight: number; makerNonce: string } & TrustedChain>(
        {
          command: (name, args, phase) => operations.platform.command(name, args, phase),
          lockSettled: async () => {
            await operations.platform.lockSettled();
            if (!active()) throw new Error("The wallet is locked. Review again to continue.");
          },
        }, "id_draft_offer", { link: link.link, key, terms: JSON.stringify(terms) });
      if (!active()) return releaseDraft(operations.platform, made.draft);
      attempt.draft = made.draft;
      const shown = made.preview;
      const why = previewChainProblem(shown, pin, link);
      if (why) throw new Error(`${why} Nothing was signed.`);
      if (shown.kind !== "offer" || shown.maker !== wallet.address || shown.give?.asset !== terms.give.asset || shown.give?.amount !== terms.give.amount
        || shown.want?.asset !== terms.want.asset || shown.want?.amount !== terms.want.amount || shown.expiryHeight !== terms.expiryHeight || shown.makerNonce !== terms.makerNonce
        || !/^[0-9a-f]{64}$/.test(shown.id)) throw new Error("The preview shows a different offer. Nothing was signed.");
      setLookAlikeSeen(false);
      setReview({ draft: made.draft, link, terms, id: shown.id, carry: record.authentication.state === "none",
        makerHeight: record.height, authentication: JSON.stringify(record.authentication), names: { [give.id]: give, [want.id]: want } });
      setBusy(false);
    } catch (reason) {
      if (!active()) return;
      setProblem(walletUpdateHint(reason) ?? pqErrorText(reason, "The offer could not be prepared."));
      setBusy(false);
      await dispose();
    }
  }

  async function sign(current: Review) {
    const attempt = held.current;
    if (!attempt || attempt.draft !== current.draft || attempt.link !== current.link.link || busy) return;
    const active = () => held.current === attempt;
    setBusy(true); setProblem("");
    try {
      await operations.platform.lockSettled();
      if (!active()) return;
      const { asset, amount } = current.terms.give;
      await refuseOfferShort(query => operations.read(query), wallet.address, current.names[asset]!, BigInt(amount));
      if (!active()) return;
      const maker = await operations.read(reader => readAccountRecord(reader, wallet.address)).catch(() => null);
      if (!active()) return;
      if (!maker) throw new Error(OFFER_UNVERIFIED);
      requireNoPending(maker, "Make the offer");
      if (maker.nonce.toString() !== current.terms.makerNonce || maker.height < current.makerHeight
          || JSON.stringify(maker.authentication) !== current.authentication) {
        throw new Error("The offer is out of date. Review it again.");
      }
      const liveHeight = await readLiveHeight();
      if (!active()) return;
      const tip = BigInt(maker.height) > liveHeight ? BigInt(maker.height) : liveHeight;
      const expiryProblem = offerExpiryProblem(String(current.terms.expiryHeight), tip);
      if (expiryProblem) throw new Error(expiryProblem);
      operations.requireIdentity();
      // A connection check must not discard an offer that the bridge is already signing.
      askNow("keep");
      const made = await operations.platform.command<{ offer: string }>("id_offer_sign", { draft: current.draft, carryKey: current.carry });
      if (!active()) return;
      // The draft is spent. The file must read as the offer that was shown.
      attempt.draft = null;
      const read = parseOfferSummary(await operations.platform.command<string>("id_offer_read", { link: current.link.link, offerFile: made.offer }));
      if (!active()) return;
      if (read.id !== current.id || read.maker !== wallet.address || read.give.asset !== current.terms.give.asset || read.give.amount !== current.terms.give.amount
        || read.want.asset !== current.terms.want.asset || read.want.amount !== current.terms.want.amount || read.expiryHeight !== current.terms.expiryHeight || read.makerNonce !== current.terms.makerNonce) {
        throw new Error("The signed offer is not the one that was shown. Do not share it.");
      }
      setFile(made.offer);
    } catch (reason) {
      if (active()) {
        askNow(null);
        setProblem(pqErrorText(reason, "The offer could not be signed."));
      }
    } finally {
      if (active()) {
        setReview(null);
        setBusy(false);
        await dispose();
      }
    }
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
    const ticker = operations.ticker;
    const side = (item: { asset: string; amount: string }) => { const asset = review.names[item.asset]!; return valueText(asset, ticker, exactAmount(BigInt(item.amount), asset.decimals)); };
    const lookAlike = lookAlikeWarning([review.names[review.terms.give.asset]!, review.names[review.terms.want.asset]!], ticker);
    const cancel = () => { void dispose(); setReview(null); };
    return <Section title="Review the offer" focusTitle>
      <p className="flow-intro">{copy.reviewIntro}</p>
      <Facts label={copy.reviewLabel} rows={[
        { label: "Operation", value: "Offer a swap (signed, not sent)" },
        { label: "Maker", value: wallet.address, mono: true },
        { label: "You give", value: side(review.terms.give), note: `Asset id ${review.terms.give.asset}` },
        { label: "You want", value: side(review.terms.want), note: `Asset id ${review.terms.want.asset}` },
        ...(lookAlike === null ? [] : [{ label: "Check the asset", value: lookAlike }]),
        { label: "Expiry block", value: String(review.terms.expiryHeight), note: "First block that excludes the offer" },
        { label: "Last possible fill block", value: String(review.terms.expiryHeight - 1) },
        { label: "Your account's nonce", value: review.terms.makerNonce, note: "The offer works only while this account sends nothing else." },
        { label: "Offer id", value: review.id, mono: true },
        { label: "Fee", value: "None: the taker pays the fee" },
      ]} />
      {lookAlike !== null && <Confirm checked={lookAlikeSeen} onChange={setLookAlikeSeen}>{LOOK_ALIKE_CONFIRM}</Confirm>}
      <Note>Signing writes the offer into a file you share. Nothing is sent to the network and you pay no fee.</Note>
      <div className="flow-actions">
        <button className="button button-secondary" type="button" disabled={busy} onClick={cancel}>{copy.edit}</button>
        <button className="button button-primary" type="button" disabled={busy || (lookAlike !== null && !lookAlikeSeen)} onClick={() => void sign(review)}>Sign the offer</button>
      </div>
      {problem && <p className="flow-error" role="alert">{operationMessage(problem, props.privateMode)}</p>}
    </Section>;
  }

  return <Section title="Make an offer" onExit={props.onExit}>
    <form className="flow-form swap-form" onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <Note>Set the terms, then sign a file to share. Nothing goes to the network until someone accepts your offer.</Note>
      {error && <Loading error={error} />}
      <fieldset className="flow-form transaction-fields" disabled={busy}>
        <div className="swap-terms">
          <div>
            <AssetSelect assets={assets} value={give.id} label="You give" onChange={id => {
              selectAsset(id);
              if (wantPick === id) { wanted.select(null); wantField.onChange(""); }
            }} />
            <Field label={`Amount you give in ${safe(give.symbol)}`} value={giveAmount} onChange={setGiveAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
            <Facts label="The asset you give" rows={[{ label: "Asset id", value: give.id, mono: true }]} />
          </div>
          <div>
            <label className="field"><span>You want</span>
              <select value={wantPick} onChange={event => wanted.select(event.target.value === OTHER ? null : event.target.value)}>
                <option value={OTHER}>Another asset (enter its id)</option>
                {wanted.options.map(item => <option key={item.id} value={item.id}>{safe(item.symbol)}{item.id === ROOT_ASSET_ID ? "" : ` · ${item.id.slice(0, 8)}…`}</option>)}
              </select>
            </label>
            <Field label="Amount you want" value={wantAmount} onChange={setWantAmount} maxLength={60} inputMode="decimal" placeholder="0.00" />
            {wantPick === OTHER
              ? <Field label="Asset id you want" {...wantField} mono />
              : <Facts label="The asset you want" rows={[{ label: "Asset id", value: wantPick, mono: true }]} />}
          </div>
        </div>
        <Field label="Expiry block" value={expiry} onChange={setExpiry} inputMode="numeric" maxLength={10} />
      </fieldset>
      <Note>The expiry block is the first block that excludes the offer; the last block a taker can fill it is one block earlier. {props.height !== undefined ? `Current block: ${props.height.toLocaleString("en")}. ` : "Current block height is unavailable until the network syncs. "}{release ? `A block takes ${release.blockTime} seconds. ` : ""}This offer uses your account’s current transaction number. Sending another transaction from this account cancels it.</Note>
      {problem && <p className="flow-error" role="alert">{operationMessage(problem, props.privateMode)}</p>}
      <button className="button button-primary" type="submit" disabled={busy || giveAmount.trim() === "" || wantAmount.trim() === "" || expiry.trim() === "" || (wantPick === OTHER && wantOther.trim() === "")}>{busy ? "Working…" : "Review the offer"}</button>
    </form>
  </Section>;
}

type Taken = { readonly file: string; readonly offer: OfferSummary; readonly names: Record<string, AssetRef>; readonly readHeight?: bigint };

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
      const link = await openLink(props.operations.platform, props.operations.profileId);
      let offer: OfferSummary;
      try { offer = parseOfferSummary(await props.operations.platform.command<string>("id_offer_read", { link: link.link, offerFile: file })); } finally { await closeLink(props.operations.platform, link.link); }
      const names: Record<string, AssetRef> = { [ROOT_ASSET_ID]: rootRef(props.operations.ticker) };
      for (const id of [offer.give.asset, offer.want.asset]) if (!names[id]) names[id] = await props.operations.read(reader => readAssetInfo(reader, id));
      let readHeight = props.height;
      try {
        const status = await props.operations.read(reader => reader.status());
        if (typeof status.height === "number" && Number.isSafeInteger(status.height) && status.height >= 0) readHeight = BigInt(status.height);
      } catch { /* fall back to props.height; TakeReview fails closed when unavailable */ }
      setTaken({ file, offer, names, readHeight });
    } catch (reason) { setProblem(pqErrorText(reason, "This offer could not be read.")); } finally { setBusy(false); }
  }

  if (taken) return <TakeReview {...props} onExit={() => setTaken(null)} taken={taken} />;
  return <Section title="Take an offer" onExit={props.onExit}>
    <form className="flow-form swap-form" onSubmit={event => { event.preventDefault(); void read(); }}>
      <Note>Paste the contents of the offer file. You’ll see both sides of the exchange before you sign anything.</Note>
      <label className="field"><span>Offer file</span><textarea className="mono" rows={6} value={text} onChange={event => setText(event.target.value)} autoCapitalize="none" spellCheck={false} /></label>
      {problem && <p className="flow-error" role="alert">{operationMessage(problem, props.privateMode)}</p>}
      <button className="button button-primary" type="submit" disabled={busy || text.trim() === ""}>{busy ? "Reading…" : "Read the offer"}</button>
    </form>
  </Section>;
}

function TakeReview({ taken, ...props }: DataProps & { taken: Taken }) {
  const [memo, setMemo] = useState("");
  const { offer, names } = taken;
  const knownHeight = props.height !== undefined && taken.readHeight !== undefined
    ? (props.height > taken.readHeight ? props.height : taken.readHeight)
    : (props.height ?? taken.readHeight);
  const expired = knownHeight !== undefined && knownHeight + 1n >= BigInt(offer.expiryHeight);
  // The review holds its original request while the page continues to receive new heights.
  const expiredOnPage = useRef(expired);
  useLayoutEffect(() => { expiredOnPage.current = expired; }, [expired]);
  const open = knownHeight !== undefined && !expired;
  const mine = offer.maker === props.operations.wallet().address;
  const line = (side: { asset: string; amount: string }) => { const asset = names[side.asset]!; return valueText(asset, props.operations.ticker, exactAmount(BigInt(side.amount), asset.decimals)); };
  const lookAlike = lookAlikeWarning([names[offer.give.asset]!, names[offer.want.asset]!], props.operations.ticker);
  return <RequestFlow {...props} title="Take the offer" form={{ id: offer.id, memo }} ready={open && !mine}
    make={() => swapTakerRequest(props.operations.platform, taken.file, offer, names, memo, props.operations.ticker, () => expiredOnPage.current)}>
    <Facts label="The offer" rows={[
      { label: "Maker", value: offer.maker, mono: true },
      { label: "You get", value: line(offer.give), note: `Asset id ${offer.give.asset}` },
      { label: "You pay", value: line(offer.want), note: `Asset id ${offer.want.asset}` },
      ...(lookAlike === null ? [] : [{ label: "Check the asset", value: lookAlike }]),
      { label: "Expiry block", value: String(offer.expiryHeight), note: `First block that excludes the offer; last possible fill block is ${offer.expiryHeight - 1}.` },
      { label: "Offer id", value: offer.id, mono: true },
    ]} />
    {mine && <p className="flow-error" role="alert">This is your own offer. You cannot take it.</p>}
    {knownHeight === undefined && <p className="flow-error" role="alert">The current block height is unavailable. Wait for the network to sync before taking an offer.</p>}
    {expired && <p className="flow-error" role="alert">{OFFER_EXPIRED}</p>}
    <Memo memo={memo} onChange={setMemo} />
  </RequestFlow>;
}
