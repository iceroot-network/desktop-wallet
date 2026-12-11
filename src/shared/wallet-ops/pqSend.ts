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

import { PqError } from "./errors.ts";
import type { WalletPlatform } from "./platform.ts";
import { ROOT_TOKEN } from "./heartwood.ts";
import { refusalIsAdmission, refusalIsFresh } from "./pqSentences.ts";
import { NATIVE_SYMBOL } from "./ticker.ts";

/** A link to the profile's relay, held natively: the chain it serves and the pin it was held to. */
export type PqLink = {
  readonly link: number;
  readonly network: string;
  readonly chainId: string;
  readonly genesisHash: string;
  readonly hrp: string;
  /** The token as the SDK defines it; the plugin refused a relay that states another. */
  readonly token: { readonly symbol: string; readonly decimals: number };
  /** Whether the profile already pinned the chain (when not, the wallet keeps what the link found). */
  readonly pinned: boolean;
};

/** An amount in both texts. */
export type RootAmount = { readonly baseUnits: string; readonly display: string };

/** What the holder reads before confirming, as the plugin wrote it from the unsigned transaction. */
export type TransactionPreview = {
  readonly id: string;
  readonly kind: string;
  readonly sender: string;
  readonly nonce: string;
  readonly fee: string;
  readonly feeFloor: string;
  readonly memo: string;
  readonly operation: unknown;
  readonly network: string;
  readonly chainId: string;
  readonly genesisHash: string;
};

export type TransferPreview = TransactionPreview & {
  readonly operation: { readonly outputs: readonly Output[]; readonly asset?: string };
};

/** The chain the holder confirmed and the app saved with the profile: what a preview must name, not the relay's word. */
export type TrustedChain = { readonly chainId: string; readonly genesisHash: string };

/** The saved pin of a network setting, or null when the holder has not confirmed a chain yet. */
export function trustedChain(setting: { readonly chainId?: string; readonly nethash?: string }): TrustedChain | null {
  return setting.chainId !== undefined && setting.nethash !== undefined ? { chainId: setting.chainId, genesisHash: setting.nethash } : null;
}

/** The transfer's limits: payments in one transaction (the protocol's most) and the memo's bytes. */
export const TRANSFER_LIMITS = { maxRecipients: 256, maxMemoBytes: 255 } as const;

/**
 * Opens the link to the relay of the saved profile `profileId`: the plugin takes the relay, the indexer and the chain
 * pin from what the app saved, and none of them from this page. Refused unless the relay states ROOT with 18 decimals.
 */
export async function openLink(platform: WalletPlatform, profileId: string): Promise<PqLink> {
  const link = await platform.command<PqLink>("id_link_open", { profile: profileId });
  if (link.token.symbol !== ROOT_TOKEN.symbol || link.token.decimals !== ROOT_TOKEN.decimals) {
    await closeLink(platform, link.link);
    throw new PqError("WrongToken", "This node does not use ROOT with 18 decimals, so nothing was read from it.");
  }
  return link;
}
export async function closeLink(platform: WalletPlatform, link: number): Promise<void> {
  try { await platform.command("id_link_close", { link }); } catch { /* a link that is gone is closed */ }
}

/** The base units of a ROOT amount a person typed, by the SDK's parser. Refused with the SDK's own code. */
export const parseAmount = (platform: WalletPlatform, text: string) => platform.command<RootAmount>("id_amount_parse", { text });
/** The ROOT text of an amount in base units, in the SDK's writing. */
export const formatBaseUnits = (platform: WalletPlatform, baseUnits: string) => platform.command<string>("id_amount_format", { baseUnits });

/** One row of the form, as typed. */
export type TransferEntry = { readonly recipient: string; readonly amount: string };
/** One payment as the plugin takes it: an address and base units. */
export type Output = { readonly address: string; readonly amount: string };

/**
 * The outputs of the form, in order, after the checks that name the row: the address belongs to the
 * network (`addressCheck` returns the reason or null), the amount parses and is more than zero. Nothing
 * is asked of the node.
 */
export async function transferOutputs(platform: WalletPlatform, entries: readonly TransferEntry[], addressCheck: (text: string) => string | null, ticker: string = NATIVE_SYMBOL): Promise<Output[]> {
  return paymentOutputs(entries, addressCheck, async (text, row) => {
    try { return (await parseAmount(platform, text)).baseUnits; }
    catch { throw new PqError("InvalidAmount", `Enter the amount of ${row} in ${ticker}, as digits with at most 18 decimal places, for example 1.5.`); }
  });
}

export async function paymentOutputs(entries: readonly TransferEntry[], addressCheck: (text: string) => string | null, parse: (text: string, row: string) => Promise<string>): Promise<Output[]> {
  if (entries.length < 1 || entries.length > TRANSFER_LIMITS.maxRecipients) throw new Error(`Enter 1 to ${TRANSFER_LIMITS.maxRecipients} recipients.`);
  const outputs: Output[] = [];
  for (const [index, entry] of entries.entries()) {
    const row = entries.length === 1 ? "the recipient" : `recipient ${index + 1}`;
    const address = entry.recipient.trim();
    if (address === "") throw new PqError("InvalidAddress", `Enter the address of ${row}.`);
    const problem = addressCheck(address);
    if (problem) throw new PqError("InvalidAddress", entries.length === 1 ? problem : `Recipient ${index + 1}: ${problem}`);
    const amount = await parse(entry.amount.trim(), row);
    if (amount === "0") throw new PqError("InvalidAmount", `The amount of ${row} must be more than zero.`);
    outputs.push({ address, amount });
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
export function previewProblem(preview: TransferPreview, outputs: readonly Output[], memo: string, sender: string, trusted: TrustedChain | null, link?: { readonly chainId: string; readonly genesisHash: string }, ticker: string = NATIVE_SYMBOL): string | null {
  if (preview.kind !== "transfer") return "The preview is not a transfer.";
  if (preview.sender !== sender) return "The preview is from another account than this wallet's.";
  if (preview.operation?.asset !== undefined) return `The preview transfers another asset than ${ticker}.`;
  if (!sameOutputs(preview.operation?.outputs, outputs)) return "The preview pays other recipients or amounts than the form.";
  if (preview.memo !== memo.trim()) return "The preview carries another memo than the form.";
  return previewChainProblem(preview, trusted, link);
}

export function sameOutputs(shown: readonly Output[] | undefined, wanted: readonly Output[]): boolean {
  return Array.isArray(shown) && shown.length === wanted.length && shown.every((line, index) => line?.address === wanted[index]?.address.toLowerCase() && line?.amount === wanted[index]?.amount);
}

export function previewChainProblem(preview: TrustedChain, trusted: TrustedChain | null, link?: TrustedChain): string | null {
  // The chain is the one the holder confirmed and the app saved, never only the one the relay of this link says.
  if (trusted === null) return "This network's chain is not confirmed yet.";
  if (preview.chainId !== trusted.chainId || preview.genesisHash !== trusted.genesisHash) return "The preview is for another chain than the one this wallet is pinned to.";
  if (link && (link.chainId !== trusted.chainId || link.genesisHash !== trusted.genesisHash)) return "The connected node is on another chain than the one this wallet is pinned to.";
  return null;
}

/** Builds the transfer natively and returns its handle and preview. The transaction is not signed. */
export async function draftTransfer(platform: WalletPlatform, link: number, key: number, outputs: readonly Output[], memo: string): Promise<{ readonly draft: number; readonly preview: TransferPreview }> {
  return readDraft<TransferPreview>(platform, "id_draft_transfer", { link, key, outputs: JSON.stringify(outputs), memo: memo.trim() || null });
}

/** What the plugin adds to a draft of the asset group: the id a new asset will have, and the ids of the locks a transfer opens. */
export type DraftExtras = { readonly createdAsset?: string; readonly escrowIds?: readonly string[] };

export async function readDraft<Preview>(platform: WalletPlatform, command: string, args: Record<string, unknown>): Promise<{ readonly draft: number; readonly preview: Preview } & DraftExtras> {
  await platform.lockSettled();
  const made = await platform.command<{ draft: number; preview: string; createdAsset?: string; escrowIds?: string[] }>(command, args);
  let preview: Preview;
  try {
    preview = JSON.parse(made.preview) as Preview;
    if (preview === null || typeof preview !== "object" || Array.isArray(preview)) throw new Error();
  }
  catch { await releaseDraft(platform, made.draft); throw new PqError("BadResponse", "The preview could not be read. Nothing was signed."); }
  return {
    draft: made.draft, preview,
    ...(typeof made.createdAsset === "string" ? { createdAsset: made.createdAsset } : {}),
    ...(Array.isArray(made.escrowIds) ? { escrowIds: made.escrowIds } : {}),
  };
}

export async function releaseDraft(platform: WalletPlatform, draft: number): Promise<void> {
  try { await platform.command("id_draft_release", { draft }); } catch { /* a draft that is gone is released */ }
}

/** Signs the confirmed draft natively. What comes back is the id and the decoded signed transaction, no signature. */
export async function signDraft(platform: WalletPlatform, draft: number): Promise<{ signed: number; id: string; summary: string }> {
  await platform.lockSettled();
  return platform.command<{ signed: number; id: string; summary: string }>("id_draft_sign", { draft });
}

/** Sends the signed transaction from native. A failure keeps it, so the same bytes can be sent again. */
export async function submitSigned(platform: WalletPlatform, signed: number): Promise<{ id: string; broadcast: boolean }> {
  await platform.lockSettled();
  return platform.command<{ id: string; broadcast: boolean }>("id_signed_submit", { signed }, "send");
}

export async function releaseSigned(platform: WalletPlatform, signed: number): Promise<void> {
  try { await platform.command("id_signed_release", { signed }); } catch { /* a transaction that is gone is released */ }
}

/** Whether a failed send left the signed transaction stale: it must be reviewed and signed again, not resent. */
export function sendNeedsNewDraft(error: unknown): boolean {
  // A lock wipes the signed transaction natively: what is left to do is the review again, with the key.
  return error instanceof PqError && ((error.code === "NotSent" && refusalIsFresh(error.details["refusal"])) || error.code === "KeyReleased");
}

/**
 * Whether the node's answer to a send says it already holds the transaction: in its waiting list or in a block.
 * That is an admission, not a failure: the screen goes on to where the transaction stands.
 */
export function sendWasAdmitted(error: unknown): boolean {
  return error instanceof PqError && error.code === "NotSent" && refusalIsAdmission(error.details["refusal"]);
}

/**
 * Whether a failed send may nevertheless have reached the node: no answer, or an answer that could not be read.
 * The transaction may be admitted, so the screen never says nothing was sent; it says to look at the activity.
 */
export function sendOutcomeUnknown(error: unknown): boolean {
  if (!(error instanceof PqError)) return false;
  // A lock that ran while the send waited stopped it, but the request may already have been written.
  if (error.code === "KeyReleased") return error.details["maybeSent"] === true;
  return error.code === "Timeout" || error.code === "NodeUnavailable" || error.code === "BadResponse";
}

/** Where a sent transaction stands, from the indexer's history of the sender. */
export type TxState =
  | { readonly kind: "waiting" }
  | { readonly kind: "included"; readonly height: number }
  | { readonly kind: "final"; readonly height: number }
  | { readonly kind: "no-finality"; readonly height: number };

/** The part of a history entry that says where a transaction stands. */
type StateEntry = { readonly id: string; readonly height: number; readonly finalized: boolean | null };
/** What a state read needs of the reader: the history of an address, and, when the reader has it, a lookup by transaction id. */
export type StateReader = {
  readonly history: (address: string, offset?: number, limit?: number) => Promise<{ readonly entries: readonly StateEntry[]; readonly nextOffset: number | null }>;
  readonly lookup?: (address: string, id: string) => Promise<readonly StateEntry[]>;
};

const HISTORY_PAGE_SIZE = 25;
const MAX_HISTORY_PAGES = 4;

const stateOf = (found: StateEntry): TxState => {
  if (found.finalized === true) return { kind: "final", height: found.height };
  if (found.finalized === false) return { kind: "included", height: found.height };
  return { kind: "no-finality", height: found.height };
};

/**
 * Reads once where transaction `id` of `address` stands: not found, in a block, or final. The indexer is asked for the
 * id itself, so an account with many newer transactions is no problem. A reader without that lookup, an indexer that
 * does not answer it, or an answer that does not hold the id falls back to reading up to 4 history pages (100 entries).
 */
export async function transactionState(reader: StateReader, address: string, id: string): Promise<TxState> {
  if (typeof reader.lookup === "function") {
    let entries: readonly StateEntry[] | null = null;
    try { entries = await reader.lookup(address, id); } catch { /* an indexer without the lookup: read the history */ }
    if (entries !== null) {
      const found = entries.find(entry => entry.id === id);
      if (found) return stateOf(found);
      // An answer with no entry at all says the chain does not hold it yet; other entries mean the filter was ignored.
      if (entries.length === 0) return { kind: "waiting" };
    }
  }
  let offset: number | null = 0;
  for (let pageIndex = 0; pageIndex < MAX_HISTORY_PAGES && offset !== null; pageIndex += 1) {
    const page = await reader.history(address, offset, HISTORY_PAGE_SIZE);
    const found = page.entries.find(entry => entry.id === id);
    if (found) return stateOf(found);
    // A page of records this reader skipped has no entries, and the transaction can still be on the next page.
    if (page.nextOffset === null || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  }
  return { kind: "waiting" };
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
