// The few Node things the runs use, declared here so the project needs no Node type package.
declare const process: { readonly env: Readonly<Record<string, string | undefined>> };
declare module "node:fs" {
  export function readFileSync(path: string | URL, encoding: "utf8"): string;
  export function mkdirSync(path: string, options: { recursive: true }): void;
}
