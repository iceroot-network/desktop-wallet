// Every JavaScript and TypeScript source file of the repository: an `Account` key is released only
// inside `release` in src/keys.ts, once. Its callers keep what a release throws and hand it to
// `reportFailures`, so a release that throws reaches the `subscribeReleaseFailures` listeners. A
// `.release` member access anywhere else fails here: also `?.release`, with spaces or a line break
// around the dot, as a reference (`.release.bind`), or as `["release"]` with any quote.
//
// Files are read from disk with `node:fs`. Directories named node_modules, .git, dist or target,
// src/test/ and test files (`.test.` in the name) are skipped. So is each directory below the root
// that holds a `.git` entry, a file or a directory: another checkout, such as a worktree or a clone,
// whose files are not this checkout's sources. Every other file on disk is read, untracked ones
// included. Windows line endings are read as `\n`. Lines whose trimmed text starts with `//`, `/*`
// or `*` are comment lines and are not read; a release written in a trailing comment on a line of
// code fails, the safe direction.
//
// A text scan of a method name, not of the property: it does not see destructuring
// (`const { release } = account`), reflection (`Reflect.get`) or a method the SDK renames. The
// property itself, that each release reports its failure, is proven by keys.test.ts.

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

/** A release access: `.release` as a whole member name, with any spaces or line breaks after the dot, or `["release"]` with any quote. */
const ACCESS = /\.\s*release\b|\[\s*["'`]release["'`]\s*\]/g;
/** A comment line: its trimmed text starts with `//`, `/*` or `*`. */
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

/** The 1-based line of each release access in `text`, comment lines left out. */
function releaseLines(text: string): number[] {
  const code = text.split("\r\n").join("\n").split("\n").map(line => COMMENT_LINE.test(line) ? "" : line).join("\n");
  return [...code.matchAll(ACCESS)].map(match => code.slice(0, match.index).split("\n").length);
}

/** The 1-based lines of `function release(` in `text`, from its declaration to the first line that is a lone `}`. */
function releaseBody(text: string): { from: number; to: number } {
  const lines = text.split("\r\n").join("\n").split("\n");
  const from = lines.findIndex(line => line.startsWith("function release("));
  const to = lines.findIndex((line, index) => from >= 0 && index > from && line === "}");
  if (from < 0 || to < 0) throw new Error("src/keys.ts has no top-level function release(");
  return { from: from + 1, to: to + 1 };
}

test.each([
  ["a.release()", [1]],
  ["a?.release()", [1]],
  ["a.release.bind(a)", [1]],
  ["a . release ()", [1]],
  ["a\n  .release()", [2]],
  ["a\r\n  .release()", [2]],
  ["a.\n  release()", [1]],
  ['a["release"]()', [1]],
  ["a['release']()", [1]],
  ["a[`release`]()", [1]],
  ['a?.["release"]()', [1]],
  ["const keep = 1; // a.release()", [1]],
  ["// a.release()\nb.release();\n/* c.release() */\n * d.release()\ne?.release()", [2, 5]],
])("the scan finds the release access in %j", (source, lines) => {
  expect(releaseLines(source)).toEqual(lines);
});

test.each([
  "releaseWallet(id)",
  "release(account, failures)",
  " * forgets the key before it wipes it (`Account.release`), so an account",
  "// a.release()",
  "  /* a.release() */",
  "a.released",
  "a.releaseAndReport(b)",
  'a["released"]',
])("the scan finds nothing in %j", source => {
  expect(releaseLines(source)).toEqual([]);
});

test("the body of release runs from its declaration to its closing brace", () => {
  expect(releaseBody("x\nfunction release(a) {\n  try { a.release(); } catch {}\n}\nfunction other() {\n}\n")).toEqual({ from: 2, to: 4 });
  expect(() => releaseBody("export function release(a) {\n}\n")).toThrow("no top-level function release(");
});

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
    ".git/HEAD", "app.ts", "scripts/.local/run.mjs", "src/keys.ts", "src/untracked/new.ts",
    // Other checkouts: a worktree holds a `.git` file, a clone a `.git` directory, at any depth.
    "worktrees/copy/.git", "worktrees/copy/src/keys.ts", "worktrees/copy/src/deep/a.ts",
    "clone/.git/HEAD", "clone/src/keys.ts",
    "src/vendor/clone/.git/HEAD", "src/vendor/clone/index.js", "src/vendor/kept.js",
    // Skipped by name, path or file name.
    "node_modules/pkg/index.js", "dist/app.js", "src-tauri/target/build.js", "src/test/replay.ts", "src/keys.test.ts",
  ]))).toEqual(["app.ts", "scripts/.local/run.mjs", "src/keys.ts", "src/untracked/new.ts", "src/vendor/kept.js"]);
});

test("the root is read when it holds a .git file, as the root of a worktree does", () => {
  expect(sourceFiles(listing([".git", "src/keys.ts", "src/copy/.git", "src/copy/keys.ts"]))).toEqual(["src/keys.ts"]);
});

test("the scan reads the repository's source files, and no test file, test helper, installed package or other checkout", () => {
  const files = sourceFiles();
  expect(files).toEqual(expect.arrayContaining(["src/keys.ts", "src/GovernancePage.tsx", "src/App.tsx", "src/design-system/verify.mjs", "scripts/heartwood-live.mjs", "vite.config.ts", ".github/scripts/signing-status.mjs"]));
  expect(files.length).toBeGreaterThanOrEqual(51);
  expect(files.filter(file => file.includes(".test.") || file.startsWith("src/test/") || file.split("/").some(segment => SKIPPED_DIRECTORIES.has(segment)))).toEqual([]);
  // Listed again for each file, apart from the walk: no directory above it, below the root, holds a `.git` entry.
  const holdsGit = (directory: string) => onDisk(directory).some(entry => entry.name === ".git");
  const above = (file: string) => file.split("/").slice(0, -1).map((_, index, segments) => segments.slice(0, index + 1).join("/"));
  expect(files.filter(file => above(file).some(holdsGit))).toEqual([]);
});

test("an account key is released only inside release in src/keys.ts, once", () => {
  const body = releaseBody(read("src/keys.ts"));
  const found = sourceFiles().flatMap(file => releaseLines(read(file)).map(line => ({ file, line })));
  const inside = found.filter(({ file, line }) => file === "src/keys.ts" && line >= body.from && line <= body.to);
  expect(found.filter(hit => !inside.includes(hit)).map(({ file, line }) => `${file}:${line}`)).toEqual([]);
  expect(inside).toHaveLength(1);
});
