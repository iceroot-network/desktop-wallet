import { beforeAll, expect, test } from "vitest";
import { Amount as sdk, init } from "@iceroot-network/sdk";
import { Amount } from "./amount";

// The SDK's own `Amount` is the reference: every case here is answered by both, and must be answered the same.
beforeAll(async () => { await init(); });

const outcome = (run: () => unknown) => {
  try { return { value: String(run()) }; } catch (error) { const { name, message, details } = error as { name: string; message: string; details?: unknown }; return { name, message, details }; }
};

test("parses decimal text as the SDK does, and refuses what it refuses", () => {
  const texts = ["1.5", "1", "0.5", ".5", "5.", "", "-1", "+1", "1e3", "1.123456789", "001", "0", "1_0", "1,0", " 1", "1 ", "٣", "0.00000001", "1.50000000",
    "340282366920938463463374607431768211455", "340282366920938463463374607431768211456", "99999999999999999999999999999999999999999"];
  for (const decimals of [0, 2, 8, 18]) for (const text of texts) expect(outcome(() => Amount.parse(text, decimals)), `${JSON.stringify(text)} at ${decimals}`).toEqual(outcome(() => sdk.parse(text, decimals)));
  expect(outcome(() => Amount.parse("1", 39))).toEqual(outcome(() => sdk.parse("1", 39)));
  expect(outcome(() => Amount.parse("1", -1))).toEqual(outcome(() => sdk.parse("1", -1)));
});

test("formats base units as the SDK does", () => {
  const units = [0n, 1n, 5n, 99n, 100n, 150000000n, 199999999n, 123456789012345n, 1234567n, 100000000000000000000n, (1n << 128n) - 1n, 1n << 128n, -1n];
  const options = [{}, { grouping: true }, { maxFraction: 0 }, { maxFraction: 2 }, { maxFraction: 3, grouping: true }, { maxFraction: 255 }, { maxFraction: 256 }, { maxFraction: 1.5 }];
  for (const decimals of [0, 2, 8, 18, 38]) for (const value of units) for (const option of options) {
    expect(outcome(() => Amount.format(value, decimals, option)), `${value} at ${decimals} ${JSON.stringify(option)}`).toEqual(outcome(() => sdk.format(value, decimals, option)));
  }
  expect(outcome(() => Amount.format(1n, 39))).toEqual(outcome(() => sdk.format(1n, 39)));
});
