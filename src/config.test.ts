// Desktop only: the native configuration must agree with network.ts. The relay is written in
// two places (network.ts, and lib.rs's state check and node_request command), and the WebAssembly
// module needs its CSP source; a mismatch fails only at run time inside the app, so it is checked
// here. The browser wallet checks its manifest's CSP instead, and the mobile wallet its own
// capability file with the hosted endpoint.

import { expect, test } from "vitest";
import { DEVNET_RELAY } from "./network";
import { INVALID_NODE_BASES, VALID_NODE_BASES, validNodeBase } from "./networks";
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

test("the capability grants the window and the app, and nothing of the SDK's native plugin", () => {
  // The wallet runs the SDK's WebAssembly entry, which needs no permission of the native plugin.
  // On the plugin (quickstart/tauri.md), a wallet grants `iceroot:default`, which
  // leaves `keystore_decrypt` out, and adds `iceroot:allow-keystore-decrypt` only with a backup
  // screen that shows the phrase.
  const capability = JSON.parse(capabilityText) as { permissions: (string | { identifier: string })[] };
  const granted = capability.permissions.map(permission => typeof permission === "string" ? permission : permission.identifier);
  expect(granted).toEqual(["core:app:default", "core:window:default"]);
});

test("the Rust state check and node_request accept the same relay, and node_request's client takes no proxy", () => {
  expect(rustText).toContain(`const DEVNET_RELAY: &str = "${DEVNET_RELAY}";`);
  // node_request sends to the address the request names, after the check of where it may go.
  expect(rustText).toContain("node_request_allowed(&request, &saved)?;");
  expect(rustText).toContain("send_node_request(&base, request).await");
  // ClientBuilder::no_proxy() clears the caller's proxies and turns the environment and system
  // proxy matcher off. No Rust test can set a proxy variable: set_var is a forbidden name there.
  expect(rustText).toMatch(/reqwest::Client::builder\(\)\s*\.no_proxy\(\)/);
});

test("the Rust node address check reads the same addresses as networks.ts", () => {
  // The same fixtures as networks.test.ts; each is also a literal in the Rust test, so the two
  // checks cannot drift apart without one of these tests failing.
  for (const base of [...VALID_NODE_BASES, ...INVALID_NODE_BASES]) {
    expect(rustText, base).toContain(`"${base}"`);
  }
  for (const base of VALID_NODE_BASES) expect(validNodeBase(base), base).toBe(true);
  for (const base of INVALID_NODE_BASES) expect(validNodeBase(base), base).toBe(false);
  expect(rustText).toContain("fn validate_node_base(base: &str) -> bool");
  expect(rustText).toContain("const PROBE_TARGETS: [&str; 5]");
});

test("the CSP lets the SDK's WebAssembly compile, and nothing else run", () => {
  const { app } = JSON.parse(configText) as { app: { security: { csp: string; devCsp: string } } };
  for (const csp of [app.security.csp, app.security.devCsp]) {
    const scripts = sources(csp, "script-src");
    expect(scripts).toContain("'wasm-unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-eval'");
    // Node requests leave from Rust through node_request, so the webview never reaches the relay.
    expect(sources(csp, "connect-src")).not.toContain(new URL(DEVNET_RELAY).origin);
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
