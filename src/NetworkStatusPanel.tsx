import { useEffect, useState } from "react";
import { calendarTooltip, formatCalendarTime, type CalendarMode } from "./calendar";
import type { Network } from "./chainTypes";
import { errorText } from "./network";
import { heartwoodOf } from "./heartwoodNetwork";
import type { BlockSummary, IndexerStatus, RelayStatus } from "./heartwood";
import { safeText } from "./walletData";

/** A producer's address, shortened for a row. */
function shortAddress(address: string): string {
  return address.length > 20 ? `${address.slice(0, 10)}…${address.slice(-6)}` : address;
}

/** The finality of a block as the panel words it. */
export function finalityWord(finalized: boolean | null): string {
  return finalized === null ? "no finality" : finalized ? "final" : "not final yet";
}

/**
 * The connected network at a glance, for a network of the current API: its name, chain id, height,
 * the finalized height where the network enforces finality, the indexer's state and the newest
 * blocks. Read again on every new block (`height`). Shows nothing for the legacy devnet.
 */
export function NetworkStatusPanel({ net, height, calendar = "iso" }: { net: Network; height: bigint; calendar?: CalendarMode }) {
  const state = heartwoodOf(net);
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [indexer, setIndexer] = useState<IndexerStatus | null>(null);
  const [blocks, setBlocks] = useState<readonly BlockSummary[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!state) return;
    let cancelled = false;
    setError("");
    Promise.all([state.reader.status(), state.reader.indexerStatus(), state.reader.blocks(0, 8)]).then(
      ([relay, seen, page]) => { if (!cancelled) { setStatus(relay); setIndexer(seen); setBlocks(page.blocks); } },
      reason => { if (!cancelled) { setBlocks(null); setError(errorText(reason, "The network could not be read")); } },
    );
    return () => { cancelled = true; };
  }, [state, height]);
  if (!state) return null;
  const finalizedHeight = status ? status.finalizedHeight : state.status.finalizedHeight;
  return <section className="panel" aria-label="Network status">
    <div className="panel-head"><h2>Network</h2></div>
    <dl className="tx-facts">
      <div><dt>Name</dt><dd>{state.config.name}</dd></div>
      <div><dt>Chain id</dt><dd>{state.config.chainId}</dd></div>
      <div><dt>Height</dt><dd>{(status?.height ?? state.status.height).toLocaleString("en")}</dd></div>
      <div><dt>Finality</dt><dd>{finalizedHeight === null ? "Not enforced on this network" : `Final up to block ${finalizedHeight.toLocaleString("en")}`}</dd></div>
      <div><dt>Indexer</dt><dd>{indexer ? `${indexer.state.replace("_", " ")}, at block ${indexer.indexedHeight.toLocaleString("en")}${indexer.relayTipHeight !== null && indexer.relayTipHeight > indexer.indexedHeight ? `, ${indexer.relayTipHeight - indexer.indexedHeight} behind` : ""}` : "Reading…"}</dd></div>
    </dl>
    {error && <p role="alert">{error}</p>}
    {blocks && <>
      <h3>Latest blocks</h3>
      <ul className="block-list">
        {blocks.map(block => <li key={block.hash}>
          <strong>Block {block.height.toLocaleString("en")}</strong>
          <span> · {block.transactions} {block.transactions === 1 ? "transaction" : "transactions"} · by <code>{safeText(shortAddress(block.producer))}</code> · {finalityWord(block.finalized)}{Number.isFinite(block.timestampMs) && block.timestampMs > 0 ? <> · <time dateTime={new Date(block.timestampMs).toISOString()} title={calendarTooltip(block.timestampMs, calendar, "time")}>{formatCalendarTime(block.timestampMs, calendar)}</time></> : null}</span>
        </li>)}
      </ul>
    </>}
  </section>;
}
