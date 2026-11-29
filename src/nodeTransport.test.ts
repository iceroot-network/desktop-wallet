// Desktop only: node requests leave through the app's `node_request` command (src-tauri/src/lib.rs),
// called by `nodeTransport` in network.ts. The command takes the method, the target below the relay,
// the headers and a text body, and nothing else; before it is called the transport refuses a request
// that names an option outside the SDK's, whose URL is not below the relay, or whose body is not
// text. The command's answer reaches the SDK as a `Response`. The transport is the one `openNetwork`
// hands the SDK, and the SDK sends its real requests through it to the recorded devnet.
// httpPluginGuard.v2.test.ts checks that the app carries no HTTP plugin.

import { afterEach, expect, test, vi } from "vitest";
import type { Transport } from "@iceroot-network/sdk";
import { DEVNET_RELAY, defaultNetwork, openNetwork } from "./network";
import { replayTransport } from "./test/replay";

/** A node request as the command takes it, and its answer as the command returns it. */
type NodeRequest = { base: string; method: string; target: string; headers: [string, string][]; body: string | null };
type NodeAnswer = { status: number; headers: [string, string][]; body: number[] };

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  transports: [] as (Transport | undefined)[],
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: mocks.invoke }));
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
  mocks.invoke.mockReset();
  mocks.transports.length = 0;
});

/** The command over the recording: it answers each request as the recorded devnet did. */
function recordedCommand() {
  const { transport } = replayTransport();
  return async (command: string, args?: Record<string, unknown>): Promise<NodeAnswer> => {
    expect(command).toBe("node_request");
    const { method, target, headers, body } = args?.request as NodeRequest;
    const answer = await transport(`${DEVNET_RELAY}${target}`, { method, headers, ...(body === null ? {} : { body }) });
    return { status: answer.status, headers: [...answer.headers], body: [...new Uint8Array(await answer.arrayBuffer())] };
  };
}

/**
 * Connects as the app does inside Tauri, with the command answering from the recording. Returns the
 * transport the SDK was given and the command's calls while connecting.
 */
async function connected(): Promise<{ transport: Transport; calls: unknown[][] }> {
  mocks.invoke.mockImplementation(recordedCommand());
  await openNetwork(defaultNetwork);
  const transport = mocks.transports.at(-1);
  if (transport === undefined) throw new Error("openNetwork handed the SDK no transport");
  return { transport, calls: [...mocks.invoke.mock.calls] };
}

test("connects through the node_request command, which receives the method, the target, the headers and the body only", async () => {
  const { calls } = await connected();
  expect(calls.length).toBeGreaterThan(0);
  for (const [command, args] of calls) {
    expect(command).toBe("node_request");
    expect(Object.keys(args as object)).toEqual(["request"]);
    const request = (args as { request: NodeRequest }).request;
    expect(Object.keys(request)).toEqual(["base", "method", "target", "headers", "body"]);
    expect(request.base).toBe(DEVNET_RELAY);
    expect(request.method).toBe("GET");
    expect(request.target.startsWith("/")).toBe(true);
    expect(request.headers.map(([name]) => name).filter(name => !["accept", "content-type"].includes(name))).toEqual([]);
    expect(request.body).toBeNull();
  }
});

test("refuses another request option, a URL outside the relay or a body that is not text before the command is called", async () => {
  const { transport } = await connected();
  const url = `${DEVNET_RELAY}/node/status`;
  const request: RequestInit = { method: "GET", headers: { accept: "application/json" }, redirect: "manual" };
  const cases: [string, string | URL | Request, RequestInit][] = [
    ["a proxy", url, Object.assign({}, request, { proxy: { all: "http://127.0.0.1:9" } })],
    ["client settings", url, Object.assign({}, request, { danger: { acceptInvalidCerts: true, acceptInvalidHostnames: true } })],
    ["a connect timeout", url, Object.assign({}, request, { connectTimeout: 1 })],
    ["another request option", url, Object.assign({}, request, { cache: "no-store" })],
    ["an inherited option", url, Object.assign(Object.create({ proxy: { all: "http://127.0.0.1:9" } }), request)],
    ["another host", "http://127.0.0.2:6003/api/node/status", request],
    ["another path", "http://127.0.0.1:6003/apix/node/status", request],
    ["the relay without a path", DEVNET_RELAY, request],
    ["a request object", new Request(url), request],
    ["a body that is not text", url, Object.assign({}, request, { method: "POST", body: new Uint8Array([123, 125]) })],
  ];
  mocks.invoke.mockClear();
  for (const [what, input, init] of cases) {
    await expect(transport(input, init), what).rejects.toThrow(TypeError);
  }
  expect(mocks.invoke).not.toHaveBeenCalled();
  // The request itself goes through, and so does one with a text body.
  await transport(url, request);
  await transport(`${DEVNET_RELAY}/transactions`, Object.assign({}, request, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  expect(mocks.invoke.mock.calls.map(([, args]) => (args as { request: NodeRequest }).request)).toEqual([
    { base: DEVNET_RELAY, method: "GET", target: "/node/status", headers: [["accept", "application/json"]], body: null },
    { base: DEVNET_RELAY, method: "POST", target: "/transactions", headers: [["content-type", "application/json"]], body: "{}" },
  ]);
});

test("hands the SDK the command's answer as a Response, a redirect and an answer without a body included", async () => {
  const { transport } = await connected();
  const url = `${DEVNET_RELAY}/node/status`;
  mocks.invoke.mockResolvedValueOnce({ status: 200, headers: [["x-block-height", "7"], ["retry-after", "2"]], body: [123, 125] } satisfies NodeAnswer);
  const ok = await transport(url, { method: "GET" });
  expect([ok.status, ok.headers.get("x-block-height"), ok.headers.get("retry-after"), await ok.text()]).toEqual([200, "7", "2", "{}"]);
  // The command follows no redirect: the SDK sees it and refuses it.
  mocks.invoke.mockResolvedValueOnce({ status: 302, headers: [["location", "http://127.0.0.1:9/"]], body: [] } satisfies NodeAnswer);
  expect((await transport(url, { method: "GET" })).status).toBe(302);
  mocks.invoke.mockResolvedValueOnce({ status: 204, headers: [], body: [] } satisfies NodeAnswer);
  const empty = await transport(url, { method: "GET" });
  expect([empty.status, empty.body]).toEqual([204, null]);
  // A request the command refuses or cannot send fails the transport.
  mocks.invoke.mockRejectedValueOnce("The node request failed: connection refused");
  await expect(transport(url, { method: "GET" })).rejects.toBe("The node request failed: connection refused");
});
