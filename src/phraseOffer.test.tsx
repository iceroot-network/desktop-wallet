// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { usePhraseOffer } from "./phraseOffer";
import type { WalletReference } from "./storage";

// Keystore reads are replaced, so each test decides what each wallet's read answers, and when.
const stores = vi.hoisted(() => ({ load: vi.fn(), persist: true }));
vi.mock("./keystores", async original => ({ ...await original<typeof import("./keystores")>(), loadKeystore: stores.load, keystoresPersist: () => stores.persist }));

const KEYSTORE = "irks:c2VhbGVkLXBocmFzZS10ZXh0";
const created = "2026-01-01";
const main: WalletReference = { id: "main", name: "Main", kind: "phrase", address: "addr-main", index: 0, createdAt: created };
const mainNested: WalletReference = { id: "main-1", name: "Main 1", kind: "phrase", address: "addr-main-1", index: 1, firstAddress: "addr-main", createdAt: created };
const spare: WalletReference = { id: "spare", name: "Spare", kind: "phrase", address: "addr-spare", index: 0, createdAt: created };
const watched: WalletReference = { id: "watched", name: "Watched", kind: "watch", address: "addr-watched", createdAt: created };
const preview: WalletReference = { id: "old", name: "Old", kind: "workspace", address: "", createdAt: created };
const phraseWallet = (id: string): WalletReference => ({ id, name: id, kind: "phrase", address: `addr-${id}`, index: 0, createdAt: created });

/** A read that answers only when the test says so. */
function pending() {
  let answer!: (text: string | null) => void;
  let refuse!: (reason: Error) => void;
  const promise = new Promise<string | null>((resolve, reject) => { answer = resolve; refuse = reject; });
  return { promise, answer, refuse };
}

const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 0)));
const ids = (offered: ReadonlySet<string>) => [...offered].sort();
const readIds = () => stores.load.mock.calls.map(([, walletId]) => walletId);

beforeEach(() => {
  stores.persist = true;
  stores.load.mockImplementation(async (_profile: string, walletId: string) => walletId === "main" ? KEYSTORE : null);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("the browser preview reads no keystore and offers nothing", async () => {
  stores.persist = false;
  const { result } = renderHook(() => usePhraseOffer("profile", [main, spare]));
  await settle();
  expect(ids(result.current)).toEqual([]);
  expect(stores.load).not.toHaveBeenCalled();
});

test("in the desktop app, a phrase wallet with a keystore is offered and one without is not", async () => {
  const { result } = renderHook(() => usePhraseOffer("profile", [main, spare]));
  await settle();
  expect(ids(result.current)).toEqual(["main"]);
  expect(stores.load.mock.calls).toEqual([["profile", "main"], ["profile", "spare"]]);
});

test("a phrase's other address is read for itself and not offered while its own read finds nothing", async () => {
  const { result } = renderHook(() => usePhraseOffer("profile", [main, mainNested]));
  await settle();
  expect(readIds()).toEqual(["main", "main-1"]);
  expect(ids(result.current)).toEqual(["main"]);
});

test("tracked addresses and preview entries are never read", async () => {
  const { result } = renderHook(() => usePhraseOffer("profile", [watched, main, preview]));
  await settle();
  expect(readIds()).toEqual(["main"]);
  expect(ids(result.current)).toEqual(["main"]);
});

test("a read that fails is offered, so the reveal can say why it shows nothing", async () => {
  stores.load.mockRejectedValue(new Error("The stored keystore could not be read."));
  const { result } = renderHook(() => usePhraseOffer("profile", [spare]));
  await settle();
  expect(ids(result.current)).toEqual(["spare"]);
});

test("only ids are kept: no keystore text in what is returned or on the page", async () => {
  function Probe() {
    const offered = usePhraseOffer("profile", [main, spare]);
    return <output>{JSON.stringify([...offered])}</output>;
  }
  render(<Probe />);
  await settle();
  expect(screen.getByRole("status").textContent).toBe(JSON.stringify(["main"]));
  expect(document.body.innerHTML).not.toContain("irks:");
  const { result } = renderHook(() => usePhraseOffer("profile", [main]));
  await settle();
  for (const value of result.current) expect(value.startsWith("irks:")).toBe(false);
});

test("nothing is offered before a read answers", async () => {
  const read = pending();
  stores.load.mockReturnValue(read.promise);
  const { result } = renderHook(() => usePhraseOffer("profile", [main]));
  await settle();
  expect(ids(result.current)).toEqual([]);
  read.answer(KEYSTORE);
  await settle();
  expect(ids(result.current)).toEqual(["main"]);
});

test("an answer after unmount, or for wallets that changed since, is not applied", async () => {
  const first = pending();
  stores.load.mockReturnValueOnce(first.promise);
  const { result, rerender, unmount } = renderHook(({ wallets }) => usePhraseOffer("profile", wallets), { initialProps: { wallets: [main] } });
  // The list changes to Spare, then back to Main, whose new read finds no keystore.
  rerender({ wallets: [spare] });
  await settle();
  stores.load.mockResolvedValueOnce(null);
  rerender({ wallets: [main] });
  await settle();
  first.answer(KEYSTORE);
  await settle();
  expect(ids(result.current)).toEqual([]);
  // After unmount, a late answer changes nothing and throws nothing.
  const late = pending();
  stores.load.mockReturnValueOnce(late.promise);
  rerender({ wallets: [phraseWallet("later")] });
  unmount();
  late.answer(KEYSTORE);
  await settle();
});

test("a change of wallets drops every offer at once, before the new reads answer", async () => {
  // Every render's answer, the one before the change's effects run included.
  const rendered: string[][] = [];
  const { result, rerender } = renderHook(({ wallets }) => { const offered = usePhraseOffer("profile", wallets); rendered.push(ids(offered)); return offered; }, { initialProps: { wallets: [main] } });
  await settle();
  expect(ids(result.current)).toEqual(["main"]);
  const next = pending();
  stores.load.mockReturnValueOnce(next.promise);
  const before = rendered.length;
  rerender({ wallets: [spare] });
  expect(rendered.length).toBeGreaterThan(before);
  expect(rendered.slice(before)).toEqual(rendered.slice(before).map(() => []));
  expect(ids(result.current)).toEqual([]);
  next.answer(KEYSTORE);
  await settle();
  expect(ids(result.current)).toEqual(["spare"]);
  // A later read that finds nothing leaves no offer from before.
  stores.load.mockResolvedValue(null);
  rerender({ wallets: [spare, phraseWallet("third")] });
  await settle();
  expect(ids(result.current)).toEqual([]);
});

test("each read answers for its own wallet: one failure among several offers that wallet only", async () => {
  const slow = pending();
  stores.load.mockImplementation(async (_profile: string, walletId: string) => {
    if (walletId === "spare") throw new Error("The stored keystore could not be read.");
    if (walletId === "main-1") return slow.promise;
    return walletId === "main" ? KEYSTORE : null;
  });
  const { result } = renderHook(() => usePhraseOffer("profile", [main, mainNested, spare, phraseWallet("plain")]));
  await settle();
  expect(ids(result.current)).toEqual(["main", "spare"]);
  slow.answer(null);
  await settle();
  expect(ids(result.current)).toEqual(["main", "spare"]);
});

test("the same wallet ids under another profile, or ids that join to the same text, are read again", async () => {
  const { result, rerender } = renderHook(({ profile, wallets }) => usePhraseOffer(profile, wallets), { initialProps: { profile: "one", wallets: [main] } });
  await settle();
  expect(stores.load.mock.calls).toEqual([["one", "main"]]);
  expect(ids(result.current)).toEqual(["main"]);
  stores.load.mockResolvedValue(null);
  rerender({ profile: "two", wallets: [main] });
  await settle();
  expect(stores.load.mock.calls).toEqual([["one", "main"], ["two", "main"]]);
  expect(ids(result.current)).toEqual([]);

  stores.load.mockClear();
  stores.load.mockResolvedValue(KEYSTORE);
  rerender({ profile: "two", wallets: [phraseWallet("ab"), phraseWallet("c")] });
  await settle();
  expect(ids(result.current)).toEqual(["ab", "c"]);
  stores.load.mockResolvedValue(null);
  rerender({ profile: "two", wallets: [phraseWallet("a"), phraseWallet("bc")] });
  await settle();
  expect(readIds()).toEqual(["ab", "c", "a", "bc"]);
  expect(ids(result.current)).toEqual([]);
});

test("the same wallets in a new list are not read again", async () => {
  const { rerender } = renderHook(({ wallets }) => usePhraseOffer("profile", wallets), { initialProps: { wallets: [main, spare] } });
  await settle();
  rerender({ wallets: [{ ...main }, { ...spare, name: "Renamed" }] });
  await settle();
  expect(readIds()).toEqual(["main", "spare"]);
});
