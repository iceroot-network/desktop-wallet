// Fixed sample for the create-wallet walkthrough. The words fail the BIP39 checksum on purpose,
// so no wallet imports them. The app never stores them and derives no key or address from them;
// Copy to clipboard hands them to the system clipboard.
export const samplePhrase = [
  "river", "canal", "orbit", "glance", "harbor", "velvet", "meadow", "lamp",
  "frost", "pilot", "canyon", "echo", "bamboo", "silver", "anchor", "tunnel",
  "violin", "maple", "ocean", "cradle", "sunset", "pepper", "island", "garden"
] as const;

/** Zero-based positions the verify step leaves empty (words 7, 10 and 22). */
export const verifySlots = [6, 9, 21] as const;

/** The verify step's word bank: the three missing words and three decoys. */
export const verifyBank = ["pilot", "meadow", "pepper", "wonder", "pencil", "knife"] as const;

export type Placements = Partial<Record<number, string>>;

export function placementsComplete(placements: Placements): boolean {
  return verifySlots.every(slot => placements[slot] !== undefined);
}

export function placementsCorrect(placements: Placements): boolean {
  return verifySlots.every(slot => placements[slot] === samplePhrase[slot]);
}
