import { expect, test } from "vitest";
import { APP_VERSION } from "./appVersion";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the version the wallet shows is the one of the installed app, in tauri.conf.json and Cargo.toml", () => {
  expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(JSON.parse(read("src-tauri/tauri.conf.json")).version).toBe(APP_VERSION);
  // The package section's own version, not a dependency's.
  const manifest = read("src-tauri/Cargo.toml").replace(/\r\n/g, "\n");
  const own = /^\[package\]\n(?:[^\[]*\n)?version = "([^"]+)"/m.exec(manifest);
  expect(own?.[1]).toBe(APP_VERSION);
});
