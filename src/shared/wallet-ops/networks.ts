// The network picker's rules, without React: the three choices (Mainnet, Testnet, Custom), how a
// host:port is read and checked, how the indexer address follows from the relay's, and the
// warnings a connection earns. A development network is named "devnet..." by its configuration.
// The rules are the same on every wallet; only where the setting is stored differs.

/** The relay port of a development network that nobody configured otherwise (indexer = relay + 1). */
export const DEFAULT_DEVNET_RELAY_PORT = 27669;

/**
 * Where a preset's relay or indexer API sits on the preset's base URL: a port (the API is then
 * `base:port/api`), a path on the base (an HTTPS edge on 443), or a placeholder while the path is
 * not defined yet. A preset with a placeholder cannot be chosen.
 */
export type PresetEndpoint =
  | { readonly port: number }
  | { readonly path: string }
  | { readonly placeholder: string };

/**
 * A preset network: its base URL (scheme and DNS name, never an IP address; the DNS records follow the
 * servers when they move), where its relay and indexer sit on it, and the chain it must answer for. The
 * picker refuses a node that answers with another chain id or address prefix before anything is pinned.
 */
export type NetworkPreset = {
  readonly base: string;
  readonly relay: PresetEndpoint;
  readonly indexer: PresetEndpoint;
  /** The chain id the node must report, decimal text; null while not known (mainnet). */
  readonly chainId: string | null;
  /** The address prefix the node must report, when known. */
  readonly hrp?: string;
  /** False until the network runs: the preset is shown and cannot be chosen. */
  readonly live: boolean;
};

/**
 * The preset networks, reached by DNS name and never by IP address.
 * - devnet is reached through its HTTPS front door: the relay at `/api` and the indexer at `/indexer/api`
 *   on one host (the front door strips `/indexer`).
 * - testnet has a pinned chain and prefix and the same layout; it is live (public testnet blocks start 11 Dec 2026).
 * - mainnet has the same layout and is not live.
 */
export const PRESETS: Readonly<Record<'devnet' | 'testnet' | 'mainnet', NetworkPreset>> = {
  devnet: {
    base: 'https://api-devnet.iceroot.com',
    relay: { path: '/api' },
    indexer: { path: '/indexer/api' },
    chainId: '27668',
    hrp: 'tice',
    live: true,
  },
  testnet: {
    base: 'https://api-testnet.iceroot.com',
    relay: { path: '/api' },
    indexer: { path: '/indexer/api' },
    chainId: '17668',
    hrp: 'tice',
    live: true,
  },
  mainnet: {
    base: 'https://api-mainnet.iceroot.com',
    relay: { path: '/api' },
    indexer: { path: '/indexer/api' },
    chainId: null,
    live: false,
  },
};

/** The node API address of one endpoint of a preset, or null for a placeholder or an address the wallet cannot store yet. */
export function presetAddress(base: string, endpoint: PresetEndpoint): NodeBase | null {
  if ('placeholder' in endpoint) return null;
  const address = 'port' in endpoint ? `${base}:${endpoint.port}/api` : `${base}${endpoint.path}`;
  return validNodeBase(address) ? address : null;
}

/** The chain a preset pins before anything is saved. */
export type PresetPin = { readonly chainId: string; readonly hrp?: string };

/**
 * The endpoints of the preset networks the picker can offer, read from `PRESETS`: a live preset whose
 * relay and indexer both resolve to an address, with its pin; null otherwise (shown, cannot be chosen).
 * The indexer is `relay + 1` unless the entry names one. Devnet is listed only when the entry exists.
 */
export type PresetEntry = { readonly relay: string; readonly indexer?: string; readonly pin?: PresetPin };
export type PresetEndpoints = Readonly<Record<'mainnet' | 'testnet', PresetEntry | null>> & { readonly devnet?: PresetEntry | null };

export function presetEntry(preset: NetworkPreset): PresetEntry | null {
  if (!preset.live || preset.chainId === null) return null;
  const relay = presetAddress(preset.base, preset.relay);
  const indexer = presetAddress(preset.base, preset.indexer);
  if (relay === null || indexer === null) return null;
  return { relay, indexer, pin: { chainId: preset.chainId, ...(preset.hrp ? { hrp: preset.hrp } : {}) } };
}

/**
 * Why a node does not belong to the preset it was reached through, or null when it does: the chain id
 * and the address prefix it reports must be the preset's. Checked before the chain is pinned.
 */
export function presetPinProblem(pin: PresetPin | undefined, config: { readonly chainId: number; readonly hrp: string }): string | null {
  if (!pin) return null;
  if (String(config.chainId) !== pin.chainId) return `This node answers for chain ${config.chainId}, not ${pin.chainId}.`;
  if (pin.hrp !== undefined && config.hrp !== pin.hrp) return `This node uses the address prefix ${config.hrp}, not ${pin.hrp}.`;
  return null;
}

/** A node API address as it is stored and sent: scheme, host, port and the `/api` base path. */
export type NodeBase = string;

export type EndpointCheck =
  | { readonly ok: true; readonly base: NodeBase; readonly host: string; readonly port: number; readonly secure: boolean }
  | { readonly ok: false; readonly reason: string };

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/;
const IPV6 = /^\[[0-9a-f:]{2,45}\]$/;
const DEFAULT_HTTPS_PORT = 443;
/** The path of an indexer behind an HTTPS front door, which strips `/indexer` and passes `/api/...` on. */
const INDEXER_PATH = '/indexer/api';
const EXAMPLE = "Enter the node's address as host:port, for example node.example.org:27669.";

/**
 * Reads what the holder typed for a node: `host:port`, optionally with `http://` or `https://` in
 * front (plain http is the default), and optionally ending in `/api` or `/indexer/api`. The host is
 * a name, an IPv4 address or a bracketed IPv6 address; the port is required, except in an https
 * address, where leaving it out means 443 (the address is then stored without it). Anything else, a
 * path, a query, credentials or a space included, is refused with a sentence.
 */
export function checkEndpoint(text: string): EndpointCheck {
  const typed = text.trim().toLowerCase();
  if (typed === '') return { ok: false, reason: EXAMPLE };
  let secure = false;
  let rest = typed;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//.exec(typed);
  if (scheme) {
    if (scheme[1] !== 'http' && scheme[1] !== 'https') return { ok: false, reason: 'Only http and https addresses are accepted.' };
    secure = scheme[1] === 'https';
    rest = typed.slice(scheme[0].length);
  }
  if (/[\s\\@?#]/.test(rest)) return { ok: false, reason: 'The address is host:port only, with no spaces, credentials or query.' };
  let path = '/api';
  if (rest.endsWith(INDEXER_PATH)) {
    path = INDEXER_PATH;
    rest = rest.slice(0, -INDEXER_PATH.length);
  } else if (rest.endsWith('/api')) rest = rest.slice(0, -4);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (rest.includes('/')) return { ok: false, reason: 'The address is host:port only, with no path other than /api or /indexer/api.' };
  const split = rest.startsWith('[') ? /^(\[[^\]]*\])(?::(\d+))?$/.exec(rest) : /^([^:]*)(?::(\d+))?$/.exec(rest);
  if (!split) return { ok: false, reason: EXAMPLE };
  const host = split[1]!;
  // The port may be left out of an https address only, where it is 443.
  if (split[2] === undefined && !secure) return { ok: false, reason: EXAMPLE };
  const port = split[2] === undefined ? DEFAULT_HTTPS_PORT : Number(split[2]);
  if (!(IPV4.test(host) || IPV6.test(host) || (HOSTNAME.test(host) && !/^[0-9.]+$/.test(host)))) return { ok: false, reason: 'The host is not a valid name or IP address.' };
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, reason: 'The port must be from 1 to 65535.' };
  const authority = secure && port === DEFAULT_HTTPS_PORT ? host : `${host}:${port}`;
  return { ok: true, base: `${secure ? 'https' : 'http'}://${authority}${path}`, host, port, secure };
}

/** Whether `base` has the exact shape `checkEndpoint` produces. Used on stored and received values. */
export function validNodeBase(base: unknown): base is NodeBase {
  if (typeof base !== 'string') return false;
  const check = checkEndpoint(base);
  return check.ok && check.base === base;
}

/** The indexer's address for a relay's: the same host, the next port; behind an HTTPS front door, `/indexer/api` on the same host. */
export function indexerFor(relay: NodeBase): NodeBase | null {
  const check = checkEndpoint(relay);
  if (!check.ok || check.base.endsWith(INDEXER_PATH)) return null;
  // Behind an HTTPS front door (the default port) the indexer is the same host under `/indexer`.
  if (check.secure && check.port === DEFAULT_HTTPS_PORT) return `https://${check.host}${INDEXER_PATH}`;
  if (check.port >= 65_535) return null;
  return `${check.secure ? 'https' : 'http'}://${check.host}:${check.port + 1}/api`;
}

/** Whether `host` is this machine: `localhost`, any 127.x.x.x address or `::1`. */
export function isLoopback(host: string): boolean {
  return host === 'localhost' || /^127\.[0-9.]+$/.test(host) || host === '[::1]';
}

/** The network setting a picker choice leads to, as the profile stores it. */
export type PickedNetwork = { readonly kind: 'testnet' | 'custom'; readonly relay: NodeBase; readonly indexer?: NodeBase };

/** What the picker lists, in order. */
export type NetworkChoice = {
  readonly id: 'mainnet' | 'testnet' | 'devnet' | 'custom';
  readonly name: string;
  readonly detail: string;
  /** False for a choice the holder cannot make now. */
  readonly available: boolean;
};

export function networkChoices(endpoints: PresetEndpoints = PRESET_ENDPOINTS): readonly NetworkChoice[] {
  return [
    { id: 'mainnet', name: 'Mainnet', detail: 'Not live yet', available: false },
    { id: 'testnet', name: 'Testnet', detail: endpoints.testnet ? 'Public test network' : 'Not available yet', available: endpoints.testnet !== null },
    ...('devnet' in endpoints ? [{ id: 'devnet' as const, name: 'Devnet', detail: endpoints.devnet ? 'Development network' : 'Not available', available: !!endpoints.devnet }] : []),
    { id: 'custom', name: 'Custom', detail: 'Enter the address of a node, host:port', available: true },
  ];
}

/** The setting for a Custom choice: the relay typed, and the indexer typed or derived. Throws a sentence when either address is not acceptable. */
export function customNetwork(relayText: string, indexerText = ''): PickedNetwork & { readonly kind: 'custom' } {
  const relay = checkEndpoint(relayText);
  if (!relay.ok) throw new Error(relay.reason);
  if (indexerText.trim() === '') {
    if (indexerFor(relay.base) === null) throw new Error('Enter the indexer address: the relay uses the last port.');
    return { kind: 'custom', relay: relay.base };
  }
  const indexer = checkEndpoint(indexerText);
  if (!indexer.ok) throw new Error(`Indexer address: ${indexer.reason}`);
  return { kind: 'custom', relay: relay.base, indexer: indexer.base };
}

/** The setting of the Testnet choice, or null while its endpoints are not configured. */
export function testnetNetwork(endpoints: PresetEndpoints = PRESET_ENDPOINTS): PickedNetwork | null {
  const entry = endpoints.testnet;
  if (!entry) return null;
  return { ...customNetwork(entry.relay, entry.indexer ?? ''), kind: 'testnet' };
}

/**
 * The setting of the Devnet choice, or null without its endpoints. It is stored as a custom network (the
 * saved state knows testnet and custom networks only) with the devnet's DNS name and both ports.
 */
export function devnetNetwork(endpoints: PresetEndpoints = PRESET_ENDPOINTS): (PickedNetwork & { readonly kind: 'custom' }) | null {
  const entry = endpoints.devnet;
  if (!entry) return null;
  return customNetwork(entry.relay, entry.indexer ?? '');
}

/** Whether a saved setting is the Devnet preset's (the picker then opens on Devnet). */
export function isDevnetSetting(setting: { readonly relay: NodeBase; readonly indexer?: NodeBase }, endpoints: PresetEndpoints = PRESET_ENDPOINTS): boolean {
  const preset = devnetNetwork(endpoints);
  return preset !== null && preset.relay === setting.relay && indexerOf(preset) === indexerOf(setting);
}

/** The indexer address a setting reads from: its own, or the relay's neighbour. */
export function indexerOf(setting: { readonly relay: NodeBase; readonly indexer?: NodeBase }): NodeBase | null {
  return setting.indexer ?? indexerFor(setting.relay);
}

/** Whether a network name belongs to a development network (the configuration names it `devnet...`). */
export function isDevelopmentName(name: string): boolean {
  return name.startsWith('devnet');
}

/** A line shown with the connection, and how serious it is. */
export type ConnectionNote = { readonly level: 'info' | 'warning'; readonly text: string };

/**
 * What the wallet says about a connection before the holder confirms it, and on every page: a
 * development network is labelled, a testnet carries its banner, and a non-local address over
 * plain http is flagged as not encrypted.
 */
export function connectionNotes(setting: { readonly kind: string; readonly relay: NodeBase; readonly indexer?: NodeBase }, networkName?: string): ConnectionNote[] {
  const notes: ConnectionNote[] = [];
  if (networkName !== undefined && isDevelopmentName(networkName)) notes.push({ level: 'info', text: 'Development network. Its tokens have no value.' });
  if (setting.kind === 'testnet' || (networkName !== undefined && networkName.startsWith('testnet'))) notes.push({ level: 'info', text: 'Test network. Its tokens have no value.' });
  for (const base of [setting.relay, indexerOf(setting)]) {
    if (base === null) continue;
    const check = checkEndpoint(base);
    if (check.ok && !check.secure && !isLoopback(check.host)) {
      notes.push({ level: 'warning', text: 'This connection is not encrypted.' });
      break;
    }
  }
  return notes;
}

/** `host:port` of a stored node address, for the form: an https address on the default port is `https://host`, and an indexer path is kept. */
export function hostPort(base: NodeBase): string {
  const check = checkEndpoint(base);
  if (!check.ok) return base;
  const authority = check.secure && check.port === DEFAULT_HTTPS_PORT ? check.host : `${check.host}:${check.port}`;
  return `${check.secure ? 'https://' : ''}${authority}${check.base.endsWith(INDEXER_PATH) ? INDEXER_PATH : ''}`;
}

// Computed last: it reads the address rules above, whose constants exist only once this module has run to here.
export const PRESET_ENDPOINTS: PresetEndpoints = {
  mainnet: presetEntry(PRESETS.mainnet),
  testnet: presetEntry(PRESETS.testnet),
  devnet: presetEntry(PRESETS.devnet),
};
