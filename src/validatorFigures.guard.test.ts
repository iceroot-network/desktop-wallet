// The figures of the Validator page are integer arithmetic and bigint. A floating-point parse, a `Number(` of anything or
// a `.toFixed` in the files that make them would let an amount or a ratio drift, so those files may name none.
import { expect, test } from "vitest";

interface NodeFs { readFileSync(path: URL, encoding: "utf8"): string }
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const here: string = "./";

const FILES = ["validatorFigures.ts", "validatorReads.ts", "validatorTotals.ts", "validatorUi.tsx", "ValidatorDashboard.tsx", "ValidatorRewards.tsx", "ValidatorSections.tsx"];
const BANNED: readonly [string, RegExp][] = [
  ["parseFloat", /\bparseFloat\b/],
  ["Number.parseFloat", /Number\s*\.\s*parseFloat/],
  ["Number(", /\bNumber\s*\(/],
  [".toFixed", /\.\s*toFixed\b/],
  [".toLocaleString", /\.\s*toLocaleString\b/],
  ["unary plus on text", /[=(,]\s*\+\s*[A-Za-z_]/],
];

/** Code with its comments and string literals blanked, so that only what runs is read. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").replace(/"(?:[^"\\\n]|\\.)*"/g, '""').replace(/`(?:[^`\\]|\\.)*`/g, "``");
}

test("the Validator page's files make no floating-point amount", () => {
  for (const file of FILES) {
    const source = code(fs.readFileSync(new URL(`${here}${file}`, import.meta.url), "utf8"));
    for (const [name, pattern] of BANNED) expect(pattern.test(source), `${file} must not use ${name}`).toBe(false);
  }
});
