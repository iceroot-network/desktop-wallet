import { expect, test } from "vitest";
import {
  INVALID_NODE_BASES, PRESET_ENDPOINTS, VALID_NODE_BASES, checkEndpoint, connectionNotes, customNetwork, devnetNetwork, indexerFor, indexerOf, isDevnetSetting, isLoopback, networkChoices, testnetNetwork, validNodeBase,
} from "./networks";
import { PRESETS, hostPort, presetAddress, presetEntry } from "./shared/wallet-ops/networks";

test("reads host:port as the node's API address, with plain http by default", () => {
  expect(checkEndpoint("127.0.0.1:27669")).toEqual({ ok: true, base: "http://127.0.0.1:27669/api", host: "127.0.0.1", port: 27669, secure: false });
  expect(checkEndpoint("  127.0.0.1:27669 ")).toMatchObject({ ok: true, base: "http://127.0.0.1:27669/api" });
  expect(checkEndpoint("https://Node.Example.org:7669")).toMatchObject({ ok: true, base: "https://node.example.org:7669/api", secure: true });
  expect(checkEndpoint("http://localhost:6003/api")).toMatchObject({ ok: true, base: "http://localhost:6003/api" });
  expect(checkEndpoint("[::1]:7669")).toMatchObject({ ok: true, base: "http://[::1]:7669/api" });
});

test("refuses what is not host:port, naming the problem", () => {
  const refused: [string, RegExp][] = [
    ["", /Enter the node's address/],
    ["127.0.0.1", /host:port/],
    ["127.0.0.1:0", /port must be/],
    ["127.0.0.1:65536", /port must be/],
    ["ftp://127.0.0.1:27669", /Only http and https/],
    ["user:pass@127.0.0.1:27669", /no spaces, credentials or query/],
    ["127.0.0.1:27669/other", /no path/],
    ["127.0.0.1:27669?x=1", /no spaces, credentials or query/],
    ["127 0.0.1:27669", /no spaces/],
    ["999.1.1:27669", /not a valid name or IP/],
    ["-bad.example:27669", /not a valid name or IP/],
    ["bad_host.example:27669", /not a valid name or IP/],
  ];
  for (const [text, reason] of refused) {
    const check = checkEndpoint(text);
    expect(check.ok, text).toBe(false);
    if (!check.ok) expect(check.reason, text).toMatch(reason);
  }
});

test("the shared address fixtures are read the same way by the checker", () => {
  for (const base of VALID_NODE_BASES) expect(validNodeBase(base), base).toBe(true);
  for (const base of INVALID_NODE_BASES) expect(validNodeBase(base), base).toBe(false);
  expect(validNodeBase(42)).toBe(false);
});

test("the indexer is the relay's next port unless an address is given", () => {
  expect(indexerFor("http://127.0.0.1:27669/api")).toBe("http://127.0.0.1:27670/api");
  expect(indexerFor("https://node.example.org:7669/api")).toBe("https://node.example.org:7670/api");
  expect(indexerFor("http://127.0.0.1:65535/api")).toBeNull();
  expect(indexerFor("not an address")).toBeNull();
  expect(indexerOf({ relay: "http://127.0.0.1:27669/api", indexer: "http://127.0.0.1:28670/api" })).toBe("http://127.0.0.1:28670/api");
  expect(indexerOf({ relay: "http://127.0.0.1:27669/api" })).toBe("http://127.0.0.1:27670/api");
});

test("a custom network takes the typed relay and the typed or derived indexer", () => {
  expect(customNetwork("127.0.0.1:27669")).toEqual({ kind: "custom", relay: "http://127.0.0.1:27669/api" });
  expect(customNetwork("127.0.0.1:27669", "127.0.0.1:28670")).toEqual({ kind: "custom", relay: "http://127.0.0.1:27669/api", indexer: "http://127.0.0.1:28670/api" });
  expect(() => customNetwork("127.0.0.1")).toThrow(/host:port/);
  expect(() => customNetwork("127.0.0.1:27669", "nope")).toThrow(/^Indexer address:/);
  expect(() => customNetwork("127.0.0.1:65535")).toThrow(/indexer address/);
});

test.each([
  ["https://example.invalid", "", "https://example.invalid/indexer/api"],
  ["https://example.invalid:444", "", "https://example.invalid:445/api"],
  ["https://example.invalid:444/api", "", "https://example.invalid:445/api"],
  ["https://example.invalid:444/api", "https://example.invalid:444/indexer/api", "https://example.invalid:444/indexer/api"],
])("custom relay %s with indexer input %s resolves to %s", (relay, override, expected) => {
  expect(indexerOf(customNetwork(relay, override))).toBe(expected);
});

test("mainnet is shown and disabled, testnet is a placeholder until it has endpoints, custom is open", () => {
  const empty = networkChoices({ mainnet: null, testnet: null });
  expect(empty.map(choice => [choice.id, choice.available])).toEqual([["mainnet", false], ["testnet", false], ["custom", true]]);
  expect(empty[0]?.detail).toBe("Not live yet");
  expect(testnetNetwork({ mainnet: null, testnet: null })).toBeNull();
  const configured = { mainnet: null, testnet: { relay: "node.example.org:17669" } };
  expect(networkChoices(configured).find(choice => choice.id === "testnet")?.available).toBe(true);
  expect(testnetNetwork(configured)).toEqual({ kind: "testnet", relay: "http://node.example.org:17669/api" });
});

test("loopback means this machine: localhost, 127.x.x.x and ::1", () => {
  for (const host of ["localhost", "127.0.0.1", "127.0.0.1", "[::1]"]) expect(isLoopback(host), host).toBe(true);
  for (const host of ["node.example.org", "nas.example.org"]) expect(isLoopback(host), host).toBe(false);
});

test("a connection earns a banner for a development network, a test network and an unencrypted remote address", () => {
  const local = { kind: "custom", relay: "http://127.0.0.1:27669/api", indexer: "http://127.0.0.1:28670/api" };
  expect(connectionNotes(local, "devnet").map(note => note.text)).toEqual(["Development network. Its tokens have no value."]);
  expect(connectionNotes(local)).toEqual([]);
  const remote = { kind: "custom", relay: "http://node.example.org:27669/api" };
  expect(connectionNotes(remote, "devnet").map(note => [note.level, note.text])).toEqual([["info", "Development network. Its tokens have no value."], ["warning", "This connection is not encrypted."]]);
  // An https relay with an http indexer on another host is still flagged.
  expect(connectionNotes({ kind: "custom", relay: "https://node.example.org:7669/api", indexer: "http://node.example.org:7670/api" }).map(note => note.text)).toEqual(["This connection is not encrypted."]);
  expect(connectionNotes({ kind: "custom", relay: "https://node.example.org:7669/api" })).toEqual([]);
  expect(connectionNotes({ kind: "testnet", relay: "https://node.example.org:17669/api" }).map(note => note.text)).toEqual(["Test network. Its tokens have no value."]);
});

test("an https address without a port is on 443, and its indexer is under /indexer on the same host", () => {
  expect(checkEndpoint("https://api-devnet.iceroot.com/api")).toEqual({ ok: true, base: "https://api-devnet.iceroot.com/api", host: "api-devnet.iceroot.com", port: 443, secure: true });
  expect(checkEndpoint("https://api-devnet.iceroot.com")).toMatchObject({ ok: true, base: "https://api-devnet.iceroot.com/api" });
  expect(checkEndpoint("https://api-devnet.iceroot.com:443/api")).toMatchObject({ ok: true, base: "https://api-devnet.iceroot.com/api", port: 443 });
  expect(checkEndpoint("https://Api-Devnet.iceroot.com/indexer/api")).toMatchObject({ ok: true, base: "https://api-devnet.iceroot.com/indexer/api" });
  expect(checkEndpoint("http://api-devnet.iceroot.com")).toMatchObject({ ok: false });
  expect(checkEndpoint("https://api-devnet.iceroot.com/indexer")).toMatchObject({ ok: false, reason: expect.stringMatching(/no path/) });
  expect(indexerFor("https://api-devnet.iceroot.com/api")).toBe("https://api-devnet.iceroot.com/indexer/api");
  expect(indexerFor("https://api-devnet.iceroot.com/indexer/api")).toBeNull();
  expect(indexerFor("https://node.example.org:7669/api")).toBe("https://node.example.org:7670/api");
  expect(customNetwork("https://node.example.org")).toEqual({ kind: "custom", relay: "https://node.example.org/api" });
  expect(customNetwork("https://node.example.org", "https://node.example.org/indexer/api")).toEqual({ kind: "custom", relay: "https://node.example.org/api", indexer: "https://node.example.org/indexer/api" });
  expect(hostPort("https://node.example.org/api")).toBe("https://node.example.org");
  expect(hostPort("https://node.example.org/indexer/api")).toBe("https://node.example.org/indexer/api");
  expect(hostPort("http://127.0.0.1:27669/api")).toBe("127.0.0.1:27669");
  expect(hostPort("https://node.example.org:7669/api")).toBe("https://node.example.org:7669");
});

test("the devnet preset is the HTTPS front door and carries no unencrypted warning", () => {
  expect(PRESETS.devnet.base).toBe("https://api-devnet.iceroot.com");
  expect(PRESET_ENDPOINTS.devnet).toEqual({ relay: "https://api-devnet.iceroot.com/api", indexer: "https://api-devnet.iceroot.com/indexer/api", pin: { chainId: "27668", hrp: "tice" } });
  const devnet = devnetNetwork();
  expect(devnet).toEqual({ kind: "custom", relay: "https://api-devnet.iceroot.com/api", indexer: "https://api-devnet.iceroot.com/indexer/api" });
  expect(isDevnetSetting(devnet!)).toBe(true);
  // The old plain-http ports are another address: a profile saved with them is a custom network, not the preset.
  expect(isDevnetSetting({ relay: "http://api-devnet.iceroot.com:27669/api", indexer: "http://api-devnet.iceroot.com:27670/api" })).toBe(false);
  expect(connectionNotes(devnet!, "devnet").map(note => note.text)).toEqual(["Development network. Its tokens have no value."]);
});

test("testnet and mainnet use the same layout under their own hosts; testnet is live and mainnet waits", () => {
  expect(presetAddress(PRESETS.testnet.base, PRESETS.testnet.relay)).toBe("https://api-testnet.iceroot.com/api");
  expect(presetAddress(PRESETS.testnet.base, PRESETS.testnet.indexer)).toBe("https://api-testnet.iceroot.com/indexer/api");
  expect(presetAddress(PRESETS.mainnet.base, PRESETS.mainnet.relay)).toBe("https://api-mainnet.iceroot.com/api");
  expect(presetAddress(PRESETS.mainnet.base, PRESETS.mainnet.indexer)).toBe("https://api-mainnet.iceroot.com/indexer/api");
  expect(PRESETS.testnet.live).toBe(true);
  expect(presetEntry(PRESETS.testnet)).toEqual({
    relay: "https://api-testnet.iceroot.com/api",
    indexer: "https://api-testnet.iceroot.com/indexer/api",
    pin: { chainId: "17668", hrp: "tice" },
  });
  expect(presetEntry(PRESETS.mainnet)).toBeNull();
  expect(PRESET_ENDPOINTS.testnet).toEqual(presetEntry(PRESETS.testnet));
  expect(PRESET_ENDPOINTS.mainnet).toBeNull();
});
