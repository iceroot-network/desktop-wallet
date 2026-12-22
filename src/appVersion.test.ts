import { expect, test } from "vitest";
import { APP_VERSION } from "./appVersion";
import { isNewerVersion } from "./updateCheck";

/** The part of Node's `fs` module used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
const fsModule: string = "node:fs";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the version the wallet shows is the one of the installed app, in tauri.conf.json and Cargo.toml", () => {
  expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(JSON.parse(read("src-tauri/tauri.conf.json")).version).toBe(APP_VERSION);
  // The package section's own version, not a dependency's.
  const manifest = read("src-tauri/Cargo.toml").replace(/\r\n/g, "\n");
  const own = /^\[package\]\n(?:[^\[]*\n)?version = "([^"]+)"/m.exec(manifest);
  expect(own?.[1]).toBe(APP_VERSION);
});

test("all package versions match", () => {
  const npmPackage = JSON.parse(read("package.json"));
  const npmLock = JSON.parse(read("package-lock.json"));
  const cargoLock = read("src-tauri/Cargo.lock").replace(/\r\n/g, "\n");
  expect(npmPackage.version).toBe(APP_VERSION);
  expect(npmLock.version).toBe(APP_VERSION);
  expect(npmLock.packages[""].version).toBe(APP_VERSION);
  expect(/name = "iceroot-wallet"\nversion = "([^"]+)"/.exec(cargoLock)?.[1]).toBe(APP_VERSION);
});

test.each(["0.1.10", "0.2.0", "0.2.1", "0.2.2", "0.2.3", "0.2.4", "0.2.5", "0.2.6", "0.2.7", "0.2.8", "0.2.9", "0.2.10", "0.2.11"])("%s clients see an update", (installed) => {
  expect(isNewerVersion(APP_VERSION, installed)).toBe(true);
});

test("the Debian package declares the libc version used by the Linux build", () => {
  const config = JSON.parse(read("src-tauri/tauri.conf.json"));
  expect(config.bundle.linux.deb.depends).toContain("libc6 (>= 2.39)");
});

test("serde_json stays at or above 1.0.157 in both Cargo.toml and Cargo.lock", () => {
  const manifest = read("src-tauri/Cargo.toml").replace(/\r\n/g, "\n");
  const req = /^serde_json\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
  expect(req).toBeTruthy();
  expect(req === "1.0.157" || isNewerVersion(req!, "1.0.157")).toBe(true);
  const cargoLock = read("src-tauri/Cargo.lock").replace(/\r\n/g, "\n");
  const versions = [...cargoLock.matchAll(/name = "serde_json"\nversion = "([^"]+)"/g)].map(match => match[1]!);
  expect(versions.length).toBeGreaterThan(0);
  for (const version of versions) {
    expect(version === "1.0.157" || isNewerVersion(version, "1.0.157"), version).toBe(true);
  }
});

test("the Linux desktop stack keeps every glib copy at 0.20.0 or later", () => {
  const lock = read("src-tauri/Cargo.lock").replace(/\r\n/g, "\n");
  const versions = [...lock.matchAll(/^name = "glib"\nversion = "([^"]+)"/gm)].map(match => match[1]!);
  expect(versions.length).toBeGreaterThan(0);
  for (const version of versions) {
    expect(version === "0.20.0" || isNewerVersion(version, "0.20.0"), version).toBe(true);
  }
});

test("the desktop stack keeps every cookie copy at 0.18.3 or later", () => {
  const lock = read("src-tauri/Cargo.lock").replace(/\r\n/g, "\n");
  const versions = [...lock.matchAll(/^name = "cookie"\nversion = "([^"]+)"/gm)].map(match => match[1]!);
  expect(versions.length).toBeGreaterThan(0);
  for (const version of versions) {
    expect(version === "0.18.3" || isNewerVersion(version, "0.18.3"), version).toBe(true);
  }
});

// Check nested copies too. Vite uses Rolldown and jsdom uses Undici.
test.each([
  ["vite", "8.3.7"],
  ["rolldown", "1.2.18"],
  ["undici", "7.30.1"],
  ["vitest", "5.0.3"],
  ["@vitest/mocker", "5.0.3"]
])("the lockfile keeps %s at %s or later", (name, minimum) => {
  const { packages }: { packages: Record<string, { version: string }> } = JSON.parse(read("package-lock.json"));
  const entries = Object.entries(packages).filter(([path]) => `/${path}`.endsWith(`/node_modules/${name}`));
  expect(entries.length).toBeGreaterThan(0);
  for (const [path, { version }] of entries) {
    expect(version === minimum || isNewerVersion(version, minimum), path).toBe(true);
  }
});
