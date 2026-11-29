// The network picker's rules, without React: the three choices (Mainnet, Testnet, Custom), how a
// host:port is read and checked, how the indexer address follows from the relay's, and the
// warnings a connection earns. A development network is named "devnet..." by its configuration.
//
// Desktop only where it matters: `src-tauri/src/lib.rs` checks the same shapes again
// (`validate_node_base`), and `config.test.ts` keeps the two in step.
//
// Porting: the browser wallet and the mobile wallet read the same endpoints and apply the same
// checks; only where the setting is stored differs.

/** The relay port and the indexer port of a development network that nobody configured otherwise. */
export const DEFAULT_DEVNET_RELAY_PORT = 27669;

/**
 * The endpoints of the preset networks. Mainnet has none until launch. The testnet entry is a
 * placeholder, empty until the public test network exists; a preset without endpoints is shown but
 * cannot be chosen. An endpoint is `host:port` of the node's relay API; the indexer is `relay + 1`
 * unless the entry names one.
 */
export const PRESET_ENDPOINTS: Readonly<Record<"mainnet" | "testnet", { readonly relay: string; readonly indexer?: string } | null>> = {
  mainnet: null,
  testnet: null,
};

/** A node API address as it is stored and sent: scheme, host, port and the `/api` base path. */
export type NodeBase = string;

export type EndpointCheck =
  | { readonly ok: true; readonly base: NodeBase; readonly host: string; readonly port: number; readonly secure: boolean }
  | { readonly ok: false; readonly reason: string };

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/;
const IPV6 = /^\[[0-9a-f:]{2,45}\]$/;

/**
 * Reads what the holder typed for a node: `host:port`, optionally with `http://` or `https://` in
 * front (plain http is the default). The host is a name, an IPv4 address or a bracketed IPv6
 * address; the port is required. Anything else, a path, a query, credentials or a space included,
 * is refused with a sentence.
 */
export function checkEndpoint(text: string): EndpointCheck {
  const typed = text.trim().toLowerCase();
  if (typed === "") return { ok: false, reason: "Enter the node's address as host:port, for example 127.0.0.1:27669." };
  let secure = false;
  let rest = typed;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(typed);
  if (scheme) {
    if (scheme[1] !== "http" && scheme[1] !== "https") return { ok: false, reason: "Only http and https addresses are accepted." };
    secure = scheme[1] === "https";
    rest = typed.slice(scheme[0].length);
  }
  if (/[\s\\@?#]/.test(rest)) return { ok: false, reason: "The address is host:port only, with no spaces, credentials or query." };
  if (rest.endsWith("/api")) rest = rest.slice(0, -4);
  if (rest.endsWith("/")) rest = rest.slice(0, -1);
  if (rest.includes("/")) return { ok: false, reason: "The address is host:port only, with no path." };
  const split = rest.startsWith("[") ? /^(\[[^\]]*\]):(\d+)$/.exec(rest) : /^([^:]*):(\d+)$/.exec(rest);
  if (!split) return { ok: false, reason: "Enter the node's address as host:port, for example 127.0.0.1:27669." };
  const host = split[1]!;
  const port = Number(split[2]);
  if (!(IPV4.test(host) || IPV6.test(host) || (HOSTNAME.test(host) && !/^[0-9.]+$/.test(host)))) return { ok: false, reason: "The host is not a valid name or IP address." };
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, reason: "The port must be from 1 to 65535." };
  return { ok: true, base: `${secure ? "https" : "http"}://${host}:${port}/api`, host, port, secure };
}

/** Whether `base` has the exact shape `checkEndpoint` produces. Used on stored and received values. */
export function validNodeBase(base: unknown): base is NodeBase {
  if (typeof base !== "string") return false;
  const check = checkEndpoint(base);
  return check.ok && check.base === base;
}

/** The indexer's address for a relay's: the same host, the next port (`docs/spec/config.md`). */
export function indexerFor(relay: NodeBase): NodeBase | null {
  const check = checkEndpoint(relay);
  if (!check.ok || check.port >= 65_535) return null;
  return `${check.secure ? "https" : "http"}://${check.host}:${check.port + 1}/api`;
}

/** The host of a node address, for the checks that depend on where it is. */
export function hostOf(base: NodeBase): string {
  const check = checkEndpoint(base);
  return check.ok ? check.host : "";
}

/** Whether `host` is this machine: `localhost`, any 127.x.x.x address or `::1`. */
export function isLoopback(host: string): boolean {
  return host === "localhost" || /^127\.[0-9.]+$/.test(host) || host === "[::1]";
}

/** The network setting a picker choice leads to, as the profile stores it. */
export type PickedNetwork =
  | { readonly kind: "testnet" | "custom"; readonly relay: NodeBase; readonly indexer?: NodeBase }
  /** The legacy devnet of the older route set, offered only by a build with classical signing. */
  | { readonly kind: "devnet"; readonly relay: NodeBase; readonly indexer?: undefined };

/** What the picker lists, in order. */
export type NetworkChoice = {
  readonly id: "mainnet" | "testnet" | "custom" | "legacy";
  readonly name: string;
  readonly detail: string;
  /** False for a choice the holder cannot make now. */
  readonly available: boolean;
};

export function networkChoices(endpoints: typeof PRESET_ENDPOINTS = PRESET_ENDPOINTS, options: { readonly legacy?: boolean } = {}): readonly NetworkChoice[] {
  return [
    { id: "mainnet", name: "Mainnet", detail: "Not live yet", available: false },
    { id: "testnet", name: "Testnet", detail: endpoints.testnet ? "Public test network" : "Not available yet", available: endpoints.testnet !== null },
    { id: "custom", name: "Custom", detail: "Enter the address of a node, host:port", available: true },
    ...(options.legacy ? [{ id: "legacy", name: "Legacy devnet", detail: "Classical signing, for development builds only", available: true } as const] : []),
  ];
}

/**
 * The setting for a Custom choice: the relay typed, and the indexer typed or derived. Throws a
 * sentence when either address is not acceptable.
 */
export function customNetwork(relayText: string, indexerText = ""): Extract<PickedNetwork, { kind: "testnet" | "custom" }> {
  const relay = checkEndpoint(relayText);
  if (!relay.ok) throw new Error(relay.reason);
  if (indexerText.trim() === "") {
    if (indexerFor(relay.base) === null) throw new Error("Enter the indexer address: the relay uses the last port.");
    return { kind: "custom", relay: relay.base };
  }
  const indexer = checkEndpoint(indexerText);
  if (!indexer.ok) throw new Error(`Indexer address: ${indexer.reason}`);
  return { kind: "custom", relay: relay.base, indexer: indexer.base };
}

/** The setting of the Testnet choice, or null while its endpoints are not configured. */
export function testnetNetwork(endpoints: typeof PRESET_ENDPOINTS = PRESET_ENDPOINTS): Extract<PickedNetwork, { kind: "testnet" | "custom" }> | null {
  const entry = endpoints.testnet;
  if (!entry) return null;
  return { ...customNetwork(entry.relay, entry.indexer ?? ""), kind: "testnet" };
}

/** The indexer address a setting reads from: its own, or the relay's neighbour. */
export function indexerOf(setting: { readonly relay: NodeBase; readonly indexer?: NodeBase }): NodeBase | null {
  return setting.indexer ?? indexerFor(setting.relay);
}

/** Whether a network name belongs to a development network (the configuration names it `devnet...`). */
export function isDevelopmentName(name: string): boolean {
  return name.startsWith("devnet");
}

/** A line shown with the connection, and how serious it is. */
export type ConnectionNote = { readonly level: "info" | "warning"; readonly text: string };

/**
 * What the wallet says about a connection before the holder confirms it, and on every page: a
 * development network is labelled, a testnet carries its banner, and a non-local address over
 * plain http is flagged as not encrypted.
 */
export function connectionNotes(setting: { readonly kind: string; readonly relay: NodeBase; readonly indexer?: NodeBase }, networkName?: string): ConnectionNote[] {
  const notes: ConnectionNote[] = [];
  if (networkName !== undefined && isDevelopmentName(networkName)) notes.push({ level: "info", text: "Development network. Its tokens have no value." });
  if (setting.kind === "testnet" || (networkName !== undefined && networkName.startsWith("testnet"))) notes.push({ level: "info", text: "Test network. Its tokens have no value." });
  for (const base of [setting.relay, indexerOf(setting)]) {
    if (base === null) continue;
    const check = checkEndpoint(base);
    if (check.ok && !check.secure && !isLoopback(check.host)) {
      notes.push({ level: "warning", text: "This connection is not encrypted." });
      break;
    }
  }
  return notes;
}

/**
 * Node addresses the check accepts and refuses. `src-tauri/src/lib.rs` holds the same literals in its
 * own test (`node_addresses_are_read_as_the_picker_writes_them`), and `config.test.ts` checks that
 * every one is there.
 */
export const VALID_NODE_BASES: readonly string[] = [
  "http://127.0.0.1:27669/api",
  "http://127.0.0.11:27669/api",
  "https://node.example.org:7669/api",
  "http://localhost:6003/api",
  "http://[::1]:7669/api",
];
export const INVALID_NODE_BASES: readonly string[] = [
  "",
  "127.0.0.1:27669/api",
  "ftp://127.0.0.1:27669/api",
  "http://127.0.0.1/api",
  "http://127.0.0.1:0/api",
  "http://127.0.0.1:65536/api",
  "http://127.0.0.1:027669/api",
  "http://127.0.0.1:27669",
  "http://127.0.0.1:27669/api/",
  "http://127.0.0.1:27669/api/x",
  "http://user@127.0.0.1:27669/api",
  "http://127.0.0.1:27669/api?x=1",
  "http://Host.example:27669/api",
  "http://256.1.1.1:27669/api",
  "http://999:27669/api",
  "http://-a.example:27669/api",
  "http://a b:27669/api",
];
