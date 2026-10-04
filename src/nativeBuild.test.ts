// Desktop only: what decides, at build time and around it, which capabilities the app enables, what
// they grant and which code answers the opener plugin's commands, beyond the files
// `config.test.ts`, `capabilities.test.ts` and `nativeSources.test.ts` read. Tauri's build script,
// its `generate_context!` macro and the Tauri CLI read more than `tauri.conf.json` and the capability
// files: the build script and the Cargo manifest and lock, every file under `capabilities/`, the
// `TAURI_CONFIG` variable, the CLI's npm scripts and the commands the release workflow runs. These
// are checked here, the files Tauri and the toolchain read as a whole against today's content, and
// the tracked tree against today's set of native, CI and build-tool files.
//
// Files are read from disk with `node:fs` and the tracked tree is listed with `git ls-files`, so no
// check depends on Vite resolving or transforming what it reads. Vite still loads this file through
// `vite.config.ts`, which is why that file is pinned too.

import { expect, test } from "vitest";
import { DEVNET_RELAY } from "./network";

/** The parts of Node's `fs` and `child_process` modules used here (the project has no Node types). */
interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
  existsSync(path: URL): boolean;
  readdirSync(path: URL, options: { encoding: "utf8"; recursive: boolean }): string[];
}
interface NodeChildProcess {
  execFileSync(file: string, args: string[], options: { cwd: URL; encoding: "utf8"; maxBuffer: number }): string;
}
// Imported by a name held in a variable, which the type checker accepts without type declarations.
// The first test proves that each function returns what is on disk and in the index.
const fsModule: string = "node:fs";
const childProcessModule: string = "node:child_process";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const childProcess: NodeChildProcess = await import(/* @vite-ignore */ childProcessModule);

/** The repository root, the parent of this file's directory. */
const root = new URL("../", import.meta.url);
const at = (path: string) => new URL(path, root);
/** A file of the repository as text, with Windows line endings read as `\n` and nothing else changed. */
const read = (path: string) => fs.readFileSync(at(path), "utf8").split("\r\n").join("\n");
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

const git = (...args: string[]) => childProcess.execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });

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

// ---------------------------------------------------------------------------------------------
// Rust sources

const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0" };

/**
 * Rust source with every comment (line, doc and nested block comments) removed and every literal
 * (string, byte string, C string, raw string, char and byte) replaced by an empty one, with the
 * string literals' values, escapes decoded. Text inside a comment or a literal then neither satisfies
 * a check nor hides the code after it, as a `//` inside a string did for a line-comment stripper. A
 * raw identifier (`r#name`) is written as its plain name. An unterminated comment or literal throws.
 */
function lexRust(text: string): { code: string; strings: string[] } {
  let code = "";
  const strings: string[] = [];
  let i = 0;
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

const keywords = new Set(
  "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while".split(" ")
);

/**
 * Names that reach the generated context, the runtime authority, the plugin store, a local protocol,
 * a process, or compile-time text and code: none of them is needed by the app, and each is checked in
 * the source text (comments and literals included) and in the code.
 * - `add_capability`, `runtime_authority`, `runtime_authority_mut`, `__allow_command`,
 *   `RuntimeAuthority`, `resolve_access`, `config_mut`, `set_assets`, `mock_context`, `mock_builder`:
 *   the context's and the authority's public and hidden methods (tauri-2.11.6 src/lib.rs,
 *   src/ipc/authority.rs). `config_mut` can move `frontendDist`, which `get_app_url` reads at run
 *   time (src/manager/mod.rs:353-367).
 * - `tauri_build_context`: includes a context written by the build script (tauri-2.11.6
 *   src/lib.rs:299-303).
 * - `TauriPlugin`, `plugin_boxed`, `remove_plugin`: a plugin registered under a taken name replaces
 *   the first one (tauri-2.11.6 src/plugin.rs:880-886) and receives every call the ACL allows for it.
 * - `register_uri_scheme_protocol`, `register_asynchronous_uri_scheme_protocol`, `invoke_system`: a
 *   registered scheme counts as local (src/webview/mod.rs:1715-1738) and receives the capabilities.
 * - `webbrowser`, `unsafe`, `transmute`, `link_section`, `no_mangle`, `export_name`, `extern`,
 *   `set_var`, `remove_var`: URLs or programs opened outside the opener's scope, code that runs
 *   before `main` or reaches private fields, and environment set for the webview runtime.
 * - `concat`, `stringify`, `include_str`, `include_bytes`, `option_env`, `macro_rules`,
 *   `global_asm`, `naked_asm`: names and code put together at compile time.
 */
const forbiddenNames = [
  "add_capability", "runtime_authority", "runtime_authority_mut", "__allow_command", "RuntimeAuthority", "resolve_access",
  "config_mut", "set_assets", "mock_context", "mock_builder", "tauri_build_context", "TauriPlugin", "plugin_boxed",
  "remove_plugin", "register_uri_scheme_protocol", "register_asynchronous_uri_scheme_protocol", "invoke_system",
  "webbrowser", "unsafe", "transmute", "link_section", "no_mangle", "export_name", "extern", "set_var", "remove_var",
  "concat", "stringify", "include_str", "include_bytes", "option_env", "macro_rules", "global_asm", "naked_asm"
];
/** Common words checked in the code only, where they can only be names: `tauri::Context`, the `Plugin` trait, `std::process`. */
const forbiddenCodeNames = ["Context", "Plugin", "Command", "process", "include", "asm"];
/** The same in the source text, where a comment may use the plain word. */
const forbiddenText = [/\bstd\s*::\s*process\b/, /\bCommand\s*::\s*new\b/, /\btauri\s*::\s*Context\b/, /\bContext\s*::\s*new\b/, /\binclude\s*!/, /\bopen\s*::/, /ShellExecute|CreateProcess|WinExec/];

/** Macros the app may invoke: today's and std's formatting, assertion and panic macros. */
const allowedMacros = new Set(
  "assert assert_eq assert_ne debug_assert debug_assert_eq debug_assert_ne format generate_context generate_handler json matches vec panic unreachable todo unimplemented write writeln print println eprint eprintln".split(" ")
);
/** Attributes the app may use; `cfg` and `cfg_attr` only in the forms below. */
const allowedAttributes = new Set(["derive", "serde", "tauri::command", "test", "cfg", "cfg_attr", "allow", "expect", "must_use"]);
const allowedCfg = new Set(
  ["#[cfg(test)]", "#[cfg(unix)]", "#[cfg(not(unix))]", "#[cfg_attr(mobile, tauri::mobile_entry_point)]", '#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]'].map(
    attribute => rustTokens(attribute).join(" ")
  )
);
const allowedDerives = new Set("Clone Copy Debug Default Deserialize Eq Hash Ord PartialEq PartialOrd Serialize".split(" "));
/** Crates named only as the first segment of a path, never as a local item, binding or alias. */
const crateRoots = new Set(["tauri", "tauri_plugin_opener", "tauri_plugin_http", "tauri_build"]);

/** What the Rust sources may not contain, as findings; empty when they contain none of it. */
function rustFindings(sources: string[]): string[] {
  const findings: string[] = [];
  const text = sources.join("\n");
  const lexed = sources.map(lexRust);
  const code = lexed.map(file => file.code).join("\n");
  const all = tokens(code);
  for (const name of forbiddenNames) {
    if (new RegExp(`\\b${name}\\b`).test(text)) findings.push(`text: ${name}`);
    if (all.includes(name)) findings.push(`code: ${name}`);
  }
  for (const name of forbiddenCodeNames) if (all.includes(name)) findings.push(`code: ${name}`);
  for (const pattern of forbiddenText) if (pattern.test(text)) findings.push(`text: ${pattern.source}`);
  // Code outside comments and literals is ASCII, so no name is spelled with look-alike or
  // normalised characters.
  if (!/^[\x00-\x7f]*$/.test(code)) findings.push("code: non-ASCII");
  // A plugin is named by a string literal (`tauri::plugin::Builder::new`); the app writes none of these.
  for (const value of lexed.flatMap(file => file.strings)) if (value === "opener" || value === "http") findings.push(`literal: ${value}`);
  all.forEach((token, i) => {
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
      else if ((name === "cfg" || name === "cfg_attr") && !allowedCfg.has(attribute.join(" "))) findings.push(`attribute: ${attribute.join(" ")}`);
      else if (name === "derive" && body.slice(2, -1).some(part => part !== "," && !allowedDerives.has(part))) findings.push(`attribute: ${attribute.join(" ")}`);
    }
  });
  if (all.filter(token => token === "mod").length > 1) findings.push("module: more than one");
  return findings;
}

/** The three tracked Rust sources (the tracked set is checked below). */
const rustPaths = ["src-tauri/build.rs", "src-tauri/src/lib.rs", "src-tauri/src/main.rs"];

/** `run()` as `lib.rs` defines it today, compared token by token with comments and literal contents left out. */
const run = [
  "pub fn run() {",
  "    tauri::Builder::default()",
  "        .plugin(tauri_plugin_http::init())",
  "        .plugin(",
  "            tauri_plugin_opener::Builder::new()",
  "                .open_js_links_on_click(false)",
  "                .build(),",
  "        )",
  "        .manage(PersistenceLock(Mutex::new(())))",
  "        .invoke_handler(tauri::generate_handler![",
  "            load_app_state,",
  "            save_app_state,",
  "            save_keystore,",
  "            load_keystore,",
  "            remove_keystore,",
  "            remove_profile_keystores,",
  "            remove_all_keystores",
  "        ])",
  "        .run(tauri::generate_context!())",
  '        .expect("error while running IceRoot Wallet");',
  "}"
].join("\n");

// ---------------------------------------------------------------------------------------------
// Tests

test("the file and index readers return what is on disk and in this repository's index", () => {
  expect(read("src-tauri/tauri.conf.json")).toContain('"identifier": "network.iceroot.wallet"');
  expect(fs.existsSync(at("src-tauri/build.rs"))).toBe(true);
  expect(fs.existsSync(at("src-tauri/no-such-file"))).toBe(false);
  expect(list("src-tauri/capabilities", false)).toContain("website.json");
  // The index listed is this repository's, not one of a directory around it.
  const top = git("rev-parse", "--show-toplevel").trim();
  const here = decodeURIComponent(root.pathname).replace(/^\/(?=[A-Za-z]:)/, "").replace(/\/$/, "");
  expect(top.toLowerCase()).toBe(here.toLowerCase());
  expect(trackedPaths).toContain("src-tauri/capabilities/website.json");
});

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
  // Code that only resembles a forbidden form (`File::open`, a grouped `use`) gives no finding.
  expect(rustFindings(['use std::fs::{self, File};\nfn f(p: &str) { let _ = File::open(p); }'])).toEqual([]);
});

test("build.rs runs tauri-build's default build and nothing else", () => {
  // `tauri_build::build()` is `try_build(Attributes::default())` (tauri-build-2.6.3 src/lib.rs:453-454).
  // `try_build` with `capabilities_path_pattern` replaces the `./capabilities/**/*` glob, `plugin()`
  // adds an inlined plugin whose manifest replaces a crate's of the same name (src/acl.rs:400-433),
  // and `codegen()` writes a context of its own. Any statement beside the call can print
  // `cargo:rustc-env=TAURI_CONFIG=...`, which `generate_context!` merges over the configuration
  // (tauri-codegen-2.6.3 src/lib.rs:83-87), or rewrite the files it reads from `OUT_DIR`.
  expect(read("src-tauri/build.rs")).toBe("fn main() {\n    tauri_build::build()\n}\n");
});

test("main.rs only calls the library's run()", () => {
  expect(read("src-tauri/src/main.rs")).toBe('#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]\n\nfn main() {\n    iceroot_wallet_lib::run();\n}\n');
});

test("Cargo.toml is exactly today's manifest", () => {
  // The whole file, since a dotted key defines a table without a header. It rules out: the opener
  // crate under another name (`package = "tauri-plugin-opener"`), which keeps its ACL key, the
  // `links` value (tauri-plugin-opener-2.5.5 Cargo.toml:18), while no longer spelling
  // `tauri_plugin_opener`; any new dependency, whose build script can set `DEP_*_PERMISSION_FILES_PATH`
  // for a plugin name (tauri-utils-2.9.3 src/acl/build.rs:114-146); target tables; features such as
  // tauri-build's `config-json5` and `codegen` or tauri's `test`, `devtools`, `unstable` and
  // `isolation`; `[lib] path`, `[[bin]]`, `package.build` and `package.workspace`, which make the
  // guarded sources decoys; and `[patch]`, `[replace]` and path or git sources for any crate.
  expect(read("src-tauri/Cargo.toml")).toBe(
    [
      "[package]",
      'name = "iceroot-wallet"',
      'version = "0.1.0"',
      'description = "IceRoot desktop wallet shell"',
      'authors = ["IceRoot"]',
      'edition = "2021"',
      'license = "Apache-2.0"',
      "# The oldest toolchain that builds the locked dependencies (this crate itself needs 1.82 for",
      "# `Option::is_none_or`). Raise it with them.",
      'rust-version = "1.88"',
      "",
      "[lib]",
      'name = "iceroot_wallet_lib"',
      'crate-type = ["staticlib", "cdylib", "rlib"]',
      "",
      "[build-dependencies]",
      'tauri-build = { version = "2.6.3", features = [] }',
      "",
      "[dependencies]",
      'serde = { version = "1", features = ["derive"] }',
      'serde_json = "1"',
      'tauri = { version = "2.11.6", features = [] }',
      'tempfile = "3"',
      'tauri-plugin-http = "2"',
      'tauri-plugin-opener = "=2.5.5"',
      ""
    ].join("\n")
  );
});

test("Cargo.lock locks every crate from crates.io with a checksum, and today's Tauri crates", () => {
  const [header, ...blocks] = read("src-tauri/Cargo.lock").split("\n[[package]]\n");
  expect(header).toBe("# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 4\n");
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
  // The app is the one crate without a source, with today's seven direct dependencies.
  expect(crates.filter(crate => !crate.fields.source).map(crate => ({ ...crate.fields, dependencies: crate.dependencies }))).toEqual([
    {
      name: "iceroot-wallet",
      version: "0.1.0",
      dependencies: ["serde", "serde_json", "tauri", "tauri-build", "tauri-plugin-http", "tauri-plugin-opener", "tempfile"]
    }
  ]);
  // Every other crate is a crates.io release with a checksum: no path, git or other registry source.
  expect(
    crates
      .filter(crate => crate.fields.source)
      .filter(crate => crate.fields.source !== "registry+https://github.com/rust-lang/crates.io-index" || !/^[0-9a-f]{64}$/.test(crate.fields.checksum ?? ""))
      .map(crate => crate.fields.name)
  ).toEqual([]);
  // Only the app depends on the opener plugin, so no crate wraps or re-exports it.
  expect(crates.filter(crate => crate.dependencies.includes("tauri-plugin-opener")).map(crate => crate.fields.name)).toEqual(["iceroot-wallet"]);
  // The crates that build the ACL and the context, run the plugins and parse the capability glob
  // and the `TAURI_CONFIG` merge patch, with today's releases.
  expect(
    crates
      .filter(crate => /^tauri/.test(crate.fields.name) || crate.fields.name === "glob" || crate.fields.name === "json-patch")
      .map(crate => `${crate.fields.name} ${crate.fields.version} ${crate.fields.checksum}`)
      .sort()
  ).toEqual([
    "glob 0.3.4 e4eba85ea1d0a966a983acd07deee566e67395d2d96b6fb39e62b5a833f1eb0b",
    "json-patch 3.0.1 863726d7afb6bc2590eeff7135d923545e5e964f004c2ccf8716c25e70a86f08",
    "tauri 2.11.6 6fa5bacdb9bbad5954af3d1bd6cf6ae9192cab1b2e270f4a07f904610b9e85f4",
    "tauri-build 2.6.3 bc9ce40b16101cb6ea63d3e221567affd1c3a9205f95d7bc574941a10636b632",
    "tauri-codegen 2.6.3 08279169ff42f8fc45a1dbc9dcae888893ba95288142e5880c59b93a26d2cfc5",
    "tauri-macros 2.6.3 e8b394794f399a421811d06966343e7933fcae92d59f5180b9388d1174497a45",
    "tauri-plugin 2.6.3 74be5dd4bed9afbd145e5716b5fa2ec28cbc29c34ffa61c258c9273d896c8020",
    "tauri-plugin-fs 2.5.2 de22eef34fd78c0da050e748710edd50bf127e651d02ea1b2bfada1523cc5c51",
    "tauri-plugin-http 2.7.0 fa402aca4e2ec043f4ced841b74f24b2b8c5bf8c16e2ae2fa494b651da765e07",
    "tauri-plugin-opener 2.5.5 60d60366174b745b4ef5824b8bbc1c457fd08f0ce101ff643c0a49181a9f4e91",
    "tauri-runtime 2.11.3 b0b4bc95aed361b0019067d189a1174a603d460d0f6c72606512d59fc9c12ec8",
    "tauri-runtime-wry 2.11.4 4e6fac707727b7a2f48e4ded90976324267371073edbb415ffb73bb0458d203f",
    "tauri-utils 2.9.3 3e176a18e67764923c4f1ce66f25ae4abe5f688384d5eb1a0fa6c77f3d90f887",
    "tauri-winres 0.3.6 cc65d45c68858bfe420dd29e834b5d15dbecf8a07a8a16cf4d532c7b1f69d4b6"
  ]);
});

test("main.json is exactly today's capability", () => {
  // Every field, the identifier first: with it renamed, a second file could take the name `main`.
  // A top-level `capabilities` key turns the file into a list whose own top-level fields are
  // ignored (tauri-utils-2.9.3 src/acl/capability.rs:293-304); `remote`, `webviews`, `local`,
  // `platforms` or a wider `windows` would widen it.
  expect(JSON.parse(read("src-tauri/capabilities/main.json"))).toEqual({
    $schema: "../gen/schemas/desktop-schema.json",
    identifier: "main",
    description: expect.any(String),
    windows: ["main"],
    permissions: ["core:app:default", "core:window:default", { identifier: "http:default", allow: [{ url: `${DEVNET_RELAY}/*` }] }]
  });
});

test("tauri.conf.json is exactly today's configuration", () => {
  // Every key, since each one Tauri reads is a known one (its config structs deny unknown fields):
  // `frontendDist` as a URL makes that site local and gives it every capability; the build hooks,
  // `runner` and `features` run other commands or change cargo's; `additionalBrowserArgs` reaches
  // WebView2; `withGlobalTauri`, `plugins` and `bundle` resources or binaries add to what ships; a
  // wider CSP lets injected script use the grants.
  expect(JSON.parse(read("src-tauri/tauri.conf.json"))).toEqual({
    $schema: "https://schema.tauri.app/config/2",
    productName: "IceRoot Wallet",
    version: "0.1.0",
    identifier: "network.iceroot.wallet",
    build: {
      beforeDevCommand: "npm run dev",
      devUrl: "http://127.0.0.1:5173",
      beforeBuildCommand: "npm run build",
      frontendDist: "../dist"
    },
    app: {
      windows: [{ label: "main", title: "IceRoot Wallet", width: 1280, height: 800, minWidth: 1000, minHeight: 640, backgroundColor: "#07121b" }],
      security: {
        capabilities: ["main", "website"],
        csp: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'none'",
        devCsp:
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' http://127.0.0.1:5173; style-src 'self' 'unsafe-inline' http://127.0.0.1:5173; img-src 'self' data: http://127.0.0.1:5173; font-src 'self' data: http://127.0.0.1:5173; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:5173 ws://127.0.0.1:5173; object-src 'none'; base-uri 'self'; form-action 'none'"
      }
    },
    bundle: {
      active: true,
      targets: ["app", "dmg"],
      icon: [...["32x32", "128x128", "128x128@2x"].map(name => `icons/${name}.png`), "icons/icon.icns", "icons/icon.ico"],
      macOS: { minimumSystemVersion: "11.0" }
    }
  });
});

test("the context is generated once, without arguments, by today's run()", () => {
  const text = rustPaths.map(read);
  const code = text.map(lexRust).map(file => file.code).join("\n");
  const all = tokens(code);
  // In the text as well as the code, and with or without `!`: `generate_context!` takes a config
  // path, `capabilities = [..]` (a file of the same identifier replaces a listed one), `assets`,
  // `test` and a root path (tauri-macros-2.6.3 src/context.rs:16-123).
  expect(text.join("\n").match(/\bgenerate_context\b/g)).toEqual(["generate_context"]);
  expect(findAll(all, ["fn", "run"])).toHaveLength(1);
  const start = findAll(all, rustTokens("pub fn run() {"));
  expect(start).toHaveLength(1);
  expect(all.slice(start[0], closing(all, start[0] + 5))).toEqual(rustTokens(run));
  // Two registrations, both in that chain: the word also covers `tauri::plugin::Builder`,
  // `use tauri::plugin` and `AppHandle::plugin`.
  expect(all.filter(token => token === "plugin")).toEqual(["plugin", "plugin"]);
});

test("no Rust source reaches the context, the authority, the plugin store or a process another way", () => {
  expect(rustFindings(rustPaths.map(read))).toEqual([]);
});

test("Rust is compiled only from the three tracked sources", () => {
  // `#[path]`, `include!` and out-of-line `mod` declarations are findings above; the files
  // themselves, in any letter case, are listed here.
  expect(trackedPaths.filter(path => /\.rs$/i.test(path))).toEqual(rustPaths);
  expect(list("src-tauri/src", true)).toEqual(["lib.rs", "main.rs"]);
});

test("the release workflow runs today's Tauri commands and sets no build environment", () => {
  // Read only: the workflow is owned by the CI maintainers. `TAURI_CONFIG` and the CLI's `--config`
  // merge over the configuration in tauri-build, the macro and the CLI (tauri-build-2.6.3
  // src/lib.rs:487-490, tauri-codegen-2.6.3 src/lib.rs:83-87); `TAURI_APP_PATH` and the like choose
  // the app; `CARGO_*`, `RUSTFLAGS` (`--cfg dev` makes a release build load `devUrl`, tauri-2.11.6
  // src/manager/mod.rs:353-356), `RUSTC*` and `RUSTUP_*` change the compile; `DEP_*` replaces a plugin's
  // permissions; `NODE_OPTIONS` and `npm_config_*` change the Node side.
  const text = read(".github/workflows/production.yml");
  const lines = text.split("\n").map(line => line.trim());
  expect(lines.filter(line => /(?<![\w-])tauri\b/i.test(line))).toEqual([
    "run: npm run tauri -- build --ci --target universal-apple-darwin --no-bundle",
    "run: npm run tauri -- bundle --ci --target universal-apple-darwin --bundles app,dmg",
    "run: npm run tauri -- build --ci --no-bundle",
    "run: npm run tauri -- bundle --ci --bundles nsis,msi --config .github/scripts/windows-signing.json",
    "- run: npm run tauri -- build --ci --bundles deb,rpm,appimage"
  ]);
  // The one merged config is written here, with the sign command only.
  expect(lines.filter(line => line.includes("windows-signing.json") || line.includes("$command"))).toEqual([
    `$command = 'artifact-signing-cli -e "{0}" -a "{1}" -c "{2}" -d "IceRoot Wallet" %1' -f $env:AZURE_SIGNING_ENDPOINT, $env:AZURE_SIGNING_ACCOUNT, $env:AZURE_SIGNING_PROFILE`,
    "@{bundle = @{windows = @{signCommand = $command}}} | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 .github/scripts/windows-signing.json",
    "run: npm run tauri -- bundle --ci --bundles nsis,msi --config .github/scripts/windows-signing.json"
  ]);
  const lower = text.toLowerCase();
  const forbidden = ["tauri_", "cargo_", "rustflags", "rustc", "rustup_", "dep_", "remove_unused_commands", "node_options", "npm_config_", "github_path", "--cfg", "--features", "cargo build", "cargo rustc", "cargo run"];
  expect(forbidden.filter(word => lower.includes(word))).toEqual([]);
  expect(lower.split("--config").length - 1).toBe(1);
  // Today's actions only, by name (their pinned commits may move): an action can write the job
  // environment too. The checkout takes no inputs, so it checks out the commit these tests ran on
  // rather than another ref or repository.
  const actions = lines.filter(line => /^(-\s+)?uses:/.test(line));
  expect([...new Set(actions.map(line => line.replace(/^(-\s+)?uses:\s*/, "").split("@")[0]))].sort()).toEqual([
    "Swatinem/rust-cache",
    "actions/checkout",
    "actions/setup-dotnet",
    "actions/setup-node",
    "actions/upload-artifact",
    "dtolnay/rust-toolchain"
  ]);
  expect(lines.filter((line, index) => line.includes("actions/checkout@") && /^with:/.test(lines[index + 1]))).toEqual([]);
  // One write to the job environment, of the notarization key's path.
  expect(lines.filter(line => line.toLowerCase().includes("github_env"))).toEqual([`echo "APPLE_API_KEY_PATH=$RUNNER_TEMP/AuthKey.p8" >> "$GITHUB_ENV"`]);
  // Every variable an `env:` block sets is one of today's, and no block is an inline map or expression.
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
  expect([...new Set(names)].sort()).toEqual([
    "APPLE_API_ISSUER", "APPLE_API_KEY", "APPLE_API_PRIVATE_KEY", "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD",
    "APPLE_SIGNING_IDENTITY", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SIGNING_ACCOUNT", "AZURE_SIGNING_ENDPOINT",
    "AZURE_SIGNING_PROFILE", "AZURE_TENANT_ID", "GH_TOKEN", "LINUX_SIGNING_FINGERPRINT", "LINUX_SIGNING_KEY",
    "LINUX_SIGNING_PASSPHRASE", "SIGNING_REQUIREMENTS"
  ]);
});

test("package.json runs no script around the Tauri CLI beside today's, and overrides nothing", () => {
  // `npm run tauri` runs `pretauri` and `posttauri`, and the `beforeBuildCommand` `npm run build`
  // runs `prebuild`; each could write into src-tauri after these checks read it. `overrides` and
  // `workspaces` change which packages, and which `tauri` bin, are installed.
  const manifest: { scripts: Record<string, string> } = JSON.parse(read("package.json"));
  expect(Object.keys(manifest)).toEqual(["name", "private", "license", "version", "type", "scripts", "dependencies", "devDependencies"]);
  expect(manifest.scripts).toEqual({
    dev: "vite --host 127.0.0.1",
    build: "tsc -b && vite build",
    preview: "vite preview --host 127.0.0.1",
    tauri: "tauri",
    test: "vitest run",
    "test:devnet": "node scripts/devnet-test.mjs"
  });
});

interface NpmLockEntry {
  resolved?: string;
  integrity?: string;
  hasInstallScript?: boolean;
  link?: boolean;
  bin?: Record<string, string>;
}

test("package-lock.json installs registry packages with integrity, one install script and one Tauri CLI", () => {
  const lock: { packages: Record<string, NpmLockEntry> } = JSON.parse(read("package-lock.json"));
  expect(Object.keys(lock)).toEqual(["name", "version", "lockfileVersion", "requires", "packages"]);
  const entries = Object.entries(lock.packages);
  expect(entries[0][0]).toBe("");
  const sdk = "file:vendor/iceroot-network-sdk-0.1.0.tgz";
  // `npm ci` checks every package against its integrity; a link or workspace entry has none.
  expect(
    entries
      .slice(1)
      .filter(([location, entry]) => {
        const source = location === "node_modules/@iceroot-network/sdk" ? entry.resolved === sdk : entry.resolved?.startsWith("https://registry.npmjs.org/");
        return !location.startsWith("node_modules/") || entry.link || !source || !/^sha512-/.test(entry.integrity ?? "");
      })
      .map(([location]) => location)
  ).toEqual([]);
  // arborist runs the scripts of the packages flagged here (@npmcli/arborist lib/arborist/rebuild.js).
  expect(entries.filter(([, entry]) => entry.hasInstallScript).map(([location]) => location)).toEqual(["node_modules/fsevents"]);
  // The bins the build runs come from one package each: the Tauri CLI from the registry.
  for (const [bin, location] of [["tauri", "node_modules/@tauri-apps/cli"], ["tsc", "node_modules/typescript"], ["vite", "node_modules/vite"], ["vitest", "node_modules/vitest"]]) {
    expect(entries.filter(([, entry]) => entry.bin && bin in entry.bin).map(([where]) => where)).toEqual([location]);
  }
  expect(
    entries.filter(([location, entry]) => location.startsWith("node_modules/@tauri-apps/cli") && !entry.resolved?.startsWith("https://registry.npmjs.org/@tauri-apps/")).map(([location]) => location)
  ).toEqual([]);
});

test("no installed package runs an install script or builds a native addon", () => {
  // arborist also runs `node-gyp rebuild` for a package with a `binding.gyp` and no install script,
  // whether or not the lock flags it (rebuild.js, `isNodeGypPackage`). Packages for other platforms
  // are not installed here and are covered by their integrity only.
  const lock: { packages: Record<string, NpmLockEntry> } = JSON.parse(read("package-lock.json"));
  const installed = Object.keys(lock.packages).filter(location => location !== "" && fs.existsSync(at(`${location}/package.json`)));
  expect(installed).toContain("node_modules/vitest");
  const found = installed.flatMap(location => {
    const manifest: { scripts?: Record<string, string>; gypfile?: boolean } = JSON.parse(read(`${location}/package.json`));
    const scripts = ["preinstall", "install", "postinstall"].filter(event => manifest.scripts?.[event]).map(event => `${location} ${event}`);
    const gyp = manifest.gypfile !== false && fs.existsSync(at(`${location}/binding.gyp`)) ? [`${location} binding.gyp`] : [];
    return [...scripts, ...gyp];
  });
  expect(found.filter(entry => !entry.startsWith("node_modules/fsevents "))).toEqual([]);
});

test("vite.config.ts and tsconfig.json are exactly today's", () => {
  // vite.config.ts runs in `vite build` (the `beforeBuildCommand`) and configures these tests:
  // `build.outDir` and `publicDir` can write into src-tauri, and `resolve.alias`, a plugin or
  // `test.exclude` can change what a test reads or drop it. tsconfig.json's `noEmit` keeps `tsc -b`
  // from writing files, which `outDir` could aim at src-tauri.
  expect(read("vite.config.ts")).toBe(
    [
      '/// <reference types="vitest/config" />',
      'import { defineConfig } from "vite";',
      'import react from "@vitejs/plugin-react";',
      "",
      "export default defineConfig({",
      "  plugins: [react()],",
      "  // Pre-bundling would separate the SDK's JavaScript from its `.wasm` file and break the URL",
      "  // `init()` loads it from.",
      '  optimizeDeps: { exclude: ["@iceroot-network/sdk"] },',
      "  clearScreen: false,",
      '  server: { host: "127.0.0.1", port: 5173, strictPort: true },',
      '  envPrefix: ["VITE_", "TAURI_ENV_*"],',
      "  // The oldest WebKit the desktop wallet supports (macOS 11).",
      '  build: { target: "safari14" },',
      "  // Tests load the send flow's stylesheet to check how it shows addresses, and the profile flows' and",
      "  // the website link's to check how the consent links look; every other stylesheet stays empty in",
      "  // test runs.",
      String.raw`  test: { css: { include: [/wallet-flows\.css$/, /profile-flows\.css$/, /website-link\.css$/] } }`,
      "});",
      ""
    ].join("\n")
  );
  expect(read("tsconfig.json")).toBe(
    [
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
    ].join("\n")
  );
});

/** A path segment Windows cannot create, or creates under another name. */
const invalidOnWindows = (segment: string) =>
  segment === "" ||
  /[<>:"|?*\\\x00-\x1f]/.test(segment) ||
  /[. ]$/.test(segment) ||
  /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\.|$)/i.test(segment);

test("every tracked path checks out as the same regular file on Windows, macOS and Linux", () => {
  // These checks run on a Windows checkout, the release builds on Linux and macOS ones. A symlink
  // or submodule checks out as other content on Windows; of two paths that differ in letter case
  // only one exists on Windows, and Tauri reads capability files by a case-sensitive extension
  // (tauri-utils-2.9.3 src/acl/build.rs:209-214); Windows skips a path it cannot create.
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

test("the tracked native, CI and build-tool files are exactly today's", () => {
  /** Tracked paths with a segment that matches `pattern`. */
  const named = (pattern: RegExp) => trackedPaths.filter(path => path.split("/").some(segment => pattern.test(segment)));
  // src-tauri: tauri-build parses every file under `capabilities/` (`./capabilities/**/*`,
  // tauri-build-2.6.3 src/acl.rs:424-429), reads `permissions/` as the app's own, and merges a
  // platform file (`tauri.linux.conf.json` and the like) over tauri.conf.json.
  expect(trackedPaths.filter(path => path.toLowerCase().startsWith("src-tauri/") && !/^src-tauri\/icons\/[^/]+\.(png|ico|icns)$/.test(path))).toEqual([
    "src-tauri/Cargo.lock",
    "src-tauri/Cargo.toml",
    "src-tauri/build.rs",
    "src-tauri/capabilities/main.json",
    "src-tauri/capabilities/website.json",
    "src-tauri/src/lib.rs",
    "src-tauri/src/main.rs",
    "src-tauri/tauri.conf.json"
  ]);
  // A second workflow would build and sign with the repository's secrets.
  expect(trackedPaths.filter(path => path.toLowerCase().startsWith(".github/"))).toEqual([
    ".github/scripts/README.md",
    ".github/scripts/signing-status.mjs",
    ".github/workflows/production.yml"
  ]);
  // A Cargo workspace or a Cargo config (`[env]`, `[patch]`, `links` overrides, `rustflags`) above
  // or beside src-tauri, a toolchain file, or a second Tauri app the CLI could pick.
  expect(named(/^cargo\.(toml|lock)$/i)).toEqual(["src-tauri/Cargo.lock", "src-tauri/Cargo.toml"]);
  expect(named(/^(\.cargo|rust-toolchain(\.toml)?)$/i)).toEqual([]);
  expect(named(/^tauri(\.[^/]*)?\.(json5?|toml)$/i)).toEqual(["src-tauri/tauri.conf.json"]);
  // vitest prefers a `vitest.config.*` and vite a `vite.config.js` to vite.config.ts; a second
  // tsconfig changes what `tsc -b` emits and how Vite compiles; `.npmrc` sets npm's registry and
  // scripts; `.gitattributes` and `.gitmodules` change what a checkout writes.
  expect(named(/^vite(st)?\.(config|workspace)(\.|$)/i)).toEqual(["vite.config.ts"]);
  expect(named(/^[jt]sconfig(\.[^/]*)?\.json$/i)).toEqual(["tsconfig.json"]);
  expect(named(/^\.(npmrc|gitattributes|gitmodules)$/i)).toEqual([]);
  // Vite runs a PostCSS config it finds in the root, in `vite build` and for the stylesheets these
  // tests load.
  expect(named(/^(\.postcssrc|postcssrc|postcss\.config)(\.|$)/i)).toEqual([]);
});

test("no untracked file beside them changes a local build or test run", () => {
  expect(list("src-tauri/capabilities", true)).toEqual(["main.json", "website.json"]);
  // `gen` and `target` are build outputs.
  expect(list("src-tauri", false).filter(name => name !== "gen" && name !== "target")).toEqual([
    "Cargo.lock",
    "Cargo.toml",
    "build.rs",
    "capabilities",
    "icons",
    "src",
    "tauri.conf.json"
  ]);
  expect(
    list(".", false).filter(
      name =>
        /^(\.cargo|rust-toolchain(\.toml)?|cargo\.(toml|lock)|\.npmrc|tauri(\.[^/]*)?\.(json5?|toml))$/i.test(name) ||
        /^(\.postcssrc|postcss\.config)(\.|$)/i.test(name) ||
        (/^vite(st)?\.(config|workspace)(\.|$)/i.test(name) && name !== "vite.config.ts") ||
        (/^[jt]sconfig(\.[^/]*)?\.json$/i.test(name) && name !== "tsconfig.json")
    )
  ).toEqual([]);
});
