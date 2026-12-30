// A validator's operations: the registration (two new keys, two key files for the node, one transaction
// signed by the account key) and the resignation with its revocation. What decides what is signed, and
// what is written to disk, happens in the native plugin (vendor/iceroot-sdk, `validator_keys.rs` and
// `id.rs`); this file is the page's side: the commands' shapes, the checks of what the plugin previewed,
// the words, and the pre-checks that say why the wallet cannot start before anything is made.
//
// No seed, passphrase or key passes through here after the typed passphrase has been handed to the plugin
// once (`secret()` of pqKeys.ts, a byte array the plugin wipes). The page holds handle numbers, key ids
// (public), paths and display text.

import { secret } from "./pqKeys";
import { PqError } from "./shared/wallet-ops/errors";
import type { WalletPlatform } from "./shared/wallet-ops/platform";
import { readDraft, previewChainProblem } from "./shared/wallet-ops/pqSend";
import type { PqLink, TransactionPreview, TrustedChain } from "./shared/wallet-ops/pqSend";
import { nameProblem } from "./shared/wallet-ops/pqOperations";
import { NATIVE_SYMBOL } from "./shared/wallet-ops/ticker";

/** What the plugin answers when it has made the two keys (nothing is on disk yet). */
export type ValidatorKeys = {
  readonly keys: number;
  readonly consensusKeyId: string;
  readonly nodeKeyId: string;
  readonly nodeId: string;
  readonly folder: string;
  readonly consensusFile: string;
  readonly nodeFile: string;
};

/** The two files after they were written, read again, opened and compared. */
export type SavedKeyFiles = {
  readonly folder: string;
  readonly consensusFile: string;
  readonly nodeFile: string;
  readonly consensusKeyId: string;
  readonly nodeKeyId: string;
};

export type ResignKind = "temporary" | "permanent" | "revoke";

/** The registration's surcharge on top of the size-based fee, in base units (250 ROOT, `operations.md` section 2). */
export const REGISTRATION_SURCHARGE = 250n * 10n ** 18n;
/** The shortest passphrase of a key file (`docs/keystore-format.md`, "Writing"). */
export const MIN_PASSPHRASE_BYTES = 8;
/** The longest. */
export const MAX_PASSPHRASE_BYTES = 1024;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/** Why `passphrase` cannot seal a key file, or null. Same rule as `heartwood key new`: 8 to 1,024 bytes of the typed text. */
export function passphraseProblem(passphrase: string): string | null {
  const size = bytesOf(passphrase);
  if (size < MIN_PASSPHRASE_BYTES) return `Use a passphrase of at least ${MIN_PASSPHRASE_BYTES} bytes (about ${MIN_PASSPHRASE_BYTES} characters).`;
  if (size > MAX_PASSPHRASE_BYTES) return `Use a shorter passphrase: at most ${MAX_PASSPHRASE_BYTES} bytes.`;
  return null;
}

/**
 * What the holder needs to know before a registration can even start, from what the wallet has read of the
 * account. Returns the first reason, in plain words, or null. The node judges everything again when the
 * transaction arrives (`operations.md`, section 7.3); this is to say it before anything is made.
 */
export type RegistrationFacts = {
  readonly canSign: boolean;
  /** The account's name, if it holds one. */
  readonly heldName: string | null;
  /** Whether the account is a validator or ever was one. */
  readonly everValidator: boolean;
  /** The validators' names the wallet has listed (a name there is taken). */
  readonly takenNames: ReadonlySet<string>;
  /** Whether the account has an active vote. */
  readonly hasVote: boolean;
  readonly balance: bigint | null;
};

/**
 * Whether this computer is a Windows one, from the webview's own description of the system. The key files are written
 * on Linux, macOS and Windows alike (the plugin answers `Unsupported` on any other platform, and that answer is shown
 * as it is); this only chooses the words: where the folder is, and how the files are copied to the Linux hosts.
 */
export function onWindows(agent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /windows/i.test(agent);
}

/** The folder the key files go to, in the words of this computer: the home folder, in the name Windows and Unix give it. */
export function keyFolderText(windows: boolean): string {
  return windows ? "%USERPROFILE%\\iceroot-validator-keys" : "~/iceroot-validator-keys";
}

/** `ticker` is what the network's coin is shown as (`nativeTicker`). */
export function registrationBlocker(facts: RegistrationFacts, ticker: string = NATIVE_SYMBOL): { readonly code: "watch-only" | "already-validator" | "active-vote" | "balance"; readonly text: string } | null {
  if (!facts.canSign) return { code: "watch-only", text: "This wallet is tracked only: its key is not on this computer, so it cannot sign. Open a wallet with its recovery phrase to register a validator." };
  if (facts.everValidator) return { code: "already-validator", text: "This account is already a validator, or was one. An account registers as a validator once." };
  if (facts.hasVote) return { code: "active-vote", text: "This account has an active vote. A vote must be withdrawn before the account can register as a validator." };
  if (facts.balance !== null && facts.balance < REGISTRATION_SURCHARGE) return { code: "balance", text: `Registering costs ${rootText(REGISTRATION_SURCHARGE)} ${ticker} plus the network fee, and this account holds ${rootText(facts.balance)} ${ticker}.` };
  return null;
}

/** Why the validator name `name` cannot be used (empty is not a problem yet), or null. */
export function validatorNameProblem(name: string, taken: ReadonlySet<string>): string | null {
  const typed = name.trim();
  if (typed === "") return null;
  const syntax = nameProblem(typed);
  if (syntax) return syntax;
  if (taken.has(typed)) return "A validator already has this name. Choose another.";
  if (/iceroot|heartwood/.test(typed)) return "A name cannot contain iceroot or heartwood.";
  return null;
}

/** A base-unit amount as ROOT text without trailing zeros (for sentences; the review uses the SDK's own writing). */
export function rootText(units: bigint): string {
  const scale = 10n ** 18n;
  const fraction = (units % scale).toString().padStart(18, "0").replace(/0+$/, "");
  return `${(units / scale).toLocaleString("en")}${fraction ? `.${fraction}` : ""}`;
}

/** The consensus and node key ids a preview of a registration must carry. */
type RegisterOperation = { readonly name: string | null; readonly consensusKeyId: string; readonly nodeKeyId: string };

const hex64 = /^[0-9a-f]{64}$/;

/** Makes the two keys natively. The passphrase goes to the plugin once and is wiped there. */
export async function newValidatorKeys(platform: WalletPlatform, passphrase: string, again: string, label: string): Promise<ValidatorKeys> {
  const problem = passphraseProblem(passphrase);
  if (problem) throw new PqError("PassphraseLength", problem);
  if (passphrase !== again) throw new PqError("PassphrasesDiffer", "The two passphrases are not the same.");
  await platform.lockSettled();
  const made = await platform.command<ValidatorKeys>("id_validator_keys_new", { passphrase: secret(passphrase), again: secret(again), label });
  if (!Number.isInteger(made.keys) || !hex64.test(made.consensusKeyId) || !hex64.test(made.nodeKeyId) || !hex64.test(made.nodeId) || made.consensusKeyId === made.nodeKeyId) {
    await releaseValidatorKeys(platform, made.keys);
    throw new PqError("BadResponse", "The keys could not be read back. Nothing was made.");
  }
  return made;
}

/** Writes the two key files and checks them (read again, opened with the passphrase, public keys compared). */
export async function saveValidatorKeys(platform: WalletPlatform, keys: ValidatorKeys): Promise<SavedKeyFiles> {
  await platform.lockSettled();
  const saved = await platform.command<SavedKeyFiles>("id_validator_keys_save", { keys: keys.keys });
  if (saved.consensusKeyId !== keys.consensusKeyId || saved.nodeKeyId !== keys.nodeKeyId) {
    throw new PqError("KeyFileCheck", "The saved key files are not the keys that were made, so nothing was signed.");
  }
  return saved;
}

export async function releaseValidatorKeys(platform: WalletPlatform, keys: number): Promise<void> {
  try { await platform.command("id_validator_keys_release", { keys }); } catch { /* keys that are gone are released */ }
}

/** What a registration builds: the draft with the two keys' proofs, checked against what the form and the keys said. */
export async function draftRegistration(platform: WalletPlatform, link: PqLink, key: number, keys: ValidatorKeys, name: string | null, sender: string, pin: TrustedChain) {
  const { draft, preview } = await readDraft<TransactionPreview>(platform, "id_draft_validator_register_files", { link: link.link, key, keys: keys.keys, name });
  const problem = previewChainProblem(preview, pin, link);
  const operation = preview.operation as RegisterOperation | null;
  const wrong = problem
    ?? (preview.kind !== "validator-register" || preview.sender !== sender || preview.memo !== "" ? "The preview is not this account's validator registration." : null)
    ?? (operation?.name !== name ? "The preview registers another name than the form." : null)
    ?? (operation?.consensusKeyId !== keys.consensusKeyId || operation?.nodeKeyId !== keys.nodeKeyId ? "The preview names other keys than the ones made." : null);
  if (wrong) {
    try { await platform.command("id_draft_release", { draft }); } catch { /* a draft that is gone is released */ }
    throw new Error(`${wrong} Nothing was signed.`);
  }
  return { draft, preview, operation: operation as RegisterOperation };
}

/** The resignation draft, checked: this account's `validator-resign` of the kind asked for. */
export async function draftResignation(platform: WalletPlatform, link: PqLink, key: number, kind: ResignKind, sender: string, pin: TrustedChain) {
  const { draft, preview } = await readDraft<TransactionPreview>(platform, "id_draft_validator_resign", { link: link.link, key, kind });
  const problem = previewChainProblem(preview, pin, link);
  const operation = preview.operation as { readonly kind?: string } | null;
  const wrong = problem
    ?? (preview.kind !== "validator-resign" || preview.sender !== sender || preview.memo !== "" ? "The preview is not this account's validator resignation." : null)
    ?? (operation?.kind !== kind ? "The preview does another resignation than the one asked for." : null);
  if (wrong) {
    try { await platform.command("id_draft_release", { draft }); } catch { /* a draft that is gone is released */ }
    throw new Error(`${wrong} Nothing was signed.`);
  }
  return { draft, preview };
}

/** What a validator transaction is called in a sentence about it. */
export type ValidatorWhat = "registration" | "resignation" | "revocation";

/** The name of what is sent, for the sentences that point back to it. */
export function whatIs(operation: "register" | ResignKind): ValidatorWhat {
  return operation === "register" ? "registration" : operation === "revoke" ? "revocation" : "resignation";
}

/** The words for a refusal of the node that is specific to validator operations, by its stable code. */
const REFUSALS: Readonly<Record<string, string | ((what: ValidatorWhat) => string)>> = {
  bad_nonce: what => `Another transaction from this account was sent meanwhile, so this ${what}'s number is taken. Review the ${what} again.${what === "registration" ? " Your saved key files are used again." : ""}`,
  fee_below_floor: what => `The fee is below what the network asks now. Review the ${what} again to see the new fee.`,
  fee_too_low: what => `The fee is below what the network asks now. Review the ${what} again to see the new fee.`,
  key_missing: what => `The network does not have this account's key yet. Review the ${what} again.`,
  has_active_vote: "This account has an active vote, and a vote must be withdrawn before it can register as a validator. Withdraw the vote first.",
  already_validator: "This account is already a validator.",
  name_taken: "That name is already taken. Choose another name.",
  name_missing: "This account holds no name, so a name must be given.",
  name_given_but_held: "This account already holds a name, which the validator uses. Register without a new name.",
  bad_name: "That is not a valid name. Use 1 to 20 lowercase letters.",
  name_forbidden_substring: "That name contains a word that is not allowed. Choose another name.",
  name_reserved: "That name is reserved. Choose another name.",
  name_banned: "That name is not allowed. Choose another name.",
  insufficient_balance: "The account does not hold enough ROOT for the 250 ROOT registration surcharge and the network fee.",
  // The new keys are random and made just now, so the key the network already knows is almost surely the
  // account's own: another transaction from this account registered it meanwhile (a first transaction
  // carries the account key). The saved key files are fine, and a new review reuses them.
  key_in_use: what => `The network already knows a key of this ${what}. Your new keys were made just now, so this usually means another transaction from this account was sent meanwhile. Nothing was registered. Review the ${what} again: your saved key files are used again, and no new ones are needed.`,
  duplicate_key: "The two new keys are the same key. Nothing was registered. Close this and register again.",
  bad_proof: "The network did not accept a key's proof. Nothing was registered. Review the registration again.",
  not_validator: "This account is not a validator.",
  already_permanently_resigned: "This validator has already resigned for good.",
  resignation_irrevocable: "A permanent resignation cannot be undone.",
  already_temporarily_resigned: "This validator has already resigned for now.",
  validator_offline: "The relay has not received your validator’s attestation. Run the forger and try again later.",
  revoke_too_early: "A resignation can be revoked only after the network's revoke delay (106 blocks). Try again later.",
  not_resigned: "This validator has not resigned, so there is nothing to revoke.",
  too_few_validators: "The network needs at least 53 active validators, so this validator cannot resign now.",
  multisig_account: "This account is a multisig account and cannot do this here."
};

/** A known refusal returns to the form for a fresh review. */
export function validatorRefusal(reason: unknown, operation?: "register" | ResignKind): string | undefined {
  if (!(reason instanceof PqError) || reason.code !== "NotSent") return undefined;
  const code = reason.details["refusal"];
  if (code === "validator_offline" && operation !== "revoke") return undefined;
  return typeof code === "string" && Object.hasOwn(REFUSALS, code) ? code : undefined;
}

/** The sentence for a refusal code of a validator operation, with the plain "Nothing was sent." that goes with it. */
export function refusalSentence(code: string, operation: "register" | ResignKind = "register", ticker: string = NATIVE_SYMBOL): string {
  const known = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
  const words = typeof known === "function" ? known(whatIs(operation)) : known;
  // The table's own sentences name the coin as the chain does ("ROOT"); they are shown with the network's ticker.
  return `${words === undefined ? `The network refused the transaction (${code}).` : words.replace(/\bROOT\b/g, ticker)} Nothing was sent.`;
}

/** Whether `path` is a Windows path (a drive letter or a network share), as the plugin answers on Windows. */
const windowsPath = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);

/** Default WSL automount directory shared by the copy commands and the setup note. */
const WSL_MOUNT_ROOT = "/mnt";

export function wslDriveMount(letter: string): string {
  return WSL_MOUNT_ROOT + "/" + letter.toLowerCase();
}

/** Linux setup commands for local keys (including Windows drives mounted in WSL) or separate hosts. */
export function nextSteps(saved: SavedKeyFiles, address: string, network: string): {
  readonly local: readonly string[];
  readonly forger: readonly string[];
  readonly relay: readonly string[];
  readonly firstService: string;
  readonly afterFirstBlock: string;
  readonly firstRun: string;
} {
  const net = /^[a-z0-9-]{1,32}$/.test(network) ? network : "<network>";
  const consensus = baseName(saved.consensusFile);
  const node = baseName(saved.nodeFile);
  const directory = `~/.config/heartwood/${net}`;
  const serviceOptions = `--network ${net} --passphrase-file <absolute-path-to-owner-only-file>`;
  const forger = `heartwood config forger --network ${net} --address ${address} --consensus-keystore ${consensus}`;
  const relay = [
    `heartwood stop relay --network ${net} &&`,
    `  heartwood config node-key --network ${net} --keystore ${node} --force &&`,
    `  heartwood config node-key --network ${net} --show-node-id`,
  ];
  const localPath = (file: string) => {
    const drive = /^([A-Za-z]):[\\/]/.exec(file);
    if (drive) return quoted(`${wslDriveMount(drive[1])}/${file.slice(3).replaceAll("\\", "/")}`);
    return windowsPath(file) ? `<mounted-folder>/${baseName(file)}` : quoted(file);
  };
  const port = net === "testnet" ? "17668" : /^devnet(?:-|$)/.test(net) ? "27668" : net === "mainnet" ? "7668" : "<P2P port>";
  const common = {
    local: [
      `umask 077 &&`,
      `mkdir -p -m 700 ${directory} &&`,
      `cp ${localPath(saved.consensusFile)} ${directory}/${consensus} &&`,
      `cp ${localPath(saved.nodeFile)} ${directory}/${node} &&`,
      `chmod 600 ${directory}/${consensus} ${directory}/${node} &&`,
      `${forger} &&`,
      ...relay,
      `# In the forger's relays entry use 127.0.0.1, port ${port} and the new node ID.`,
    ],
    firstService: [
      `heartwood service install --role forger --never-signed ${address} ${serviceOptions}`,
      `systemctl --user daemon-reload && systemctl --user enable --now heartwood-${net}-forger.service`,
    ].join("\n"),
    afterFirstBlock: [
      `heartwood doctor --network ${net} --check forger.signing-record --validator ${address}`,
      `heartwood service install --role forger ${serviceOptions}`,
      `systemctl --user daemon-reload && systemctl --user restart heartwood-${net}-forger.service`,
    ].join("\n"),
    firstRun: `heartwood forger run --never-signed ${address} --network ${net}`,
  };
  if (windowsPath(saved.consensusFile) || windowsPath(saved.nodeFile)) {
    const copy = (file: string, name: string, host: string) => [
      `ssh <user>@${host} "mkdir -p -m 700 ${directory}"`,
      `scp "${file}" <user>@${host}:.config/heartwood/${net}/${name}`,
      `ssh <user>@${host} "chmod 600 ${directory}/${name}"`,
    ];
    return {
      ...common,
      forger: [...copy(saved.consensusFile, consensus, "<forger-host>"), `${forger}   # on the forger host`],
      relay: [...copy(saved.nodeFile, node, "<relay-host>"), ...relay],
    };
  }
  return {
    ...common,
    forger: [
      `mkdir -p -m 700 ${directory}   # on the forger host`,
      `scp -p ${quoted(saved.consensusFile)} <forger-host>:.config/heartwood/${net}/${consensus}`,
      `${forger}   # on the forger host`,
    ],
    relay: [
      `mkdir -p -m 700 ${directory}   # on the relay host`,
      `scp -p ${quoted(saved.nodeFile)} <relay-host>:.config/heartwood/${net}/${node}`,
      ...relay,
    ],
  };
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const quoted = (path: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** `text` as a sentence: ended by a full stop unless it already ends in one of `.!?`. */
export function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The words for the plugin's refusal to overwrite a key file: where the file is and what to do. The files of a
 * registration the node refused stay on disk (they were written before the send, as they must be), so a new
 * registration with the same name meets them. Null for any other error.
 */
export function keyFileText(reason: unknown): string | null {
  if (!(reason instanceof PqError) || reason.code !== "KeyFileExists") return null;
  const file = reason.details["file"];
  if (typeof file !== "string" || file === "") return "A key file of this name is already there, and nothing was overwritten. Move it aside or choose another validator name, then review again.";
  return `A key file of this name is already there: ${file}. Nothing was overwritten. It may be left from a registration the network refused. If it was never registered, move it aside (for example: mv ${quoted(file)} ${quoted(`${file}.old`)}) or choose another validator name, then review again. If a validator was registered with it, keep it: it belongs to that validator.`;
}
