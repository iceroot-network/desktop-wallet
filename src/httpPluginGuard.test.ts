// Every JavaScript and TypeScript source file of the repository, and the vendored SDK's web and
// node builds: only src/network.ts names the Tauri HTTP plugin's module, and no file names a
// command of that plugin (`plugin:http`) or Tauri's globals (`__TAURI_INTERNALS__`, `__TAURI__`).
// The wallet's node requests then reach the plugin through `nodeTransport` in network.ts, whose
// refusals nodeTransport.test.ts checks. Each name is matched without regard to case, in comments
// and literals too.
//
// Files are read from disk with `node:fs`. In the repository, directories named node_modules, .git,
// dist or target, src/test/ and test files (`.test.` in the name) are skipped. So is each directory
// below the root that holds a `.git` entry, a file or a directory: another checkout, such as a
// worktree or a clone, whose files are not this checkout's sources. Every other file on disk is
// read, untracked ones included. The SDK's builds are the source files at any depth under
// node_modules/@iceroot-network/sdk/dist/web and dist/node, which the app's build (the `default`
// export condition) and the tests (the `node` condition) load.
//
// A text scan of names, not of the property: it does not see a name put together at run time, or
// a module that reaches the plugin under another name. That the wallet's own requests reach the
// plugin only with the SDK's request options is checked by nodeTransport.test.ts.

import { expect, test } from "vitest";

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
/** A file under the root as text. */
const read = (path: string) => fs.readFileSync(at(path), "utf8");

/** Directories that hold no source of this repository: installed packages, Git's store and build output. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "target"]);
/** The test helpers' directory. */
const SKIPPED_PATH = "src/test";
/** JavaScript and TypeScript file names: .js, .ts, .cjs, .mjs, .cts, .mts, .jsx and .tsx. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/** The vendored SDK's builds that the app's build and the tests load. */
const SDK_BUILDS = ["node_modules/@iceroot-network/sdk/dist/web", "node_modules/@iceroot-network/sdk/dist/node"];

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

/** Every source file at any depth under `directory`, a path under the root, as a path from the root, sorted. */
function filesUnder(directory: string, list: List = onDisk): string[] {
  const found: string[] = [];
  const walk = (path: string) => {
    for (const entry of list(path)) {
      const below = `${path}/${entry.name}`;
      if (entry.isDirectory()) walk(below);
      else if (entry.isFile() && SOURCE.test(entry.name)) found.push(below);
    }
  };
  walk(directory);
  return found.sort();
}

/** The names looked for, in lower case, each with what it names. */
const NAMES: readonly (readonly [string, string])[] = [
  ["@tauri-apps/plugin-http", "the plugin's module"],
  ["plugin:http", "a plugin command"],
  ["__tauri", "Tauri's globals"],
];

/** What each source names of the HTTP plugin and of Tauri's globals, in any case, as findings. */
function pluginNames(sources: Readonly<Record<string, string>>): string[] {
  return Object.entries(sources).flatMap(([path, text]) => {
    const lower = text.toLowerCase();
    return NAMES.filter(([name]) => lower.includes(name)).map(([, what]) => `${path}: ${what}`);
  });
}

/** Each file's text, by its path. */
const texts = (files: readonly string[]): Record<string, string> => Object.fromEntries(files.map(file => [file, read(file)]));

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

test("the check finds each name in any case, and no other name", () => {
  expect(
    pluginNames({
      "a.ts": 'const { fetch } = await import("@tauri-apps/plugin-http");',
      "b.js": 'await invoke("plugin:http|fetch", {});',
      "c.tsx": "window.__TAURI_INTERNALS__.invoke(name);",
      "d.mjs": 'import "@Tauri-Apps/Plugin-HTTP";\ninvoke("PLUGIN:HTTP" + "|fetch");\n// window.__TAURI__',
      "e.ts": 'import { invoke } from "@tauri-apps/api/core";\nawait invoke("plugin:iceroot|connect");\n// the HTTP plugin and tauri-plugin-http',
    }),
  ).toEqual([
    "a.ts: the plugin's module",
    "b.js: a plugin command",
    "c.tsx: Tauri's globals",
    "d.mjs: the plugin's module",
    "d.mjs: a plugin command",
    "d.mjs: Tauri's globals",
  ]);
});

test("the walk leaves out each directory below the root that holds a .git entry, and reads every other source", () => {
  expect(sourceFiles(listing([
    ".git/HEAD", "app.ts", "scripts/.local/run.mjs", "src/network.ts", "src/untracked/new.ts",
    // Other checkouts: a worktree holds a `.git` file, a clone a `.git` directory, at any depth.
    "worktrees/copy/.git", "worktrees/copy/src/network.ts", "worktrees/copy/src/deep/a.ts",
    "clone/.git/HEAD", "clone/src/network.ts",
    "src/vendor/clone/.git/HEAD", "src/vendor/clone/index.js", "src/vendor/kept.js",
    // Skipped by name, path or file name.
    "node_modules/pkg/index.js", "dist/app.js", "src-tauri/target/build.js", "src/test/replay.ts", "src/network.test.ts",
  ]))).toEqual(["app.ts", "scripts/.local/run.mjs", "src/network.ts", "src/untracked/new.ts", "src/vendor/kept.js"]);
});

test("the root is read when it holds a .git file, as the root of a worktree does", () => {
  expect(sourceFiles(listing([".git", "src/network.ts", "src/copy/.git", "src/copy/network.ts"]))).toEqual(["src/network.ts"]);
});

test("a build is read at any depth, every source file and no other file", () => {
  expect(filesUnder("sdk/dist/web", listing([
    "sdk/dist/web/index.js", "sdk/dist/web/index.d.ts", "sdk/dist/web/chunks/chunk-a.js", "sdk/dist/web/tauri/deep/x.mjs",
    "sdk/dist/web/iceroot_sdk_bg.wasm", "sdk/dist/web/README.md", "sdk/dist/node/index.js", "sdk/dist/tauri/index.js",
  ]))).toEqual(["sdk/dist/web/chunks/chunk-a.js", "sdk/dist/web/index.d.ts", "sdk/dist/web/index.js", "sdk/dist/web/tauri/deep/x.mjs"]);
});

test("no source but src/network.ts names the HTTP plugin, and none names a plugin command or Tauri's globals", () => {
  const files = sourceFiles();
  // The sources were read: the app's entry, the boundary, and files outside src/.
  expect(files).toEqual(expect.arrayContaining(["src/main.tsx", "src/network.ts", "src/storage.ts", "src/design-system/verify.mjs", "scripts/devnet-test.mjs", "vite.config.ts", ".github/scripts/signing-status.mjs"]));
  expect(files.filter(file => file.includes(".test.") || file.startsWith("src/test/") || file.split("/").some(segment => SKIPPED_DIRECTORIES.has(segment)))).toEqual([]);
  // Listed again for each file, apart from the walk: no directory above it, below the root, holds a `.git` entry.
  const holdsGit = (directory: string) => onDisk(directory).some(entry => entry.name === ".git");
  const above = (file: string) => file.split("/").slice(0, -1).map((_, index, segments) => segments.slice(0, index + 1).join("/"));
  expect(files.filter(file => above(file).some(holdsGit))).toEqual([]);
  expect(pluginNames(texts(files))).toEqual(["src/network.ts: the plugin's module"]);
});

test("the vendored SDK's web and node builds name none of them", () => {
  const files = SDK_BUILDS.flatMap(directory => filesUnder(directory));
  // The builds were read: each one's entry is among them and holds the SDK's request options.
  const entries = SDK_BUILDS.map(directory => `${directory}/index.js`);
  expect(files).toEqual(expect.arrayContaining(entries));
  for (const entry of entries) expect(read(entry)).toContain("maxRedirections");
  expect(pluginNames(texts(files))).toEqual([]);
});
