import type { HeartwoodReader } from "./heartwood";
import * as shared from "./shared/wallet-ops/pqSend";
import { walletPlatform } from "./walletPlatform";
import type { TxState } from "./shared/wallet-ops/pqSend";

export {
  formKey, isSettled, previewProblem, sendNeedsNewDraft, sendOutcomeUnknown, sendWasAdmitted, stateText, trustedChain, TRANSFER_LIMITS,
  type Output, type PqLink, type TransferEntry, type TransferPreview, type TxState,
} from "./shared/wallet-ops/pqSend";

// Keep the desktop flow's validation and lock order while using the shared SDK commands.
export const openLink = (profileId: string) => shared.openLink(walletPlatform, profileId);
export const closeLink = (link: number) => shared.closeLink(walletPlatform, link);
export const formatBaseUnits = (baseUnits: string) => shared.formatBaseUnits(walletPlatform, baseUnits);
export const transferOutputs = (entries: readonly shared.TransferEntry[], addressCheck: (text: string) => string | null) =>
  shared.transferOutputs(walletPlatform, entries, addressCheck);
export const draftTransfer = (link: number, key: number, outputs: readonly shared.Output[], memo: string) =>
  shared.draftTransfer(walletPlatform, link, key, outputs, memo);
export const releaseDraft = (draft: number) => shared.releaseDraft(walletPlatform, draft);
export const signDraft = (draft: number) => shared.signDraft(walletPlatform, draft);
export const submitSigned = (signed: number) => shared.submitSigned(walletPlatform, signed);
export const releaseSigned = (signed: number) => shared.releaseSigned(walletPlatform, signed);

const HISTORY_PAGE_SIZE = 25;
const MAX_HISTORY_PAGES = 4;

/** Reads where transaction `id` of `address` stands across up to 4 recent history pages (100 entries): not found, in a block, or final. */
export async function transactionState(reader: Pick<HeartwoodReader, "history">, address: string, id: string): Promise<TxState> {
  let offset: number | null = 0;
  for (let pageIndex = 0; pageIndex < MAX_HISTORY_PAGES && offset !== null; pageIndex += 1) {
    const page = await reader.history(address, offset, HISTORY_PAGE_SIZE);
    const found = page.entries.find(entry => entry.id === id);
    if (found) {
      if (found.finalized === true) return { kind: "final", height: found.height };
      if (found.finalized === false) return { kind: "included", height: found.height };
      return { kind: "no-finality", height: found.height };
    }
    if (page.nextOffset === null || page.nextOffset <= offset || page.entries.length === 0) break;
    offset = page.nextOffset;
  }
  return { kind: "waiting" };
}
