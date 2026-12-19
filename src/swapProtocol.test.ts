import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addressFor } from "./test/addresses";
import { SWAP_ORIGIN, SWAP_TESTNET, SwapSession, type SwapRequest } from "./swapProtocol";

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
const fromHex = (value: string) => Uint8Array.from(value.match(/../g)!, part => parseInt(part, 16));
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const sorted = (data: unknown) => JSON.stringify(data, (_, value) => value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value);

const account = addressFor("swap");
const sessionId = random();
const terms = {
  giveAsset: "1".repeat(64), giveAmount: "1", wantAsset: "2".repeat(64), wantAmount: "2",
  expiryHeight: 50, makerNonce: "9007199254740993",
};
const offer = { offerId: "3".repeat(64), offerFile: '{ "makerNonce": 9007199254740993 }\n' };
const take = { ...offer, fee: "1234", takerNonce: "18446744073709551615" };
const signRequest = { account, method: "signSwapOffer", payload: terms };
const takeRequest = { account, method: "takeSwapOffer", payload: take };
const receipt = { offerId: offer.offerId, transactionId: "4".repeat(64), status: "unknown" as const };

type Call = { step: "request" | "claim" | "response"; token: string; packet: string | null };
const invoke = vi.fn<(command: string, args: Call) => Promise<string>>();
beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function exchange(changes: Record<string, unknown> = {}, edit: (text: string) => string = s => s) {
  const token = random();
  const secret = random();
  const claimToken = random();
  const link = SWAP_ORIGIN + "/wallet/desktop#v1." + token + "." + secret;
  const requestId = await sha(token);
  const data = {
    version: 1, kind: "desktop", origin: SWAP_ORIGIN, ...SWAP_TESTNET, sessionId, requestId,
    expiresAt: Date.now() + 180_000, account: null, method: "connectSwap", payload: {}, ...changes,
  };
  const digest = await sha("iceroot.swap.request.v1\n" + sorted(data));
  const request = { ...data, digest };
  const key = await crypto.subtle.importKey("raw", fromHex(secret), "AES-GCM", false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: encoder.encode("iceroot.swap.v1.request." + requestId),
  }, key, encoder.encode(edit(sorted(request))));
  const packet = btoa(String.fromCharCode(...iv, ...new Uint8Array(ciphertext))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const responses = {
    request: JSON.stringify({ packet, claimToken }, null, 2),
    claim: '{"claimed":true}', response: '{"received":true}',
  };
  const steps: string[] = [];
  let response: string | null = null;
  invoke.mockImplementation(async (name, args) => {
    expect(name).toBe("swap_relay");
    expect(args.token).toBe(args.step === "request" ? token : claimToken);
    if (args.step === "response") response = args.packet;
    else expect(args.packet).toBeNull();
    steps.push(args.step);
    return responses[args.step];
  });
  async function reply(expected: object, expectedAccount: string | null = account) {
    expect(steps).toEqual(["request", "claim", "response"]);
    const raw = Uint8Array.from(atob(response!.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
    const plain = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: raw.slice(0, 12), additionalData: encoder.encode("iceroot.swap.v1.response." + requestId),
    }, key, raw.slice(12));
    const text = new TextDecoder().decode(plain);
    const { publicKey, signature, ...rest } = JSON.parse(text);
    expect(text).toBe(sorted({ publicKey, signature, ...rest }));
    expect(rest).toEqual({ requestId, digest, ...SWAP_TESTNET, account: expectedAccount, result: expected });
    expect(publicKey).toMatch(/^04[0-9a-f]{128}$/);
    expect(signature).toMatch(/^[0-9a-f]{128}$/);
    const verify = await crypto.subtle.importKey("raw", fromHex(publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verify, fromHex(signature),
      encoder.encode("iceroot.swap.response.v1\n" + sorted({ ...rest, publicKey })))).toBe(true);
    return publicKey;
  }
  return { link, request, steps, responses, reply };
}

async function connect(session: SwapSession) {
  const e = await exchange();
  const request = await session.open(e.link, account);
  expect(request).toEqual(e.request);
  expect(session.connected).toBe(false);
  expect(e.steps).toEqual(["request"]);
  await session.approve(request);
  expect(session.connected).toBe(true);
  return e.reply({ methods: ["signSwapOffer", "takeSwapOffer"] });
}

test("one connection signs replies only after each claim and preserves the exact terms, nonce and receipt", async () => {
  const session = new SwapSession();
  const publicKey = await connect(session);
  for (const [request, result] of [[signRequest, offer], [takeRequest, receipt]] as const) {
    const e = await exchange(request);
    const opened = await session.open(e.link, account);
    expect(opened).toEqual(e.request);
    expect(Object.isFrozen(opened) && Object.isFrozen(opened.payload)).toBe(true);
    expect(e.steps).toEqual(["request"]);
    await session.approve(opened, async current => {
      current();
      expect(e.steps).toEqual(["request", "claim"]);
      return result;
    });
    expect(await e.reply(result)).toBe(publicKey);
  }
});

test("a refused take sends the existing signed rejection to Swap", async () => {
  const session = new SwapSession();
  const key = await connect(session);
  const e = await exchange(takeRequest);
  const request = await session.open(e.link, account);
  await session.approve(request, async () => ({ ...receipt, status: "refused" as const }));
  expect(await e.reply({ error: "rejected" })).toBe(key);
});

test("signed denials use a fresh key on first contact and the pinned key afterwards", async () => {
  const session = new SwapSession();
  const first = await exchange();
  await session.deny(await session.open(first.link, account));
  expect(session.connected).toBe(false);
  const denialKey = await first.reply({ error: "rejected" }, null);
  const publicKey = await connect(session);
  expect(publicKey).not.toBe(denialKey);
  const take = await exchange(takeRequest);
  await session.deny(await session.open(take.link, account), "stale");
  expect(await take.reply({ error: "stale" })).toBe(publicKey);
});

test("only the exact Desktop destination and canonical local address permit a relay call", async () => {
  const session = new SwapSession();
  const { link } = await exchange();
  for (const bad of [" " + link, link + "\n", link + "#", link + "?x", link.slice(0, -1), link.toUpperCase(),
    link.replace("desktop", "mobile"), link.replace("desktop", "desktop/"), link.replace("https:", "http:"),
    link.replace("#", "?callback=x#"), link.replace(".com/", ".com:443/"), link.replace(".com/", ".com.evil/"),
    link.replace("//", "//user@"), link.replace("/wallet", "/ignore/../wallet")]) {
    await expect(session.open(bad, account)).rejects.toThrow();
  }
  await expect(session.open(link, account + " ")).rejects.toThrow();
  await expect(session.open(link, "tice1" + "x".repeat(58))).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

test("authentication, exact envelope, digest, canonical encoding, duplicate keys and deadlines fail closed", async () => {
  const session = new SwapSession();
  for (const change of [{ version: 2 }, { kind: "browser" }, { origin: SWAP_ORIGIN + "/" }, { network: "devnet" },
    { chainId: 27668 }, { genesisHash: random() }, { sessionId: 1 }, { requestId: random() }, { expiresAt: Date.now() },
    { expiresAt: Date.now() + 200_000 }, { method: "sign" }, { account }, { payload: [] }, { payload: { key: "extra" } },
    { extra: 1 }]) {
    const e = await exchange(change);
    await expect(session.open(e.link, account)).rejects.toThrow();
  }
  for (const edit of [(s: string) => " " + s, (s: string) => "\ufeff" + s,
    (s: string) => '{"version":1,' + s.slice(1), (s: string) => s.replace(/"digest":"\w+"/, '"digest":"' + random() + '"')]) {
    const e = await exchange({}, edit);
    await expect(session.open(e.link, account)).rejects.toThrow();
  }
  const e = await exchange();
  await expect(session.open(e.link.slice(0, -64) + random(), account)).rejects.toThrow();
  expect(invoke.mock.calls.every(([, args]) => args.step === "request")).toBe(true);
});

test("strict payloads reject altered types, bounds, oversized files and nested duplicates", async () => {
  const session = new SwapSession();
  await connect(session);
  for (const change of [{ giveAsset: terms.wantAsset }, { giveAmount: "0" }, { wantAmount: "01" },
    { wantAmount: (1n << 128n).toString() }, { makerNonce: 1 }, { makerNonce: "18446744073709551615" },
    { expiryHeight: 3.1 }, { expiryHeight: 2 ** 32 }, { extra: "x" }]) {
    const e = await exchange({ ...signRequest, payload: { ...terms, ...change } });
    await expect(session.open(e.link, account)).rejects.toThrow();
  }
  for (const change of [{ fee: 1 }, { fee: "-1" }, { fee: (1n << 128n).toString() }, { takerNonce: "0" },
    { takerNonce: (1n << 64n).toString() }, { offerFile: "x".repeat(16385) }, { offerFile: '"'.repeat(16384) },
    { offerFile: "é" }, { offerId: "A".repeat(64) }]) {
    const e = await exchange({ ...takeRequest, payload: { ...take, ...change } });
    await expect(session.open(e.link, account)).rejects.toThrow();
  }
  const nested = await exchange(takeRequest, s => s.replace('"payload":{', '"payload":{"fee":"1",'));
  await expect(session.open(nested.link, account)).rejects.toThrow();
});

test("an unconnected, different or locked wallet cannot continue another session", async () => {
  const session = new SwapSession();
  await expect(session.open((await exchange(signRequest)).link, account)).rejects.toThrow();
  await connect(session);
  for (const change of [{ sessionId: random() }, { account: addressFor("other") }, { account: null }]) {
    await expect(session.open((await exchange({ ...signRequest, ...change })).link, account)).rejects.toThrow();
  }
  await expect(session.open((await exchange(signRequest)).link, addressFor("other"))).rejects.toThrow();
  expect(session.connected).toBe(false);
  await connect(session);
  const e = await exchange(signRequest);
  const opened = await session.open(e.link, account);
  session.disconnect();
  await expect(session.approve(opened, async () => offer)).rejects.toThrow();
  await expect(new SwapSession().open(e.link, account)).rejects.toThrow(/already used/);
  expect(e.steps).toEqual(["request"]);
});

test("a duplicate click or stale review cannot claim or act a second time", async () => {
  const session = new SwapSession();
  await connect(session);
  const e = await exchange(signRequest);
  const request = await session.open(e.link, account);
  await expect(session.open(e.link, account)).rejects.toThrow();
  const action = vi.fn(async () => offer);
  await expect(session.approve(structuredClone(request), action)).rejects.toThrow();
  const decision = session.approve(request, action);
  await expect(session.approve(request, action)).rejects.toThrow();
  await expect(session.deny(request)).rejects.toThrow();
  await decision;
  await expect(session.approve(request, action)).rejects.toThrow();
  expect(action).toHaveBeenCalledTimes(1);
  expect(e.steps).toEqual(["request", "claim", "response"]);
});

test("a duplicate relay field, failed claim, or cancellation during retrieval or claim prevents action", async () => {
  const session = new SwapSession();
  await connect(session);
  const bad = await exchange(signRequest);
  bad.responses.request = '{"packet":"x",' + bad.responses.request.slice(1);
  await expect(session.open(bad.link, account)).rejects.toThrow();
  const action = vi.fn(async () => offer);
  for (const response of ['{"claimed":true,"claimed":true}', '{"claimed":true,"extra":0}', '{"claimed":false}', '{"claimed":1}']) {
    const e = await exchange(signRequest);
    e.responses.claim = response;
    await expect(session.approve(await session.open(e.link, account), action)).rejects.toThrow();
    expect(e.steps).toEqual(["request", "claim"]);
  }
  for (const step of ["request", "claim"]) {
    const e = await exchange(signRequest);
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, args) => {
      const response = await original(cmd, args);
      if (args.step === step) session.cancel();
      return response;
    });
    await expect(session.open(e.link, account).then(r => session.approve(r, action))).rejects.toThrow();
  }
  expect(action).not.toHaveBeenCalled();
});

test("deadline checked at approval and after claim", async () => {
  const session = new SwapSession();
  await connect(session);
  const action = vi.fn(async () => offer);
  for (const afterClaim of [false, true]) {
    const e = await exchange(signRequest);
    const request = await session.open(e.link, account);
    const expire = () => vi.spyOn(Date, "now").mockReturnValue(request.expiresAt);
    if (!afterClaim) expire();
    else invoke.mockImplementationOnce(async () => {
      expire();
      return e.responses.claim;
    });
    await expect(session.approve(request, action)).rejects.toThrow(/expired/);
    vi.restoreAllMocks();
  }
  expect(action).not.toHaveBeenCalled();
});

test("a failed or uncertain take never sends a refusal, mismatched receipt or second response", async () => {
  const session = new SwapSession();
  await connect(session);
  for (const result of [null, { ...receipt, offerId: random() }, { ...receipt, extra: "x" }, receipt]) {
    const e = await exchange(takeRequest);
    const request: SwapRequest = await session.open(e.link, account);
    e.responses.response = '{"received":false}';
    const action = vi.fn(async () => {
      if (!result) throw new Error(e.link);
      return result;
    });
    await expect(session.approve(request, action)).rejects.toThrow(/^(The exchange|This Swap request)/);
    await expect(session.deny(request)).rejects.toThrow();
    expect(action).toHaveBeenCalledTimes(1);
    expect(e.steps).toEqual(result === receipt ? ["request", "claim", "response"] : ["request", "claim"]);
  }
});
