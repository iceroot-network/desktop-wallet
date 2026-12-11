import * as shared from "./shared/wallet-ops/pqSend";
import { walletPlatform } from "./walletPlatform";

export {
  formKey, isSettled, previewProblem, sendNeedsNewDraft, sendOutcomeUnknown, sendWasAdmitted, stateText, transactionState, trustedChain, TRANSFER_LIMITS,
  type Output, type PqLink, type TransferEntry, type StateReader, type TransferPreview, type TxState,
} from "./shared/wallet-ops/pqSend";

// Keep the desktop flow's validation and lock order while using the shared SDK commands.
export const openLink = (profileId: string) => shared.openLink(walletPlatform, profileId);
export const closeLink = (link: number) => shared.closeLink(walletPlatform, link);
export const formatBaseUnits = (baseUnits: string) => shared.formatBaseUnits(walletPlatform, baseUnits);
export const transferOutputs = (entries: readonly shared.TransferEntry[], addressCheck: (text: string) => string | null, ticker?: string) =>
  shared.transferOutputs(walletPlatform, entries, addressCheck, ticker);
export const draftTransfer = (link: number, key: number, outputs: readonly shared.Output[], memo: string) =>
  shared.draftTransfer(walletPlatform, link, key, outputs, memo);
export const releaseDraft = (draft: number) => shared.releaseDraft(walletPlatform, draft);
export const signDraft = (draft: number) => shared.signDraft(walletPlatform, draft);
export const submitSigned = (signed: number) => shared.submitSigned(walletPlatform, signed);
export const releaseSigned = (signed: number) => shared.releaseSigned(walletPlatform, signed);
