/** Validator vote rules shared by the demo vote editor and the demo fixture. */
export const VOTE_MIN_VALIDATORS = 20;
export const VOTE_MAX_VALIDATORS = 53;
/** At most 500 basis points, 5 % of the voter's weight, for any one validator. */
export const VOTE_MAX_SHARE = 500;
export const VOTE_TOTAL = 10_000;

export type VoteEntry = { validatorId: string; basisPoints: number };

/** Explains why a vote is invalid, or returns null. An empty vote withdraws the current vote. */
export function voteProblem(entries: VoteEntry[], validatorIds?: ReadonlySet<string>): string | null {
  if (!entries.length) return null;
  if (entries.length < VOTE_MIN_VALIDATORS) return `Choose at least ${VOTE_MIN_VALIDATORS} validators. No validator can receive more than 5% of your vote.`;
  if (entries.length > VOTE_MAX_VALIDATORS) return `A vote names at most ${VOTE_MAX_VALIDATORS} validators.`;
  if (new Set(entries.map(entry => entry.validatorId)).size !== entries.length) return "Each validator can appear only once in a vote.";
  if (validatorIds && entries.some(entry => !validatorIds.has(entry.validatorId))) return "Choose validators from the directory.";
  if (entries.some(entry => !Number.isInteger(entry.basisPoints) || entry.basisPoints < 1 || entry.basisPoints > VOTE_MAX_SHARE)) return "No validator can receive more than 5% of your vote.";
  if (entries.reduce((sum, entry) => sum + entry.basisPoints, 0) !== VOTE_TOTAL) return "The shares of a vote must add up to 100%.";
  return null;
}

/** Splits a vote evenly in whole basis points; the first validators take any remainder. */
export function evenVote(validatorIds: string[]): VoteEntry[] {
  if (!validatorIds.length) return [];
  const share = Math.floor(VOTE_TOTAL / validatorIds.length);
  const remainder = VOTE_TOTAL - share * validatorIds.length;
  return validatorIds.map((validatorId, index) => ({ validatorId, basisPoints: share + (index < remainder ? 1 : 0) }));
}

export function sameVote(a: VoteEntry[], b: VoteEntry[]): boolean {
  if (a.length !== b.length) return false;
  const shares = new Map(a.map(entry => [entry.validatorId, entry.basisPoints]));
  return b.every(entry => shares.get(entry.validatorId) === entry.basisPoints);
}

export const formatShare = (basisPoints: number) => `${basisPoints / 100}%`;

/** "5% each", or the range when an even split leaves a remainder. */
export function shareSummary(entries: VoteEntry[]): string {
  const shares = entries.map(entry => entry.basisPoints);
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  return low === high ? `${formatShare(low)} each` : `${formatShare(low)} to ${formatShare(high)} each`;
}
