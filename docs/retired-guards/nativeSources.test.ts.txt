// Desktop only: what the Rust sources of the native side may do beside `tauri.conf.json`, with every
// file under `src-tauri/src` read together. Tauri enables a capability at run time through
// `Manager::add_capability` (its default `dynamic-acl` feature), and a plugin registered a second
// time replaces the first one of the same name. `capabilities.test.ts` checks the configuration, the
// website capability and the opener plugin's registration in `lib.rs`; this file checks that no Rust
// source adds a capability, generates a second context or names the opener plugin's crate elsewhere.

import { expect, test } from "vitest";

/** Every Rust source file of the app as text, by path, through Vite's `?raw` imports. */
const sources = import.meta.glob<string>("../src-tauri/src/**/*.rs", { query: "?raw", import: "default", eager: true });

/** Rust source without its line comments, so a comment neither passes nor hides a check. */
const code = (text: string) => text.replace(/\/\/[^\n]*/g, "");
const rustCode = Object.values(sources).map(code).join("\n");

test("the checks read every Rust source file, lib.rs and main.rs among them", () => {
  expect(Object.keys(sources)).toEqual(expect.arrayContaining(["../src-tauri/src/lib.rs", "../src-tauri/src/main.rs"]));
});

test("no Rust source enables a capability at run time", () => {
  expect(rustCode).not.toContain("add_capability");
});

test("the context is generated once, and the opener plugin's crate is named once, in lib.rs", () => {
  expect(rustCode.match(/generate_context!/g)).toEqual(["generate_context!"]);
  expect(rustCode.match(/tauri_plugin_opener/g)).toEqual(["tauri_plugin_opener"]);
  expect(code(sources["../src-tauri/src/lib.rs"])).toContain("tauri_plugin_opener");
});
