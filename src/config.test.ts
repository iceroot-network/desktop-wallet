// Desktop only: the native configuration must agree with network.ts. The relay is written in
// three places (network.ts, the HTTP permission, the Rust state check), and the WebAssembly
// module needs its CSP source; a mismatch fails only at run time inside the app, so it is checked
// here. The browser wallet checks its manifest's CSP instead (browser-wallet.md, step 2), and the
// mobile wallet its own capability file with the hosted endpoint.

import { expect, test } from "vitest";
import { DEVNET_RELAY } from "./network";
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

test("the HTTP plugin may reach the devnet relay and nothing else", () => {
  const capability = JSON.parse(capabilityText) as { permissions: (string | { identifier: string; allow?: { url: string }[] })[] };
  const http = capability.permissions.filter(permission => typeof permission !== "string" && permission.identifier.startsWith("http:"));
  expect(http).toEqual([{ identifier: "http:default", allow: [{ url: `${DEVNET_RELAY}/*` }] }]);
});

test("the capability grants the window, the app and the relay's HTTP requests, and nothing of the SDK's native plugin", () => {
  // The wallet runs the SDK's WebAssembly entry, which needs no permission of the native plugin.
  // On the plugin (desktop-wallet.md, steps 1 and 3), a wallet grants `iceroot:default`, which
  // leaves `keystore_decrypt` out, and adds `iceroot:allow-keystore-decrypt` only with a backup
  // screen that shows the phrase.
  const capability = JSON.parse(capabilityText) as { permissions: (string | { identifier: string })[] };
  const granted = capability.permissions.map(permission => typeof permission === "string" ? permission : permission.identifier);
  expect(granted).toEqual(["core:app:default", "core:window:default", "http:default"]);
});

test("the Rust state check accepts the same relay", () => {
  expect(rustText).toContain(`const DEVNET_RELAY: &str = "${DEVNET_RELAY}";`);
});

test("the CSP lets the SDK's WebAssembly compile, and nothing else run", () => {
  const { app } = JSON.parse(configText) as { app: { security: { csp: string; devCsp: string } } };
  for (const csp of [app.security.csp, app.security.devCsp]) {
    const scripts = sources(csp, "script-src");
    expect(scripts).toContain("'wasm-unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-eval'");
    // Node requests leave from Rust through the HTTP plugin, so the webview never reaches the relay.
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
