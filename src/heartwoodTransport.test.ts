import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChainError, MAX_ANSWER_BYTES, nodePost } from "./heartwood";

const bridge = vi.hoisted(() => ({ native: false, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => bridge.native, invoke: bridge.invoke }));

const BASE = "http://127.0.0.11:27669/api";
const bytes = (text: string) => [...new TextEncoder().encode(text)];

beforeEach(() => { bridge.native = false; bridge.invoke.mockReset(); });
afterEach(() => { vi.unstubAllGlobals(); });

test("inside the app, a request leaves through node_request with the address, method, target, two headers and the body", async () => {
  bridge.native = true;
  bridge.invoke.mockResolvedValue({ status: 200, headers: [], body: bytes('{"ok":true}') });
  await expect(nodePost(BASE, "/network/status", { network_identifier: { blockchain: "iceroot", network: "devnet" } })).resolves.toEqual({ ok: true });
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  const [command, args] = bridge.invoke.mock.calls[0]!;
  expect(command).toBe("node_request");
  expect(Object.keys(args)).toEqual(["request"]);
  expect(args.request).toEqual({
    base: BASE, method: "POST", target: "/network/status",
    headers: [["accept", "application/json"], ["content-type", "application/json"]],
    body: '{"network_identifier":{"blockchain":"iceroot","network":"devnet"}}',
  });
});

test("a node's error answer is a refusal with its code in the details, and a server error reads as unavailable", async () => {
  bridge.native = true;
  bridge.invoke.mockResolvedValueOnce({ status: 400, headers: [], body: bytes('{"code":1001,"message":"network_mismatch","retriable":false}') });
  const refused = await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason);
  expect(refused).toBeInstanceOf(ChainError);
  expect(refused).toMatchObject({ code: "refused", message: "The node refused the request.", details: { status: 400, nodeCode: "network_mismatch" } });
  bridge.invoke.mockResolvedValueOnce({ status: 503, headers: [], body: bytes('{"code":6001,"message":"unavailable"}') });
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "refused", message: "The network is unavailable. Try again in a moment.", details: { status: 503 } });
});

test("a command that fails, an answer that is not JSON and an answer that is not UTF-8 are all unavailable", async () => {
  bridge.native = true;
  bridge.invoke.mockRejectedValueOnce("The node request failed: connection refused");
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable", message: "The network is unavailable. Try again in a moment." });
  bridge.invoke.mockResolvedValueOnce({ status: 200, headers: [], body: bytes("<html>") });
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable" });
  bridge.invoke.mockResolvedValueOnce({ status: 200, headers: [], body: [0xff, 0xfe] });
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable" });
});

test("outside the app it uses fetch, follows no redirect and caps the answer", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{"ok":1}', { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(nodePost(BASE, "/network/list", {})).resolves.toEqual({ ok: 1 });
  expect(fetcher).toHaveBeenCalledWith(`${BASE}/network/list`, expect.objectContaining({ method: "POST", redirect: "error", body: "{}" }));
  expect(Object.keys(fetcher.mock.calls[0]![1].headers).sort()).toEqual(["accept", "content-type"]);
  fetcher.mockResolvedValueOnce(new Response(new Uint8Array(MAX_ANSWER_BYTES + 1), { status: 200 }));
  expect(await nodePost(BASE, "/network/list", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable" });
  fetcher.mockRejectedValueOnce(new TypeError("redirect"));
  expect(await nodePost(BASE, "/network/list", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable" });
});
