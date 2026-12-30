import { expect, test } from "vitest";
import { memoText } from './shared/wallet-ops/memoText';

test('a memo is shown exactly as signed: plain text unchanged, every character that cannot be seen written as its code point', () => {
  expect(memoText('rent for May: 1.5')).toBe('rent for May: 1.5');
  expect(memoText('two  spaces')).toBe('two  spaces');
  expect(memoText('a\nb')).toBe('a\u27E8U+000A\u27E9b');
  expect(memoText('a\tb\r')).toBe('a\u27E8U+0009\u27E9b\u27E8U+000D\u27E9');
  // Look-alikes differ: a no-break space, a zero-width space, a direction mark, a word joiner, a line separator.
  expect(memoText('a\u00A0b')).toBe('a\u27E8U+00A0\u27E9b');
  expect(memoText('a\u200Bb')).toBe('a\u27E8U+200B\u27E9b');
  expect(memoText('a\u202Eb')).toBe('a\u27E8U+202E\u27E9b');
  expect(memoText('a\u2028b')).toBe('a\u27E8U+2028\u27E9b');
  expect(memoText('\uFEFFx')).toBe('\u27E8U+FEFF\u27E9x');
  // A memo made only of invisible characters is not empty on screen.
  expect(memoText('\n')).not.toBe('');
  // Letters of any script and emoji are shown as they are.
  expect(memoText('Zahlung für Miete ✓ 🙂')).toBe('Zahlung für Miete ✓ 🙂');
});

// The refused code points of the asset specification (heartwood-core docs/spec/assets.md, section 3): 22 ranges, 4,245 code points.
const SPEC_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001F], [0x007F, 0x009F], [0x00AD, 0x00AD], [0x034F, 0x034F], [0x061C, 0x061C], [0x115F, 0x1160], [0x17B4, 0x17B5],
  [0x180B, 0x180F], [0x200B, 0x200F], [0x2028, 0x2029], [0x202A, 0x202E], [0x2060, 0x206F], [0x2800, 0x2800], [0x3164, 0x3164],
  [0xFE00, 0xFE0F], [0xFEFF, 0xFEFF], [0xFFA0, 0xFFA0], [0xFFF0, 0xFFF8], [0xFFF9, 0xFFFB], [0x1BCA0, 0x1BCA3], [0x1D173, 0x1D17A],
  [0xE0000, 0xE0FFF],
];

test('the specification table is the one this test holds: 22 ranges, 4,245 code points, its published hash', async () => {
  const text = SPEC_RANGES.map(([low, high]) => `${low.toString(16).toUpperCase()}-${high.toString(16).toUpperCase()}`).join(',');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  expect(Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')).toBe('a6f57794edb333bf75ed4061db1614a5d2f68e947e54c27e75b7849a5015b56b');
  expect(SPEC_RANGES.reduce((sum, [low, high]) => sum + high - low + 1, 0)).toBe(4245);
});

test('"42" followed by any code point of the specification table is never shown as "42" followed by that code point', () => {
  let checked = 0;
  for (const [low, high] of SPEC_RANGES) {
    for (let code = low; code <= high; code += 1) {
      const memo = `42${String.fromCodePoint(code)}`;
      const shown = memoText(memo);
      expect(shown).not.toBe(memo);
      expect(shown).not.toBe('42');
      expect(shown.startsWith('42⟨U+')).toBe(true);
      checked += 1;
    }
  }
  expect(checked).toBe(4245);
});

test('the invisible letters and marks that a category list misses are written as code points, and visible text is untouched', () => {
  for (const code of [0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x180B, 0x180C, 0x180D, 0x180F, 0x2800, 0x3164, 0xFE00, 0xFE0F, 0xFFA0, 0xFFF0, 0xE0100]) {
    const text = String.fromCodePoint(code);
    expect(memoText(`42${text}`)).toBe(`42⟨U+${code.toString(16).toUpperCase().padStart(4, '0')}⟩`);
  }
  expect(memoText('Hello, world 123 ñ é 日本語 é')).toBe('Hello, world 123 ñ é 日本語 é');
});
