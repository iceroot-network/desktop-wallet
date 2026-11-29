// Sending ROOT with a post-quantum key: the transfer's whole path, from the form to the finality of the
// transaction. Everything that decides what is signed happens in the native plugin (vendor/iceroot-sdk):
//
// - the amount text is parsed by the SDK's own ROOT parser (`id_amount_parse`), never here;
// - the draft is built by the SDK from the account's nonce and the fee floor of the next block, and the
//   preview the holder reads is written natively from the draft's unsigned bytes (`Draft.preview`);
// - the plugin signs only that draft, reads the signed bytes back and refuses (`PreviewMismatch`) when
//   they differ from the preview; the signature, the witness and the signing payload never leave it;
// - the signed transaction is sent from native, to the one relay of the profile the link was opened on.
// What this file adds is the page's side of the rule: a preview belongs to one exact form, and nothing is
// signed unless the form is still the one the preview was made from (`formKey`, `previewProblem`).
//
// The page holds only handle numbers, addresses, ids and display text. No key, phrase or password passes
// through here: the key is the handle `pqKeys.ts` opened.

import { pqCommand, PqError } from "./pqKeys";
import type { HeartwoodReader } from "./heartwood";
import { refusalIsFresh } from "./pqSentences";

/** A link to the profile's relay, held natively: the chain it serves and the pin it was held to. */
export type PqLink = {
  readonly link: number;
  readonly network: string;
  readonly chainId: string;
  readonly genesisHash: string;
  readonly hrp: string;
  /** Whether the profile already pinned the chain (when not, the wallet keeps what the link found). */
  readonly pinned: boolean;
};

/** An amount in both texts. */
export type RootAmount = { readonly baseUnits: string; readonly display: string };

/** What the holder reads before confirming, as the plugin wrote it from the unsigned transaction. */
export type TransferPreview = {
  readonly id: string;
  readonly kind: string;
  readonly sender: string;
  readonly nonce: string;
  readonly fee: string;
  readonly feeFloor: string;
  readonly memo: string;
  readonly operation: { readonly outputs: readonly { readonly address: string; readonly amount: string }[] };
  readonly network: string;
  readonly chainId: string;
};

/** The transfer's limits: payments in one transaction (the protocol's most) and the memo's bytes. */
export const TRANSFER_LIMITS = { maxRecipients: 256, maxMemoBytes: 255 } as const;

export const openLink = (profile: string) => pqCommand<PqLink>("id_link_open", { profile });
export async function closeLink(link: number): Promise<void> {
  try { await pqCommand("id_link_close", { link }); } catch { /* a link that is gone is closed */ }
}

/** The base units of a ROOT amount a person typed, by the SDK's parser. Refused with the SDK's own code. */
export const parseAmount = (text: string) => pqCommand<RootAmount>("id_amount_parse", { text });
/** The ROOT text of an amount in base units, in the SDK's writing. */
export const formatBaseUnits = (baseUnits: string) => pqCommand<string>("id_amount_format", { baseUnits });

/** One row of the form, as typed. */
export type TransferEntry = { readonly recipient: string; readonly amount: string };
/** One payment as the plugin takes it: an address and base units. */
export type Output = { readonly address: string; readonly amount: string };

/**
 * The outputs of the form, in order, after the checks that name the row: the address belongs to the
 * network (`addressCheck` returns the reason or null), the amount parses and is more than zero. Nothing
 * is asked of the node.
 */
export async function transferOutputs(entries: readonly TransferEntry[], addressCheck: (text: string) => string | null): Promise<Output[]> {
  const outputs: Output[] = [];
  for (const [index, entry] of entries.entries()) {
    const row = entries.length === 1 ? "the recipient" : `recipient ${index + 1}`;
    const address = entry.recipient.trim();
    if (address === "") throw new PqError("InvalidAddress", `Enter the address of ${row}.`);
    const problem = addressCheck(address);
    if (problem) throw new PqError("InvalidAddress", entries.length === 1 ? problem : `Recipient ${index + 1}: ${problem}`);
    let amount: RootAmount;
    try { amount = await parseAmount(entry.amount.trim()); }
    catch { throw new PqError("InvalidAmount", `Enter the amount of ${row} in ROOT, as digits with at most 18 decimal places, for example 1.5.`); }
    if (amount.baseUnits === "0") throw new PqError("InvalidAmount", `The amount of ${row} must be more than zero.`);
    outputs.push({ address, amount: amount.baseUnits });
  }
  return outputs;
}

/**
 * One text for everything the holder typed, as the preview is made from it. A change of any field, address,
 * amount, row or memo, gives another key, so a preview made for one key is never confirmed for another.
 */
export function formKey(entries: readonly TransferEntry[], memo: string): string {
  return JSON.stringify([entries.map(entry => [entry.recipient.trim(), entry.amount.trim()]), memo.trim()]);
}

/**
 * Why the plugin's preview is not the transfer that was asked for, or null when it is: the same sender, the
 * same recipients and amounts in the same order, the same memo, and the one network the link serves. This is
 * the page's own check of what the native side wrote; the plugin separately checks that the signed bytes read
 * back as the preview.
 */
export function previewProblem(preview: TransferPreview, outputs: readonly Output[], memo: string, sender: string, network?: { readonly chainId: string }): string | null {
  if (preview.kind !== "transfer") return "The preview is not a transfer.";
  if (preview.sender !== sender) return "The preview is from another account than this wallet's.";
  const shown = preview.operation.outputs;
  if (shown.length !== outputs.length || shown.some((line, index) => line.address !== outputs[index]?.address.toLowerCase() || line.amount !== outputs[index]?.amount)) return "The preview pays other recipients or amounts than the form.";
  if (preview.memo !== memo.trim()) return "The preview carries another memo than the form.";
  if (network && preview.chainId !== network.chainId) return "The preview is for another chain than the connected network.";
  return null;
}

/** Builds the transfer natively and returns its handle and preview. The transaction is not signed. */
export async function draftTransfer(link: number, key: number, outputs: readonly Output[], memo: string): Promise<{ readonly draft: number; readonly preview: TransferPreview }> {
  const trimmed = memo.trim();
  const made = await pqCommand<{ draft: number; preview: string }>("id_draft_transfer", { link, key, outputs: JSON.stringify(outputs), memo: trimmed === "" ? null : trimmed });
  let preview: TransferPreview;
  try { preview = JSON.parse(made.preview) as TransferPreview; }
  catch { await releaseDraft(made.draft); throw new PqError("BadResponse", "The preview could not be read. Nothing was signed."); }
  return { draft: made.draft, preview };
}

export async function releaseDraft(draft: number): Promise<void> {
  try { await pqCommand("id_draft_release", { draft }); } catch { /* a draft that is gone is released */ }
}

/** Signs the confirmed draft natively. What comes back is the id and the decoded signed transaction, no signature. */
export const signDraft = (draft: number) => pqCommand<{ signed: number; id: string; summary: string }>("id_draft_sign", { draft });

/** Sends the signed transaction from native. A failure keeps it, so the same bytes can be sent again. */
export const submitSigned = (signed: number) => pqCommand<{ id: string; broadcast: boolean }>("id_signed_submit", { signed }, "send");

export async function releaseSigned(signed: number): Promise<void> {
  try { await pqCommand("id_signed_release", { signed }); } catch { /* a transaction that is gone is released */ }
}

/** Whether a failed send left the signed transaction stale: it must be reviewed and signed again, not resent. */
export function sendNeedsNewDraft(error: unknown): boolean {
  return error instanceof PqError && error.code === "NotSent" && refusalIsFresh(error.details["refusal"]);
}

/** Where a sent transaction stands, from the indexer's history of the sender. */
export type TxState =
  | { readonly kind: "waiting" }
  | { readonly kind: "included"; readonly height: number }
  | { readonly kind: "final"; readonly height: number }
  | { readonly kind: "no-finality"; readonly height: number };

/** Reads once where transaction `id` of `address` stands: not found, in a block, or final. */
export async function transactionState(reader: Pick<HeartwoodReader, "history">, address: string, id: string): Promise<TxState> {
  const page = await reader.history(address, 0, 25);
  const found = page.entries.find(entry => entry.id === id);
  if (!found) return { kind: "waiting" };
  if (found.finalized === true) return { kind: "final", height: found.height };
  if (found.finalized === false) return { kind: "included", height: found.height };
  return { kind: "no-finality", height: found.height };
}

/** The sentence for where a sent transaction stands. An inclusion in a block is never called final. */
export function stateText(state: TxState): string {
  switch (state.kind) {
    case "waiting": return "Sent to the network. Waiting for a block to include it.";
    case "included": return `In block ${state.height}. Not final yet.`;
    case "final": return `In block ${state.height}, and final.`;
    case "no-finality": return `In block ${state.height}. Not final: this network has no finality.`;
  }
}

/** Whether the state can no longer change. */
export const isSettled = (state: TxState) => state.kind === "final" || state.kind === "no-finality";
