// Every device preference is in the one list of src/deviceSettings.ts, so whatever acts on that list
// acts on every preference. Only that module, and src/storage.ts, which keeps the browser preview's
// profiles, may name a browser storage API or a key under the wallet's storage prefix, and every
// storage call of the two names its own key: the list's entry in deviceSettings.ts, the profiles'
// key in storage.ts. So no other key is kept, and nothing clears the whole storage, which in the
// browser preview holds the profiles. Comments count too: a source that mentions an API it does not
// use is reworded.
//
// Every JavaScript and TypeScript source file of the repository is read from disk with `node:fs`:
// .js, .ts, .cjs, .mjs, .cts, .mts, .jsx and .tsx. Directories named node_modules, .git, dist or
// target, src/test/ and test files (`.test.` in the name) are skipped. So is each directory below
// the root that holds a `.git` entry, a file or a directory: another checkout, such as a worktree
// or a clone, whose files are not this checkout's sources. Every other file on disk is read,
// untracked ones included. Windows line endings are read as `\n`.
//
// These checks read source text. They do not see a name built at run time
// (window["local" + "Storage"]), a setting the native side or a Tauri plugin keeps, such as the
// system's notification permission, or one kept in the metadata file, as the theme is (storage.ts).
// Review stops those.

import { expect, test } from "vitest";
import { DEVICE_SETTINGS } from "./deviceSettings";

/** A directory entry as Node's `fs` gives it with `withFileTypes`. */
interface NodeDirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}
/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { withFileTypes: true }): NodeDirent[];
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/** The repository root, the parent of src/, which holds this file. Built from a variable: Vite rewrites a literal one. */
const up: string = "../";
const root = new URL(up, import.meta.url);
/** A path under the root, with `/` between segments, as a URL; each segment is encoded. */
const at = (path: string) => new URL(path.split("/").map(encodeURIComponent).join("/"), root);
/** A file under the root as text, with Windows line endings read as `\n`. */
const read = (path: string) => fs.readFileSync(at(path), "utf8").split("\r\n").join("\n");

/** Directories that hold no source of this repository: installed packages, Git's store and build output. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "target"]);
/** The test helpers' directory. */
const SKIPPED_PATH = "src/test";
/** JavaScript and TypeScript file names: .js, .ts, .cjs, .mjs, .cts, .mts, .jsx and .tsx. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** The entries of a directory under the root, given as a path with `/` between segments, `""` for the root. */
type List = (directory: string) => readonly NodeDirent[];
/** The entries on disk. */
const onDisk: List = directory => fs.readdirSync(at(directory), { withFileTypes: true });

/**
 * Every source file under the root, as a path with `/` between segments, sorted. A directory below
 * the root that holds a `.git` entry is another checkout: it is not read.
 */
function sourceFiles(list: List = onDisk): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    const entries = list(directory);
    if (directory !== "" && entries.some(entry => entry.name === ".git")) return;
    for (const entry of entries) {
      const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name) && path !== SKIPPED_PATH) walk(path);
      } else if (entry.isFile() && SOURCE.test(entry.name) && !entry.name.includes(".test.")) {
        found.push(path);
      }
    }
  };
  walk("");
  return found.sort();
}

const STORAGE_API = /\b(?:localStorage|sessionStorage|indexedDB|cookieStore)\b|\bdocument\s*\.\s*cookie\b|\bnavigator\s*\.\s*storage\b|\bcaches\s*\./gi;
const WALLET_KEY = /iceroot\.wallet\.[A-Za-z0-9._-]+/gi;
/** A Web Storage call: its method and its first argument as written. */
const STORAGE_CALL = /\b(?:localStorage|sessionStorage)\s*\.\s*([A-Za-z]+)\s*\(\s*([^,)]*)/gi;
/** The two modules that keep something in browser storage: the calls each makes, and the key each names. */
const KEEPERS: Readonly<Record<string, { readonly calls: readonly string[]; readonly key: string }>> = {
  "src/deviceSettings.ts": { calls: ["getItem", "setItem", "removeItem"], key: "DEVICE_SETTINGS[setting]" },
  "src/storage.ts": { calls: ["getItem", "setItem"], key: "storageKey" },
};

/**
 * The one test-only source that may name a storage API: the browser run's mock of the app's native side
 * (e2e/mockBridge.ts), which keeps a fake app state and fake keystores in the page the way the native side
 * keeps files. It is never part of the app's build, and no other e2e file may name an API.
 */
const MOCK_NATIVE_SIDE = "e2e/mockBridge.ts";

/** The 1-based line of the match at `index` in `text`. */
const lineAt = (text: string, index: number | undefined) => text.slice(0, index).split("\n").length;

/** What each file other than the two keepers names, by line: a storage API or a wallet key. */
function offenders(files: Readonly<Record<string, string>>): string[] {
  return Object.entries(files).flatMap(([path, text]) => path in KEEPERS || path === MOCK_NATIVE_SIDE ? []
    : [...text.matchAll(STORAGE_API), ...text.matchAll(WALLET_KEY)].map(match => `${path}:${lineAt(text, match.index)}: ${match[0]}`)).sort();
}
/** The storage calls of a keeper that make another call or name another key. */
function strayCalls(path: string, text: string): string[] {
  const keeper = KEEPERS[path];
  return [...text.matchAll(STORAGE_CALL)].filter(([, call, key]) => !keeper.calls.includes(call) || key.trim() !== keeper.key).map(match => `${path}:${lineAt(text, match.index)}: ${match[0]}`);
}
const keysIn = (text: string) => new Set([...text.matchAll(WALLET_KEY)].map(match => match[0]));

/** Every source file of the repository on disk, as text, by path. */
const sources: Readonly<Record<string, string>> = Object.fromEntries(sourceFiles().map(path => [path, read(path)]));

/** A listing of the files `paths`, each with `/` between segments; a directory is a prefix of a path. */
function listing(paths: readonly string[]): List {
  return directory => {
    const prefix = directory === "" ? "" : `${directory}/`;
    const entries = new Map<string, boolean>();
    for (const path of paths.filter(path => path.startsWith(prefix))) {
      const [name, ...below] = path.slice(prefix.length).split("/");
      entries.set(name, entries.get(name) === true || below.length > 0);
    }
    return [...entries].map(([name, isDirectory]) => ({ name, isDirectory: () => isDirectory, isFile: () => !isDirectory }));
  };
}

test("the walk leaves out each directory below the root that holds a .git entry, and reads every other source", () => {
  expect(sourceFiles(listing([
    ".git/HEAD", "app.ts", "scripts/.local/run.mjs", "src/storage.ts", "src/untracked/new.ts",
    // Other checkouts: a worktree holds a `.git` file, a clone a `.git` directory, at any depth.
    "worktrees/copy/.git", "worktrees/copy/src/storage.ts", "clone/.git/HEAD", "clone/src/storage.ts",
    // Skipped by name, path or file name.
    "node_modules/pkg/index.js", "dist/app.js", "src-tauri/target/build.js", "src/test/replay.ts", "src/storage.test.ts",
  ]))).toEqual(["app.ts", "scripts/.local/run.mjs", "src/storage.ts", "src/untracked/new.ts"]);
});

test("the checks read the repository's sources, with the modules that keep preferences among them", () => {
  const files = Object.keys(sources);
  expect(files).toEqual(expect.arrayContaining(["src/deviceSettings.ts", "src/storage.ts", "src/App.tsx", "src/autoLock.ts", "src/NoWallet.tsx", "vite.config.ts", "scripts/heartwood-live.mjs"]));
  expect(files.length).toBeGreaterThanOrEqual(58);
  expect(files.filter(file => file.includes(".test.") || file.startsWith("src/test/") || file.split("/").some(segment => SKIPPED_DIRECTORIES.has(segment)))).toEqual([]);
});

test("a preference kept anywhere else is caught, in any letter case", () => {
  expect(offenders({ "src/Example.tsx": 'window.localStorage.setItem("iceroot.wallet.preview.example", "1");' })).toHaveLength(2);
  expect(offenders({ "src/Example.ts": "sessionStorage.getItem(key); indexedDB.open(name); cookieStore.get(name);" })).toHaveLength(3);
  expect(offenders({ "scripts/example.mjs": "document.cookie = text; navigator.storage.persist(); caches.open(name);" })).toHaveLength(3);
  expect(offenders({ "src/Example.ts": 'const key = "ICEROOT.WALLET.other";\nwindow.LOCALSTORAGE;' })).toEqual(["src/Example.ts:1: ICEROOT.WALLET.other", "src/Example.ts:2: LOCALSTORAGE"]);
});

test("the browser run's mock of the native side is the one test-only file that may name a storage API", () => {
  expect(offenders({ [MOCK_NATIVE_SIDE]: "window.localStorage.setItem(key, text);" })).toEqual([]);
  expect(offenders({ "e2e/devnet-send.e2e.ts": "localStorage.getItem(key);" })).toHaveLength(1);
  expect(offenders({ "e2e/mockBridge2.ts": "localStorage.getItem(key);" })).toHaveLength(1);
});

test("a keeper's call that names another key, or clears the storage, is caught", () => {
  expect(strayCalls("src/storage.ts", 'window.localStorage.setItem("other", text); localStorage.removeItem(storageKey); localStorage.clear();')).toHaveLength(3);
  expect(strayCalls("src/deviceSettings.ts", "window.localStorage.clear(); window.localStorage.getItem(DEVICE_SETTINGS[setting]);")).toHaveLength(1);
});

test("only src/deviceSettings.ts and src/storage.ts name a browser storage API or a wallet key", () => {
  expect(offenders(sources)).toEqual([]);
});

test("every storage call of the two keepers names its own key", () => {
  for (const path of Object.keys(KEEPERS)) {
    expect([...sources[path].matchAll(STORAGE_CALL)].length).toBeGreaterThan(0);
    expect(strayCalls(path, sources[path])).toEqual([]);
  }
});

test("every wallet key in src/deviceSettings.ts is in its list", () => {
  expect(keysIn(sources["src/deviceSettings.ts"])).toEqual(new Set(Object.values(DEVICE_SETTINGS)));
});

test("src/storage.ts names one wallet key, the profiles' own, and none of the device preferences", () => {
  const named = keysIn(sources["src/storage.ts"]);
  expect(named.size).toBe(1);
  for (const key of Object.values(DEVICE_SETTINGS)) expect(named.has(key)).toBe(false);
});
