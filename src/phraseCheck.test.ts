import { expect, test } from "vitest";
import { placementsComplete, placementsCorrect, verifyChallenge } from "./phraseCheck";

test("picks three positions with different words, and decoys that are not in the phrase", () => {
  const words = "a b c d e f a b c d e f".split(" ");
  for (let run = 0; run < 20; run++) {
    const { slots, bank } = verifyChallenge(words, ["a", "x", "y", "y", "z", "w"]);
    expect(slots).toEqual([...slots].sort((x, y) => x - y));
    expect(new Set(slots.map(slot => words[slot])).size).toBe(3);
    // The three missing words and three decoys, in alphabetical order.
    expect(bank).toHaveLength(6);
    expect(bank.filter(word => ["x", "y", "z"].includes(word))).toEqual(["x", "y", "z"]);
    expect(bank).toEqual([...bank].sort());
  }
  expect(() => verifyChallenge(["a", "a", "b"], [])).toThrow("three different words");
});

test("is complete when every slot holds a word, and correct only with the phrase's words", () => {
  const words = ["river", "canal", "orbit", "glance"];
  const slots = [0, 2];
  expect(placementsComplete(slots, { 0: "river" })).toBe(false);
  expect(placementsComplete(slots, { 0: "river", 2: "canal" })).toBe(true);
  expect(placementsCorrect(words, slots, { 0: "river", 2: "canal" })).toBe(false);
  expect(placementsCorrect(words, slots, { 0: "river", 2: "orbit" })).toBe(true);
});
