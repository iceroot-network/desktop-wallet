import { expect, test } from "vitest";
// Tests load three stylesheets only (vite.config.ts:18), so this one is read from disk as text,
// as src/test/stylesheets.ts reads stylesheets.
interface NodeFs { readFileSync(path: URL, encoding: "utf8"): string }
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), "utf8");
const css = read("./wallet-pages.css");
/** The declarations of every rule whose selector list holds exactly `selector`. */
const rules = (selector: string) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .filter(([, selectors]) => selectors.split(",").some(item => item.trim() === selector)).map(([, , body]) => body);

test("the wallet pages wrap every address they show and cut none short", () => {
  expect(css).not.toMatch(/text-overflow/);
  for (const [selector, source, className] of [
    [".tx-facts dd", "./WalletPages.tsx", "tx-facts"],
    [".tx-facts dt code", "./WalletPages.tsx", "tx-facts"],
    [".validator-row code", "./GovernancePage.tsx", "validator-row"]
  ]) {
    expect(rules(selector).join(";")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(read(source)).toContain(`className="${className}"`);
  }
  // A transfer's recipient address sits in the facts term, which must be able to shrink for it to wrap.
  expect(rules(".tx-facts dt").length).toBeGreaterThan(0);
  expect(rules(".tx-facts dt").join(";")).not.toMatch(/flex:\s*none|flex-shrink:\s*0/);
});
