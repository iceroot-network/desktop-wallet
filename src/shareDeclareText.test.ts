import { expect, test } from "vitest";
import { estimatedActivationMs, shareDeclareMeaning } from "./shareDeclareText";

// The network epoch of the indexer's worked example: 2026-01-01 00:00:00 UTC.
const EPOCH = 1_767_225_600;

test("a declaration takes effect at the first interval start of its own grid at least 24 hours after its block", () => {
  // indexer.md 6.6: a declaration at second 100,000 with daily terms takes effect at second 259,200.
  expect(estimatedActivationMs((EPOCH + 100_000) * 1000, 1, EPOCH)).toBe((EPOCH + 259_200) * 1000);
  const noon = Date.UTC(2026, 11, 18, 12);
  expect(estimatedActivationMs(noon, 1, EPOCH)).toBe(Date.UTC(2026, 11, 20));
  // Weekly terms count in weeks from the epoch (Thursdays here).
  expect(estimatedActivationMs(noon, 7, EPOCH)).toBe(Date.UTC(2026, 11, 24));
  // Exactly on a start: 24 hours later is itself a start.
  expect(estimatedActivationMs(Date.UTC(2026, 11, 18), 1, EPOCH)).toBe(Date.UTC(2026, 11, 19));
});

test("no estimate is made without the network's epoch or for a length the network does not know", () => {
  expect(estimatedActivationMs(Date.now(), 1, null)).toBeNull();
  expect(estimatedActivationMs(Date.now(), 3, EPOCH)).toBeNull();
});

test("the meaning says when the terms take effect and that the voters' payments are sent by the validator", () => {
  const text = shareDeclareMeaning(7, Date.UTC(2026, 11, 24));
  expect(text).toContain("at least 24 hours after the block that holds this transaction (estimated: 2026-12-24 00:00:00 UTC)");
  expect(text).toContain("7-day schedule");
  expect(text).toContain("The network does not pay the voters: you must send their payments yourself, from the address above");
  expect(shareDeclareMeaning(1, null)).not.toContain("estimated");
  expect(shareDeclareMeaning(1, null)).toContain("daily schedule");
});
