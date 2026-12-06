// No classical signing or key derivation is in the app. Three scans, each with its own control (the scan finds the
// names in text that holds them, so a pass is not an empty scan):
//
// 1. The built bundle: `vite build` runs into a temporary folder, and no file of its output holds an entry point of
//    classical derivation, keystore opening or signing, the SDK's WebAssembly module or its loader, or a build flag
//    of the removed signing choice. No `.wasm` file is emitted at all.
// 2. The Rust sources of the app's crate (src-tauri/src, src-tauri/tests, build.rs) and the manifests that decide
//    which crates and features are built: no classical proof, key or relay name, no `legacy` or `fixed-aux` feature
//    and no classical proof crate in a manifest or the lock.
// 3. No source file of the page or of its tests imports the SDK package at all, not even as a type, vendor/ holds no
//    tarball, and package.json names no `@iceroot-network` package: the page's types are src/chainTypes.ts.

import { expect, test } from "vitest";

interface NodeDirent { name: string; isDirectory(): boolean; isFile(): boolean }
interface NodeFs {
  readFileSync(path: string | URL, encoding: "utf8"): string;
  readdirSync(path: string | URL, options: { withFileTypes: true }): NodeDirent[];
  mkdtempSync(prefix: string): string;
  rmSync(path: string, options: { recursive: true; force: true }): void;
  existsSync(path: string): boolean;
}
interface NodeOs { tmpdir(): string }
interface NodeChild { execFileSync(file: string, args: string[], options: { cwd: URL; encoding: "utf8"; maxBuffer: number; stdio: "pipe" }): string }
const fsModule: string = "node:fs";
const osModule: string = "node:os";
const childModule: string = "node:child_process";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const os: NodeOs = await import(/* @vite-ignore */ osModule);
const child: NodeChild = await import(/* @vite-ignore */ childModule);

const up: string = "../";
const root = new URL(up, import.meta.url);
const at = (path: string) => new URL(path.split("/").map(encodeURIComponent).join("/"), root);
const read = (path: string) => fs.readFileSync(at(path), "utf8").split("\r\n").join("\n");

/** Every file under `directory` (relative to the root) whose name matches `pattern`, as a path with `/`, sorted. */
function files(directory: string, pattern: RegExp, skip: ReadonlySet<string> = new Set(["node_modules", "target", "dist", ".git"])): string[] {
  const found: string[] = [];
  const walk = (path: string) => {
    for (const entry of fs.readdirSync(at(path), { withFileTypes: true })) {
      const next = `${path}/${entry.name}`;
      if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(next); } else if (entry.isFile() && pattern.test(entry.name)) found.push(next);
    }
  };
  walk(directory);
  return found.sort();
}

/** The names of `names` that `text` holds. */
const holds = (text: string, names: readonly string[]) => names.filter(name => text.includes(name));

/** Entry points of classical derivation, keystore opening and signing, and of the WebAssembly module that held them. */
const BUNDLE_NAMES = [
  "fromPhrase", "fromKeystore", "fromLegacyPassphrase", "Mnemonic", "deriveAccount", "openNewWallet", "openKeystoreWallet", "openNextAddress",
  "sealNewWallet", "keystorePhrase", "signDraft", "signLink", "signSignIn", "proofKey", "ownershipCall",
  "WebAssembly", "iceroot_sdk_bg", "instantiateStreaming", "VITE_PQ_SIGNING", "VITE_CLASSICAL_SIGNING"
];

const RUST_NAMES = [
  "DEVNET_RELAY", "legacy::", "ProofKey", "proof_key", "ownership_call", "iceroot_sdk_legacy", "feature = \"legacy\"", "fixed_aux", "from_legacy_passphrase",
  "bip32", "secp256k1"
];

const MANIFEST_NAMES = ["iceroot-sdk-legacy", "heartwood-classical", "\"legacy\"", "fixed-aux", "test-seams"];

test("the scan names each entry point it looks for in text that holds it", () => {
  for (const name of BUNDLE_NAMES) expect(holds(`x(){ return ${name}(); }`, BUNDLE_NAMES), name).toContain(name);
  for (const name of RUST_NAMES) expect(holds(`fn a() { ${name} }`, RUST_NAMES), name).toContain(name);
  for (const name of MANIFEST_NAMES) expect(holds(`dep = { features = [${name}] }`, MANIFEST_NAMES), name).toContain(name);
  expect(holds("export function addressProblem() { return null; }", [...BUNDLE_NAMES, ...RUST_NAMES])).toEqual([]);
});

test("the built bundle holds no classical derivation, keystore opening or signing, and no WebAssembly module", () => {
  const out = fs.mkdtempSync(`${os.tmpdir()}/classical-guard-`);
  try {
    child.execFileSync("node", ["node_modules/vite/bin/vite.js", "build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: "pipe" });
    const listed = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? listed(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
    const output = listed(out);
    // The control: the build wrote the page and its script, so the scan below reads real output.
    expect(output.some(path => path.endsWith("/index.html"))).toBe(true);
    const scripts = output.filter(path => /\.(?:js|mjs|cjs|html)$/.test(path));
    expect(scripts.length).toBeGreaterThan(1);
    expect(scripts.some(path => fs.readFileSync(path, "utf8").length > 100_000)).toBe(true);
    expect(output.filter(path => /\.wasm$/.test(path))).toEqual([]);
    for (const path of scripts) expect({ path: path.slice(out.length), found: holds(fs.readFileSync(path, "utf8"), BUNDLE_NAMES) }).toEqual({ path: path.slice(out.length), found: [] });
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}, 120_000);

test("the Rust sources of the app hold no classical proof, key or relay name, and no manifest builds a classical crate or feature", () => {
  const sources = [...files("src-tauri/src", /\.rs$/), ...files("src-tauri/tests", /\.rs$/), "src-tauri/build.rs"];
  expect(sources).toContain("src-tauri/src/lib.rs");
  expect(sources).toContain("src-tauri/tests/native_flow.rs");
  for (const path of sources) expect({ path, found: holds(read(path), RUST_NAMES) }).toEqual({ path, found: [] });
  // The manifests that decide what is built: the app's, the vendored workspace's and each vendored crate's, and the lock.
  const manifests = ["src-tauri/Cargo.toml", "vendor/iceroot-sdk/Cargo.toml", ...files("vendor/iceroot-sdk/crates", /^Cargo\.toml$/)];
  expect(manifests.length).toBeGreaterThan(8);
  for (const path of manifests) {
    // No feature table, dependency or cfg declaration names the classical features any more.
    const text = read(path).split("\n").filter(line => !line.trimStart().startsWith("#")).join("\n");
    expect({ path, found: holds(text, MANIFEST_NAMES) }).toEqual({ path, found: [] });
  }
  expect(holds(read("src-tauri/Cargo.lock"), ["iceroot-sdk-legacy", "heartwood-classical"])).toEqual([]);
});

test("the vendored Rust sources hold no classical derivation or signing, no switched-off feature and no test seam", () => {
  // The code is deleted from the tree, not only left unbuilt: no module, command or feature gate for it remains.
  const rust = files("vendor/iceroot-sdk/crates", /\.rs$/);
  expect(rust).toContain("vendor/iceroot-sdk/crates/tauri-plugin-iceroot/src/commands.rs");
  expect(rust.filter(path => /\/(legacy|seams)\.rs$/.test(path))).toEqual([]);
  const names = ["feature = \"legacy\"", "feature = \"fixed-aux\"", "feature = \"test-seams\"", "ProofKey", "proof_key", "ownership_call", "SolarKey", "from_passphrase"];
  for (const path of rust.filter(path => !path.endsWith("_tests.rs") && !path.endsWith("/tests.rs"))) expect({ path, found: holds(read(path), names) }).toEqual({ path, found: [] });
  expect(holds("#[cfg(feature = \"legacy\")] mod legacy; SolarKey::from_passphrase", names)).toEqual(["feature = \"legacy\"", "SolarKey", "from_passphrase"]);
});

/** An import, a dynamic import or a `typeof import` of the SDK package or any of its entries, as text. */
const SDK_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']@iceroot-network\/sdk(?:\/[\w./-]*)?["']/;

test("no source file of the page or of its tests imports the SDK package, and nothing installs it", () => {
  const sources = files("src", /\.(?:ts|tsx)$/).filter(path => path !== "src/classicalGuard.test.ts" && path !== "src/nativeGuard.v4.test.ts");
  expect(sources).toContain("src/App.tsx");
  expect(sources).toContain("src/chainTypes.ts");
  expect(sources).toContain("src/test/replay.ts");
  expect(sources.filter(path => SDK_IMPORT.test(read(path)))).toEqual([]);
  // The control: the rule sees a run-time import, a type import, a subpath, a dynamic import and a type of an import.
  for (const text of ['import { IceRootError } from "@iceroot-network/sdk";', 'import type { Network } from "@iceroot-network/sdk";', 'import { check } from "@iceroot-network/sdk/vote";',
    'const sdk = await import("@iceroot-network/sdk");', 'vi.importActual<typeof import("@iceroot-network/sdk/keystore")>("@iceroot-network/sdk/keystore");']) expect(SDK_IMPORT.test(text), text).toBe(true);
  expect(SDK_IMPORT.test('import type { Network } from "./chainTypes";')).toBe(false);
  // Nothing is installed from vendor/ as a package, and no manifest or lock names the package.
  expect(files("vendor", /\.tgz$/)).toEqual([]);
  const manifest: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = JSON.parse(read("package.json"));
  expect([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {})].filter(name => name.startsWith("@iceroot-network/"))).toEqual([]);
  expect(read("package-lock.json")).not.toContain("@iceroot-network");
  expect(read("vite.config.ts")).not.toContain("@iceroot-network");
});
