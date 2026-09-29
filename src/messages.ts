// Messages and a website's sign-in: what a wallet signs that is not a transaction.
//
// Two paths, and never one for the other:
// - A website's sign-in: `checkSignIn` checks the challenge with `SignIn.parse` against the origin
//   of the page that asks, as the browser reports it, and the selected wallet's saved address and
//   public key, before the holder is asked. After the holder approves, `signSignIn` signs it with
//   `SignIn.sign`, which checks it again where the key signs, at that moment, and signs only if it
//   passes: a challenge relayed by a page of another origin, one made for another wallet and a
//   lapsed one are refused with `InvalidSignIn` (`signInProblem` words them).
// - A text the holder was shown: `signText`, text only. The SDK refuses bytes that are not UTF-8
//   text, because a message signature over a transaction's bytes would sign the transaction, and
//   the text of an ownership proof, which only `OwnershipProof.sign` makes. `signText` also refuses
//   a sign-in message, so no generic prompt can skip the sign-in's checks.
//
// No screen of the desktop wallet signs messages yet: the desktop receives no website's requests.
// The devnet test (devnet.test.ts) signs in through these functions.
//
// Porting:
// - Browser wallet (MV3 extension): the service worker runs `checkSignIn` with the requesting
//   page's origin when a request arrives, and the sandbox runs `signSignIn` with a key derived for
//   that one call (browser-wallet.md, step 3 "The service worker" and step 4 "The sandbox", its
//   `parseSignIn` and `signSignIn`). A website provider offers `connect` and `signMessage` only,
//   takes the message as text, and signs a sign-in only through `signSignIn` (rules.md, rule 6).
// - Mobile wallet (Tauri): the same calls on the native plugin's entry,
//   `@iceroot-network/sdk/tauri`, awaited; there `SignIn.sign` runs its checks in Rust.

import { IceRootError, Messages, SignIn, type Account, type MessageSignature, type ProfileSource, type SignInFields } from "@iceroot-network/sdk";
import { errorText } from "./network";

/**
 * The first line of every version 1 sign-in message, as the SDK writes it (`SignIn.build`;
 * messages.test.ts checks that they agree).
 */
export const SIGN_IN_TITLE = "IceRoot Validator Portal sign-in";

/** A website's sign-in request: who asks, and which wallet it asks to sign. */
export type SignInRequest = {
  /** The origin of the page that asks, as the browser reports it; never one the page claims. */
  readonly origin: string;
  /** The selected wallet's saved address. */
  readonly address: string;
  /** The selected wallet's saved public key, as hex. */
  readonly publicKey: string;
};

/**
 * The fields of a website's sign-in `message`, for the approval screen, after every check of
 * `SignIn.parse`: the fixed lines, a secure origin equal to `request.origin`, the network of
 * `source`, the wallet's address and public key, and the times. Needs no key. Throws the SDK's
 * `InvalidSignIn` with the reason in `details.reason` (see `signInProblem`).
 */
export function checkSignIn(source: ProfileSource, message: string, request: SignInRequest): SignInFields {
  return SignIn.parse(message, source, { origin: request.origin, address: request.address, publicKey: request.publicKey, now: new Date() });
}

/**
 * Signs a website's sign-in `message` for the page of `origin`, once the holder approved what
 * `checkSignIn` showed. `SignIn.sign` checks the message again, now, against `origin` and the
 * account's own public key and address, and signs only if every check passes; otherwise it throws
 * `InvalidSignIn` as `checkSignIn` does.
 */
export function signSignIn(account: Account, message: string, origin: string): MessageSignature {
  return SignIn.sign(account, message, { origin, now: new Date() });
}

/**
 * Signs `text`, which the holder was shown, as a message. Only text: a message given as anything
 * else is refused here, bytes that are not UTF-8 text and an ownership proof's text by the SDK
 * (`InvalidArgument`). A website's sign-in message is refused too: it is signed only through
 * `checkSignIn` and `signSignIn`.
 */
export function signText(account: Account, text: string): MessageSignature {
  if (typeof text !== "string") throw new Error("Only text is signed as a message.");
  if (text.split("\n", 1)[0] === SIGN_IN_TITLE) {
    throw new Error("This is a website's sign-in message. Sign in from the website's request, which checks it.");
  }
  return Messages.sign(account, text);
}

/** A sentence for a sign-in the wallet refuses to sign. */
export function signInProblem(error: unknown): string {
  if (error instanceof IceRootError && error.code === "InvalidSignIn") {
    switch (error.details["reason"]) {
      case "mismatch":
        return "Do not sign in: this request is for another website or another wallet.";
      case "expired":
        return "Do not sign in: this request has expired or has invalid times. Ask the website for a new one.";
      case "network":
        return "Do not sign in: this request is for another network.";
      case "origin":
        return "Do not sign in: the website is not a secure origin.";
      default:
        return "Do not sign in: this is not a valid sign-in request.";
    }
  }
  return errorText(error, "The sign-in could not be checked");
}
