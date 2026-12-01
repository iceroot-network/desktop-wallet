// Errors the wallet's screens meet by their `code`, as plain classes of `iceRootErrors.ts`. The page produces
// some of them only in a test, or in a path the Heartwood connection does not take: a node that does not answer,
// a request that ran out of time, a relay that limits requests, a refusal with an HTTP status, and the refusals
// of a keystore. They have the stable codes and the `details` shapes the screens read.

import { IceRootError } from "../iceRootErrors";

type Details = Readonly<Record<string, unknown>>;

export class NodeUnavailable extends IceRootError {
  constructor(message: string, details: Details = {}) { super("NodeUnavailable", message, details); }
}
export class Timeout extends IceRootError {
  constructor(message: string, details: Details = {}) { super("Timeout", message, details); }
}
export class RateLimited extends IceRootError {
  constructor(message: string, details: Details = {}) { super("RateLimited", message, details); }
}
export class Refused extends IceRootError {
  constructor(message: string, details: Details = {}) { super("Refused", message, details); }
}

export class WrongPasswordOrCorrupt extends IceRootError {
  constructor(message = "wrong password or damaged keystore", details: Details = {}) { super("WrongPasswordOrCorrupt", message, details); }
}
export class ParamsOutOfRange extends IceRootError {
  constructor(message: string, details: Details = {}) { super("ParamsOutOfRange", message, details); }
}
export class OutOfMemory extends IceRootError {
  constructor(message: string, details: Details = {}) { super("OutOfMemory", message, details); }
}
export class InvalidPassword extends IceRootError {
  constructor(message: string, details: Details = {}) { super("InvalidPassword", message, details); }
}
export class Malformed extends IceRootError {
  constructor(message: string, details: Details = {}) { super("Malformed", message, details); }
}
