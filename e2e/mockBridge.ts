// A MOCK of the desktop app's native side, for the browser run. It stands in for `window.__TAURI_INTERNALS__`
// so the page believes it runs inside the app: the app-state and keystore commands, `node_request` (which reads
// the real devnet, so balances and history are real) and the plugin's post-quantum commands.
//
// WHAT THIS PROVES: only the screens and the page's own logic: the create, receive, send and restore flows
// call the commands in the right order with the right arguments, show what the (fake) draft says and handle
// each answer. WHAT IT DOES NOT PROVE: any key, signature or transaction. No cryptography runs here: the
// "keystore" is plain data, every key maps to the one public funded address, and the "sent" transaction is
// recorded and NEVER broadcast. The native side is proven by src-tauri/tests/native_flow.rs (restore and a live
// transfer through the real plugin commands); the two are different proofs and neither stands in for the other.
import type { Page } from "@playwright/test";

/** One call the page made, with the names of its arguments and the kind of each, never a value. */
export type BridgeCall = { readonly command: string; readonly args: Readonly<Record<string, string>> };

export type BridgeOptions = {
  /** The funded public address every mock key answers with, so balances and history are the node's own. */
  readonly address: string;
};

/** Installs the mock before any page script runs. */
export async function installBridge(page: Page, options: BridgeOptions) {
  await page.addInitScript(source, options);
}

/** The calls made so far, in order. */
export async function bridgeCalls(page: Page): Promise<BridgeCall[]> {
  return await page.evaluate(() => (window as unknown as { __bridge: { calls: BridgeCall[] } }).__bridge.calls);
}

/** The keystore texts the page asked the mock to save (the native side keeps them in files). */
export async function bridgeKeystores(page: Page): Promise<string[]> {
  return await page.evaluate(() => Object.entries(window.localStorage).filter(([name]) => name.startsWith("bridge-keystore/")).map(([, value]) => value));
}

/** Everything the page itself keeps in its browser storage (the mock's keystore entries left out), as one text. */
export async function bridgePageStorage(page: Page): Promise<string> {
  return await page.evaluate(() => JSON.stringify([window.localStorage, window.sessionStorage].map(area => Object.entries(area).filter(([name]) => !name.startsWith("bridge-keystore/")))));
}

/** The transactions the page asked the mock to send (none left the machine). */
export async function bridgeSent(page: Page): Promise<{ id: string; outputs: { address: string; amount: string }[]; memo: string | null }[]> {
  return await page.evaluate(() => (window as unknown as { __bridge: { sent: never[] } }).__bridge.sent);
}

/** The code of the mock, run in the page. It takes `options` and is a plain function so it serialises. */
function source(options: { address: string }) {
  const WORDS = "abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual".split(" ");
  const store = window.localStorage;
  const calls: { command: string; args: Record<string, string> }[] = [];
  const sent: { id: string; outputs: { address: string; amount: string }[]; memo: string | null }[] = [];
  const keys = new Map<number, { index: number }>();
  const drafts = new Map<number, { id: string; outputs: { address: string; amount: string }[]; memo: string | null }>();
  const signed = new Map<number, string>();
  let counter = 0;
  const next = () => (counter += 1);
  const fail = (code: string, message = code) => Promise.reject({ code, message, details: {} });
  const kind = (value: unknown) => Array.isArray(value) ? (value.every(item => typeof item === "number") ? "bytes" : "array") : value === null ? "null" : typeof value;
  const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const utf8 = (text: string) => new TextEncoder().encode(text);
  const text = (bytes: ArrayLike<number>) => new TextDecoder().decode(Uint8Array.from(bytes as number[]));
  const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const unb64 = (value: string) => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
  const publicKey = "ab".repeat(1952);
  const pending = new Map<number, { words: string; shown: boolean }>();
  const links = new Map<number, { chainId: string; genesisHash: string; pinned: boolean }>();

  const keystoreText = (phrase: string, password: string) => `irks:${b64(utf8(JSON.stringify({ phrase, password })))}`;
  const readKeystore = (value: string): { phrase: string; password: string } => JSON.parse(text(unb64(value.slice(5))));

  const amountParse = (value: string) => {
    const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(value);
    if (!match) return fail("InvalidAmount", "not an amount");
    const base = (BigInt(match[1]!) * 10n ** 18n + BigInt((match[2] ?? "").padEnd(18, "0"))).toString();
    return Promise.resolve({ baseUnits: base, display: amountFormat(base) });
  };
  const amountFormat = (units: string) => {
    const whole = BigInt(units) / 10n ** 18n;
    const fraction = (BigInt(units) % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
    return fraction ? `${whole}.${fraction}` : `${whole}`;
  };

  const info = (index: number) => {
    const handle = next();
    keys.set(handle, { index });
    return { key: handle, address: options.address, publicKey };
  };
  const stateKey = "bridge-app-state";
  const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
    load_app_state: () => { const saved = store.getItem(stateKey); return saved ? JSON.parse(saved) : { version: 2, theme: "dark", userProfiles: [] }; },
    save_app_state: args => { store.setItem(stateKey, JSON.stringify(args.state)); return null; },
    save_keystore: args => { store.setItem(`bridge-keystore/${args.profileId}/${args.walletId}`, String(args.keystore)); return null; },
    load_keystore: args => store.getItem(`bridge-keystore/${args.profileId}/${args.walletId}`),
    remove_keystore: args => { store.removeItem(`bridge-keystore/${args.profileId}/${args.walletId}`); return null; },
    remove_profile_keystores: () => null,
    remove_all_keystores: () => null,
    list_orphan_keystores: () => [],
    node_request: async args => {
      const request = args.request as { base: string; method: string; target: string; headers: [string, string][]; body: string | null };
      const answer = await fetch(`${request.base}${request.target}`, { method: request.method, headers: request.headers, body: request.body ?? undefined });
      return { status: answer.status, headers: [...answer.headers], body: Array.from(new Uint8Array(await answer.arrayBuffer())) };
    },
    "plugin:iceroot|phrase_check": args => JSON.stringify(text(args.text as number[]).trim().split(/\s+/).length === 24 ? { ok: true, words: 24 } : { ok: false, words: 0, reason: "word-count" }),
    // A new phrase is held by the (mock) plugin; its words are given once, and it is sealed by its number.
    "plugin:iceroot|wallet_phrase_new": () => { const handle = next(); pending.set(handle, { words: WORDS.join(" "), shown: false }); return handle; },
    "plugin:iceroot|wallet_phrase_words": args => {
      const held = pending.get(Number(args.phrase));
      if (!held) return fail("KeyReleased");
      if (held.shown) return fail("AlreadyShown");
      held.shown = true;
      return Array.from(utf8(held.words));
    },
    "plugin:iceroot|wallet_phrase_discard": args => { pending.delete(Number(args.phrase)); return null; },
    "plugin:iceroot|wallet_seal_new": args => {
      const held = pending.get(Number(args.phrase));
      if (!held) return fail("KeyReleased");
      const password = text(args.password as number[]);
      if ([...password].length < 12) return fail("InvalidPassword");
      pending.delete(Number(args.phrase));
      return { address: options.address, publicKey, keystore: keystoreText(held.words, password) };
    },
    "plugin:iceroot|wallet_seal_typed": args => {
      const password = text(args.password as number[]);
      if ([...password].length < 12) return fail("InvalidPassword");
      return { address: options.address, publicKey, keystore: keystoreText(text(args.phrase as number[]), password) };
    },
    "plugin:iceroot|wallet_unlock": args => {
      const store = readKeystore(String(args.keystore));
      if (store.password !== text(args.password as number[])) return fail("WrongPasswordOrCorrupt");
      if (args.address !== options.address) return fail("WrongWallet");
      return info(Number(args.index));
    },
    "plugin:iceroot|wallet_reveal": args => {
      const store = readKeystore(String(args.keystore));
      if (store.password !== text(args.password as number[])) return fail("WrongPasswordOrCorrupt");
      return args.address === options.address ? Array.from(utf8(store.phrase)) : fail("WrongWallet");
    },
    "plugin:iceroot|wallet_export": args => {
      const store = readKeystore(String(args.keystore));
      return store.password === text(args.password as number[]) ? keystoreText(store.phrase, store.password) : fail("WrongPasswordOrCorrupt");
    },
    "plugin:iceroot|wallet_restore": args => {
      const store = readKeystore(String(args.keystore));
      return store.password === text(args.password as number[]) ? { address: options.address, publicKey, keystore: String(args.keystore), moved: false } : fail("WrongPasswordOrCorrupt");
    },
    // The native lock: every key, draft and signed transaction is gone before it answers.
    "plugin:iceroot|wallet_lock": () => { keys.clear(); drafts.clear(); signed.clear(); pending.clear(); return 1; },
    "plugin:iceroot|id_key_release": args => { keys.delete(Number(args.key)); return null; },
    // The link takes the relay and the pin from the profile the app saved, by its id, as the real plugin does.
    "plugin:iceroot|id_link_open": async args => {
      const saved = JSON.parse(store.getItem(stateKey) ?? "{}") as { userProfiles?: { id: string; network: { relay: string; chainId?: string; nethash?: string } }[] };
      const profile = saved.userProfiles?.find(item => item.id === String(args.profile));
      if (!profile) return fail("InvalidProfile");
      const configuration = await (await fetch(`${profile.network.relay}/network/configuration`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ network_identifier: { blockchain: "iceroot", network: "devnet" } }) })).json();
      const pinned = profile.network.chainId !== undefined && profile.network.nethash !== undefined;
      links.set(Number(next()), { chainId: String(configuration.chain_id), genesisHash: String(configuration.genesis_hash), pinned });
      return { link: counter, network: configuration.network, chainId: String(configuration.chain_id), genesisHash: String(configuration.genesis_hash), hrp: "tice", token: { symbol: "ROOT", decimals: 18 }, pinned };
    },
    "plugin:iceroot|id_link_close": () => null,
    "plugin:iceroot|id_amount_parse": args => amountParse(String(args.text)),
    "plugin:iceroot|id_amount_format": args => amountFormat(String(args.baseUnits)),
    "plugin:iceroot|id_draft_transfer": args => {
      if (!keys.has(Number(args.key))) return fail("KeyReleased");
      const link = links.get(Number(args.link));
      if (!link?.pinned) return fail("ChainNotPinned");
      const outputs = JSON.parse(String(args.outputs)) as { address: string; amount: string }[];
      const memo = (args.memo as string | null) ?? null;
      const id = hex(crypto.getRandomValues(new Uint8Array(32)));
      const handle = next();
      drafts.set(handle, { id, outputs, memo });
      const preview = { id, kind: "transfer", sender: options.address, nonce: "7", fee: "1000000000000000", feeFloor: "1000000000000000", memo: memo ?? "", operation: { outputs }, network: "devnet", chainId: link.chainId, genesisHash: link.genesisHash };
      return { draft: handle, preview: JSON.stringify(preview) };
    },
    "plugin:iceroot|id_draft_sign": args => {
      const draft = drafts.get(Number(args.draft));
      if (!draft) return fail("KeyReleased");
      const handle = next();
      signed.set(handle, JSON.stringify(draft));
      return { signed: handle, id: draft.id, summary: "mock" };
    },
    "plugin:iceroot|id_draft_release": args => { drafts.delete(Number(args.draft)); return null; },
    // The mock never broadcasts: the transaction is only recorded for the test to read.
    "plugin:iceroot|id_signed_submit": args => {
      const held = signed.get(Number(args.signed));
      if (!held) return fail("KeyReleased");
      sent.push(JSON.parse(held));
      return { id: (JSON.parse(held) as { id: string }).id, broadcast: true };
    },
    "plugin:iceroot|id_signed_release": args => { signed.delete(Number(args.signed)); return null; }
  };

  const internals = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: () => next(),
    unregisterCallback: () => undefined,
    convertFileSrc: (path: string) => path,
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args: Object.fromEntries(Object.entries(args).map(([name, value]) => [name, kind(value)])) });
      const handler = handlers[command];
      if (!handler) return Promise.reject(`mock bridge: no command ${command}`);
      return await handler(args);
    }
  };
  Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: internals, __bridge: { calls, sent } });
}
