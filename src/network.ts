// The connection to the network: one connected `Network` per open profile.
//
// Everything the wallet reads goes through the `Network` that `openNetwork` returns (heartwoodNetwork.ts): balances,
// history, validators and the rules of the chain. Nothing about the network is a constant in this app; the relay
// address of the profile is the only setting.
//
// The networks the picker offers (`networks.ts`: testnet and custom) speak the current API through
// `heartwoodNetwork.ts`. Their requests leave from Rust through the app's `node_request` command
// (src-tauri/src/lib.rs); signing is the native plugin's (pqKeys.ts).
//
// What `errorText` words for the holder: a node that is not reachable, limits requests, serves another chain than
// the pinned one, or answers in a form this wallet does not read, and the refusals of the plugin's keystore.

import type { Network } from "./chainTypes";
import { isIceRootError, type IceRootError } from "./iceRootErrors";
import { testnetNetwork } from "./networks";
import { openHeartwood } from "./heartwoodNetwork";
import { ChainError } from "./heartwood";

/**
 * The wait a rate-limited node asked for, in whole seconds, from either kind of error that carries it: the transport's
 * (`ChainError` "rate-limited") or the SDK's (`RateLimited`). Only a wait of 1 to 60 seconds counts, the waits the SDK
 * honours too; any other is left to the reconnect backoff and to the general sentence.
 */
export function retryAfterOf(error: unknown): number | undefined {
  const asked = (error instanceof ChainError && error.code === "rate-limited") || (isIceRootError(error) && error.code === "RateLimited") ? (error as { details: Readonly<Record<string, unknown>> }).details["retryAfterSeconds"] : undefined;
  return typeof asked === "number" && Number.isInteger(asked) && asked > 0 && asked <= 60 ? asked : undefined;
}

/** The sentence for a node that limits requests, with its wait when it gave one. */
function rateLimitText(error: unknown): string {
  const seconds = retryAfterOf(error);
  return seconds === undefined ? "The node is limiting requests. Try again later." : `The node is limiting requests. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`;
}

/**
 * The network a profile connects to, as the profile stores it: a node of the current API by its relay address
 * (`http://host:port/api`) and, when it is not the relay's next port, its indexer address. `nethash` (the genesis
 * hash) and `chainId` (decimal text) are the chain identity pinned on first contact; absent until then. Public, not
 * secrets.
 */
export type NetworkSetting = { readonly kind: "testnet" | "custom"; readonly relay: string; readonly indexer?: string; readonly nethash?: string; readonly chainId?: string };

/** The public preset shown before a profile opens. Existing profiles keep their saved network. */
export const defaultNetwork: NetworkSetting = testnetNetwork()!;

/**
 * How long one node request waits: written out because `NODE_REQUEST_SECONDS` in src-tauri/src/lib.rs stays at
 * least two seconds below it.
 */
export const NODE_TIMEOUT_MS = 15_000;

/**
 * Connects to the node of `setting`. `openHeartwood` reads the chain the node serves and refuses one whose identity
 * differs from `setting.nethash` or `setting.chainId` with `NetworkMismatch`; without a pinned identity it returns
 * the node's, which the caller stores in the profile (lifecycle.ts, `connectProfile`).
 */
export async function openNetwork(setting: NetworkSetting): Promise<{ net: Network; nethash: string; chainId?: string }> {
  return openHeartwood(setting);
}

/**
 * Whether the node now serves another chain than the pinned one: a devnet that was reset. A draft
 * refused because it was built under other network rules (`NetworkMismatch` with reason
 * `configuration`, session.ts) is not: the connection itself is still the pinned chain.
 */
export function isNetworkChanged(error: unknown): boolean {
  return (isIceRootError(error) && error.code === "NetworkMismatch" && error.details["reason"] !== "configuration")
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
  if (error instanceof ChainError) return error.code === "unavailable" || error.code === "rate-limited" || (error.code === "refused" && typeof error.details["status"] === "number" && error.details["status"] >= 500);
  return isIceRootError(error) && (error.code === "NodeUnavailable" || error.code === "Timeout" || error.code === "BadResponse" || error.code === "RateLimited" || isServerError(error));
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
  const heading = fallback.endsWith(".") ? fallback.slice(0, -1) : fallback;
  if (error instanceof ChainError) {
    switch (error.code) {
      case "unavailable": return error.message;
      case "bad-answer":
        if (error.details["what"] === "vote[]") return "Vote status unavailable";
        return `${heading}: the node's answer was not in the form this wallet reads.`;
      case "refused": return isNodeFailure(error)
        ? "The network is unavailable. Try again in a moment."
        : `${heading}: the node refused the request.`;
      case "rate-limited": return rateLimitText(error);
      case "wrong-chain": return "The node answered for two different chains. It was not used.";
    }
  }
  if (isIceRootError(error)) {
    if (isServerError(error)) return "The network is unavailable. Try again in a moment.";
    switch (error.code) {
      case "NodeUnavailable":
      case "Timeout":
      case "BadResponse":
        // BadResponse includes an answer the SDK refuses to read: larger than 8 MiB, about another
        // record than the one asked for, or a chain configuration it does not load. On the desktop
        // `node_request` refuses an answer over 8 MiB first, and the SDK reports NodeUnavailable.
        return "The network is unavailable. Try again in a moment.";
      case "RateLimited":
        // The SDK honours a relay's Retry-After for at most a minute and then asks the next relay;
        // this is the answer of the last one. Its wait, when it gave one, is its own figure.
        return rateLimitText(error);
      case "NetworkMismatch":
        // A draft read on the connection (session.ts, `reviewDraft`) that was built under other
        // network rules than the ones this connection loaded, or under rules that changed since.
        if (error.details["reason"] === "configuration") return "This transaction was prepared under other network rules than the connected network's. Prepare it again.";
        if (error.details["reason"] === "chain-id") return `This node serves chain ${String(error.details["actual"])}, not the pinned chain ${String(error.details["expected"])}. It was not used.`;
        if (error.details["reason"] === "preset") return error.message;
        return "The network was reset: it now has another identity.";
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
        return `${heading}: ${asSentence(error.message)}`;
    }
  }
  return error instanceof Error && error.message ? error.message : asSentence(fallback);
}

/** `text` ending as a sentence: a full stop added unless it ends with one, a question or an exclamation mark. */
function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}
