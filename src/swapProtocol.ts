// Desktop side of IceRoot Swap v1. Only the native command can contact the relay.
// The AES key belongs to one link. The non-exportable P-256 key binds replies to
// one tab's session. Neither is an account key or authorizes an account action.
import { invoke } from "@tauri-apps/api/core";
import { addressProblemFor } from "./heartwood";
import type { RelayStatus } from "./shared/wallet-ops/heartwood";

export const SWAP_ORIGIN = "https://swap.iceroot.com";
export const SWAP_TESTNET = Object.freeze({
  network: "testnet", chainId: 17668,
  genesisHash: "355df584875be7a1f2d5c581afc3e6cb161e70fc9ea114922336139c16a9f454",
} as const);

export function currentSwapTip(status: RelayStatus): status is RelayStatus & { finalizedHeight: number } {
  return status.chainId === SWAP_TESTNET.chainId && status.genesisHash === SWAP_TESTNET.genesisHash &&
    status.synced && status.height >= 1 && status.height <= 0xffffffff &&
    Math.abs(Date.now() - status.timestampMs) <= 120_000 &&
    status.finalizedHeight !== null && status.finalizedHeight >= 1 && status.finalizedHeight <= status.height;
}

export type SignPayload = Readonly<{
  giveAsset: string; giveAmount: string; wantAsset: string; wantAmount: string;
  makerNonce: string; expiryHeight: number;
}>;
export type TakePayload = Readonly<{
  offerFile: string; offerId: string; takerNonce: string; fee: string;
}>;
export type SwapRequest = typeof SWAP_TESTNET & Readonly<{
  version: 1; kind: "desktop"; origin: typeof SWAP_ORIGIN;
  sessionId: string; requestId: string; digest: string; expiresAt: number;
}> & (
  | Readonly<{ method: "connectSwap"; account: null; payload: Record<string, never> }>
  | Readonly<{ method: "signSwapOffer"; account: string; payload: SignPayload }>
  | Readonly<{ method: "takeSwapOffer"; account: string; payload: TakePayload }>
);
export type SwapResult =
  | { offerId: string; offerFile: string }
  | { offerId: string; transactionId: string; status: "submitted" | "unknown" | "refused" };
type Refusal = "rejected" | "stale" | "locked" | "unavailable" | "unsupported";
type Action = (assertCurrent: () => void) => Promise<SwapResult>;

const MAX_BYTES = 32_768;
const MAX_AGE = 185_000;
const encoder = new TextEncoder();
/** A refusal of this side with a sentence of its own. It never holds text from the site. */
export class SwapError extends Error {}
function check(ok: unknown, message = "This Swap request is invalid. Start a new request on Swap."): asserts ok {
  if (!ok) throw new SwapError(message);
}

const id = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const file = (s: unknown): s is string => typeof s === "string" && /^[\x20-\x7e\t\r\n]{1,16384}$/.test(s);
const uint = (s: unknown, bits: bigint): s is string =>
  typeof s === "string" && /^(0|[1-9][0-9]{0,38})$/.test(s) && BigInt(s) < (1n << bits);

function fields(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.prototype.hasOwnProperty.call(value, name)));
}

export function assertDeadline(request: SwapRequest) {
  const now = Date.now();
  check(Number.isSafeInteger(request.expiresAt) && request.expiresAt > now && request.expiresAt <= now + MAX_AGE,
    "This request has expired or the clock differs. Check the time and start again on Swap.");
}

function validate(r: SwapRequest, requestId: string) {
  fields(r, ["version", "kind", "origin", "network", "chainId", "genesisHash", "sessionId", "requestId",
    "account", "method", "payload", "expiresAt", "digest"]);
  check(r.version === 1 && r.kind === "desktop" && r.origin === SWAP_ORIGIN &&
    r.network === SWAP_TESTNET.network && r.chainId === SWAP_TESTNET.chainId && r.genesisHash === SWAP_TESTNET.genesisHash &&
    id(r.sessionId) && r.requestId === requestId && id(r.digest));
  assertDeadline(r);
  const { method, payload: p } = r;
  if (method === "connectSwap") {
    fields(p, []);
    check(r.account === null);
  } else if (method === "signSwapOffer") {
    fields(p, ["giveAsset", "giveAmount", "wantAsset", "wantAmount", "makerNonce", "expiryHeight"]);
    check(id(p.giveAsset) && id(p.wantAsset) && p.giveAsset !== p.wantAsset &&
      uint(p.giveAmount, 128n) && p.giveAmount !== "0" && uint(p.wantAmount, 128n) && p.wantAmount !== "0" &&
      uint(p.makerNonce, 64n) && p.makerNonce !== "18446744073709551615" &&
      Number.isInteger(p.expiryHeight) && p.expiryHeight >= 2 && p.expiryHeight <= 0xffffffff);
  } else {
    check(method === "takeSwapOffer");
    fields(p, ["offerFile", "offerId", "fee", "takerNonce"]);
    // The native offer reader must get the exact text, including the u64 JSON nonce.
    check(file(p.offerFile) && id(p.offerId) && uint(p.fee, 128n) && uint(p.takerNonce, 64n) && p.takerNonce !== "0");
  }
}

function checkedResult(request: SwapRequest, result: unknown): SwapResult | { error: Refusal } {
  if (request.method === "signSwapOffer") {
    fields(result, ["offerId", "offerFile"]);
    check(id(result.offerId) && file(result.offerFile));
    return { offerId: result.offerId, offerFile: result.offerFile };
  }
  fields(result, ["offerId", "transactionId", "status"]);
  check(request.method === "takeSwapOffer" && result.offerId === request.payload.offerId && id(result.transactionId));
  // Swap v1 has a rejection reply and only two receipt statuses.
  if (result.status === "refused") return { error: "rejected" };
  check(result.status === "submitted" || result.status === "unknown");
  return { offerId: result.offerId, transactionId: result.transactionId, status: result.status };
}

const canonical = (value: unknown) => JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]]))
    : item);
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function verifyDigest({ digest, ...data }: SwapRequest) {
  check(digest === await sha("iceroot.swap.request.v1\n" + canonical(data)));
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decrypt(key: CryptoKey, requestId: string, packet: unknown) {
  check(typeof packet === "string" && /^[\w-]{38,43728}$/.test(packet));
  const raw = Uint8Array.from(atob(packet.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  check(raw.length <= MAX_BYTES + 28 && base64url(raw) === packet);
  const plain = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: raw.slice(0, 12), additionalData: encoder.encode("iceroot.swap.v1.request." + requestId),
  }, key, raw.slice(12));
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plain);
  const request: SwapRequest = JSON.parse(text);
  validate(request, requestId);
  check(canonical(request) === text); // Also rejects duplicate keys and alternative number spellings.
  await verifyDigest(request);
  Object.freeze(request.payload);
  return Object.freeze(request);
}

async function encrypt(key: CryptoKey, requestId: string, reply: object) {
  const bytes = encoder.encode(canonical(reply));
  check(bytes.length <= MAX_BYTES);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: encoder.encode("iceroot.swap.v1.response." + requestId),
  }, key, bytes);
  const raw = new Uint8Array(12 + encrypted.byteLength);
  raw.set(iv);
  raw.set(new Uint8Array(encrypted), 12);
  return base64url(raw);
}

async function relay(step: "request" | "claim" | "response", token: string, packet: string | null = null) {
  const text = await invoke<string>("swap_relay", { step, token, packet });
  const value: unknown = JSON.parse(text);
  const names = step === "request" ? ["packet", "claimToken"] : [step === "claim" ? "claimed" : "received"];
  fields(value, names);
  // Only booleans and base64url/hex strings are allowed. Every extra comma
  // would mean another field (including a duplicate) or a malformed value.
  check(text.split(",").length === names.length);
  return value;
}

// Retain only a hash through the one-use window, even across lock and navigation.
const consumed = new Map<string, number>();
function consume(requestId: string) {
  const now = Date.now();
  for (const [key, expiry] of consumed) if (expiry <= now) consumed.delete(key);
  check(!consumed.has(requestId), "This link was already used. Start a new request on Swap.");
  consumed.set(requestId, now + MAX_AGE);
}

type Pending = { request: SwapRequest; account: string; claimToken: string; key: CryptoKey; deciding: boolean };
type Session = { sessionId: string; account: string; pair: CryptoKeyPair };

/** One connection per open Swap screen. Disconnect on lock or any change of wallet or network. */
export class SwapSession {
  #active?: Session;
  #opening?: object;
  #pending?: Pending;

  get connected() { return !!this.#active; }

  cancel() {
    this.#opening = this.#pending = undefined;
  }

  disconnect() {
    this.cancel();
    this.#active = undefined;
  }

  async open(link: string, account: string): Promise<SwapRequest> {
    if (this.#active && this.#active.account !== account) this.disconnect();
    check(!this.#opening && !this.#pending, "Finish the open Swap request first.");
    check(typeof account === "string" && account === account.trim() && addressProblemFor(account, "tice") === null, "Select a Testnet wallet first.");
    const parts = typeof link === "string" && /^https:\/\/swap\.iceroot\.com\/wallet\/desktop#v1\.([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(link);
    check(parts, "Paste the complete Desktop link from https://swap.iceroot.com.");
    const opening = this.#opening = {};
    try {
      const [, token, secret] = parts;
      const requestId = await sha(token);
      const bytes = Uint8Array.from(secret.match(/../g)!, pair => parseInt(pair, 16));
      const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
      bytes.fill(0);
      check(this.#opening === opening);
      consume(requestId);
      const { packet, claimToken } = await relay("request", token);
      check(id(claimToken));
      const request = await decrypt(key, requestId, packet);
      check(this.#opening === opening);
      assertDeadline(request);
      consumed.set(requestId, request.expiresAt);
      if (request.method === "connectSwap") {
        check(!this.#active, "Disconnect the current Swap connection before connecting a new tab.");
      } else {
        check(this.#active?.sessionId === request.sessionId && request.account === account,
          "Connect this wallet to the original Swap tab first.");
      }
      this.#pending = { request, account, claimToken, key, deciding: false };
      return request;
    } catch (error) {
      if (error instanceof SwapError) throw error;
      throw new SwapError("The Swap link is unavailable, invalid or expired. Start a new request on Swap.");
    } finally {
      if (this.#opening === opening) this.#opening = undefined;
    }
  }

  async deny(request: SwapRequest, error: Refusal = "rejected") {
    check(["rejected", "stale", "locked", "unavailable", "unsupported"].includes(error));
    return this.#decide(request, error);
  }

  /** Call only after explicit approval and fresh chain checks. The action must check
   * assertCurrent again after awaits, immediately before signing or submitting. */
  approve(request: SwapRequest, action?: Action) {
    return this.#decide(request, null, action);
  }

  async #decide(request: SwapRequest, error: Refusal | null, action?: Action) {
    const job = this.#pending;
    check(job && job.request === request && !job.deciding, "This request is no longer open.");
    job.deciding = true;
    const current = () => {
      check(this.#pending === job, "This request is no longer open.");
      assertDeadline(request);
    };
    try {
      const { requestId, digest, sessionId } = request;
      const connect = request.method === "connectSwap";
      check(error || connect || action);
      current();
      await verifyDigest(request);
      const pair = connect
        ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])
        : this.#active?.pair;
      check(pair);
      const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
      current();
      check((await relay("claim", job.claimToken)).claimed === true, "This request was cancelled or closed.");
      current();
      const result = error ? { error } : connect ? { methods: ["signSwapOffer", "takeSwapOffer"] }
        : checkedResult(request, await action!(current));
      current();
      const reply = { requestId, digest, ...SWAP_TESTNET, account: error ? request.account : job.account, result, publicKey };
      const signature = hex(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" },
        pair.privateKey, encoder.encode("iceroot.swap.response.v1\n" + canonical(reply))));
      const packet = await encrypt(job.key, requestId, { ...reply, signature });
      current();
      check((await relay("response", job.claimToken, packet)).received === true);
      current();
      if (connect && !error) this.#active = { sessionId, account: job.account, pair };
    } catch (failure) {
      // Never turn a possibly dispatched take into a signed refusal, or repeat a signature.
      if (failure instanceof SwapError) throw failure;
      throw new SwapError("The exchange with Swap was interrupted. Check the wallet before trying again.");
    } finally {
      if (this.#pending === job) this.#pending = undefined;
    }
  }
}
