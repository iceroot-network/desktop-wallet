// Account links: the message that joins a GitHub account and an IceRoot account, and the
// revocation that ends one (the SDK's `Link`, account-links.md in the validators portal).
//
// The portal's link wizard builds the message; the holder brings it here, pasted or as a file, and
// the wallet signs it. There is no website request path: the wallet never fetches a message, opens
// no listener for one and answers no page. The flow is:
// - `readMessageFile`: a file's text, exactly as it is, refused before reading when it is larger
//   than a message can be.
// - `checkLink`: `Link.parse` against the selected wallet's saved address, its saved public key
//   (when the wallet has one) and the network of `source`, at this computer's clock, before the
//   holder is asked. A message for another account, key or network, or one that is not in the
//   format, is refused with the reason in words (`linkRefusal`). The text is never trimmed,
//   re-wrapped or normalised: what passes is what the holder reads and what is signed.
// - `signLink`: once the holder confirmed every line, `Link.sign`, the SDK's checked path, which
//   parses the message again against the opened account's own key and address and the time where
//   the key signs. The record is written with `Link.toJson` (byte for byte as the Rust SDK writes
//   it) and verified with `Link.verify` before it is shown or saved.
//
// Plain message signing never signs this text: the SDK's `Messages.sign` refuses a message whose
// first line is a link's or a revocation's, so a prompt that asks for a plain signature cannot
// obtain a link signature.
//
// Porting:
// - Browser wallet (MV3 extension): the same calls. `checkLink` runs on the identity page with the
//   selected identity's saved address and public key before the approval screen; `signLink` runs in
//   the sandbox with a key derived for that one call and released after it (browser-wallet.md,
//   step 4, `withAccount`). The message comes from a paste or a file on the identity page, as
//   here, never from a website's provider request: the provider's `signMessage` stays plain text
//   and the SDK refuses link text there. `IceRootSdk.Link` is the same object in classic scripts.
// - Mobile wallet (Tauri): the same flow in one context, as here. `checkLink` needs no key and
//   runs on the main entry. The native plugin's entry (`@iceroot-network/sdk/tauri`) has no `Link`
//   yet, so a key the plugin holds cannot sign a link until the SDK adds it there; until then the
//   portal's wizard offers this wallet and the SDK's command-line signer.

import { IceRootError, InvalidLink, Link, messageNetworkOf, type Account, type LinkFields, type LinkProblem, type LinkRecord, type ProfileSource } from "@iceroot-network/sdk";
import { errorText } from "./network";

/** The first line of a link message, as the SDK writes it (link.test.ts checks that they agree). */
export const LINK_TITLE = "IceRoot account link";
/** The first line of a revocation message. */
export const REVOCATION_TITLE = "IceRoot account link revocation";
/** The longest message the SDK reads, in bytes: a larger file is refused before it is read. */
export const MAX_MESSAGE_BYTES = 4096;

/** The selected wallet's saved, public fields: what the message must name. */
export type LinkWallet = {
  readonly name: string;
  readonly kind: "phrase" | "watch" | "workspace";
  readonly address: string;
  /** Lowercase hex, when the wallet was saved with it. */
  readonly publicKey?: string;
};

/** Why a message is refused: the SDK's reason, or one of the wallet's own. */
export type LinkRefusalReason = LinkProblem | "account" | "public-key" | "no-key" | "not-text" | "error";

/** The answer of `checkLink`. */
export type LinkCheck =
  | { readonly ok: true; readonly fields: LinkFields; readonly lines: readonly string[] }
  | { readonly ok: false; readonly reason: LinkRefusalReason; readonly text: string };

/** A signed link or revocation: the record, its exact JSON text and the fields it verified with. */
export type SignedLink = { readonly record: LinkRecord; readonly json: string; readonly fields: LinkFields };

/** What the SDK is asked to expect: the wallet's address, and its public key when it was saved. */
function expectationsOf(wallet: LinkWallet) {
  return { address: wallet.address, ...(wallet.publicKey ? { publicKey: wallet.publicKey } : {}) };
}

/**
 * Checks `message` for `wallet` on the network of `source` at `now`, before the holder is asked.
 * The SDK compares the Account and Public key lines with the saved ones and refuses either with one
 * reason (`mismatch`); the message is then read without expectations only to say which line it is.
 * A wallet saved without its public key is checked by its address, which the SDK has already
 * checked to be the address of the message's key.
 */
export function checkLink(source: ProfileSource, message: string, wallet: LinkWallet, now: Date = new Date()): LinkCheck {
  if (typeof message !== "string") return refusal("not-text", source, message);
  if (wallet.kind !== "phrase") return refusal("no-key", source, message);
  try {
    const fields = Link.parse(message, source, expectationsOf(wallet), now);
    return { ok: true, fields, lines: message.split("\n") };
  } catch (error) {
    if (!(error instanceof InvalidLink)) return { ok: false, reason: "error", text: errorText(error, "The message could not be checked") };
    if (error.reason !== "mismatch") return refusal(error.reason, source, message);
    const named = Link.parse(message, source, {}, now);
    return refusal(named.account !== wallet.address ? "account" : "public-key", source, message);
  }
}

/** A refusal of `reason`, in words. */
function refusal(reason: LinkRefusalReason, source: ProfileSource, message: unknown): LinkCheck {
  return { ok: false, reason, text: refusalText(reason, source, message) };
}

/** The sentence for a refused message. Nothing of the message itself is repeated in it. */
function refusalText(reason: LinkRefusalReason, source: ProfileSource, message: unknown): string {
  switch (reason) {
    case "not-text":
      return "Do not sign: only the text of a link message is signed here.";
    case "no-key":
      return "This wallet has no key to sign with. Select a wallet made from a recovery phrase.";
    case "format":
      if (typeof message === "string" && message.includes("\r")) {
        return "Do not sign: this message has Windows line endings. Use the message exactly as the link wizard gave it, with plain line breaks.";
      }
      if (typeof message === "string" && /\n$/.test(message)) {
        return "Do not sign: this message ends with an extra line break. Use the message exactly as the link wizard gave it.";
      }
      return "Do not sign: this is not an account link or revocation message. Copy the whole message from the portal's link wizard, exactly as it is shown.";
    case "field":
      return "Do not sign: a line of this message is not in the link format.";
    case "network":
      return `Do not sign: this message is for another network. This wallet is on ${messageNetworkOf(source)}.`;
    case "github-id":
      return "Do not sign: the GitHub user id is not a whole number from 1 to 9007199254740991.";
    case "key":
      return "Do not sign: the public key is not a public key of this network.";
    case "address":
      return "Do not sign: the account is not the address of the public key in the message.";
    case "issued-at":
      return "Do not sign: the issue time is not a UTC time in the form 2026-01-31T12:00:00Z.";
    case "future":
      return "Do not sign: the issue time is ahead of this computer's clock. Check the clock, or ask the wizard for a new message.";
    case "ends-link":
      return "Do not sign: the revocation must name the issue time of an earlier link.";
    case "account":
      return "Do not sign: this message is for another account, not the selected wallet. Select the wallet whose address is on the Account line.";
    case "public-key":
      return "Do not sign: the public key in the message is not the selected wallet's public key.";
    default:
      return "Do not sign: this message was refused.";
  }
}

/** The sentence for an error of `signLink` (the checks run again where the key signs). */
export function signProblem(source: ProfileSource, error: unknown, message: string): string {
  if (error instanceof InvalidLink) {
    return refusalText(error.reason === "mismatch" ? "account" : error.reason, source, message);
  }
  if (error instanceof IceRootError) return errorText(error, "The message could not be signed");
  return error instanceof Error ? error.message : "The message could not be signed.";
}

/**
 * Signs `message` with `account`, the selected wallet's key, after the holder confirmed it. The
 * account must be the wallet's saved address (keys.ts opened it so). `Link.sign` checks the
 * message again against the account and `now` and signs only if it passes; the record is then
 * verified for the wallet's address and key before it is returned.
 */
export function signLink(source: ProfileSource, account: Account, message: string, wallet: LinkWallet, now: Date = new Date()): SignedLink {
  if (account.address !== wallet.address) throw new Error("The open key is not the selected wallet's. Nothing was signed.");
  const record = Link.sign(account, message, { now });
  const json = Link.toJson(record);
  const fields = Link.verify(json, source, { ...expectationsOf(wallet), publicKey: account.publicKey }, now);
  return { record, json, fields };
}

/** A file name for the record of `fields`, such as `iceroot-account-link-9999999001-20261001T120000Z.json`. */
export function recordFileName(fields: LinkFields): string {
  const kind = fields.kind === "revocation" ? "iceroot-account-link-revocation" : "iceroot-account-link";
  return `${kind}-${fields.githubId}-${fields.issuedAt.replace(/[-:]/g, "")}.json`;
}

/**
 * The text of a message file, exactly as it is: no trimming and no change of line endings, so the
 * check sees what the file holds. A file larger than a message can be is refused unread.
 */
export async function readMessageFile(file: Blob): Promise<string> {
  if (file.size > MAX_MESSAGE_BYTES) throw new Error("This file is larger than a link message can be. Choose the file the link wizard saved.");
  return file.text();
}
