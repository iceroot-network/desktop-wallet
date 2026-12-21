// Exact amounts: decimal text to base units and back, in plain bigint arithmetic. An amount is a bigint of base
// units everywhere; no function takes or returns a floating-point amount. The rules are those of the SDK's
// `Amount` (amount.test.ts compares the two over a table of inputs), written here so that the page needs no
// WebAssembly module for them.

import { InvalidAmount, InvalidArgument } from "./iceRootErrors";

const MAX_DECIMALS = 38;
export const MAX_UNITS = (1n << 128n) - 1n;

/** One wire amount. Only a debit may carry a sign, and its magnitude must still fit in u128. */
export function readUnits(value: unknown, signed = false): bigint | null {
  if (typeof value !== "string" || !/^(0|-?[1-9][0-9]{0,38})$/.test(value)) return null;
  const units = BigInt(value);
  return units >= (signed ? -MAX_UNITS : 0n) && units <= MAX_UNITS ? units : null;
}

function checkDecimals(decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) {
    throw new InvalidArgument(`decimals are an integer from 0 to ${MAX_DECIMALS}`, { decimals });
  }
  return decimals;
}

/** Options of `format`: at most `maxFraction` fraction digits, cut off and never rounded up; `grouping` writes thousands with commas. */
export type FormatOptions = { readonly maxFraction?: number; readonly grouping?: boolean };

export const Amount = {
  /**
   * The base units of the decimal `text` of an asset with `decimals` fraction digits, such as
   * `Amount.parse("1.5", 8) === 150000000n`. Refuses signs, exponents, spaces, empty parts and more
   * fraction digits than the asset has.
   */
  parse(text: string, decimals: number): bigint {
    const places = checkDecimals(decimals);
    if (text === "") throw new InvalidAmount("invalid amount: no amount given", { reason: "empty" });
    const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(text);
    if (!match) throw new InvalidAmount("invalid amount: not a plain decimal number", { reason: "format" });
    const fraction = match[2] ?? "";
    if (fraction.length > places) throw new InvalidAmount(`invalid amount: more than ${places} digits after the point`, { reason: "too-many-decimals", decimals: places });
    const units = BigInt(match[1]! + fraction.padEnd(places, "0"));
    if (units > MAX_UNITS) throw new InvalidAmount("invalid amount: too large", { reason: "too-large" });
    return units;
  },

  /** `units` base units as decimal text with `decimals` fraction digits, such as `"1.5"`: no trailing zeros. */
  format(units: bigint, decimals: number, options: FormatOptions = {}): string {
    return formatUnits(units, decimals, options, "single");
  },

  /** Display only. A sum of several valid amounts can exceed the limit for a single amount. */
  formatTotal(units: bigint, decimals: number, options: FormatOptions = {}): string {
    return formatUnits(units, decimals, options, "total");
  },
};

function formatUnits(units: bigint, decimals: number, options: FormatOptions, kind: "single" | "total"): string {
  const places = checkDecimals(decimals);
  if (typeof units !== "bigint" || units < 0n || (kind === "single" && units > MAX_UNITS)) throw new InvalidAmount("an amount is a bigint from 0 to 2^128 - 1", { units: String(units) });
  const { maxFraction } = options;
  if (maxFraction !== undefined && (!Number.isInteger(maxFraction) || maxFraction < 0 || maxFraction > 255)) throw new InvalidArgument("maxFraction is an integer from 0 to 255", { maxFraction });
  const digits = units.toString().padStart(places + 1, "0");
  let whole = digits.slice(0, digits.length - places);
  let fraction = digits.slice(digits.length - places);
  if (maxFraction !== undefined) fraction = fraction.slice(0, maxFraction);
  fraction = fraction.replace(/0+$/, "");
  if (options.grouping === true) whole = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}
