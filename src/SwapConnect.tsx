import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { subscribeLocks } from "./keys";
import { PqError, pqErrorText, walletUpdateHint } from "./pqKeys";
import { Confirm, Facts, Note, Section, type DataProps } from "./requestKit";
import { LOOK_ALIKE_CONFIRM, lookAlikeWarning, valueText } from "./shared/wallet-ops/assetText";
import { exactAmount } from "./shared/wallet-ops/pqOperations";
import { assertDeadline, SWAP_ORIGIN, SwapError, SwapSession, type SwapRequest } from "./swapProtocol";
import { loadReceipt, trackReceipt, type SwapReceipt } from "./swapReceipt";
import { safeText } from "./walletData";
import { prepareSwap, requireSwapNetwork, SwapRefusal, type SwapReview, type Trade } from "./swapTrade";

type Review = { request: SwapRequest; shown: SwapReview };
/** The coin is written tROOT on the Testnet, the only network Swap runs on. */
const TICKER = "tROOT";
/** The sentence for a side that reads like the coin; null when neither side does (or the request carries no trade). */
const lookAlikeOf = (trade: Trade | undefined) => (trade ? lookAlikeWarning([trade.send, trade.receive], TICKER) : null);
const sideText = (side: Trade["send"], amount: string) => valueText({ id: side.id, symbol: safeText(side.symbol) }, TICKER, exactAmount(BigInt(amount), side.decimals));

function TradeFacts({ trade }: { trade: Trade }) {
  const taking = trade.takerNonce !== undefined;
  const send = taking ? trade.want : trade.give;
  const receive = taking ? trade.give : trade.want;
  return <>
    <Facts label="Exchange details" rows={[
      { label: "Maker", value: trade.maker, mono: true },
      { label: "You send", value: sideText(trade.send, send.amount), note: `${send.amount} base units` },
      { label: "Send asset ID", value: send.asset, mono: true },
      { label: "You receive", value: sideText(trade.receive, receive.amount), note: `${receive.amount} base units` },
      { label: "Receive asset ID", value: receive.asset, mono: true },
      ...(lookAlikeOf(trade) === null ? [] : [{ label: "Check the asset", value: lookAlikeOf(trade)! }]),
      { label: "Network fee", value: `${exactAmount(BigInt(trade.fee), 18)} tROOT`, note: taking ? "Paid separately by you" : "Signing is free. The taker pays the fee." },
      { label: "Maker nonce", value: trade.makerNonce },
      ...(trade.takerNonce ? [{ label: "Your next nonce", value: trade.takerNonce }] : []),
      { label: "Expiry block", value: String(trade.expiryHeight), note: "First block that excludes the offer" },
      { label: "Last possible fill block", value: String(trade.expiryHeight - 1) },
      { label: "Offer ID", value: trade.id, mono: true },
      ...(trade.transactionId ? [{ label: "Transaction ID", value: trade.transactionId, mono: true }] : []),
    ]} />
    {taking
      ? <Note>Taking this offer submits one transaction. Both transfers settle together. Another taker can win even after you submit. Wait for finality before treating the trade as complete.</Note>
      : <><Note>Anyone with this offer can take it. No funds are reserved. Another transaction can invalidate all your offers at this nonce.</Note>
        <Note>Swap receives the signed offer. The host can read and use a reply, and a recipient can forward it. Removing it cannot revoke the signature. Copies may still be used before block {trade.expiryHeight}.</Note></>}
  </>;
}

function LastTake({ operations, receipt }: Pick<DataProps, "operations"> & { receipt: SwapReceipt }) {
  const [message, setMessage] = useState("Checking the latest take…");
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function poll() {
      const status = await trackReceipt(operations, receipt);
      if (!active) return;
      setMessage(status.message);
      if (!status.resolved) timer = window.setTimeout(() => void poll(), 7000);
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [operations, receipt]);
  return <Section title="Latest Testnet take">
    <p role="status">{message}</p>
    <Facts label="Saved receipt" rows={[
      { label: "Transaction ID", value: receipt.transactionId, mono: true },
      { label: "Offer ID", value: receipt.offerId, mono: true },
      { label: "Taker", value: receipt.taker, mono: true },
    ]} />
  </Section>;
}

const action = { connectSwap: "Connect", signSwapOffer: "Sign offer", takeSwapOffer: "Take offer" };

export function SwapConnect({ operations, onChanged, onExit }: DataProps) {
  const [session] = useState(() => new SwapSession());
  const [link, setLink] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [matches, setMatches] = useState(false);
  const [assetChecked, setAssetChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [receipt, setReceipt] = useState<SwapReceipt | null>(null);
  const epoch = useRef(0);
  const working = useRef(false);
  const heading = useRef<HTMLParagraphElement>(null);
  const account = operations.wallet().address;

  function disconnect() {
    session.disconnect();
    epoch.current++;
    working.current = false;
    setLink(""); setMatches(false); setAssetChecked(false); setReview(null); setBusy(false);
    setNotice("Disconnected. Start a new connection on Swap."); setProblem("");
  }

  useLayoutEffect(() => {
    const unsubscribe = subscribeLocks(() => { disconnect(); setReceipt(null); onExit(); });
    return () => { unsubscribe(); epoch.current++; session.disconnect(); };
  }, [session]);

  useEffect(() => {
    let active = true;
    void loadReceipt(operations).then(value => { if (active) setReceipt(value); }, () => {
      if (active) setProblem("The previous receipt could not be read. Check the wallet’s activity before taking an offer.");
    });
    return () => { active = false; };
  }, [operations]);

  useEffect(() => {
    if (!review) return;
    heading.current?.focus();
    const timer = window.setTimeout(() => {
      if (working.current) return; // The active decision checks expiry again before each action.
      session.cancel();
      setReview(null); setProblem("This request expired. Start another request on Swap.");
    }, Math.max(0, review.request.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [review, session]);

  function begin() {
    working.current = true;
    setBusy(true); setProblem(""); setNotice(""); setMatches(false); setAssetChecked(false);
    const id = epoch.current;
    const active = () => epoch.current === id;
    return {
      active,
      check: () => { if (!active()) throw new SwapRefusal("Swap closed."); },
      end: () => { if (active()) { setBusy(false); working.current = false; } },
    };
  }

  async function read() {
    if (!link || working.current || review) return;
    const job = begin();
    setLink("");
    try {
      requireSwapNetwork(operations);
      if (!operations.isUnlocked()) await operations.unlock(job.active);
      job.check();
      const request = await session.open(link, account);
      job.check();
      const prepared = await prepareSwap(operations, request, job.check);
      await prepared.dispose();
      job.check();
      assertDeadline(request);
      setReview({ request, shown: prepared.review });
    } catch (error) {
      if (job.active()) {
        session.cancel();
        const general = "Could not verify this Desktop link or its live terms. Check Testnet and the original tab, then request a new link.";
        setProblem(walletUpdateHint(error) ?? (error instanceof SwapRefusal || error instanceof SwapError ? error.message
          : error instanceof PqError ? pqErrorText(error, general, "tROOT") : general));
      }
    } finally { job.end(); }
  }

  async function decide(approve: boolean) {
    if (!review || working.current || (approve && (!matches || (lookAlikeOf(review.shown.trade) !== null && !assetChecked)))) return;
    const job = begin();
    const { request, shown } = review;
    let started = false;
    let refused = false;
    let why = "";
    try {
      if (!approve) {
        await session.deny(request);
        if (job.active()) setNotice("Request declined.");
        return;
      }
      const fresh = await prepareSwap(operations, request, job.check);
      try {
        job.check();
        if (JSON.stringify(shown) !== JSON.stringify(fresh.review)) throw new SwapRefusal("The account or terms changed. Request a fresh review.");
        const execute = fresh.execute;
        await session.approve(request, execute && (async assertCurrent => {
          started = true;
          const result = await execute(assertCurrent, saved => { if (job.active()) setReceipt(saved); }, reason => { if (reason) why = ` ${reason}`; });
          refused = "status" in result && result.status === "refused";
          if (refused && job.active()) setReceipt(null);
          return result;
        }));
      } finally { await fresh.dispose(); }
      if (!job.active()) return;
      setNotice(request.method === "connectSwap" ? "Connected. Compare the address on Swap with the wallet below."
        : request.method === "signSwapOffer" ? "Signed offer sent to Swap. Return to the original tab."
        : refused ? `The node refused this take.${why} You can review another offer on Swap.`
        : "Receipt sent to Swap. Check the latest take below for settlement.");
    } catch (error) {
      if (!job.active()) return;
      session.cancel();
      if (refused) {
        setProblem(`The node refused this take.${why} Swap did not confirm the reply. You can review another offer.`);
        return;
      }
      setProblem(started
        ? request.method === "takeSwapOffer"
          ? "The transaction may have been sent. Check your receipt and activity. Close the listing on Swap and do not submit again."
          : "Delivery could not be confirmed. A copy of the signed offer may already exist."
        : error instanceof SwapRefusal ? error.message
        : "The request was cancelled, expired or could not be verified. Start again on Swap.");
    } finally {
      if (job.active()) {
        setReview(null);
        if (started && request.method === "takeSwapOffer") onChanged();
      }
      job.end();
    }
  }

  return <div className="operation-asset-panels exchange-page">
    {review ? <Section title={`Review · ${action[review.request.method]}`}>
      <p className="flow-intro" tabIndex={-1} ref={heading}>Approve only a request you just started. Compare the eight digits on both screens.</p>
      <Facts label="Request details" rows={[
        { label: "Site", value: review.request.origin, mono: true },
        { label: "Match code", value: review.request.digest.slice(0, 8), mono: true },
        { label: "Network", value: "IceRoot Testnet · 17668" },
        { label: "Your account", value: review.shown.account, mono: true },
        { label: "Request expires", value: new Date(review.request.expiresAt).toLocaleTimeString() },
      ]} />
      {review.shown.trade ? <TradeFacts trade={review.shown.trade} />
        : <Note>Share this public address with the current Swap tab. You’ll review every offer and transaction separately. Connecting costs 0 tROOT.</Note>}
      <Confirm checked={matches} onChange={setMatches}>I started this request and the code matches.</Confirm>
      {lookAlikeOf(review.shown.trade) !== null && <Confirm checked={assetChecked} onChange={setAssetChecked}>{LOOK_ALIKE_CONFIRM}</Confirm>}
      <div className="flow-actions">
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => void decide(false)}>Decline</button>
        <button className="button button-primary" type="button" disabled={busy || !matches || (lookAlikeOf(review.shown.trade) !== null && !assetChecked)} onClick={() => void decide(true)}>{action[review.request.method]}</button>
      </div>
    </Section> : <Section title={session.connected ? "Connected to Swap" : "Connect to Swap"} onExit={onExit}>
      <div className="flow-form swap-form">
        <Note>On {SWAP_ORIGIN}, {session.connected ? "start an offer or take" : "choose Desktop"} and select Copy link. Keep both screens open. Leaving this screen or locking the wallet disconnects this session.</Note>
        <Facts label="Selected Testnet wallet" rows={[{ label: "Account", value: account, mono: true }]} />
        <label className="field"><span>Desktop link</span>
          <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={link} disabled={busy}
            placeholder="Paste the complete one-use link" onChange={event => setLink(event.target.value)}
            onPaste={event => {
              event.preventDefault();
              const pasted = event.clipboardData.getData("text");
              setLink(pasted.length <= 256 ? pasted : "");
              setProblem(pasted.length > 256 ? "Use the short Desktop link from Swap." : "");
            }} />
        </label>
        <Note>Never share this private link or enter your recovery words on Swap. Paste a new link here for each action.</Note>
        <div className="flow-actions">
          {session.connected && <button type="button" className="button button-secondary" onClick={disconnect} disabled={busy}>Disconnect</button>}
          <button className="button button-primary" type="button" disabled={!link || busy} onClick={() => void read()}>Review request</button>
        </div>
      </div>
    </Section>}
    {busy && <p role="status">Checking the request…</p>}
    {notice && <p role="status">{notice}</p>}
    {problem && <p className="flow-error" role="alert">{problem}</p>}
    {!review && receipt && <LastTake receipt={receipt} operations={operations} key={receipt.transactionId} />}
  </div>;
}
