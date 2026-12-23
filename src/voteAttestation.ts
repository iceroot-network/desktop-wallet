import { addressProblemFor } from "./heartwood";
import { PqError } from "./shared/wallet-ops/errors";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import type { Phase } from "./pqSentences";
import type { VoteCandidate } from "./validatorReads";

export function voteBlocked(candidate: VoteCandidate): boolean {
  return candidate.voteOffline ?? !!candidate.noAttestation;
}

export function voteUnavailableMessage(names: readonly string[]): string {
  const target = names.length === 1 ? "the validator" : "the validators";
  return `The relay would reject this vote for ${names.join(", ")}. Remove ${target} or try again later.`;
}

export type VoteRefusal = (validator: unknown) => Promise<string>;

/** Supply the vote's context before the shared session turns an error into text.
 * The session still handles signed retries and any earlier uncertain submission. */
export function votePlatform(platform: WalletPlatform, onRefusal: VoteRefusal): WalletPlatform {
  return {
    ...platform,
    async command<T>(name: string, args: Record<string, unknown>, phase?: Phase) {
      try {
        return await platform.command<T>(name, args, phase);
      } catch (error) {
        if (name === "id_signed_submit" && error instanceof PqError &&
            error.code === "NotSent" && error.details.refusal === "validator_offline") {
          throw new PqError(error.code, await onRefusal(error.details.validator), error.details);
        }
        throw error;
      }
    },
  };
}

export function offlineVoteMessage(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} has not confirmed it is online (no recent attestation), so the network does not accept votes for it right now. Remove it from your vote or try later.`;
  if (names.length > 1) return `The network refused this vote. No recent attestation was found for ${names.join(", ")}. Remove them from your vote or try later.`;
  return "The network refused this vote because a validator has not confirmed it is online. The network did not identify which one. Check your selection or try later.";
}

/** Prefer an explicit identity. Some relays return only details.refusal. In that
 * case show the selected candidates the fresh list flags, in vote order. */
export function refusedVote(validator: unknown, names: readonly string[], candidates: readonly VoteCandidate[]) {
  const selected = candidates.filter(candidate => names.includes(candidate.name));
  const match = selected.find(item => item.name === validator || item.address === validator);
  const known = match?.name ?? (names.length === 1 ? names[0] : null);
  if (known) return { flagged: [known], message: offlineVoteMessage([known]) };
  if (typeof validator === "string" && /^(t?ice)1/.test(validator) &&
      addressProblemFor(validator, validator.startsWith("tice") ? "tice" : "ice") === null) {
    return { flagged: [], message: offlineVoteMessage([validator]) };
  }
  const flagged = names.filter(name => selected.some(item => item.name === name && voteBlocked(item)));
  return { flagged, message: offlineVoteMessage(flagged) };
}
