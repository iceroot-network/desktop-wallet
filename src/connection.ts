export type ConnectionState = "live" | "connecting" | "reconnecting" | "stalled" | "offline" | "untrusted-rpc" | "demo";
export type ConnectionTone = "positive" | "progress" | "warning" | "neutral" | "danger" | "demo";
export type ConnectionSnapshot = { readonly state: ConnectionState; readonly blockHeight: number | null };
export type ConnectionCopy = { readonly label: string; readonly meaning: string; readonly action: string; readonly tone: ConnectionTone };

/** Where the wallet reads the state of its link to the chain. */
export type ConnectionSource = {
  subscribe: (listener: () => void) => () => void;
  /** Returns the same object until the state changes, as useSyncExternalStore requires. */
  getSnapshot: () => ConnectionSnapshot;
};

export const connectionStates: Readonly<Record<ConnectionState, ConnectionCopy>> = {
  live: { label: "Live", meaning: "Connected, new blocks arriving", action: "Balances and activity are up to date.", tone: "positive" },
  connecting: { label: "Connecting", meaning: "Connecting to the network", action: "Balances may be out of date until the wallet connects.", tone: "progress" },
  reconnecting: { label: "Reconnecting", meaning: "Connection lost, retrying", action: "The wallet keeps retrying. If this lasts, check your internet connection.", tone: "warning" },
  stalled: { label: "Stalled", meaning: "Connected, but no new blocks", action: "Transfers you send now wait until new blocks arrive.", tone: "warning" },
  offline: { label: "Offline", meaning: "No connection", action: "Check your internet connection. Balances may be out of date.", tone: "neutral" },
  "untrusted-rpc": { label: "Untrusted RPC", meaning: "The RPC endpoint isn’t trusted", action: "Don’t send or sign anything until the wallet uses a trusted endpoint.", tone: "danger" },
  demo: { label: "Demo · not connected", meaning: "Sample data, not connected to a node", action: "Balances and activity are samples. Nothing here reaches a network.", tone: "demo" }
};

/** Status guide order: from a healthy link to demo mode. */
export const connectionOrder: readonly ConnectionState[] = ["live", "connecting", "reconnecting", "stalled", "offline", "untrusted-rpc", "demo"];

function fixedSource(snapshot: ConnectionSnapshot): ConnectionSource {
  const frozen = Object.freeze(snapshot);
  return { subscribe: () => () => {}, getSnapshot: () => frozen };
}

/** This build has no network client, so a profile's link is always offline and has no block height. */
export const previewConnection = fixedSource({ state: "offline", blockHeight: null });

/** Demo mode talks to no node, so its state never changes and it has no block height. */
export const demoConnection = fixedSource({ state: "demo", blockHeight: null });

/** The formatted block height, or null unless it is a safe non-negative integer. */
export function blockHeightText(snapshot: ConnectionSnapshot): string | null {
  const height = snapshot.blockHeight;
  return height !== null && Number.isSafeInteger(height) && height >= 0 ? height.toLocaleString("en") : null;
}
