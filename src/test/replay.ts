// A transport for `connect` that answers from a recording instead of a node, so the unit tests run
// the real SDK (its decoding of node answers, the rules, the drafts and their fees) without a
// network. `devnet-answers.json` holds answers a local devnet gave once and is replayed as it is.
//
// The same pattern works in any app: pass `transport` to `connect`. The browser and mobile wallets
// can use this file in their own tests; a plain-JS project drops the types and loads the recording
// with an import attribute (README, "Checks").

import { Address, connect, init, profiles, type Network, type Transport, type VoteEntry, type WatchEvent } from "@iceroot-network/sdk";
import recording from "./devnet-answers.json";
import { registerForeignAddressReader } from "../walletData";

// The SDK reads the addresses of its own recorded network; the wallet reads those of a network it is not connected to
// through Heartwood only by a reader like this one, which no production code registers.
registerForeignAddressReader((net, text) => { const check = Address.check(text, net as Network); return check.ok ? null : String(check.reason); });

type Answer = { method: string; target: string; status: number; headers: Record<string, string>; body: string };
type Submission = Answer & { request: string };
type Recording = { recordedAt: string; answers: Answer[]; submissions: Submission[] };

const recorded = recording as Recording;

/** The relay the tests connect to. Nothing listens there: the transport answers every request. */
export const RELAY = "http://127.0.0.1:6003/api";

/**
 * How the replayed node answers a submission: as it accepted one, as it refused a taken nonce, or
 * as the chain's pool refuses a vote naming a validator whose node it has not seen running
 * (`offline`, see `offlineRefusal`). An accepted transaction is then found in a block at once (see
 * `confirmedAnswer`).
 */
export type SubmitAnswer = "accepted" | "nonce" | "offline";

/** The ids of the transactions of a submission request, in order. */
function submittedIds(request: string): string[] {
  const body = JSON.parse(request) as { transactions?: { id?: string }[] };
  return (body.transactions ?? []).map(transaction => String(transaction.id));
}

/**
 * The recorded answer to a submission like `kind`, with the recorded transaction's id replaced by
 * the id of the transaction just submitted: a node answers with the ids it accepted or refused.
 * `offline` takes the recorded refusal and gives it the chain's message (`offlineRefusal`).
 */
function submissionAnswer(kind: SubmitAnswer, request: string): Response {
  const template = recorded.submissions.find(submission => {
    const accepted = JSON.parse(submission.body)?.data?.accept?.length > 0;
    return kind === "accepted" ? accepted : !accepted && submission.body.includes("nonce");
  });
  if (!template) throw new Error(`the recording has no ${kind} submission`);
  const [oldId] = submittedIds(template.request);
  const [newId] = submittedIds(request);
  const body = template.body.replaceAll(oldId, newId);
  return new Response(kind === "offline" ? offlineRefusal(body, request) : body, { status: template.status, headers: template.headers });
}

/**
 * The recorded refusal `body`, which names the submitted id, with the message the chain's pool
 * gives under the same type, `ERR_APPLY`, to a vote naming a validator whose node it has not seen
 * running: "<transaction> cannot be applied: <name> is not operating a node on the network", the
 * transaction written as "<sender>#<nonce> <last 8 hex digits of its id> Vote v<version>" and the
 * name being the vote's first.
 */
function offlineRefusal(body: string, request: string): string {
  type Submitted = { id: string; senderId: string; nonce: string; version: number; asset?: { votes?: Record<string, number> } };
  const [transaction] = (JSON.parse(request) as { transactions: Submitted[] }).transactions;
  const [name] = Object.keys(transaction.asset?.votes ?? {});
  if (!name) throw new Error("the chain refuses this way only a vote that names a validator");
  const answer = JSON.parse(body) as { errors: Record<string, { type: string; message: string }> };
  const refusal = answer.errors[transaction.id];
  refusal.message = `${transaction.senderId}#${transaction.nonce} ${transaction.id.slice(-8)} Vote v${transaction.version} cannot be applied: ${name} is not operating a node on the network`;
  return JSON.stringify(answer);
}

const json = { "content-type": "application/json; charset=utf-8" };

/**
 * The node's answer for a transaction in a block (`GET /transactions/{id}`, which
 * `net.transactions.wait` polls): the first confirmed transaction of a recorded history page,
 * with the id of the transaction just submitted. Only its block matters to the wallet.
 */
function confirmedAnswer(id: string): Response {
  for (const answer of recorded.answers) {
    if (!/^\/wallets\/[^/?]+\/transactions\?/.test(answer.target)) continue;
    const confirmed = (JSON.parse(answer.body) as { data: { blockHeight?: number }[] }).data.find(record => record.blockHeight !== undefined);
    if (confirmed) return new Response(JSON.stringify({ data: { ...confirmed, id } }), { status: 200, headers: json });
  }
  throw new Error("the recording has no confirmed transaction");
}

/** A node's answer to a path it has nothing recorded for. */
function notFound(): Response {
  return new Response(JSON.stringify({ statusCode: 404, error: "Not Found", message: "Not found" }), { status: 404, headers: json });
}

/**
 * The node's answer for an address the chain has never seen: a fresh account, in the shape the
 * devnet gave for its genesis account before its first transaction.
 */
function freshAccount(address: string): Response {
  return new Response(JSON.stringify({ data: { address, balance: "0", nonce: "0", attributes: {}, votingFor: {} } }), { status: 200, headers: json });
}

/** An answer one byte larger than the most the SDK reads of an answer, 8 MiB. */
function oversizedAnswer(): Response {
  return new Response(new Uint8Array(8 * 1024 * 1024 + 1), { status: 200, headers: json });
}

/**
 * The node's refusal of a wallet id it cannot read, such as one of an address's length that is not
 * an address of the network: HTTP 422 with its API's error body.
 */
function unprocessableAnswer(): Response {
  return new Response(JSON.stringify({ statusCode: 422, error: "Unprocessable Entity", message: "Wallet not valid" }), { status: 422, headers: json });
}

/**
 * The node's answer to a request it could not serve: HTTP 500 with its API's error body, whose
 * message names no cause.
 */
function serverErrorAnswer(): Response {
  return new Response(JSON.stringify({ statusCode: 500, error: "Internal Server Error", message: "An internal server error occurred" }), { status: 500, headers: json });
}

/**
 * The recorded answer for an account, `answer`, with `vote` in place of the account's own vote,
 * written as the chain writes one: larger shares first, then by name, each share as a percentage
 * with the part of the balance it carries, rounded down; what those parts leave of the balance
 * goes one unit each to the first entries.
 */
function votingAccount(answer: Answer | undefined, vote: readonly VoteEntry[]): Response {
  if (!answer) throw new Error("the recording holds no account at this address");
  const body = JSON.parse(answer.body) as { data: { balance: string; votingFor: unknown } };
  const balance = BigInt(body.data.balance);
  const ordered = [...vote].sort((a, b) => b.basisPoints - a.basisPoints || (a.validator < b.validator ? -1 : a.validator > b.validator ? 1 : 0));
  const shares = ordered.map(entry => balance * BigInt(entry.basisPoints) / 10_000n);
  const left = balance - shares.reduce((sum, share) => sum + share, 0n);
  body.data.votingFor = Object.fromEntries(ordered.map((entry, index) => [entry.validator, { percent: entry.basisPoints / 100, votes: String(shares[index] + (BigInt(index) < left ? 1n : 0n)) }]));
  return new Response(JSON.stringify(body), { status: answer.status, headers: answer.headers });
}

/**
 * The recorded validator list, `answer`, with its second validator under the first one's address,
 * as a relay that lists one address twice.
 */
function repeatedAddressList(answer: Answer | undefined): Response {
  if (!answer) throw new Error("the recording holds no validator list at this target");
  const body = JSON.parse(answer.body) as { data: { address: string }[] };
  body.data[1].address = body.data[0].address;
  return new Response(JSON.stringify(body), { status: answer.status, headers: answer.headers });
}

/**
 * A node's answer to a listing with nothing on it, at `target`: as its API writes an empty list, one
 * page with no next or previous page, whose first and last links are page 1.
 */
function emptyPage(target: string): Response {
  const first = target.replace(/([?&]page=)\d+/, (_, key: string) => `${key}1`);
  return new Response(JSON.stringify({ meta: { totalCountIsEstimate: false, count: 0, pageCount: 1, totalCount: 0, next: null, previous: null, self: target, first, last: first }, data: [] }), { status: 200, headers: json });
}

/** How the replayed node differs from the recording. */
export type ReplayOptions = {
  /** How it answers a submission. */
  readonly submit?: SubmitAnswer;
  /**
   * The chain's crypto configuration it serves instead of the recorded one: a changed copy of
   * `recordedCryptoConfiguration()`, such as one with a milestone after the recorded height.
   */
  readonly configuration?: Record<string, unknown>;
  /** A target, such as `/wallets/{address}`, it answers with a body larger than 8 MiB. */
  readonly oversized?: string;
  /** A wallet lookup, `/wallets/{id}`, it refuses as its API refuses a wallet id it cannot read. */
  readonly unprocessable?: string;
  /** A target, such as `/wallets/{address}`, it answers as its API answers a request it could not serve. */
  readonly serverError?: string;
  /**
   * Recorded accounts it answers as voting for the given entries instead of their own vote, by
   * address (`votingAccount`).
   */
  readonly votes?: Readonly<Record<string, readonly VoteEntry[]>>;
  /**
   * Whether it lists the second recorded validator under the first one's address, as a relay that
   * lists one address twice (`repeatedAddressList`). The registrations and each validator's blocks,
   * which a vote snapshot's read (`VoteSnapshot.fromNode`) also lists and the recording does not
   * hold, are then empty pages, so that read ends with the validator list.
   */
  readonly repeatedAddress?: boolean;
};

/**
 * A `fetch`-like transport over the recording. `requests` lists what the SDK asked for, as
 * "METHOD /target", for assertions.
 */
export function replayTransport(options: ReplayOptions = {}) {
  const answers = new Map(recorded.answers.map(answer => [`${answer.method} ${answer.target}`, answer]));
  const requests: string[] = [];
  // Transactions this node accepted: they are in a block from the next read on.
  const accepted = new Set<string>();
  const transport = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    const target = url.slice(RELAY.length);
    requests.push(`${method} ${target}`);
    if (method === "POST" && target === "/transactions") {
      const answer = submissionAnswer(options.submit ?? "accepted", String(init?.body));
      if ((options.submit ?? "accepted") === "accepted") for (const id of submittedIds(String(init?.body))) accepted.add(id);
      return answer;
    }
    if (method === "GET" && target === "/node/configuration/crypto" && options.configuration) {
      return new Response(JSON.stringify({ data: options.configuration }), { status: 200, headers: json });
    }
    if (method === "GET" && target === options.oversized) return oversizedAnswer();
    if (method === "GET" && target === options.unprocessable) return unprocessableAnswer();
    if (method === "GET" && target === options.serverError) return serverErrorAnswer();
    if (method === "GET" && options.repeatedAddress) {
      if (target.startsWith("/delegates?")) return repeatedAddressList(answers.get(`${method} ${target}`));
      // The registrations (transaction type 2) and a validator's blocks.
      if (/^\/transactions\?(.*&)?type=2(&|$)/.test(target) || /^\/delegates\/[^/?]+\/blocks\?/.test(target)) return emptyPage(target);
    }
    const lookup = /^\/transactions\/([0-9a-f]{64})(\?|$)/.exec(target);
    if (method === "GET" && lookup && accepted.has(lookup[1])) return confirmedAnswer(lookup[1]);
    const answer = answers.get(`${method} ${target}`);
    const account = /^\/wallets\/([^/?]+)$/.exec(target);
    const vote = method === "GET" && account ? options.votes?.[decodeURIComponent(account[1])] : undefined;
    if (vote) return votingAccount(answer, vote);
    if (answer) return new Response(answer.body, { status: answer.status, headers: answer.headers });
    return method === "GET" && account ? freshAccount(decodeURIComponent(account[1])) : notFound();
  };
  return { transport, requests };
}

/** A network connected through the replay: the chain, rules and state of the recorded devnet. */
export async function recordedNetwork(options: ReplayOptions = {}): Promise<{ net: Network; requests: string[] }> {
  await init();
  const { transport, requests } = replayTransport(options);
  // No request budget: nothing is sent anywhere.
  const net = await connect(profiles.devnet({ relays: [RELAY] }), { transport, rateLimit: false });
  return { net, requests };
}

/** How the switchable node of `switchableNetwork` answers. */
export type NodeState = "up" | "down" | "reset";

/**
 * A network connected through the replay whose node can change under it: "down" fails every
 * request as `fetch` does when nothing listens on the relay's port, and "reset" answers as a devnet
 * reset behind the same relay, whose node configuration names the chain `served`. Otherwise it
 * differs from the recording as `options` say, as the node of `recordedNetwork` does.
 */
export async function switchableNetwork(options: ReplayOptions = {}): Promise<{ net: Network; node: { state: NodeState }; served: string; requests: string[] }> {
  await init();
  const { transport, requests } = replayTransport(options);
  const node: { state: NodeState } = { state: "up" };
  const served = "ab".repeat(32);
  const switchable: Transport = async (input, init) => {
    if (node.state === "down") throw new TypeError("fetch failed");
    const answer = await transport(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (node.state !== "reset" || url !== `${RELAY}/node/configuration`) return answer;
    const body = (await answer.text()).replace(/"nethash":"[0-9a-f]{64}"/, `"nethash":"${served}"`);
    return new Response(body, { status: answer.status, headers: answer.headers });
  };
  const net = await connect(profiles.devnet({ relays: [RELAY] }), { transport: switchable, rateLimit: false });
  return { net, node, served, requests };
}

/**
 * A block event as `net.watch` reports one when the node's height moves, for tests that drive the
 * watch themselves: the recording holds no block to read.
 */
export function blockEvent(): WatchEvent {
  return { type: "block", block: { id: "11".repeat(32), height: 55n, version: 0, producerPublicKey: `02${"22".repeat(32)}`, reward: 0n, donations: [], totalFee: 0n, burnedFee: 0n,
    totalAmount: 0n, producerEarned: 0n, transactionCount: 0, payloadHash: "33".repeat(32), payloadLength: 0, signature: "44".repeat(64), confirmations: 0n, time: { chain: 0n, unix: 0n } } };
}

/** The addresses whose account the recording holds; read them with `net.accounts.get`. */
export function recordedAddresses(): string[] {
  return recorded.answers.filter(answer => /^\/wallets\/[^/?]+$/.test(answer.target) && answer.status === 200).map(answer => answer.target.split("/")[2]);
}

/** The addresses whose first page of history the recording holds. */
export function recordedHistories(): string[] {
  return recorded.answers.filter(answer => /^\/wallets\/[^/?]+\/transactions\?page=1&/.test(answer.target)).map(answer => answer.target.split("/")[2]);
}

/**
 * The chain's crypto configuration as the devnet served it (`/node/configuration/crypto`'s `data`),
 * for tests that load a chain of their own with `Chain.load`, such as one with other fees.
 */
export function recordedCryptoConfiguration(): Record<string, unknown> {
  const answer = recorded.answers.find(entry => entry.method === "GET" && entry.target === "/node/configuration/crypto");
  if (!answer) throw new Error("the recording has no crypto configuration");
  return (JSON.parse(answer.body) as { data: Record<string, unknown> }).data;
}
