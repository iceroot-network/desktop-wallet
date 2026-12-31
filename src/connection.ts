// The link to the chain, as the connection chip and the Connection page show it.
//
// `createConnection` is the live source. App.tsx reports each step of the SDK lifecycle
// (lifecycle.ts) to it: `connecting` when a profile opens or the holder retries, `connected` once
// `keepConnecting` connects, `failed` after each failed connect (untrusted when the node serves
// another chain than the pinned one, offline otherwise; a connect the wallet makes again by itself
// does not report `connecting`), `answered` with the height and sync flag of each read of
// `followWallets`, and `failed` with "reconnecting" on its errors, since the watch goes on. The
// chip and the page read it through `subscribe` and `getSnapshot`.
//
// Portable: no React, no Tauri. A browser wallet page or the mobile wallet reports the same steps
// from its own lifecycle.

export type ConnectionState = "live" | "syncing" | "sync-unknown" | "connecting" | "reconnecting" | "stalled" | "offline" | "untrusted-rpc";
export type ConnectionTone = "positive" | "progress" | "warning" | "neutral" | "danger";
export type ConnectionSnapshot = {
  readonly state: ConnectionState;
  /** The height of the node's last block, as last read; null until the node answers. */
  readonly blockHeight: number | null;
  /** The relay the profile connects through; null when no profile is open. */
  readonly relay: string | null;
  /** The chain identity the profile pinned on first contact; null until then. */
  readonly nethash: string | null;
  /** The last failure, as a sentence, and when it happened. It stays after the link recovers. */
  readonly lastError: { readonly text: string; readonly at: number } | null;
};
export type ConnectionCopy = { readonly label: string; readonly meaning: string; readonly action: string; readonly tone: ConnectionTone };

/** Where the wallet reads the state of its link to the chain. */
export type ConnectionSource = {
  subscribe: (listener: () => void) => () => void;
  /** Returns the same object until the state changes, as useSyncExternalStore requires. */
  getSnapshot: () => ConnectionSnapshot;
};

export const connectionStates: Readonly<Record<ConnectionState, ConnectionCopy>> = {
  live: { label: "Live", meaning: "Connected, new blocks arriving", action: "Balances and activity are up to date.", tone: "positive" },
  syncing: { label: "Syncing", meaning: "The node is still catching up.", action: "Balances and activity may be out of date.", tone: "warning" },
  "sync-unknown": { label: "Sync status unavailable", meaning: "The node did not report its sync status.", action: "Balances and activity may be out of date.", tone: "warning" },
  connecting: { label: "Connecting", meaning: "Connecting to the network", action: "Balances appear once the wallet connects.", tone: "progress" },
  reconnecting: { label: "Reconnecting", meaning: "Connection lost, retrying", action: "The wallet keeps retrying. If this lasts, check that the IceRoot node is running and your network connection is active.", tone: "warning" },
  stalled: { label: "Stalled", meaning: "Connected, but no new blocks", action: "Transfers you send now wait until new blocks arrive.", tone: "warning" },
  offline: { label: "Offline", meaning: "No connection", action: "Check that the IceRoot node is running and your network connection is active. The wallet reconnects automatically when it responds.", tone: "neutral" },
  "untrusted-rpc": { label: "Untrusted RPC", meaning: "The RPC endpoint isn’t trusted", action: "Don’t send or sign anything until the wallet uses a trusted endpoint.", tone: "danger" }
};

/** Status guide order: from a healthy link to an untrusted one. */
export const connectionOrder: readonly ConnectionState[] = ["live", "syncing", "sync-unknown", "connecting", "reconnecting", "stalled", "offline", "untrusted-rpc"];

/** The formatted block height, or null unless it is a safe non-negative integer. */
export function blockHeightText(snapshot: ConnectionSnapshot): string | null {
  const height = snapshot.blockHeight;
  return height !== null && Number.isSafeInteger(height) && height >= 0 ? height.toLocaleString("en") : null;
}

/** A failure state: what a failed connect or a failed read means for the link. */
export type FailedState = "offline" | "reconnecting" | "untrusted-rpc";

/** The live source, and the steps the lifecycle reports to it. */
export type ConnectionStore = ConnectionSource & {
  /** A profile opens, or the holder retries: connecting to `relay`. The last error stays. */
  connecting(relay: string, nethash: string | null): void;
  /**
   * The node serves the pinned chain `nethash` at `height`. Blocks are expected every
   * `blockTimeSeconds`; after three block times without a new one the link reads as stalled.
   */
  connected(nethash: string, height: bigint, blockTimeSeconds: number, synced: boolean | null): void;
  /** The wallets were read at `height`: the link works. `latest` is the last status the node reported, which can be newer. */
  answered(height: bigint, synced: boolean | null, latest?: { readonly height: bigint; readonly synced?: boolean | null }): void;
  /** The watch saw a new block. The wallets can be read later, so the shown height stays, but the stall timer starts again. */
  moved(height: bigint, synced: boolean | null): void;
  /** A change in sync status at the same height must not reset the stall timer. */
  syncChanged(height: bigint, synced: boolean | null): void;
  /** A failure: a connect that failed (offline, or untrusted when the node serves another chain), or a read that failed while the watch goes on (reconnecting). */
  failed(state: FailedState, text: string): void;
  /** No profile is open: nothing is known, and the last error is forgotten. */
  closed(): void;
};

/** How many block times without a new block make a link stalled. */
const STALL_BLOCKS = 3;

const closedSnapshot: ConnectionSnapshot = Object.freeze({ state: "offline", blockHeight: null, relay: null, nethash: null, lastError: null });

/**
 * A connection source the lifecycle keeps current. "Stalled" means only that no new block arrived
 * for three block times while the node still answers; the protocol's own stall, on missing
 * finality, is not read here.
 */
export function createConnection(now: () => number = Date.now): ConnectionStore {
  let snapshot = closedSnapshot;
  /** The newest block reported by the watch or a read, when it came, and the sync flag reported with it. */
  let tip = -1n;
  let movedAt = 0;
  let tipSynced: boolean | null = null;
  let stallAfterMs = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function publish(next: Partial<ConnectionSnapshot>) {
    snapshot = Object.freeze({ ...snapshot, ...next });
    for (const listener of listeners) listener();
  }
  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }
  /** Publish height and state together so an advancing, unsynced tip never flashes as live. */
  function settle(blockHeight: number | null, synced: boolean | null, nethash = snapshot.nethash) {
    stopTimer();
    const remaining = stallAfterMs - (now() - movedAt);
    const state = remaining <= 0 ? "stalled" : synced === true ? "live" : synced === false ? "syncing" : "sync-unknown";
    if (remaining > 0) timer = setTimeout(() => settle(blockHeight, synced, nethash), remaining);
    if (state !== snapshot.state || blockHeight !== snapshot.blockHeight || nethash !== snapshot.nethash) {
      publish({ state, blockHeight, nethash });
    }
  }
  function reported(height: bigint, synced: boolean | null) {
    if (height !== tip) movedAt = now();
    tip = height;
    tipSynced = synced;
  }
  /** Heights past 2^53 cannot be shown exactly; the page then shows none. */
  function heightOf(height: bigint): number | null {
    return height >= 0n && height <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(height) : null;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    connecting(relay, nethash) {
      stopTimer();
      publish({ state: "connecting", relay, nethash, blockHeight: null });
    },
    connected(nethash, height, blockTimeSeconds, synced) {
      stallAfterMs = STALL_BLOCKS * Math.max(1, blockTimeSeconds) * 1000;
      tip = height;
      movedAt = now();
      tipSynced = synced;
      settle(heightOf(height), synced, nethash);
    },
    answered(height, synced, latest) {
      if (snapshot.state === "connecting" || snapshot.state === "untrusted-rpc" || snapshot.state === "offline" || snapshot.relay === null) return;
      // A read can end after a newer block came. Without one, a lower height means that the node is further back.
      if (latest && latest.height > height) reported(latest.height, latest.synced ?? null);
      else reported(height, synced);
      settle(heightOf(height), tipSynced);
    },
    moved(height, synced) {
      if (snapshot.state !== "live" && snapshot.state !== "syncing" && snapshot.state !== "sync-unknown" && snapshot.state !== "stalled") return;
      reported(height, synced);
      settle(snapshot.blockHeight, tipSynced);
    },
    syncChanged(height, synced) {
      if (snapshot.state !== "live" && snapshot.state !== "syncing" && snapshot.state !== "sync-unknown") return;
      if (height !== tip) return;
      reported(height, synced);
      settle(snapshot.blockHeight, tipSynced);
    },
    failed(state, text) {
      stopTimer();
      publish({ state, lastError: { text, at: now() } });
    },
    closed() {
      stopTimer();
      if (snapshot !== closedSnapshot) { snapshot = closedSnapshot; for (const listener of listeners) listener(); }
    },
  };
}
