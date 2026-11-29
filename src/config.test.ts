// Desktop only: the native configuration must agree with network.ts. The relay is written in
// two places (network.ts, and lib.rs's state check and node_request command), and the WebAssembly
// module needs its CSP source; a mismatch fails only at run time inside the app, so it is checked
// here. The browser wallet checks its manifest's CSP instead, and the mobile wallet its own
// capability file with the hosted endpoint.

import { expect, test } from "vitest";
import { PLUGIN_GRANTS } from "./pluginGrants";
// The files as text, through Vite's `?raw` imports.
import capabilityText from "../src-tauri/capabilities/main.json?raw";
import configText from "../src-tauri/tauri.conf.json?raw";
import rustText from "../src-tauri/src/lib.rs?raw";

/** The sources of one directive of a CSP. */
function sources(csp: string, directive: string): string[] {
  const entry = csp.split(";").map(part => part.trim().split(/\s+/)).find(([name]) => name === directive);
  if (!entry) throw new Error(`no ${directive} in ${csp}`);
  return entry.slice(1);
}

test("the capability grants nothing of the HTTP plugin: node requests leave through node_request", () => {
  const capability = JSON.parse(capabilityText) as { permissions: (string | { identifier: string })[] };
  const identifiers = capability.permissions.map(permission => typeof permission === "string" ? permission : permission.identifier);
  expect(identifiers.filter(identifier => identifier.toLowerCase().startsWith("http:"))).toEqual([]);
});


test("the capability grants the window and the app, and exactly the plugin commands of the key flows", () => {
  // An exact list, in order: a new grant is a reviewed change of this test and of native-pins.json. No
  // `iceroot:default` (it holds every command), no set, no `deny-` entry, no scope, no other plugin.
  const capability = JSON.parse(capabilityText) as { permissions: unknown[] };
  expect(capability.permissions.every(permission => typeof permission === "string")).toBe(true);
  expect(capability.permissions).toEqual(["core:app:default", "core:window:default", ...PLUGIN_GRANTS]);
});

test("node_request sends only where a saved network names, and its client takes no proxy", () => {
  // The legacy relay and its kind are gone: a node request goes only to an address a saved profile names.
  expect(rustText).not.toContain("DEVNET_RELAY");
  expect(rustText).not.toContain('"devnet" =>');
  // node_request sends to the address the request names, after the check of where it may go.
  expect(rustText).toContain("node_request_allowed(&request, &saved)?;");
  expect(rustText).toContain("send_node_request(&base, request).await");
  // ClientBuilder::no_proxy() clears the caller's proxies and turns the environment and system
  // proxy matcher off. No Rust test can set a proxy variable: set_var is a forbidden name there.
  expect(rustText).toMatch(/reqwest::Client::builder\(\)\s*\.no_proxy\(\)/);
});

test("the CSP lets nothing but the page's own scripts run: no WebAssembly compile, no eval", () => {
  const { app } = JSON.parse(configText) as { app: { security: { csp: string; devCsp: string } } };
  for (const csp of [app.security.csp, app.security.devCsp]) {
    const scripts = sources(csp, "script-src");
    expect(scripts).not.toContain("'wasm-unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-eval'");
    // Node requests leave from Rust through node_request, so the webview never reaches the relay.
    expect(sources(csp, "connect-src")).not.toContain("http://127.0.0.1:27669");
    // The plugin's commands use the IPC the app already has: the post-quantum keys need no new source, and no
    // page can send a request to a node or to any host. The list is exact: no prefix or pattern, so an added
    // source, even one that starts like the dev server's address, fails here.
    const dev = csp === app.security.devCsp ? ["http://127.0.0.1:5173", "ws://127.0.0.1:5173"] : [];
    expect(sources(csp, "connect-src")).toEqual(["'self'", "ipc:", "http://ipc.localhost", ...dev]);
    // The production policy holds no development address at all, in any directive.
    if (csp === app.security.csp) expect(csp).not.toContain("127.0.0.1");
  }
});

test("the Permissions-Policy header denies the features of tauri-runtime's permission kinds, and leaves the clipboard write", () => {
  const { app } = JSON.parse(configText) as { app: { security: { headers?: Record<string, unknown> } } };
  const policy = app.security.headers?.["Permissions-Policy"];
  // Tauri joins a list's members with ", " into the one header it adds to every page it serves.
  expect(Array.isArray(policy)).toBe(true);
  const members = (Array.isArray(policy) ? policy : []).map(String);
  // Each member denies its feature to every origin, the pages' own included.
  expect(members.filter(member => !/^[a-z][a-z0-9-]*=\(\)$/.test(member))).toEqual([]);
  const denied = members.map(member => member.slice(0, -"=()".length));
  // The features of the permission kinds tauri-runtime defines for run()'s handler, which answers Deny
  // (which kinds a webview passes on depends on the platform): camera, microphone, location, clipboard
  // reads, display capture, MIDI, the sensors, protected media, local fonts, window placement and autoplay.
  expect(denied).toEqual(
    expect.arrayContaining([
      "accelerometer", "ambient-light-sensor", "autoplay", "camera", "clipboard-read", "display-capture",
      "encrypted-media", "geolocation", "gyroscope", "local-fonts", "magnetometer", "microphone", "midi",
      "window-management"
    ])
  );
  // The copy buttons write with navigator.clipboard.writeText.
  expect(denied).not.toContain("clipboard-write");
});
