// The verify step of a new recovery phrase: after writing the words down, the holder places three
// missing words from a bank that also holds three other words. Nothing here is stored, and the
// words never leave the create-wallet screen.

/** The positions (0-based, ascending) left empty, and the word bank. */
export type VerifyChallenge = { readonly slots: readonly number[]; readonly bank: readonly string[] };

function randomBelow(limit: number): number {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0] % limit;
}

/**
 * Three positions of `words`, each with a different word, and a bank of those three words and
 * three `candidates` that are not in the phrase. The candidates are the words of another new
 * phrase, so the decoys look like phrase words. The bank is in alphabetical order, so its order
 * says nothing about which words are right.
 */
export function verifyChallenge(words: readonly string[], candidates: readonly string[]): VerifyChallenge {
  if (new Set(words).size < 3) throw new Error("A recovery phrase to verify needs three different words.");
  const slots: number[] = [];
  const picked = new Set<string>();
  while (slots.length < 3) {
    const at = randomBelow(words.length);
    if (!picked.has(words[at])) { picked.add(words[at]); slots.push(at); }
  }
  const inPhrase = new Set(words);
  const decoys = [...new Set(candidates)].filter(word => !inPhrase.has(word)).slice(0, 3);
  return { slots: slots.sort((a, b) => a - b), bank: [...picked, ...decoys].sort() };
}

export type Placements = Partial<Record<number, string>>;

export function placementsComplete(slots: readonly number[], placements: Placements): boolean {
  return slots.every(slot => placements[slot] !== undefined);
}

export function placementsCorrect(words: readonly string[], slots: readonly number[], placements: Placements): boolean {
  return slots.every(slot => placements[slot] === words[slot]);
}
