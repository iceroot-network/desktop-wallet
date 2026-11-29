// The app carries no Tauri HTTP plugin. No JavaScript or TypeScript source file of the repository,
// and no source file of the vendored SDK's web and node builds, names the plugin's module
// (`@tauri-apps/plugin-http`), a command of that plugin (`plugin:http`) or Tauri's globals
// (`__TAURI_INTERNALS__`, `__TAURI__`). package.json and package-lock.json name no
// `@tauri-apps/plugin-http`; src-tauri/Cargo.toml, src-tauri/Cargo.lock, src-tauri/build.rs and the
// Rust sources under src-tauri/src name no `tauri-plugin-http` or `tauri_plugin_http`; and no
// capability file under src-tauri/capabilities grants a permission whose identifier starts with
// `http:`. The wallet's node requests leave through the app's own `node_request` command
// (src-tauri/src/lib.rs), whose client the page cannot configure; `nodeTransport` in network.ts
// calls it, and nodeTransport.test.ts checks what it sends. Each name is matched without regard to
// case, in comments and literals too.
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
// a module that reaches the plugin under another name. An earlier version let src/network.ts name
// the plugin's module, whose `fetch` the wallet then used.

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
/** The files that declare what the app installs and builds, besides the Rust sources and the capabilities. */
const NATIVE_FILES = ["package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock", "src-tauri/build.rs"];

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

/** Every file at any depth under `directory`, a path under the root, whose name `pattern` matches, as a path from the root, sorted. */
function filesUnder(directory: string, pattern: RegExp = SOURCE, list: List = onDisk): string[] {
  const found: string[] = [];
  const walk = (path: string) => {
    for (const entry of list(path)) {
      const below = `${path}/${entry.name}`;
      if (entry.isDirectory()) walk(below);
      else if (entry.isFile() && pattern.test(entry.name)) found.push(below);
    }
  };
  walk(directory);
  return found.sort();
}

/** The names looked for in the sources, in lower case, each with what it names. */
const NAMES: readonly (readonly [string, string])[] = [
  ["@tauri-apps/plugin-http", "the plugin's module"],
  ["plugin:http", "a plugin command"],
  ["__tauri", "Tauri's globals"],
];

/**
 * The one test-only source that sets up Tauri's globals: the browser run's mock of the app's native side
 * (e2e/mockBridge.ts), which stands in for them so the page runs without the app. It names no HTTP plugin
 * and is never part of the app's build; `pluginCarried` still reads it.
 */
const MOCK_NATIVE_SIDE = "e2e/mockBridge.ts";

/** What each source names of the HTTP plugin and of Tauri's globals, in any case, as findings. */
function pluginNames(sources: Readonly<Record<string, string>>): string[] {
  return Object.entries(sources).filter(([path]) => path !== MOCK_NATIVE_SIDE).flatMap(([path, text]) => {
    const lower = text.toLowerCase();
    return NAMES.filter(([name]) => lower.includes(name)).map(([, what]) => `${path}: ${what}`);
  });
}

/** The plugin's npm package and its crate, spelled with `-` or `_`, in lower case. */
const PACKAGE_NAMES: readonly string[] = ["@tauri-apps/plugin-http", "tauri-plugin-http", "tauri_plugin_http"];

/**
 * Where the app still carries the plugin, as findings: each file that names its package or crate in
 * any case, and each capability that grants a permission of the plugin, named as a string or as the
 * identifier of an object.
 */
function pluginCarried(files: Readonly<Record<string, string>>, capabilities: Readonly<Record<string, string>>): string[] {
  const named = Object.entries(files).flatMap(([path, text]) => {
    const lower = text.toLowerCase();
    return PACKAGE_NAMES.filter(name => lower.includes(name)).map(name => `${path}: ${name}`);
  });
  const granted = Object.entries(capabilities).flatMap(([path, text]) => {
    const value: unknown = JSON.parse(text);
    const permissions = typeof value === "object" && value !== null && "permissions" in value && Array.isArray(value.permissions) ? value.permissions : [];
    return permissions
      .map((permission: unknown) => (typeof permission === "object" && permission !== null && "identifier" in permission ? permission.identifier : permission))
      .filter((identifier: unknown) => typeof identifier === "string" && identifier.toLowerCase().startsWith("http:"))
      .map((identifier: unknown) => `${path}: ${String(identifier)}`);
  });
  return [...named, ...granted];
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

test("the source check finds each name in any case, and no other name", () => {
  expect(
    pluginNames({
      "a.ts": 'const { fetch } = await import("@tauri-apps/plugin-http");',
      "b.js": 'await invoke("plugin:http|fetch", {});',
      "c.tsx": "window.__TAURI_INTERNALS__.invoke(name);",
      "d.mjs": 'import "@Tauri-Apps/Plugin-HTTP";\ninvoke("PLUGIN:HTTP" + "|fetch");\n// window.__TAURI__',
      "e.ts": 'import { invoke } from "@tauri-apps/api/core";\nawait invoke("node_request", { request });\n// the HTTP plugin and tauri-plugin-http',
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

test("the native check finds the plugin's package, crate and permissions in any case, and nothing else", () => {
  expect(
    pluginCarried(
      {
        "package.json": '{ "dependencies": { "@tauri-apps/api": "2.12.0", "@Tauri-Apps/Plugin-Http": "2.7.0" } }',
        "Cargo.toml": 'tauri = { version = "=2.12.4", features = [] }\nTAURI-PLUGIN-HTTP = "=2.7.0"\n',
        "lib.rs": "//! The node requests.\n        .plugin(tauri_plugin_http::init())\n",
        "Cargo.lock": 'name = "tauri-plugin"\nname = "tauri-plugin-fs"\nname = "reqwest"\n',
        "build.rs": "fn main() {\n    tauri_build::build()\n}\n",
      },
      {
        "a.json": '{ "permissions": ["core:app:default", "HTTP:default", { "identifier": "http:allow-fetch", "allow": [{ "url": "http://127.0.0.1:6003/api/*" }] }] }',
        "b.json": '{ "description": "http://127.0.0.1:6003/api", "permissions": ["core:window:default", { "identifier": "core:app:default" }] }',
      },
    ),
  ).toEqual([
    "package.json: @tauri-apps/plugin-http",
    "Cargo.toml: tauri-plugin-http",
    "lib.rs: tauri_plugin_http",
    "a.json: HTTP:default",
    "a.json: http:allow-fetch",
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

test("a directory is read at any depth, every file the pattern names and no other file", () => {
  expect(filesUnder("sdk/dist/web", SOURCE, listing([
    "sdk/dist/web/index.js", "sdk/dist/web/index.d.ts", "sdk/dist/web/chunks/chunk-a.js", "sdk/dist/web/tauri/deep/x.mjs",
    "sdk/dist/web/iceroot_sdk_bg.wasm", "sdk/dist/web/README.md", "sdk/dist/node/index.js", "sdk/dist/tauri/index.js",
  ]))).toEqual(["sdk/dist/web/chunks/chunk-a.js", "sdk/dist/web/index.d.ts", "sdk/dist/web/index.js", "sdk/dist/web/tauri/deep/x.mjs"]);
  expect(filesUnder("src-tauri/src", /\.rs$/i, listing(["src-tauri/src/lib.rs", "src-tauri/src/bin/x.RS", "src-tauri/src/notes.txt"]))).toEqual(["src-tauri/src/bin/x.RS", "src-tauri/src/lib.rs"]);
});

test("the browser run's mock of the native side may name Tauri's globals, no other file may, and no file may name the plugin", () => {
  expect(pluginNames({ [MOCK_NATIVE_SIDE]: "window.__TAURI_INTERNALS__ = {};" })).toEqual([]);
  expect(pluginNames({ "e2e/devnet.ts": "window.__TAURI_INTERNALS__ = {};" })).toEqual(["e2e/devnet.ts: Tauri's globals"]);
  expect(pluginCarried({ [MOCK_NATIVE_SIDE]: 'import "@tauri-apps/plugin-http";' }, {})).toHaveLength(1);
});

test("no source names the HTTP plugin, a plugin command or Tauri's globals", () => {
  const files = sourceFiles();
  // The sources were read: the app's entry, the transport, and files outside src/.
  expect(files).toEqual(expect.arrayContaining(["src/main.tsx", "src/network.ts", "src/storage.ts", "src/design-system/verify.mjs", "scripts/heartwood-live.mjs", "vite.config.ts", ".github/scripts/signing-status.mjs"]));
  expect(files.filter(file => file.includes(".test.") || file.startsWith("src/test/") || file.split("/").some(segment => SKIPPED_DIRECTORIES.has(segment)))).toEqual([]);
  // Listed again for each file, apart from the walk: no directory above it, below the root, holds a `.git` entry.
  const holdsGit = (directory: string) => onDisk(directory).some(entry => entry.name === ".git");
  const above = (file: string) => file.split("/").slice(0, -1).map((_, index, segments) => segments.slice(0, index + 1).join("/"));
  expect(files.filter(file => above(file).some(holdsGit))).toEqual([]);
  expect(pluginNames(texts(files))).toEqual([]);
});

test("the vendored SDK's web and node builds name none of them", () => {
  const files = SDK_BUILDS.flatMap(directory => filesUnder(directory));
  // The builds were read: each one's entry is among them and holds the SDK's request options.
  const entries = SDK_BUILDS.map(directory => `${directory}/index.js`);
  expect(files).toEqual(expect.arrayContaining(entries));
  for (const entry of entries) expect(read(entry)).toContain("maxRedirections");
  expect(pluginNames(texts(files))).toEqual([]);
});

test("the app installs, builds, registers and grants no HTTP plugin", () => {
  const rust = filesUnder("src-tauri/src", /\.rs$/i);
  const capabilities = filesUnder("src-tauri/capabilities", /\.json$/i);
  // The files were read: the app's manifests and locks, its Rust sources and its capability.
  expect(rust).toEqual(expect.arrayContaining(["src-tauri/src/lib.rs", "src-tauri/src/main.rs"]));
  expect(capabilities).toEqual(expect.arrayContaining(["src-tauri/capabilities/main.json"]));
  const native = texts([...NATIVE_FILES, ...rust]);
  expect(native["src-tauri/Cargo.toml"]).toContain("[dependencies]");
  expect(native["package-lock.json"]).toContain('"node_modules/@tauri-apps/api"');
  expect(pluginCarried(native, texts(capabilities))).toEqual([]);
});
