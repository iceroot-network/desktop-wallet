import { expect, test } from "vitest";

interface NodeFs {
  readFileSync(path: URL, encoding: "utf8"): string;
  mkdtempSync(prefix: string): string;
  writeFileSync(path: string, data: string): void;
  rmSync(path: string, options: { recursive: true; force: true }): void;
}
interface NodeOs { tmpdir(): string }
interface NodeChild {
  spawnSync(file: string, args: string[], options: { cwd: URL; encoding: "utf8" }): {
    status: number | null;
    stderr: string;
    error?: Error;
  };
}

const fsModule: string = "node:fs";
const osModule: string = "node:os";
const childModule: string = "node:child_process";
const fs: NodeFs = await import(/* @vite-ignore */ fsModule);
const os: NodeOs = await import(/* @vite-ignore */ osModule);
const child: NodeChild = await import(/* @vite-ignore */ childModule);

const up: string = "../";
const root = new URL(up, import.meta.url);
const config = new URL(".cargo/config.toml", root);
const target = /^[ \t]*\[target\.'cfg\(target_arch = "aarch64"\)'\][ \t]*(?:#.*)?$/;
const flags = /^[ \t]*rustflags[ \t]*=[ \t]*\[[ \t]*"--cfg"[ \t]*,[ \t]*'keccak_backend="soft"'[ \t]*,?[ \t]*\][ \t]*(?:#.*)?$/;

function hasPortableKeccak(text: string): boolean {
  return text.split(/(?=^[ \t]*\[)/m).some(section => {
    const [header, ...body] = section.split(/\r?\n/);
    return target.test(header) && body.some(line => flags.test(line));
  });
}

test("Cargo sets portable Keccak in the aarch64 target table", () => {
  const text = fs.readFileSync(config, "utf8");
  expect(hasPortableKeccak(text)).toBe(true);
  expect(hasPortableKeccak(text.replace('keccak_backend="soft"', 'keccak_backend="hard"'))).toBe(false);
  expect(hasPortableKeccak(text.replace('target_arch = "aarch64"', 'target_arch = "x86_64"'))).toBe(false);
});

test("the shell guard rejects a copy with the rustflags line removed", () => {
  const script = "scripts/check-aarch64-keccak.sh";
  const run = (...args: string[]) => child.spawnSync("bash", [script, ...args], { cwd: root, encoding: "utf8" });
  const actual = run();
  expect(actual.status, actual.error?.message ?? actual.stderr).toBe(0);

  const directory = fs.mkdtempSync(`${os.tmpdir()}/aarch64-keccak-`);
  try {
    const copy = `${directory}/config.toml`;
    const withoutFlags = fs.readFileSync(config, "utf8").split(/\r?\n/).filter(line => !flags.test(line)).join("\n");
    expect(hasPortableKeccak(withoutFlags)).toBe(false);
    fs.writeFileSync(copy, withoutFlags);
    expect(run(copy).status).toBe(1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
