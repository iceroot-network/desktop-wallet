import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChainError, MAX_ANSWER_BYTES, nodePost } from "./heartwood";
import { errorText, isNodeFailure } from "./network";
import { reconnectDelay } from "./lifecycle";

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
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable", message: "The wallet could not reach the node. Try again in a moment.", details: { reason: "unreachable" } });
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

test("a 429 is a rate-limited error with the wait the Retry-After header named, inside the app and outside it", async () => {
  bridge.native = true;
  bridge.invoke.mockResolvedValueOnce({ status: 429, headers: [["Retry-After", "7"], ["content-type", "text/html"]], body: bytes("<html>slow down</html>") });
  const limited = await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason);
  expect(limited).toBeInstanceOf(ChainError);
  expect(limited).toMatchObject({ code: "rate-limited", message: "The node is limiting requests. Try again later.", details: { status: 429, retryAfterSeconds: 7 } });
  expect(errorText(limited, "Could not connect")).toBe("The node is limiting requests. Try again in 7 seconds.");
  expect(isNodeFailure(limited)).toBe(true);
  expect(reconnectDelay(1, limited)).toBe(7_000);

  bridge.native = false;
  const fetcher = vi.fn().mockResolvedValue(new Response('{"message":"too_many_requests"}', { status: 429, headers: { "Retry-After": "7" } }));
  vi.stubGlobal("fetch", fetcher);
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "rate-limited", details: { status: 429, retryAfterSeconds: 7 } });
});

test("a 429 without a usable Retry-After has no wait, and the sentence and the backoff are the general ones", async () => {
  bridge.native = true;
  for (const headers of [[], [["retry-after", "Wed, 21 Oct 2026 07:28:00 GMT"]], [["retry-after", "0"]], [["retry-after", "1.5"]]]) {
    bridge.invoke.mockResolvedValueOnce({ status: 429, headers, body: bytes('{"message":"too_many_requests"}') });
    const limited = await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason);
    expect(limited).toMatchObject({ code: "rate-limited", details: { status: 429 } });
    expect((limited as ChainError).details).not.toHaveProperty("retryAfterSeconds");
    expect(errorText(limited, "Could not connect")).toBe("The node is limiting requests. Try again later.");
    expect(reconnectDelay(2, limited)).toBe(4_000);
  }
  // A wait longer than a minute is not honoured, as with the SDK's own rate-limit error.
  bridge.invoke.mockResolvedValueOnce({ status: 429, headers: [["retry-after", "600"]], body: bytes("{}") });
  const long = await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason);
  expect(errorText(long, "Could not connect")).toBe("The node is limiting requests. Try again later.");
  expect(reconnectDelay(1, long)).toBe(2_000);
});

test("a node that did not answer in time is told apart from one that could not be reached", async () => {
  bridge.native = true;
  // The app's command reports its own timeout as a plain failure; the wait tells the two apart.
  const clock = vi.spyOn(Date, "now");
  try {
    clock.mockReturnValueOnce(1_000).mockReturnValueOnce(1_000 + 12_000);
    bridge.invoke.mockRejectedValueOnce("The node request failed: error sending request");
    expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ code: "unavailable", message: "The node did not answer in time. Try again in a moment.", details: { reason: "timeout" } });
    clock.mockReturnValueOnce(1_000).mockReturnValueOnce(1_000 + 40);
    bridge.invoke.mockRejectedValueOnce("The node request failed: error sending request");
    expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ message: "The wallet could not reach the node. Try again in a moment.", details: { reason: "unreachable" } });
  } finally { clock.mockRestore(); }
  // Outside the app, the request's own limit raises a TimeoutError.
  bridge.native = false;
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError")));
  expect(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason)).toMatchObject({ details: { reason: "timeout" } });
});

test("both sentences are node failures, and an answer that is too large or not UTF-8 is neither", async () => {
  bridge.native = true;
  bridge.invoke.mockRejectedValueOnce("refused");
  expect(isNodeFailure(await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason))).toBe(true);
  bridge.invoke.mockResolvedValueOnce({ status: 200, headers: [], body: new Array(MAX_ANSWER_BYTES + 1).fill(32) });
  const large = await nodePost(BASE, "/network/status", {}).catch((reason: unknown) => reason);
  expect(large).toMatchObject({ code: "unavailable", message: "The network is unavailable. Try again in a moment." });
  expect((large as ChainError).details).not.toHaveProperty("reason");
});
