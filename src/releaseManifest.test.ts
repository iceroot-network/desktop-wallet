// Desktop only: the release's checksums and manifest (.github/scripts/release-manifest.mjs) and the places the
// release workflow calls it. The script is run as the workflow runs it, in a temporary folder.
import { afterEach, beforeEach, expect, test } from "vitest";

/** The parts of Node's `fs`, `os`, `path`, `child_process` and `crypto` modules used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: string | URL, encoding: "utf8"): string;
  writeFileSync(path: string, data: string | Uint8Array): void;
  mkdtempSync(prefix: string): string;
  mkdirSync(path: string, options?: { recursive: boolean }): void;
  rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
  symlinkSync(target: string, path: string): void;
  readdirSync(path: string): string[];
}
interface NodeChildProcess {
  spawnSync(file: string, args: string[], options: { cwd?: string; encoding: "utf8"; env: Record<string, string | undefined> }): { status: number | null; stdout: string; stderr: string; error?: Error };
}
interface NodeCrypto {
  createHash(algorithm: "sha256"): { update(data: string | Uint8Array): { digest(encoding: "hex"): string } };
}
const fs: NodeFs = await import(/* @vite-ignore */ "node:fs" as string);
const os: { tmpdir(): string } = await import(/* @vite-ignore */ "node:os" as string);
const path: { join(...parts: string[]): string } = await import(/* @vite-ignore */ "node:path" as string);
const childProcess: NodeChildProcess = await import(/* @vite-ignore */ "node:child_process" as string);
const crypto: NodeCrypto = await import(/* @vite-ignore */ "node:crypto" as string);
const nodeProcess: { env: Record<string, string | undefined>; execPath: string } = await import(/* @vite-ignore */ "node:process" as string);

const root = new URL("../", import.meta.url);
const rootPath = decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, "$1");
const SCRIPT = path.join(rootPath, ".github/scripts/release-manifest.mjs");
const read = (file: string) => fs.readFileSync(new URL(file, root), "utf8").split("\r\n").join("\n");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = "ABCD".repeat(10);

let dir = "";
const folders: string[] = [];
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-manifest-")); folders.push(dir); });
afterEach(() => { while (folders.length) fs.rmSync(folders.pop()!, { recursive: true, force: true }); });

const sha256 = (data: string) => crypto.createHash("sha256").update(data).digest("hex");
/** Runs the script; `env` replaces GITHUB_SHA, which the tests give or leave out on purpose. */
function run(args: string[], env: Record<string, string | undefined> = { GITHUB_SHA: COMMIT }) {
  const done = childProcess.spawnSync(nodeProcess.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...nodeProcess.env, GITHUB_SHA: undefined, ...env } });
  return { status: done.status, out: done.stdout, err: done.stderr };
}
/** A folder with these files (name to text), returned with their full paths. */
function folder(files: Record<string, string>, name = "files") {
  const where = path.join(dir, name);
  fs.mkdirSync(where, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(where, file), text);
  return { where, paths: Object.keys(files).map(file => path.join(where, file)) };
}
const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> & { files: { name: string; bytes: number; sha256: string }[] };
const text = (file: string) => fs.readFileSync(file, "utf8");

const LINUX = { "IceRoot Wallet_0.1.0_amd64.deb": "deb bytes", "IceRoot Wallet-0.1.0-1.x86_64.rpm": "rpm bytes", "IceRoot Wallet_0.1.0_amd64.AppImage": "appimage bytes" };

test("write hashes the named files into a sorted SHA256SUMS that sha256sum reads, names with spaces included", () => {
  const { where, paths } = folder(LINUX);
  const done = run(["write", "--platform", "linux", "--out", where, "--fingerprint", FINGERPRINT, ...paths]);
  expect(done.status, done.err).toBe(0);
  const expected = Object.entries(LINUX).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, body]) => `${sha256(body)}  ${name}\n`).join("");
  expect(text(path.join(where, "SHA256SUMS"))).toBe(expected);
  const check = childProcess.spawnSync("sha256sum", ["--check", "SHA256SUMS"], { cwd: where, encoding: "utf8", env: nodeProcess.env });
  // sha256sum is part of every Linux and macOS runner of the workflow; a machine without it skips this one line.
  if (check.error === undefined) expect(check.status, check.stdout + check.stderr).toBe(0);
});

test("the manifest names the product, the version of the app, the commit, the platform, the signer and each file", () => {
  const { where, paths } = folder(LINUX);
  run(["write", "--platform", "linux", "--out", where, "--fingerprint", FINGERPRINT.toLowerCase(), ...paths]);
  const manifest = json(path.join(where, "release-manifest.json"));
  const conf = JSON.parse(read("src-tauri/tauri.conf.json")) as { productName: string; version: string };
  expect(manifest).toMatchObject({ format: 1, product: conf.productName, version: conf.version, commit: COMMIT, platform: "linux", signingIdentity: null, gpgFingerprint: FINGERPRINT });
  expect(manifest.files.map(file => file.name)).toEqual(Object.keys(LINUX).sort());
  for (const file of manifest.files) {
    const body = (LINUX as Record<string, string>)[file.name]!;
    expect(file).toEqual({ name: file.name, bytes: body.length, sha256: sha256(body) });
  }
  // The version is the one the three files agree on (a test of its own keeps them equal).
  expect((JSON.parse(read("package.json")) as { version: string }).version).toBe(conf.version);
});

test("macOS and Windows manifests carry the signer read from the signed file, and no GPG fingerprint", () => {
  for (const platform of ["macos", "windows"]) {
    const { where, paths } = folder({ "IceRoot Wallet.file": "x" }, platform);
    const done = run(["write", "--platform", platform, "--out", where, "--identity", "Developer ID Application: Example (ABC123)", ...paths]);
    expect(done.status, done.err).toBe(0);
    expect(json(path.join(where, "release-manifest.json"))).toMatchObject({ platform, signingIdentity: "Developer ID Application: Example (ABC123)", gpgFingerprint: null });
  }
});

test("write refuses what a release must not list", () => {
  const { where, paths } = folder({ "a.bin": "a", "empty.bin": "" });
  const [a, empty] = paths as [string, string];
  const outside = folder({ "b.bin": "b" }, "elsewhere").paths[0]!;
  fs.symlinkSync(a, path.join(where, "link.bin"));
  const write = (platform: string, files: string[], extra: string[] = []) => run(["write", "--platform", platform, "--out", where, ...extra, ...files]);
  const identity = ["--identity", "Signer"];
  const refusals: [string, ReturnType<typeof run>][] = [
    ["no files", write("windows", [], identity)],
    ["an unknown platform", write("beos", [a], identity)],
    ["a file outside the folder", write("windows", [outside], identity)],
    ["an empty file", write("windows", [empty], identity)],
    ["a link", write("windows", [path.join(where, "link.bin")], identity)],
    ["a file listed twice", write("windows", [a, a], identity)],
    ["a missing file", write("windows", [path.join(where, "missing.bin")], identity)],
    ["a name that is the checksum file", write("windows", [(() => { fs.writeFileSync(path.join(where, "SHA256SUMS"), "x"); return path.join(where, "SHA256SUMS"); })()], identity)],
    ["a Linux release without a fingerprint", write("linux", [a])],
    ["a Linux release with a short fingerprint", write("linux", [a], ["--fingerprint", "ABCD"])],
    ["a Windows release without a signer", write("windows", [a])],
    ["a fingerprint on a Windows release", write("windows", [a], [...identity, "--fingerprint", FINGERPRINT])],
    ["an unknown option", write("windows", [a], [...identity, "--sign", "yes"])],
    ["an option without a value", run(["write", "--platform"])]
  ];
  for (const [what, done] of refusals) expect([what, done.status]).toEqual([what, 1]);
  // Without a commit, from the environment or the command line, nothing is written.
  expect(run(["write", "--platform", "windows", "--out", where, ...identity, a], {}).status).toBe(1);
  expect(run(["write", "--platform", "windows", "--out", where, ...identity, a], { GITHUB_SHA: "main" }).status).toBe(1);
  expect(run(["write", "--platform", "windows", "--out", where, ...identity, "--commit", COMMIT, a], {}).status).toBe(0);
  expect(run(["frobnicate"]).status).toBe(1);
});

/** Writes one platform's folder as the workflow's job leaves it. */
function platformFolder(platform: string, files: Record<string, string>, commit = COMMIT, name = platform) {
  const { where, paths } = folder(files, name);
  const extra = platform === "linux" ? ["--fingerprint", FINGERPRINT] : ["--identity", `${platform} signer`];
  const done = run(["write", "--platform", platform, "--out", where, ...extra, ...paths], { GITHUB_SHA: commit });
  expect(done.status, done.err).toBe(0);
  return where;
}
const THREE = () => [
  platformFolder("macos", { "IceRoot Wallet_0.1.0_universal.dmg": "dmg" }),
  platformFolder("windows", { "IceRoot Wallet_0.1.0_x64-setup.exe": "exe", "IceRoot Wallet_0.1.0_x64_en-US.msi": "msi" }),
  platformFolder("linux", LINUX)
];

test("combine joins the three platforms into one SHA256SUMS and one manifest, checking each file first", () => {
  const out = path.join(dir, "release");
  const done = run(["combine", "--out", out, ...THREE()]);
  expect(done.status, done.err).toBe(0);
  // The six files, copied flat, and the two files written for them.
  expect(fs.readdirSync(out).sort()).toEqual([...Object.keys(LINUX), "IceRoot Wallet_0.1.0_universal.dmg", "IceRoot Wallet_0.1.0_x64-setup.exe", "IceRoot Wallet_0.1.0_x64_en-US.msi", "SHA256SUMS", "release-manifest.json"].sort());
  const sums = text(path.join(out, "SHA256SUMS")).trimEnd().split("\n");
  expect(sums).toHaveLength(6);
  const names = sums.map(line => line.slice(66));
  expect(names).toEqual([...names].sort());
  for (const line of sums) expect(line.slice(0, 64)).toMatch(/^[0-9a-f]{64}$/);
  const manifest = json(path.join(out, "release-manifest.json")) as unknown as { platforms: { platform: string; signingIdentity: string | null; gpgFingerprint: string | null }[]; files: { platform: string }[]; commit: string };
  expect(manifest.commit).toBe(COMMIT);
  expect(manifest.platforms.map(item => item.platform)).toEqual(["linux", "macos", "windows"]);
  expect(manifest.platforms[0]).toMatchObject({ gpgFingerprint: FINGERPRINT, signingIdentity: null });
  expect(manifest.files.map(file => file.platform).sort()).toEqual(["linux", "linux", "linux", "macos", "windows", "windows"]);
  const check = childProcess.spawnSync("sha256sum", ["--check", "SHA256SUMS"], { cwd: out, encoding: "utf8", env: nodeProcess.env });
  if (check.error === undefined) expect(check.status, check.stdout + check.stderr).toBe(0);
});

test("combine refuses a changed file, another commit, a platform twice, a name twice and no folders", () => {
  const [mac, win, linux] = THREE() as [string, string, string];
  const out = path.join(dir, "release");
  const combine = (...folders: string[]) => run(["combine", "--out", out, ...folders]).status;
  expect(combine(mac, win, linux)).toBe(0);
  expect(combine()).toBe(1);
  expect(combine(mac, mac)).toBe(1);
  fs.writeFileSync(path.join(win, "IceRoot Wallet_0.1.0_x64-setup.exe"), "changed after it was hashed");
  expect(combine(mac, win, linux)).toBe(1);
  const other = platformFolder("windows", { "IceRoot Wallet_0.1.0_x64-setup.exe": "exe" }, "f".repeat(40), "windows-other");
  expect(combine(mac, other, linux)).toBe(1);
  // The same file name in two platforms' folders.
  const clash = platformFolder("macos", { "IceRoot Wallet_0.1.0_amd64.deb": "other deb" }, COMMIT, "macos-clash");
  expect(combine(clash, linux)).toBe(1);
});

test("the workflow writes the manifest on each platform, keeps the artifacts for 90 days and checks the Windows checkout and signatures", () => {
  const workflow = read(".github/workflows/production.yml");
  const lines = workflow.split("\n");
  // One manifest step per platform, each with its own platform name.
  for (const platform of ["macos", "windows", "linux"]) expect(lines.filter(line => line.includes(`release-manifest.mjs write --platform ${platform} `))).toHaveLength(1);
  // The three artifacts are the three artifacts folders, held for 90 days, none for 14.
  expect(lines.filter(line => line.trim() === "path: artifacts/")).toHaveLength(3);
  expect(lines.filter(line => line.trim() === "retention-days: 90")).toHaveLength(3);
  expect(workflow).not.toContain("retention-days: 14");
  expect(lines.filter(line => line.includes("retention-days:"))).toHaveLength(3);
  // The Linux manifest is written before the signature, and the file is checked and signed as written.
  const index = (needle: string) => lines.findIndex(line => line.includes(needle));
  expect(index("release-manifest.mjs write --platform linux")).toBeGreaterThan(0);
  expect(index("sha256sum --check SHA256SUMS")).toBeGreaterThan(index("release-manifest.mjs write --platform linux"));
  expect(index("--detach-sign SHA256SUMS")).toBeGreaterThan(index("sha256sum --check SHA256SUMS"));
  // Windows: an LF checkout is required before anything is built, and the app, not only the installers, is signed and time-stamped.
  const windows = workflow.slice(workflow.indexOf("  windows-release:"), workflow.indexOf("  linux-release:"));
  expect(windows.indexOf("Require an LF checkout")).toBeGreaterThan(windows.indexOf("actions/checkout"));
  expect(windows.indexOf("Require an LF checkout")).toBeLessThan(windows.indexOf("npm ci"));
  expect(windows).toContain("git ls-files --eol");
  expect(windows).toContain("src-tauri/target/release/iceroot-wallet.exe");
  expect(windows).toContain("$signature.TimeStamperCertificate");
  // macOS: the hardened runtime is checked beside the signature and the notarization.
  const mac = workflow.slice(workflow.indexOf("  macos-release:"), workflow.indexOf("  windows-release:"));
  expect(mac).toContain("runtime");
  expect(mac).toContain("macos-verification.txt");
  // No step publishes: no release, tag, upload to a host or store.
  expect(workflow).not.toMatch(/gh release|git tag|git push|softprops|upload-release|altool|appstoreconnect/i);
});

test("the checkout is held to LF by .gitattributes, and the Linux desktop entry sets the renderer variable", () => {
  expect(read(".gitattributes")).toContain("* text eol=lf");
  expect(read("scripts/linux/iceroot-wallet.desktop")).toContain("Exec=env WEBKIT_DISABLE_DMABUF_RENDERER=1 {{exec}}");
  const bundle = (JSON.parse(read("src-tauri/tauri.conf.json")) as { bundle: { linux: Record<string, { desktopTemplate: string }> } }).bundle.linux;
  expect(bundle.deb!.desktopTemplate).toBe("../scripts/linux/iceroot-wallet.desktop");
  expect(bundle.rpm!.desktopTemplate).toBe("../scripts/linux/iceroot-wallet.desktop");
});

test("the test counts the verify job demands are the counts of tests in those files", () => {
  const workflow = read(".github/workflows/production.yml");
  const demanded = [...workflow.matchAll(/file=(src\/[A-Za-z0-9.]+\.test\.ts)\n[\s\S]*?"\$report" "\$file" (\d+)/g)].map(match => [match[1]!, Number(match[2])] as const);
  expect(demanded.map(([file]) => file)).toEqual(["src/nativeGuard.v4.test.ts", "src/tauriVersionPairs.test.ts", "src/config.test.ts"]);
  for (const [file, count] of demanded) {
    // Each test is a `test(` call at the start of a line; none of the three files uses test.each or skips one.
    const source = read(file);
    expect(source).not.toMatch(/test\.(each|skip|todo|skipIf|runIf)|describe\.(each|skip)/);
    expect([file, (source.match(/^\s*test\(/gm) ?? []).length]).toEqual([file, count]);
  }
});
