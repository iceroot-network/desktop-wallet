import { expect, test } from "vitest";
import { deleteWallets, listsNoWallet, stillListed, type DeletionSteps } from "./walletDeletion";

/** Steps that record what they do, in order; `fail` names the steps that reject, with what. */
function recorded(fail: Partial<Record<string, unknown>> = {}, leftovers = false) {
  const log: string[] = [];
  const step = (name: string) => {
    log.push(name);
    if (name in fail) return Promise.reject(fail[name]);
    return Promise.resolve();
  };
  const steps: DeletionSteps = {
    releaseKeys: ids => { log.push(`release ${ids.join(",")}`); },
    removeKeystore: id => step(`keystore ${id}`),
    saveWithout: id => step(`save ${id}`),
    ...(leftovers ? { removeLeftovers: () => step("leftovers") } : {}),
  };
  return { log, steps };
}

test("the keys go first, then each wallet's keystore and the save without it, one wallet at a time", async () => {
  const { log, steps } = recorded();
  expect(await deleteWallets(["a", "b", "c"], steps)).toEqual({ deleted: ["a", "b", "c"], unsaved: [], kept: [] });
  expect(log).toEqual(["release a,b,c", "keystore a", "save a", "keystore b", "save b", "keystore c", "save c"]);
});

test("the next keystore goes only once the save without the wallet before it has resolved", async () => {
  const log: string[] = [];
  let finishSave!: () => void;
  const deletion = deleteWallets(["a", "b"], {
    releaseKeys: () => {},
    removeKeystore: async id => { log.push(`keystore ${id}`); },
    saveWithout: id => { log.push(`save ${id}`); return id === "a" ? new Promise<void>(resolve => { finishSave = resolve; }) : Promise.resolve(); },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(log).toEqual(["keystore a", "save a"]);
  finishSave();
  expect((await deletion).deleted).toEqual(["a", "b"]);
  expect(log).toEqual(["keystore a", "save a", "keystore b", "save b"]);
});

test("a keystore that cannot be removed stops the deletion: that wallet and those after it are kept, and none is saved away", async () => {
  const reason = new Error("The keystore file is in use.");
  const { log, steps } = recorded({ "keystore b": reason });
  expect(await deleteWallets(["a", "b", "c"], steps)).toEqual({ deleted: ["a"], unsaved: [], kept: ["b", "c"], keystoreError: { reason } });
  expect(log).toEqual(["release a,b,c", "keystore a", "save a", "keystore b"]);
});

test("nothing is saved when the first keystore cannot be removed", async () => {
  const { log, steps } = recorded({ "keystore a": "denied" });
  expect(await deleteWallets(["a"], steps)).toEqual({ deleted: [], unsaved: [], kept: ["a"], keystoreError: { reason: "denied" } });
  expect(log.filter(entry => entry.startsWith("save"))).toEqual([]);
});

test("a save that fails leaves that one wallet unsaved, keeps those after it, and runs no leftover step", async () => {
  const { log, steps } = recorded({ "save b": "Could not save wallet metadata" }, true);
  expect(await deleteWallets(["a", "b", "c"], steps)).toEqual({ deleted: ["a"], unsaved: ["b"], kept: ["c"], metadataError: { reason: "Could not save wallet metadata" } });
  expect(log).toEqual(["release a,b,c", "keystore a", "save a", "keystore b", "save b"]);
});

test("a rejection without a reason still stops the deletion", async () => {
  const keystore = recorded({ "keystore a": undefined });
  const stopped = await deleteWallets(["a", "b"], keystore.steps);
  expect(stopped).toEqual({ deleted: [], unsaved: [], kept: ["a", "b"], keystoreError: { reason: undefined } });
  expect(stopped.keystoreError).toBeDefined();
  const save = recorded({ "save a": undefined });
  const unsaved = await deleteWallets(["a", "b"], save.steps);
  expect(unsaved).toEqual({ deleted: [], unsaved: ["a"], kept: ["b"], metadataError: { reason: undefined } });
  expect(unsaved.metadataError).toBeDefined();
});

test("the leftovers go only after every wallet is deleted, and a leftover failure is reported without undoing anything", async () => {
  const full = recorded({}, true);
  expect(await deleteWallets(["a", "b"], full.steps)).toEqual({ deleted: ["a", "b"], unsaved: [], kept: [] });
  expect(full.log.at(-1)).toEqual("leftovers");
  const stopped = recorded({ "keystore b": "in use" }, true);
  await deleteWallets(["a", "b"], stopped.steps);
  expect(stopped.log).not.toContain("leftovers");
  const failed = recorded({ leftovers: "folder in use" }, true);
  expect(await deleteWallets(["a"], failed.steps)).toEqual({ deleted: ["a"], unsaved: [], kept: [], leftoverError: { reason: "folder in use" } });
  expect(failed.log).toEqual(["release a", "keystore a", "save a", "leftovers"]);
});

test("a deletion that stopped at a failed save finishes when run again, since a keystore already gone counts as removed", async () => {
  const first = recorded({ "save a": "Could not save wallet metadata" });
  const outcome = await deleteWallets(["a", "b"], first.steps);
  const again = recorded();
  expect(await deleteWallets([...outcome.unsaved, ...outcome.kept], again.steps)).toEqual({ deleted: ["a", "b"], unsaved: [], kept: [] });
  expect(again.log).toEqual(["release a,b", "keystore a", "save a", "keystore b", "save b"]);
});

/** Two profiles: the open one lists a and b, the other one c. */
const LISTING = { userProfiles: [{ id: "open", wallets: [{ id: "a" }, { id: "b" }] }, { id: "other", wallets: [{ id: "c" }] }] };

test("a deletion asks only for wallets the profile still lists, and at least one", () => {
  expect(stillListed(LISTING, "open", ["a"])).toBe(true);
  expect(stillListed(LISTING, "open", ["b", "a"])).toBe(true);
  expect(stillListed(LISTING, "open", [])).toBe(false);
  // A wallet of another profile, one no profile lists, and a profile that is gone.
  expect(stillListed(LISTING, "open", ["a", "c"])).toBe(false);
  expect(stillListed(LISTING, "open", ["gone"])).toBe(false);
  expect(stillListed(LISTING, "missing", ["a"])).toBe(false);
});

test("only a profile that is still there and lists no wallet may lose its keystore folder", () => {
  expect(listsNoWallet({ userProfiles: [{ id: "open", wallets: [] }] }, "open")).toBe(true);
  expect(listsNoWallet(LISTING, "open")).toBe(false);
  // A wallet added meanwhile keeps the folder, and so does a profile that is gone.
  expect(listsNoWallet({ userProfiles: [{ id: "open", wallets: [{ id: "added" }] }] }, "open")).toBe(false);
  expect(listsNoWallet(LISTING, "missing")).toBe(false);
});
