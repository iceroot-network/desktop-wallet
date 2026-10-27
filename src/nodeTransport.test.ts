// Desktop only: node requests reach the Tauri HTTP plugin through `nodeTransport` in network.ts.
// It hands the plugin a copy of the request's own enumerable options with `maxRedirections` 0, and
// before the plugin is called it refuses a request that names an option outside the SDK's, that
// has one of the plugin's client options, or that sets another redirect limit. The transport is
// the one `openNetwork` hands the SDK, and the SDK sends its real requests through it to the
// recorded devnet. httpPluginGuard.test.ts checks that no other source names the plugin.

import { afterEach, expect, test, vi } from "vitest";
import type { Transport } from "@iceroot-network/sdk";
import { DEVNET_RELAY, defaultNetwork, openNetwork } from "./network";
import { replayTransport } from "./test/replay";

const mocks = vi.hoisted(() => ({
  plugin: vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(),
  transports: [] as (Transport | undefined)[],
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.plugin }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@iceroot-network/sdk", async original => {
  const sdk = await original<typeof import("@iceroot-network/sdk")>();
  return {
    ...sdk,
    connect: (...args: Parameters<typeof sdk.connect>) => {
      mocks.transports.push(args[1]?.transport);
      return sdk.connect(...args);
    },
  };
});

afterEach(() => {
  mocks.plugin.mockReset();
  mocks.transports.length = 0;
});

/** The request options the SDK gives its transport: the request itself, and redirects off. */
const SDK_OPTIONS = ["body", "headers", "maxRedirections", "method", "redirect", "signal"];

/**
 * Connects as the app does inside Tauri, with the plugin answering from the recording. Returns the
 * transport the SDK was given and the plugin's calls while connecting.
 */
async function connected(): Promise<{ transport: Transport; calls: Parameters<Transport>[] }> {
  mocks.plugin.mockImplementation(replayTransport().transport);
  await openNetwork(defaultNetwork);
  const transport = mocks.transports.at(-1);
  if (transport === undefined) throw new Error("openNetwork handed the SDK no transport");
  return { transport, calls: [...mocks.plugin.mock.calls] };
}

test("connects through the plugin with the SDK's request options only, and redirects off", async () => {
  const { calls } = await connected();
  expect(calls.length).toBeGreaterThan(0);
  for (const [input, init] of calls) {
    expect(String(input).startsWith(`${DEVNET_RELAY}/`)).toBe(true);
    expect(Object.keys(init ?? {}).filter(name => !SDK_OPTIONS.includes(name))).toEqual([]);
    expect(Reflect.get(init ?? {}, "maxRedirections")).toBe(0);
  }
});

test("refuses a proxy, the plugin's other client options, another option or a redirect limit other than 0 before the plugin is called", async () => {
  const { transport, calls } = await connected();
  // A request the SDK sent, as the plugin received it: each case adds one thing to it.
  const [input, sent] = calls[0];
  const request: RequestInit = Object.assign({}, sent);
  const proxy = { all: "http://127.0.0.1:9" };
  const noLimit: RequestInit = Object.assign({}, request);
  Reflect.deleteProperty(noLimit, "maxRedirections");
  const cases: [string, RequestInit][] = [
    ["a proxy", Object.assign({}, request, { proxy })],
    ["a proxy with its own settings", Object.assign({}, request, { proxy: { http: { url: "http://127.0.0.1:9", noProxy: "" } } })],
    ["client settings", Object.assign({}, request, { danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true } })],
    ["a connect timeout", Object.assign({}, request, { connectTimeout: 1 })],
    ["another request option", Object.assign({}, request, { cache: "no-store" })],
    ["an inherited proxy", Object.assign(Object.create({ proxy }), request)],
    ["an inherited proxy that is not enumerable", Object.assign(Object.create(Object.defineProperty({}, "proxy", { value: proxy })), request)],
    ["a redirect limit", Object.assign({}, request, { maxRedirections: 3 })],
    ["no redirect limit", noLimit],
  ];
  mocks.plugin.mockClear();
  for (const [what, init] of cases) {
    await expect(transport(input, init), what).rejects.toThrow(TypeError);
  }
  expect(mocks.plugin).not.toHaveBeenCalled();
  // The request itself still goes through, as a copy, and so does one with a body.
  await transport(input, request);
  expect(mocks.plugin).toHaveBeenCalledOnce();
  expect(mocks.plugin.mock.calls[0][1]).toEqual(request);
  expect(mocks.plugin.mock.calls[0][1]).not.toBe(request);
  const posted: RequestInit = Object.assign({}, request, { method: "POST", body: "{}" });
  await transport(input, posted);
  expect(mocks.plugin).toHaveBeenCalledTimes(2);
  expect(mocks.plugin.mock.calls[1][1]).toEqual(posted);
  expect(mocks.plugin.mock.calls[1][1]).not.toBe(posted);
  expect(Reflect.get(mocks.plugin.mock.calls[1][1] ?? {}, "maxRedirections")).toBe(0);
});
