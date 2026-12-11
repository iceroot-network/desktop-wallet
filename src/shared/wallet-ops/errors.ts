import { namesNativeCoin, sentenceFor, type Details, type Phase } from "./pqSentences.ts";
import { NATIVE_SYMBOL } from "./ticker.ts";

/** A refusal of a command: the SDK's stable code and its message, which never holds a secret. */
export class PqError extends Error {
  readonly code: string;
  /** The structured details of the refusal (no secret): for a node's refusal, its stable codes. */
  readonly details: Details;
  constructor(code: string, message: string, details: Details = {}) {
    super(message);
    this.name = "PqError";
    this.code = code;
    this.details = details;
  }
}

const SENTENCES: Readonly<Record<string, string>> = {
  WrongPasswordOrCorrupt: "The password is wrong, or this keystore is damaged.",
  InvalidPassword: "This password cannot be used.",
  InvalidPhrase: "This is not a valid recovery phrase.",
  KeyReleased: "The wallet is locked. Enter its password again.",
  ParamsOutOfRange: "This file was made for a computer, so it was not opened. Use your recovery words to add the wallet, or export it from the computer wallet at the web setting.",
  WrongWallet: "This keystore belongs to another wallet.",
  AlreadyShown: "The words of this phrase were shown once and are not shown again.",
  ChainNotPinned: "This network's chain is not confirmed yet. Confirm the network first.",
  InvalidProfile: "This wallet's network settings could not be read.",
  WrongToken: "This node does not use ROOT with 18 decimals, so nothing was read from it.",
  LockFailed: "The wallet could not confirm that its keys were wiped. Close and reopen the app before signing."
};

/** Turns a rejection of the bridge into a `PqError`: the plugin's `{ code, message }` object, or text. */
export function refusal(reason: unknown, phase: Phase): PqError {
  if (reason instanceof PqError) return reason;
  if (typeof reason === "object" && reason !== null && "code" in reason && typeof reason.code === "string") {
    const message = "message" in reason && typeof reason.message === "string" ? reason.message : "";
    const details = "details" in reason && typeof reason.details === "object" && reason.details !== null ? reason.details as Details : {};
    return new PqError(reason.code, SENTENCES[reason.code] ?? sentenceFor(reason.code, details, phase) ?? (message || "The wallet could not do that."), details);
  }
  return new PqError("Unavailable", "The wallet could not do that.");
}

/**
 * The words for a `PqError` or any error, never a secret. `ticker` is what the connected network's coin is shown as
 * (`nativeTicker`): a sentence of the wallet's own table that names the coin is written with it.
 */
export function pqErrorText(error: unknown, fallback: string, ticker: string = NATIVE_SYMBOL): string {
  // A bridge refusal is already a `PqError` with a fixed sentence; any other error is this app's own.
  const message = error instanceof Error && error.message !== "" ? error.message : fallback;
  return ticker !== NATIVE_SYMBOL && error instanceof PqError && namesNativeCoin(error.code, error.details) ? message.replace(/\bROOT\b/g, ticker) : message;
}

