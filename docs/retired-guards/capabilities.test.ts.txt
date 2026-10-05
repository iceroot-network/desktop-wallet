// Desktop only: every capability the app enables, and what the website capability grants.
// `config.test.ts` checks `main.json`; this file checks that no capability is enabled beside it and
// `website.json`, that the opener plugin may open only the IceRoot website's address in the default
// browser, and that the plugin adds no click script of its own.

import { expect, test } from "vitest";
// The files as text, through Vite's `?raw` imports.
import websiteText from "../src-tauri/capabilities/website.json?raw";
import configText from "../src-tauri/tauri.conf.json?raw";
import rustText from "../src-tauri/src/lib.rs?raw";

/** The Rust source without its line comments, so a comment neither passes nor hides a check. */
const rustCode = rustText.replace(/\/\/[^\n]*/g, "");

/** The files in `src-tauri` that Tauri reads as configuration: `tauri.conf.json` and any merged over it. */
const configFiles = Object.keys(import.meta.glob("../src-tauri/*"))
  .map(path => path.slice(path.lastIndexOf("/") + 1))
  .filter(name => /^tauri(\.[^/]*)?\.(json5?|toml)$/i.test(name));

test("the app enables the main and website capabilities, and no other", () => {
  // With a non-empty list, only the listed or inlined capabilities are enabled.
  const { app } = JSON.parse(configText) as { app: { security: { capabilities: unknown[] } } };
  expect(app.security.capabilities).toEqual(["main", "website"]);
  // A platform file (`tauri.windows.conf.json`, `Tauri.linux.toml` and the like) would be merged over
  // this list, and `generate_context!` can take capabilities of its own.
  expect(configFiles).toEqual(["tauri.conf.json"]);
  expect(rustCode.match(/generate_context!/g)).toEqual(["generate_context!"]);
  expect(rustCode).toContain(".run(tauri::generate_context!())");
});

test("the website capability opens https://iceroot.com/ in the default browser, and nothing else", () => {
  // The whole object: a `remote`, `webviews`, `deny` or `app` key would widen it. `allow-open-url`
  // alone, since `opener:default` adds every http, https, mailto and tel address and revealing files.
  // The address is matched as a glob pattern, so it holds no wildcard; an entry without `app` matches
  // only a request that names no application.
  expect(JSON.parse(websiteText)).toEqual({
    $schema: "../gen/schemas/desktop-schema.json",
    identifier: "website",
    description: expect.any(String),
    windows: ["main"],
    permissions: [{ identifier: "opener:allow-open-url", allow: [{ url: "https://iceroot.com/" }] }]
  });
});

test("the opener plugin is registered once, without its click script", () => {
  // Its default script sends a `target="_blank"` link, or a link clicked with Ctrl or Shift, to
  // `open_url`. The crate is named once, in this chain: no `init()`, no `Builder::default()`, no
  // second registration and no later setting of the script.
  expect(rustCode.match(/tauri_plugin_opener/g)).toEqual(["tauri_plugin_opener"]);
  expect(rustCode).toMatch(/\.plugin\(\s*tauri_plugin_opener::Builder::new\(\)\s*\.open_js_links_on_click\(false\)\s*\.build\(\),?\s*\)/);
});
