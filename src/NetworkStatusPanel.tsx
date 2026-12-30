import { useEffect, useState } from "react";
import { calendarTooltip, formatCalendarTime, parseTimestamp, type CalendarMode } from "./calendar";
import type { Network } from "./chainTypes";
import { errorText } from "./network";
import { heartwoodOf, type HeartwoodState } from "./heartwoodNetwork";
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

type Results = {
  connection: HeartwoodState;
  height: bigint;
  status: RelayStatus | null;
  indexer: IndexerStatus | null;
  blocks: readonly BlockSummary[] | null;
  failed: { relay: string; indexer: string; blocks: string };
};

function sameChain(status: RelayStatus | IndexerStatus, state: HeartwoodState): boolean {
  return status.chainId === state.config.chainId && status.genesisHash === state.config.genesisHash;
}

/** Never extend a cutoff to a stale page or to the same height on another branch. */
function matchesRelay(rows: readonly BlockSummary[], status: RelayStatus, indexer: IndexerStatus): boolean {
  return status.synced === true && indexer.state === "following" && indexer.indexedHeight === status.height
    && rows[0]?.hash === status.hash && rows.every((row, index) => row.height === status.height - index)
    && new Set(rows.map(row => row.hash)).size === rows.length;
}

const UNAVAILABLE = "Finality unavailable";

/**
 * The connected network at a glance, for a network of the current API: its name, chain id, height,
 * the finalized height where the network enforces finality, the indexer's state and the newest
 * blocks. Read again on every new block (`height`). Shows nothing for the legacy devnet.
 */
export function NetworkStatusPanel({ net, height, calendar = "iso" }: { net: Network; height: bigint; calendar?: CalendarMode }) {
  const state = heartwoodOf(net);
  const [result, setResult] = useState<Results | null>(null);
  useEffect(() => {
    if (!state) return;
    let cancelled = false;
    const why = (outcome: PromiseSettledResult<unknown>) => outcome.status === "rejected" ? errorText(outcome.reason, "The network could not be read") : "";
    Promise.allSettled([state.reader.status(), state.reader.indexerStatus(), state.reader.blocks(0, 8)]).then(([relay, seen, page]) => {
      if (cancelled) return;
      setResult(previous => {
        // Keep the last readable sections only while this same connection is open.
        const prior = previous?.connection === state ? previous : null;
        return {
          connection: state, height,
          status: relay.status === "fulfilled" ? relay.value : prior?.status ?? null,
          indexer: seen.status === "fulfilled" ? seen.value : prior?.indexer ?? null,
          blocks: page.status === "fulfilled" ? page.value.blocks : prior?.blocks ?? null,
          failed: { relay: why(relay), indexer: why(seen), blocks: why(page) },
        };
      });
    });
    return () => { cancelled = true; };
  }, [state, height]);
  if (!state) return null;
  const read = result?.connection === state ? result : null;
  const { status, indexer, blocks, failed } = read ?? {
    status: null, indexer: null, blocks: null, failed: { relay: "", indexer: "", blocks: "" },
  };
  const latest = status ?? state.status;
  const finalizedHeight = latest.finalizedHeight;
  const reliable = sameChain(latest, state) && !failed.relay
    && (finalizedHeight === null ? state.status.finalizedHeight === null : finalizedHeight <= latest.height);
  // A newer request leaves the previous result intact until all three answers settle.
  // Do not borrow a label across a height rollback or an incomplete result.
  const updating = read !== null && read.height < height;
  const matching = reliable && (read?.height === height || updating) && status && indexer && blocks
    && !failed.indexer && !failed.blocks && sameChain(indexer, state) && matchesRelay(blocks, status, indexer);
  const label = (block: BlockSummary) => {
    if (block.finalized !== null) return finalityWord(block.finalized);
    if (!matching) return UNAVAILABLE;
    return finalityWord(finalizedHeight === null ? null : block.height <= finalizedHeight);
  };
  return <section className="panel" aria-label="Network status">
    <div className="panel-head"><h2>Network</h2></div>
    {updating && <p className="flow-note" role="status">Updating…</p>}
    <dl className="tx-facts">
      <div><dt>Name</dt><dd>{state.config.name}</dd></div>
      <div><dt>Chain id</dt><dd>{state.config.chainId}</dd></div>
      <div><dt>Height</dt><dd>{(status?.height ?? state.status.height).toLocaleString("en")}{failed.relay && " (last read; it could not be refreshed)"}</dd></div>
      <div><dt>Finality</dt><dd>{!reliable ? UNAVAILABLE : finalizedHeight === null ? "Not enforced on this network" : `Final up to block ${finalizedHeight.toLocaleString("en")}`}</dd></div>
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
            <span> · {block.transactions} {block.transactions === 1 ? "transaction" : "transactions"} · by <code>{safeText(shortAddress(block.producer))}</code> · {label(block)}
              {time && <> · <time dateTime={time.toISOString()} title={calendarTooltip(time, calendar, "time")}>{formatCalendarTime(time, calendar)}</time></>}
            </span>
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
