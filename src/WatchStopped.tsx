import { WATCH_AGAIN_TEXT, WATCH_STOPPED_HINT, WATCH_STOPPED_TEXT } from "./shared/wallet-ops/finalityWatch";

/** What a result screen shows when its watch of the sent transaction ended with the transaction not final. */
export function WatchStopped({ onAgain }: { onAgain: () => void }) {
  return <>
    <p className="flow-note" data-watch-stopped>{WATCH_STOPPED_TEXT} {WATCH_STOPPED_HINT}</p>
    <button type="button" className="button button-secondary" onClick={onAgain}>{WATCH_AGAIN_TEXT}</button>
  </>;
}
