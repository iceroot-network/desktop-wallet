import { useEffect, useState } from "react";
import { calendarTooltip, formatCalendarTime, parseTimestamp, type CalendarMode } from "./calendar";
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
  // Each section is read and kept on its own: a failed read leaves the last good data of the others (and of its own
  // section) on screen, and says which section could not be refreshed.
  const [failed, setFailed] = useState<{ readonly relay: string; readonly indexer: string; readonly blocks: string }>({ relay: "", indexer: "", blocks: "" });
  useEffect(() => {
    if (!state) return;
    let cancelled = false;
    const why = (outcome: PromiseSettledResult<unknown>) => outcome.status === "rejected" ? errorText(outcome.reason, "The network could not be read") : "";
    Promise.allSettled([state.reader.status(), state.reader.indexerStatus(), state.reader.blocks(0, 8)]).then(([relay, seen, page]) => {
      if (cancelled) return;
      if (relay.status === "fulfilled") setStatus(relay.value);
      if (seen.status === "fulfilled") setIndexer(seen.value);
      if (page.status === "fulfilled") setBlocks(page.value.blocks);
      setFailed({ relay: why(relay), indexer: why(seen), blocks: why(page) });
    });
    return () => { cancelled = true; };
  }, [state, height]);
  if (!state) return null;
  const finalizedHeight = status ? status.finalizedHeight : state.status.finalizedHeight;
  return <section className="panel" aria-label="Network status">
    <div className="panel-head"><h2>Network</h2></div>
    <dl className="tx-facts">
      <div><dt>Name</dt><dd>{state.config.name}</dd></div>
      <div><dt>Chain id</dt><dd>{state.config.chainId}</dd></div>
      <div><dt>Height</dt><dd>{(status?.height ?? state.status.height).toLocaleString("en")}{failed.relay && " (last read; it could not be refreshed)"}</dd></div>
      <div><dt>Finality</dt><dd>{finalizedHeight === null ? "Not enforced on this network" : `Final up to block ${finalizedHeight.toLocaleString("en")}`}</dd></div>
      <div><dt>Indexer</dt><dd>{indexer ? `${failed.indexer ? "Last read: " : ""}${indexer.state.replace("_", " ")}, at block ${indexer.indexedHeight.toLocaleString("en")}${indexer.relayTipHeight !== null && indexer.relayTipHeight > indexer.indexedHeight ? `, ${indexer.relayTipHeight - indexer.indexedHeight} behind` : ""}` : failed.indexer ? "Could not be read" : "Reading…"}</dd></div>
    </dl>
    {[failed.relay, failed.indexer, failed.blocks].filter((message, at, all) => message !== "" && all.indexOf(message) === at).map(message => <p role="alert" key={message}>{message}</p>)}
    {blocks && <>
      <h3>Latest blocks{failed.blocks && " (last read)"}</h3>
      <ul className="block-list">
        {blocks.map(block => {
          const time = block.timestampMs > 0 ? parseTimestamp(block.timestampMs) : null;
          return <li key={block.hash}>
            <strong>Block {block.height.toLocaleString("en")}</strong>
            <span> · {block.transactions} {block.transactions === 1 ? "transaction" : "transactions"} · by <code>{safeText(shortAddress(block.producer))}</code> · {finalityWord(block.finalized)}
              {time && <> · <time dateTime={time.toISOString()} title={calendarTooltip(time, calendar, "time")}>{formatCalendarTime(time, calendar)}</time></>}
            </span>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
