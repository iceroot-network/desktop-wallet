// A connected network for the unit tests that answers from a recording instead of a node: the wallet's own
// Heartwood connection (`heartwoodNetwork.ts`) over `heartwood-answers.json`, answers a local devnet gave once
// (public data only). The same pattern works in any app: pass a `Post` to `openHeartwood`.
//
// The recording holds one funded account, `FUNDED_ADDRESS`. Any other address is an account the chain has never
// seen: no balance and no history, as the node answers for it.

import type { Network, WatchEvent } from "../chainTypes";
import { ChainError, type Post } from "../heartwood";
import { openHeartwood } from "../heartwoodNetwork";
import { FUNDED_ADDRESS, INDEXER_BASE, RECORDED, RELAY_BASE, replay, type Call } from "./heartwoodReplay";

/** The relay the tests connect to. Nothing listens there: the transport answers every request. */
export const RELAY = RELAY_BASE;
/** The indexer next to it. */
export const INDEXER = INDEXER_BASE;

/** The address of a request about one account. */
function addressOf(call: Call): string {
  const identifier = call.body["account_identifier"] as { address?: string } | undefined;
  return String(identifier?.address ?? call.body["address"] ?? "");
}

/** The recorded balance for the funded account, and an empty, never-seen account for any other. */
function balanceFor(call: Call, given: Readonly<Record<string, bigint>> = {}): unknown {
  const address = addressOf(call);
  if (address in given) return { ...RECORDED.balance, balances: [{ ...RECORDED.balance.balances[0], value: String(given[address]) }], metadata: { nonce: "0", exists: true } };
  if (address === FUNDED_ADDRESS) return RECORDED.balance;
  return { ...RECORDED.balance, balances: [{ ...RECORDED.balance.balances[0], value: "0" }], metadata: { nonce: "0", exists: false } };
}

function detailsFor(call: Call): unknown {
  const address = addressOf(call);
  if (address === FUNDED_ADDRESS) return RECORDED.details;
  const { authentication: _authentication, ...rest } = RECORDED.details;
  return { ...rest, address, exists: false, nonce: "0", mempool_nonce: "0" };
}

function historyFor(call: Call): unknown {
  if (addressOf(call) === FUNDED_ADDRESS) return RECORDED.history;
  return { ...RECORDED.history, transactions: [], total_count: 0, next_offset: null };
}

/** How the replayed node differs from the recording. */
export type ReplayOptions = {
  /** A route's answer: a value, an `Error` to throw, or a function of the call. */
  readonly overrides?: Readonly<Record<string, unknown>>;
  /** Balances in base units for addresses the recording holds no account at, as a node that has seen them reports. */
  readonly balances?: Readonly<Record<string, bigint>>;
  /** An address whose account read fails as a node that answers with a server error fails. */
  readonly serverError?: string;
  /** An address whose account read the node refuses, as it refuses an address it cannot read. */
  readonly unprocessable?: string;
};

function postOver(options: ReplayOptions) {
  const failure = (call: Call): ChainError | null => {
    const address = addressOf(call);
    // As `nodePost` reports a server error, and the refusal of an address the node cannot read.
    if (options.serverError !== undefined && address === options.serverError) return new ChainError("refused", "The network is unavailable. Try again in a moment.", { status: 500, nodeCode: "Internal Server Error" });
    if (options.unprocessable !== undefined && address === options.unprocessable) return new ChainError("refused", "The node refused the request.", { status: 422, nodeCode: "Unprocessable Entity" });
    return null;
  };
  return replay({
    "/account/balance": (call: Call) => { const error = failure(call); if (error) throw error; return balanceFor(call, options.balances); },
    "/account/details": detailsFor,
    "/search/transactions": historyFor,
    ...options.overrides,
  });
}

/** The routes asked, as "POST /route"; a request about one account also names its address. */
function requestText(route: string, body: unknown): string {
  const address = addressOf({ base: "", route, body: (body ?? {}) as Record<string, unknown> });
  return address && route.startsWith("/account/") ? `POST ${route} ${address}` : `POST ${route}`;
}

/** The recording's `Post`, with the list of what was asked of it. */
export function recordedPost(options: ReplayOptions = {}): { post: Post; requests: string[] } {
  const { post: answer } = postOver(options);
  const requests: string[] = [];
  const post: Post = async (base, route, body) => { requests.push(requestText(route, body)); return answer(base, route, body); };
  return { post, requests };
}

/** A network connected through the replay: the chain and state of the recorded devnet. `requests` lists the routes asked, for assertions. */
export async function recordedNetwork(options: ReplayOptions = {}): Promise<{ net: Network; requests: string[] }> {
  const { post, requests } = recordedPost(options);
  const { net } = await openHeartwood({ relay: RELAY, indexer: INDEXER }, post);
  return { net, requests };
}

/** How the switchable node of `switchableNetwork` answers. */
export type NodeState = "up" | "down" | "reset";

/**
 * A network connected through the replay whose node can change under it: "down" fails every request as
 * `fetch` does when nothing listens on the relay's port, and "reset" answers as a devnet reset behind the same
 * relay, whose configuration names the chain `served`.
 */
export async function switchableNetwork(options: ReplayOptions = {}): Promise<{ net: Network; node: { state: NodeState }; served: string; requests: string[] }> {
  const { post, requests } = recordedPost(options);
  const node: { state: NodeState } = { state: "up" };
  const served = "ab".repeat(32);
  const { net } = await openHeartwood({ relay: RELAY, indexer: INDEXER }, async (base, route, body) => {
    if (node.state === "down") throw new ChainError("unavailable", "The network is unavailable. Try again in a moment.");
    const answer = await post(base, route, body);
    if (node.state === "reset" && route === "/network/configuration") return { ...(answer as object), genesis_hash: served };
    return answer;
  });
  return { net, node, served, requests };
}

/** A block event as `net.watch` reports one when the node's height moves, for tests that drive the watch themselves. */
export function blockEvent(): WatchEvent {
  return { type: "block", block: { id: "11".repeat(32), height: 55n } };
}

/** Addresses of the connected network: the funded account of the recording first, then others the chain has never seen. */
export function recordedAddresses(): string[] {
  return [FUNDED_ADDRESS, ...RECORDED.validators.validators.map(validator => validator.address)];
}

/**
 * Ten more addresses of the recorded network the chain has never seen: valid addresses (checksummed, 52 digits) made
 * from fixed text, test constants that belong to no key. For tests that need many wallets.
 */
export const MORE_ADDRESSES: readonly string[] = [
  "tice1u44077etqh98qa5w0vl87zr8j7efq59jx0rx3ce7j0nthlrl95jq9nzj7r",
  "tice1d2pvw5w4y5vlra23er4re57ws3ctdnk696esqk9gjahx5hu4prys7uuylm",
  "tice1zqakflgjj3vf4lztkaye20rt5yt05nz4n962unxnk298g8grhlxsqunsm3",
  "tice17yuhllqzhcse4ah5pffq3vdd8dkuqrczcmn3aw35mq9fvkasnf7qhdhsc4",
  "tice1ce4z6zr0vquervk5zhmg0u754kvf239kp0n8rl2mz6r4tya6ed9s5x7tqe",
  "tice14xfpdc3efynplzsz9vprkzzg6jt7c4dewmkwk9yfjqv0l7qe5slq0p0zvp",
  "tice1drps58x3z5zdx5ry3jkveep6fl6u88t8y8v3s5j4dx9up37m4t3sv3py6p",
  "tice1ehf5asfwvlltrn2ne6u8jw2ekc68wtwk3duns7w98aa2n4hw0kvq4hag9x",
  "tice1x6ldj7wydhy5qg40n5z3xtkhnnalr06q8yj9k7e4lzc7zvw4vn2qz2rjpl",
  "tice17asjhdhs2ysey74jcut5z69kfafx0fa69z6de0xwt3xlh8mead0qzmulm0",
];

/** The addresses whose history the recording holds. */
export function recordedHistories(): string[] {
  return [FUNDED_ADDRESS];
}
