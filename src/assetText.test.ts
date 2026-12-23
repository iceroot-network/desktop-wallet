import { expect, test } from "vitest";
import { lookAlikeWarning, lookAlikes, NATIVE_ASSET_ID, resemblesCoin, shortAssetId, valueText } from './shared/wallet-ops/assetText';

const FAKE = { id: 'cc'.repeat(32), symbol: 'ROOT' };
const COIN = { id: NATIVE_ASSET_ID, symbol: 'ROOT' };

test('the coin is written with the ticker alone and any other asset says whose name it is and which asset it is', () => {
  expect(valueText(COIN, 'ROOT', '1000')).toBe('1000 ROOT');
  expect(valueText(COIN, 'tROOT', '1000')).toBe('1000 tROOT');
  expect(valueText(FAKE, 'ROOT', '1000')).toBe('1000 ROOT (asset cccc…cccc, named by its creator)');
  expect(valueText(FAKE, 'ROOT', '1000')).not.toBe(valueText(COIN, 'ROOT', '1000'));
  expect(shortAssetId('0123456789abcdef'.repeat(4))).toBe('0123…cdef');
});

test('a symbol that equals or resembles the coin ticker is found: case, 0 for O, 1 for I or L, trailing digits', () => {
  for (const symbol of ['ROOT', 'root', 'R00T', 'R0OT', 'ROOT1', 'ROOT12', 'R00T7']) expect(resemblesCoin(symbol, 'ROOT')).toBe(true);
  for (const symbol of ['TROOT', 'troot', 'TR00T', 'TROOT1', 'ROOT']) expect(resemblesCoin(symbol, 'tROOT')).toBe(true);
  for (const symbol of ['GLD', 'RUBY', 'ROT', 'ROOTS', 'BOOT', 'TOOR', 'ROOTX']) expect(resemblesCoin(symbol, 'ROOT')).toBe(false);
  expect(resemblesCoin('R1OT', 'RIOT')).toBe(true);
  expect(resemblesCoin('R1OT', 'RLOT')).toBe(true);
});

test('the coin itself is never a look-alike; a fake ROOT, TROOT and R00T each raise the warning, with both ids', () => {
  expect(lookAlikes([COIN, { id: 'ee'.repeat(32), symbol: 'GLD' }], 'ROOT')).toEqual([]);
  expect(lookAlikeWarning([COIN, { id: 'ee'.repeat(32), symbol: 'GLD' }], 'ROOT')).toBeNull();
  for (const [symbol, ticker] of [['ROOT', 'ROOT'], ['R00T', 'ROOT'], ['ROOT1', 'ROOT'], ['TROOT', 'tROOT'], ['ROOT', 'tROOT']] as const) {
    const warning = lookAlikeWarning([COIN, { id: FAKE.id, symbol }], ticker)!;
    expect(warning).toContain("This is not the network's coin");
    expect(warning).toContain(`The coin is shown as ${ticker} (asset id 0000…0000)`);
    expect(warning).toContain('cccc…cccc');
  }
});
