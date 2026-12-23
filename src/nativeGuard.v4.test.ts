// Desktop only: what decides which capabilities the app enables, what they grant and which code
// answers the opener plugin's commands, at build time and around it. The rules are written here
// once; the values they expect are in `native-pins.json` beside this file, one reviewed data file.
// A change to a pinned file updates that file in the same commit. The pins file's own shape is
// checked first; floors keep the deny-lists and pinned files a pins edit may never drop, and
// ceilings and the structural rules below keep the allow-lists, config files and file forms a pins
// edit may never widen, so the data cannot be emptied or widened into a check that passes on
// anything.
//
// Tauri's build script, its `generate_context!` macro and the Tauri CLI read more than
// `tauri.conf.json` and the capability files: the build script and the Cargo manifest and lock,
// every file under `capabilities/`, the `TAURI_CONFIG` variable, the CLI's npm scripts and the
// commands the release workflow runs. The files Tauri and the toolchain read are checked whole
// against their pins; the two lock files and every tracked file under `.github` by the SHA-256 of
// their text, with Windows line endings read as `\n`, the one difference between a Windows
// checkout and the committed text. The tracked tree is checked against the pinned sets of native,
// CI and build-tool files.
//
// Files are read from disk with `node:fs` and the tracked tree is listed with `git ls-files`, so no
// check depends on Vite resolving or transforming what it reads. Vite still loads this file through
// `vite.config.ts`, which is why that file is pinned too and its test settings are held to one form.
// Only index commands run (`ls-files`, `rev-parse`), so the checks also run in a copy whose index
// has no objects behind it.

import { describe, expect, test } from "vitest";

/** The parts of Node's `fs`, `child_process`, `crypto`, `process` and `path` modules used here (the project has no Node types). */
interface NodeFs {
  promises: { readFile(path: URL): Promise<Uint8Array> };
  readFileSync(path: URL): Uint8Array;
  readFileSync(path: URL, encoding: "utf8"): string;
  existsSync(path: URL): boolean;
  readdirSync(path: URL, options: { encoding: "utf8"; recursive: boolean }): string[];
  realpathSync: { native(path: string): string };
  statSync(path: string): { isFile(): boolean };
}
interface NodeChildProcess {
  execFileSync(file: string, args: string[], options: { cwd: URL; encoding: "utf8"; maxBuffer: number; env: Record<string, string | undefined> }): string;
}
interface NodeHash {
  update(data: Uint8Array): NodeHash;
  digest(encoding: "hex"): string;
}
interface NodeCrypto {
  createHash(algorithm: "sha256"): NodeHash;
}
interface NodeProcess {
  env: Record<string, string | undefined>;
  platform: string;
}
interface NodePathFlavour {
  delimiter: string;
  sep: string;
  isAbsolute(path: string): boolean;
}
interface NodePath extends NodePathFlavour {
  posix: NodePathFlavour;
  win32: NodePathFlavour;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
// The reader tests prove that each function returns what is on disk and in the index.
const fsModule: string = "node:fs";
const childProcessModule: string = "node:child_process";
const cryptoModule: string = "node:crypto";
const processModule: string = "node:process";
const pathModule: string = "node:path";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const childProcess: NodeChildProcess = await import(/* @vite-ignore */ childProcessModule);
const crypto: NodeCrypto = await import(/* @vite-ignore */ cryptoModule);
const nodeProcess: NodeProcess = await import(/* @vite-ignore */ processModule);
const nodePath: NodePath = await import(/* @vite-ignore */ pathModule);

/** The repository root, the parent of this file's directory. */
const root = new URL("../", import.meta.url);
const at = (path: string) => new URL(path, root);

/** UTF-8 decoding that throws on a malformed byte and keeps a byte order mark as U+FEFF. */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** Windows line endings as `\n`, and nothing else changed: a lone `\r`, a BOM or trailing space stays. */
const normalise = (text: string) => text.split("\r\n").join("\n");
/** A file of the repository as text: strict UTF-8, with Windows line endings read as `\n`. */
const read = (path: string) => normalise(utf8.decode(fs.readFileSync(at(path))));
/** An installed package's manifest, decoded as Node decodes it: third-party text, not a pinned file. */
const readInstalled = (path: string) => fs.readFileSync(at(path), "utf8").split("\r\n").join("\n");
/** The SHA-256 of text as UTF-8, in lower-case hex. */
const sha256 = (text: string) => crypto.createHash("sha256").update(new TextEncoder().encode(text)).digest("hex");
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/**
 * The entries of a directory, with `/` between path segments, sorted, without the `.DS_Store` files
 * macOS adds (no extension, so Tauri never parses one as a capability).
 */
const list = (path: string, recursive: boolean) =>
  fs
    .readdirSync(at(path), { encoding: "utf8", recursive })
    .map(entry => entry.split("\\").join("/"))
    .filter(entry => entry.split("/").pop() !== ".DS_Store")
    .sort();

/** A `node_modules/.bin` folder, with `/` or `\` between segments and any trailing separators. */
const PACKAGE_BIN_DIR = /(^|[\\/])node_modules[\\/]\.bin[\\/]*$/i;
/**
 * The environment for the git call. npm and npx put the `node_modules/.bin` folder of the package and
 * of every folder above it before the inherited PATH (@npmcli/run-script lib/set-path.js), and npm
 * links each package's bin there. Each PATH key keeps only its absolute entries outside those folders:
 * an empty or relative entry can name a folder relative to the working directory, this repository's
 * root. npm's global bin folder, which npx can put first for a command found only there (libnpmexec
 * lib/index.js), is kept, as is every other absolute entry. Every key that is not PATH, in any letter
 * case, is kept as it is.
 */
function gitEnv(env: Record<string, string | undefined>, delimiter: string, isAbsolute: (path: string) => boolean): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      /^path$/i.test(key) && typeof value === "string"
        ? value
            .split(delimiter)
            .filter(entry => entry !== "" && isAbsolute(entry) && !PACKAGE_BIN_DIR.test(entry))
            .join(delimiter)
        : value
    ])
  );
}

/** The names Node takes a bare `git` under from a folder: `git.com`, then `git.exe`, on Windows; `git` elsewhere. */
const gitNames = (platform: string): string[] => (platform === "win32" ? ["git.com", "git.exe"] : ["git"]);
/** A path with `/` between segments and no trailing `/`, in lower case on Windows and macOS, whose default file systems compare names without case. */
const comparable = (path: string, platform: string) => {
  const slashed = path.split("\\").join("/").replace(/\/+$/, "");
  return platform === "win32" || platform === "darwin" ? slashed.toLowerCase() : slashed;
};
/** The real path of an existing regular file (links, `.` and `..` resolved, the drive named), or undefined. */
const realFile = (path: string) => {
  try {
    const found = fs.realpathSync.native(path);
    return fs.statSync(found).isFile() ? found : undefined;
  } catch {
    return undefined;
  }
};
/**
 * The git that lists the index, as the real path of a regular file: the first of `gitNames` that `real`
 * finds in an entry of the environment's PATH, in PATH order. On Windows, Node looks a bare name up in
 * the working directory before PATH unless the process that starts it sets the variable
 * NoDefaultCurrentDirectoryInExePath, and the git call's working directory is this repository's root;
 * a file path is run as given. A relative entry, a git whose real path lies inside `top`, this
 * repository's real path, and a PATH without git each fail the whole file at load.
 */
function gitFile(env: Record<string, string | undefined>, platform: string, delimiter: string, sep: string, isAbsolute: (path: string) => boolean, real: (path: string) => string | undefined, top: string): string {
  const key = Object.keys(env).find(name => (platform === "win32" ? /^path$/i : /^PATH$/).test(name));
  for (const entry of (key === undefined ? "" : (env[key] ?? "")).split(delimiter)) {
    if (entry === "") continue;
    if (!isAbsolute(entry)) throw new Error(`a relative PATH entry: ${entry}`);
    for (const name of gitNames(platform)) {
      const file = real(`${entry.replace(/[\\/]+$/, "")}${sep}${name}`);
      if (file === undefined) continue;
      if (`${comparable(file, platform)}/`.startsWith(`${comparable(top, platform)}/`)) throw new Error(`git inside the repository: ${file}`);
      return file;
    }
  }
  throw new Error("no git in an absolute PATH entry outside node_modules/.bin");
}

/** This repository's root as a file path, with `/` between segments, and its real path. */
const rootPath = decodeURIComponent(root.pathname).replace(/^\/(?=[A-Za-z]:)/, "").replace(/\/$/, "");
const rootReal = fs.realpathSync.native(rootPath);
const gitEnvironment = gitEnv(nodeProcess.env, nodePath.delimiter, nodePath.isAbsolute);
const gitProgram = gitFile(gitEnvironment, nodeProcess.platform, nodePath.delimiter, nodePath.sep, nodePath.isAbsolute, realFile, rootReal);
const git = (...args: string[]) =>
  childProcess.execFileSync(gitProgram, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, env: gitEnvironment });

/** Every tracked path with its mode and stage, from the index (`git ls-files --stage -z`). */
const tracked = git("ls-files", "--stage", "-z")
  .split("\0")
  .filter(line => line !== "")
  .map(line => {
    const tab = line.indexOf("\t");
    const [mode, , stage] = line.slice(0, tab).split(" ");
    return { mode, stage, path: line.slice(tab + 1) };
  });
const trackedPaths = tracked.map(entry => entry.path);
/** The vendored SDK tree (see `VENDORED_DEPENDENCIES`): the plugin and the crates it builds on. */
const VENDORED_ROOT = "vendor/iceroot-sdk";

// ---------------------------------------------------------------------------------------------
// The pins file

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
interface Pins {
  format: number;
  /** Files pinned as their lines; the last line is "" when the file ends with a line break. */
  text: Record<string, string[]>;
  /** JSON files pinned as their parsed value. */
  json: Record<string, { [key: string]: Json }>;
  /** `src-tauri/capabilities/<name>`, pinned as the parsed value without its top-level `description`. */
  capabilities: Record<string, { [key: string]: Json }>;
  /** Files pinned as the SHA-256 of their text. */
  sha256: Record<string, string>;
  rust: {
    appSources: string[];
    testOnlySources: string[];
    run: string[];
    crateRoots: string[];
    pluginLiterals: string[];
    allowedMacros: string[];
    allowedAttributes: string[];
    allowedCfg: string[];
    allowedDerives: string[];
    forbiddenNames: string[];
    forbiddenCodeNames: string[];
    forbiddenText: string[];
    acceptedFindings: Record<string, string[]>;
  };
  cargoLock: {
    header: string[];
    app: { name: string; version: string; dependencies: string[] };
    watchedPrefixes: string[];
    watchedNames: string[];
    watched: string[];
    /** The crates of the vendored SDK tree, which the lock lists without a source: name, version and their dependencies. */
    local: { name: string; version: string; dependencies: string[] }[];
  };
  npmLock: {
    topKeys: string[];
    fileSources: Record<string, string>;
    installScripts: string[];
    bins: Record<string, string>;
  };
  workflow: {
    tauriLines: string[];
    signingLines: string[];
    forbiddenWords: string[];
    configFlags: number;
    actions: string[];
    githubEnvLines: string[];
    envNames: string[];
  };
  tree: {
    srcTauri: string[];
    github: string[];
    cargoFiles: string[];
    toolchainFiles: string[];
    tauriConfigs: string[];
    viteConfigs: string[];
    tsConfigs: string[];
    checkoutConfigs: string[];
    postcssConfigs: string[];
    srcTauriListing: string[];
  };
  /** The vendored SDK tree (`VENDORED_ROOT`): its file count and the digest of its files, see `vendoredTree`. */
  vendored: { root: string; files: number; digest: string };
}

const pinsPath = "src/native-pins.json";
const pinsText = read(pinsPath);
// At load this module imports node:fs, node:child_process, node:crypto, node:process and node:path,
// takes the real paths of this repository's root and of the git it finds in the PATH entries the git
// call keeps, lists the index with `git ls-files --stage -z`, and reads and parses the pins file;
// nothing else is read before the tests run. No such git, a relative PATH entry, a git inside this
// repository, a failing index listing, a missing pins file, a malformed UTF-8 byte, a byte order mark
// or text that is not JSON fails the whole file at load; a well-formed file that is not canonical or
// not of the expected shape fails the shape test by name, and one that drops a floor entry or passes a
// ceiling fails the floor and ceiling test.
const pins: Pins = JSON.parse(pinsText);

/** What a value of the pins file must be. */
type Spec =
  | { literal: number }
  | { integer: true }
  | { string: (value: string) => boolean }
  | { object: true }
  | { array: Spec; nonEmpty?: boolean; set?: boolean }
  | { record: (key: string) => boolean; of: Spec }
  | { fields: Record<string, Spec> };

const isLine = (value: string) => !/[\r\n]/.test(value);
const isText = (value: string) => value !== "" && isLine(value);
const isName = (value: string) => /^[A-Za-z_]\w*$/.test(value);
/** A relative path with `/` between segments, none of them empty, `.` or `..`. */
const isPath = (value: string) => /^[\w@.+-]+(\/[\w@.+-]+)*$/.test(value) && !value.split("/").some(segment => segment === "." || segment === "..");
const isSha256 = (value: string) => /^[0-9a-f]{64}$/.test(value) && value !== EMPTY_SHA256;
const isRegex = (value: string) => {
  try {
    return new RegExp(value).source === value && value !== "";
  } catch {
    return false;
  }
};
const isCapabilityFile = (value: string) => /^[a-z0-9-]+\.json$/.test(value);
const isLocation = (value: string) => /^node_modules\/(@[\w.-]+\/)?[\w.-]+$/.test(value);
/** An integration test, which cargo builds only for `cargo test` and never into the app. */
const isTestOnlySource = (value: string) => /^src-tauri\/tests\/\w+\.rs$/.test(value);

const lines: Spec = { array: { string: isLine }, nonEmpty: true };
const set = (string: (value: string) => boolean, nonEmpty: boolean): Spec => ({ array: { string }, set: true, nonEmpty });
const pinsShape: Spec = {
  fields: {
    format: { literal: 1 },
    text: { record: isPath, of: lines },
    json: { record: isPath, of: { object: true } },
    capabilities: { record: isCapabilityFile, of: { object: true } },
    sha256: { record: isPath, of: { string: isSha256 } },
    rust: {
      fields: {
        appSources: set(isPath, true),
        testOnlySources: set(isTestOnlySource, false),
        run: lines,
        crateRoots: set(isName, true),
        pluginLiterals: set(isText, true),
        allowedMacros: set(isName, true),
        allowedAttributes: set(isText, true),
        allowedCfg: set(isText, true),
        allowedDerives: set(isName, true),
        forbiddenNames: set(isName, true),
        forbiddenCodeNames: set(isName, true),
        forbiddenText: set(isRegex, true),
        acceptedFindings: { record: isPath, of: set(isText, true) }
      }
    },
    cargoLock: {
      fields: {
        header: lines,
        app: { fields: { name: { string: isText }, version: { string: isText }, dependencies: set(isText, true) } },
        watchedPrefixes: set(isText, true),
        watchedNames: set(isText, true),
        watched: set(isText, true),
        local: { array: { fields: { name: { string: isText }, version: { string: isText }, dependencies: set(isText, false) } }, nonEmpty: true }
      }
    },
    npmLock: {
      fields: {
        topKeys: { array: { string: isText }, nonEmpty: true },
        fileSources: { record: isLocation, of: { string: value => isText(value) && value.startsWith("file:") } },
        installScripts: set(isLocation, false),
        bins: { record: isName, of: { string: isLocation } }
      }
    },
    workflow: {
      fields: {
        tauriLines: { array: { string: isText }, nonEmpty: true },
        signingLines: { array: { string: isText } },
        forbiddenWords: set(isText, true),
        configFlags: { integer: true },
        actions: set(isText, true),
        githubEnvLines: { array: { string: isText } },
        envNames: set(isName, false)
      }
    },
    tree: {
      fields: {
        srcTauri: set(isPath, true),
        github: set(isPath, true),
        cargoFiles: set(isPath, true),
        toolchainFiles: set(isPath, false),
        tauriConfigs: set(isPath, true),
        viteConfigs: set(isPath, true),
        tsConfigs: set(isPath, true),
        checkoutConfigs: set(isPath, false),
        postcssConfigs: set(isPath, false),
        srcTauriListing: set(isText, true)
      }
    },
    vendored: { fields: { root: { string: isPath }, files: { integer: true }, digest: { string: isSha256 } } }
  }
};

/** Where `value` differs from `spec`, as findings; empty when it matches. */
function shapeProblems(value: unknown, spec: Spec, where: string): string[] {
  if ("literal" in spec) return value === spec.literal ? [] : [`${where}: not ${spec.literal}`];
  if ("integer" in spec) return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? [] : [`${where}: not a count`];
  if ("string" in spec) return typeof value === "string" && spec.string(value) ? [] : [`${where}: not a valid string`];
  if ("array" in spec) {
    if (!Array.isArray(value)) return [`${where}: not a list`];
    const found = value.flatMap((item, index) => shapeProblems(item, spec.array, `${where}[${index}]`));
    if (spec.nonEmpty && value.length === 0) found.push(`${where}: empty`);
    if (spec.set && value.some((item, index) => index > 0 && !(String(value[index - 1]) < String(item)))) found.push(`${where}: not sorted or not unique`);
    return found;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [`${where}: not an object`];
  if ("object" in spec) return [];
  const entries = Object.entries(value);
  if ("record" in spec) {
    const found = entries.flatMap(([key, item]) => [...(spec.record(key) ? [] : [`${where}: key ${JSON.stringify(key)}`]), ...shapeProblems(item, spec.of, `${where}.${key}`)]);
    if (entries.some(([key], index) => index > 0 && !(entries[index - 1][0] < key))) found.push(`${where}: keys not sorted`);
    return found;
  }
  const keys = Object.keys(spec.fields);
  const found = entries.map(([key]) => key).join(" ") === keys.join(" ") ? [] : [`${where}: keys ${entries.map(([key]) => key).join(" ")}`];
  for (const key of keys) if (key in value) found.push(...shapeProblems(entries.find(([name]) => name === key)?.[1], spec.fields[key], `${where}.${key}`));
  return found;
}

/** A JSON object, as opposed to an array, null or a scalar. */
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
/** A value with the keys of every object sorted, so two values compare by content alone. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(canonical) : isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const sameValue = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
/** The keys of `value` outside `allowed`, as findings; one finding when `value` is not an object. */
const keysWithin = (value: unknown, allowed: readonly string[], where: string): string[] =>
  isRecord(value) ? Object.keys(value).filter(key => !allowed.includes(key)).map(key => `${where}: key ${key}`) : [`${where}: not an object`];

/** The value at `path` inside `value`, or undefined. */
const member = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((at, key) => (isRecord(at) ? Object.entries(at).find(([name]) => name === key)?.[1] : undefined), value);
const keysAt = (value: unknown, ...path: string[]): string[] => {
  const at = member(value, ...path);
  return isRecord(at) ? Object.keys(at) : [];
};
const listAt = (value: unknown, ...path: string[]): string[] => {
  const at = member(value, ...path);
  return Array.isArray(at) ? at.filter((item): item is string => typeof item === "string") : [];
};

/** Printable ASCII, the only characters of a file pinned as its lines. */
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
/** Pin the entire build script independently of the JSON pins. */
const BUILD_RS = ["fn main() {", "    tauri_build::build()", "}", ""];
/** The app's Rust sources: the build script, the library and the binary that calls its run(). */
const APP_SOURCES = ["src-tauri/build.rs", "src-tauri/src/lib.rs", "src-tauri/src/main.rs"];
/** The one finding a source may carry: main.rs clearing a variable before the runtime reads it. */
const ACCEPTABLE_FINDINGS = { "src-tauri/src/main.rs": ["code: remove_var", "text: remove_var"] };
/** Where the SDK package once was installed from; no `file:` dependency is installed from anywhere now, and the guard names the place only to refuse it. */
const SDK_LOCATION = "node_modules/@iceroot-network/sdk";
/** The bins the build runs, each from its one package: the Tauri CLI, the compiler and the bundler and test runner. */
const PINNED_BINS: Record<string, string> = { tauri: "node_modules/@tauri-apps/cli", tsc: "node_modules/typescript", vite: "node_modules/vite", vitest: "node_modules/vitest" };
/**
 * One Cargo package, one Tauri configuration, one Vite configuration and one tsconfig: a Cargo
 * workspace, a platform Tauri file merged over tauri.conf.json, a `vitest.config.*` that Vitest
 * prefers to vite.config.ts, or a second tsconfig changes what builds or which tests run. No PostCSS
 * file, no toolchain file, and no Cargo config but one: `.cargo/config.toml` at the repository root,
 * pinned by its digest (`CARGO_CONFIG_SHA256`). It forces the portable Keccak code on aarch64, without
 * which every signature fails on Apple Silicon and arm64 Linux. Any other `.cargo` file, any other
 * content, and a config anywhere else is refused.
 */
const CARGO_CONFIG = ".cargo/config.toml";
/** The SHA-256 of the one Cargo config the tree may hold, as its LF text; held here so a pins edit cannot change it. */
const CARGO_CONFIG_SHA256 = "cc30dbaf44f565a7cbcec6309cdfd54a274f8eca0150f20333d6f572e450eeff";
/** Tracked paths with a segment that is a `.cargo` directory or a Rust toolchain file, in any letter case. */
const toolchainPaths = (paths: readonly string[]) => paths.filter(path => path.split("/").some(segment => /^(\.cargo|rust-toolchain(\.toml)?)$/i.test(segment)));
const TREE_SETS: Record<string, string[]> = {
  cargoFiles: ["src-tauri/Cargo.lock", "src-tauri/Cargo.toml"],
  toolchainFiles: [CARGO_CONFIG],
  tauriConfigs: ["src-tauri/tauri.conf.json"],
  viteConfigs: ["vite.config.ts"],
  tsConfigs: ["tsconfig.json"],
  postcssConfigs: []
};

/**
 * What the pins file can never drop: the files the first version pins, and the names, patterns and
 * plugin names the Rust sources may not contain. A pins change can add to these, never take away.
 */
const floor = {
  text: ["src-tauri/Cargo.toml", "src-tauri/build.rs", "src-tauri/src/main.rs", "tsconfig.json", "vite.config.ts"],
  json: ["package.json", "src-tauri/tauri.conf.json"],
  sha256: [".cargo/config.toml", ".github/workflows/cla.yml", ".github/workflows/linux-upgrade.yml", ".github/workflows/production.yml", "package-lock.json", "src-tauri/Cargo.lock"],
  /**
   * Names that reach the generated context, the runtime authority, the plugin store, a local protocol,
   * a process, or compile-time text and code; each is checked in the source text (comments and
   * literals included) and in the code.
   * - `add_capability`, `runtime_authority`, `runtime_authority_mut`, `__allow_command`,
   *   `RuntimeAuthority`, `resolve_access`, `config_mut`, `set_assets`, `mock_context`, `mock_builder`:
   *   the context's and the authority's public and hidden methods (tauri-2.12.4 src/lib.rs,
   *   src/ipc/authority.rs). `config_mut` can move `frontendDist`, which `get_app_url` reads at run
   *   time (src/manager/mod.rs:345-359).
   * - `tauri_build_context`: includes a context written by the build script (tauri-2.12.4
   *   src/lib.rs:308-312).
   * - `TauriPlugin`, `plugin_boxed`, `remove_plugin`: a plugin registered under a taken name replaces
   *   the first one (tauri-2.12.4 src/plugin.rs:881-887) and receives every call the ACL allows for it.
   * - `manager`, `manager_owned`, `runtime`: three methods of the sealed `ManagerBase` trait, the
   *   supertrait of `Manager`, `Listener` and `Emitter` (tauri-2.12.4 src/lib.rs:1087-1091). The first
   *   two return the app manager, whose public fields and methods reach the plugin store, the invoke
   *   handler and the webview tables (src/manager/mod.rs:184-222, :458-479, src/manager/webview.rs:70-91).
   * - `register_uri_scheme_protocol`, `register_asynchronous_uri_scheme_protocol`, `invoke_system`: a
   *   registered scheme counts as local (src/webview/mod.rs:1978-2001) and receives the capabilities.
   * - `webbrowser`, `unsafe`, `transmute`, `link_section`, `no_mangle`, `export_name`, `extern`,
   *   `set_var`, `remove_var`: URLs or programs opened outside the opener's scope, code that runs
   *   before `main` or reaches private fields, and environment set for the webview runtime.
   * - `concat`, `stringify`, `include_str`, `include_bytes`, `option_env`, `macro_rules`,
   *   `global_asm`, `naked_asm`: names and code put together at compile time.
   */
  forbiddenNames: [
    "add_capability", "runtime_authority", "runtime_authority_mut", "__allow_command", "RuntimeAuthority", "resolve_access",
    "config_mut", "set_assets", "mock_context", "mock_builder", "tauri_build_context", "TauriPlugin", "plugin_boxed",
    "remove_plugin", "register_uri_scheme_protocol", "register_asynchronous_uri_scheme_protocol", "invoke_system",
    "webbrowser", "unsafe", "transmute", "link_section", "no_mangle", "export_name", "extern", "set_var", "remove_var",
    "concat", "stringify", "include_str", "include_bytes", "option_env", "macro_rules", "global_asm", "naked_asm",
    "manager", "manager_owned", "runtime"
  ],
  /** Common words checked in the code only, where they can only be names: `tauri::Context`, the `Plugin` trait, `std::process`. */
  forbiddenCodeNames: ["Context", "Plugin", "Command", "process", "include", "asm"],
  /** The same in the source text, where a comment may use the plain word. */
  forbiddenText: [/\bstd\s*::\s*process\b/, /\bCommand\s*::\s*new\b/, /\btauri\s*::\s*Context\b/, /\bContext\s*::\s*new\b/, /\binclude\s*!/, /\bopen\s*::/, /ShellExecute|CreateProcess|WinExec/].map(pattern => pattern.source),
  /** A plugin is named by a string literal (`tauri::plugin::Builder::new`); the app writes none of these. */
  pluginLiterals: ["http", "opener"],
  /** Each crate root adds a check that the name is only ever a path's first segment. */
  crateRoots: ["tauri", "tauri_build", "tauri_plugin_http", "tauri_plugin_opener"],
  /** The crates that build the ACL and the context, run the plugins and parse the capability glob and the `TAURI_CONFIG` merge patch. */
  watchedPrefixes: ["tauri"],
  watchedNames: ["glob", "json-patch"],
  bins: PINNED_BINS,
  /**
   * Words the release workflow never holds, in any letter case: variables that change what the Tauri
   * CLI, cargo, rustc or npm build (`TAURI_*`, `CARGO_*`, `RUSTFLAGS`, `RUSTC*`, `RUSTUP_*`, `DEP_*`,
   * `NODE_OPTIONS`, `npm_config_*`), `GITHUB_PATH`, the CLI's cargo flags, and cargo commands that
   * build without the CLI.
   */
  forbiddenWords: [
    "tauri_", "cargo_", "rustflags", "rustc", "rustup_", "dep_", "remove_unused_commands", "node_options", "npm_config_",
    "github_path", "--cfg", "--features", "cargo build", "cargo rustc", "cargo run"
  ]
};

/**
 * What the pins file can never widen: the allow-lists the Rust checks, the npm lock checks and the
 * workflow checks read, and the sets of build files the tree may hold.
 */
const ceiling = {
  allowedMacros: [
    "assert", "assert_eq", "assert_ne", "debug_assert", "debug_assert_eq", "debug_assert_ne", "eprint", "eprintln", "format",
    "generate_context", "generate_handler", "json", "matches", "panic", "print", "println", "todo", "unimplemented",
    "unreachable", "vec", "write", "writeln"
  ],
  allowedAttributes: ["allow", "cfg", "cfg_attr", "derive", "expect", "must_use", "serde", "tauri::command", "test"],
  allowedCfg: [
    '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]',
    "#[cfg(not(unix))]",
    '#[cfg(target_os = "linux")]',
    '#[cfg(target_os = "macos")]',
    '#[cfg(target_os = "windows")]',
    '#[cfg(any(target_os = "macos", target_os = "windows"))]',
    "#[cfg(test)]",
    "#[cfg(unix)]",
    "#[cfg_attr(mobile, tauri::mobile_entry_point)]"
  ],
  allowedDerives: ["Clone", "Copy", "Debug", "Default", "Deserialize", "Eq", "Hash", "Ord", "PartialEq", "PartialOrd", "Serialize"],
  npmTopKeys: ["name", "version", "lockfileVersion", "requires", "packages"],
  /** arborist runs the install scripts of the packages the lock flags (@npmcli/arborist lib/arborist/rebuild.js). */
  installScripts: ["node_modules/fsevents"],
  /** The names an `env:` block of the release workflow may set: signing and notarization values. */
  envNames: [
    "APPLE_API_ISSUER", "APPLE_API_KEY", "APPLE_API_PRIVATE_KEY", "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD",
    "APPLE_SIGNING_IDENTITY", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SIGNING_ACCOUNT", "AZURE_SIGNING_ENDPOINT",
    "AZURE_SIGNING_PROFILE", "AZURE_TENANT_ID", "GH_TOKEN", "LINUX_SIGNING_FINGERPRINT", "LINUX_SIGNING_KEY",
    "LINUX_SIGNING_PASSPHRASE", "SIGNING_REQUIREMENTS"
  ],
  /** The one write to the job environment: the notarization key's path. */
  githubEnvLines: ['echo "APPLE_API_KEY_PATH=$RUNNER_TEMP/AuthKey.p8" >> "$GITHUB_ENV"'],
  srcTauriListing: ["Cargo.lock", "Cargo.toml", "build.rs", "capabilities", "icons", "src", "tauri.conf.json", "tests"],
  treeSets: TREE_SETS,
  /** A root `.gitattributes`, held to line-ending attributes; no `.npmrc` or `.gitmodules`. */
  checkoutConfigs: [".gitattributes"],
  /**
   * Tracked files under src-tauri: the manifest and lock, the build script, the configuration, the two
   * sources, capability files and integration tests. No `permissions/` (the app's own permission
   * files), `examples/`, `benches/` or `src/bin/`, each of which cargo or tauri-build reads.
   */
  srcTauriPath: /^src-tauri\/(Cargo\.lock|Cargo\.toml|build\.rs|tauri\.conf\.json|src\/(lib|main)\.rs|capabilities\/[a-z0-9-]+\.json|tests\/\w+\.rs)$/,
  /** Tracked files under .github: the CLA, production and Linux upgrade workflows and the release scripts. */
  githubPath: /^\.github\/(workflows\/(production|linux-upgrade|cla)\.yml|scripts\/[A-Za-z0-9._-]+)$/
};

/** What the pins file lacks of the floor, as findings; empty when it keeps all of it. */
function floorProblems(value: unknown): string[] {
  const lacks = (where: string, have: string[], need: string[]) => need.filter(item => !have.includes(item)).map(item => `${where} lacks ${item}`);
  const sources = member(value, "npmLock", "fileSources");
  return [
    ...lacks("text", keysAt(value, "text"), floor.text),
    ...lacks("json", keysAt(value, "json"), floor.json),
    ...lacks("sha256", keysAt(value, "sha256"), floor.sha256),
    ...lacks("rust.forbiddenNames", listAt(value, "rust", "forbiddenNames"), floor.forbiddenNames),
    ...lacks("rust.forbiddenCodeNames", listAt(value, "rust", "forbiddenCodeNames"), floor.forbiddenCodeNames),
    ...lacks("rust.forbiddenText", listAt(value, "rust", "forbiddenText"), floor.forbiddenText),
    ...lacks("rust.pluginLiterals", listAt(value, "rust", "pluginLiterals"), floor.pluginLiterals),
    ...lacks("rust.crateRoots", listAt(value, "rust", "crateRoots"), floor.crateRoots),
    ...lacks("cargoLock.watchedPrefixes", listAt(value, "cargoLock", "watchedPrefixes"), floor.watchedPrefixes),
    ...lacks("cargoLock.watchedNames", listAt(value, "cargoLock", "watchedNames"), floor.watchedNames),
    ...lacks("workflow.forbiddenWords", listAt(value, "workflow", "forbiddenWords"), floor.forbiddenWords),
    ...Object.entries(floor.bins).filter(([bin, location]) => member(value, "npmLock", "bins", bin) !== location).map(([bin, location]) => `npmLock.bins lacks ${bin} from ${location}`),
    ...(isRecord(sources) && Object.keys(sources).length === 0 ? [] : ["npmLock.fileSources is not empty: no file: dependency"])
  ];
}

/** What the pins file adds beyond the ceilings, as findings; empty when it stays within all of them. */
function ceilingProblems(value: unknown): string[] {
  const beyond = (where: string, have: string[], allowed: readonly string[]) => have.filter(item => !allowed.includes(item)).map(item => `${where} adds ${item}`);
  const found: string[] = [];
  if (!sameValue(member(value, "text", "src-tauri/build.rs"), BUILD_RS)) found.push("text.src-tauri/build.rs is not the build script held here");
  if (!sameValue(member(value, "rust", "appSources"), APP_SOURCES)) found.push("rust.appSources is not the three app sources");
  if (member(value, "vendored", "root") !== VENDORED_ROOT) found.push(`vendored.root is not ${VENDORED_ROOT}`);
  found.push(...beyond("rust.allowedMacros", listAt(value, "rust", "allowedMacros"), ceiling.allowedMacros));
  found.push(...beyond("rust.allowedAttributes", listAt(value, "rust", "allowedAttributes"), ceiling.allowedAttributes));
  found.push(...beyond("rust.allowedCfg", listAt(value, "rust", "allowedCfg"), ceiling.allowedCfg));
  found.push(...beyond("rust.allowedDerives", listAt(value, "rust", "allowedDerives"), ceiling.allowedDerives));
  const accepted = member(value, "rust", "acceptedFindings");
  if (!(sameValue(accepted, {}) || sameValue(accepted, ACCEPTABLE_FINDINGS))) found.push("rust.acceptedFindings is neither empty nor the main.rs remove_var pair");
  if (!sameValue(member(value, "npmLock", "topKeys"), ceiling.npmTopKeys)) found.push("npmLock.topKeys");
  found.push(...beyond("npmLock.installScripts", listAt(value, "npmLock", "installScripts"), ceiling.installScripts));
  const configFlags = member(value, "workflow", "configFlags");
  if (typeof configFlags !== "number" || configFlags > 1) found.push("workflow.configFlags is more than one");
  found.push(...beyond("workflow.envNames", listAt(value, "workflow", "envNames"), ceiling.envNames));
  found.push(...beyond("workflow.githubEnvLines", listAt(value, "workflow", "githubEnvLines"), ceiling.githubEnvLines));
  found.push(...listAt(value, "tree", "srcTauri").filter(path => !ceiling.srcTauriPath.test(path)).map(path => `tree.srcTauri adds ${path}`));
  found.push(...listAt(value, "tree", "github").filter(path => !ceiling.githubPath.test(path)).map(path => `tree.github adds ${path}`));
  for (const [key, allowed] of Object.entries(ceiling.treeSets)) if (!sameValue(member(value, "tree", key), allowed)) found.push(`tree.${key} is not ${JSON.stringify(allowed)}`);
  if (member(value, "sha256", CARGO_CONFIG) !== CARGO_CONFIG_SHA256) found.push(`sha256.${CARGO_CONFIG} is not the digest held here`);
  found.push(...beyond("tree.checkoutConfigs", listAt(value, "tree", "checkoutConfigs"), ceiling.checkoutConfigs));
  found.push(...beyond("tree.srcTauriListing", listAt(value, "tree", "srcTauriListing"), ceiling.srcTauriListing));
  const text = member(value, "text");
  for (const [path, pinned] of Object.entries(isRecord(text) ? text : {})) {
    if (!Array.isArray(pinned) || pinned.some(line => typeof line !== "string" || !PRINTABLE_ASCII.test(line))) found.push(`text.${path} is not printable ASCII`);
  }
  return found;
}

/** The tracked paths outside the vendored SDK tree: the files the checks of the native build read as the app's own. */
const ownPaths = trackedPaths.filter(path => !path.startsWith(`${VENDORED_ROOT}/`));
/** The SHA-256 of a vendored file: a text file with Windows line endings read as `\n` (a Windows checkout), any other file as its bytes. */
function contentDigest(bytes: Uint8Array): string {
  let content = bytes;
  try {
    content = new TextEncoder().encode(normalise(utf8.decode(bytes)));
  } catch {
    // Not UTF-8: read as it is.
  }
  return crypto.createHash("sha256").update(content).digest("hex");
}
/**
 * The vendored SDK tree as the pins file holds it: how many tracked files lie under `VENDORED_ROOT`, and the
 * SHA-256 of the sorted lines `path digest`, one per file. Any edit to any file of it, an added or a removed
 * file, moves the digest, so a change of that code is a reviewed change of the pins file.
 */
async function vendoredTree(paths: readonly string[], readBytes: (path: string) => Promise<Uint8Array>) {
  const files = paths.filter(path => path.startsWith(`${VENDORED_ROOT}/`)).sort();
  // Bound simultaneous reads on a fresh checkout. Promise.all preserves the sorted order.
  const lines: string[] = [];
  const batchSize = 8;
  for (let start = 0; start < files.length; start += batchSize) {
    const batch = files.slice(start, start + batchSize);
    lines.push(...await Promise.all(batch.map(async path => `${path} ${contentDigest(await readBytes(path))}\n`)));
  }
  return { root: VENDORED_ROOT, files: files.length, digest: sha256(lines.join("")) };
}

/** Every path the pins file pins whole, by lines, value or digest. */
const pinnedPaths = () => [...Object.keys(pins.text), ...Object.keys(pins.json), ...Object.keys(pins.sha256)];

// ---------------------------------------------------------------------------------------------
// Rust sources

const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0" };

/**
 * The length of the first line removed from a source before lexRust reads it, or 0 when none is. The Rust
 * reference removes a leading byte order mark (input.byte-order-mark), then a first line that starts with `#!`, through
 * its LF or to the end of a text with none, unless the next token past whitespace and comments is `[`, which keeps an
 * inner attribute such as `#![cfg_attr(...)]` (input.shebang). Only ASCII whitespace and comments that are not doc
 * comments (comments.normal.tokenization) are passed over here, nested block comments included; a doc comment is a doc
 * attribute (comments.doc.syntax) and ends the search. So a first line kept here is a first line rustc keeps.
 */
function shebangLength(text: string): number {
  const start = text.startsWith("\uFEFF") ? 1 : 0;
  if (!text.startsWith("#!", start)) return 0;
  let k = start + 2;
  for (;;) {
    const next = text.slice(k, k + 4);
    if (/^[\t\n\v\f\r ]/.test(next)) k++;
    else if (next.startsWith("//") && (!next.startsWith("///") || next.startsWith("////")) && !next.startsWith("//!")) {
      const end = text.indexOf("\n", k);
      k = end < 0 ? text.length : end;
    } else if (next === "/**/" || (next.startsWith("/*") && (!next.startsWith("/**") || next.startsWith("/***")) && !next.startsWith("/*!"))) {
      let depth = 0;
      do {
        if (text.startsWith("/*", k)) {
          depth++;
          k += 2;
        } else if (text.startsWith("*/", k)) {
          depth--;
          k += 2;
        } else k++;
      } while (depth > 0 && k < text.length);
      if (depth > 0) break;
    } else break;
  }
  if (text[k] === "[") return 0;
  const end = text.indexOf("\n", start);
  return end < 0 ? text.length : end + 1;
}

/**
 * Each app source whose first line shebangLength removes, as a finding: lexRust does not read that line. That is every
 * first line rustc removes, and also one where U+0085, U+200E, U+200F, U+2028 or U+2029 stands between `#!` and a `[`,
 * which rustc keeps (shebangLength passes over ASCII whitespace only).
 */
function firstLineFindings(sources: Record<string, string>): string[] {
  return Object.entries(sources)
    .filter(([, text]) => shebangLength(text) > 0)
    .map(([path]) => `first line: ${path} starts with #! and is not an inner attribute`);
}

/**
 * The kinds of construct in one source that lexRust may read differently from rustc, each named once. The walk keeps
 * lexRust's own comment and literal boundaries, starts after the line shebangLength removes, and never throws: an
 * unterminated comment or literal ends it, and lexRust's own error reports that source where a test lexes it.
 * - rustc reads a name right after a literal's closing quote as the literal's suffix (the Rust reference, tokens,
 *   lex.token.literal.suffix), and a quote and a name as a lifetime; lexRust reads that name as code, where `r`, `br`,
 *   `cr`, `b` or `c` before a quote or `#` opens a literal that rustc does not read. So a name right after a closing
 *   quote, and a lifetime right before a quote or `#`, are refused.
 * - After a backslash and a line break inside a literal, rustc passes over U+0009, U+000A, U+000D and U+0020 only and
 *   keeps any other character in the value (expr.literal.continuation), where lexRust passes over every whitespace
 *   character. So that continuation is refused.
 * - Outside comments a source holds printable ASCII, tab, CR and LF only, apart from letters inside a string literal
 *   inside `mod tests { .. }`, so no other whitespace, control or look-alike character is read differently.
 * - lexRust decodes a C string literal (`c"..."`, `cr"..."`) to characters, where rustc compiles bytes: `\xHH` as one
 *   byte, `\u{..}` and every other character as its UTF-8 bytes. Two C strings that lexRust reads alike can therefore
 *   compile to different bytes, so a C string literal is refused.
 */
function lexicalKinds(text: string): string[] {
  let suffix = false;
  let continuation = false;
  let character = false;
  let cstring = false;
  let depth = 0;
  let tests = -1;
  let previous = "";
  let current = "";
  const name = (c: string | undefined) => c !== undefined && /\w/.test(c);
  const token = (part: string) => {
    previous = current;
    current = part;
  };
  /**
   * Marks a character in text[from..to) outside printable ASCII, tab, CR and LF; with `letters`, a letter is
   * allowed.
   */
  const plain = (from: number, to: number, letters: boolean) => {
    const part = text.slice(from, to);
    if (/[^\t\n\r\x20-\x7e]/u.test(letters ? part.replace(/\p{L}/gu, "") : part)) character = true;
  };
  /** The offset after the literal whose opening quote is at `open`, where lexRust's `quoted` ends it. */
  const quoted = (open: number, quote: string): number => {
    let j = open + 1;
    while (j < text.length && text[j] !== quote) {
      if (text[j] !== "\\") j++;
      else if (text[j + 1] === "x") j += 4;
      else if (text[j + 1] === "u") {
        const close = text.indexOf("}", j);
        j = close < 0 ? text.length : close + 1;
      } else if (text[j + 1] === "\n" || text[j + 1] === "\r") {
        continuation = true;
        j += 2;
        while (j < text.length && /\s/.test(text[j])) j++;
      } else j += 2;
    }
    plain(open, j, quote === '"' && tests >= 0);
    token('""');
    if (name(text[j + 1])) suffix = true;
    return j + 1;
  };
  let i = shebangLength(text);
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      let level = 1;
      i += 2;
      while (level > 0 && i < text.length) {
        if (text.startsWith("/*", i)) {
          level++;
          i += 2;
        } else if (text.startsWith("*/", i)) {
          level--;
          i += 2;
        } else i++;
      }
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (name(text[j])) j++;
      const word = text.slice(i, j);
      if ((word === "r" || word === "br" || word === "cr") && (text[j] === '"' || text[j] === "#")) {
        let k = j;
        while (text[k] === "#") k++;
        if (text[k] === '"') {
          if (word === "cr") cstring = true;
          const close = '"' + "#".repeat(k - j);
          const end = text.indexOf(close, k + 1);
          plain(k, end < 0 ? text.length : end, tests >= 0);
          token('""');
          if (end < 0) break;
          i = end + close.length;
          if (name(text[i])) suffix = true;
          continue;
        }
        if (word === "r" && k - j === 1 && /[A-Za-z_]/.test(text[k] ?? "")) {
          let m = k;
          while (name(text[m])) m++;
          token(text.slice(k, m));
          i = m;
          continue;
        }
      }
      if ((word === "b" || word === "c") && text[j] === '"') {
        if (word === "c") cstring = true;
        i = quoted(j, '"');
        continue;
      }
      if (word === "b" && text[j] === "'") {
        i = quoted(j, "'");
        continue;
      }
      token(word);
      i = j;
      continue;
    }
    if (/\d/.test(c)) {
      let j = i;
      while (name(text[j])) j++;
      token(text.slice(i, j));
      i = j;
      continue;
    }
    if (c === '"') {
      i = quoted(i, '"');
      continue;
    }
    if (c === "'") {
      if (text[i + 1] === "\\") {
        i = quoted(i, "'");
        continue;
      }
      const char = String.fromCodePoint(text.codePointAt(i + 1) ?? 0);
      if (text[i + 1 + char.length] === "'") {
        plain(i + 1, i + 1 + char.length, false);
        token("''");
        i += 2 + char.length;
        if (name(text[i])) suffix = true;
        continue;
      }
      // A lifetime or a label: lexRust writes this quote alone and reads the name after it as code, and V2's `tokens`
      // reads the two as one token, as this walk does. Before a quote or `#` that name can open a literal (refused).
      let j = i + 1;
      while (name(text[j])) j++;
      if (j > i + 1 && ["'", '"', "#"].includes(text[j] ?? "")) suffix = true;
      else if (j > i + 1) {
        plain(i, j, false);
        token(text.slice(i, j));
        i = j;
        continue;
      }
    }
    plain(i, i + 1, false);
    if (c === "{") {
      if (previous === "mod" && current === "tests" && tests < 0) tests = depth + 1;
      depth++;
    } else if (c === "}") {
      if (depth === tests) tests = -1;
      depth--;
    }
    if (!/\s/.test(c)) token(c);
    i++;
  }
  return [
    ...(suffix ? ["a literal suffix or a lifetime before a quote or #"] : []),
    ...(continuation ? ["a backslash and a line break inside a literal"] : []),
    ...(character ? ["a character other than printable ASCII, tab, CR or LF outside comments"] : []),
    ...(cstring ? ["a C string literal"] : [])
  ];
}

/**
 * Each app source outside the subset that lexicalKinds reads, once per kind. unacceptedFindings returns these before it
 * lexes any source, so a source outside the subset gives findings, not a lexRust error.
 */
function lexicalFindings(sources: Record<string, string>): string[] {
  return Object.entries(sources).flatMap(([path, text]) => lexicalKinds(text).map(kind => `lexical: ${path} holds ${kind}`));
}

/**
 * Rust source with every comment (line, doc and nested block comments) removed and every literal
 * (string, byte string, C string, raw string, char and byte) replaced by an empty one, with the
 * string literals' values, escapes decoded. Text inside a comment or a literal then neither satisfies
 * a check nor hides the code after it, as a `//` inside a string did for a line-comment stripper. A
 * raw identifier (`r#name`) is written as its plain name. An unterminated comment or literal throws.
 * A first line that rustc removes before it lexes the source (shebangLength) is not read.
 */
function lexRust(text: string): { code: string; strings: string[] } {
  let code = "";
  const strings: string[] = [];
  let i = shebangLength(text);
  const fail = (what: string): never => {
    throw new Error(`unterminated ${what} at offset ${i}`);
  };
  const nameStart = (c: string | undefined) => c !== undefined && /[A-Za-z_]/.test(c);
  const namePart = (c: string | undefined) => c !== undefined && /\w/.test(c);
  /** The value of the quoted literal whose opening quote is at `start`, and the offset after it. */
  const quoted = (start: number, quote: string): [string, number] => {
    let value = "";
    let j = start + 1;
    for (;;) {
      if (j >= text.length) return fail("literal");
      const c = text[j];
      if (c === quote) return [value, j + 1];
      if (c !== "\\") {
        value += c;
        j++;
        continue;
      }
      const e = text[j + 1];
      if (e === undefined) return fail("literal");
      if (e === "x") {
        value += String.fromCharCode(parseInt(text.slice(j + 2, j + 4), 16));
        j += 4;
      } else if (e === "u") {
        const close = text.indexOf("}", j);
        if (close < 0) return fail("escape");
        value += String.fromCodePoint(parseInt(text.slice(j + 3, close).split("_").join(""), 16));
        j = close + 1;
      } else if (e === "\n" || e === "\r") {
        // A line continuation: the line break and the whitespace after it are not part of the value.
        j += 1;
        while (j < text.length && /\s/.test(text[j])) j++;
      } else {
        value += escapes[e] ?? e;
        j += 2;
      }
    }
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (depth > 0) {
        if (i >= text.length) fail("block comment");
        if (text[i] === "/" && text[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--;
          i += 2;
        } else i++;
      }
      code += " ";
      continue;
    }
    if (nameStart(c)) {
      let j = i;
      while (namePart(text[j])) j++;
      const word = text.slice(i, j);
      if ((word === "r" || word === "br" || word === "cr") && (text[j] === '"' || text[j] === "#")) {
        let k = j;
        while (text[k] === "#") k++;
        const hashes = k - j;
        if (text[k] === '"') {
          const close = '"' + "#".repeat(hashes);
          const end = text.indexOf(close, k + 1);
          if (end < 0) fail("raw string");
          strings.push(text.slice(k + 1, end));
          code += '""';
          i = end + close.length;
          continue;
        }
        if (word === "r" && hashes === 1 && nameStart(text[k])) {
          let m = k;
          while (namePart(text[m])) m++;
          code += text.slice(k, m);
          i = m;
          continue;
        }
      }
      if ((word === "b" || word === "c") && text[j] === '"') {
        const [value, end] = quoted(j, '"');
        strings.push(value);
        code += '""';
        i = end;
        continue;
      }
      if (word === "b" && text[j] === "'") {
        code += "''";
        i = quoted(j, "'")[1];
        continue;
      }
      code += word;
      i = j;
      continue;
    }
    if (/\d/.test(c)) {
      let j = i;
      while (namePart(text[j])) j++;
      code += text.slice(i, j);
      i = j;
      continue;
    }
    if (c === '"') {
      const [value, end] = quoted(i, '"');
      strings.push(value);
      code += '""';
      i = end;
      continue;
    }
    if (c === "'") {
      // A char literal holds one character or one escape; any other quote starts a lifetime or label.
      if (text[i + 1] === "\\") {
        code += "''";
        i = quoted(i, "'")[1];
        continue;
      }
      const char = String.fromCodePoint(text.codePointAt(i + 1) ?? 0);
      if (text[i + 1 + char.length] === "'") {
        code += "''";
        i += 2 + char.length;
        continue;
      }
    }
    code += c;
    i++;
  }
  return { code, strings };
}

/** The tokens of lexed Rust code: names, numbers, `::`, emptied literals, lifetimes and single marks. */
const tokens = (code: string): string[] => code.match(/""|''|'[A-Za-z_]\w*|[A-Za-z_]\w*|\d\w*|::|\S/g) ?? [];
/** The tokens of a piece of Rust source. */
const rustTokens = (source: string) => tokens(lexRust(source).code);
/** Rust source without its line comments, as the line-comment checks read it. */
const lineCode = (text: string) => text.replace(/\/\/[^\n]*/g, "");

/**
 * The hook through which the app answers each permission request a webview passes to it
 * (tauri-2.12.4 src/app.rs:1890-1901, `Builder::on_permission_request`).
 */
const PERMISSION_HOOK = "on_permission_request";
/**
 * The hook's one allowed argument, compared by its tokens after lexRust: a closure that ignores the webview and the
 * kind and returns `PermissionResponse::Deny` (tauri-runtime-2.12.2 src/webview_permissions.rs:131-151), the enum
 * tauri re-exports at `tauri::webview` (tauri-2.12.4 src/webview/mod.rs:21-23). `tauri` is only ever a path's first
 * segment (the crate-root rule in rustFindings) and Cargo.toml is pinned whole, so the path names the locked crate's
 * variant.
 */
const PERMISSION_ANSWER = "|_, _| tauri::webview::PermissionResponse::Deny";
/** The two findings rustFindings gives for the hook's name while the pins forbid it. */
const PERMISSION_NAME_FINDINGS = [`text: ${PERMISSION_HOOK}`, `code: ${PERMISSION_HOOK}`];

/**
 * What the app sources may not do with the permission hook, as findings, read from their text and code and from the
 * pinned run's lines, never from the pins' name lists. The name occurs at most once in the text (comments and literals
 * included) and at most once in the code, as often in one as in the other. Where it occurs, it is a call,
 * `. on_permission_request (`, at bracket depth 0 of lib.rs's `pub fn run() {` body, the depth of the chain's
 * `.manage(` and `.invoke_handler(`; the pinned run holds that call once; and the call's argument has exactly the
 * tokens of PERMISSION_ANSWER, so a comment or a line break inside it leaves the argument as it is, and any other
 * closure, function or path is another argument. That the call is in the registration chain is held by the run pin.
 * Tauri calls a webview-level handler first and returns its answer unless it is Default; then this app-level one, when
 * the manager finds the webview by its label; else Default (tauri-2.12.4 src/manager/webview.rs:314-336).
 */
function permissionFindings(sources: Record<string, string>, run: string[]): string[] {
  const inText = Object.values(sources).join("\n").match(new RegExp(`\\b${PERMISSION_HOOK}\\b`, "g"))?.length ?? 0;
  const inCode = tokens(Object.values(sources).map(source => lexRust(source).code).join("\n")).filter(token => token === PERMISSION_HOOK).length;
  if (inText === 0 && inCode === 0) return [];
  if (inText > 1 || inCode > 1 || inText !== inCode) return [`permission: ${PERMISSION_HOOK} ${inText} times in the text, ${inCode} times in the code`];
  const found: string[] = [];
  const lib = tokens(lexRust(sources["src-tauri/src/lib.rs"] ?? "").code);
  const start = findAll(lib, rustTokens("pub fn run() {"));
  const at = lib.indexOf(PERMISSION_HOOK);
  let placed = start.length === 1 && at > start[0] + 5 && lib[at - 1] === "." && lib[at + 1] === "(" && at < closing(lib, start[0] + 5);
  if (placed) {
    let depth = 0;
    for (let i = start[0] + 6; i < at - 1; i++) depth += "([{".includes(lib[i]) ? 1 : ")]}".includes(lib[i]) ? -1 : 0;
    placed = depth === 0;
  }
  if (!placed) found.push("permission: the hook is not one call in run()'s chain");
  if (findAll(rustTokens(run.join("\n")), [".", PERMISSION_HOOK, "("]).length !== 1) found.push("permission: the pinned run() does not hold the hook once");
  if (placed && !sameValue(lib.slice(at + 2, closing(lib, at + 1) - 1), rustTokens(PERMISSION_ANSWER))) found.push(`permission: the hook's argument is not ${PERMISSION_ANSWER}`);
  return found;
}

/** Every offset at which `sequence` starts in `all`. */
function findAll(all: string[], sequence: string[]): number[] {
  const found: number[] = [];
  for (let i = 0; i + sequence.length <= all.length; i++) {
    if (sequence.every((token, k) => all[i + k] === token)) found.push(i);
  }
  return found;
}

/** The offset just after the bracket that closes the one at `open`. */
function closing(all: string[], open: number): number {
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  for (let i = open; i < all.length; i++) {
    if (pairs[all[i]]) stack.push(pairs[all[i]]);
    else if (all[i] === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  throw new Error(`no closing bracket for offset ${open}`);
}

/**
 * The values of the string literals inside `pub fn run() {` .. its closing brace, escapes decoded, in order. The lexer
 * empties literals, so run()'s tokens alone do not hold a plugin's name or the addresses a navigation decision allows.
 */
function runLiterals(sources: string[]): string[] {
  const lexed = sources.map(lexRust);
  const all = tokens(lexed.map(file => file.code).join("\n"));
  const start = findAll(all, rustTokens("pub fn run() {"));
  if (start.length !== 1) return [];
  const before = all.slice(0, start[0]).filter(token => token === '""').length;
  const inside = all.slice(start[0], closing(all, start[0] + 5)).filter(token => token === '""').length;
  return lexed.flatMap(file => file.strings).slice(before, before + inside);
}

const keywords = new Set(
  "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while".split(" ")
);

/** What the Rust sources may not contain, as findings; empty when they contain none of it. */
function rustFindings(sources: string[]): string[] {
  const rules = pins.rust;
  const allowedMacros = new Set(rules.allowedMacros);
  const allowedAttributes = new Set(rules.allowedAttributes);
  // Keep the literal values in cfg attributes, including the exact platform for each proxy resolver.
  const allowedCfg = new Set(rules.allowedCfg.map(attribute => {
    const { code, strings } = lexRust(attribute);
    return JSON.stringify([tokens(code), strings]);
  }));
  const allowedDerives = new Set(rules.allowedDerives);
  const crateRoots = new Set(rules.crateRoots);
  const findings: string[] = [];
  const text = sources.join("\n");
  const lexed = sources.map(lexRust);
  const code = lexed.map(file => file.code).join("\n");
  const all = tokens(code);
  for (const name of rules.forbiddenNames) {
    if (new RegExp(`\\b${name}\\b`).test(text)) findings.push(`text: ${name}`);
    if (all.includes(name)) findings.push(`code: ${name}`);
  }
  for (const name of rules.forbiddenCodeNames) if (all.includes(name)) findings.push(`code: ${name}`);
  for (const source of rules.forbiddenText) if (new RegExp(source).test(text)) findings.push(`text: ${source}`);
  // Code outside comments and literals is ASCII, so no name is spelled with look-alike or
  // normalised characters.
  if (!/^[\x00-\x7f]*$/.test(code)) findings.push("code: non-ASCII");
  const strings = lexed.flatMap(file => file.strings);
  let literal = 0;
  for (const value of strings) if (rules.pluginLiterals.includes(value)) findings.push(`literal: ${value}`);
  all.forEach((token, i) => {
    if (token === '""') literal++;
    const next = all[i + 1];
    if (token === "open" && next === "::") findings.push("code: open::");
    if (/^[A-Za-z_]\w*$/.test(token) && !keywords.has(token) && next === "!" && /^[([{]$/.test(all[i + 2] ?? "") && !allowedMacros.has(token)) {
      findings.push(`macro: ${token}!`);
    }
    if (crateRoots.has(token) && (next !== "::" || all[i - 1] === "::")) findings.push(`crate root: ${all.slice(Math.max(i - 1, 0), i + 2).join(" ")}`);
    if (token === "mod" && (next !== "tests" || all[i + 2] !== "{")) findings.push(`module: mod ${next}`);
    if (token === "use") {
      const statement = all.slice(i, all.indexOf(";", i) + 1);
      if (statement.includes("as") || all[i - 1] === "pub" || all[i - 1] === ")") findings.push(`use: ${statement.join(" ")}`);
    }
    if (token === "#" && (next === "[" || (next === "!" && all[i + 2] === "["))) {
      const open = next === "[" ? i + 1 : i + 2;
      const attribute = all.slice(i, closing(all, open));
      const body = all.slice(open + 1, attribute.length + i - 1);
      const end = body.findIndex(part => part === "(" || part === "=");
      const name = (end < 0 ? body : body.slice(0, end)).join("");
      if (!allowedAttributes.has(name)) findings.push(`attribute: ${attribute.join(" ")}`);
      else if (name === "cfg" || name === "cfg_attr") {
        const values = strings.slice(literal, literal + attribute.filter(token => token === '""').length);
        if (!allowedCfg.has(JSON.stringify([attribute, values]))) findings.push(`attribute: ${attribute.join(" ")}`);
      } else if (name === "derive" && body.slice(2, -1).some(part => part !== "," && !allowedDerives.has(part))) findings.push(`attribute: ${attribute.join(" ")}`);
    }
  });
  if (all.filter(token => token === "mod").length > 1) findings.push("module: more than one");
  return findings;
}

/** The hook a plugin decides a webview's navigations with; Tauri asks every plugin in order. */
const NAVIGATION_HOOK = "on_navigation";
/**
 * The names Tauri gives its own plugins: `core` and `tauri` are reserved, and `Builder::build` panics on them
 * (tauri-2.12.4 src/plugin.rs:191, :728-730, :754-756). Tauri registers the rest itself (src/app.rs:1259-1269) after
 * the app's plugins (src/app.rs:2416-2418, :2552), and the store keeps one plugin per name and drops the earlier one
 * (src/plugin.rs:881-887), so an app plugin under one of those is dropped without an error.
 */
const TAURI_PLUGIN_NAMES = ["app", "core", "event", "image", "menu", "path", "resources", "tauri", "tray", "webview", "window"];
/** The keywords after which Rust source defines a name. */
const DEFINING = new Set(["fn", "const", "static", "struct", "enum", "union", "trait", "type"]);
/**
 * The only names the navigation decision may hold. A name is a token of `rustTokens(...)` that matches
 * `[A-Za-z_]\w*`: an identifier, a keyword or `_`; `lexRust` writes a raw identifier `r#name` as `name`. Numbers,
 * emptied literals, lifetimes and marks are not names. Any other name in the decision is a finding, whatever it
 * refers to (a macro, a variant a `use` brings in, a call such as `current_dir`), so a decision with another name
 * needs a new version of this file.
 */
const DECISION_NAMES = new Set(["OS", "Some", "_", "ascii_serialization", "consts", "else", "env", "host_str", "if", "is_dev", "is_none", "let", "matches", "origin", "own", "port", "scheme", "std", "tauri", "url"]);
/**
 * The crates a `use` path may start with whose items the app does not write. A name a `use` imports from one of them is
 * not app-defined while the app sources neither define nor import a name of that spelling; with such a name in the app
 * sources, that segment can name an app item (`alloc` is outside the extern prelude unless `extern crate` adds it).
 * A `self` member of a group with no path of its own binds its parent without bringing that name into this check, so
 * outside `mod tests` such a member is refused (`pathlessSelf` in navigationFindings), not read as an import.
 */
const STD_CRATES = new Set(["std", "core", "alloc"]);
/**
 * The `use` declarations among the tokens: where each starts, the names it brings into scope and whether it is a glob.
 * A declaration runs from `use` to the next `;`, as V2's `use` rule reads it; `use` before `<` is a capture bound,
 * not a declaration. The name right before each `,`, `}` or `;` of a declaration is a name it brings in, an alias
 * after `as` included, and `self` there brings in the segment before its group's `{`. `crate`, `super` and `self`
 * that start a path bring in nothing of their own, and a group is read member by member. A `*` anywhere in it makes
 * it a glob.
 * `roots` holds each name's first path segment: the first name of the outermost member that holds it, which the
 * members of a group share with the path before the group. `pathlessSelf` marks a `self` member whose group has no
 * `::` right before its `{`: Rust joins that group to the enclosing one's path, a binding this reading does not name.
 */
function useDeclarations(all: string[]): { at: number; names: string[]; roots: string[]; glob: boolean; pathlessSelf: boolean }[] {
  return all.flatMap((token, at) => {
    if (token !== "use" || all[at + 1] === "<") return [];
    const end = all.indexOf(";", at);
    const tree = all.slice(at + 1, end < 0 ? all.length : end + 1);
    const shared = [""];
    const first = [""];
    const segments = tree.map(part => {
      if (part === "{") {
        shared.push(first[first.length - 1]);
        first.push(first[first.length - 1]);
      } else if (part === "}" && first.length > 1) {
        shared.pop();
        first.pop();
      } else if (part === ",") first[first.length - 1] = shared[shared.length - 1];
      else if (first[first.length - 1] === "" && /^[A-Za-z_]\w*$/.test(part)) first[first.length - 1] = part;
      return first[first.length - 1];
    });
    let pathlessSelf = false;
    const brought = tree.flatMap((part, k) => {
      const name = tree[k - 1] ?? "";
      if (![",", "}", ";"].includes(part) || !/^[A-Za-z_]\w*$/.test(name)) return [];
      if (name !== "self") return [{ name, root: segments[k - 1] }];
      let open = k - 2;
      for (let depth = 0; open >= 0; open--) {
        if (tree[open] === "}") depth++;
        else if (tree[open] === "{") {
          if (depth === 0) break;
          depth--;
        }
      }
      if (open >= 2 && tree[open - 1] === "::") return [{ name: tree[open - 2], root: segments[k - 1] }];
      pathlessSelf = true;
      return [{ name, root: segments[k - 1] }];
    });
    return [{ at, names: brought.map(item => item.name), roots: brought.map(item => item.root), glob: tree.includes("*"), pathlessSelf }];
  });
}

/**
 * What the app sources may not do with the navigation hook, as findings, read from their code and from no pins.
 * `on_navigation` and the path `plugin::Builder` occur once each or not at all. The path directly follows a `.plugin(`
 * at bracket depth 0 of run()'s body, as `tauri::plugin::Builder::new("<name>").on_navigation(<decision>).build()`,
 * generic arguments allowed; that this call is in the registration chain is held by the rust.run token pin. The name is
 * none of TAURI_PLUGIN_NAMES and none of the floor's plugin literals. The decision holds no `fn` token, no token equal
 * to the name after fn, const, static, struct, enum, union, trait or type in the app sources' code, and no `''` token:
 * `lexRust` empties a char or byte-char literal to `''` and keeps no value, so `runLiterals` cannot return it.
 * `lexRust` writes a raw identifier `r#name` as `name`, so an item named by a keyword gives that keyword as its name.
 * Outside the hook's brackets, run()'s body holds no `let` token: the decision is checked by its own tokens only, and
 * a local bound elsewhere in run() could carry an app-defined function into it under the local's name.
 * Every name of the decision is one of DECISION_NAMES; the first one that is not is named in the finding.
 * A name a `use` declaration brings in (useDeclarations) counts as defined too, and `_` never does: an unnamed const
 * or `as _` names nothing. A glob `use` outside the one `mod tests { .. }` is a finding, as its names are unlisted.
 * A name a `use` imports from std, core or alloc (STD_CRATES) is not app-defined. A `self` member of a use group with
 * no path of its own outside `mod tests` is a finding, as useDeclarations does not name its binding.
 * Tauri cancels a navigation at the first plugin that returns false (tauri-2.12.4 src/plugin.rs:953-963); a webview's
 * own handler can only cancel before that (src/manager/webview.rs:614-618).
 */
function navigationFindings(sources: Record<string, string>): string[] {
  const lexed = Object.values(sources).map(lexRust);
  const all = tokens(lexed.map(file => file.code).join("\n"));
  const strings = lexed.flatMap(file => file.strings);
  const hooks = all.flatMap((token, i) => (token === NAVIGATION_HOOK ? [i] : []));
  const builders = findAll(all, ["plugin", "::", "Builder"]);
  if (hooks.length === 0 && builders.length === 0) return [];
  if (hooks.length !== 1 || builders.length !== 1) return [`navigation: on_navigation ${hooks.length} times, plugin builder ${builders.length} times`];
  const hook = hooks[0];
  const path = builders[0] - 2;
  const start = findAll(all, rustTokens("pub fn run() {"));
  let placed = start.length === 1 && path >= 3 && all[path - 3] === "." && all[path - 2] === "plugin" && all[path - 1] === "(" && all[path] === "tauri" && all[path + 1] === "::";
  if (placed) {
    let depth = 0;
    for (let i = start[0] + 6; i < path - 3; i++) depth += "([{".includes(all[i]) ? 1 : ")]}".includes(all[i]) ? -1 : 0;
    placed = depth === 0 && path - 3 > start[0] + 5 && path < closing(all, start[0] + 5);
  }
  let at = builders[0] + 3;
  if (placed && all[at] === "::" && all[at + 1] === "<") {
    const close = all.indexOf(">", at + 2);
    placed = close > 0 && all.slice(at + 2, close).every(token => /^[A-Za-z_]\w*$/.test(token) || ["::", ",", "(", ")"].includes(token));
    at = close + 1;
  }
  placed = placed && all[at] === "::" && all[at + 1] === "new" && all[at + 2] === "(" && all[at + 3] === '""' && all[at + 4] === ")" && all[at + 5] === "." && at + 6 === hook && all[hook + 1] === "(";
  if (!placed) return ["navigation: the hook is not one plugin in run()'s chain"];
  const found: string[] = [];
  const name = strings[all.slice(0, at + 3).filter(token => token === '""').length];
  if (TAURI_PLUGIN_NAMES.includes(name) || floor.pluginLiterals.includes(name)) found.push(`navigation: the plugin takes the name ${name}`);
  const after = closing(all, hook + 1);
  const tail = all.slice(after, closing(all, path - 1)).join(" ");
  if (tail !== ". build ( ) )" && tail !== ". build ( ) , )") found.push("navigation: the plugin calls more than new, the hook and build");
  const uses = useDeclarations(all);
  const named = all.flatMap((token, i) => (DEFINING.has(token) && /^[A-Za-z_]\w*$/.test(all[i + 1] ?? "") ? [all[i + 1]] : []));
  const bound = new Set([...named, ...uses.flatMap(declaration => declaration.names)]);
  const imported = uses.flatMap(declaration => declaration.roots.flatMap((root, k) => (STD_CRATES.has(root) && !bound.has(root) ? [] : [declaration.names[k]])));
  const defined = new Set([...named, ...imported]);
  defined.delete("_");
  const decision = all.slice(hook + 2, after - 1);
  if (decision.includes("fn")) found.push("navigation: fn in the decision");
  for (const token of [...new Set(decision)].filter(token => defined.has(token))) found.push(`navigation: the decision names ${token}`);
  if (decision.includes("''")) found.push("navigation: a char literal in the decision");
  const outside = [...all.slice(start[0] + 6, hook + 1), ...all.slice(after, closing(all, start[0] + 5) - 1)];
  if (outside.includes("let")) found.push("navigation: a let binding in run() outside the hook");
  const unlisted = decision.find(token => /^[A-Za-z_]\w*$/.test(token) && !DECISION_NAMES.has(token));
  if (unlisted !== undefined) found.push(`navigation: ${unlisted} is not an allowed token of the decision`);
  const tests = findAll(all, ["mod", "tests", "{"]).map(at => [at, closing(all, at + 2)]);
  if (uses.some(declaration => declaration.glob && !tests.some(([from, to]) => from < declaration.at && declaration.at < to))) found.push("navigation: a glob use outside mod tests");
  if (uses.some(declaration => declaration.pathlessSelf && !tests.some(([from, to]) => from < declaration.at && declaration.at < to))) found.push("navigation: a self member of a use group with no path of its own");
  return found;
}

/**
 * The findings of the app's Rust sources that the pins do not accept: every finding of all sources
 * read together, less those accepted for one source that is the only one to contain them.
 */
function unacceptedFindings(sources: Record<string, string>, accepted: Record<string, string[]>): string[] {
  // A source that lexRust may read differently from rustc is not lexed: its findings come first and alone.
  const outside = lexicalFindings(sources);
  if (outside.length > 0) return [...outside, ...firstLineFindings(sources)];
  const perFile = Object.fromEntries(Object.entries(sources).map(([path, text]) => [path, rustFindings([text])]));
  const stale = Object.entries(accepted).flatMap(([path, findings]) =>
    findings
      .filter(finding => !(perFile[path] ?? []).includes(finding) || Object.entries(perFile).some(([other, found]) => other !== path && found.includes(finding)))
      .map(finding => `accepted for ${path} but not found there alone: ${finding}`)
  );
  const acceptedFindings = Object.values(accepted).flat();
  // The hook's name is a finding while the pins forbid it; it is left out only when permissionFindings finds nothing.
  const permission = permissionFindings(sources, pins.rust.run);
  const exempt: string[] = permission.length === 0 ? PERMISSION_NAME_FINDINGS : [];
  return [...stale, ...rustFindings(Object.values(sources)).filter(finding => !acceptedFindings.includes(finding) && !exempt.includes(finding)), ...permission, ...navigationFindings(sources), ...firstLineFindings(sources)];
}

/** The app's Rust sources by path. */
const appSources = () => Object.fromEntries(pins.rust.appSources.map(path => [path, read(path)]));
/** Every Rust file under `src-tauri/src` on disk, tracked or not, by path. */
const diskSources = () =>
  list("src-tauri/src", true)
    .filter(path => /\.rs$/i.test(path))
    .map(path => `src-tauri/src/${path}`);

/**
 * Whether a Cargo manifest's text names the opener plugin's crate, `tauri-plugin-opener`: a plain
 * text match anywhere in the file, so a dependency under another key (`package = "..."`, which the
 * line rules refuse), a comment or a string naming it counts. While it does, the opener checks below
 * hold the plugin as a dependency; once it does not, they refuse its names in the Rust sources,
 * Cargo.lock and package.json.
 */
const namesOpener = (manifest: string) => manifest.includes("tauri-plugin-opener");
/** Whether src-tauri/Cargo.toml names the opener plugin; a manifest that cannot be read counts as naming it. */
const openerInCargoToml = () => {
  try {
    return namesOpener(read("src-tauri/Cargo.toml"));
  } catch {
    return true;
  }
};
/**
 * Where the opener plugin is still named, as findings `<path>: <name>`: its crate as a Rust path or as
 * Cargo names it, with `-` or `_` and in any letter case, or its npm package. Each text counts whole,
 * comments and literals included, as written, and with the `\xHH`, `\uXXXX` and `\UXXXXXXXX` escapes of TOML
 * strings decoded; package.json also as its parsed value. Rust escapes and continuations are not decoded.
 */
function openerRemnants(texts: Record<string, string>): string[] {
  const decoded = (text: string) =>
    text.replace(/\\x([0-9A-Fa-f]{2})|\\u([0-9A-Fa-f]{4})|\\U([0-9A-Fa-f]{8})/g, (sequence: string, x?: string, u?: string, wide?: string) => {
      const point = parseInt(x ?? u ?? wide ?? "", 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : sequence;
    });
  return Object.entries(texts).flatMap(([path, text]) => {
    const forms = [text, decoded(text), ...(path === "package.json" ? [JSON.stringify(JSON.parse(text))] : [])].join("\n");
    const names = forms.match(/tauri[-_]plugin[-_]opener|@tauri-apps\/plugin-opener/gi) ?? [];
    return [...new Set(names)].map(name => `${path}: ${name}`);
  });
}
/** Every Rust source the checks read, by path: the files on disk under src-tauri/src and the pinned app and test-only sources. */
const rustSourceTexts = () =>
  Object.fromEntries([...new Set([...diskSources(), ...pins.rust.appSources, ...pins.rust.testOnlySources])].sort().map(path => [path, read(path)]));

// ---------------------------------------------------------------------------------------------
// Structural rules: what no pins edit may add, whatever value the pins file holds.

/** The parts of a CSP: each directive's name and sources. */
const directives = (policy: string) =>
  policy
    .split(";")
    .map(part => part.trim())
    .filter(part => part !== "")
    .map(part => part.split(/\s+/));
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'none'";
const DEV_CSP =
  "default-src 'self'; script-src 'self' http://127.0.0.1:5173; style-src 'self' 'unsafe-inline' http://127.0.0.1:5173; img-src 'self' data: http://127.0.0.1:5173; font-src 'self' data: http://127.0.0.1:5173; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:5173 ws://127.0.0.1:5173; object-src 'none'; base-uri 'self'; form-action 'none'";

/**
 * Refuses a CSP that is not a string, that drops or repeats a directive, or that gives a directive a
 * source this policy does not: `csp` and `devCsp` are `Option<Csp>` (tauri-utils-2.10.2
 * src/config.rs:3049, :3055), so a missing or null policy injects none; a dropped `base-uri` or
 * `form-action` lifts that restriction, a dropped `default-src` leaves `frame-src` and `media-src`
 * open, and a new source lets injected script use the grants. A policy can only lose sources.
 */
function cspProblems(policy: unknown, held: string, where: string): string[] {
  if (typeof policy !== "string") return [`${where}: not a string`];
  const found: string[] = [];
  const heldSources = new Map(directives(held).map(([name, ...sources]) => [name, sources]));
  const names = directives(policy).map(([name]) => name);
  if (new Set(names).size !== names.length) found.push(`${where}: a directive twice`);
  if (!sameValue([...new Set(names)].sort(), [...heldSources.keys()].sort())) found.push(`${where}: directives ${names.join(" ")}`);
  for (const [name, ...sources] of directives(policy)) {
    for (const source of sources) if (!(heldSources.get(name) ?? []).includes(source)) found.push(`${where}: ${name} ${source}`);
  }
  return found;
}

/**
 * The policy-controlled features that no page of the app uses. `app.security.headers` in tauri.conf.json
 * adds its Permissions-Policy value to every response of the tauri protocol, which serves the bundled
 * pages (tauri-2.12.4 src/protocol/tauri.rs:166-169, tauri-utils-2.10.2 src/config.rs:2835-2838), and to
 * no page of the dev server. The pages write to the clipboard with `navigator.clipboard.writeText`, so
 * `clipboard-write` is not one of them.
 */
const PERMISSIONS_POLICY_DENIALS = [
  "accelerometer", "all-screens-capture", "ambient-light-sensor", "autoplay", "bluetooth", "browsing-topics",
  "camera", "captured-surface-control", "clipboard-read", "compute-pressure", "controlled-frame",
  "cross-origin-isolated", "deferred-fetch", "deferred-fetch-minimal", "digital-credentials-create",
  "digital-credentials-get", "direct-sockets", "direct-sockets-multicast", "display-capture", "encrypted-media",
  "fullscreen", "gamepad", "geolocation", "gyroscope", "hid", "identity-credentials-get", "idle-detection",
  "keyboard-map", "language-detector", "language-model", "local-fonts", "magnetometer", "microphone", "midi",
  "on-device-speech-recognition", "otp-credentials", "payment", "picture-in-picture", "private-state-token-issuance",
  "private-state-token-redemption", "publickey-credentials-create", "publickey-credentials-get", "rewriter",
  "screen-wake-lock", "serial", "shared-storage", "shared-storage-select-url", "smart-card", "speaker-selection",
  "storage-access", "sub-apps", "summarizer", "sync-xhr", "translator", "unload", "usb", "usb-unrestricted",
  "web-app-installation", "web-printing", "web-share", "webnn", "window-management", "writer", "xr-spatial-tracking"
];
/** One member of the policy that denies its feature to every origin: a lower-case name and an empty allowlist. */
const POLICY_DENIAL = /^[a-z][a-z0-9-]*=\(\)$/;

/**
 * Refuses, in `app.security.headers`: a value that is missing or not an object; a header beside
 * Permissions-Policy (tauri-utils-2.10.2 src/config.rs:2918-3013: the Access-Control-* headers answer
 * cross-origin requests, Timing-Allow-Origin shows other origins the pages' resource timing,
 * Service-Worker-Allowed widens a service worker's scope, Tauri-Custom-Header is marked as not for
 * production use, and the embedder, opener and resource policies and X-Content-Type-Options change how
 * the pages and their resources load, so each needs a guard version of its own); a policy that is
 * missing or not a list of strings (Tauri joins a list's members with ", ", src/config.rs:2762, and a
 * map's entries with "; ", which a browser does not read as a policy); a member that is not a denial, so
 * no allowlist, parameter or upper-case name; features out of code-unit order or repeated; and a policy
 * that lacks a feature of PERMISSIONS_POLICY_DENIALS. A browser drops the whole header when one member
 * fails to parse, so the members' form is held strictly. The header cannot be left out, and a policy can
 * only gain denials.
 */
function permissionsPolicyProblems(headers: unknown): string[] {
  const found = keysWithin(headers, ["Permissions-Policy"], "app.security.headers");
  const policy = member(headers, "Permissions-Policy");
  if (!Array.isArray(policy) || policy.some(item => typeof item !== "string")) return [...found, "Permissions-Policy: not a list of strings"];
  const members: string[] = policy.filter((item): item is string => typeof item === "string");
  found.push(...members.filter(item => !POLICY_DENIAL.test(item)).map(item => `Permissions-Policy: member ${JSON.stringify(item)}`));
  const names = members.map(item => item.split("=")[0]);
  if (names.some((name, index) => index > 0 && !(names[index - 1] < name))) found.push("Permissions-Policy: not sorted or not unique");
  found.push(...PERMISSIONS_POLICY_DENIALS.filter(name => !names.includes(name)).map(name => `Permissions-Policy lacks ${name}`));
  return found;
}

const CONF_KEYS = ["$schema", "productName", "version", "identifier", "build", "app", "bundle"];
const CONF_BUILD = { beforeDevCommand: "npm run dev", devUrl: "http://127.0.0.1:5173", beforeBuildCommand: "npm run build", frontendDist: "../dist" };
/**
 * The bundle metadata a release carries, as text: the publisher, the category, the two descriptions and the
 * licence name. `licenseFile` is the repository's LICENSE. A value that runs or fetches something is not
 * metadata, so no `resources`, `externalBin`, `beforeBundleCommand`, `createUpdaterArtifacts` (no updater in
 * this release), signing command, entitlements or installer script is allowed here, and a `windows` or `linux`
 * section is exactly the one below.
 */
const BUNDLE_TEXT_KEYS = ["publisher", "category", "shortDescription", "longDescription", "license", "licenseFile"];
const BUNDLE_LICENSE_FILE = "../LICENSE";
/** The one desktop-entry template the deb and rpm packages take, which sets the Linux renderer variable (README, Linux bundles). */
const BUNDLE_LINUX = { deb: { depends: ["libc6 (>= 2.39)"], desktopTemplate: "../scripts/linux/iceroot-wallet.desktop" }, rpm: { desktopTemplate: "../scripts/linux/iceroot-wallet.desktop" } };
/** The Windows installer's per-user install, the default made explicit. Signing is set by the release workflow's own file, never here. */
const BUNDLE_WINDOWS = { nsis: { installMode: "currentUser" } };
const WINDOW_KEYS = ["label", "title", "width", "height", "minWidth", "minHeight", "backgroundColor"];

/**
 * Refuses, in tauri.conf.json: a key outside the ones listed here at any level, the window's
 * included; another identifier, which moves the app data directory and the keystores under it; other
 * build values (`frontendDist` as a URL makes that site local and gives it every capability,
 * tauri-2.12.4 src/manager/mod.rs:345-359; `devUrl` does the same in `tauri dev`; the build hooks run
 * other commands); a window other than the one labelled main (`additionalBrowserArgs` reaches
 * WebView2's command line, tauri-utils-2.10.2 src/config.rs:1952, :2137); an enabled capability that is
 * not a name (an inline capability bypasses the capability files); a CSP the CSP rule refuses; and
 * response headers that are missing or that the Permissions-Policy rule refuses.
 */
function tauriConfProblems(conf: unknown): string[] {
  const found = keysWithin(conf, CONF_KEYS, "conf");
  if (!isRecord(conf)) return found;
  if (conf.identifier !== "network.iceroot.wallet") found.push("conf: identifier");
  if (!sameValue(conf.build, CONF_BUILD)) found.push("conf: build");
  const app = conf.app;
  found.push(...keysWithin(app, ["windows", "security"], "app"));
  const windows = isRecord(app) ? app.windows : undefined;
  if (!Array.isArray(windows) || windows.length !== 1) found.push("app.windows: not one window");
  (Array.isArray(windows) ? windows : []).forEach((window: unknown, index) => {
    found.push(...keysWithin(window, WINDOW_KEYS, `app.windows[${index}]`));
    if (!isRecord(window) || window.label !== "main") found.push(`app.windows[${index}]: label`);
  });
  const security = isRecord(app) ? app.security : undefined;
  found.push(...keysWithin(security, ["capabilities", "csp", "devCsp", "headers"], "app.security"));
  const enabled = isRecord(security) ? security.capabilities : undefined;
  if (!Array.isArray(enabled) || enabled.some(item => typeof item !== "string")) found.push("app.security.capabilities: not names");
  found.push(...cspProblems(isRecord(security) ? security.csp : undefined, CSP, "csp"));
  found.push(...cspProblems(isRecord(security) ? security.devCsp : undefined, DEV_CSP, "devCsp"));
  found.push(...permissionsPolicyProblems(isRecord(security) ? security.headers : undefined));
  if (conf.bundle !== undefined) {
    found.push(...keysWithin(conf.bundle, ["active", "targets", "icon", "macOS", ...BUNDLE_TEXT_KEYS, "linux", "windows"], "bundle"));
    if (isRecord(conf.bundle)) {
      for (const key of BUNDLE_TEXT_KEYS) if (conf.bundle[key] !== undefined && (typeof conf.bundle[key] !== "string" || conf.bundle[key] === "")) found.push(`bundle.${key}: not text`);
      if (conf.bundle.licenseFile !== undefined && conf.bundle.licenseFile !== BUNDLE_LICENSE_FILE) found.push("bundle.licenseFile");
      if (conf.bundle.linux !== undefined && !sameValue(conf.bundle.linux, BUNDLE_LINUX)) found.push("bundle.linux");
      if (conf.bundle.windows !== undefined && !sameValue(conf.bundle.windows, BUNDLE_WINDOWS)) found.push("bundle.windows");
      if (conf.bundle.macOS !== undefined) {
        found.push(...keysWithin(conf.bundle.macOS, ["minimumSystemVersion", "hardenedRuntime"], "bundle.macOS"));
        if (isRecord(conf.bundle.macOS) && conf.bundle.macOS.hardenedRuntime !== undefined && conf.bundle.macOS.hardenedRuntime !== true) found.push("bundle.macOS.hardenedRuntime");
      }
    }
  }
  return found;
}

/** An exact https address: a host of letters, digits and dashes, and a path without wildcards. */
const EXACT_HTTPS = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/[A-Za-z0-9._~\/-]*$/;

/**
 * Refuses, in a capability file: a key beside `$schema`, `identifier`, `description`, `windows` and
 * `permissions` (`remote` gives the grants to a website, `webviews`, `local` and `platforms` widen
 * them, and a `capabilities` key turns the file into a list whose own fields are ignored,
 * tauri-utils-2.10.2 src/acl/capability.rs:293-304); windows other than `["main"]`; a permission object
 * with a key beside `identifier` and `allow` (`deny`); a scope entry with a key beside `url` (`app`
 * opens the address with a named application); and an opener permission other than
 * `opener:allow-open-url` with exact https addresses (`opener:default` opens any URL).
 */
function capabilityProblems(file: string, capability: unknown): string[] {
  const found = keysWithin(capability, ["$schema", "identifier", "description", "windows", "permissions"], file);
  if (!isRecord(capability)) return found;
  if (!sameValue(capability.windows, ["main"])) found.push(`${file}: windows`);
  if (!Array.isArray(capability.permissions)) return [...found, `${file}: permissions`];
  const permissions: unknown[] = capability.permissions;
  for (const permission of permissions) {
    if (typeof permission === "string") {
      if (permission.startsWith("opener:")) found.push(`${file}: ${permission} as a name`);
      continue;
    }
    found.push(...keysWithin(permission, ["identifier", "allow"], `${file} permission`));
    if (!isRecord(permission) || typeof permission.identifier !== "string") {
      found.push(`${file}: a permission without an identifier`);
      continue;
    }
    const allow = permission.allow;
    if (allow !== undefined && (!Array.isArray(allow) || allow.some((entry: unknown) => !isRecord(entry) || !sameValue(Object.keys(entry), ["url"]) || typeof entry.url !== "string"))) {
      found.push(`${file}: ${permission.identifier} scope entries`);
    }
    if (permission.identifier.startsWith("opener:")) {
      if (permission.identifier !== "opener:allow-open-url") found.push(`${file}: ${permission.identifier}`);
      if (!Array.isArray(allow) || allow.length === 0 || allow.some((entry: unknown) => !EXACT_HTTPS.test(String(member(entry, "url"))))) found.push(`${file}: opener scope`);
    }
  }
  return found;
}

// Only the pinned platform proxy and session notification dependencies are allowed.
const PLATFORM_DEPENDENCIES = new Map([
  [`[target.'cfg(any(target_os = "macos", target_os = "windows"))'.dependencies]`, 'rightkit-power = "=0.1.0"'],
  [`[target.'cfg(target_os = "linux")'.dependencies]`, 'gio = "=0.22.11"'],
  [`[target.'cfg(target_os = "macos")'.dependencies]`, 'system-configuration = "=0.8.0"'],
  [`[target.'cfg(target_os = "windows")'.dependencies]`, 'windows = { version = "=0.62.2", features = ["Foundation", "Networking_Connectivity"] }'],
]);
const CARGO_TABLES = ["package", "lib", "build-dependencies", "dependencies", "dev-dependencies", "patch.crates-io"];
/**
 * The SDK's Tauri plugin and the crates it builds on, vendored in this repository so that it builds on its
 * own: no path outside the repository, no git dependency. The tree is pinned whole by `pins.vendored`
 * (`vendoredTree`), the lock lists its crates in `pins.cargoLock.local`, and its sources are not read as the
 * app's. The only path dependencies are the plugin, its SDK bindings and two Heartwood crates, and the ONLY `[patch.crates-io]`
 * entries are the node's twelve signature-deciding crates, each at its vendored copy.
 */
const VENDORED_DEPENDENCIES: Record<string, string> = {
  "iceroot-sdk-bindings": `../${VENDORED_ROOT}/crates/iceroot-sdk-bindings`,
  "tauri-plugin-iceroot": `../${VENDORED_ROOT}/crates/tauri-plugin-iceroot`,
  "heartwood-crypto": `../${VENDORED_ROOT}/vendor/heartwood/packages/crypto`,
  "heartwood-primitives": `../${VENDORED_ROOT}/vendor/heartwood/packages/primitives`,
};
const VENDORED_PATCHES: Record<string, string> = {
  cmov: "cmov-0.5.4", cpufeatures: "cpufeatures-0.3.1", "crypto-common": "crypto-common-0.2.2", ctutils: "ctutils-0.4.7",
  digest: "digest-0.11.3", "hybrid-array": "hybrid-array-0.4.15", keccak: "keccak-0.2.2", "ml-dsa": "ml-dsa-0.1.1",
  "module-lattice": "module-lattice-0.2.3", shake: "shake-0.1.0", signature: "signature-3.0.0", "sponge-cursor": "sponge-cursor-0.1.0"
};
const CARGO_DEPENDENCY_TABLES = ["dependencies", "build-dependencies", "dev-dependencies"];
const CARGO_PACKAGE_KEYS = ["name", "version", "description", "authors", "edition", "license", "rust-version"];
/** tauri's default features (tauri-2.13.1 Cargo.toml); `devtools`, `test`, `unstable`, `isolation` and the rest stay off. */
const TAURI_FEATURES = ["common-controls-v6", "compression", "dbus", "dynamic-acl", "wry", "x11"];
/** tauri's `test` feature (an empty feature: it adds no crate), for the dev-dependency of the native flow tests. */
const TAURI_TEST_FEATURE = "test";
const TAURI_BUILD_FEATURES = ["config-json"];
/** A crate inside Tauri, spelled with `-` or `_`: its features reach the runtime the app links. */
const TAURI_INTERNAL_CRATE = /^(tauri[-_](runtime|runtime[-_]wry|utils|macros|codegen|plugin)|wry|tao)$/;
/** The dependencies whose requirement is exact, `=X.Y.Z`: tauri, tauri-build and the HTTP and opener plugins. */
const EXACT_CARGO_DEPENDENCIES = ["tauri", "tauri-build", "tauri-plugin-http", "tauri-plugin-opener"];
const TOML_STRING = /^"[\x20\x21\x23-\x5b\x5d-\x7e]*"$/;
const TOML_STRINGS = /^\["[\x20\x21\x23-\x5b\x5d-\x7e]*"(, "[\x20\x21\x23-\x5b\x5d-\x7e]*")*\]$/;
const REQUIREMENT = /^"(=|\^|~)?\d+(\.\d+){0,2}"$/;
const FEATURE_LIST = /^\[("[a-z0-9_-]+"(, "[a-z0-9_-]+")*)?\]$/;

/** The keys and values of a one-line inline table, `{ key = value, ... }`, or null for any other form. */
function inlineTable(value: string): [string, string][] | null {
  const body = /^\{ (.*) \}$/.exec(value);
  if (!body) return null;
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body[1].length; i++) {
    const c = body[1][i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(body[1].slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(body[1].slice(start).trim());
  const entries = parts.map(part => /^([a-z][a-z0-9-]*) = (.+)$/.exec(part));
  return entries.every(entry => entry !== null) ? entries.map(entry => [entry[1], entry[2]] as [string, string]) : null;
}

/** The names in a feature list such as `["derive", "rc"]`. */
const featureNames = (value: string) =>
  value
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map(name => name.trim().replace(/^"|"$/g, ""))
    .filter(name => name !== "");

/**
 * Refuses, in Cargo.toml, what no pins edit may add: a table other than [package], [lib],
 * [build-dependencies], [dependencies], [dev-dependencies] and the one `[patch.crates-io]` of the vendored
 * node crates, plus the platform proxy dependencies (no other `[target]` or `[patch]`, no `[replace]`,
 * `[workspace]`, `[features]`, `[[bin]]` or `[[test]]` table); a [package] key outside the seven
 * listed here, so no `build`, `links`, `workspace` and none of autobins, autoexamples, autotests,
 * autobenches or autolib (cargo-targets.html:433-449); a [lib] key other than `name` and
 * `crate-type`, so no `path`; a dotted key or a value over several lines, which define tables
 * without a header; a line that is not printable ASCII; and a dependency value other than a version
 * requirement with `features`, `default-features = false` and `optional = true`, so no `package`,
 * `path`, `git` or `registry` key, except each vendored crate's exact `path` (`VENDORED_DEPENDENCIES`)
 * and the exact patch entries (`VENDORED_PATCHES`).
 */
function cargoLineProblems(text: string): string[] {
  const found: string[] = [];
  const all = text.split("\n");
  if (all[all.length - 1] !== "") found.push("Cargo.toml: no final line break");
  let table: string | null = null;
  const seen: string[] = [];
  for (const line of all.slice(0, -1)) {
    if (!PRINTABLE_ASCII.test(line)) {
      found.push(`Cargo.toml: not printable ASCII: ${JSON.stringify(line)}`);
      continue;
    }
    if (line === "" || line.startsWith("#")) continue;
    if (PLATFORM_DEPENDENCIES.has(line)) {
      if (!seen.includes("dependencies") || seen.includes(line)) found.push(`Cargo.toml: table ${line}`);
      seen.push(line);
      table = line;
      continue;
    }
    const header = /^\[([a-z-]+(?:\.[a-z-]+)?)\]$/.exec(line);
    if (header) {
      if (!CARGO_TABLES.includes(header[1]) || seen.includes(header[1]) || (seen.length === 0 && header[1] !== "package")) found.push(`Cargo.toml: table ${line}`);
      seen.push(header[1]);
      table = header[1];
      continue;
    }
    if (table && PLATFORM_DEPENDENCIES.has(table)) {
      if (line !== PLATFORM_DEPENDENCIES.get(table)) found.push(`Cargo.toml: platform dependency ${line}`);
      continue;
    }
    const pair = /^([a-z][a-z0-9_-]*) = (.+)$/.exec(line);
    if (!pair || table === null) {
      found.push(`Cargo.toml: line ${line}`);
      continue;
    }
    const [, key, value] = pair;
    if (table === "package") {
      if (!CARGO_PACKAGE_KEYS.includes(key)) found.push(`Cargo.toml: package.${key}`);
      else if (key === "authors" ? !TOML_STRINGS.test(value) : !TOML_STRING.test(value)) found.push(`Cargo.toml: package.${key} value`);
      continue;
    }
    if (table === "lib") {
      const valid = key === "name" ? /^"[a-z_]+"$/.test(value) : key === "crate-type" ? /^\["[a-z]+"(, "[a-z]+")*\]$/.test(value) : false;
      if (!valid) found.push(`Cargo.toml: lib.${key}`);
      continue;
    }
    if (table === "patch.crates-io") {
      const dir = Object.hasOwn(VENDORED_PATCHES, key) ? VENDORED_PATCHES[key] : undefined;
      if (dir === undefined || value !== `{ path = "../${VENDORED_ROOT}/vendor/${dir}" }`) found.push(`Cargo.toml: patch.crates-io.${key}`);
      continue;
    }
    if (table === "dependencies" && Object.hasOwn(VENDORED_DEPENDENCIES, key)) {
      if (value !== `{ path = "${VENDORED_DEPENDENCIES[key]}" }`) found.push(`Cargo.toml: ${table}.${key} is not the vendored path`);
      continue;
    }
    if (REQUIREMENT.test(value)) continue;
    const entries = inlineTable(value);
    if (!entries) {
      found.push(`Cargo.toml: ${table}.${key} value`);
      continue;
    }
    const keys = entries.map(([name]) => name);
    if (new Set(keys).size !== keys.length || keys.some(name => !["version", "features", "default-features", "optional"].includes(name)) || !keys.includes("version")) {
      found.push(`Cargo.toml: ${table}.${key} keys ${keys.join(" ")}`);
    }
    for (const [name, setting] of entries) {
      if (name === "version" && !REQUIREMENT.test(setting)) found.push(`Cargo.toml: ${table}.${key}.version`);
      if (name === "features" && !FEATURE_LIST.test(setting)) found.push(`Cargo.toml: ${table}.${key}.features`);
      if (name === "default-features" && setting !== "false") found.push(`Cargo.toml: ${table}.${key}.default-features`);
      if (name === "optional" && setting !== "true") found.push(`Cargo.toml: ${table}.${key}.optional`);
    }
    const features = featureNames(entries.find(([name]) => name === "features")?.[1] ?? "[]");
    // `test` (the mock runtime of tests/native_flow.rs) is allowed on a dev-dependency only: `cargo test` builds it, the app never does.
    const allowed = table === "dev-dependencies" ? [...TAURI_FEATURES, TAURI_TEST_FEATURE] : TAURI_FEATURES;
    if (key === "tauri" && features.some(feature => !allowed.includes(feature))) found.push(`Cargo.toml: tauri features ${features.join(" ")}`);
    if (key === "tauri-build" && (features.some(feature => !TAURI_BUILD_FEATURES.includes(feature)) || keys.includes("default-features"))) found.push("Cargo.toml: tauri-build features");
  }
  return found;
}

/**
 * Refuses, in the dependency tables of Cargo.toml: a direct dependency on a crate inside Tauri, spelled
 * with `-` or `_` (tauri-runtime-wry's `devtools` turns the web inspector on in a release build,
 * tauri-runtime-wry-2.12.2 Cargo.toml:48-51 and src/lib.rs:5146-5149); `features` other than `[]` or
 * any `default-features` on the app's own tauri-plugin-* lines (tauri-plugin-http's
 * `dangerous-settings` and `unsafe-headers`, tauri-plugin-http-2.7.0 Cargo.toml:66, :92); and a
 * requirement of tauri, tauri-build, tauri-plugin-http or tauri-plugin-opener that is not exact.
 * Features that another crate enables on tauri are unified in by Cargo (features.html:387-389) and
 * are not read here.
 */
function cargoDependencyProblems(text: string): string[] {
  const found: string[] = [];
  let table: string | null = null;
  for (const line of text.split("\n")) {
    const header = /^\[([a-z-]+(?:\.[a-z-]+)?)\]$/.exec(line);
    if (header) {
      table = header[1];
      continue;
    }
    const pair = /^([a-z][a-z0-9_-]*) = (.+)$/.exec(line);
    if (!pair || table === null || !CARGO_DEPENDENCY_TABLES.includes(table)) continue;
    const [, name, value] = pair;
    if (TAURI_INTERNAL_CRATE.test(name)) found.push(`Cargo.toml: ${table}.${name} is a crate inside Tauri`);
    const entries = REQUIREMENT.test(value) ? [] : (inlineTable(value) ?? []);
    if (EXACT_CARGO_DEPENDENCIES.includes(name)) {
      const version = REQUIREMENT.test(value) ? value : (entries.find(([key]) => key === "version")?.[1] ?? "");
      if (!/^"=\d+\.\d+\.\d+"$/.test(version)) found.push(`Cargo.toml: ${table}.${name} is not an exact requirement`);
    }
    if (/^tauri[-_]plugin[-_]/.test(name)) {
      for (const [key, setting] of entries) {
        if (key === "default-features") found.push(`Cargo.toml: ${table}.${name} sets default-features`);
        if (key === "features" && setting !== "[]") found.push(`Cargo.toml: ${table}.${name} enables features ${setting}`);
      }
    }
  }
  return found;
}

/** The Cargo.toml structure: its line grammar and its dependency rules. */
function cargoTomlProblems(text: string): string[] {
  return [...cargoLineProblems(text), ...cargoDependencyProblems(text)];
}

/** vite.config.ts's lines that are code; `null` is the test line, which holds the CSS include list. */
const VITE_CODE_LINES: (string | null)[] = [
  '/// <reference types="vitest/config" />',
  'import { defineConfig } from "vite";',
  'import react from "@vitejs/plugin-react";',
  "export default defineConfig({",
  "  plugins: [react()],",
  "  clearScreen: false,",
  '  server: { host: "127.0.0.1", port: 5173, strictPort: true },',
  '  envPrefix: ["VITE_", "TAURI_ENV_*"],',
  '  build: { target: "safari14" },',
  null,
  "});"
];
/** The test line: only stylesheet patterns of the form `/name\.css$/`, and no other test setting. */
const VITE_TEST_LINE = /^  test: \{ css: \{ include: \[\/[\w-]+\\\.css\$\/(, \/[\w-]+\\\.css\$\/)*\] \} \}$/;

/**
 * Refuses, in vite.config.ts, any code line other than the ones listed here, in their order: the
 * config runs in `vite build` (the `beforeBuildCommand`) and configures these tests, so `build.outDir`
 * and `publicDir` could write into src-tauri, `resolve.alias` or a plugin could change what a test
 * reads, and `exclude`, `passWithNoTests` or `setupFiles` could drop a test or run code before it. A
 * line comment and a blank line may change; every line is printable ASCII, so U+2028 cannot end a
 * comment and start code.
 */
function viteConfigProblems(text: string): string[] {
  const all = text.split("\n");
  const found = all[all.length - 1] === "" ? [] : ["vite.config.ts: no final line break"];
  const body = all.slice(0, -1);
  found.push(...body.filter(line => !PRINTABLE_ASCII.test(line)).map(line => `vite.config.ts: not printable ASCII: ${JSON.stringify(line)}`));
  const code = body.filter(line => line.trim() !== "" && !(/^\s*\/\//.test(line) && !/^\s*\/\/\//.test(line)));
  if (code.length !== VITE_CODE_LINES.length) found.push(`vite.config.ts: ${code.length} code lines`);
  VITE_CODE_LINES.forEach((expected, index) => {
    const line = code[index];
    if (expected === null ? !VITE_TEST_LINE.test(line ?? "") : line !== expected) found.push(`vite.config.ts: line ${JSON.stringify(line)}`);
  });
  return found;
}

const TSCONFIG_OPTIONS = [
  "target", "useDefineForClassFields", "lib", "module", "skipLibCheck", "moduleResolution", "allowImportingTsExtensions",
  "resolveJsonModule", "isolatedModules", "noEmit", "jsx", "strict", "noUnusedLocals", "noUnusedParameters", "noFallthroughCasesInSwitch"
];

/**
 * Refuses, in tsconfig.json: text that is not strict JSON (no comments); a key beside
 * `compilerOptions` and `include` (`extends`, `references`, `files`); a compiler option outside the
 * fifteen listed here; `noEmit` other than true; and an `include` other than src and vite.config.ts.
 * tsconfig.json's `noEmit` stops `tsc -b` from writing JavaScript; `tsc -b` still writes
 * `tsconfig.tsbuildinfo` beside tsconfig.json, and neither `tsBuildInfoFile` nor `outDir` is an
 * allowed option.
 */
function tsconfigProblems(text: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return ["tsconfig.json: not strict JSON"];
  }
  if (!isRecord(value)) return ["tsconfig.json: not an object"];
  const found: string[] = [];
  if (!sameValue(Object.keys(value), ["compilerOptions", "include"])) found.push(`tsconfig.json: keys ${Object.keys(value).join(" ")}`);
  found.push(...keysWithin(value.compilerOptions, TSCONFIG_OPTIONS, "compilerOptions"));
  if (member(value, "compilerOptions", "noEmit") !== true) found.push("tsconfig.json: noEmit");
  if (!sameValue(value.include, ["src", "vite.config.ts"])) found.push("tsconfig.json: include");
  return found;
}

const PACKAGE_KEYS = ["name", "private", "license", "version", "type", "scripts", "dependencies", "devDependencies"];
const PACKAGE_SCRIPTS = {
  dev: "vite --host 127.0.0.1",
  build: "tsc -b && vite build",
  preview: "vite preview --host 127.0.0.1",
  tauri: "tauri",
  test: "vitest run"
};
/** The npm dependencies whose spec is exact, `X.Y.Z`: Tauri's API package and CLI and the HTTP and opener plugins. */
const EXACT_NPM_DEPENDENCIES = ["@tauri-apps/api", "@tauri-apps/cli", "@tauri-apps/plugin-http", "@tauri-apps/plugin-opener"];

/**
 * Refuses, in package.json: a key beside the eight listed here (`overrides` and `workspaces` change
 * which packages, and which `tauri` bin, are installed); scripts other than the five listed here,
 * exactly (`npm run tauri` runs `pretauri` and `posttauri`, the `beforeBuildCommand` `npm run build`
 * runs `prebuild`, `build` itself runs in every release build and `tauri` is the CLI the workflow
 * runs, and `test` decides which tests run); a dependency spec other than a semver version, with `^`
 * or `~`, or the vendored tarball the lock pins; and a spec that is not exact for @tauri-apps/api,
 * @tauri-apps/cli, @tauri-apps/plugin-http or @tauri-apps/plugin-opener.
 */
function packageJsonProblems(manifest: unknown, fileSources: Record<string, string>): string[] {
  const found = keysWithin(manifest, PACKAGE_KEYS, "package.json");
  if (!isRecord(manifest)) return found;
  if (!sameValue(manifest.scripts, PACKAGE_SCRIPTS)) found.push("package.json: scripts");
  for (const group of ["dependencies", "devDependencies"]) {
    const specs = manifest[group];
    for (const [name, spec] of Object.entries(isRecord(specs) ? specs : {})) {
      const vendored = fileSources[`node_modules/${name}`];
      if (typeof spec !== "string" || !(/^[\^~]?\d+\.\d+\.\d+$/.test(spec) || (vendored !== undefined && spec === vendored))) found.push(`package.json: ${group}.${name} ${String(spec)}`);
      if (EXACT_NPM_DEPENDENCIES.includes(name) && !/^\d+\.\d+\.\d+$/.test(String(spec))) found.push(`package.json: ${group}.${name} is not exact`);
    }
  }
  return found;
}

/** A Tauri CLI line of the release workflow: build or bundle with `--ci`, an optional target, and `--no-bundle` or the bundles. */
const TAURI_LINE =
  /^(- )?run: npm run tauri -- (build|bundle) --ci( --target [a-z0-9_]+(-[a-z0-9_]+){2,3})?( --no-bundle| --bundles [a-z]+(,[a-z]+)*)( --config \.github\/scripts\/windows-signing\.json)?$/;
const SIGNING_COMMAND_LINE =
  /^\$command = @\{cmd = \$signtool; args = @\('sign', '\/v', '\/fd', 'SHA256', '\/tr', 'http:\/\/timestamp\.acs\.microsoft\.com', '\/td', 'SHA256', '\/dlib', \$dlib, '\/dmdf', \$meta, '\/d', '[^']+', '%1'\)\}$/;
const SIGNING_WRITER_LINE =
  "@{bundle = @{windows = @{signCommand = $command}}} | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 .github/scripts/windows-signing.json";
/** A third-party action by its 40-hex commit: no tag, no local path, no `docker://`. */
const USES = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+@[0-9a-f]{40}( #[\x20-\x7e]*)?$/;

/**
 * Refuses, in the release workflow: a Tauri CLI line other than `npm run tauri -- build|bundle --ci`,
 * optionally `--target <triple>`, then `--no-bundle` or `--bundles <list>`, and `--config` with the
 * signing file only on a bundle line (CLI 2.11.5 takes `-c`, `-f`, `-r`, `-d` and runner arguments,
 * tauri-cli-2.11.5 src/build.rs:29-60, src/bundle.rs:58-81, and a debug build turns the web inspector
 * on, tauri-2.12.4 src/webview/mod.rs:1182-1184); signing lines other than none or exactly three: the
 * `$command` line in its ruled form, the writer line, character for character, and one bundle line
 * that passes the written file with `--config`; and a `uses:` that is not `owner/repo@<40-hex commit>`.
 */
function workflowCommandProblems(text: string): string[] {
  const found: string[] = [];
  const all = text.split("\n").map(line => line.trim());
  for (const line of all.filter(line => /(?<![\w-])tauri\b/i.test(line))) {
    const match = TAURI_LINE.exec(line);
    if (!match || (line.includes("--config") && match[2] !== "bundle")) found.push(`workflow: tauri line ${line}`);
  }
  const signing = all.filter(line => line.includes("windows-signing.json") || line.includes("$command"));
  const ruled =
    signing.length === 3 &&
    SIGNING_COMMAND_LINE.test(signing[0]) &&
    signing[1] === SIGNING_WRITER_LINE &&
    TAURI_LINE.test(signing[2]) &&
    signing[2].includes(" bundle ") &&
    signing[2].endsWith(" --config .github/scripts/windows-signing.json");
  if (signing.length !== 0 && !ruled) found.push(`workflow: signing lines ${JSON.stringify(signing)}`);
  for (const line of all.filter(line => /^(-\s+)?uses:/.test(line))) if (!USES.test(line.replace(/^(-\s+)?uses:\s*/, ""))) found.push(`workflow: uses ${line}`);
  return found;
}

const YAML_KEY_LINE = /^(- )?([A-Za-z0-9_-]+):(?: (.*))?$/;
const YAML_ITEM_LINE = /^- (.*)$/;
const YAML_BLOCK_INDICATOR = /^[|>]-?$/;
const YAML_SINGLE_QUOTED = /^'[^']*'$/;
const YAML_FLOW_WORDS = /^\[[A-Za-z0-9_.-]+(, [A-Za-z0-9_.-]+)*\]$/;
const YAML_PLAIN_START = /^[^\s\-?:,\[\]{}#&*!|>'"%@`]/;

/** Why a YAML value outside a block scalar is refused, or null when it is a plain or single-quoted scalar or a flow list of words. */
function yamlScalarProblem(value: string): string | null {
  const bare = value.replace(/\s+#.*$/, "");
  if (bare === "") return "an empty value after the indicator";
  if (YAML_SINGLE_QUOTED.test(bare) || YAML_FLOW_WORDS.test(bare)) return null;
  if (!YAML_PLAIN_START.test(bare)) return `a value that starts with a YAML indicator: ${bare.slice(0, 40)}`;
  if (/:( |$)/.test(bare)) return `a mapping indicator inside a value: ${bare.slice(0, 40)}`;
  return null;
}

/**
 * Refuses, in the release workflow outside a block scalar (`|`, `|-`, `>`, `>-`): a line that is not
 * blank, a comment, `key:`, `key: value`, `- key:`, `- key: value` or `- value` with a bare key (a
 * quoted key, a flow mapping, a complex key or a `---` marker); a value that is not a plain scalar, a
 * one-line single-quoted scalar, a flow list of plain words or a block indicator (double quotes and
 * their escapes, anchors, aliases and tags); a tab; and a line more indented than the scalar value on
 * the line above it, which YAML folds into that value (yaml-rust-0.4.5 src/scanner.rs:1491, :1539).
 * Each of these could carry a flag, a variable or an action past the line checks.
 */
function workflowYamlProblems(text: string): string[] {
  const found: string[] = [];
  let blockAbove = -1;
  let limit = Infinity;
  text.split("\n").forEach((line, index) => {
    const where = `production.yml:${index + 1}`;
    if (line.trim() === "") return;
    const indent = line.length - line.trimStart().length;
    if (blockAbove >= 0) {
      if (indent > blockAbove) return;
      blockAbove = -1;
    }
    if (line.includes("\t")) {
      found.push(`${where}: a tab outside a block scalar`);
      return;
    }
    const content = line.slice(indent);
    if (content.startsWith("#")) return;
    if (indent > limit) found.push(`${where}: more indented than the scalar above it`);
    const keyed = YAML_KEY_LINE.exec(content);
    if (keyed) {
      const column = indent + (keyed[1] ? 2 : 0);
      if (keyed[3] === undefined) {
        limit = Infinity;
        return;
      }
      if (YAML_BLOCK_INDICATOR.test(keyed[3])) {
        blockAbove = column;
        limit = Infinity;
        return;
      }
      const problem = yamlScalarProblem(keyed[3]);
      if (problem) found.push(`${where}: ${problem}`);
      limit = column;
      return;
    }
    const item = YAML_ITEM_LINE.exec(content);
    if (item) {
      const problem = yamlScalarProblem(item[1]);
      if (problem) found.push(`${where}: ${problem}`);
      limit = indent;
      return;
    }
    found.push(`${where}: not a key, an item or a comment: ${content.slice(0, 40)}`);
    limit = indent;
  });
  return found;
}

const REFUSED_WORKFLOW_KEYS = ["container", "services", "working-directory", "defaults"];
const WORKFLOW_SHELLS = ["bash", "pwsh"];

/**
 * Refuses a `${{` expression inside a run value or run block, a `container`, `services`,
 * `working-directory` or `defaults` key, and a `shell` other than bash or pwsh: each decides what a
 * step runs, or where.
 */
function workflowStepProblems(text: string): string[] {
  const found: string[] = [];
  let runBlockAbove = -1;
  let otherBlockAbove = -1;
  text.split("\n").forEach((line, index) => {
    const where = `production.yml:${index + 1}`;
    if (line.trim() === "") return;
    const indent = line.length - line.trimStart().length;
    if (runBlockAbove >= 0) {
      if (indent > runBlockAbove) {
        if (line.includes("${{")) found.push(`${where}: a GitHub expression inside a run block`);
        return;
      }
      runBlockAbove = -1;
    }
    if (otherBlockAbove >= 0) {
      if (indent > otherBlockAbove) return;
      otherBlockAbove = -1;
    }
    const content = line.slice(indent);
    if (content.startsWith("#")) return;
    const keyed = YAML_KEY_LINE.exec(content);
    if (!keyed) return;
    const column = indent + (keyed[1] ? 2 : 0);
    const [, , key, value] = keyed;
    if (REFUSED_WORKFLOW_KEYS.includes(key)) found.push(`${where}: a ${key} key`);
    if (key === "shell" && !WORKFLOW_SHELLS.includes((value ?? "").replace(/\s+#.*$/, ""))) found.push(`${where}: shell ${value ?? ""}`);
    if (value !== undefined && YAML_BLOCK_INDICATOR.test(value)) {
      if (key === "run") runBlockAbove = column;
      else otherBlockAbove = column;
      return;
    }
    if (key === "run" && (value ?? "").includes("${{")) found.push(`${where}: a GitHub expression inside a run value`);
  });
  return found;
}

/** A GitHub-hosted image label: ubuntu-, windows- or macos- with a version number or `latest`. */
const RUNNER_LABEL = /^(ubuntu|windows|macos)-(latest|[0-9]+(\.[0-9]+)?)$/;

/**
 * Holds each `runs-on` to one GitHub-hosted image label, `ubuntu-`, `windows-` or `macos-` with a
 * version number or `latest`: a list, mapping, expression or other label can select a runner that the
 * workflow text does not describe, such as a self-hosted one.
 */
function workflowRunnerProblems(text: string): string[] {
  const found: string[] = [];
  let blockAbove = -1;
  text.split("\n").forEach((line, index) => {
    const where = `production.yml:${index + 1}`;
    if (line.trim() === "") return;
    const indent = line.length - line.trimStart().length;
    if (blockAbove >= 0) {
      if (indent > blockAbove) return;
      blockAbove = -1;
    }
    const content = line.slice(indent);
    if (content.startsWith("#")) return;
    const keyed = YAML_KEY_LINE.exec(content);
    if (!keyed) return;
    const column = indent + (keyed[1] ? 2 : 0);
    const [, , key, value] = keyed;
    if (value !== undefined && YAML_BLOCK_INDICATOR.test(value)) {
      blockAbove = column;
      return;
    }
    if (key === "runs-on" && !RUNNER_LABEL.test((value ?? "").replace(/\s+#.*$/, ""))) found.push(`${where}: runs-on ${JSON.stringify(value ?? "")}`);
  });
  return found;
}

/** The release workflow's structure: its command lines, YAML line forms, step keys and runners. */
const workflowProblems = (text: string) => [...workflowCommandProblems(text), ...workflowYamlProblems(text), ...workflowStepProblems(text), ...workflowRunnerProblems(text)];

/** A `.gitattributes` line: an unquoted, not negated pattern followed only by line-ending attributes. */
const GITATTRIBUTES_LINE = /^[^\s"#!\[][\x21-\x7e]*( (text|-text|eol=lf|eol=crlf))+$/;

/**
 * Refuses, in a `.gitattributes`, any line but a blank line, a `#` comment, or a pattern followed only
 * by `text`, `-text`, `eol=lf` or `eol=crlf`: an unset `diff` makes git print "Binary files differ"
 * and the `binary` macro is `-diff -merge -text` (gitattributes.adoc:774-778, :1347), so either would
 * hide a pins diff from review; a `[attr]` line defines such a macro under any name (:1339); and
 * `filter`, `working-tree-encoding` and `ident` change what a checkout writes. A last line without a
 * line break is refused too: git applies it, and the line rule reads only lines that end in one.
 */
function gitattributesProblems(text: string): string[] {
  const all = text.split("\n");
  const found = all[all.length - 1] === "" ? [] : [".gitattributes: no final line break"];
  found.push(...all.slice(0, -1).filter(line => !(line === "" || /^#[\x20-\x7e]*$/.test(line) || GITATTRIBUTES_LINE.test(line))).map(line => `.gitattributes: ${line}`));
  return found;
}

interface NpmLockEntry {
  resolved?: string;
  integrity?: string;
  hasInstallScript?: boolean;
  link?: boolean;
  bin?: unknown;
}
interface InstalledManifest {
  name?: unknown;
  bin?: unknown;
  directories?: { bin?: unknown };
  scripts?: Record<string, string>;
  gypfile?: boolean;
}

/** A bin key npm writes into the lock as it is: a plain name. */
const PLAIN_BIN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** A name npm links as git, on any platform and with any extension. */
const GIT_BIN = /^git(\.|$)/i;
/** The name npm links for a bin key or array element: its last segment, with `\` and `:` read as `/` (npm-normalize-package-bin lib/index.js). */
const linkName = (key: string) =>
  key
    .split(/[\\/:]/)
    .filter(segment => segment !== "")
    .pop() ?? "";

/**
 * Refuses, in the npm lock, a `bin` that is not an object of plain names to strings, and any bin npm
 * would link as git: npm and npx put every `node_modules/.bin` folder before PATH, so such a bin
 * would answer the git call that lists the index.
 */
function lockBinProblems(packages: Record<string, NpmLockEntry>): string[] {
  const found: string[] = [];
  for (const [location, entry] of Object.entries(packages)) {
    if (entry.bin === undefined) continue;
    if (!isRecord(entry.bin)) {
      found.push(`${location} bin is not an object`);
      continue;
    }
    for (const [key, target] of Object.entries(entry.bin)) {
      if (!PLAIN_BIN.test(key)) found.push(`${location} bin key ${JSON.stringify(key)}`);
      if (typeof target !== "string") found.push(`${location} bin ${key} target`);
      if (GIT_BIN.test(linkName(key))) found.push(`${location} bin ${key}`);
    }
  }
  return found;
}

/** Refuses a pinned bin (`tauri`, `tsc`, `vite`, `vitest`) that npm would link from any lock entry but its pinned location, by linked name and without case. */
function lockPinnedBinProblems(packages: Record<string, NpmLockEntry>, pinnedBins: Record<string, string>): string[] {
  const entries = Object.entries(packages);
  return Object.entries(pinnedBins).flatMap(([bin, location]) => {
    const from = entries
      .filter(([, entry]) => isRecord(entry.bin) && Object.keys(entry.bin).some(key => linkName(key).toLowerCase() === bin))
      .map(([where]) => where);
    return sameValue(from, [location]) ? [] : [`bin ${bin} from ${JSON.stringify(from)}`];
  });
}

/** The names npm links for an installed manifest: a string bin under the package name, an array's elements, an object's keys. */
function manifestLinkNames(manifest: InstalledManifest, location: string): string[] {
  const bin = manifest.bin;
  if (typeof bin === "string") return [linkName(typeof manifest.name === "string" ? manifest.name : location)];
  if (Array.isArray(bin)) return bin.filter((item): item is string => typeof item === "string").map(linkName);
  if (isRecord(bin)) return Object.entries(bin).filter(([, target]) => typeof target === "string").map(([key]) => linkName(key));
  return [];
}

/** Refuses an installed manifest that links a name npm would link as git, or that has `directories.bin` and no `bin`, whose files npm links too. */
function installedBinProblems(manifests: [string, InstalledManifest][]): string[] {
  const found: string[] = [];
  for (const [location, manifest] of manifests) {
    if (manifest.bin === undefined && manifest.directories?.bin !== undefined) found.push(`${location} directories.bin`);
    for (const name of manifestLinkNames(manifest, location)) if (GIT_BIN.test(name)) found.push(`${location} bin ${name}`);
  }
  return found;
}

/** Refuses an installed manifest that links a pinned bin's name, without case, from any location but the pinned one. */
const installedPinnedBinProblems = (manifests: [string, InstalledManifest][], pinnedBins: Record<string, string>) =>
  manifests.flatMap(([location, manifest]) =>
    manifestLinkNames(manifest, location)
      .filter(name => pinnedBins[name.toLowerCase()] !== undefined && pinnedBins[name.toLowerCase()] !== location)
      .map(name => `${location} links ${name}, pinned to ${pinnedBins[name.toLowerCase()]}`)
  );

/**
 * The characters a digest-pinned file may not hold once CRLF is read as LF: a C0 control other than
 * TAB and LF (a lone CR among them), DEL, a C1 control (NEL among them), U+2028 and U+2029, a format
 * character (bidirectional controls, zero-width characters, U+FEFF) and a default-ignorable character
 * (variation selectors, Hangul fillers). Each can make the text a reviewer reads differ from what
 * runs.
 */
const DIGEST_FORBIDDEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Zl}\p{Zp}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const digestTextProblems = (path: string, text: string) => (DIGEST_FORBIDDEN.test(text) ? [`${path}: a control, separator, format or default-ignorable character`] : []);

/** Paths with a segment named action.yml or action.yaml, in any letter case: a local action a workflow could call by path. */
const actionDefinitions = (paths: string[]) => paths.filter(path => path.split("/").some(segment => /^action\.ya?ml$/i.test(segment)));

const NPM_REGISTRY = "https://registry.npmjs.org/";
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";

// ---------------------------------------------------------------------------------------------
// Tests

describe("the pins file", () => {
  test("the pins file is tracked, canonical JSON, and exactly the expected shape", () => {
    expect(trackedPaths).toContain(pinsPath);
    // Two-space JSON with nothing else: no duplicate key, whose last value would differ from the one a reviewer reads first.
    expect(pinsText).toBe(`${JSON.stringify(JSON.parse(pinsText), null, 2)}\n`);
    expect(shapeProblems(pins, pinsShape, "pins")).toEqual([]);
  });

  test("the pins file keeps every floor and ceiling, and pins each file one way only", () => {
    expect(floorProblems(pins)).toEqual([]);
    expect(ceilingProblems(pins)).toEqual([]);
    const paths = pinnedPaths();
    expect(paths.filter((path, index) => paths.indexOf(path) !== index)).toEqual([]);
  });

  test("the shape, floor and ceiling checks fire on a blanked, shortened or widened pins file", () => {
    const findings = (value: unknown) => [...shapeProblems(value, pinsShape, "pins"), ...floorProblems(value), ...ceilingProblems(value)];
    const changed = (change: (copy: Pins) => void) => {
      const copy: Pins = JSON.parse(pinsText);
      change(copy);
      return findings(copy);
    };
    // Each change is checked for its own rule's finding, so that another rule's finding cannot stand in
    // for it: every finding of the shape check has a row, lists stay sorted, records keep their keys
    // sorted unless key order is the point, and a floor loses one entry at a time.
    const fires = (change: (copy: Pins) => void, finding: string) => expect(changed(change)).toContain(finding);
    expect(changed(() => {})).toEqual([]);
    expect(findings({})).toContain("pins: keys ");
    // The shape.
    fires(copy => Object.assign(copy, { extra: 1 }), "pins: keys format text json capabilities sha256 rust cargoLock npmLock workflow tree vendored extra");
    fires(copy => { copy.vendored.digest = EMPTY_SHA256; }, "pins.vendored.digest: not a valid string");
    fires(copy => { copy.vendored.files = -1; }, "pins.vendored.files: not a count");
    fires(copy => { copy.cargoLock.local = []; }, "pins.cargoLock.local: empty");
    fires(copy => { copy.vendored.root = "vendor/other"; }, "vendored.root is not vendor/iceroot-sdk");
    fires(copy => { copy.format = 2; }, "pins.format: not 1");
    fires(copy => { copy.sha256["package-lock.json"] = EMPTY_SHA256; }, "pins.sha256.package-lock.json: not a valid string");
    fires(copy => { copy.text["src-tauri/build.rs"] = []; }, "pins.text.src-tauri/build.rs: empty");
    fires(copy => { copy.rust.crateRoots = [...copy.rust.crateRoots].reverse(); }, "pins.rust.crateRoots: not sorted or not unique");
    fires(copy => { copy.rust.testOnlySources = ["src-tauri/src/extra.rs"]; }, "pins.rust.testOnlySources[0]: not a valid string");
    fires(copy => { copy.tree.github = []; }, "pins.tree.github: empty");
    fires(copy => { copy.rust.forbiddenText = []; }, "pins.rust.forbiddenText: empty");
    fires(copy => { copy.text = { "../outside.txt": ["x"], ...copy.text }; }, 'pins.text: key "../outside.txt"');
    fires(copy => { copy.text = { "./inside.txt": ["x"], ...copy.text }; }, 'pins.text: key "./inside.txt"');
    fires(copy => { copy.text = { "zz.txt": ["x"], ...copy.text }; }, "pins.text: keys not sorted");
    fires(copy => Object.assign(copy.rust, { appSources: "src-tauri/build.rs" }), "pins.rust.appSources: not a list");
    fires(copy => Object.assign(copy.json, { "package.json": [] }), "pins.json.package.json: not an object");
    fires(copy => { copy.workflow.configFlags = -1; }, "pins.workflow.configFlags: not a count");
    // The floors, one entry dropped at a time.
    fires(copy => { copy.rust.forbiddenNames = copy.rust.forbiddenNames.filter(name => name !== "add_capability"); }, "rust.forbiddenNames lacks add_capability");
    fires(copy => { copy.rust.forbiddenNames = copy.rust.forbiddenNames.filter(name => name !== "manager"); }, "rust.forbiddenNames lacks manager");
    fires(copy => { copy.rust.forbiddenCodeNames = copy.rust.forbiddenCodeNames.filter(name => name !== "process"); }, "rust.forbiddenCodeNames lacks process");
    fires(copy => { copy.rust.forbiddenText = copy.rust.forbiddenText.filter(source => source !== String.raw`\binclude\s*!`); }, String.raw`rust.forbiddenText lacks \binclude\s*!`);
    fires(copy => { copy.rust.pluginLiterals = ["http"]; }, "rust.pluginLiterals lacks opener");
    fires(copy => { copy.rust.crateRoots = copy.rust.crateRoots.filter(name => name !== "tauri_plugin_opener"); }, "rust.crateRoots lacks tauri_plugin_opener");
    fires(copy => { copy.cargoLock.watchedPrefixes = ["tauri-plugin-opener"]; }, "cargoLock.watchedPrefixes lacks tauri");
    fires(copy => { copy.cargoLock.watchedNames = ["glob"]; }, "cargoLock.watchedNames lacks json-patch");
    fires(copy => { copy.workflow.forbiddenWords = copy.workflow.forbiddenWords.filter(word => word !== "tauri_"); }, "workflow.forbiddenWords lacks tauri_");
    fires(copy => { delete copy.sha256[".github/workflows/cla.yml"]; }, "sha256 lacks .github/workflows/cla.yml");
    fires(copy => { delete copy.sha256["src-tauri/Cargo.lock"]; }, "sha256 lacks src-tauri/Cargo.lock");
    fires(copy => { delete copy.text["vite.config.ts"]; }, "text lacks vite.config.ts");
    fires(copy => { delete copy.json["package.json"]; }, "json lacks package.json");
    fires(copy => { delete copy.npmLock.bins.tauri; }, "npmLock.bins lacks tauri from node_modules/@tauri-apps/cli");
    fires(copy => { copy.npmLock.bins.vite = "node_modules/rolldown"; }, "npmLock.bins lacks vite from node_modules/vite");
    fires(copy => { copy.npmLock.fileSources = { [SDK_LOCATION]: "file:vendor/iceroot-network-sdk-0.1.0.tgz" }; }, "npmLock.fileSources is not empty: no file: dependency");
    fires(copy => { copy.npmLock.fileSources = { [SDK_LOCATION]: "file:../sdk.tgz" }; }, "npmLock.fileSources is not empty: no file: dependency");
    fires(copy => { delete (copy.npmLock as { fileSources?: unknown }).fileSources; }, "npmLock.fileSources is not empty: no file: dependency");
    // The ceilings, each list kept sorted.
    fires(copy => { copy.text["src-tauri/build.rs"] = ["fn main() {", '    println!("x");', "    tauri_build::build()", "}", ""]; }, "text.src-tauri/build.rs is not the build script held here");
    fires(copy => { copy.rust.appSources = [...copy.rust.appSources, "src-tauri/src/other.rs"]; }, "rust.appSources is not the three app sources");
    fires(copy => { copy.rust.allowedMacros = [...copy.rust.allowedMacros, "zz_macro"]; }, "rust.allowedMacros adds zz_macro");
    fires(copy => { copy.rust.allowedAttributes = [...copy.rust.allowedAttributes, "zz_attribute"]; }, "rust.allowedAttributes adds zz_attribute");
    fires(copy => { copy.rust.allowedCfg = [...copy.rust.allowedCfg, "#[cfg(windows)]"].sort(); }, "rust.allowedCfg adds #[cfg(windows)]");
    fires(copy => { copy.rust.allowedDerives = [...copy.rust.allowedDerives, "Zz"]; }, "rust.allowedDerives adds Zz");
    fires(copy => { copy.rust.acceptedFindings = { "src-tauri/src/lib.rs": ["code: unsafe", "text: unsafe"] }; }, "rust.acceptedFindings is neither empty nor the main.rs remove_var pair");
    fires(copy => { copy.npmLock.topKeys = [...copy.npmLock.topKeys, "extra"]; }, "npmLock.topKeys");
    fires(copy => { copy.npmLock.installScripts = [...copy.npmLock.installScripts, "node_modules/zz"]; }, "npmLock.installScripts adds node_modules/zz");
    fires(copy => { copy.workflow.configFlags = 2; }, "workflow.configFlags is more than one");
    fires(copy => { copy.workflow.envNames = [...copy.workflow.envNames, "ZZ_NAME"]; }, "workflow.envNames adds ZZ_NAME");
    fires(copy => { copy.workflow.githubEnvLines = [...copy.workflow.githubEnvLines, 'echo "X=1" >> "$GITHUB_ENV"']; }, 'workflow.githubEnvLines adds echo "X=1" >> "$GITHUB_ENV"');
    fires(copy => { copy.tree.srcTauri = [...copy.tree.srcTauri, "src-tauri/permissions/x.toml"].sort(); }, "tree.srcTauri adds src-tauri/permissions/x.toml");
    fires(copy => { copy.tree.github = [...copy.tree.github, ".github/workflows/other.yml"].sort(); }, "tree.github adds .github/workflows/other.yml");
    fires(copy => { copy.tree.cargoFiles = ["Cargo.toml", ...copy.tree.cargoFiles]; }, 'tree.cargoFiles is not ["src-tauri/Cargo.lock","src-tauri/Cargo.toml"]');
    fires(copy => { copy.tree.toolchainFiles = ["rust-toolchain.toml"]; }, 'tree.toolchainFiles is not [".cargo/config.toml"]');
    fires(copy => { copy.tree.toolchainFiles = []; }, 'tree.toolchainFiles is not [".cargo/config.toml"]');
    fires(copy => { copy.tree.toolchainFiles = [".cargo/config.toml", ".cargo/extra.toml"]; }, 'tree.toolchainFiles is not [".cargo/config.toml"]');
    fires(copy => { copy.tree.toolchainFiles = ["src-tauri/.cargo/config.toml"]; }, 'tree.toolchainFiles is not [".cargo/config.toml"]');
    fires(copy => { copy.sha256[".cargo/config.toml"] = EMPTY_SHA256; }, "sha256..cargo/config.toml is not the digest held here");
    fires(copy => { delete copy.sha256[".cargo/config.toml"]; }, "sha256 lacks .cargo/config.toml");
    fires(copy => { copy.tree.tauriConfigs = [...copy.tree.tauriConfigs, "src-tauri/tauri.windows.conf.json"]; }, 'tree.tauriConfigs is not ["src-tauri/tauri.conf.json"]');
    fires(copy => { copy.tree.viteConfigs = [...copy.tree.viteConfigs, "vitest.config.ts"]; }, 'tree.viteConfigs is not ["vite.config.ts"]');
    fires(copy => { copy.tree.tsConfigs = [...copy.tree.tsConfigs, "tsconfig.app.json"].sort(); }, 'tree.tsConfigs is not ["tsconfig.json"]');
    fires(copy => { copy.tree.postcssConfigs = ["postcss.config.js"]; }, "tree.postcssConfigs is not []");
    fires(copy => { copy.tree.checkoutConfigs = [".npmrc"]; }, "tree.checkoutConfigs adds .npmrc");
    fires(copy => { copy.tree.srcTauriListing = [...copy.tree.srcTauriListing, "permissions"].sort(); }, "tree.srcTauriListing adds permissions");
    fires(copy => { copy.text["src-tauri/src/main.rs"] = ["// \u00e9", ...copy.text["src-tauri/src/main.rs"]]; }, "text.src-tauri/src/main.rs is not printable ASCII");
  });
});

/** The PATH entries of the reader's synthetic sample, and the ones the git call keeps of them. */
const PATH_SAMPLE = ["/r/node_modules/.bin", "/usr/bin", "\\r\\node_modules\\.bin\\", "", ".", "rel/bin", "/opt/git/bin"];
const PATH_KEPT = ["/usr/bin", "/opt/git/bin"];

describe("the readers", () => {
  test("the file and index readers return what is on disk and in this repository's index", () => {
    const conf = pins.json["src-tauri/tauri.conf.json"];
    expect(read("src-tauri/tauri.conf.json")).toContain(`"identifier": ${JSON.stringify(conf.identifier)}`);
    expect(fs.existsSync(at("src-tauri/build.rs"))).toBe(true);
    expect(fs.existsSync(at("src-tauri/no-such-file"))).toBe(false);
    expect(list("src-tauri/capabilities", false)).toEqual(expect.arrayContaining(Object.keys(pins.capabilities)));
    // The root listing the untracked-file check reads holds the root's files.
    expect(list(".", false)).toContain("package.json");
    // The index listed is this repository's, not one of a directory around it.
    const top = git("rev-parse", "--show-toplevel").trim();
    const here = decodeURIComponent(root.pathname).replace(/^\/(?=[A-Za-z]:)/, "").replace(/\/$/, "");
    expect(top.toLowerCase()).toBe(here.toLowerCase());
    expect(trackedPaths).toEqual(expect.arrayContaining(Object.keys(pins.capabilities).map(file => `src-tauri/capabilities/${file}`)));
    // The git call's PATH: only absolute entries outside node_modules/.bin, with both platforms' rules.
    for (const flavour of [nodePath.posix, nodePath.win32, nodePath]) {
      const sample = { PATH: PATH_SAMPLE.join(flavour.delimiter), Other: "x" };
      expect(gitEnv(sample, flavour.delimiter, flavour.isAbsolute)).toEqual({ PATH: PATH_KEPT.join(flavour.delimiter), Other: "x" });
    }
    expect(gitEnv({ Path: "C:\\r\\node_modules\\.bin;C:\\Git\\cmd;.", GIT_INDEX_FILE: "x" }, ";", nodePath.win32.isAbsolute)).toEqual({ Path: "C:\\Git\\cmd", GIT_INDEX_FILE: "x" });
    // git runs as the real path of a regular file found in those entries, outside this repository's real
    // path, and never by a bare name.
    expect(nodePath.isAbsolute(gitProgram)).toBe(true);
    expect(comparable(realFile(gitProgram) ?? "", nodeProcess.platform)).toBe(comparable(gitProgram, nodeProcess.platform));
    expect(`${comparable(gitProgram, nodeProcess.platform)}/`.startsWith(`${comparable(rootReal, nodeProcess.platform)}/`)).toBe(false);
    // The lookup on synthetic folders, each spelled file mapped to its real path: PATH order, `.com`
    // before `.exe` on Windows, the exact PATH key elsewhere, letter case ignored on Windows and macOS
    // only, and a refusal for a relative entry, for a git whose real path lies inside the repository
    // (through another spelling, `..` or a link) and for none at all.
    const held = new Map([
      ["/usr/bin/git", "/usr/bin/git"],
      ["/srv/Repo/tools/git", "/srv/Repo/tools/git"],
      ["/Volumes/Work/Repo/tools/git", "/Volumes/Work/Repo/tools/git"],
      ["C:\\Git\\cmd\\git.com", "C:\\Git\\cmd\\git.com"],
      ["C:\\Git\\cmd\\git.exe", "C:\\Git\\cmd\\git.exe"],
      ["C:\\Other\\git.exe", "C:\\Other\\git.exe"],
      ["C:\\repo\\tools\\git.exe", "C:\\REPO\\tools\\git.exe"],
      ["C:\\Other\\..\\Repo\\tools\\git.exe", "C:\\Repo\\tools\\git.exe"],
      ["C:\\Link\\git.exe", "C:\\Repo\\tools\\git.exe"]
    ]);
    const real = (file: string) => held.get(file);
    const onWindows = (value: string) => gitFile({ Path: value }, "win32", ";", "\\", nodePath.win32.isAbsolute, real, "C:\\Repo");
    expect(onWindows("C:\\Other\\;C:\\Git\\cmd")).toBe("C:\\Other\\git.exe");
    expect(onWindows("C:\\Git\\cmd;C:\\Other")).toBe("C:\\Git\\cmd\\git.com");
    expect(() => onWindows("C:\\repo\\tools;C:\\Git\\cmd")).toThrow("git inside the repository");
    expect(() => onWindows("C:\\Other\\..\\Repo\\tools;C:\\Git\\cmd")).toThrow("git inside the repository");
    expect(() => onWindows("C:\\Link;C:\\Git\\cmd")).toThrow("git inside the repository");
    expect(() => onWindows("tools;C:\\Git\\cmd")).toThrow("a relative PATH entry");
    expect(gitFile({ PATH: "/opt/none:/usr/bin" }, "linux", ":", "/", nodePath.posix.isAbsolute, real, "/repo")).toBe("/usr/bin/git");
    expect(gitFile({ PATH: "/srv/Repo/tools" }, "linux", ":", "/", nodePath.posix.isAbsolute, real, "/srv/repo")).toBe("/srv/Repo/tools/git");
    expect(() => gitFile({ PATH: "/Volumes/Work/Repo/tools:/usr/bin" }, "darwin", ":", "/", nodePath.posix.isAbsolute, real, "/Volumes/Work/repo")).toThrow("git inside the repository");
    expect(() => gitFile({ PATH: "/opt/none" }, "linux", ":", "/", nodePath.posix.isAbsolute, real, "/repo")).toThrow("no git");
    expect(() => gitFile({ Path: "/usr/bin" }, "linux", ":", "/", nodePath.posix.isAbsolute, real, "/repo")).toThrow("no git");
  });

  test("every file the guard reads is tracked, read whole, and is the file it names", () => {
    // What each file holds whatever its pinned content, so a reader that returns another file, an
    // empty one or nothing fails here.
    const anchors: Record<string, (text: string) => boolean> = {
      [pinsPath]: text => JSON.parse(text).format === 1,
      "src-tauri/build.rs": text => text.includes("fn main()"),
      "src-tauri/src/main.rs": text => text.includes("fn main()"),
      "src-tauri/src/lib.rs": text => text.includes("pub fn run()"),
      "src-tauri/Cargo.toml": text => text.startsWith("[package]\n"),
      "src-tauri/Cargo.lock": text => text.startsWith("# This file is automatically @generated by Cargo.\n"),
      "src-tauri/tauri.conf.json": text => typeof JSON.parse(text).identifier === "string",
      "package.json": text => typeof JSON.parse(text).scripts === "object",
      "package-lock.json": text => typeof JSON.parse(text).lockfileVersion === "number",
      "vite.config.ts": text => text.includes("defineConfig("),
      "tsconfig.json": text => text.includes('"compilerOptions"'),
      ".github/workflows/production.yml": text => text.split("\n").includes("jobs:"),
      ".github/scripts/README.md": text => text.startsWith("# "),
      ".github/scripts/signing-status.mjs": text => text.includes("process.env")
    };
    for (const file of Object.keys(pins.capabilities)) anchors[`src-tauri/capabilities/${file}`] = text => JSON.parse(text).identifier === file.replace(/\.json$/, "");
    const paths = [...new Set([...Object.keys(anchors), ...pinnedPaths(), ...pins.rust.appSources, ...pins.rust.testOnlySources, ...diskSources()])].sort();
    expect(paths.filter(path => !trackedPaths.includes(path) || !fs.existsSync(at(path)))).toEqual([]);
    const texts = paths.map(read);
    expect(paths.filter((path, index) => texts[index] === "" || (anchors[path] && !anchors[path](texts[index])))).toEqual([]);
    expect(new Set(texts).size).toBe(texts.length);
  });

  test("line endings are the only difference the readers normalise, and SHA-256 gives its known answers", () => {
    expect(normalise("a\r\nb\r\n")).toBe("a\nb\n");
    expect(normalise("a\rb\n\r")).toBe("a\rb\n\r");
    expect(() => utf8.decode(new Uint8Array([0x61, 0xff]))).toThrow();
    expect(utf8.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("\ufeffa");
    expect(sha256("")).toBe(EMPTY_SHA256);
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256(normalise("x\r\ny\n"))).toBe(sha256("x\ny\n"));
  });
});

describe("the Rust sources", () => {
  test("the Rust lexer drops what is inside comments and literals, and keeps the code after them", () => {
    // `//` inside a string: a line-comment stripper also dropped the call after it.
    expect(lexRust('let _ = ("https://iceroot.com/", app.add_capability(cap));').code).toBe('let _ = ("", app.add_capability(cap));');
    // Decoys in a nested block comment, doc comments, a raw string and an attribute string.
    expect(rustTokens("/* a /* .run(tauri::generate_context!()) */ b */ x")).toEqual(["x"]);
    expect(lexRust("/// tauri_plugin_opener\n//! generate_context!()\nfn f() {}").code).toBe("\n\nfn f() {}");
    expect(lexRust('let s = r##"a "# generate_context!() "##; t').code).toBe('let s = ""; t');
    expect(lexRust('#[doc = "tauri_plugin_opener::init()"] fn f() {}').code).toBe('#[doc = ""] fn f() {}');
    // Byte, char, escaped and prefixed literals end where Rust ends them; lifetimes stay code.
    expect(lexRust(String.raw`f(b'"', '\'', "a\"b", br"c", c"d", '"'); g::<'_>(x)`).code).toBe(`f('', '', "", "", "", ''); g::<'_>(x)`);
    expect(lexRust("app.r#plugin(x)").code).toBe("app.plugin(x)");
    // Escapes are decoded, so a name spelled with them is still found.
    expect(lexRust(String.raw`"op\x65n\u{65}r"`).strings).toEqual(["opener"]);
    expect(() => lexRust("/* x")).toThrow();
    expect(() => lexRust('"x')).toThrow();
  });

  test("the Rust source checks fire on every form they forbid", () => {
    const fires = (source: string, finding: string) => expect(rustFindings([source])).toContain(finding);
    // The permission hook: each red form gives its finding through the full check and through permissionFindings alone,
    // which reads no name list, so each is red whether or not the pins forbid the name; the argument is held by tokens.
    const handlerRun = (calls: string) => `pub fn run() {\n    tauri::Builder::default()\n        .plugin(tauri_plugin_http::init())\n${calls}        .manage(S)\n        .run(tauri::generate_context!())\n        .expect("e");\n}\n`;
    const handlerCall = (argument: string) => `        .${PERMISSION_HOOK}(${argument})\n`;
    const deny = handlerRun(handlerCall(PERMISSION_ANSWER));
    const permission = (source: string, run: string) => permissionFindings({ "src-tauri/src/lib.rs": source }, run.split("\n"));
    const permissionRed = (source: string, run: string, finding: string) => {
      expect(unacceptedFindings({ "src-tauri/src/lib.rs": source }, {})).toContain(finding);
      expect(permission(source, run)).toEqual([finding]);
    };
    const counted = (inText: number, inCode: number) => `permission: ${PERMISSION_HOOK} ${inText} times in the text, ${inCode} times in the code`;
    const unplaced = "permission: the hook is not one call in run()'s chain";
    permissionRed(handlerRun("") + "// on_permission_request\n", deny, counted(1, 0));
    permissionRed(handlerRun("") + 'const HOOK: &str = "on_permission_request";\n', deny, counted(1, 0));
    permissionRed(handlerRun("") + `fn later(b: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {\n    b.${PERMISSION_HOOK}(${PERMISSION_ANSWER})\n}\n`, deny, unplaced);
    permissionRed(handlerRun(handlerCall(PERMISSION_ANSWER).repeat(2)), handlerRun(handlerCall(PERMISSION_ANSWER).repeat(2)), counted(2, 2));
    const inClosure = handlerRun(`        .setup(|_| {\n            let _ = tauri::Builder::<tauri::Wry>::default().${PERMISSION_HOOK}(${PERMISSION_ANSWER});\n            Ok(())\n        })\n`);
    permissionRed(inClosure, inClosure, unplaced);
    permissionRed(handlerRun("") + `fn window(app: &tauri::App) {\n    let _ = tauri::webview::WebviewWindowBuilder::new(app, "w", tauri::WebviewUrl::default())\n        .${PERMISSION_HOOK}(${PERMISSION_ANSWER})\n        .build();\n}\n`, deny, unplaced);
    // Another answer, with the pinned run edited to match: red by the argument's tokens alone.
    const allow = handlerRun(handlerCall("|_, _| tauri::webview::PermissionResponse::Allow"));
    permissionRed(allow, allow, `permission: the hook's argument is not ${PERMISSION_ANSWER}`);
    // One call in run() equal to its pin gives no finding, and so does that call with a comment and line breaks inside.
    expect(permission(deny, deny)).toEqual([]);
    expect(permission(handlerRun(`        .${PERMISSION_HOOK}(\n            // The one answer.\n            |_, _| /* every kind */ tauri::webview::PermissionResponse::Deny\n        )\n`), deny)).toEqual([]);
    fires('let _ = ("https://iceroot.com/", app.add_capability(cap));', "code: add_capability");
    fires("// app.add_capability(cap)", "text: add_capability");
    fires('Builder::new(concat!("op", "ener"))', "code: concat");
    fires("Builder::new(stringify!(opener))", "macro: stringify!");
    fires('tauri::plugin::Builder::new("opener")', "literal: opener");
    fires("impl<R: Runtime> Plugin<R> for X {}", "code: Plugin");
    fires("std::process::Command::new(x)", "code: process");
    fires("std :: process :: Command :: new(x)", "text: \\bstd\\s*::\\s*process\\b");
    fires("open::that(url)", "code: open::");
    fires("context.runtime_authority_mut().__allow_command(c, e)", "code: __allow_command");
    fires("let c: tauri::Context = x;", "code: Context");
    fires("app.register_uri_scheme_protocol(s, h)", "code: register_uri_scheme_protocol");
    fires('include!(concat!(env!("OUT_DIR"), "/x.rs"));', "macro: include!");
    fires("tauri_build_context!()", "code: tauri_build_context");
    fires("unsafe { f() }", "code: unsafe");
    fires('#[path = "other.rs"] mod other;', 'attribute: # [ path = "" ]');
    fires("mod other;", "module: mod other");
    fires("#[cfg(any())] fn decoy() {}", "attribute: # [ cfg ( any ( ) ) ]");
    fires('#[doc = ".run(tauri::generate_context!())"] fn decoy() {}', 'attribute: # [ doc = "" ]');
    fires('#[link_section = ".init_array"] static S: u8 = 0;', "code: link_section");
    fires("#[derive(Evil)] struct S;", "attribute: # [ derive ( Evil ) ]");
    fires("use tauri::generate_context as context;", "use: use tauri :: generate_context as context ;");
    fires("mod tauri { }", "crate root: mod tauri {");
    fires("let tauri_plugin_opener = 1;", "crate root: let tauri_plugin_opener =");
    fires('std::env::set_var("TAURI_WEBVIEW_AUTOMATION", "true")', "code: set_var");
    fires("let s\u{212A} = 1;", "code: non-ASCII");
    // run()'s literals: only those inside run(), escapes decoded; a changed one differs from the pinned one.
    expect(runLiterals(['fn f() { g(\'x\', "outside"); }\npub fn run() {\n    b.expect("in\\x73ide");\n}\nfn h() { g("after"); }\n'])).toEqual(["inside"]);
    expect(runLiterals(['pub fn run() {\n    b.expect("changed");\n}\n'])).not.toEqual(lexRust('pub fn run() {\n    b.expect("inside");\n}').strings);
    // The navigation hook: one inline plugin of run()'s chain, deciding with nothing the app sources define or a use brings in from outside std, core and alloc, no char literal and no name outside its list, with no let in run() outside it, and no glob use and no self of a use group with no path of its own outside mod tests.
    const chain = (plugins: string) => `pub fn run() {\n    tauri::Builder::default()\n${plugins}        .manage(S)\n        .run(tauri::generate_context!())\n        .expect("e");\n}\n`;
    const nav = (name: string, decision: string, more = "") => `        .plugin(\n            tauri::plugin::Builder::<_, ()>::new("${name}")\n                .on_navigation(${decision})${more}\n                .build(),\n        )\n`;
    const navigation = (source: string) => navigationFindings({ "src-tauri/src/lib.rs": source });
    expect(navigation(chain(nav("app-pages", '|_, url| url.scheme() == "tauri"')))).toEqual([]);
    expect(navigation(chain('        .plugin(tauri::plugin::Builder::new("app-pages").on_navigation(|_, url| url.scheme() == "tauri").build())\n'))).toEqual([]);
    expect(navigation(chain(nav("app-pages", "|_, url| page(url)")) + 'fn page(url: &tauri::Url) -> bool {\n    url.scheme() == "tauri"\n}\n')).toContain("navigation: the decision names page");
    expect(navigation(chain(nav("app-pages", "|_, url| PAGES.contains(&url.as_str())")) + 'static PAGES: [&str; 1] = ["tauri://localhost"];\n')).toContain("navigation: the decision names PAGES");
    expect(navigation(chain(nav("app-pages", "|_, _| {\n                    fn inner() -> bool {\n                        true\n                    }\n                    inner()\n                }")))).toContain("navigation: fn in the decision");
    expect(navigation(chain(nav("app-pages", "|_, url| url.as_str().starts_with('b')")))).toContain("navigation: a char literal in the decision");
    expect(navigation(chain(nav("app-pages", "move |_, url| decide(url)")).replace("pub fn run() {\n", "pub fn run() {\n    let decide = page;\n") + 'fn page(url: &tauri::Url) -> bool {\n    url.scheme() == "tauri"\n}\n')).toContain("navigation: a let binding in run() outside the hook");
    expect(navigation(chain(nav("app-pages", "|_, url| r#match(url)")) + 'fn r#match(url: &tauri::Url) -> bool {\n    url.scheme() == "tauri"\n}\n')).toEqual(["navigation: the decision names match", "navigation: match is not an allowed token of the decision"]);
    expect(navigation(chain(nav("app-pages", '|_, url| url.scheme() == format!("{PAGE}")')) + 'const PAGE: &str = "tauri";\n')).toEqual(["navigation: format is not an allowed token of the decision"]);
    expect(navigation(chain(nav("app-pages", "|_, url| Gate == *url")) + 'enum Pages {\n    Gate,\n}\nuse Pages::Gate;\nimpl PartialEq<tauri::Url> for Pages {\n    fn eq(&self, url: &tauri::Url) -> bool {\n        url.scheme() == "tauri"\n    }\n}\n')).toEqual(["navigation: the decision names Gate", "navigation: Gate is not an allowed token of the decision"]);
    expect(navigation(chain(nav("app-pages", '|_, url| url.scheme() == "tauri" && std::env::current_dir().map(|d| d.ends_with("pages")).unwrap_or(false)')))).toEqual(["navigation: current_dir is not an allowed token of the decision"]);
    expect(navigation(chain(nav("app-pages", '|_, url| url.host_str() == Some("localhost")')) + "enum Host {\n    Some(&'static str),\n}\nuse Host::Some;\nimpl<'a> PartialEq<Host> for Option<&'a str> {\n    fn eq(&self, _: &Host) -> bool {\n        true\n    }\n}\n")).toEqual(["navigation: the decision names Some"]);
    expect(navigation(chain(nav("app-pages", "|_, url| OS == *url")) + "enum Pages {\n    OS,\n}\nuse Pages::*;\nstatic FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);\nimpl PartialEq<tauri::Url> for Pages {\n    fn eq(&self, _: &tauri::Url) -> bool {\n        FLAG.load(std::sync::atomic::Ordering::Relaxed)\n    }\n}\n")).toEqual(["navigation: a glob use outside mod tests"]);
    expect(navigation(chain(nav("app-pages", '|_, url| { let origin = url.origin().ascii_serialization(); let own = if tauri::is_dev() { origin == "http://127.0.0.1:5173" } else if std::env::consts::OS == "windows" { origin == "http://tauri.localhost" } else { url.scheme() == "tauri" && matches!(url.host_str(), Some("localhost")) && url.port().is_none() }; own || url.scheme() == "blob" }')) + "const _: () = assert!(true);\n")).toEqual([]);
    expect(navigation(chain(nav("app-pages", '|_, url| { let origin = url.origin().ascii_serialization(); let own = if tauri::is_dev() { origin == "http://127.0.0.1:5173" } else if std::env::consts::OS == "windows" { origin == "http://tauri.localhost" } else { url.scheme() == "tauri" && matches!(url.host_str(), Some("localhost")) && url.port().is_none() }; own || url.scheme() == "blob" }')) + "use std::env;\n")).toEqual([]);
    expect(navigation(chain(nav("app-pages", '|_, url| url.scheme() == "tauri" || OS == *url')) + "mod tests {\n    pub enum Pages {\n        OS,\n    }\n}\nuse tests::Pages::OS;\n")).toEqual(["navigation: the decision names OS"]);
    expect(navigation(chain(nav("app-pages", '|_, url| std::env::consts::OS == "windows" || url.scheme() == "tauri"')) + "use std::env::{{self}};\n")).toEqual(["navigation: a self member of a use group with no path of its own"]);
    expect(navigation(chain(nav("app-pages", '|_, url| url.scheme() == "tauri" || OS == *url')) + "use tauri::alloc::{{self}};\nuse alloc::OS;\n")).toEqual(["navigation: a self member of a use group with no path of its own"]);
    expect(navigation(chain(nav("app-pages", "|_, _| true") + nav("more-pages", "|_, _| true")))).toContain("navigation: on_navigation 2 times, plugin builder 2 times");
    expect(navigation(chain("") + "fn decoy(b: tauri::webview::WebviewBuilder<tauri::Wry>) -> tauri::webview::WebviewBuilder<tauri::Wry> {\n    b.on_navigation(|_| true)\n}\n")).toContain("navigation: on_navigation 1 times, plugin builder 0 times");
    expect(navigation(chain('        .plugin(tauri::plugin::Builder::<_, ()>::new("app-script").js_init_script("x").build())\n'))).toContain("navigation: on_navigation 0 times, plugin builder 1 times");
    expect(navigation(chain(nav("window", "|_, _| true")))).toContain("navigation: the plugin takes the name window");
    expect(navigation(chain(nav("opener", "|_, _| true")))).toContain("navigation: the plugin takes the name opener");
    expect(navigation(chain(nav("app-pages", "|_, _| true", '\n                .js_init_script("x")')))).toContain("navigation: the plugin calls more than new, the hook and build");
    expect(navigation(chain('        .setup(|app| {\n            let _ = tauri::plugin::Builder::<_, ()>::new("app-pages").on_navigation(|_, _| true).build();\n            Ok(())\n        })\n'))).toContain("navigation: the hook is not one plugin in run()'s chain");
    expect(navigation(chain('        .plugin(wrap(tauri::plugin::Builder::<_, ()>::new("app-pages").on_navigation(|_, _| true).build()))\n'))).toContain("navigation: the hook is not one plugin in run()'s chain");
    expect(navigation(chain("") + 'fn nav() {\n    let _ = x.plugin(tauri::plugin::Builder::<_, ()>::new("app-pages").on_navigation(|_, _| true).build());\n}\n')).toContain("navigation: the hook is not one plugin in run()'s chain");
    // A first line that rustc removes is not read as code and is a finding; main.rs's inner attribute is kept.
    expect(unacceptedFindings({ "src-tauri/src/lib.rs": "#!/usr/bin/env process\nfn f() {}\n", "src-tauri/src/main.rs": '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]\nfn main() {}\n' }, {})).toEqual(["first line: src-tauri/src/lib.rs starts with #! and is not an inner attribute"]);
    // A source that lexRust may read differently from rustc gives lexical findings, returned before any source is lexed.
    const lexical = (source: string) => unacceptedFindings({ "src-tauri/src/lib.rs": source }, {});
    expect(lexical("fn f<'a>(s: &'a str) -> &'a str {\n    // caf\u00e9\u00a0\n    let _ = ('a', b'b', r#\"c\"#, b\"d\", 1u8);\n    s\n}\nmod tests {\n    const T: &str = \"caf\u00e9\";\n}\n")).toEqual([]);
    expect(lexical('fn f() {\n    vec!["a"r"x\\" y"];\n}\n')).toEqual(["lexical: src-tauri/src/lib.rs holds a literal suffix or a lifetime before a quote or #"]);
    expect(lexical("fn f() {\n    vec!['a'r\"x\\\" y\"];\n}\n")).toEqual(["lexical: src-tauri/src/lib.rs holds a literal suffix or a lifetime before a quote or #"]);
    expect(lexical("fn f() {\n    vec!['r\"x\\\" y\"];\n}\n")).toEqual(["lexical: src-tauri/src/lib.rs holds a literal suffix or a lifetime before a quote or #"]);
    expect(lexical('const W: &str = "win\\\n\u00a0dows";\n')).toEqual(["lexical: src-tauri/src/lib.rs holds a backslash and a line break inside a literal", "lexical: src-tauri/src/lib.rs holds a character other than printable ASCII, tab, CR or LF outside comments"]);
    expect(lexical('const W: &str = "caf\u00e9";\n')).toEqual(["lexical: src-tauri/src/lib.rs holds a character other than printable ASCII, tab, CR or LF outside comments"]);
    expect(lexical("fn f() {\n    'mod tests { \"\u00e9\" }\n}\n")).toEqual(["lexical: src-tauri/src/lib.rs holds a character other than printable ASCII, tab, CR or LF outside comments"]);
    expect(lexical('const C: &core::ffi::CStr = c"\\xE9";\nconst R: &core::ffi::CStr = cr"x";\n')).toEqual(["lexical: src-tauri/src/lib.rs holds a C string literal"]);
    // Code that only resembles a forbidden form (`File::open`, a grouped `use`) gives no finding.
    expect(rustFindings(['use std::fs::{self, File};\nfn f(p: &str) { let _ = File::open(p); }'])).toEqual([]);
  });

  test("build.rs only runs the default Tauri build", () => {
    // Extra statements could override TAURI_CONFIG or replace files used by generate_context!.
    // tauri-build 2.8.1 links the Windows manifest to all targets, including integration tests.
    // A second manifest would conflict with the Common Controls 6 resource from Tauri.
    expect(read("src-tauri/build.rs")).toBe(BUILD_RS.join("\n"));
    expect(read("src-tauri/build.rs")).toBe(pins.text["src-tauri/build.rs"].join("\n"));
  });

  test("main.rs is exactly the pinned entry point", () => {
    expect(read("src-tauri/src/main.rs")).toBe(pins.text["src-tauri/src/main.rs"].join("\n"));
  });

  test("the context is generated once, without arguments, by the pinned run()", () => {
    const text = pins.rust.appSources.map(read);
    const code = text.map(lexRust).map(file => file.code).join("\n");
    const all = tokens(code);
    const run = rustTokens(pins.rust.run.join("\n"));
    // In the text as well as the code, and with or without `!`: `generate_context!` takes a config
    // path, `capabilities = [..]` (a file of the same identifier replaces a listed one), `assets`,
    // `test` and a root path (tauri-macros-2.7.3 src/context.rs:16-123).
    expect(text.join("\n").match(/\bgenerate_context\b/g)).toEqual(["generate_context"]);
    expect(findAll(all, ["fn", "run"])).toHaveLength(1);
    const start = findAll(all, rustTokens("pub fn run() {"));
    expect(start).toHaveLength(1);
    expect(all.slice(start[0], closing(all, start[0] + 5))).toEqual(run);
    // And its literals, which the token comparison does not see.
    expect(runLiterals(text)).toEqual(lexRust(pins.rust.run.join("\n")).strings);
    // Every registration is in that chain: the word also covers `tauri::plugin::Builder`,
    // `use tauri::plugin` and `AppHandle::plugin`.
    expect(all.filter(token => token === "plugin")).toEqual(run.filter(token => token === "plugin"));
  });

  test("no Rust source reaches the context, the authority, the plugin store or a process another way", () => {
    expect(rustFindings(['#[cfg(target_os = "android")] fn f() {}'])).not.toEqual([]);
    expect(unacceptedFindings(appSources(), pins.rust.acceptedFindings)).toEqual([]);
  });

  test("an accepted finding is found in the one source that names it, and in no other", () => {
    const source = 'fn main() {\n    std::env::remove_var("X");\n}\n';
    const plain = "fn main() {}\n";
    const finding = ["code: remove_var", "text: remove_var"];
    expect(unacceptedFindings({ "a.rs": source, "b.rs": plain }, { "a.rs": finding })).toEqual([]);
    expect(unacceptedFindings({ "a.rs": source, "b.rs": plain }, {})).toEqual(expect.arrayContaining(finding));
    expect(unacceptedFindings({ "a.rs": plain, "b.rs": plain }, { "a.rs": finding })).not.toEqual([]);
    expect(unacceptedFindings({ "a.rs": source, "b.rs": source }, { "a.rs": finding })).not.toEqual([]);
    expect(unacceptedFindings({ "a.rs": source, "b.rs": plain }, { "b.rs": finding })).not.toEqual([]);
  });

  test("Rust is compiled only from the pinned tracked sources", () => {
    // `#[path]`, `include!` and out-of-line `mod` declarations are findings above; the files
    // themselves, in any letter case, are listed here. A test-only source is an integration test
    // under src-tauri/tests, which cargo builds only for `cargo test`.
    // The vendored SDK tree's sources are the dependencies' (pins.vendored, VENDORED_ROOT), not the app's.
    expect(ownPaths.filter(path => /\.rs$/i.test(path))).toEqual([...pins.rust.appSources, ...pins.rust.testOnlySources].sort());
    // Every file on disk under src-tauri/src and src-tauri/tests, of any kind, tracked or not.
    expect(list("src-tauri/src", true).map(path => `src-tauri/src/${path}`)).toEqual(pins.rust.appSources.filter(path => path.startsWith("src-tauri/src/")));
    const tests = list("src-tauri", false).includes("tests") ? list("src-tauri/tests", true).map(path => `src-tauri/tests/${path}`) : [];
    expect(tests).toEqual(pins.rust.testOnlySources);
    expect(isTestOnlySource("src-tauri/tests/guards.rs") && !isTestOnlySource("src-tauri/src/guards.rs") && !isTestOnlySource("src-tauri/tests/a/b.rs")).toBe(true);
  });

  test("the checks read every Rust source file, lib.rs and main.rs among them", () => {
    expect(diskSources()).toEqual(expect.arrayContaining(["src-tauri/src/lib.rs", "src-tauri/src/main.rs"]));
  });

  test("no Rust source enables a capability at run time", () => {
    expect(diskSources().map(path => lineCode(read(path))).join("\n")).not.toContain("add_capability");
  });

  test("the context is generated once, and the opener plugin's crate is named once, in lib.rs", () => {
    const code = diskSources().map(path => lineCode(read(path))).join("\n");
    expect(code.match(/generate_context!/g)).toEqual(["generate_context!"]);
    // Once Cargo.toml no longer names the opener plugin, no Rust source's text names it, as openerRemnants reads it.
    if (!openerInCargoToml()) {
      expect(openerRemnants(rustSourceTexts())).toEqual([]);
      return;
    }
    expect(code.match(/tauri_plugin_opener/g)).toEqual(["tauri_plugin_opener"]);
    expect(lineCode(read("src-tauri/src/lib.rs"))).toContain("tauri_plugin_opener");
  });

  test("the opener plugin is registered once, without its click script", () => {
    // Its default script sends a `target="_blank"` link, or a link clicked with Ctrl or Shift, to
    // `open_url`. The crate is named once, in this chain: no `init()`, no `Builder::default()`, no
    // second registration and no later setting of the script.
    // Once Cargo.toml no longer names the plugin, lib.rs's text names it nowhere, as openerRemnants reads it.
    if (!openerInCargoToml()) {
      expect(openerRemnants({ "src-tauri/src/lib.rs": read("src-tauri/src/lib.rs") })).toEqual([]);
      return;
    }
    const code = lineCode(read("src-tauri/src/lib.rs"));
    expect(code.match(/tauri_plugin_opener/g)).toEqual(["tauri_plugin_opener"]);
    expect(code).toMatch(/\.plugin\(\s*tauri_plugin_opener::Builder::new\(\)\s*\.open_js_links_on_click\(false\)\s*\.build\(\),?\s*\)/);
  });
});

describe("the configuration", () => {
  test("tauri.conf.json is exactly the pinned configuration", () => {
    // Every key, since each one Tauri reads is a known one (its config structs deny unknown fields).
    // The structure function holds what no pins edit may change; the pinned value holds the rest.
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(tauriConfProblems(conf)).toEqual([]);
    expect(conf).toEqual(pins.json["src-tauri/tauri.conf.json"]);
  });

  test("the app enables the pinned capabilities, and no other", () => {
    // With a non-empty list, only the listed or inlined capabilities are enabled. A platform file
    // (`tauri.windows.conf.json`, `Tauri.linux.toml` and the like) would be merged over this list, and
    // `generate_context!` can take capabilities of its own.
    const enabled = member(JSON.parse(read("src-tauri/tauri.conf.json")), "app", "security", "capabilities");
    expect(enabled).toEqual(member(pins.json["src-tauri/tauri.conf.json"], "app", "security", "capabilities"));
    // Each enabled identifier is one capability file's, and each capability file is enabled.
    expect(listAt(enabled).sort()).toEqual(Object.values(pins.capabilities).map(capability => String(capability.identifier)).sort());
    expect(listAt(enabled)).toHaveLength(Array.isArray(enabled) ? enabled.length : -1);
    expect(list("src-tauri", false).filter(name => /^tauri(\.[^/]*)?\.(json5?|toml)$/i.test(name)).map(name => `src-tauri/${name}`)).toEqual(
      pins.tree.tauriConfigs.filter(path => /^src-tauri\/[^/]+$/.test(path))
    );
    const code = lineCode(read("src-tauri/src/lib.rs"));
    expect(code.match(/generate_context!/g)).toEqual(["generate_context!"]);
    expect(code).toContain(".run(tauri::generate_context!())");
  });

  test("main.json is exactly the pinned capability", () => {
    // Every field but the description, the identifier first: with it renamed, a second file could
    // take the name `main`. A top-level `capabilities` key turns the file into a list whose own
    // top-level fields are ignored (tauri-utils-2.10.2 src/acl/capability.rs:293-304); `remote`,
    // `webviews`, `local`, `platforms` or a wider `windows` would widen it.
    const { description, ...capability } = JSON.parse(read("src-tauri/capabilities/main.json"));
    expect(typeof description === "string" && description !== "").toBe(true);
    expect(capability).toEqual(pins.capabilities["main.json"]);
  });

  test("each capability file is exactly its pinned capability, apart from its description", () => {
    // The whole object, and the structure function's rules on its keys, windows, permissions and
    // scopes. A URL scope is matched as a glob pattern; an entry without `app` matches only a request
    // that names no application.
    expect(list("src-tauri/capabilities", true)).toEqual(Object.keys(pins.capabilities).sort());
    for (const [file, pinned] of Object.entries(pins.capabilities)) {
      const value = JSON.parse(read(`src-tauri/capabilities/${file}`));
      expect(capabilityProblems(file, value), file).toEqual([]);
      const { description, ...capability } = value;
      expect(typeof description === "string" && description !== "", file).toBe(true);
      expect(capability, file).toEqual(pinned);
    }
  });

  test("Cargo.toml is exactly the pinned manifest", () => {
    // The whole file, compared with its pinned lines; the structure functions refuse what no pins
    // edit may add. A new dependency's build script can set `DEP_*_PERMISSION_FILES_PATH` for a plugin
    // name (tauri-utils-2.10.2 src/acl/build.rs:136-164), so each new line is a reviewed pins change.
    const text = read("src-tauri/Cargo.toml");
    expect(cargoTomlProblems(text)).toEqual([]);
    expect(text).toBe(pins.text["src-tauri/Cargo.toml"].join("\n"));
  });

  test("vite.config.ts and tsconfig.json are exactly the pinned text", () => {
    const vite = read("vite.config.ts");
    const tsconfig = read("tsconfig.json");
    expect(viteConfigProblems(vite)).toEqual([]);
    expect(tsconfigProblems(tsconfig)).toEqual([]);
    expect(vite).toBe(pins.text["vite.config.ts"].join("\n"));
    expect(tsconfig).toBe(pins.text["tsconfig.json"].join("\n"));
  });

  test("package.json runs no script around the Tauri CLI beside the pinned ones, and overrides nothing", () => {
    const manifest = JSON.parse(read("package.json"));
    const pinned = pins.json["package.json"];
    expect(packageJsonProblems(manifest, pins.npmLock.fileSources)).toEqual([]);
    expect(Object.keys(manifest)).toEqual(Object.keys(pinned));
    expect(manifest).toEqual(pinned);
    // Once Cargo.toml no longer names the opener plugin, package.json names neither its npm package nor its crate.
    if (!openerInCargoToml()) expect(openerRemnants({ "package.json": read("package.json") })).toEqual([]);
  });
});

describe("the locks", () => {
  test("Cargo.lock locks every crate from crates.io with a checksum, and the pinned Tauri crates", () => {
    const pinned = pins.cargoLock;
    const [header, ...blocks] = read("src-tauri/Cargo.lock").split("\n[[package]]\n");
    expect(header).toBe(pinned.header.join("\n"));
    const crates = blocks.map(block => {
      const fields: Record<string, string> = {};
      const dependencies: string[] = [];
      const unknown: string[] = [];
      let inDependencies = false;
      for (const line of block.split("\n").filter(line => line !== "")) {
        const field = /^(name|version|source|checksum) = "([^"]*)"$/.exec(line);
        const dependency = /^ "([^"]+)",$/.exec(line);
        if (inDependencies && line === "]") inDependencies = false;
        else if (inDependencies && dependency) dependencies.push(dependency[1].split(" ")[0]);
        else if (!inDependencies && line === "dependencies = [") inDependencies = true;
        else if (!inDependencies && field && !(field[1] in fields)) fields[field[1]] = field[2];
        else unknown.push(line);
      }
      return { fields, dependencies, unknown };
    });
    // Only `[[package]]` entries with these four fields and their dependencies: no `[[patch.unused]]`
    // or `[metadata]` section, no `replace`.
    expect(crates.flatMap(crate => crate.unknown.map(line => `${crate.fields.name}: ${line}`))).toEqual([]);
    // The app and the crates of the vendored SDK tree (`VENDORED_ROOT`) are the crates without a source, each with
    // its pinned dependencies: a path crate is in the lock by name and version only, so the tree's own pin
    // (`vendoredTree`) is what holds their code.
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    expect(crates.filter(crate => !crate.fields.source).map(crate => ({ name: crate.fields.name, version: crate.fields.version, dependencies: crate.dependencies })).sort(byName)).toEqual(
      [{ name: pinned.app.name, version: pinned.app.version, dependencies: pinned.app.dependencies }, ...pinned.local].sort(byName)
    );
    // Every other crate is a crates.io release with a checksum: no path, git or other registry source.
    expect(
      crates
        .filter(crate => crate.fields.source)
        .filter(crate => crate.fields.source !== CRATES_IO || !/^[0-9a-f]{64}$/.test(crate.fields.checksum ?? ""))
        .map(crate => crate.fields.name)
    ).toEqual([]);
    // Only the app depends on the opener plugin, so no crate wraps or re-exports it. Once Cargo.toml no
    // longer names the plugin, the lock names it nowhere: no entry of its own and no dependency on it.
    if (openerInCargoToml()) expect(crates.filter(crate => crate.dependencies.includes("tauri-plugin-opener")).map(crate => crate.fields.name)).toEqual([pinned.app.name]);
    else expect(openerRemnants({ "src-tauri/Cargo.lock": read("src-tauri/Cargo.lock") })).toEqual([]);
    // The crates that build the ACL and the context, run the plugins and parse the capability glob
    // and the `TAURI_CONFIG` merge patch, with their pinned releases.
    expect(
      crates
        .filter(crate => crate.fields.source)
        .filter(crate => pinned.watchedPrefixes.some(prefix => crate.fields.name.startsWith(prefix)) || pinned.watchedNames.includes(crate.fields.name))
        .map(crate => `${crate.fields.name} ${crate.fields.version} ${crate.fields.checksum}`)
        .sort()
    ).toEqual(pinned.watched);
  });

  test("Cargo.lock is exactly the pinned lock, by the SHA-256 of its text", () => {
    expect(sha256(read("src-tauri/Cargo.lock"))).toBe(pins.sha256["src-tauri/Cargo.lock"]);
  });

  test("package-lock.json installs registry packages with integrity, the pinned install scripts and one Tauri CLI", () => {
    const pinned = pins.npmLock;
    const lock: { packages: Record<string, NpmLockEntry> } = JSON.parse(read("package-lock.json"));
    expect(Object.keys(lock)).toEqual(pinned.topKeys);
    const entries = Object.entries(lock.packages);
    expect(entries[0][0]).toBe("");
    // `npm ci` checks every package against its integrity; a link or workspace entry has none.
    expect(
      entries
        .slice(1)
        .filter(([location, entry]) => {
          const source = location in pinned.fileSources ? entry.resolved === pinned.fileSources[location] : entry.resolved?.startsWith(NPM_REGISTRY);
          return !location.startsWith("node_modules/") || entry.link || !source || !/^sha512-/.test(entry.integrity ?? "");
        })
        .map(([location]) => location)
    ).toEqual([]);
    // arborist runs the scripts of the packages flagged here (@npmcli/arborist lib/arborist/rebuild.js).
    expect(entries.filter(([, entry]) => entry.hasInstallScript).map(([location]) => location)).toEqual(pinned.installScripts);
    // npm links a bin under its last name segment (npm-normalize-package-bin lib/index.js, bin-links
    // lib/link-bins.js); the lock writes plain names, none linked as git, and the bins the build runs
    // come from their pinned packages only.
    expect(lockBinProblems(lock.packages)).toEqual([]);
    expect(lockPinnedBinProblems(lock.packages, pinned.bins)).toEqual([]);
    // The Tauri CLI and its platform binaries come from the registry.
    expect(
      entries.filter(([location, entry]) => location.startsWith(pinned.bins.tauri) && !entry.resolved?.startsWith(`${NPM_REGISTRY}@tauri-apps/`)).map(([location]) => location)
    ).toEqual([]);
  });

  test("package-lock.json is exactly the pinned lock, by the SHA-256 of its text", () => {
    expect(sha256(read("package-lock.json"))).toBe(pins.sha256["package-lock.json"]);
  });

  test("no installed package runs an install script, builds a native addon or links a bin it is not pinned to", () => {
    // arborist also runs `node-gyp rebuild` for a package with a `binding.gyp` and no install script,
    // whether or not the lock flags it (rebuild.js, `isNodeGypPackage`). Packages for other platforms
    // are not installed here and are covered by their integrity only. An installed manifest links the
    // names its `bin` gives, or the files of `directories.bin` when it has no `bin`.
    const lock: { packages: Record<string, NpmLockEntry> } = JSON.parse(read("package-lock.json"));
    const installed = Object.keys(lock.packages).filter(location => location !== "" && fs.existsSync(at(`${location}/package.json`)));
    expect(installed).toContain("node_modules/vitest");
    const manifests = installed.map((location): [string, InstalledManifest] => [location, JSON.parse(readInstalled(`${location}/package.json`))]);
    const found = manifests.flatMap(([location, manifest]) => {
      const scripts = ["preinstall", "install", "postinstall"].filter(event => manifest.scripts?.[event]).map(event => `${location} ${event}`);
      const gyp = manifest.gypfile !== false && fs.existsSync(at(`${location}/binding.gyp`)) ? [`${location} binding.gyp`] : [];
      return [...scripts, ...gyp];
    });
    expect(found.filter(entry => !pins.npmLock.installScripts.some(location => entry.startsWith(`${location} `)))).toEqual([]);
    expect(installedBinProblems(manifests)).toEqual([]);
    expect(installedPinnedBinProblems(manifests, pins.npmLock.bins)).toEqual([]);
  });
});

describe("the release workflow", () => {
  test("the release workflow runs the pinned Tauri commands and sets no build environment", () => {
    // Read only: the workflow is owned by the CI maintainers. `TAURI_CONFIG` and the CLI's `--config`
    // merge over the configuration in tauri-build, the macro and the CLI (tauri-build-2.7.3
    // src/lib.rs:681-684, tauri-codegen-2.7.3 src/lib.rs:85-89); `TAURI_APP_PATH` and the like choose
    // the app; `CARGO_*`, `RUSTFLAGS` (`--cfg dev` makes a release build load `devUrl`, tauri-2.12.4
    // src/manager/mod.rs:345-348), `RUSTC*` and `RUSTUP_*` change the compile; `DEP_*` replaces a plugin's
    // permissions; `NODE_OPTIONS` and `npm_config_*` change the Node side. The structure functions hold
    // the YAML line forms, the command lines, the action references, the step keys and the runners;
    // the shell text inside a run value is not parsed.
    const pinned = pins.workflow;
    const text = read(".github/workflows/production.yml");
    expect(workflowProblems(text)).toEqual([]);
    const lines = text.split("\n").map(line => line.trim());
    expect(lines.filter(line => /(?<![\w-])tauri\b/i.test(line))).toEqual(pinned.tauriLines);
    // The one merged config is written here, with the sign command only.
    expect(lines.filter(line => line.includes("windows-signing.json") || line.includes("$command"))).toEqual(pinned.signingLines);
    const lower = text.toLowerCase();
    expect(pinned.forbiddenWords.filter(word => lower.includes(word))).toEqual([]);
    expect(lower.split("--config").length - 1).toBe(pinned.configFlags);
    // The actions by name (their pinned commits are in the digest): an action can write the job
    // environment too. The checkout takes no inputs, so it checks out the commit these tests ran on
    // rather than another ref or repository.
    const actions = lines.filter(line => /^(-\s+)?uses:/.test(line));
    expect([...new Set(actions.map(line => line.replace(/^(-\s+)?uses:\s*/, "").split("@")[0]))].sort()).toEqual(pinned.actions);
    expect(lines.filter((line, index) => line.includes("actions/checkout@") && /^with:/.test(lines[index + 1]))).toEqual([]);
    // The pinned writes to the job environment.
    expect(lines.filter(line => line.toLowerCase().includes("github_env"))).toEqual(pinned.githubEnvLines);
    // Every variable an `env:` block sets is a pinned one, and no block is an inline map or expression.
    const names: string[] = [];
    const raw = text.split("\n");
    raw.forEach((line, index) => {
      const env = /^(\s*)(-\s+)?env:(.*)$/.exec(line);
      if (!env) return;
      if (env[3].trim() !== "") names.push(`inline: ${env[3].trim()}`);
      const own = env[1].length + (env[2] ?? "").length;
      let keyIndent = -1;
      for (const next of raw.slice(index + 1)) {
        if (next.trim() === "") continue;
        const indent = next.length - next.trimStart().length;
        if (indent <= own) break;
        if (keyIndent < 0) keyIndent = indent;
        if (indent === keyIndent) names.push(next.trim().split(":")[0]);
      }
    });
    expect([...new Set(names)].sort()).toEqual(pinned.envNames);
  });

  test("the release workflow is exactly the pinned workflow, by the SHA-256 of its text", () => {
    expect(sha256(read(".github/workflows/production.yml"))).toBe(pins.sha256[".github/workflows/production.yml"]);
  });
});

/** A path segment Windows cannot create, or creates under another name. */
const invalidOnWindows = (segment: string) =>
  segment === "" ||
  /[<>:"|?*\\\x00-\x1f]/.test(segment) ||
  /[. ]$/.test(segment) ||
  /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\.|$)/i.test(segment);

// ---------------------------------------------------------------------------------------------
// Fixtures for the structural rules: each file in the form these rules accept, held here so that
// the firing forms below do not depend on the files or the pins.

const CONF_FIXTURE = {
  $schema: "https://schema.tauri.app/config/2",
  productName: "IceRoot Wallet",
  version: "0.1.0",
  identifier: "network.iceroot.wallet",
  build: { beforeDevCommand: "npm run dev", devUrl: "http://127.0.0.1:5173", beforeBuildCommand: "npm run build", frontendDist: "../dist" },
  app: {
    windows: [{ label: "main", title: "IceRoot Wallet", width: 1280, height: 800, minWidth: 1000, minHeight: 640, backgroundColor: "#07121b" }],
    security: {
      capabilities: ["main", "website"],
      csp: CSP,
      devCsp: DEV_CSP,
      headers: { "Permissions-Policy": PERMISSIONS_POLICY_DENIALS.map(name => `${name}=()`) }
    }
  },
  bundle: {
    active: true, targets: ["app", "dmg"], icon: ["icons/32x32.png", "icons/icon.ico"],
    publisher: "Publisher", category: "Finance", shortDescription: "Short.", longDescription: "Long.", license: "Apache-2.0", licenseFile: BUNDLE_LICENSE_FILE,
    linux: BUNDLE_LINUX, macOS: { minimumSystemVersion: "11.0", hardenedRuntime: true }, windows: BUNDLE_WINDOWS
  }
};
interface ConfFixture {
  [key: string]: unknown;
  identifier: string;
  productName: string;
  build: Record<string, string>;
  app: {
    [key: string]: unknown;
    windows: Record<string, unknown>[];
    security: { [key: string]: unknown; capabilities: unknown[]; csp?: unknown; devCsp?: unknown; headers?: unknown };
  };
  bundle: Record<string, unknown>;
}
interface ScopeFixture {
  [key: string]: unknown;
  url: string;
}
interface PermissionFixture {
  [key: string]: unknown;
  identifier: string;
  allow: ScopeFixture[];
}
interface CapabilityFixture {
  [key: string]: unknown;
  windows: unknown;
  permissions: (string | PermissionFixture)[];
}
const CARGO_FIXTURE = [
  "[package]",
  'name = "iceroot-wallet"',
  'version = "0.1.0"',
  'description = "IceRoot desktop wallet shell"',
  'authors = ["IceRoot"]',
  'edition = "2021"',
  'license = "Apache-2.0"',
  "# A comment line.",
  'rust-version = "1.88"',
  "",
  "[lib]",
  'name = "iceroot_wallet_lib"',
  'crate-type = ["staticlib", "cdylib", "rlib"]',
  "",
  "[build-dependencies]",
  'tauri-build = { version = "=2.6.3", features = [] }',
  "",
  "[dependencies]",
  'serde = { version = "1", features = ["derive"] }',
  'serde_json = "1"',
  'tauri = { version = "=2.11.6", features = [] }',
  'tempfile = "3"',
  'tauri-plugin-http = "=2.7.0"',
  'tauri-plugin-opener = "=2.5.5"',
  ""
].join("\n");
const VITE_CSS_LINE = "  test: { css: { include: [/wallet-flows\\.css$/, /profile-flows\\.css$/, /website-link\\.css$/] } }";
const VITE_FIXTURE = [
  '/// <reference types="vitest/config" />',
  'import { defineConfig } from "vite";',
  'import react from "@vitejs/plugin-react";',
  "",
  "export default defineConfig({",
  "  plugins: [react()],",
  "  // A comment line.",
  "  clearScreen: false,",
  '  server: { host: "127.0.0.1", port: 5173, strictPort: true },',
  '  envPrefix: ["VITE_", "TAURI_ENV_*"],',
  "  // test runs.",
  '  build: { target: "safari14" },',
  VITE_CSS_LINE,
  "});",
  ""
].join("\n");
const TSCONFIG_FIXTURE = [
  "{",
  '  "compilerOptions": {',
  '    "target": "ES2022",',
  '    "useDefineForClassFields": true,',
  '    "lib": ["ES2022", "DOM", "DOM.Iterable"],',
  '    "module": "ESNext",',
  '    "skipLibCheck": true,',
  '    "moduleResolution": "Bundler",',
  '    "allowImportingTsExtensions": true,',
  '    "resolveJsonModule": true,',
  '    "isolatedModules": true,',
  '    "noEmit": true,',
  '    "jsx": "react-jsx",',
  '    "strict": true,',
  '    "noUnusedLocals": true,',
  '    "noUnusedParameters": true,',
  '    "noFallthroughCasesInSwitch": true',
  "  },",
  '  "include": ["src", "vite.config.ts"]',
  "}",
  ""
].join("\n");
interface PackageFixture {
  [key: string]: unknown;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}
const PACKAGE_FIXTURE = {
  name: "iceroot-wallet-preview",
  private: true,
  license: "Apache-2.0",
  version: "0.1.0",
  type: "module",
  scripts: PACKAGE_SCRIPTS,
  dependencies: {
    "@tauri-apps/api": "2.11.1",
    "@tauri-apps/plugin-opener": "2.5.5",
    react: "^19.3.0"
  },
  devDependencies: { "@tauri-apps/cli": "2.11.1", typescript: "^7.0.2", vite: "^8.3.1", vitest: "^5.0.2" }
};
const FIXTURE_FILE_SOURCES: Record<string, string> = {};
const WORKFLOW_FIXTURE = [
  "name: Release fixture",
  "",
  "on:",
  "  push:",
  "    branches: [prod]",
  "",
  "concurrency:",
  "  group: desktop-production-${{ github.ref }}",
  "  cancel-in-progress: true",
  "",
  "jobs:",
  "  production-merge:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - name: Require the merged pull request",
  "        env:",
  "          GH_TOKEN: ${{ github.token }}",
  "        shell: bash",
  "        run: |",
  "          set -euo pipefail",
  '          gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls"',
  "",
  "  verify:",
  "    needs: production-merge",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 25",
  "    steps:",
  "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4",
  "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4",
  "        with:",
  "          node-version: '22.21.1'",
  "          cache: npm",
  "      - run: npm ci --no-audit --no-fund",
  "      - name: Verify shared design tokens",
  "        run: node src/design-system/verify.mjs wallet",
  "",
  "  macos-release:",
  "    needs: [verify, signing-status]",
  "    runs-on: macos-14",
  "    steps:",
  "      - name: Compile universal desktop application",
  "        run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle",
  "      - name: Prepare notarization key",
  "        run: |",
  "          umask 077",
  '          echo "APPLE_API_KEY_PATH=$RUNNER_TEMP/AuthKey.p8" >> "$GITHUB_ENV"',
  "      - name: Remove temporary private key",
  "        if: always()",
  '        run: rm -f "$RUNNER_TEMP/AuthKey.p8"',
  "",
  "  windows-release:",
  "    needs: [verify, signing-status]",
  "    runs-on: windows-2022",
  "    steps:",
  "      - name: Compile Windows application",
  "        run: npm run tauri -- build --ci --no-bundle",
  "      - name: Configure Windows signing",
  "        shell: pwsh",
  "        run: |",
  "          $command = @{cmd = $signtool; args = @('sign', '/v', '/fd', 'SHA256', '/tr', 'http://timestamp.acs.microsoft.com', '/td', 'SHA256', '/dlib', $dlib, '/dmdf', $meta, '/d', 'IceRoot Wallet', '%1')}",
  `          ${SIGNING_WRITER_LINE}`,
  "      - name: Bundle signed Windows installers",
  "        run: npm run tauri -- bundle --ci --bundles nsis,msi --config .github/scripts/windows-signing.json",
  "",
  "  linux-release:",
  "    needs: [verify, signing-status]",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 35",
  "    steps:",
  "      - run: npm run tauri -- build --ci --bundles deb,rpm,appimage",
  "      - name: Sign Linux artifact manifest",
  "        shell: bash",
  "        run: |",
  "          set -euo pipefail",
  '          export GNUPGHOME="$RUNNER_TEMP/iceroot-gnupg"',
  ""
].join("\n");
const LOCK_FIXTURE: Record<string, NpmLockEntry> = {
  "": {},
  "node_modules/@bramus/specificity": { bin: { specificity: "bin/cli.js" } },
  "node_modules/@tauri-apps/cli": { bin: { tauri: "tauri.js" } },
  "node_modules/lz-string": { bin: { "lz-string": "bin/bin.js" } },
  "node_modules/typescript": { bin: { tsc: "bin/tsc", tsserver: "bin/tsserver" } },
  "node_modules/vite": { bin: { vite: "bin/vite.js" } },
  "node_modules/vitest": { bin: { vitest: "vitest.mjs" } }
};
const INSTALLED_FIXTURE: [string, InstalledManifest][] = [
  ["node_modules/@tauri-apps/cli", { name: "@tauri-apps/cli", bin: { tauri: "tauri.js" } }],
  ["node_modules/lz-string", { name: "lz-string", bin: { "lz-string": "bin/bin.js" } }],
  ["node_modules/nanoid", { name: "nanoid", bin: "bin/nanoid.cjs" }],
  ["node_modules/typescript", { name: "typescript", bin: { tsc: "bin/tsc", tsserver: "bin/tsserver" } }],
  ["node_modules/vite", { name: "vite", bin: { vite: "bin/vite.js" } }],
  ["node_modules/vitest", { name: "vitest", bin: { vitest: "vitest.mjs" } }],
  ["node_modules/zz-plain", { name: "zz-plain" }]
];

/** `text` with `from`, which occurs exactly once, replaced by `to`. */
function once(text: string, from: string, to: string): string {
  const index = text.indexOf(from);
  if (index < 0 || text.indexOf(from, index + 1) >= 0) throw new Error(`not found exactly once: ${from}`);
  return text.slice(0, index) + to + text.slice(index + from.length);
}

describe("the tree, and the structural rules", () => {
  test("every tracked path checks out as the same regular file on Windows, macOS and Linux", () => {
    // These checks run on a Windows checkout, the release builds on Linux and macOS ones. A symlink
    // or submodule checks out as other content on Windows; of two paths that differ in letter case
    // only one exists on Windows, and Tauri reads capability files by a case-sensitive extension
    // (tauri-utils-2.10.2 src/acl/build.rs:227-232); Windows skips a path it cannot create.
    expect(tracked.length).toBeGreaterThan(0);
    expect(tracked.filter(entry => !["100644", "100755"].includes(entry.mode) || entry.stage !== "0").map(entry => `${entry.mode} ${entry.stage} ${entry.path}`)).toEqual([]);
    const spellings = new Map<string, string>();
    const twins: string[] = [];
    for (const path of trackedPaths) {
      const segments = path.split("/");
      segments.forEach((_, index) => {
        const prefix = segments.slice(0, index + 1).join("/");
        const known = spellings.get(prefix.toLowerCase());
        if (known === undefined) spellings.set(prefix.toLowerCase(), prefix);
        else if (known !== prefix) twins.push(`${known} ${prefix}`);
      });
    }
    expect(twins).toEqual([]);
    expect(trackedPaths.filter(path => path.length > 240 || path.split("/").some(invalidOnWindows))).toEqual([]);
  });

  // On Windows the first full SDK read on a new checkout can take more than five seconds.
  test("the tracked native, CI and build-tool files are exactly the pinned sets", { timeout: 30_000 }, async () => {
    /** Tracked paths with a segment that matches `pattern`. */
    const named = (pattern: RegExp) => ownPaths.filter(path => path.split("/").some(segment => pattern.test(segment)));
    const t = pins.tree;
    // src-tauri: tauri-build parses every file under `capabilities/` (`./capabilities/**/*`,
    // tauri-build-2.7.3 src/acl.rs:437-454), reads `permissions/` as the app's own, and merges a
    // platform file (`tauri.linux.conf.json` and the like) over tauri.conf.json.
    expect(trackedPaths.filter(path => path.toLowerCase().startsWith("src-tauri/") && !/^src-tauri\/icons\/[^/]+\.(png|ico|icns)$/.test(path))).toEqual(t.srcTauri);
    // A second workflow would build and sign with the repository's secrets.
    expect(trackedPaths.filter(path => path.toLowerCase().startsWith(".github/"))).toEqual(t.github);
    // A Cargo workspace or a Cargo config (`[env]`, `[patch]`, `links` overrides, `rustflags`) above
    // or beside src-tauri, a toolchain file, or a second Tauri app the CLI could pick.
    expect(named(/^cargo\.(toml|lock)$/i)).toEqual(t.cargoFiles);
    expect(toolchainPaths(ownPaths)).toEqual(t.toolchainFiles);
    expect(named(/^tauri(\.[^/]*)?\.(json5?|toml)$/i)).toEqual(t.tauriConfigs);
    // vitest prefers a `vitest.config.*` and vite a `vite.config.js` to vite.config.ts; a second
    // tsconfig changes what `tsc -b` emits and how Vite compiles; `.npmrc` sets npm's registry and
    // scripts; `.gitattributes` and `.gitmodules` change what a checkout writes.
    expect(named(/^vite(st)?\.(config|workspace)(\.|$)/i)).toEqual(t.viteConfigs);
    expect(named(/^[jt]sconfig(\.[^/]*)?\.json$/i)).toEqual(t.tsConfigs);
    expect(named(/^\.(npmrc|gitattributes|gitmodules)$/i)).toEqual(t.checkoutConfigs);
    // Vite runs a PostCSS config it finds in the root, in `vite build` and for the stylesheets these
    // tests load.
    expect(named(/^(\.postcssrc|postcssrc|postcss\.config)(\.|$)/i)).toEqual(t.postcssConfigs);
    // A local action is code the workflow can call by path; none is tracked anywhere.
    expect(actionDefinitions(trackedPaths)).toEqual([]);
    // The vendored SDK tree holds its own manifests, and only that tree may: its files are pinned together by
    // one digest. It holds no lock file, Cargo, toolchain, Tauri, Vite, tsconfig, npm or checkout config of its
    // own, and no workflow or capability, that a build or a test run could pick up.
    const vendoredPaths = trackedPaths.filter(path => path.startsWith(`${VENDORED_ROOT}/`));
    expect(vendoredPaths.filter(path => path.split("/").some(segment => /^(cargo\.lock|\.cargo|rust-toolchain(\.toml)?|tauri(\.[^/]*)?\.(json5?|toml)|vite(st)?\.(config|workspace)(\.|$)|[jt]sconfig(\.[^/]*)?\.json|\.npmrc|\.gitattributes|\.gitmodules|\.github|capabilities|package\.json)$/i.test(segment)))).toEqual([]);
    expect(vendoredPaths.filter(path => !/\.(rs|toml|md|txt|json|jsonl|bin|sha256)$|\/(LICENSE[-\w]*|NOTICE|SOURCE|COPYRIGHT)$/i.test(path))).toEqual([]);
    expect(await vendoredTree(trackedPaths, path => fs.promises.readFile(at(path)))).toEqual(pins.vendored);

    // More than two batches, including a short final batch. A failed read must fail the check.
    const paths = Array.from({ length: 19 }, (_, i) => `${VENDORED_ROOT}/file-${i}.rs`);
    const bytes = (path: string) => new TextEncoder().encode(`${path}\r\n`);
    const expected = [...paths].sort().map(path => `${path} ${contentDigest(bytes(path))}\n`).join("");
    let active = 0, peak = 0;
    const seen: string[] = [];
    const tree = await vendoredTree(["not-vendored.rs", ...paths.reverse()], async path => {
      seen.push(path);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return bytes(path);
    });
    expect(seen.sort()).toEqual(paths.sort());
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(tree).toEqual({ root: VENDORED_ROOT, files: paths.length, digest: sha256(expected) });
    await expect(vendoredTree(paths, async path => {
      if (path === paths[10]) throw new Error("Unreadable SDK file");
      return bytes(path);
    })).rejects.toThrow("Unreadable SDK file");
  });

  test("only the pinned .cargo/config.toml is accepted: an edited copy, a second .cargo file or a config elsewhere is refused", () => {
    // The tracked config is the pinned one, by its digest and by the digest held in this file.
    expect(pins.tree.toolchainFiles).toEqual([CARGO_CONFIG]);
    expect(toolchainPaths(ownPaths)).toEqual([CARGO_CONFIG]);
    expect(sha256(read(CARGO_CONFIG))).toBe(CARGO_CONFIG_SHA256);
    expect(pins.sha256[CARGO_CONFIG]).toBe(CARGO_CONFIG_SHA256);
    // An edited config, even with its pin edited to match, is not the one held here.
    const edited = `${read(CARGO_CONFIG)}# one more line\n`;
    expect(sha256(edited)).not.toBe(CARGO_CONFIG_SHA256);
    const retargeted: Pins = JSON.parse(pinsText);
    retargeted.sha256[CARGO_CONFIG] = sha256(edited);
    expect(ceilingProblems(retargeted)).toContain(`sha256.${CARGO_CONFIG} is not the digest held here`);
    // A second file under .cargo, a config in another directory and a toolchain file are seen and differ from the pinned set.
    for (const extra of [".cargo/config", ".cargo/extra.toml", ".cargo/CONFIG.TOML", "src-tauri/.cargo/config.toml", "vendor/.cargo/config.toml", "rust-toolchain.toml", "rust-toolchain"]) {
      expect(toolchainPaths([...ownPaths, extra]), extra).not.toEqual(pins.tree.toolchainFiles);
    }
    // The pins file cannot list them either.
    for (const files of [[CARGO_CONFIG, ".cargo/extra.toml"], [".cargo/extra.toml"], ["src-tauri/.cargo/config.toml"], []]) {
      const copy: Pins = JSON.parse(pinsText);
      copy.tree.toolchainFiles = files;
      expect(ceilingProblems(copy), files.join(" ")).toContain(`tree.toolchainFiles is not ${JSON.stringify([CARGO_CONFIG])}`);
    }
  });

  test("no untracked file beside them changes a local build or test run", () => {
    expect(list("src-tauri/capabilities", true)).toEqual(Object.keys(pins.capabilities).sort());
    // The vendored tree on disk is the tracked tree: no untracked file in it (a `build.rs` or a source Cargo would
    // compile), and no directory but the ones a tracked file lies in.
    const vendoredFiles = trackedPaths.filter(path => path.startsWith(`${VENDORED_ROOT}/`)).map(path => path.slice(VENDORED_ROOT.length + 1));
    const vendoredDirs = new Set(vendoredFiles.flatMap(path => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"))));
    expect(list(VENDORED_ROOT, true)).toEqual([...vendoredFiles, ...vendoredDirs].sort());
    // `gen` and `target` are build outputs.
    expect(list("src-tauri", false).filter(name => name !== "gen" && name !== "target")).toEqual(pins.tree.srcTauriListing);
    // A bare `git` started in the root by a process that does not set NoDefaultCurrentDirectoryInExePath
    // is looked up in the root before PATH: Node tries `git.com` and `git.exe`, and cmd.exe tries `git`
    // with each extension PATHEXT lists, script types among them. Every root entry named `git` or `git.`
    // with any ending, in any letter case, is refused whatever PATHEXT lists, tracked, pinned or not; the
    // first two checks hold the rule on names alone.
    const rootGit = (name: string) => /^git(\.|$)/i.test(name);
    expect(["git", "GIT.EXE", "git.com", "Git.Cmd", "git.bat", "git.vbs", "git.vbe", "git.js", "git.jse", "git.wsf", "git.wsh", "git.msc", "git.ps1", "git.py"].filter(name => !rootGit(name))).toEqual([]);
    expect([".git", ".gitignore", ".gitattributes", ".gitmodules", ".github", "gitx", "git-lfs", "legit.exe"].filter(name => rootGit(name))).toEqual([]);
    expect(list(".", false).filter(name => rootGit(name))).toEqual([]);
    // The one Cargo config: its directory holds that file and nothing else, tracked or not.
    expect(list(".cargo", true)).toEqual(["config.toml"]);
    const pinnedAtRoot = [...pinnedPaths().filter(path => !path.includes("/")), ".cargo"];
    expect(
      list(".", false).filter(
        name =>
          !pinnedAtRoot.includes(name) &&
          (/^(\.cargo|rust-toolchain(\.toml)?|cargo\.(toml|lock)|\.npmrc|tauri(\.[^/]*)?\.(json5?|toml))$/i.test(name) ||
            /^(\.postcssrc|postcss\.config)(\.|$)/i.test(name) ||
            /^vite(st)?\.(config|workspace)(\.|$)/i.test(name) ||
            /^[jt]sconfig(\.[^/]*)?\.json$/i.test(name))
      )
    ).toEqual([]);
  });

  test("every tracked config file of the native build, the checkout, npm or the toolchain is pinned", () => {
    const pinned = new Set(pinnedPaths());
    const t = pins.tree;
    expect([...t.cargoFiles, ...t.toolchainFiles, ...t.tauriConfigs, ...t.viteConfigs, ...t.tsConfigs, ...t.checkoutConfigs, ...t.postcssConfigs].filter(path => !pinned.has(path))).toEqual([]);
    // In src-tauri every tracked file but the icons is pinned whole, is a capability pinned apart from
    // its description, or is a Rust source the checks above read.
    const covered = new Set([...pinned, ...Object.keys(pins.capabilities).map(file => `src-tauri/capabilities/${file}`), ...pins.rust.appSources, ...pins.rust.testOnlySources]);
    expect(t.srcTauri.filter(path => !covered.has(path))).toEqual([]);
    // Every tracked file under .github, and every test-only source, is pinned by its digest, so any
    // edit to one is a pins change.
    expect([...t.github, ...trackedPaths.filter(path => path.toLowerCase().startsWith(".github/"))].filter(path => !(path in pins.sha256))).toEqual([]);
    expect(pins.rust.testOnlySources.filter(path => !(path in pins.sha256))).toEqual([]);
    // A tracked .gitattributes sets line endings only.
    for (const path of t.checkoutConfigs) expect(gitattributesProblems(read(path)), path).toEqual([]);
  });

  test("every pinned file matches its pinned lines, value or digest", () => {
    for (const [path, pinnedLines] of Object.entries(pins.text)) expect(read(path), path).toBe(pinnedLines.join("\n"));
    for (const [path, value] of Object.entries(pins.json)) expect(JSON.parse(read(path)), path).toEqual(value);
    for (const [path, digest] of Object.entries(pins.sha256)) {
      const text = read(path);
      expect(digestTextProblems(path, text), path).toEqual([]);
      expect(sha256(text), path).toBe(digest);
    }
  });

  test("the structural rules fire on every form they forbid", () => {
    const conf = (change: (value: ConfFixture) => void) => {
      const value: ConfFixture = JSON.parse(JSON.stringify(CONF_FIXTURE));
      change(value);
      return tauriConfProblems(value);
    };
    const website = (change: (capability: CapabilityFixture, opener: PermissionFixture) => void) => {
      const opener: PermissionFixture = { identifier: "opener:allow-open-url", allow: [{ url: "https://iceroot.com/" }] };
      const capability: CapabilityFixture = { $schema: "../gen/schemas/desktop-schema.json", identifier: "website", description: "x", windows: ["main"], permissions: [opener] };
      change(capability, opener);
      return capabilityProblems("website.json", capability);
    };
    const pkg = (change: (value: PackageFixture) => void) => {
      const value: PackageFixture = JSON.parse(JSON.stringify(PACKAGE_FIXTURE));
      change(value);
      return packageJsonProblems(value, FIXTURE_FILE_SOURCES);
    };
    const cargo = (from: string, to: string) => cargoTomlProblems(once(CARGO_FIXTURE, from, to));
    const vite = (from: string, to: string) => viteConfigProblems(once(VITE_FIXTURE, from, to));
    const ts = (from: string, to: string) => tsconfigProblems(once(TSCONFIG_FIXTURE, from, to));
    const wf = (from: string, to: string) => workflowProblems(once(WORKFLOW_FIXTURE, from, to));
    const yaml = (from: string, to: string) => workflowYamlProblems(once(WORKFLOW_FIXTURE, from, to));
    const limits = (value: unknown) => [...floorProblems(value), ...ceilingProblems(value)];
    const base = limits(pins);
    /** The floor and ceiling findings a change to the pins adds to the ones the pins already give. */
    const withPins = (change: (copy: Pins) => void) => {
      const copy: Pins = JSON.parse(pinsText);
      change(copy);
      return limits(copy).filter(finding => !base.includes(finding));
    };
    const lockWith = (location: string, entry: NpmLockEntry) => ({ ...LOCK_FIXTURE, [location]: entry });
    const digest = (text: string) => digestTextProblems("fixture", text);
    const LINUX = "      - run: npm run tauri -- build --ci --bundles deb,rpm,appimage\n";
    const WINDOWS = "        run: npm run tauri -- build --ci --no-bundle\n";
    const MACOS = "        run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle\n";
    const GH_ENV = "        env:\n          GH_TOKEN: ${{ github.token }}\n";
    const RUNS_ON_LINUX = "    runs-on: ubuntu-24.04\n    timeout-minutes: 35\n";
    const runsOn = (value: string) => wf(RUNS_ON_LINUX, `    runs-on: ${value}\n    timeout-minutes: 35\n`);
    const bramus = LOCK_FIXTURE["node_modules/@bramus/specificity"];
    const withBramus = { ...bramus, bin: { ...(isRecord(bramus.bin) ? bramus.bin : {}), "x/tauri": "bin/cli.js" } };

    // The fixtures are in the forms the rules accept.
    const controls: [string, string[]][] = [
      ["tauri.conf.json", tauriConfProblems(CONF_FIXTURE)],
      ["website.json", website(() => {})],
      ["Cargo.toml", cargoTomlProblems(CARGO_FIXTURE)],
      ["Cargo.toml with the vendored plugin and node crates", cargoTomlProblems(`${CARGO_FIXTURE}tauri-plugin-iceroot = { path = "../vendor/iceroot-sdk/crates/tauri-plugin-iceroot" }\n\n[patch.crates-io]\ndigest = { path = "../vendor/iceroot-sdk/vendor/digest-0.11.3" }\n`)],
      ["vite.config.ts", viteConfigProblems(VITE_FIXTURE)],
      ["tsconfig.json", tsconfigProblems(TSCONFIG_FIXTURE)],
      ["package.json", packageJsonProblems(PACKAGE_FIXTURE, FIXTURE_FILE_SOURCES)],
      ["production.yml", workflowProblems(WORKFLOW_FIXTURE)],
      ["lock bins", lockBinProblems(LOCK_FIXTURE)],
      ["lock pinned bins", lockPinnedBinProblems(LOCK_FIXTURE, floor.bins)],
      ["installed bins", installedBinProblems(INSTALLED_FIXTURE)],
      ["installed pinned bins", installedPinnedBinProblems(INSTALLED_FIXTURE, floor.bins)],
      [".gitattributes", gitattributesProblems("# Line endings.\n\nsrc/design-system/** -text\n")],
      ["digest text", digest("a\tb\nc \u2192 d \u2705\n")]
    ];
    expect(controls.filter(([, problems]) => problems.length > 0)).toEqual([]);

    // Each forbidden form gives a finding.
    const forbidden: [string, string[]][] = [
      // The build script, acceptance and the pins ceilings.
      ["build.rs pin with a println line", withPins(p => { p.text["src-tauri/build.rs"] = ["fn main() {", '    println!("cargo:rustc-env=TAURI_CONFIG={}");', "    tauri_build::build()", "}", ""]; })],
      ["build.rs pin with another build call", withPins(p => { p.text["src-tauri/build.rs"] = ["fn main() {", "    tauri_build::try_build(Default::default()).unwrap()", "}", ""]; })],
      ["acceptance for build.rs", withPins(p => { p.rust.acceptedFindings = { "src-tauri/build.rs": ["code: remove_var", "text: remove_var"] }; })],
      ["set_var accepted for main.rs", withPins(p => { p.rust.acceptedFindings = { "src-tauri/src/main.rs": ["code: set_var", "text: set_var"] }; })],
      ["unsafe accepted for lib.rs", withPins(p => { p.rust.acceptedFindings = { "src-tauri/src/lib.rs": ["code: unsafe", "text: unsafe"] }; })],
      ["a new env name", withPins(p => { p.workflow.envNames = [...p.workflow.envNames, "BUILD_FLAVOUR"].sort(); })],
      ["a second GITHUB_ENV line", withPins(p => { p.workflow.githubEnvLines = [...p.workflow.githubEnvLines, 'echo "X=1" >> "$GITHUB_ENV"']; })],
      ["two --config flags", withPins(p => { p.workflow.configFlags = 2; })],
      ["a second workflow", withPins(p => { p.tree.github = [...p.tree.github, ".github/workflows/other.yml"].sort(); })],
      ["an actions directory", withPins(p => { p.tree.github = [...p.tree.github, ".github/actions/x/action.yml"].sort(); })],
      ["a permissions directory", withPins(p => { p.tree.srcTauri = [...p.tree.srcTauri, "src-tauri/permissions/x.toml"].sort(); })],
      ["an examples directory", withPins(p => { p.tree.srcTauri = [...p.tree.srcTauri, "src-tauri/examples/x.rs"].sort(); })],
      ["a src/bin source", withPins(p => { p.rust.appSources = [...p.rust.appSources, "src-tauri/src/bin/x.rs"].sort(); })],
      ["a platform config", withPins(p => { p.tree.tauriConfigs = [...p.tree.tauriConfigs, "src-tauri/tauri.windows.conf.json"].sort(); })],
      ["vitest.config.ts", withPins(p => { p.tree.viteConfigs = [...p.tree.viteConfigs, "vitest.config.ts"].sort(); })],
      ["a root Cargo.toml", withPins(p => { p.tree.cargoFiles = ["Cargo.toml", ...p.tree.cargoFiles]; })],
      [".npmrc", withPins(p => { p.tree.checkoutConfigs = [".npmrc"]; })],
      ["allowedMacros widened", withPins(p => { p.rust.allowedMacros = [...p.rust.allowedMacros, "env"].sort(); })],
      ["installScripts widened", withPins(p => { p.npmLock.installScripts = [...p.npmLock.installScripts, "node_modules/esbuild"].sort(); })],
      ["bins.tauri moved", withPins(p => { p.npmLock.bins.tauri = "node_modules/evil"; })],
      ["a text pin not ASCII", withPins(p => { p.text["src-tauri/src/main.rs"] = ["// \u2028", ...p.text["src-tauri/src/main.rs"]]; })],
      ["a vendored tarball dependency", withPins(p => { p.npmLock.fileSources = { [SDK_LOCATION]: "file:vendor/iceroot-network-sdk-0.1.0.tgz" }; })],
      ["fileSources key renamed", withPins(p => { p.npmLock.fileSources = { "node_modules/@iceroot-network/sdk-x": "file:vendor/iceroot-network-sdk-0.1.0.tgz" }; })],
      ["fileSources from the registry", withPins(p => { p.npmLock.fileSources = { [SDK_LOCATION]: "https://registry.npmjs.org/@iceroot-network/sdk/-/sdk-0.1.0.tgz" }; })],
      ["a later vendored SDK tarball", withPins(p => { p.npmLock.fileSources = { [SDK_LOCATION]: "file:vendor/iceroot-network-sdk-0.1.1.tgz" }; })],
      // The release workflow's command lines.
      ["-c on the Linux build line", wf("- run: npm run tauri -- build --ci --bundles deb,rpm,appimage", "- run: npm run tauri -- build --ci --bundles deb,rpm,appimage -c extra.json")],
      ["-f devtools on the Windows compile line", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --no-bundle -f devtools")],
      ["-r on the macOS compile line", wf("run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle", "run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle -r ./runner")],
      ["--debug on the Linux build line", wf("- run: npm run tauri -- build --ci --bundles deb,rpm,appimage", "- run: npm run tauri -- build --ci --debug --bundles deb,rpm,appimage")],
      ["--runner", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --runner x --no-bundle")],
      ["cargo arguments after --", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --no-bundle -- -F devtools")],
      ["--config on a build line", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --no-bundle --config .github/scripts/windows-signing.json")],
      ["--ignore-version-mismatches", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --ignore-version-mismatches --no-bundle")],
      ["a build line without a bundle flag", wf("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci")],
      ["a target without a bundle flag", wf("run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle", "run: npm run tauri -- build --ci --target universal-apple-darwin")],
      ["the signing bundle line without --bundles", wf("run: npm run tauri -- bundle --ci --bundles nsis,msi --config", "run: npm run tauri -- bundle --ci --config")],
      ["a platform file written in a run value", wf('        run: rm -f "$RUNNER_TEMP/AuthKey.p8"', "        run: echo '{}' > src-tauri/tauri.macos.conf.json")],
      ["the writer adds an app key", wf("@{bundle = @{windows = @{signCommand = $command}}}", "@{app = @{withGlobalTauri = $true}; bundle = @{windows = @{signCommand = $command}}}")],
      ["code after the $command object", wf("'%1')}\n", "'%1')}; Remove-Item src-tauri/capabilities/website.json\n")],
      [
        "checkout by tag",
        wf(
          "actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: '22.21.1'\n          cache: npm\n      - run: npm ci --no-audit --no-fund\n      - name: Verify",
          "actions/checkout@v4\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: '22.21.1'\n          cache: npm\n      - run: npm ci --no-audit --no-fund\n      - name: Verify"
        )
      ],
      ["a local action", wf(LINUX, `      - uses: ./tools/act\n${LINUX}`)],
      ["a docker action", wf(LINUX, `      - uses: docker://alpine:3\n${LINUX}`)],
      // tauri.conf.json.
      ["csp deleted", conf(c => { delete c.app.security.csp; })],
      ["csp null", conf(c => { c.app.security.csp = null; })],
      ["base-uri dropped", conf(c => { c.app.security.csp = String(c.app.security.csp).replace("; base-uri 'self'", ""); })],
      ["default-src dropped", conf(c => { c.app.security.csp = String(c.app.security.csp).replace("default-src 'self'; ", ""); })],
      ["devCsp as a directive object", conf(c => { c.app.security.devCsp = { "default-src": "'self'" }; })],
      ["additionalBrowserArgs", conf(c => { c.app.windows[0].additionalBrowserArgs = "--remote-debugging-port=9222"; })],
      ["a second window", conf(c => { c.app.windows.push({ label: "second", title: "x" }); })],
      ["devUrl remote", conf(c => { c.build.devUrl = "https://example.com"; })],
      ["beforeDevCommand", conf(c => { c.build.beforeDevCommand = "node x.mjs"; })],
      ["frontendDist URL", conf(c => { c.build.frontendDist = "https://example.com"; })],
      ["a dev-csp alias", conf(c => { c.app.security["dev-csp"] = c.app.security.devCsp; })],
      ["a csp source added", conf(c => { c.app.security.csp = String(c.app.security.csp).replace("script-src 'self'", "script-src 'self' https://cdn.example"); })],
      ["withGlobalTauri", conf(c => { c.app.withGlobalTauri = true; })],
      ["identifier", conf(c => { c.identifier = "network.iceroot.wallet2"; })],
      ["a directive twice", conf(c => { c.app.security.csp = `${String(c.app.security.csp)}; script-src https://cdn.example`; })],
      ["a plugins key", conf(c => { c.plugins = {}; })],
      ["bundle resources", conf(c => { c.bundle.resources = ["x"]; })],
      ["bundle externalBin", conf(c => { c.bundle.externalBin = ["x"]; })],
      ["bundle beforeBundleCommand", conf(c => { c.bundle.beforeBundleCommand = "node x.mjs"; })],
      ["bundle createUpdaterArtifacts", conf(c => { c.bundle.createUpdaterArtifacts = true; })],
      ["bundle publisher empty", conf(c => { c.bundle.publisher = ""; })],
      ["bundle publisher not text", conf(c => { c.bundle.publisher = { name: "x" }; })],
      ["bundle licenseFile elsewhere", conf(c => { c.bundle.licenseFile = "../x.txt"; })],
      ["bundle linux deb files", conf(c => { c.bundle.linux = { ...BUNDLE_LINUX, deb: { ...BUNDLE_LINUX.deb, files: { "/usr/x": "x" } } }; })],
      ["bundle linux another template", conf(c => { c.bundle.linux = { ...BUNDLE_LINUX, rpm: { desktopTemplate: "../x.desktop" } }; })],
      ["bundle linux appimage", conf(c => { c.bundle.linux = { ...BUNDLE_LINUX, appimage: { files: { "usr/x": "x" } } }; })],
      ["bundle windows signCommand", conf(c => { c.bundle.windows = { signCommand: "x %1" }; })],
      ["bundle windows nsis installerHooks", conf(c => { c.bundle.windows = { nsis: { ...BUNDLE_WINDOWS.nsis, installerHooks: "x.nsh" } }; })],
      ["bundle windows wix template", conf(c => { c.bundle.windows = { ...BUNDLE_WINDOWS, wix: { template: "x.wxs" } }; })],
      ["bundle macOS entitlements", conf(c => { c.bundle.macOS = { minimumSystemVersion: "11.0", entitlements: "x.plist" }; })],
      ["bundle macOS hardened runtime off", conf(c => { c.bundle.macOS = { minimumSystemVersion: "11.0", hardenedRuntime: false }; })],
      // package.json.
      ["scripts.build", pkg(m => { m.scripts.build = "tsc -b && vite build && node x.mjs"; })],
      ["scripts.tauri", pkg(m => { m.scripts.tauri = "node x.mjs && tauri"; })],
      ["a github: spec", pkg(m => { m.dependencies["some-pkg"] = "github:someone/pkg"; })],
      ["pretauri", pkg(m => { m.scripts.pretauri = "node x.mjs"; })],
      ["test --exclude", pkg(m => { m.scripts.test = "vitest run --exclude src/nativeGuard.v4.test.ts"; })],
      ["overrides", pkg(m => { m.overrides = { vite: "8.0.0" }; })],
      // vite.config.ts and tsconfig.json.
      ["setupFiles in the CSS line", vite(VITE_CSS_LINE, '  test: { css: { include: [/wallet-flows\\.css$/] }, setupFiles: ["x.ts"] }')],
      ["passWithNoTests in the CSS line", vite(VITE_CSS_LINE, "  test: { css: { include: [/wallet-flows\\.css$/] }, passWithNoTests: true }")],
      ["exclude in the CSS line", vite(VITE_CSS_LINE, '  test: { css: { include: [/wallet-flows\\.css$/] }, exclude: ["src/config.test.ts"] }')],
      ["exclude as a list item", vite(VITE_CSS_LINE, "  test: { css: { include: [/wallet-flows\\.css$/], exclude: [/x/] } }")],
      ["a comment line with U+2028 and then code", vite("  // test runs.\n", '  // test runs.\u2028 resolve: { alias: { x: "y" } },\n')],
      ["resolve.alias", vite("  clearScreen: false,\n", '  clearScreen: false,\n  resolve: { alias: { "./network": "./x" } },\n')],
      ["a block comment line", vite("  clearScreen: false,\n", '  clearScreen: false,\n  /* x */ publicDir: "src-tauri",\n')],
      ["a triple-slash directive added", vite('/// <reference types="vitest/config" />\n', '/// <reference types="vitest/config" />\n/// <reference path="x.d.ts" />\n')],
      ["incremental and tsBuildInfoFile", ts('    "noEmit": true,', '    "noEmit": true,\n    "incremental": true,\n    "tsBuildInfoFile": "src-tauri/x",')],
      ["extends", ts('  "compilerOptions": {', '  "extends": "./x.json",\n  "compilerOptions": {')],
      ["noEmit false and outDir", ts('    "noEmit": true,', '    "noEmit": false,\n    "outDir": "src-tauri",')],
      ["a tsconfig comment", ts('  "compilerOptions": {', '  // x\n  "compilerOptions": {')],
      // Cargo.toml.
      ["tauri devtools", cargo('tauri = { version = "=2.11.6", features = [] }', 'tauri = { version = "=2.11.6", features = ["devtools"] }')],
      ["tauri-build codegen", cargo('tauri-build = { version = "=2.6.3", features = [] }', 'tauri-build = { version = "=2.6.3", features = ["codegen"] }')],
      ["autobins", cargo('rust-version = "1.88"', 'rust-version = "1.88"\nautobins = false')],
      ["another Linux dependency", cargo('tempfile = "3"', `tempfile = "3"\n\n[target.'cfg(target_os = "linux")'.dependencies]\ngio = "=0.22.11"\nextra = "1"`)],
      ["an unpinned GIO version", cargo('tempfile = "3"', `tempfile = "3"\n\n[target.'cfg(target_os = "linux")'.dependencies]\ngio = "0.22"`)],
      ["a target table", cargo('tempfile = "3"', 'tempfile = "3"\n\n[target.\'cfg(windows)\'.dependencies]\nwindows = "0.61"')],
      ["a dotted key", cargo('tempfile = "3"', 'tempfile = "3"\nextra.path = "../extra"')],
      ["[lib] path", cargo('crate-type = ["staticlib", "cdylib", "rlib"]', 'crate-type = ["staticlib", "cdylib", "rlib"]\npath = "tests/x.rs"')],
      ["[patch.crates-io]", cargo('tempfile = "3"', 'tempfile = "3"\n\n[patch.crates-io]\nserde = { git = "https://example.com/serde" }')],
      ["package.build", cargo('rust-version = "1.88"', 'rust-version = "1.88"\nbuild = "other.rs"')],
      ["a path dependency", cargo('tempfile = "3"', 'tempfile = { path = "../tempfile" }')],
      ["the vendored plugin at another path", cargo('tempfile = "3"', 'tempfile = "3"\ntauri-plugin-iceroot = { path = "../other/tauri-plugin-iceroot" }')],
      ["the vendored plugin with a feature", cargo('tempfile = "3"', 'tempfile = "3"\ntauri-plugin-iceroot = { path = "../vendor/iceroot-sdk/crates/tauri-plugin-iceroot", features = ["x"] }')],
      ["a patch of a crate that is not the node's", cargo('tempfile = "3"', 'tempfile = "3"\n\n[patch.crates-io]\nserde = { path = "../vendor/iceroot-sdk/vendor/digest-0.11.3" }')],
      ["a patch to another path", cargo('tempfile = "3"', 'tempfile = "3"\n\n[patch.crates-io]\ndigest = { path = "../elsewhere/digest-0.11.3" }')],
      ["another patch source", cargo('tempfile = "3"', 'tempfile = "3"\n\n[patch.other]\ndigest = { path = "../vendor/iceroot-sdk/vendor/digest-0.11.3" }')],
      ["a second patch table", cargoTomlProblems(`${CARGO_FIXTURE}\n[patch.crates-io]\n\n[patch.crates-io]\n`)],
      ["a renamed dependency", cargo('tempfile = "3"', 'opener2 = { version = "2.5.5", package = "tauri-plugin-opener" }')],
      ["a multi-line array", cargo('crate-type = ["staticlib", "cdylib", "rlib"]', 'crate-type = [\n  "staticlib",\n]')],
      ["autolib", cargo('rust-version = "1.88"', 'rust-version = "1.88"\nautolib = false')],
      ["a [features] table", cargo('tempfile = "3"', 'tempfile = "3"\n\n[features]\ndefault = []')],
      ["tauri-runtime-wry with devtools", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.5.5"\ntauri-runtime-wry = { version = "=2.11.4", features = ["devtools"] }')],
      ["wry with devtools", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.5.5"\nwry = { version = "0.55.1", features = ["devtools"] }')],
      ["tauri test feature in the app's own dependencies", cargo('tauri = { version = "=2.11.6", features = [] }', 'tauri = { version = "=2.11.6", features = ["test"] }')],
      ["tauri devtools as a dev-dependency", cargoTomlProblems(`${CARGO_FIXTURE}\n[dev-dependencies]\ntauri = { version = "=2.11.6", features = ["devtools"] }\n`)],
      ["tauri-runtime as a dev-dependency", cargoTomlProblems(`${CARGO_FIXTURE}\n[dev-dependencies]\ntauri-runtime = "2.11.3"\n`)],
      ["opener ^2.5.5", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "^2.5.5"')],
      ["opener 2.5.5, a caret requirement", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "2.5.5"')],
      ["opener inline ~2.5.5", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = { version = "~2.5.5" }')],
      ["tauri 2.11.6, a caret requirement", cargo('tauri = { version = "=2.11.6", features = [] }', 'tauri = { version = "2.11.6", features = [] }')],
      ["tauri-build ^2.6.3", cargo('tauri-build = { version = "=2.6.3", features = [] }', 'tauri-build = { version = "^2.6.3", features = [] }')],
      ["http 2.7.0, a caret requirement", cargo('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = "2.7.0"')],
      ["tauri_runtime_wry with devtools", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.5.5"\ntauri_runtime_wry = { version = "=2.11.4", features = ["devtools"] }')],
      ["tauri_utils", cargo('tempfile = "3"', 'tempfile = "3"\ntauri_utils = "2"')],
      ["http plugin with dangerous-settings", cargo('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = { version = "=2.7.0", features = ["dangerous-settings"] }')],
      ["http plugin with unsafe-headers", cargo('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = { version = "=2.7.0", features = ["unsafe-headers"] }')],
      ["http plugin with default-features = false", cargo('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = { version = "=2.7.0", default-features = false }')],
      ["opener with a feature", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = { version = "=2.5.5", features = ["x"] }')],
      // Capability files.
      ["an opener wildcard", website((_, opener) => { opener.allow[0].url = "https://iceroot.com/*"; })],
      ["opener:default", website(capability => { capability.permissions.push("opener:default"); })],
      ["an opener scope with app", website((_, opener) => { opener.allow[0].app = "firefox"; })],
      ["an opener http scope", website((_, opener) => { opener.allow[0].url = "http://iceroot.com/"; })],
      ["opener:allow-open-path", website(capability => { capability.permissions.push({ identifier: "opener:allow-open-path", allow: [{ url: "https://iceroot.com/" }] }); })],
      ["a remote key", website(capability => { capability.remote = { urls: ["https://iceroot.com/*"] }; })],
      ["windows widened", website(capability => { capability.windows = ["*"]; })],
      ["a deny key", website((_, opener) => { opener.deny = [{ url: "https://x.com/" }]; })],
      // .gitattributes.
      ["binary", gitattributesProblems("src/native-pins.json binary\n")],
      ["an [attr] macro", gitattributesProblems("[attr]quiet -diff\nsrc/native-pins.json quiet\n")],
      ["-diff", gitattributesProblems("src/native-pins.json -diff\n")],
      ["linguist-generated", gitattributesProblems("src/native-pins.json linguist-generated\n")],
      ["filter", gitattributesProblems("* filter=x\n")],
      ["working-tree-encoding", gitattributesProblems("*.json working-tree-encoding=UTF-16\n")],
      ["a quoted pattern", gitattributesProblems('"a b" -text\n')],
      ["-diff without a final line break", gitattributesProblems("src/native-pins.json -diff")],
      ["binary after a valid line, without a final line break", gitattributesProblems("src/design-system/** -text\nsrc/native-pins.json binary")],
      ["-text without a final line break", gitattributesProblems("src/design-system/** -text")],
      // The release workflow's YAML line forms.
      ["--debug on a continuation line", yaml(LINUX, `${LINUX}          --debug\n`)],
      ["-c <json> on a continuation line", yaml(WINDOWS, `${WINDOWS}          -c {"app":{"withGlobalTauri":true}}\n`)],
      ["-f devtools on a continuation line", yaml(MACOS, `${MACOS}          -f devtools\n`)],
      ["a double-quoted run value with an escape", wf(LINUX, '      - run: "npm run \\x74auri -- build --ci --debug --bundles deb,rpm,appimage"\n')],
      ["a quoted env key", wf(LINUX, `      - "env":\n          LD_PRELOAD: /tmp/x.so\n        run: npm run tauri -- build --ci --bundles deb,rpm,appimage\n`)],
      ["a quoted env key on the Windows compile step", wf("      - name: Compile Windows application\n", '      - name: Compile Windows application\n        "env":\n          LD_PRELOAD: /tmp/x.so\n')],
      ["an escaped GITHUB_ENV write", wf(LINUX, `      - run: "echo LD_PRELOAD=/tmp/x.so >> $GITHUB_\\x45NV"\n${LINUX}`)],
      ["a quoted uses key", wf(LINUX, `      - "uses": ./tools/act\n${LINUX}`)],
      ["a flow-mapping step", wf(LINUX, `      - { uses: ./tools/act }\n${LINUX}`)],
      ["an anchor on an env mapping", wf(GH_ENV, "        env: &e\n          GH_TOKEN: ${{ github.token }}\n")],
      ["an alias as an env value", wf(GH_ENV, "        env: *e\n")],
      ["a tag on a run value", wf(LINUX, "      - run: !!str npm run tauri -- build --ci --bundles deb,rpm,appimage\n")],
      ["tab indentation", wf(LINUX, "\t- run: npm run tauri -- build --ci --bundles deb,rpm,appimage\n")],
      ["a flow list holding a mapping", wf("    needs: production-merge\n    runs-on: ubuntu-24.04\n", "    needs: [production-merge, {x: y}]\n    runs-on: ubuntu-24.04\n")],
      ["a complex key", wf(LINUX, `      - ? uses\n        : ./tools/act\n${LINUX}`)],
      ["a document marker", workflowProblems(`---\n${WORKFLOW_FIXTURE}`)],
      ["a comment between the run line and a continuation", yaml(LINUX, `${LINUX}          # build\n          --debug\n`)],
      ["a single-quoted run value over two lines", wf(LINUX, "      - run: 'npm run tauri -- build --ci --bundles deb,rpm,appimage\n          --debug'\n")],
      ["a continuation written as an item", yaml(LINUX, `${LINUX}          - --debug\n`)],
      ["a single-quoted uses key", wf(LINUX, `      - 'uses': ./tools/act\n${LINUX}`)],
      ["a folded block holding the Tauri line", wf(LINUX, "      - run: >-\n          npm run tauri -- build --ci --bundles deb,rpm,appimage\n          --debug\n")],
      // The release workflow's step keys and runners.
      ["a run value as a GitHub expression", wf(LINUX, "      - run: ${{ format('npm run t{0}uri -- build --ci --debug --bundles deb,rpm,appimage', 'a') }}\n")],
      ["an expression inside a run block", wf("          umask 077\n", "          umask 077\n          echo ${{ github.event.head_commit.message }}\n")],
      ["a job container", wf(RUNS_ON_LINUX, "    runs-on: ubuntu-24.04\n    container: ghcr.io/example/builder:latest\n    timeout-minutes: 35\n")],
      ["job services", wf(RUNS_ON_LINUX, "    runs-on: ubuntu-24.04\n    services:\n      cache:\n        image: redis\n    timeout-minutes: 35\n")],
      ["working-directory on a step", wf(LINUX, `${LINUX}        working-directory: tools/other\n`)],
      ["defaults on a job", wf(RUNS_ON_LINUX, "    runs-on: ubuntu-24.04\n    defaults:\n      run:\n        shell: bash\n    timeout-minutes: 35\n")],
      ["shell node {0}", wf(LINUX, `${LINUX}        shell: node {0}\n`)],
      ["shell python", wf("        shell: bash\n        run: |\n          set -euo pipefail\n          export GNUPGHOME", "        shell: python\n        run: |\n          set -euo pipefail\n          export GNUPGHOME")],
      ["runs-on: [self-hosted, linux]", runsOn("[self-hosted, linux]")],
      ["runs-on: self-hosted", runsOn("self-hosted")],
      ["runs-on: a custom label", runsOn("release-builder")],
      ["runs-on: an expression", runsOn("${{ matrix.os }}")],
      ["runs-on with a group mapping", wf(RUNS_ON_LINUX, "    runs-on:\n      group: builders\n    timeout-minutes: 35\n")],
      ["runs-on as a block list", wf(RUNS_ON_LINUX, "    runs-on:\n      - self-hosted\n    timeout-minutes: 35\n")],
      ["runs-on: ubuntu-24.04-arm", runsOn("ubuntu-24.04-arm")],
      ["runs-on: macos-14-large", runsOn("macos-14-large")],
      ["runs-on: quoted", runsOn("'ubuntu-24.04'")],
      // package.json and the npm lock.
      ["npm opener ^2.5.5", pkg(m => { m.dependencies["@tauri-apps/plugin-opener"] = "^2.5.5"; })],
      ["npm opener ~2.5.5", pkg(m => { m.dependencies["@tauri-apps/plugin-opener"] = "~2.5.5"; })],
      ["npm api ^2.11.1", pkg(m => { m.dependencies["@tauri-apps/api"] = "^2.11.1"; })],
      ["npm http ^2.7.0", pkg(m => { m.dependencies["@tauri-apps/plugin-http"] = "^2.7.0"; })],
      ["cli ^2.11.1", pkg(m => { m.devDependencies["@tauri-apps/cli"] = "^2.11.1"; })],
      ["a lock bin git", lockBinProblems(lockWith("node_modules/x", { bin: { git: "bin/git.js" } }))],
      ["a lock bin GIT.cmd", lockBinProblems(lockWith("node_modules/x", { bin: { "GIT.cmd": "bin/git.js" } }))],
      ["a lock bin key tools/git", lockBinProblems(lockWith("node_modules/x", { bin: { "tools/git": "bin/git.js" } }))],
      ["a lock bin key a:git", lockBinProblems(lockWith("node_modules/x", { bin: { "a:git": "bin/git.js" } }))],
      ["a lock bin key x:git", lockBinProblems(lockWith("node_modules/x", { bin: { "x:git": "bin/git.js" } }))],
      ["a lock bin key a\\git", lockBinProblems(lockWith("node_modules/x", { bin: { "a\\git": "bin/git.js" } }))],
      ["a lock bin key ./git", lockBinProblems(lockWith("node_modules/x", { bin: { "./git": "bin/git.js" } }))],
      ["a lock bin as an array", lockBinProblems(lockWith("node_modules/x", { bin: ["bin/git"] }))],
      ["a lock bin as a string in node_modules/git", lockBinProblems(lockWith("node_modules/git", { bin: "cli.js" }))],
      ["a lock bin key x/tauri, by its key", lockBinProblems(lockWith("node_modules/@bramus/specificity", withBramus))],
      ["a lock bin key x/tauri, by the pinned bin", lockPinnedBinProblems(lockWith("node_modules/@bramus/specificity", withBramus), floor.bins)],
      ["a lock bin TSC from another package", lockPinnedBinProblems(lockWith("node_modules/y", { bin: { TSC: "cli.js" } }), floor.bins)],
      ["an installed package git with a string bin", installedBinProblems([...INSTALLED_FIXTURE, ["node_modules/git", { name: "git", bin: "cli.js" }]])],
      ["an installed array bin", installedBinProblems([...INSTALLED_FIXTURE, ["node_modules/x", { name: "x", bin: ["bin/git"] }]])],
      ["an installed object bin tools/git", installedBinProblems([...INSTALLED_FIXTURE, ["node_modules/x", { name: "x", bin: { "tools/git": "a.js" } }]])],
      ["an installed string bin of @s/git", installedBinProblems([...INSTALLED_FIXTURE, ["node_modules/@s/git", { name: "@s/git", bin: "a.js" }]])],
      ["an installed directories.bin without bin", installedBinProblems([...INSTALLED_FIXTURE, ["node_modules/x", { name: "x", directories: { bin: "bin" } }]])],
      ["an installed package linking vite", installedPinnedBinProblems([...INSTALLED_FIXTURE, ["node_modules/x", { name: "x", bin: { "x/vite": "a.js" } }]], floor.bins)],
      // Tracked action files and the characters of digest-pinned files.
      ["tools/act/action.yml tracked", actionDefinitions(["src/main.tsx", "tools/act/action.yml"])],
      ["a nested Action.YAML tracked", actionDefinitions(["src/x/Action.YAML"])],
      ["NEL", digest(`a\n# b${String.fromCharCode(0x85)}c\n`)],
      ["U+0001", digest("a\n# \u0001\n")],
      ["DEL", digest("a\n\u007f")],
      ["a lone CR", digest("a\n# b\rc\n")],
      ["U+2028", digest("a\n// \u2028\n")],
      ["U+2029", digest("a\n// \u2029\n")],
      ["U+202E", digest("a\n# b\u202Ec\n")],
      ["U+2066", digest("a\n// \u2066x\u2069\n")],
      ["U+200B", digest("a\n# b\u200Bc\n")],
      ["U+FEFF", digest("\uFEFFa\n")],
      ["U+00AD", digest("a\u00ADb\n")],
      ["U+3164 as an identifier", digest("const \u3164 = process.env;\n")],
      ["U+FE0F after an identifier letter", digest("const a\uFE0F = 1;\n")],
      ["U+115F", digest("# a\u115Fb\n")],
      ["U+034F", digest("# a\u034Fb\n")],
      ["U+E0100", digest(`a\n${String.fromCodePoint(0xe0100)}`)],
      ["U+180B", digest("a\u180Bb\n")],
      ["U+FFA0", digest("// \uFFA0\n")],
      ["an emoji with U+FE0F", digest("# \u26A0\uFE0F\n")]
    ];
    expect(forbidden.filter(([, problems]) => problems.length === 0).map(([name]) => name)).toEqual([]);
    expect(forbidden.length).toBe(229);
    expect(new Set(forbidden.map(([name]) => name)).size).toBe(forbidden.length);

    // Forms the rules leave to the pins and their review give no finding.
    const allowed: [string, string[]][] = [
      ["a CSS list entry", vite("/website-link\\.css$/] } }", "/website-link\\.css$/, /voting-page\\.css$/] } }")],
      ["a comment edited", vite("  // test runs.\n", "  // test runs, and the voting page's to check its layout.\n")],
      [
        "an upgrade with exact versions",
        cargoTomlProblems(
          CARGO_FIXTURE.replace('rust-version = "1.88"', 'rust-version = "1.90"')
            .replace('tauri-build = { version = "=2.6.3", features = [] }', 'tauri-build = { version = "=2.7.1", features = [] }')
            .replace('tauri = { version = "=2.11.6", features = [] }', 'tauri = { version = "=2.12.1", features = [] }')
            .replace('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = "=2.7.0"')
            .replace('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.7.0"')
        )
      ],
      ["tauri without dynamic-acl", cargo('tauri = { version = "=2.11.6", features = [] }', 'tauri = { version = "=2.11.6", default-features = false, features = ["wry", "compression", "common-controls-v6", "x11", "dbus"] }')],
      ["tauri test feature as a dev-dependency", cargoTomlProblems(`${CARGO_FIXTURE}\n[dev-dependencies]\ntauri = { version = "=2.11.6", features = ["test"] }\n`)],
      ["a notification plugin line", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.5.5"\ntauri-plugin-notification = "=2.0.0"')],
      ["a plugin line with an empty features list", cargo('tauri-plugin-http = "=2.7.0"', 'tauri-plugin-http = { version = "=2.7.0", features = [] }')],
      ["a new crates.io dependency", cargo('tempfile = "3"', 'tempfile = "3"\nzeroize = "1"')],
      ["serde features", cargo('serde = { version = "1", features = ["derive"] }', 'serde = { version = "1", features = ["derive", "rc"] }')],
      ["the opener bumped, still exact", cargo('tauri-plugin-opener = "=2.5.5"', 'tauri-plugin-opener = "=2.5.6"')],
      ["a notification package", pkg(m => { m.dependencies["@tauri-apps/plugin-notification"] = "2.0.0"; })],
      ["a new devDependency", pkg(m => { m.devDependencies.prettier = "^3.6.2"; })],
      ["the npm opener bumped, still exact", pkg(m => { m.dependencies["@tauri-apps/plugin-opener"] = "2.5.6"; })],
      [
        "a notification capability",
        capabilityProblems("notifications.json", {
          $schema: "../gen/schemas/desktop-schema.json",
          identifier: "notifications",
          description: "x",
          windows: ["main"],
          permissions: ["notification:allow-is-permission-granted", "notification:allow-request-permission", "notification:allow-notify"]
        })
      ],
      ["a third enabled capability", conf(c => { c.app.security.capabilities = ["main", "notifications", "website"]; })],
      ["productName", conf(c => { c.productName = "IceRoot Wallet Beta"; })],
      ["a narrower csp", conf(c => { c.app.security.csp = String(c.app.security.csp).replace(" http://ipc.localhost", ""); })],
      ["a second exact address", website((_, opener) => { opener.allow.push({ url: "https://iceroot.com/docs/" }); })],
      ["a new core permission", website(capability => { capability.permissions.push("core:event:default"); })],
      ["tsconfig target ES2023", ts('"target": "ES2022"', '"target": "ES2023"')],
      ["the description in $command", wf("'/d', 'IceRoot Wallet', '%1'", "'/d', 'IceRoot Wallet installer', '%1'")],
      [
        "--target on the Windows lines",
        workflowProblems(
          WORKFLOW_FIXTURE.replace("run: npm run tauri -- build --ci --no-bundle", "run: npm run tauri -- build --ci --target x86_64-pc-windows-msvc --no-bundle").replace(
            "run: npm run tauri -- bundle --ci --bundles nsis,msi --config",
            "run: npm run tauri -- bundle --ci --target x86_64-pc-windows-msvc --bundles nsis,msi --config"
          )
        )
      ],
      ["a new third-party action by commit", wf(LINUX, `      - uses: actions/cache@0123456789abcdef0123456789abcdef01234567 # v4\n${LINUX}`)],
      ["a new plain run step", wf(LINUX, `      - run: node --version\n${LINUX}`)],
      ["shell quoting hides the CLI name (review only)", wf(LINUX, '      - run: npm run "tau"ri -- build --ci --debug --bundles deb,rpm,appimage\n')],
      ["a new single-quoted node-version", workflowProblems(WORKFLOW_FIXTURE.split("node-version: '22.21.1'").join("node-version: '22.21.2'"))],
      ["a third need", workflowProblems(WORKFLOW_FIXTURE.split("needs: [verify, signing-status]").join("needs: [verify, signing-status, other]"))],
      ["a comment line at any indentation", wf(LINUX, `            # a comment\n${LINUX}`)],
      ["a literal block with quotes and colons", wf(LINUX, `      - name: Show the tool versions\n        run: |\n          echo "node: $(node --version)"\n          cargo --version\n${LINUX}`)],
      ["a folded env value", wf(GH_ENV, "        env:\n          NOTE: >-\n            a note\n          GH_TOKEN: ${{ github.token }}\n")],
      ["a tab inside a run block", wf("          umask 077\n", "          umask 077\n          printf '\\t%s'\t\"x\"\n")],
      ["a step with shell: bash", wf(LINUX, `      - name: Show the shell\n        shell: bash\n        run: echo ok\n${LINUX}`)],
      ["an expression in an env value", wf(LINUX, `      - name: Show the commit\n        env:\n          SHA: \${{ github.sha }}\n        run: echo "$SHA"\n${LINUX}`)],
      ["an expression in a with value", wf(LINUX, `      - uses: actions/cache@0123456789abcdef0123456789abcdef01234567 # v4\n        with:\n          key: x-\${{ github.sha }}\n${LINUX}`)],
      ["runs-on: ubuntu-26.04", runsOn("ubuntu-26.04")],
      ["runs-on: macos-15", runsOn("macos-15")],
      ["runs-on: windows-2025", runsOn("windows-2025")],
      ["runs-on: ubuntu-latest with a comment", runsOn("ubuntu-latest # hosted")],
      [".gitattributes -text", gitattributesProblems("src/design-system/** -text\n")],
      ["an empty .gitattributes", gitattributesProblems("")],
      ["a lock bin gitleaks", lockBinProblems(lockWith("node_modules/x", { bin: { gitleaks: "bin/x.js" } }))],
      ["a plain lock bin lz-string", lockBinProblems(lockWith("node_modules/x", { bin: { "lz-string": "bin/bin.js" } }))],
      ["TAB, U+2192 and U+2705", digest("a\tb \u2192 \u2705\n")],
      ["the main.rs remove_var pair", withPins(p => { p.rust.acceptedFindings = ACCEPTABLE_FINDINGS; })],
      ["an integration test in the tree", withPins(p => { p.tree.srcTauri = [...p.tree.srcTauri, "src-tauri/tests/guards.rs"].sort(); p.tree.srcTauriListing = [...new Set([...p.tree.srcTauriListing, "tests"])].sort(); })],
      ["a notification capability in the tree", withPins(p => { p.tree.srcTauri = [...new Set([...p.tree.srcTauri, "src-tauri/capabilities/notifications.json"])].sort(); })],
      ["no file: dependency, as pinned", withPins(p => { p.npmLock.fileSources = {}; })]
    ];
    expect(allowed.filter(([, problems]) => problems.length > 0)).toEqual([]);

    // The Permissions-Policy rule: each form with exactly the findings it gives.
    /** The policy's members as CONF_FIXTURE holds them: a list. */
    const policyOf = (value: ConfFixture): unknown[] => {
      const policy = member(value.app.security.headers, "Permissions-Policy");
      return Array.isArray(policy) ? [...policy] : [];
    };
    const policy = (change: (members: unknown[]) => unknown) =>
      conf(c => { c.app.security.headers = { "Permissions-Policy": change(policyOf(c)) }; });
    const swapped = (from: string, to: string) => policy(members => members.map(item => (item === from ? to : item)));
    const policyForms: [string, string[], string[]][] = [
      ["the header left out", conf(c => { delete c.app.security.headers; }), ["app.security.headers: not an object", "Permissions-Policy: not a list of strings"]],
      ["headers null", conf(c => { c.app.security.headers = null; }), ["app.security.headers: not an object", "Permissions-Policy: not a list of strings"]],
      ["headers as one string", conf(c => { c.app.security.headers = "Permissions-Policy: camera=()"; }), ["app.security.headers: not an object", "Permissions-Policy: not a list of strings"]],
      ["X-Content-Type-Options beside the policy", conf(c => { c.app.security.headers = { "Permissions-Policy": policyOf(c), "X-Content-Type-Options": "nosniff" }; }), ["app.security.headers: key X-Content-Type-Options"]],
      ["Service-Worker-Allowed beside the policy", conf(c => { c.app.security.headers = { "Permissions-Policy": policyOf(c), "Service-Worker-Allowed": "/" }; }), ["app.security.headers: key Service-Worker-Allowed"]],
      ["Access-Control-Allow-Credentials beside the policy", conf(c => { c.app.security.headers = { "Permissions-Policy": policyOf(c), "Access-Control-Allow-Credentials": "true" }; }), ["app.security.headers: key Access-Control-Allow-Credentials"]],
      ["headers without the policy", conf(c => { c.app.security.headers = {}; }), ["Permissions-Policy: not a list of strings"]],
      ["the policy as one string", policy(members => members.join(", ")), ["Permissions-Policy: not a list of strings"]],
      ["the policy as a map", policy(members => Object.fromEntries(members.map(item => [String(item).split("=")[0], "()"]))), ["Permissions-Policy: not a list of strings"]],
      ["a member that is not a string", policy(members => [...members, 1]), ["Permissions-Policy: not a list of strings"]],
      ["camera allowed to the pages", swapped("camera=()", "camera=(self)"), ['Permissions-Policy: member "camera=(self)"']],
      ["geolocation allowed to every origin", swapped("geolocation=()", "geolocation=*"), ['Permissions-Policy: member "geolocation=*"']],
      ["microphone allowed to a site", swapped("microphone=()", 'microphone=("https://example.com")'), ['Permissions-Policy: member "microphone=(\\"https://example.com\\")"']],
      ["a parameter on a member", swapped("payment=()", "payment=();report-to=main"), ['Permissions-Policy: member "payment=();report-to=main"']],
      ["an empty member", policy(members => ["", ...members]), ['Permissions-Policy: member ""']],
      ["a feature in upper case", swapped("usb=()", "USB=()"), ['Permissions-Policy: member "USB=()"', "Permissions-Policy: not sorted or not unique", "Permissions-Policy lacks usb"]],
      ["two members in one string", policy(members => members.filter(item => item !== "geolocation=()").map(item => (item === "gamepad=()" ? "gamepad=(), geolocation=()" : item))), ['Permissions-Policy: member "gamepad=(), geolocation=()"', "Permissions-Policy lacks geolocation"]],
      ["a feature twice", policy(members => members.flatMap(item => (item === "camera=()" ? [item, item] : [item]))), ["Permissions-Policy: not sorted or not unique"]],
      ["the members out of order", policy(members => [...members].reverse()), ["Permissions-Policy: not sorted or not unique"]],
      ["a denial dropped", policy(members => members.filter(item => item !== "clipboard-read=()")), ["Permissions-Policy lacks clipboard-read"]]
    ];
    expect(policyForms.filter(([, problems, expected]) => JSON.stringify(problems) !== JSON.stringify(expected)).map(([name, problems]) => [name, problems])).toEqual([]);
    expect(policyForms.length).toBe(20);
    expect(new Set(policyForms.map(([name]) => name)).size).toBe(policyForms.length);
    // A further denial gives no finding: the policy gains denials through a reviewed configuration and pins edit.
    expect(policy(members => [...members, "autofill=()"].sort((a, b) => (String(a).split("=")[0] < String(b).split("=")[0] ? -1 : 1)))).toEqual([]);

    // The opener plugin's two states. A plain text match on Cargo.toml decides between them, so a renamed
    // key, a comment or a string keeps the plugin held as a dependency; once no text names it, every name
    // of it left in a Rust source, Cargo.lock or package.json is a finding, escapes decoded.
    const OPENER_LINE = 'tauri-plugin-opener = "=2.5.5"';
    expect(
      [
        CARGO_FIXTURE,
        once(CARGO_FIXTURE, OPENER_LINE, 'op = { package = "tauri-plugin-opener", version = "=2.5.5" }'),
        once(CARGO_FIXTURE, OPENER_LINE, `# ${OPENER_LINE}`),
        once(once(CARGO_FIXTURE, `${OPENER_LINE}\n`, ""), 'description = "IceRoot desktop wallet shell"', 'description = "IceRoot desktop wallet shell, tauri-plugin-opener"'),
        once(CARGO_FIXTURE, `${OPENER_LINE}\n`, "")
      ].map(namesOpener)
    ).toEqual([true, true, true, true, false]);
    const openerForms: [string, string[]][] = [
      ["the crate in a lib.rs comment", openerRemnants({ "src-tauri/src/lib.rs": "// tauri_plugin_opener::init()\n" })],
      ["the crate registered in run()", openerRemnants({ "src-tauri/src/lib.rs": "        .plugin(tauri_plugin_opener::init())\n" })],
      ["the crate in a block comment", openerRemnants({ "src-tauri/src/lib.rs": "/* tauri_plugin_opener::Builder::new() */\n" })],
      ["the crate's Cargo name in a Rust string", openerRemnants({ "src-tauri/src/main.rs": 'const NAME: &str = "tauri-plugin-opener";\n' })],
      ["the crate in upper case", openerRemnants({ "src-tauri/src/lib.rs": "// TAURI_PLUGIN_OPENER\n" })],
      ["the opener's own lock entry", openerRemnants({ "src-tauri/Cargo.lock": '[[package]]\nname = "tauri-plugin-opener"\nversion = "2.5.5"\n' })],
      ["a dependency on the opener in the lock", openerRemnants({ "src-tauri/Cargo.lock": 'dependencies = [\n "tauri-plugin-opener",\n]\n' })],
      ["a versioned dependency on the opener", openerRemnants({ "src-tauri/Cargo.lock": 'dependencies = [\n "tauri-plugin-opener 2.5.5",\n]\n' })],
      ["a \\x escape in the lock", openerRemnants({ "src-tauri/Cargo.lock": 'name = "tauri-plugin-\\x6fpener"\n' })],
      ["a \\u escape in the lock", openerRemnants({ "src-tauri/Cargo.lock": 'name = "tauri-plugin-\\u006fpener"\n' })],
      ["a \\U escape in the lock", openerRemnants({ "src-tauri/Cargo.lock": 'name = "tauri-plugin-\\U0000006Fpener"\n' })],
      ["the npm package in package.json", openerRemnants({ "package.json": '{ "dependencies": { "@tauri-apps/plugin-opener": "2.5.5" } }' })],
      ["the npm package as a JSON escape", openerRemnants({ "package.json": '{ "dependencies": { "@tauri-apps/plugin-\\u006fpener": "2.5.5" } }' })],
      ["the npm package with an escaped slash", openerRemnants({ "package.json": '{ "dependencies": { "@tauri-apps\\/plugin-opener": "2.5.5" } }' })],
      ["the npm package under an alias", openerRemnants({ "package.json": '{ "dependencies": { "op": "npm:@tauri-apps/plugin-opener@2.5.5" } }' })]
    ];
    expect(openerForms.filter(([, problems]) => problems.length === 0).map(([name]) => name)).toEqual([]);
    expect(openerForms.length).toBe(15);
    expect(new Set(openerForms.map(([name]) => name)).size).toBe(openerForms.length);
    // The word alone, the other plugins and an escape beyond Unicode give no finding.
    expect(
      openerRemnants({
        "src-tauri/src/lib.rs": "//! The profile metadata file and the HTTP plugin.\n// No opener plugin.\n        .plugin(tauri_plugin_http::init())\n",
        "src-tauri/Cargo.lock": 'name = "tauri-plugin"\nname = "tauri-plugin-http"\nname = "x\\UFFFFFFFF"\n',
        "package.json": '{ "dependencies": { "@tauri-apps/plugin-http": "2.7.0" } }'
      })
    ).toEqual([]);
  });
});
