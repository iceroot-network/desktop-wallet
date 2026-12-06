import { expect, test } from "vitest";
import { Amount } from "./amount";
import vectors from "./test/amount-vectors.json";

// `test/amount-vectors.json` holds the answers of the SDK's own `Amount` (0.1.0), recorded once before the
// package was removed from this repository. Every case here is answered by `./amount` the same way: the same
// value, or the same refusal with the same name, message and details.
type Outcome = { value?: string; name?: string; message?: string; details?: unknown };

const outcome = (run: () => unknown): Outcome => {
  try { return { value: String(run()) }; } catch (error) { const { name, message, details } = error as { name: string; message: string; details?: unknown }; return { name, message, details }; }
};

test("parses decimal text as the recorded answers do, and refuses what they refuse", () => {
  expect(vectors.parse.length).toBe(90);
  for (const { decimals, text, outcome: expected } of vectors.parse) expect(outcome(() => Amount.parse(text, decimals)), `${JSON.stringify(text)} at ${decimals}`).toEqual(expected);
});

test("formats base units as the recorded answers do", () => {
  expect(vectors.format.length).toBe(521);
  for (const { decimals, units, options, outcome: expected } of vectors.format) {
    expect(outcome(() => Amount.format(BigInt(units), decimals, options)), `${units} at ${decimals} ${JSON.stringify(options)}`).toEqual(expected);
  }
});
