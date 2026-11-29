// The errors of the read model, as plain classes with the shape the SDK's errors have: a stable `code` (also the
// error's name), a message and frozen `details`. The wallet's screens and lifecycle test errors by `code`, never by
// the text of a node. Written here so that no runtime import of the SDK's WebAssembly entry is left in the page.
//
// `isIceRootError` also knows the SDK's own errors by the name of their base class, which is how the unit tests'
// recorded network (the SDK's own route set) reports its failures.

/** An error with a stable code and structured details that hold no secret. */
export class IceRootError extends Error {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
  constructor(code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = code;
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

/** The node serves another chain than the pinned one (`reason` is `chain-id`, `nethash` or `configuration`). */
export class NetworkMismatch extends IceRootError {
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) { super("NetworkMismatch", message, details); }
}

/** A node's answer that this wallet refuses to read. */
export class BadResponse extends IceRootError {
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) { super("BadResponse", message, details); }
}

/** A refused amount: `reason` is `empty`, `format`, `too-many-decimals` or `too-large`. */
export class InvalidAmount extends IceRootError {
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) { super("InvalidAmount", message, details); }
}

/** An argument outside what a function takes. */
export class InvalidArgument extends IceRootError {
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) { super("InvalidArgument", message, details); }
}

/** Whether `error` is one of these errors, or an error of the SDK's own that has the same base class. */
export function isIceRootError(error: unknown): error is IceRootError {
  if (error instanceof IceRootError) return true;
  if (!(error instanceof Error)) return false;
  for (let proto: unknown = Object.getPrototypeOf(error); proto !== null && typeof proto === "object"; proto = Object.getPrototypeOf(proto)) {
    if ((proto as { constructor?: { name?: string } }).constructor?.name === "IceRootError") return true;
  }
  return false;
}
