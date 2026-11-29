// The connection to the network: one connected `Network` per open profile.
//
// Everything the wallet reads, builds and submits goes through the `Network` that `openNetwork`
// returns: balances, history, validators, the rules and fees of the next block, and the drafts.
// Nothing about the network is a constant in this app; the relay URL is the only setting.
//
// Two kinds of network. The legacy devnet (`kind: "devnet"`, `DEVNET_RELAY`) speaks the older route
// set through SDK 0.1.0. The networks the picker offers (`networks.ts`: testnet and custom) speak the
// current API through `heartwoodNetwork.ts`; they are read-only until the post-quantum SDK lands
// (`signing.ts`).
//
// Desktop only: the app's `node_request` command as transport (src-tauri/src/lib.rs). The rest is
// portable.
//
// What the SDK refuses of a relay, in every wallet: an answer larger than 8 MiB, a Retry-After
// of more than a minute (the SDK asks the next relay instead), a relay of the profile that serves
// another chain (each is checked before its first answer is used), and a node's own text in an
// error's message (it stays in the error's `details`). `errorText` words these for the holder.
//
// Porting:
// - Browser wallet (MV3 extension): the wallet page calls `init` with the URL of the `.wasm` file
//   it ships and `connect` without a transport, so requests use the page's own `fetch`; the devnet
//   origin goes into the page's `connect-src`. The sandbox and the service worker never connect.
// - Mobile wallet (Tauri): the same file on the SDK's native plugin, `@iceroot-network/sdk/tauri`,
//   which sends every request from Rust, so `connect` takes no transport. It connects to the hosted
//   HTTPS devnet endpoint (devnet.md, "The hosted devnet endpoint"), with its access token in
//   `headers`; a phone never reaches the local relay here. `connect` refuses a header that HTTP
//   does not allow with `InvalidArgument`, naming the header and never its value: trim the pasted
//   token and check it when the holder saves the settings.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { init, connect, profiles, IceRootError, type Network, type ProfileSource } from "@iceroot-network/sdk";
import { openHeartwood } from "./heartwoodNetwork";
import { ChainError } from "./heartwood";

/**
 * The network a profile connects to, as the profile stores it.
 *
 * `devnet`: the legacy devnet of the older route set, with its one relay. `testnet` and `custom`:
 * a node of the current API by its relay address (`http://host:port/api`) and, when it is not the
 * relay's next port, its indexer address. `nethash` (the genesis hash) and `chainId` (decimal text)
 * are the chain identity pinned on first contact; absent until then. Public, not secrets.
 */
export type NetworkSetting =
  | { readonly kind: "devnet"; readonly relay: string; readonly nethash?: string }
  | { readonly kind: "testnet" | "custom"; readonly relay: string; readonly indexer?: string; readonly nethash?: string; readonly chainId?: string };

/** Whether `setting` is the legacy devnet, which SDK 0.1.0 reads. */
export function isLegacyNetwork(setting: NetworkSetting): setting is Extract<NetworkSetting, { kind: "devnet" }> {
  return setting.kind === "devnet";
}

/**
 * The legacy devnet relay. Desktop only: lib.rs accepts it for a `devnet` profile and `node_request`
 * always sends to it (`config.test.ts` checks that they agree). The mobile wallet names its hosted
 * HTTPS endpoint instead.
 */
export const DEVNET_RELAY = "http://127.0.0.1:6003/api";

/**
 * How long the SDK waits for one node request: its default, written out because
 * `NODE_REQUEST_SECONDS` in src-tauri/src/lib.rs stays at least two seconds below it.
 */
export const NODE_TIMEOUT_MS = 15_000;

export const defaultNetwork: NetworkSetting = { kind: "devnet", relay: DEVNET_RELAY };

/** What `openNetwork` may add to every request. */
export type ConnectExtras = {
  /**
   * Extra headers for every node request, such as `{ authorization: "Bearer <token>" }` for the
   * hosted devnet endpoint. The desktop leaves this empty: its local relay needs no token. The
   * mobile wallet fills it from the token the holder entered in its settings; a token is never
   * committed or built into the app (devnet.md, "The hosted devnet endpoint").
   */
  readonly headers?: Readonly<Record<string, string>>;
};

/**
 * The request options a node request may carry: the ones the SDK gives its transport for each relay
 * request (the method, headers and body, the abort signal, `redirect` and `maxRedirections: 0`).
 * Desktop only.
 */
const NODE_REQUEST_OPTIONS: readonly string[] = ["method", "headers", "body", "signal", "redirect", "maxRedirections"];

/** The statuses whose answer has no body; `Response` refuses one for them. */
const NO_BODY_STATUSES: readonly number[] = [204, 205, 304];

/** A node request as the app's `node_request` command takes it (src-tauri/src/lib.rs). */
type NodeRequest = { base: string; method: string; target: string; headers: [string, string][]; body: string | null };
/** A node's answer as the command returns it: the status, the headers and the body's bytes. */
type NodeAnswer = { status: number; headers: [string, string][]; body: number[] };

/**
 * The transport inside Tauri: each node request goes to the app's `node_request` command, which
 * sends it from Rust to `DEVNET_RELAY` with a client the page cannot configure (no proxy, no
 * redirect), and the node's answer comes back to the SDK as a `Response`. Only the method, the
 * target below the relay, the headers and a text body cross to the command; `signal`, `redirect`
 * and `maxRedirections` are the SDK's own and stay here. Before the command is called it refuses
 * a request that names an option outside `NODE_REQUEST_OPTIONS` as an enumerable key, its own or
 * inherited, whose URL is not below the relay, or whose body is not text. The SDK reports a
 * refusal, and a request the command refuses or cannot send, as `NodeUnavailable`, which
 * `errorText` words as the network being unavailable.
 */
export async function nodeTransport(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const named: string[] = [];
  for (const name in init) named.push(name);
  const refused = named.filter(name => !NODE_REQUEST_OPTIONS.includes(name));
  if (refused.length > 0) throw new TypeError(`the node transport refuses the request option ${refused.join(", ")}`);
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : "";
  if (!url.startsWith(`${DEVNET_RELAY}/`)) throw new TypeError("the node transport refuses a URL outside the relay");
  const body = init.body ?? null;
  if (body !== null && typeof body !== "string") throw new TypeError("the node transport refuses a body that is not text");
  const request: NodeRequest = { base: DEVNET_RELAY, method: init.method ?? "GET", target: url.slice(DEVNET_RELAY.length), headers: [...new Headers(init.headers)], body };
  const answer = await invoke<NodeAnswer>("node_request", { request });
  return new Response(NO_BODY_STATUSES.includes(answer.status) ? null : new Uint8Array(answer.body), { status: answer.status, headers: answer.headers });
}

/**
 * Loads the SDK's WebAssembly module and connects. `connect` reads the chain the node serves and
 * refuses one whose identity differs from `setting.nethash` with `NetworkMismatch`; without a
 * pinned identity it pins the node's, which the caller stores in the profile (lifecycle.ts,
 * `connectProfile`).
 */
export async function openNetwork(setting: NetworkSetting, extras: ConnectExtras = {}): Promise<{ net: Network; nethash: string; chainId?: string }> {
  // The current API: the chain is read and pinned by `openHeartwood`.
  if (!isLegacyNetwork(setting)) return openHeartwood(setting);
  // Fetches `iceroot_sdk_bg.wasm` from the app's own origin. Needs `'wasm-unsafe-eval'` in the
  // CSP's `script-src` (src-tauri/tauri.conf.json); the call does nothing once the module is loaded.
  await init();
  const net = await connect(
    profiles.devnet({ relays: [setting.relay], nethash: setting.nethash }),
    // Desktop only: inside Tauri, node requests leave from Rust through the app's `node_request`
    // command, by way of `nodeTransport`, so the webview's `connect-src` needs no node origin.
    // Outside Tauri (the browser preview of `npm run dev`, and Node in tests) the SDK's default
    // transport, the page's `fetch`, is used. Never pass `globalThis.fetch` itself: the SDK calls
    // the transport as a method, and a browser's `fetch` refuses to run with another `this`
    // ("Illegal invocation").
    {
      ...(isTauri() ? { transport: nodeTransport } : {}),
      ...(extras.headers ? { headers: extras.headers } : {}),
      timeoutMs: NODE_TIMEOUT_MS,
    },
  );
  return { net, nethash: net.chain.nethash };
}

/**
 * The profile of `setting` without connecting, for keys.ts before the profile has ever connected:
 * the first wallet of a new profile is created during onboarding, with no devnet needed. It
 * carries the devnet's address format and key scheme; the chain identity is pinned later, on the
 * first connection. Loads the SDK's WebAssembly module first, as `openNetwork` does.
 */
export async function offlineProfile(setting: NetworkSetting): Promise<ProfileSource> {
  await init();
  return profiles.devnet({ relays: [setting.relay], nethash: setting.nethash });
}

/**
 * Whether the node now serves another chain than the pinned one: a devnet that was reset. A draft
 * refused because it was built under other network rules (`NetworkMismatch` with reason
 * `configuration`, session.ts) is not: the connection itself is still the pinned chain.
 */
export function isNetworkChanged(error: unknown): boolean {
  return (error instanceof IceRootError && error.code === "NetworkMismatch" && error.details["reason"] !== "configuration")
    || (error instanceof ChainError && error.code === "wrong-chain");
}

/**
 * The pinned chain identity and the one the node serves now, from a `NetworkMismatch` of
 * `connect`, or null for any other error. The holder is shown both and asked before the new one is
 * pinned; the wallet then pins exactly the identity the holder approved (rules.md, rule 14).
 */
export function changedIdentity(error: unknown): { readonly pinned: string; readonly served: string } | null {
  if (!isNetworkChanged(error)) return null;
  const { reason, expected, actual } = (error as IceRootError).details;
  return reason === "nethash" && typeof expected === "string" && typeof actual === "string" ? { pinned: expected, served: actual } : null;
}

/**
 * Whether no relay answered usefully: the node failures that `errorText` words as the network
 * being unavailable or limiting requests. The connection banner then says the wallet is not
 * connected; any other failure keeps its own sentence, since the node is not what failed.
 */
export function isNodeFailure(error: unknown): boolean {
  if (error instanceof ChainError) return error.code === "unavailable" || (error.code === "refused" && typeof error.details["status"] === "number" && error.details["status"] >= 500);
  return error instanceof IceRootError && (error.code === "NodeUnavailable" || error.code === "Timeout" || error.code === "BadResponse" || error.code === "RateLimited" || isServerError(error));
}

/** `Refused` with an HTTP status of 500 or more: the SDK's error when the only relay failed itself. */
function isServerError(error: IceRootError): boolean {
  const status = error.details["status"];
  return error.code === "Refused" && typeof status === "number" && status >= 500;
}

/**
 * A sentence for an error the holder should see. Node failures read the same everywhere; any
 * other SDK error keeps its own message after `fallback`, since it names the rule or the value
 * that was refused. An SDK message is always the SDK's own words: a node's text, when a refusal
 * carries one, stays in `details` and is never shown here. The wallet's own errors are sentences
 * already and are shown as they are.
 */
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof ChainError) {
    switch (error.code) {
      case "unavailable": return error.message;
      case "bad-answer": return `${fallback}: the node's answer was not in the form this wallet reads.`;
      case "refused": return `${fallback}: the node refused the request.`;
      case "wrong-chain": return "The node answered for two different chains. It was not used.";
    }
  }
  if (error instanceof IceRootError) {
    if (isServerError(error)) return "The network is unavailable. Try again in a moment.";
    switch (error.code) {
      case "NodeUnavailable":
      case "Timeout":
      case "BadResponse":
        // BadResponse includes an answer the SDK refuses to read: larger than 8 MiB, about another
        // record than the one asked for, or a chain configuration it does not load. On the desktop
        // `node_request` refuses an answer over 8 MiB first, and the SDK reports NodeUnavailable.
        return "The network is unavailable. Try again in a moment.";
      case "RateLimited": {
        // The SDK honours a relay's Retry-After for at most a minute and then asks the next relay;
        // this is the answer of the last one. Its wait, when it gave one, is its own figure.
        const seconds = error.details["retryAfterSeconds"];
        return typeof seconds === "number" && Number.isInteger(seconds) && seconds > 0 && seconds <= 60
          ? `The node is limiting requests. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`
          : "The node is limiting requests. Try again later.";
      }
      case "NetworkMismatch":
        // A draft read on the connection (session.ts, `reviewDraft`) that was built under other
        // network rules than the ones this connection loaded, or under rules that changed since.
        if (error.details["reason"] === "configuration") return "This transaction was prepared under other network rules than the connected network's. Prepare it again.";
        if (error.details["reason"] === "chain-id") return `This node serves chain ${String(error.details["actual"])}, not the pinned chain ${String(error.details["expected"])}. It was not used.`;
        return "The devnet was reset: it now has another identity.";
      case "WrongPasswordOrCorrupt":
        // Also a changed keystore: the SDK cannot tell the two apart, by design, and its guide says
        // to say "Wrong password" and nothing more (keystore.md, its table of refusals).
        return "Wrong password.";
      case "ParamsOutOfRange":
        return "This keystore asks for more memory or work than this wallet allows, so it was not opened.";
      case "OutOfMemory":
        return "This device could not spare the memory to open the keystore. Close other apps and try again.";
      case "InvalidPassword":
        return error.details["reason"] === "too-long" ? "The password is longer than 1,024 bytes." : "Enter the password.";
      case "Malformed":
      case "UnsupportedVersion":
      case "UnsupportedKdf":
      case "UnsupportedPayload":
        return "The stored keystore could not be read. Nothing was opened.";
      default:
        return `${fallback}: ${asSentence(error.message)}`;
    }
  }
  return error instanceof Error && error.message ? error.message : `${fallback}.`;
}

/** `text` ending as a sentence: a full stop added unless it ends with one, a question or an exclamation mark. */
function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
