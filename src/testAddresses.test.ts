import { expect, test } from "vitest";
import { addressProblemFor } from "./heartwood";
import { addressFor, keyOf } from "./test/addresses";

test("the addresses made for tests are valid addresses of the recorded network, stable and distinct", () => {
  for (const seed of ["a", "b", "phrase#0", "phrase#1"]) expect(addressProblemFor(addressFor(seed), "tice")).toBeNull();
  expect(addressFor("a")).toBe(addressFor("a"));
  expect(new Set(["a", "b", "phrase#0", "phrase#1"].map(addressFor)).size).toBe(4);
  expect(keyOf("words", 0).address).not.toBe(keyOf("words", 1).address);
  expect(keyOf("words", 2)).toEqual(keyOf("words", 2));
  expect(keyOf("words", 0).publicKey).toMatch(/^[0-9a-f]{32}$/);
});
