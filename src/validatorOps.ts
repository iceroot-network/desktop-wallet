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

export function registrationBlocker(facts: RegistrationFacts): { readonly code: "watch-only" | "already-validator" | "active-vote" | "balance"; readonly text: string } | null {
  if (!facts.canSign) return { code: "watch-only", text: "This wallet is tracked only: its key is not on this computer, so it cannot sign. Open a wallet with its recovery phrase to register a validator." };
  if (facts.everValidator) return { code: "already-validator", text: "This account is already a validator, or was one. An account registers as a validator once." };
  if (facts.hasVote) return { code: "active-vote", text: "This account has an active vote. A vote must be withdrawn before the account can register as a validator." };
  if (facts.balance !== null && facts.balance < REGISTRATION_SURCHARGE) return { code: "balance", text: `Registering costs ${rootText(REGISTRATION_SURCHARGE)} ROOT plus the network fee, and this account holds ${rootText(facts.balance)} ROOT.` };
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
  const { draft, preview } = await readDraft<TransactionPreview>(platform, "id_draft_validator_register", { link: link.link, key, keys: keys.keys, name });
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
  const operation = preview.operation as { readonly resign?: string } | null;
  const wrong = problem
    ?? (preview.kind !== "validator-resign" || preview.sender !== sender || preview.memo !== "" ? "The preview is not this account's validator resignation." : null)
    ?? (operation?.resign !== kind ? "The preview does another resignation than the one asked for." : null);
  if (wrong) {
    try { await platform.command("id_draft_release", { draft }); } catch { /* a draft that is gone is released */ }
    throw new Error(`${wrong} Nothing was signed.`);
  }
  return { draft, preview };
}

/** The words for a refusal of the node that is specific to validator operations, by its stable code. */
const REFUSALS: Readonly<Record<string, string>> = {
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
  key_in_use: "One of the new keys is already used on the network. Nothing was registered. Close this and register again to make new keys.",
  duplicate_key: "The two new keys are the same key. Nothing was registered. Close this and register again.",
  bad_proof: "The network did not accept a key's proof. Nothing was registered. Review the registration again.",
  not_validator: "This account is not a validator.",
  already_permanently_resigned: "This validator has already resigned for good.",
  resignation_irrevocable: "A permanent resignation cannot be undone.",
  already_temporarily_resigned: "This validator has already resigned for now.",
  revoke_too_early: "A resignation can be revoked only after the network's revoke delay (106 blocks). Try again later.",
  not_resigned: "This validator has not resigned, so there is nothing to revoke.",
  too_few_validators: "The network needs at least 53 active validators, so this validator cannot resign now.",
  multisig_account: "This account is a multisig account and cannot do this here."
};

/** The refusal codes of the node that make a signed validator transaction stale for good: it must be made again. */
export function validatorRefusal(reason: unknown): string | undefined {
  if (!(reason instanceof PqError) || reason.code !== "NotSent") return undefined;
  const code = reason.details["refusal"];
  return typeof code === "string" && Object.hasOwn(REFUSALS, code) ? code : undefined;
}

/** The sentence for a refusal code of a validator operation, with the plain "Nothing was sent." that goes with it. */
export function refusalSentence(code: string): string {
  return `${REFUSALS[code] ?? `The network refused the transaction (${code}).`} Nothing was sent.`;
}

/** The commands the operator runs, for the keys' files, in the words of docs/operating.md of Heartwood Core v0.1.0-testnet.2. */
export function nextSteps(saved: SavedKeyFiles, address: string, network: string): { readonly forger: readonly string[]; readonly relay: readonly string[] } {
  const net = /^[a-z0-9-]{1,32}$/.test(network) ? network : "<network>";
  const consensus = baseName(saved.consensusFile);
  const node = baseName(saved.nodeFile);
  const directory = `~/.config/heartwood/${net}`;
  return {
    forger: [
      `mkdir -p -m 700 ${directory}   # on the forger host`,
      `scp -p ${quoted(saved.consensusFile)} <forger-host>:.config/heartwood/${net}/${consensus}`,
      `heartwood config forger --network ${net} --address ${address} --consensus-keystore ${consensus}   # on the forger host`,
    ],
    relay: [
      `mkdir -p -m 700 ${directory}   # on the relay host`,
      `scp -p ${quoted(saved.nodeFile)} <relay-host>:.config/heartwood/${net}/${node}`,
      `heartwood config node-key --network ${net} --keystore ${node}   # on the relay host`,
    ],
  };
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const quoted = (path: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);
