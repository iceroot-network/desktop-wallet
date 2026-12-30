// The shapes the wallet's pages read from a connected network. They are written out here by hand, from what
// `heartwoodNetwork.ts` builds and the pages use, so that the page depends on no package for them: no key,
// signature, address codec or classical type is described here, and nothing in this file exists at run time.
//
// `heartwoodNetwork.ts` is the only producer of a `Network`; it builds the members below over the node's
// current API (`heartwood.ts`) and hands them out as this type. Money is `bigint` in base units, ids and
// public keys are lowercase hex text.

/** Lowercase hexadecimal text. */
export type Hex = string;
/** An amount in base units of an asset. */
export type BaseUnits = bigint;

/** The id of an asset: the network's own asset is `ROOT`. */
export type AssetId = string & { readonly __assetId: true };

/** One page of a listing. */
export interface Page<T> {
  /** Block identity when the listing can be matched to another read at the same tip. */
  readonly block?: string;
  /** The items of this page, in the node's order. */
  readonly items: readonly T[];
  /** The page number, starting at 1. */
  readonly page: number;
  /** The number of pages the listing had when this page was served. */
  readonly pageCount: number;
  /** The number of items in the whole listing. */
  readonly total: bigint;
  /** Whether `total` is an estimate. */
  readonly totalIsEstimate: boolean;
  /** Whether a next page exists. */
  readonly hasNext: boolean;
  /** How many records of the page were left out because their shape is not known (a history page); absent when none was. */
  readonly skipped?: number;
  /** For a stamped history search, the indexer's height when it read this page. */
  readonly indexedHeight?: bigint;
}

/** Which page of a listing to read, and how many items it holds. */
export interface PageOptions {
  readonly page?: number;
  readonly limit?: number;
}

/** A relay may return fewer validators than requested. Resume at the offset it supplied. */
export interface ValidatorDirectoryPage extends Page<ValidatorInfo> {
  readonly nextOffset: number | null;
}

/** A balance of one asset. */
export interface Balance {
  readonly asset: AssetId;
  /** The amount in base units. */
  readonly amount: BaseUnits;
}

/** One entry of an account's vote: a validator name and its share in basis points. */
export interface VoteEntry {
  readonly validator: string;
  readonly basisPoints: number;
}

/** An account as the node sees it. */
export interface AccountInfo {
  /** The account's address. */
  readonly address: string;
  /** The nonce of the account's last transaction (0 for a fresh account). */
  readonly nonce: bigint;
  /** Balances per asset: one entry, the network's own asset. */
  readonly balances: readonly Balance[];
  /** The account's current vote, empty when it does not vote. */
  readonly vote: readonly VoteEntry[];
  /** The account's validator name, when it is a registered validator. */
  readonly validatorName?: string;
}

/** One recipient of a transfer, as the node reported it. */
export interface Payment {
  readonly address: string;
  readonly amount: BaseUnits;
}

/** The kind-specific content of a transaction the wallet can read. */
export type TxDetails =
  | { readonly kind: "transfer"; readonly recipients: readonly Payment[] }
  | { readonly kind: "vote"; readonly entries: readonly VoteEntry[] }
  | { readonly kind: "burn"; readonly amount: BaseUnits }
  | { readonly kind: "genesis"; readonly amount: BaseUnits }
  | { readonly kind: "register-second-key"; readonly publicKey: Hex }
  | { readonly kind: "register-validator"; readonly name: string }
  | { readonly kind: "resign-validator"; readonly resignation: "temporary" | "permanent" | "revoke" }
  | { readonly kind: "other"; readonly typeGroup: number; readonly typeId: number; readonly assetJson?: string };

/** Where a transaction stands. */
export type TxStatus = "pending" | "confirmed";
/** A transaction's direction relative to one account. */
export type TxDirection = "sent" | "received" | "to-self" | "other";

/** A point in chain time. */
export interface Timestamp {
  /** Seconds since the chain's epoch. */
  readonly chain: bigint;
  /** Seconds since the Unix epoch. */
  readonly unix: bigint;
}

/** The block that holds a confirmed transaction. */
export interface TxBlock {
  readonly id: Hex;
  readonly height: bigint;
  /** Confirmations when the node answered (1 in the node's last block). */
  readonly confirmations: bigint;
  /** The block's time, when the node reported it. */
  readonly time?: Timestamp;
}

/** A transaction as the pages read it in histories. */
export interface TxRecord {
  readonly id: Hex;
  readonly status: TxStatus;
  /** The block, when confirmed. */
  readonly block?: TxBlock;
  /** Direction relative to the account a history was requested for. */
  readonly direction?: TxDirection;
  readonly sender: string;
  readonly senderPublicKey: Hex;
  readonly nonce: bigint;
  /** The fee in base units. */
  readonly fee: BaseUnits;
  readonly memo?: string;
  readonly secondSigned: boolean;
  readonly version: number;
  readonly details: TxDetails;
}

/** A validator's standing. */
export type ValidatorStatus = "active" | "standby" | "resigned-temporary" | "resigned-permanent";

/** Details supplied only for a temporary resignation imposed by the network. */
export type ValidatorInactivity = { readonly lastRound: number; readonly earliestRevoke: number | null };

/** A registered validator. */
export interface ValidatorInfo {
  readonly name: string;
  readonly address: string;
  readonly publicKey: Hex;
  /** Rank by vote weight (1 is first), when ranked. */
  readonly rank?: number;
  readonly status: ValidatorStatus;
  readonly inactivity?: ValidatorInactivity;
  /** Total vote weight in base units. */
  readonly voteWeight: BaseUnits;
  /** Vote weight as a share of the supply, in basis points. */
  readonly voteShareBasisPoints: number;
  /** Number of voting accounts. */
  readonly voters: bigint;
  readonly production: { readonly produced: bigint; readonly missed: bigint; readonly productivityBasisPoints?: number };
  readonly earnings: { readonly rewards: BaseUnits; readonly fees: BaseUnits; readonly burnedFees: BaseUnits; readonly donations: BaseUnits; readonly total: BaseUnits };
  /** The node software version the validator last announced, if any. */
  readonly version?: string;
}

/** The node's own progress. */
export interface NodeStatus {
  readonly height: bigint;
  /** Null when the node did not report a boolean synchronization flag. */
  readonly synced: boolean | null;
  readonly blocksBehind: bigint;
  readonly chainTime: bigint;
}

/** The part of a block the watch reports. */
export interface BlockInfo {
  readonly id: Hex;
  readonly height: bigint;
}

/** An update of `Network.watch`. */
export type WatchEvent =
  | { readonly type: "block"; readonly block: BlockInfo }
  | { readonly type: "sync"; readonly height: bigint; readonly synced: boolean | null }
  | { readonly type: "transaction"; readonly transaction: TxRecord }
  | { readonly type: "error"; readonly error: unknown };

/** What `Network.watch` follows. */
export interface WatchFilter {
  readonly address?: string;
}

/** Options of `Network.watch`. */
export interface WatchOptions {
  /** Milliseconds between polls. */
  readonly intervalMs?: number;
  readonly signal?: AbortSignal;
}

/** A connected network, as far as the pages read it. */
export interface Network {
  /** The chain the network serves. */
  readonly chain: { readonly nethash: Hex; readonly chainId?: number; readonly name?: string; readonly hrp?: string };
  /** The network's own asset. */
  readonly token: { readonly assetId: AssetId; readonly name: string; readonly symbol: string; readonly decimals: number };
  /** What the network offers: `has("finality")` and the list of what it has. */
  readonly capabilities: { has(capability: string): boolean; list(): readonly string[] };
  /** The node's configuration when it was connected. */
  readonly configuration: { readonly blockTime: number };
  readonly node: {
    /** Reads the node's status; the network's height follows it. */
    status(): Promise<NodeStatus>;
    /** Reads the node's configuration again, refusing a node that now serves another chain. */
    configuration(): Promise<{ readonly blockTime: number }>;
  };
  /** The rules in force at the next block, as far as the pages read them. */
  readonly rules: { readonly maxAmount: bigint };
  readonly accounts: { get(address: string): Promise<AccountInfo> };
  readonly history: { forAccount(address: string, options?: PageOptions): Promise<Page<TxRecord>> };
  readonly validators: { list(options?: PageOptions & { readonly offset?: number }): Promise<ValidatorDirectoryPage> };
  /** The height of the node's last block, as last read. */
  readonly height: bigint;
  /** The synchronization report from the same read as height, if available. */
  readonly synced?: boolean | null;
  /** Reads the node's status, and follows its height. */
  refresh(): Promise<NodeStatus>;
  /** Follows the network by polling the node; returns a function that stops the watch. */
  watch(filter: WatchFilter, handler: (event: WatchEvent) => void, options?: WatchOptions): () => void;
}
