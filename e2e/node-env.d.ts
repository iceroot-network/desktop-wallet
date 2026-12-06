// The two Node things the run reads, declared here so the project needs no Node type package.
declare const process: { readonly env: Readonly<Record<string, string | undefined>> };
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
}
