// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MISSING_SIGNERS } from "./accountSigner";
import { lockAll } from "./keys";
import { PUBLIC_PAGES } from "./publicPages";
import { ValidatorActions, type ValidatorActionsProps } from "./ValidatorActions";
import { configurationReader, testOperationScreen } from "./test/operationScreen";
import { wslDriveMount } from "./validatorOps";
import { ValidatorSession } from "./validatorSession";
import { PqError } from "./pqKeys";
import { MAY_HAVE_BEEN_RECEIVED } from "./pqSentences";
import { forgetUnresolved, holdUnresolved, unresolvedSend } from "./shared/wallet-ops/transferSession";
import { CONSENSUS_ID, FILES, FUNDED_ADDRESS, NODE_ID, NODE_ID_KEY, ROOT, WINDOWS_FILES, notSent, pin, validatorPlatform } from "./test/validatorPlatform";
import { askedOnLock } from "./onLock";

afterEach(() => { cleanup(); forgetUnresolved(); });

const none = { name: null, vote: [], validator: false, nonce: 0n };

function screenFor(options: { keyHandle?: () => Promise<number | undefined>; identity?: object; platform?: Parameters<typeof validatorPlatform>[0]; props?: Partial<ValidatorActionsProps>; balance?: bigint } = {}) {
  const made = validatorPlatform(options.platform);
  const balance = options.balance ?? 1_000n * ROOT;
  const operations = {
    pin: () => pin, ticker: "ROOT", isUnlocked: () => true, unlock: vi.fn(), requireIdentity: vi.fn(), burnMinimum: () => null, assetBalances: vi.fn(), votingOptions: vi.fn(),
    session: vi.fn(), balance: async () => balance,
    identity: vi.fn(async () => ({ ...none, ...options.identity })),
    validatorSession: (onSent: () => void) => new ValidatorSession({
      platform: made.platform, profileId: "profile", wallet: { address: FUNDED_ADDRESS }, keyHandle: options.keyHandle ?? (async () => 2), pin,
      balance: async () => balance, reader: null, onSent,
    }),
  } as unknown as ValidatorActionsProps["operations"];
  const props: ValidatorActionsProps = {
    operations, walletName: "Main", address: FUNDED_ADDRESS, canSign: true, status: undefined, takenNames: new Set(["maple"]),
    balance, onVote: vi.fn(), onActivity: vi.fn(), onChanged: vi.fn(), ...options.props,
  };
  const { rerender } = render(<ValidatorActions {...props} />);
  return { ...made, props, rerender };
}

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
const registerButton = () => screen.findByRole<HTMLButtonElement>("button", { name: "Register as a validator" });

async function confirmNode(network = "Devnet", blocked = false) {
  const button = await registerButton();
  fireEvent.change(screen.getByRole("combobox", { name: /Which network/ }), { target: { value: network } });
  fireEvent.click(screen.getByRole("checkbox", { name: /set up my relay/ }));
  expect(button.disabled).toBe(blocked);
  return button;
}

test("pasting a full field keeps the last letter of a validator name", async () => {
  screenFor();
  fireEvent.click(await confirmNode());
  const input = screen.getByLabelText<HTMLInputElement>(/^Validator name/);
  const full = "a".repeat(19) + "z";
  fireEvent.paste(input, { clipboardData: { getData: () => "\t" + full + "\n" } });
  expect(input.value).toBe(full);
  input.select();
  fireEvent.paste(input, { clipboardData: { getData: () => full + "x" } });
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

async function startRegistration(name = "alder") {
  fireEvent.click(await confirmNode());
  fill("Validator name", name);
  fill("Key file passphrase", "correct horse battery");
  fill("Repeat the passphrase", "correct horse battery");
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
}

// ---- refusals before anything is made --------------------------------------------------------------------

const WINDOWS_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0";

test("an older active wallet needs a local update before preparing a resignation", async () => {
  const { props, log } = screenFor({ identity: asValidator, props: { status: "active" } });
  vi.spyOn(props.operations, "isUnlocked").mockReturnValue(false);
  const unlock = vi.spyOn(props.operations, "unlock").mockRejectedValue(new PqError("LegacyWalletPasswordRequired", "Update needed"));
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Open the selected wallet in Wallets and choose Update this wallet. Then return here and try again.",
  );
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(log.some(name => name.includes("draft"))).toBe(false);
  expect(document.querySelector('input[type="password"]')).toBeNull();
});

test("on Windows the register button is offered like anywhere else, and the folder is named in Windows' words", async () => {
  const agent = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(WINDOWS_AGENT);
  try {
    screenFor();
    expect((await registerButton()).disabled).toBe(true);
    expect(screen.queryByText(/Linux and macOS/)).toBeNull();
    expect(document.querySelector("[data-refusal]")).toBeNull();
    fireEvent.click(await confirmNode());
    expect(screen.getByText("%USERPROFILE%\\iceroot-validator-keys")).toBeTruthy();
    expect(screen.queryByText("~/iceroot-validator-keys")).toBeNull();
  } finally { agent.mockRestore(); }
});

test("on Linux and macOS the folder is named as ~/iceroot-validator-keys", async () => {
  screenFor();
  fireEvent.click(await confirmNode());
  expect(screen.getByText("~/iceroot-validator-keys")).toBeTruthy();
});

test("a tracked wallet cannot register and is told why", async () => {
  screenFor({ props: { canSign: false } });
  expect((await registerButton()).disabled).toBe(true);
  expect(screen.getByText(/tracked only/).getAttribute("data-refusal")).toBe("watch-only");
});

test("an account that is already a validator is told so and cannot register again", async () => {
  screenFor({ identity: { name: "alder", validator: true }, status: undefined } as never);
  await screen.findByRole("button", { name: "Resign as a validator for now" });
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
});

test("registration tells the holder which wallets to unlock before creating files", async () => {
  const { log } = screenFor({ keyHandle: async () => { throw new Error(MISSING_SIGNERS); } });
  await startRegistration();
  expect((await screen.findByRole("alert")).textContent).toContain(MISSING_SIGNERS);
  expect(log).not.toContain("id_validator_keys_save");
});

test("an account with too little ROOT cannot register and is told the amounts", async () => {
  screenFor({ balance: 100n * ROOT });
  await confirmNode("Devnet", true);
  expect(screen.getByText(/costs 250 ROOT plus the network fee, and this account holds 100 ROOT/).getAttribute("data-refusal")).toBe("balance");
});

test("Hide balances keeps the insufficient funds warning without stating the wallet balance", async () => {
  screenFor({ balance: 100n * ROOT, props: { hideBalances: true } });
  expect((await registerButton()).disabled).toBe(true);
  expect(screen.getByText(/insufficient funds/).getAttribute("data-refusal")).toBe("balance");
  expect(screen.queryByText(/100 ROOT/)).toBeNull();
});

test("Hide balances masks the amount held when the account covers the surcharge but falls short of the full fee", async () => {
  screenFor({ balance: 250n * ROOT, props: { hideBalances: true } });
  await startRegistration();
  expect((await screen.findByRole("alert")).textContent).toContain("250.00003125 ROOT for the fee, and the account holds •••• ROOT");
});

test("an active vote blocks registration and offers to withdraw it first", async () => {
  const { props } = screenFor({ identity: { vote: [{ validator: "maple", basisPoints: 10_000 }] } });
  await confirmNode("Devnet", true);
  expect(screen.getByText(/active vote/).getAttribute("data-refusal")).toBe("active-vote");
  fireEvent.click(screen.getByRole("button", { name: "Withdraw the vote first" }));
  expect(props.onVote).toHaveBeenCalledOnce();
});

// ---- the details form ------------------------------------------------------------------------------------

test("register requires a matching node network and explicit confirmation before a session opens", async () => {
  const { props, log } = screenFor();
  const start = vi.spyOn(props.operations, "validatorSession");
  const button = await registerButton();
  const select = screen.getByRole("combobox", { name: /Which network/ });
  expect(button.disabled).toBe(true);
  fireEvent.change(select, { target: { value: "Mainnet" } });
  expect(screen.getByRole("alert").textContent).toMatch(/different networks/);
  expect(button.disabled).toBe(true);
  fireEvent.change(select, { target: { value: "Devnet" } });
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(button.disabled).toBe(false);
  fireEvent.change(select, { target: { value: "Testnet" } });
  fireEvent.change(select, { target: { value: "Devnet" } });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(start).not.toHaveBeenCalled();
  expect(log).not.toContain("id_validator_keys_new");
  fireEvent.click(await confirmNode());
  expect(start).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect((await registerButton()).disabled).toBe(true);
});

test("node confirmation cannot follow a lock, account or confirmed chain change", async () => {
  const { props, rerender } = screenFor();
  await confirmNode();
  act(() => lockAll());
  expect((await registerButton()).disabled).toBe(true);
  await confirmNode();
  rerender(<ValidatorActions {...props} address="another wallet" />);
  expect((await registerButton()).disabled).toBe(true);
  await confirmNode();
  const operations = { ...props.operations, pin: () => ({ ...pin, chainId: "17668" }), ticker: "tROOT" };
  rerender(<ValidatorActions {...props} address="another wallet" operations={operations} />);
  expect((await registerButton()).disabled).toBe(true);
  expect(screen.getByText("Testnet · Chain 17668")).toBeTruthy();
  await confirmNode("Testnet");
  rerender(<ValidatorActions {...props} address="another wallet" operations={{ ...operations, pin: () => ({ chainId: "17668", genesisHash: "a".repeat(64) }) }} />);
  expect((await registerButton()).disabled).toBe(true);
  rerender(<ValidatorActions {...props} operations={{ ...operations, pin: () => null }} />);
  expect((await registerButton()).disabled).toBe(true);
  expect(screen.getByText(/Confirm your wallet’s network/)).toBeTruthy();
});

test("a custom network identifies the confirmed chain and cannot be mistaken for mainnet", async () => {
  const { props, rerender } = screenFor();
  rerender(<ValidatorActions {...props} operations={{ ...props.operations, pin: () => ({ ...pin, chainId: "8300" }) }} />);
  await registerButton();
  expect(screen.getByText("Custom network · Chain 8300", { selector: ".validator-connected strong" })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Mainnet" } });
  expect((await registerButton()).disabled).toBe(true);
  await confirmNode("Custom network");
});

test("an invalid or taken name and a bad passphrase each keep the review closed", async () => {
  screenFor();
  fireEvent.click(await confirmNode());
  const review = () => screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(review().disabled).toBe(true);
  fill("Validator name", "Maple");
  expect(screen.getByRole("alert").textContent).toMatch(/lowercase letters/);
  fill("Validator name", "maple");
  expect(screen.getByRole("alert").textContent).toMatch(/already has this name/);
  fill("Validator name", "alder");
  fill("Key file passphrase", "short");
  expect(screen.getByRole("alert").textContent).toMatch(/at least 8 bytes/);
  fill("Key file passphrase", "correct horse battery");
  fill("Repeat the passphrase", "correct horse batterX");
  expect(screen.getByRole("alert").textContent).toMatch(/not the same/);
  expect(review().disabled).toBe(true);
  fill("Repeat the passphrase", "correct horse battery");
  expect(review().disabled).toBe(false);
});

test("an account that holds a name does not ask for one", async () => {
  screenFor({ identity: { name: "alder" } });
  const button = await confirmNode();
  expect(screen.getByText("Validator name").nextElementSibling?.textContent).toContain("alder");
  fireEvent.click(button);
  expect(screen.queryByLabelText(/^Validator name/)).toBeNull();
  expect(screen.getByText("alder")).toBeTruthy();
});

test("the registration overview explains the name, local keys and cost before opening a form", async () => {
  screenFor();
  await screen.findByRole("heading", { name: "Before you register" });
  expect(screen.getByText("Validator name").nextElementSibling?.textContent).toContain("Choose a public name");
  expect(screen.getByText("Node keys").nextElementSibling?.textContent).toContain("encrypted file");
  expect(screen.getByText("Registration cost").nextElementSibling?.textContent).toBe("250 ROOT plus the network fee.");
  expect(screen.queryByLabelText(/^Key file passphrase/)).toBeNull();
});

// ---- the review ------------------------------------------------------------------------------------------

test("the review shows the name, both key ids, the fee with the surcharge and the balance after, and has signed nothing", async () => {
  const { log } = screenFor();
  await startRegistration();
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByText("Validator name").nextElementSibling?.textContent).toBe("alder");
  expect(review.getByText("Consensus key id").nextElementSibling?.textContent).toContain(CONSENSUS_ID);
  expect(review.getByText("Node key id").nextElementSibling?.textContent).toContain(NODE_ID_KEY);
  expect(review.getByText("Node id").nextElementSibling?.textContent).toContain(NODE_ID);
  expect(review.getByText("Registration surcharge").nextElementSibling?.textContent).toContain("250 ROOT");
  expect(review.getByText("Fee").nextElementSibling?.textContent).toContain("250.00003125 ROOT");
  expect(review.getByText("Balance after").nextElementSibling?.textContent).toBe("749.99996875 ROOT");
  expect(review.getByText("Key files").nextElementSibling?.textContent).toContain("alder-consensus.key");
  expect(log).not.toContain("id_validator_keys_save");
  expect(log).not.toContain("id_draft_sign");
  // The typed passphrase is not kept in the form once the keys are made.
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Key file passphrase/).value).toBe(""));
});

test("Hide balances omits the remaining balance and keeps the registration fee in the review", async () => {
  const { log } = screenFor({ props: { hideBalances: true } });
  await startRegistration();
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.queryByText("Balance after")).toBeNull();
  expect(review.getByText("Fee").nextElementSibling?.textContent).toContain("250.00003125 ROOT");
  expect(log).not.toContain("id_draft_sign");
});

test("confirming saves the files first, then signs, then sends, and shows where the files are and what to run", async () => {
  const { log } = screenFor({ platform: { network: "testnet" } });
  await startRegistration();
  fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
  await screen.findByText(/Your key files/);
  expect(log.indexOf("id_validator_keys_save")).toBeLessThan(log.indexOf("id_draft_sign"));
  expect(log.indexOf("id_draft_sign")).toBeLessThan(log.indexOf("id_signed_submit"));
  expect(screen.getAllByText(FILES.consensusFile).length).toBeGreaterThan(0);
  expect(document.querySelector(".validator-next-steps")?.textContent).toContain("heartwood config forger --network testnet");
  expect(document.querySelector(".validator-next-steps")?.textContent).toContain("heartwood config node-key --network testnet --keystore alder-node.key");
  const instructions = document.querySelector(".validator-next-steps")?.textContent;
  expect(instructions).toContain("remoteAccess");
  const warning = screen.getByText("Already running a forger?").closest("p")!;
  expect(warning.textContent).toBe("Already running a forger? Keep the existing validator list, pending changes and signing history. The setup below is for a new forger. Do not replace an existing configuration to add a validator.");
  expect(warning.closest("details")).toBeNull();
  for (const option of ["Forger and relay on the same computer", "Forger and relay on separate computers"]) {
    const step = screen.getByText(option, { selector: "summary" });
    expect(warning.compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  const local = screen.getByText("Forger and relay on the same computer", { selector: "summary" });
  fireEvent.click(local);
  expect(local.closest("details")?.open).toBe(true);
  expect(local.closest("details")?.querySelector("pre")?.textContent).not.toMatch(/ssh|scp|<user>@/);
  expect(local.closest("details")?.textContent).toContain("Keep the forger’s validators.json");
  const remote = screen.getByText("Forger and relay on separate computers", { selector: "summary" });
  expect(remote.closest("details")?.textContent).toContain("heartwood-validator-keys/1");
  expect(instructions).toContain("127.0.0.1");
  expect(instructions).toContain(NODE_ID);
  expect(instructions).toContain("--show-node-id");
  expect(instructions).toMatch(/new node ID.*relays/i);
  expect(instructions).toMatch(/relay and the forger.*0600.*0700.*--passphrase-file.*reboot/i);
  expect(instructions).toContain("heartwood-validator-keys/1");
  expect(instructions).toContain(`"address": "${FUNDED_ADDRESS}"`);
  expect(instructions).toContain("mode 0600");
  expect(instructions).toContain("Keep the consensus key file and signing record on the forger host.");
  expect(screen.getByRole("button", { name: "Open the validator setup guide" })).toBeTruthy();
  expect(instructions).toContain(`heartwood service install --role forger --never-signed ${FUNDED_ADDRESS} --network testnet`);
  expect(instructions).toContain(`heartwood doctor --network testnet --check forger.signing-record --validator ${FUNDED_ADDRESS}`);
  expect(instructions).toContain("heartwood service install --role forger --network testnet");
  expect(instructions).toContain("systemctl --user restart heartwood-testnet-forger.service");
  expect(instructions).toContain(`heartwood forger run --never-signed ${FUNDED_ADDRESS} --network testnet`);
  expect(instructions).toContain("Use the normal start with an existing signing record.");
  expect(instructions).toContain("stop the foreground forger and start the service normally.");
  expect(PUBLIC_PAGES.validatorFirstBlock).toBe("https://docs.iceroot.com/validators/start/#6-start-one-forger");
  fireEvent.click(screen.getByRole("button", { name: "Open the first-block and signing-record guide" }));
  expect(await screen.findByText(`Your browser could not be opened. Copy ${PUBLIC_PAGES.validatorFirstBlock} to read the guide.`)).toBeTruthy();
  expect(document.querySelector(".validator-next-steps")?.textContent).not.toContain("<network>");
});

test("on Windows the files are saved, and the next steps copy each file to its Linux host with scp and set its mode there", async () => {
  const agent = vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(WINDOWS_AGENT);
  try {
    const { log } = screenFor({ platform: { network: "testnet", overrides: {
      id_validator_keys_new: () => ({ keys: 5, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY, nodeId: NODE_ID, ...WINDOWS_FILES }),
      id_validator_keys_save: () => ({ ...WINDOWS_FILES, consensusKeyId: CONSENSUS_ID, nodeKeyId: NODE_ID_KEY }),
    } } });
    await startRegistration();
    fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
    await screen.findByText(/Your key files/);
    expect(log.indexOf("id_validator_keys_save")).toBeLessThan(log.indexOf("id_draft_sign"));
    const steps = document.querySelector(".validator-next-steps")?.textContent ?? "";
    expect(steps).toContain("WSL");
    expect(steps).toContain("Keep the existing validator list, pending changes and signing history.");
    const relative = WINDOWS_FILES.consensusFile.slice(3).replaceAll("\\", "/");
    expect(steps).toContain(wslDriveMount("C") + "/" + relative);
    expect(steps).toContain('scp "C:\\Users\\tymt\\iceroot-validator-keys\\alder-consensus.key" <user>@<forger-host>:.config/heartwood/testnet/alder-consensus.key');
    expect(steps).toContain('scp "C:\\Users\\tymt\\iceroot-validator-keys\\alder-node.key" <user>@<relay-host>:.config/heartwood/testnet/alder-node.key');
    expect(steps).toContain("chmod 600 ~/.config/heartwood/testnet/alder-node.key");
    expect(steps).toContain("heartwood config forger --network testnet");
    expect(steps).not.toContain("Keep them private (mode 0600).");
  } finally { agent.mockRestore(); }
});

test("files that cannot be saved or checked stop the registration, say so, and send nothing", async () => {
  const { log } = screenFor({ platform: { overrides: { id_validator_keys_save: () => { throw Object.assign(new Error("A key file of this name is already there; nothing was overwritten."), { code: "KeyFileExists" }); } } } });
  await startRegistration();
  fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/nothing was overwritten.*Nothing was signed or sent/);
  expect(log).not.toContain("id_draft_sign");
  expect(log).not.toContain("id_signed_submit");
});

test("the node's refusal for an active vote at the send offers to withdraw the vote", async () => {
  const { props } = screenFor({ platform: { overrides: { id_signed_submit: () => { throw notSent("has_active_vote"); } } } });
  await startRegistration();
  fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/active vote/);
  fireEvent.click(screen.getByRole("button", { name: "Withdraw the vote" }));
  expect(props.onVote).toHaveBeenCalledOnce();
});

test("the node's refusal of a taken name is worded", async () => {
  screenFor({ platform: { overrides: { id_signed_submit: () => { throw notSent("name_taken"); } } } });
  await startRegistration();
  fireEvent.click(await screen.findByRole("button", { name: "Save the key files, sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/already taken.*Nothing was sent/);
});

// ---- resign and revoke -----------------------------------------------------------------------------------

const asValidator = { name: "alder", validator: true };

test("a refused directory hides registration until the list can be checked", async () => {
  const { props, rerender } = screenFor({ props: { directoryUnavailable: true } });
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "Register as a validator" })).toBeNull();
  rerender(<ValidatorActions {...props} directoryUnavailable={false} />);
  expect(await registerButton()).toBeTruthy();
});

test("a directory failure during review blocks signing without losing the review or a subsequent receipt", async () => {
  const { props, rerender, log } = screenFor({ identity: asValidator, props: { status: "active" } });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole<HTMLButtonElement>("button", { name: "Sign and send" });
  rerender(<ValidatorActions {...props} directoryUnavailable />);
  expect(sign.disabled).toBe(true);
  fireEvent.click(sign);
  expect(log).not.toContain("id_draft_sign");
  rerender(<ValidatorActions {...props} />);
  expect(sign.disabled).toBe(false);
  fireEvent.click(sign);
  await screen.findByRole("button", { name: "Done" });
  rerender(<ValidatorActions {...props} directoryUnavailable />);
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  expect(log.filter(item => item === "id_signed_submit")).toHaveLength(1);
});

test.each([
  ["active", "Resign as a validator for now", "temporary", /106 blocks/],
  ["active", "Resign as a validator for good", "permanent", /keeps forging until another validator replaces it.*resignation is permanent/],
  ["resigned-temporary", "Revoke the resignation", "revoke", /active again/],
] as const)("%s validator: %s shows a review and signs only after confirming", async (status, label, kind, note) => {
  const { log, command } = screenFor({ identity: asValidator, props: { status } });
  fireEvent.click(await screen.findByRole("button", { name: label }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByText("What happens").nextElementSibling?.textContent).toMatch(note);
  expect(review.getByText("Fee").nextElementSibling?.textContent).toBe("0 ROOT");
  expect(review.getByText("Balance after").nextElementSibling?.textContent).toBe("1000 ROOT");
  expect(log).not.toContain("id_draft_sign");
  expect(command).toHaveBeenCalledWith("id_draft_validator_resign", { link: 3, key: 2, kind });
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "Done" });
  expect(log).toContain("id_signed_submit");
  expect(log).not.toContain("id_validator_keys_new");
});

test("a temporarily resigned validator is offered both to revoke and to resign for good, and resigning for good signs a permanent resignation", async () => {
  const { log, command } = screenFor({ identity: asValidator, props: { status: "resigned-temporary" } });
  await screen.findByRole("button", { name: "Revoke the resignation" });
  expect(screen.queryByRole("button", { name: "Resign as a validator for now" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resign as a validator for good" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByText("What happens").nextElementSibling?.textContent).toMatch(/resignation is permanent/);
  expect(command).toHaveBeenCalledWith("id_draft_validator_resign", { link: 3, key: 2, kind: "permanent" });
  expect(log).not.toContain("id_draft_sign");
});

test("a validator that resigned for good has nothing to resign or revoke", async () => {
  screenFor({ identity: asValidator, props: { status: "resigned-permanent" } });
  await screen.findByText(/resigned for good/);
  expect(screen.queryByRole("button", { name: /Resign as a validator|Revoke the resignation/ })).toBeNull();
});

test("a tracked validator account shows no resign or revoke buttons", async () => {
  screenFor({ identity: asValidator, props: { status: "active", canSign: false } });
  await screen.findByText(/tracked only/);
  expect(screen.queryByRole("button", { name: /Resign as a validator|Revoke the resignation/ })).toBeNull();
});

test("the node's refusal of an early revoke is worded", async () => {
  screenFor({ identity: asValidator, props: { status: "resigned-temporary" }, platform: { overrides: { id_signed_submit: () => { throw notSent("revoke_too_early"); } } } });
  fireEvent.click(await screen.findByRole("button", { name: "Revoke the resignation" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/106 blocks.*Nothing was sent/);
});

// ---- the key change is off for now -------------------------------------------------------------------------

const accountOperations = {} as unknown as NonNullable<ValidatorActionsProps["account"]>;

test.each([true, false])("share declaration respects the balance preference when funded is %s", async funded => {
  const balance = funded ? 5n * ROOT : 300n;
  const base = testOperationScreen({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS } });
  const reader = { ...configurationReader(), account: async () => ({ balance }) };
  const account = {
    ...base.props.operations,
    platform: { command: base.command, lockSettled: vi.fn() },
    read: async (run: (source: typeof reader) => Promise<unknown>) => run(reader),
    wallet: () => ({ address: FUNDED_ADDRESS }), pin: () => null, peers: () => [], addressCheck: () => null,
  } as unknown as NonNullable<ValidatorActionsProps["account"]>;
  const { props, rerender } = screenFor({ identity: asValidator, balance, props: { status: "active", account, hideBalances: true } });
  fireEvent.click(await screen.findByRole("button", { name: "Declare the reward share" }));
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  if (funded) {
    const review = within(await screen.findByLabelText("What you sign"));
    expect(review.queryByText(/balance after/i)).toBeNull();
    expect(review.getByText("Share for voters").nextElementSibling?.textContent).toContain("25.5 percent");
    expect(review.getByText("Fee")).toBeTruthy();
    expect(review.getByText("Paid from").nextElementSibling?.textContent).toContain(FUNDED_ADDRESS);
    rerender(<ValidatorActions {...props} hideBalances={false} />);
    expect(review.getByText(/balance after/i)).toBeTruthy();
    rerender(<ValidatorActions {...props} />);
    expect(review.queryByText(/balance after/i)).toBeNull();
  } else {
    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("holds •••• ROOT");
    expect(error.textContent).toContain("network fee");
    rerender(<ValidatorActions {...props} hideBalances={false} />);
    expect(error.textContent).toContain("holds 0.0000000000000003 ROOT");
    expect(screen.queryByRole("button", { name: "Sign and send" })).toBeNull();
  }
  expect(base.command.mock.calls.some(([name]) => name === "id_draft_sign" || name === "id_signed_submit")).toBe(false);
});

test("permanent resignation still allows a reward share declaration", async () => {
  const account = {
    ...testOperationScreen({ kind: "share-declare" }).props.operations,
    wallet: () => ({ address: FUNDED_ADDRESS }), addressCheck: () => null,
    read: async () => null, pin: () => null,
  } as unknown as NonNullable<ValidatorActionsProps["account"]>;
  const { log } = screenFor({ identity: asValidator, props: { status: "resigned-permanent", account } });
  await screen.findByText("Permanent resignation cannot be undone. Reward sharing is still available.");
  expect(screen.queryByRole("button", { name: /Resign as a validator|Revoke the resignation|Change a validator key/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Declare the reward share" }));
  expect(await screen.findByLabelText("Share for voters (percent)")).toBeTruthy();
  expect(log).not.toContain("id_draft_sign");
});

test("a retained reward declaration cannot be retried while disconnected", async () => {
  const balance = 5n * ROOT;
  const base = testOperationScreen({ kind: "share-declare", operation: { shareBasisPoints: 2550, intervalDays: 7, payout: FUNDED_ADDRESS } });
  const reader = { ...configurationReader(), account: async () => ({ balance }) };
  const account = {
    ...base.props.operations,
    platform: { command: base.command, lockSettled: vi.fn() },
    read: async (run: (source: typeof reader) => Promise<unknown>) => run(reader),
    wallet: () => ({ address: FUNDED_ADDRESS }), pin: () => null, peers: () => [], addressCheck: () => null,
  } as unknown as NonNullable<ValidatorActionsProps["account"]>;
  const { props, rerender } = screenFor({ identity: asValidator, balance, props: { status: "active", account, hideBalances: true } });
  fireEvent.click(await screen.findByRole("button", { name: "Declare the reward share" }));
  fireEvent.change(screen.getByLabelText("Share for voters (percent)"), { target: { value: "25.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const original = base.command.getMockImplementation()!;
  base.command.mockImplementation(async (name, args) => {
    if (name === "id_signed_submit") throw new PqError("Timeout", "No answer");
    return original(name, args);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  const retry = await screen.findByRole<HTMLButtonElement>("button", { name: "Send again" });
  expect(retry.disabled).toBe(false);
  rerender(<ValidatorActions {...props} directoryUnavailable connectionPending />);
  expect(screen.getByRole("button", { name: "Send again" })).toBe(retry);
  expect(retry.disabled).toBe(true);
  fireEvent.click(retry);
  rerender(<ValidatorActions {...props} />);
  expect(screen.getByRole("button", { name: "Send again" })).toBe(retry);
  expect(retry.disabled).toBe(false);
  expect(base.command.mock.calls.filter(([name]) => name === "id_signed_submit")).toHaveLength(1);
});

test("a failed network check on Send again keeps the signed resignation", async () => {
  const { props, command } = screenFor({ identity: asValidator, props: { status: "active" } });
  const original = command.getMockImplementation()!;
  command.mockImplementation(async (name, args) => {
    if (name === "id_signed_submit") throw new PqError("Timeout", "No answer");
    return original(name, args);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  fireEvent.click(await screen.findByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  const retry = await screen.findByRole("button", { name: "Send again" });
  vi.mocked(props.operations.requireIdentity).mockImplementationOnce(() => { throw new Error("The network is not confirmed."); });
  fireEvent.click(retry);
  await screen.findByText(/The network is not confirmed/);
  // App keeps the page, and with it the signed transaction, only while the page asks for it.
  expect(askedOnLock("keep")).toBe(true);
});

test("a tracked permanently resigned validator cannot declare a share", async () => {
  screenFor({ identity: asValidator, props: { status: "resigned-permanent", account: accountOperations, canSign: false } });
  await screen.findByText(/tracked only/);
  expect(screen.queryByRole("button", { name: "Declare the reward share" })).toBeNull();
});

test("changing a validator key is not offered; the plain sentence stands in its place, and register, resign and revoke remain", async () => {
  screenFor({ identity: asValidator, props: { status: "active", account: accountOperations } });
  await screen.findByRole("button", { name: "Resign as a validator for now" });
  expect(screen.queryByRole("button", { name: /Change a validator key/ })).toBeNull();
  expect(screen.getByText("Changing a validator key from the wallet is not available yet. Your validator keeps its current keys.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Resign as a validator for good" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Declare the reward share" })).toBeTruthy();
  cleanup();
  screenFor({ identity: asValidator, props: { status: "resigned-temporary", account: accountOperations } });
  expect((await screen.findByRole("button", { name: "Revoke the resignation" }))).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Change a validator key/ })).toBeNull();
  cleanup();
  screenFor({ identity: none, props: { account: accountOperations } });
  expect((await registerButton()).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: /Change a validator key/ })).toBeNull();
});

// ---- an earlier send that is not settled ---------------------------------------------------------------------

test("a validator operation opened while an earlier send of the wallet is unsettled shows the warning on the details and on the review, and an admitted send clears it", async () => {
  holdUnresolved(FUNDED_ADDRESS, "ee".repeat(32), pin);
  const { log } = screenFor({ identity: asValidator, props: { status: "active" } });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
  fireEvent.click(screen.getByRole("button", { name: "Sign and send" }));
  await screen.findByRole("button", { name: "View activity" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBeUndefined();
  expect(log).toContain("id_signed_submit");
});

test("a validator operation without an unsettled send shows no warning", async () => {
  screenFor({ identity: asValidator, props: { status: "active" } });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("after a send that got no answer and Do not send, the next review of a validator operation still shows the warning", async () => {
  screenFor({ identity: asValidator, props: { status: "active" }, platform: { overrides: { id_signed_submit: () => { throw new PqError("Timeout", "no answer"); } } } });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  fireEvent.click(await screen.findByRole("button", { name: "Do not send" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED));
  fireEvent.click(await screen.findByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.getByRole("alert").textContent).toBe(MAY_HAVE_BEEN_RECEIVED);
});

test("a refused retry while an earlier send is unsettled keeps the tracked id and the sentence", async () => {
  holdUnresolved(FUNDED_ADDRESS, "ee".repeat(32), pin);
  screenFor({ identity: asValidator, props: { status: "active" }, platform: { overrides: { id_signed_submit: () => { throw notSent("bad_nonce"); } } } });
  fireEvent.click(await screen.findByRole("button", { name: "Resign as a validator for now" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(MAY_HAVE_BEEN_RECEIVED));
  expect(screen.getByRole("alert").textContent).not.toContain("Nothing was sent");
  expect(unresolvedSend(FUNDED_ADDRESS, pin)).toBe("ee".repeat(32));
});
