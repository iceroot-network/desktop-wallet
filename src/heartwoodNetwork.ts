// A connected network of the current IceRoot API, in the shape the wallet's pages read.
//
// The pages read a `Network` of the SDK (balances, history, validators, the height and a watch of
// new blocks). SDK 0.1.0 speaks an older route set, so on the networks of `networks.ts` this file
// gives the pages the same members from `heartwood.ts`. It covers the reads only. Everything that
// builds or signs a transaction is absent here on purpose: signing on these networks waits for the
// post-quantum SDK, and `signingAvailable` (signing.ts) is false for them, so no page offers it.
//
// Desktop and tests alike: the transport is a parameter of `HeartwoodReader`.

import type { AccountInfo, AssetId, Network, Page, PageOptions, TxRecord, ValidatorDirectoryPage, ValidatorInfo } from "./chainTypes";
import { ChainError, HeartwoodReader, ROOT_TOKEN, nodePost, type AccountState, type ChainConfiguration, type HistoryEntry, type Post, type RelayStatus, type ValidatorEntry } from "./heartwood";
import { NetworkMismatch } from "./iceRootErrors";
import { indexerOf, PRESET_ENDPOINTS, type NodeBase } from "./networks";
import { presetPinProblem } from "./shared/wallet-ops/networks";

/** The network's own asset, ROOT, as the pages name an asset. */
const ROOT_ASSET = "ROOT" as AssetId;

/** What a Heartwood connection keeps besides the reader. */
export type HeartwoodState = {
  readonly reader: HeartwoodReader;
  readonly config: ChainConfiguration;
  /** The newest status read; updated by every read of the height. */
  status: RelayStatus;
};

const states = new WeakMap<object, HeartwoodState>();

/** The Heartwood side of `net`, or null for a connection of the SDK. */
export function heartwoodOf(net: object): HeartwoodState | null {
  return states.get(net) ?? null;
}

/** The network setting as the connection needs it: addresses and the pin. */
export type HeartwoodSetting = {
  readonly relay: NodeBase;
  readonly indexer?: NodeBase;
  /** The genesis hash pinned on first contact. */
  readonly nethash?: string;
  /** The chain id pinned on first contact, as decimal text. */
  readonly chainId?: string;
};

/** A change of chain behind a pinned profile: `reason` is `chain-id` or `nethash`. */
function mismatch(reason: "chain-id" | "nethash", expected: string, actual: string): NetworkMismatch {
  return new NetworkMismatch(reason === "chain-id" ? "The node serves another chain id than the pinned one." : "The node serves another chain than the pinned one.", { reason, expected, actual });
}

/** Refuses an answer of another chain than `config`'s, and a pinned identity that differs. */
function checkPin(setting: HeartwoodSetting, config: ChainConfiguration): void {
  if (setting.chainId !== undefined && setting.chainId !== String(config.chainId)) throw mismatch("chain-id", setting.chainId, String(config.chainId));
  if (setting.nethash !== undefined && setting.nethash !== config.genesisHash) throw mismatch("nethash", setting.nethash, config.genesisHash);
}

/** The published DNS endpoints have fixed identities before a profile is saved. */
function checkPreset(relay: NodeBase, config: ChainConfiguration): void {
  const preset = Object.values(PRESET_ENDPOINTS).find(entry => entry?.relay === relay);
  const pin = preset?.pin;
  if (pin && pin.chainId !== String(config.chainId)) throw mismatch("chain-id", pin.chainId, String(config.chainId));
  const problem = presetPinProblem(pin, config);
  if (problem !== null) throw new NetworkMismatch(problem, { reason: "preset" });
}

/** The result of reading a node before the holder confirms it, and of connecting. */
export type NodeLook = {
  readonly config: ChainConfiguration;
  readonly status: RelayStatus;
  /** The indexer's indexed height and state; null when it could not be read. */
  readonly indexer: { readonly height: number; readonly state: string } | null;
  readonly indexerProblem: string | null;
};

/**
 * Reads a node's configuration and status, and the indexer's status, and checks that they are
 * one chain. Used for the picker's confirm step and by `openHeartwood`. A relay and an indexer of
 * different chains, or an indexer whose relay is of another chain, is `NetworkMismatch`.
 */
export async function lookAtNode(setting: HeartwoodSetting, post: Post = nodePost): Promise<{ look: NodeLook; reader: HeartwoodReader }> {
  const indexer = setting.indexer ?? indexerOf(setting);
  const reader = new HeartwoodReader({ relay: setting.relay, indexer }, post);
  const config = await reader.configuration();
  checkPreset(setting.relay, config);
  const status = await reader.status();
  if (status.chainId !== config.chainId || status.genesisHash !== config.genesisHash) throw new ChainError("wrong-chain", "The node answered for two different chains.");
  let look: NodeLook["indexer"] = null;
  let problem: string | null = null;
  try {
    const seen = await reader.indexerStatus();
    if (seen.chainId !== config.chainId || seen.genesisHash !== config.genesisHash || seen.state === "chain_mismatch") problem = "The indexer follows another chain than the node.";
    else look = { height: seen.indexedHeight, state: seen.state };
  } catch (error) {
    problem = error instanceof ChainError ? "The indexer did not answer." : "The indexer could not be read.";
  }
  return { look: { config, status, indexer: look, indexerProblem: problem }, reader };
}

/**
 * Connects: reads the chain, checks it against the pin, and returns the network the pages read.
 * With no pin the caller stores the returned identity (lifecycle.ts, `connectProfile`).
 */
export async function openHeartwood(setting: HeartwoodSetting, post: Post = nodePost): Promise<{ net: Network; nethash: string; chainId: string }> {
  const { look, reader } = await lookAtNode(setting, post);
  checkPin(setting, look.config);
  // An indexer that cannot be read is a failure to connect: history and blocks come from it.
  if (look.indexerProblem !== null) throw new ChainError("unavailable", look.indexerProblem);
  const state: HeartwoodState = { reader, config: look.config, status: look.status };
  const net = buildNetwork(state, setting);
  states.set(net, state);
  return { net, nethash: look.config.genesisHash, chainId: String(look.config.chainId) };
}

function nodeStatus(status: RelayStatus) {
  return { height: BigInt(status.height), synced: status.synced, blocksBehind: 0n, chainTime: BigInt(Math.floor(status.timestampMs / 1000)) };
}

function accountInfo(state: AccountState): AccountInfo {
  const info = {
    address: state.address,
    nonce: state.nonce,
    balances: [{ asset: ROOT_ASSET, amount: state.balance }],
    vote: state.vote ?? [],
    ...(state.validatorName ? { validatorName: state.validatorName } : {}),
    heartwood: state,
  };
  return info as unknown as AccountInfo;
}

/** The account details of a read, for the pages that show them; null for an SDK account. */
export function accountDetails(info: AccountInfo): AccountState | null {
  const found = (info as unknown as { heartwood?: AccountState }).heartwood;
  return found ?? null;
}

/** Older account views have only the validator name. */
export function canVote(info: AccountInfo): boolean {
  return accountDetails(info)?.canVote ?? !info.validatorName;
}

function txRecord(entry: HistoryEntry): TxRecord {
  const record = {
    id: entry.id,
    status: "confirmed",
    block: { id: entry.blockId, height: BigInt(entry.height), confirmations: BigInt(entry.confirmations ?? 1) },
    direction: entry.direction,
    sender: entry.sender,
    senderPublicKey: "",
    nonce: entry.nonce,
    fee: entry.fee,
    memo: entry.memo === "" ? undefined : entry.memo,
    secondSigned: false,
    version: 1,
    details: entry.type === "TRANSFER"
      ? { kind: "transfer", recipients: entry.payments.map(payment => ({ address: payment.address, amount: payment.amount })) }
      : entry.type === "BURN" && entry.amount !== undefined ? { kind: "burn", amount: entry.amount }
      : entry.type === "GENESIS_ISSUE" && entry.amount !== undefined ? { kind: "genesis", amount: entry.amount }
      : entry.resignation ? { kind: "resign-validator", resignation: entry.resignation }
      : { kind: "other", typeGroup: 0, typeId: 0, typeName: entry.type },
    typeName: entry.type,
    finalized: entry.finalized,
    ...(entry.asset ? { asset: entry.asset } : {}),
    ...(entry.credit ? { credit: entry.credit } : {}),
  };
  return record as unknown as TxRecord;
}

/** What a block paid the account (a block-level record: the producer's payout and the donations), or null for a transaction. */
export function recordCredit(record: TxRecord): { readonly reward: bigint; readonly donation: bigint } | null {
  const value = (record as unknown as { credit?: { readonly reward: bigint; readonly donation: bigint } }).credit;
  return value ?? null;
}

/** The custom native asset carried by a non-ROOT transfer or burn, or null for ROOT. */
export function recordAsset(record: TxRecord): { readonly id: string; readonly symbol: string; readonly decimals: number } | null {
  const value = (record as unknown as { asset?: { readonly id: string; readonly symbol: string; readonly decimals: number } }).asset;
  return value ?? null;
}

/** The finality of a history record: true, false, or null on a network without finality. */
export function recordFinality(record: TxRecord): boolean | null {
  const value = (record as unknown as { finalized?: boolean | null }).finalized;
  return value === undefined ? null : value;
}

function validatorInfo(entry: ValidatorEntry): ValidatorInfo {
  const info = {
    name: entry.name,
    address: entry.address,
    publicKey: "",
    rank: entry.rank ?? undefined,
    status: entry.status === "active" ? "active" : entry.status === "resigned_temporary" ? "resigned-temporary" : "resigned-permanent",
    inactivity: entry.inactivity,
    voteWeight: entry.voteWeight,
    voteShareBasisPoints: 0,
    voters: BigInt(entry.voters),
    production: { produced: 0n, missed: 0n },
    earnings: { rewards: 0n, fees: 0n, burnedFees: 0n, donations: 0n, total: 0n },
    version: entry.softwareVersion ?? undefined,
  };
  return info as unknown as ValidatorInfo;
}

function page<T>(items: readonly T[], pageNumber: number, limit: number, total: number, next: number | null, skipped = 0): Page<T> {
  return { items, page: pageNumber, pageCount: Math.max(1, Math.ceil(total / limit)), total: BigInt(total), totalIsEstimate: false, hasNext: next !== null, ...(skipped > 0 ? { skipped } : {}) };
}

/** The members of `Network` that the pages read, over `state`. */
function buildNetwork(state: HeartwoodState, setting: HeartwoodSetting): Network {
  const { reader, config } = state;
  const intervalMs = Math.max(1_000, Math.min(config.blockTime, 600) * 1_000);
  const finality = () => state.status.finalizedHeight !== null;
  const read = async () => {
    const status = await reader.status();
    if (status.chainId !== config.chainId) throw mismatch("chain-id", String(config.chainId), String(status.chainId));
    if (status.genesisHash !== config.genesisHash) throw mismatch("nethash", config.genesisHash, status.genesisHash);
    state.status = status;
    return nodeStatus(status);
  };
  const net = {
    profile: { relays: [setting.relay] },
    chain: { nethash: config.genesisHash, chainId: config.chainId, name: config.name, hrp: config.hrp },
    token: { assetId: ROOT_ASSET, name: ROOT_TOKEN.symbol, symbol: ROOT_TOKEN.symbol, decimals: ROOT_TOKEN.decimals },
    capabilities: { has: (capability: string) => capability === "finality" && finality(), list: () => (finality() ? ["finality"] : []) },
    configuration: { blockTime: config.blockTime },
    node: {
      status: read,
      configuration: async () => {
        const now = await new HeartwoodReader(reader.target, reader.post).configuration();
        checkPreset(setting.relay, now);
        checkPin({ relay: setting.relay, nethash: config.genesisHash, chainId: String(config.chainId) }, now);
        return { blockTime: now.blockTime };
      },
      cryptoConfiguration: async () => { throw new ChainError("unavailable", "Not available on this network."); },
    },
    rules: { height: state.status.height + 1, maxAmount: (1n << 128n) - 1n, resignation: { blocksBeforeRevoke: 106 } },
    accounts: { get: async (address: string) => accountInfo(await reader.account(String(address))) },
    history: {
      forAccount: async (address: string, options: { page?: number; limit?: number } = {}) => {
        const limit = Math.min(options.limit ?? 25, 100);
        const number = Math.max(1, options.page ?? 1);
        const result = await reader.history(String(address), (number - 1) * limit, limit);
        const listing = page(result.entries.map(txRecord), number, limit, result.total, result.nextOffset, result.skipped);
        return result.indexedHeight === undefined ? listing : { ...listing, indexedHeight: BigInt(result.indexedHeight) };
      },
    },
    validators: {
      list: async (options: PageOptions & { offset?: number } = {}): Promise<ValidatorDirectoryPage> => {
        const limit = Math.min(options.limit ?? 100, 100);
        const number = Math.max(1, options.page ?? 1);
        const result = await reader.validators(options.offset ?? (number - 1) * limit, limit);
        const listing = page(result.validators.map(validatorInfo), number, limit, result.total, result.nextOffset);
        return { ...listing, block: result.block, nextOffset: result.nextOffset };
      },
    },
    get height() { return BigInt(state.status.height); },
    get synced() { return state.status.synced; },
    refresh: read,
    watch(_filter: unknown, handler: (event: unknown) => void, options: { intervalMs?: number } = {}) {
      let last = state.status.height;
      let stopped = false;
      let busy = false;
      const timer = setInterval(() => {
        if (busy || stopped) return;
        busy = true;
        const previousSync = state.status.synced;
        read().then(
          status => {
            if (stopped) return;
            if (Number(status.height) > last) {
              last = Number(status.height);
              handler({ type: "block", block: { height: status.height, id: state.status.hash } });
            } else if (Number(status.height) === last && status.synced !== previousSync) {
              // A change at the same tip updates the chip without another wallet read.
              handler({ type: "sync", height: status.height, synced: status.synced });
            }
          },
          (error: unknown) => { if (!stopped) handler({ type: "error", error }); },
        ).finally(() => { busy = false; });
      }, options.intervalMs ?? intervalMs);
      return () => { stopped = true; clearInterval(timer); };
    },
  };
  return net as unknown as Network;
}
