// Desktop only: `tauri build` refuses to run when the locked tauri crate and the @tauri-apps/api npm
// package, or a tauri-plugin-<x> crate and its @tauri-apps/plugin-<x> package, differ in their
// major.minor version. The pairs are read from src-tauri/Cargo.lock and package-lock.json by that
// naming rule, so a plugin added later is paired with no edit here, and this file names no version.

import { expect, test } from "vitest";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);

/** The repository root, the parent of this file's directory. */
const root = new URL("../", import.meta.url);
/** A file of the repository as text, with Windows line endings read as `\n`. */
const read = (path: string) => fs.readFileSync(new URL(path, root), "utf8").split("\r\n").join("\n");

/** A locked package: its name and its version. */
interface Locked { name: string; version: string }
/** A crate and the npm package the CLI compares it with. */
interface Pair { crate: Locked; npm: Locked }

/** Every package a Cargo.lock text locks, by the name and version lines of its entry. */
function cargoPackages(lock: string): Locked[] {
  return lock.split("\n[[package]]\n").slice(1).map(entry => {
    const field = (key: string) => new RegExp(`^${key} = "([^"]*)"$`, "m").exec(entry)?.[1] ?? "";
    return { name: field("name"), version: field("version") };
  });
}

/** The entries of a package-lock.json text, by their location. */
function npmEntries(lock: string): [string, { version?: string }][] {
  return Object.entries((JSON.parse(lock) as { packages: Record<string, { version?: string }> }).packages);
}

/** The packages a package-lock.json text installs at the top of `node_modules`, by name. */
function npmPackages(lock: string): Locked[] {
  return npmEntries(lock)
    .filter(([location]) => location.startsWith("node_modules/") && !location.slice("node_modules/".length).includes("node_modules/"))
    .map(([location, entry]) => ({ name: location.slice("node_modules/".length), version: entry.version ?? "" }));
}

/** The npm package the CLI pairs with a crate; none for any other crate, the bare `tauri-plugin` included. */
function npmNameOf(crate: string): string | null {
  if (crate === "tauri") return "@tauri-apps/api";
  const plugin = /^tauri-plugin-(.+)$/.exec(crate);
  return plugin ? `@tauri-apps/plugin-${plugin[1]}` : null;
}

/** The crate the CLI pairs with an npm package; none for any other package. */
function crateNameOf(npm: string): string | null {
  if (npm === "@tauri-apps/api") return "tauri";
  const plugin = /^@tauri-apps\/plugin-(.+)$/.exec(npm);
  return plugin ? `tauri-plugin-${plugin[1]}` : null;
}

/** Every locked crate with each locked npm package of its paired name. */
function pairsOf(crates: Locked[], npm: Locked[]): Pair[] {
  return crates.flatMap(crate => npm.filter(item => item.name === npmNameOf(crate.name)).map(item => ({ crate, npm: item })));
}

const majorMinor = (version: string) => version.split(".").slice(0, 2).join(".");

/** Each pair whose two versions differ in major.minor. */
function mismatches(pairs: Pair[]): string[] {
  return pairs
    .filter(pair => majorMinor(pair.crate.version) !== majorMinor(pair.npm.version))
    .map(pair => `${pair.crate.name} ${pair.crate.version} and ${pair.npm.name} ${pair.npm.version} do not share a major.minor version`);
}

/** A missing tauri and @tauri-apps/api pair, and each @tauri-apps/plugin-* package without its crate. */
function unpaired(crates: Locked[], npm: Locked[]): string[] {
  const found = pairsOf(crates, npm).some(pair => pair.crate.name === "tauri") ? [] : ["no tauri and @tauri-apps/api pair"];
  for (const item of npm) {
    const crate = crateNameOf(item.name);
    if (crate !== null && crate !== "tauri" && !crates.some(locked => locked.name === crate)) found.push(`${item.name} has no ${crate} crate`);
  }
  return found;
}

/** The locations of @tauri-apps/api in a package-lock.json text, nested copies included. */
function apiCopies(lock: string): string[] {
  return npmEntries(lock).map(([location]) => location).filter(location => location === "node_modules/@tauri-apps/api" || location.endsWith("/node_modules/@tauri-apps/api"));
}

/** Each paired npm package whose installed manifest names another version than its lock entry. */
function notInstalledAsLocked(pairs: Pair[], installedVersion: (name: string) => string): string[] {
  return pairs
    .filter(pair => installedVersion(pair.npm.name) !== pair.npm.version)
    .map(pair => `${pair.npm.name}: installed ${installedVersion(pair.npm.name)}, locked ${pair.npm.version}`);
}

const cargoLock = read("src-tauri/Cargo.lock");
const packageLock = read("package-lock.json");
const crates = cargoPackages(cargoLock);
const npm = npmPackages(packageLock);
const installed = (name: string) => (JSON.parse(read(`node_modules/${name}/package.json`)) as { version?: string }).version ?? "";

test("each locked Tauri crate and its npm package share a major.minor version", () => {
  expect(mismatches(pairsOf(crates, npm))).toEqual([]);
});

test("the tauri and @tauri-apps/api pair is locked, and every @tauri-apps/plugin-* package has its crate", () => {
  expect(pairsOf(crates, npm).length).toBeGreaterThan(0);
  expect(unpaired(crates, npm)).toEqual([]);
});

test("package-lock.json locks one @tauri-apps/api", () => {
  expect(apiCopies(packageLock)).toEqual(["node_modules/@tauri-apps/api"]);
});

test("each paired npm package is installed at its locked version", () => {
  expect(notInstalledAsLocked(pairsOf(crates, npm), installed)).toEqual([]);
});

test("each check fires on a synthetic case of what it refuses", () => {
  // Versions are built from numbers, so this file holds no version string.
  const v = (...parts: number[]) => parts.join(".");
  const lock = (...entries: Locked[]) => `version = 4\n${entries.map(entry => `\n[[package]]\nname = "${entry.name}"\nversion = "${entry.version}"\n`).join("")}`;
  const npmLock = (entries: Record<string, string>) => JSON.stringify({ packages: Object.fromEntries([["", {}], ...Object.entries(entries).map(([location, version]) => [location, { version }])]) });
  const app = { name: "tauri", version: v(1, 2, 3) };
  const plugin = { name: "tauri-plugin-example", version: v(1, 4, 0) };
  const api = { name: "@tauri-apps/api", version: v(1, 2, 9) };
  const pluginNpm = { name: "@tauri-apps/plugin-example", version: v(1, 4, 7) };
  // The readers and the naming rule.
  expect(cargoPackages(lock(app, plugin))).toEqual([app, plugin]);
  expect(npmPackages(npmLock({ "node_modules/@tauri-apps/api": api.version, "node_modules/x/node_modules/@tauri-apps/api": v(1, 0, 0) }))).toEqual([api]);
  expect(pairsOf([app, plugin], [api, pluginNpm])).toEqual([{ crate: app, npm: api }, { crate: plugin, npm: pluginNpm }]);
  expect(pairsOf([{ name: "tauri-plugin", version: v(1, 0, 0) }], [{ name: "@tauri-apps/plugin-", version: v(2, 0, 0) }])).toEqual([]);
  // Test 1: a pair one minor apart, for tauri and for a plugin.
  expect(mismatches(pairsOf([app, plugin], [api, pluginNpm]))).toEqual([]);
  expect(mismatches(pairsOf([app], [{ ...api, version: v(1, 3, 0) }]))).toEqual([`tauri ${v(1, 2, 3)} and @tauri-apps/api ${v(1, 3, 0)} do not share a major.minor version`]);
  expect(mismatches(pairsOf([plugin], [{ ...pluginNpm, version: v(2, 4, 0) }]))).toHaveLength(1);
  // Test 2: no tauri pair, and a plugin package without its crate.
  expect(unpaired([app, plugin], [api, pluginNpm])).toEqual([]);
  expect(unpaired([plugin], [pluginNpm])).toEqual(["no tauri and @tauri-apps/api pair"]);
  expect(unpaired([app], [api, pluginNpm])).toEqual(["@tauri-apps/plugin-example has no tauri-plugin-example crate"]);
  // Test 3: a second, nested @tauri-apps/api.
  expect(apiCopies(npmLock({ "node_modules/@tauri-apps/api": api.version, "node_modules/x/node_modules/@tauri-apps/api": v(1, 0, 0) }))).toHaveLength(2);
  // Test 4: an installed manifest that names another version than the lock.
  expect(notInstalledAsLocked([{ crate: app, npm: api }], () => api.version)).toEqual([]);
  expect(notInstalledAsLocked([{ crate: app, npm: api }], () => v(1, 2, 8))).toHaveLength(1);
});
