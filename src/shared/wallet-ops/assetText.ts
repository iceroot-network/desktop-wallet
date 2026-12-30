// How an amount of an asset is worded on a review, so that an asset made by a holder never reads like the network's own coin.
//
// An asset's symbol is chosen by its creator and is not unique, so the symbol alone says nothing about which asset it is. The
// network's own coin (asset id 000...0) is written with the ticker and nothing else. Any other asset is written with the
// symbol it was made with, a short form of its id and the words "named by its creator". A symbol that equals or only
// resembles the coin's ticker (other case, a zero for the letter O, a digit for the letter I or L, trailing digits) also
// raises a warning that the holder confirms before signing.

/** The id of the network's own coin. */
export const NATIVE_ASSET_ID = '0'.repeat(64);
/** The word the chain, the node API and the SDK use for the coin on every network. */
const COIN_WORD = 'ROOT';

export type ShownAsset = { readonly id: string; readonly symbol: string };

/** The first and the last four digits of an asset id, `cccc…cccc`. The full id always stays on the review as well. */
export const shortAssetId = (id: string): string => (id.length > 9 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id);

const isNative = (asset: ShownAsset): boolean => asset.id === NATIVE_ASSET_ID;

/** `amount` followed by what it is of: the ticker for the coin, symbol + short id + "named by its creator" for any other asset. */
export function valueText(asset: ShownAsset, ticker: string, amount: string): string {
  if (isNative(asset)) return `${amount} ${ticker}`;
  return `${amount} ${asset.symbol} (asset ${shortAssetId(asset.id)}, named by its creator)`;
}

// The spellings compared: upper case, trailing digits dropped, 0 read as O, and 1 read as I or as L.
function spellings(symbol: string): string[] {
  const base = symbol.toUpperCase().replace(/[0-9]+$/u, '').replaceAll('0', 'O');
  return [base.replaceAll('1', 'I'), base.replaceAll('1', 'L')];
}

/** Whether a symbol equals the coin's ticker or looks like it (case, 0 for O, 1 for I or L, trailing digits). */
export function resemblesCoin(symbol: string, ticker: string): boolean {
  const own = new Set(spellings(symbol));
  return [ticker, COIN_WORD].some(word => spellings(word).some(spelling => own.has(spelling)));
}

/** The assets of a review, other than the coin itself, whose symbol equals or resembles the coin's ticker. */
export function lookAlikes(assets: readonly ShownAsset[], ticker: string): ShownAsset[] {
  return assets.filter(asset => !isNative(asset) && resemblesCoin(asset.symbol, ticker));
}

/** The sentence a review shows for an asset that reads like the coin; null when nothing on the review does. */
export function lookAlikeWarning(assets: readonly ShownAsset[], ticker: string): string | null {
  const found = lookAlikes(assets, ticker);
  if (found.length === 0) return null;
  const names = [...new Set(found.map(asset => `${asset.symbol} (asset id ${shortAssetId(asset.id)})`))].join(', ');
  return `This is not the network's coin. The coin is shown as ${ticker} (asset id ${shortAssetId(NATIVE_ASSET_ID)}). `
    + `${names} was named by its creator and is a different asset. Compare the full asset ids before you go on.`;
}

/** The words next to the box the holder ticks to go on past that warning. */
export const LOOK_ALIKE_CONFIRM = 'I checked the asset ids. I know this is not the network’s coin.';
