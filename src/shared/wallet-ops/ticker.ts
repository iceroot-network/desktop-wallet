// The name the wallet shows for the network's own coin.
//
// The chain, the node API, the SDK and the protocol documents call the coin "ROOT" on every network, and the wallet
// keeps reading that word from them (the API's symbol is how the wallet checks that a node uses the coin it knows).
// The test network's coin is shown as "tROOT" so that nobody takes it for the real coin. Only what the holder reads
// changes: this one function decides it, from the chain the app is connected to, and never from a symbol string.
//
// A user-created asset is never renamed: only the native asset (id 000...0) is written with this ticker.

/** The word the chain, the node API and the SDK use for the native coin on every network. */
export const NATIVE_SYMBOL = 'ROOT';
/** What the wallet shows for the native coin of the test network. */
export const TESTNET_TICKER = 'tROOT';
/** The chain id of the public test network (`PRESETS.testnet.chainId`). */
export const TESTNET_CHAIN_ID = '17668';
/** The name the test network's configuration gives itself. */
export const TESTNET_NAME = 'testnet';

/**
 * What the app knows of the chain it is connected to. `chainId` is decided first (a number or decimal text); the
 * configuration's `name` and the preset's `kind` are read only while the chain id is not known.
 */
export type ChainRef = {
  readonly chainId?: number | string | bigint | null;
  readonly name?: string | null;
  /** The name a transaction preview states (`preview.network`). */
  readonly network?: string | null;
  /** The saved network setting's kind (`testnet` is the Testnet preset, which pins chain 17668). */
  readonly kind?: string | null;
};
/** A connected network (`Network.chain`) or a saved setting carrying its pinned chain. */
export type ChainSource = ChainRef | { readonly chain?: ChainRef | null } | null | undefined;

function refOf(source: ChainSource): ChainRef | null {
  if (source === null || source === undefined) return null;
  const ref = 'chain' in source ? source.chain : source as ChainRef;
  return ref ?? null;
}

function chainIdOf(source: ChainSource): string | undefined {
  const id = refOf(source)?.chainId;
  return id === undefined || id === null || String(id) === '' ? undefined : String(id);
}

function namedTestnet(source: ChainSource): boolean {
  const ref = refOf(source);
  return ref !== null && (ref.name === TESTNET_NAME || ref.network === TESTNET_NAME || ref.kind === TESTNET_NAME);
}

/**
 * Whether the chain is the public test network. The first source that states a chain id decides, by that id alone; while
 * no source does, a source named "testnet" (by its configuration's name or by the Testnet preset's kind) counts.
 */
export function isTestnet(source?: ChainSource, fallback?: ChainSource): boolean {
  const id = chainIdOf(source) ?? chainIdOf(fallback);
  return id !== undefined ? id === TESTNET_CHAIN_ID : namedTestnet(source) || namedTestnet(fallback);
}

/**
 * The ticker to show for the network's own coin: "tROOT" on the test network, "ROOT" on mainnet, devnet and anything else.
 * `fallback` is read only while `source` does not state a chain id (a saved setting beside a connected network).
 */
export function nativeTicker(source?: ChainSource, fallback?: ChainSource): string {
  return isTestnet(source, fallback) ? TESTNET_TICKER : NATIVE_SYMBOL;
}
