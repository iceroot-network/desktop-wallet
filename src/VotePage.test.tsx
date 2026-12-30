// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { VotePage, voteGuidance, voteMinimum } from "./VotePage";
import { VoteAlert } from "./VoteReview";
import { toPqError } from "./pqKeys";
import { ChainError } from "./shared/wallet-ops/heartwood";
import { forgetUnresolved } from "./shared/wallet-ops/transferSession";
import { addressFor } from "./test/addresses";
import { RECORDED } from "./test/heartwoodReplay";
import { recordedNetwork } from "./test/replay";
import { loadWalletData, safeText } from "./walletData";
import { testOperationScreen, transactionId } from "./test/operationScreen";

afterEach(cleanup);

const entries = [{ validator: "alder", basisPoints: 5000 }, { validator: "balsam", basisPoints: 5000 }];
const options = {
  rules: { minEntries: 2, maxEntries: 3, maxBasisPointsPerValidator: 5001 },
  validators: entries.map(({ validator }) => ({ name: validator, address: `address of ${validator}` })),
  // Reselecting both validators changes their shares by one basis point.
  identity: { vote: [{ validator: "alder", basisPoints: 4999 }, { validator: "balsam", basisPoints: 5001 }], canVote: true },
};

describe("voting wallet labels", () => {
  const sun = "\u2600\ufe0f";
  const direction = "\\u{202E}";
  const selector = "\\u{FE0F}";
  const space = "\\u{0020}";
  const joiner = String.fromCodePoint(0x200d);
  const worker = String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb);
  const family = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
  const heart = String.fromCodePoint(0x2764, 0xfe0f, 0x200d, 0x1f525);
  const keycap = String.fromCodePoint(0x31, 0xfe0f, 0x20e3);
  const escapedJoiner = "\\u{200D}";

  test("non-local text still escapes selectors and joiners", () => {
    expect(safeText(sun)).toBe("\u2600" + selector);
    expect(safeText(worker)).toBe(worker.replace(joiner, escapedJoiner));
    expect(safeText(keycap)).toBe(keycap.replace("\ufe0f", selector));
  });

  for (const canSign of [true, false]) {
    test.each([
      ["emoji presentation", sun, sun],
      ["joined profession", worker, worker],
      ["family with two joiners", family, family],
      ["joined heart", heart, heart],
      ["keycap", keycap, keycap],
      ["incomplete keycap", "1\ufe0f", "1" + selector],
      ["joiner between letters", "A" + joiner + "B", "A" + escapedJoiner + "B"],
      ["unknown join between pictographs", sun + joiner + sun, sun + escapedJoiner + sun],
      ["stray joiner after an emoji", worker + joiner, worker + escapedJoiner],
      ["adjacent emoji and direction override", heart + keycap + "\u202e", heart + keycap + direction],
      ["direction override", "Savings\u202e", "Savings" + direction],
      ["selector after a letter", "A\ufe0f", "A" + selector],
      ["consecutive spaces", "A  B", "A" + space + space + "B"],
      ["repeated selector", sun + "\ufe0f", sun + selector],
      ["combined label", "\u2600\ufe0f Savings\u202e A\ufe0f  \u2600\ufe0f\ufe0f",
        sun + " Savings" + direction + " A" + selector + space + space + sun + selector],
    ])(`%s (signing ${canSign})`, async (_, name, label) => {
      const { props } = testOperationScreen({});
      props.operations.votingOptions.mockResolvedValue(options);
      render(<VotePage {...props} canSign={canSign} walletName={name} />);
      await screen.findByRole("button", { name: "Details for alder" });
      expect(document.querySelector(".vt-context strong")?.textContent).toBe(label);
      if (!canSign) expect(document.querySelector(".vt-view-only summary")?.textContent).toContain(label);
    });
  }
});

test.each(["same", "reversed"])("the %s allocation cannot be reviewed again", async order => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  const vote = order === "same" ? entries : [...entries].reverse();
  props.operations.votingOptions.mockResolvedValue({ ...options, identity: { vote, canVote: true } });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(review.disabled).toBe(true);
  const notice = screen.getByText("This is already your current vote.");
  expect(notice.getAttribute("role")).toBe("status");
  expect(review.getAttribute("aria-describedby")).toBe(notice.id);
  fireEvent.submit(review.form!);
  expect(props.operations.identity).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect(screen.queryByText("This is already your current vote.")).toBeNull();
  expect(screen.getByText(/Select 1 more/)).toBeTruthy();
});

test.each(["vote", "withdraw"])("native cost requires a current fee balance for %s", async action => {
  const voting = action === "vote";
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries: voting ? entries : [] } });
  const vote = voting ? [] : entries;
  props.operations.votingOptions.mockResolvedValue({ ...options, identity: { canVote: true, vote } });
  props.operations.votingValidators.mockResolvedValue(options.validators);
  props.operations.identity.mockResolvedValue({ name: null, validator: false, nonce: 0n, vote });
  props.operations.balance.mockRejectedValueOnce(new Error("Sample failure")).mockResolvedValueOnce(1000n).mockResolvedValue(999n);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: voting ? "Vote for validators" : "Withdraw vote" }));
  if (voting) fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  const review = () => fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  review();
  expect((await screen.findByRole("alert")).textContent).toContain("Could not verify the balance. Please try again.");
  review();
  fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  expect((await screen.findByRole("alert")).textContent).toContain("There is not enough ROOT to cover the network fee.");
  expect(command.mock.calls.map(([key]) => key)).not.toContain("id_draft_sign");
});

test("a remainder moving to another validator changes the vote", async () => {
  const { props, command } = testOperationScreen({});
  const validators = [...options.validators, { name: "cedar", address: "third" }];
  const vote = [
    { validator: "cedar", basisPoints: 3333 },
    { validator: "balsam", basisPoints: 3333 },
    { validator: "alder", basisPoints: 3334 },
  ];
  props.operations.votingOptions.mockResolvedValue({ ...options, validators, identity: { vote, canVote: true } });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  const toggle = (name: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));
  toggle(/^alder/); toggle(/^balsam/); toggle(/^cedar/);
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(review.disabled).toBe(true);
  toggle(/^alder/); toggle(/^alder/);
  expect(review.disabled).toBe(false);
  expect(screen.queryByText("This is already your current vote.")).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test.each(["review", "signing"])("a matching vote learned just before %s stops a new operation", async stage => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  const current = { name: null, validator: false, nonce: 1n, vote: [...entries].reverse() };
  props.operations.votingOptions.mockResolvedValue(options);
  props.operations.votingValidators.mockResolvedValue(options.validators);
  if (stage === "signing") props.operations.identity.mockResolvedValueOnce({ ...current, vote: options.identity.vote });
  props.operations.identity.mockResolvedValue(current);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  if (stage === "signing") fireEvent.click(await screen.findByRole("button", { name: "Sign and send" }));
  expect(await screen.findByText("This is already your current vote.")).toBeTruthy();
  const calls = command.mock.calls.map(([name]) => name);
  expect(calls).not.toContain("id_draft_sign");
  expect(calls).not.toContain("id_signed_submit");
  if (stage === "review") {
    expect(calls).not.toContain("id_draft_vote");
    fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
    expect(screen.queryByText("This is already your current vote.")).toBeNull();
  }
});

test("a bad allocation blocks voting and retry waits for a verified answer", async () => {
  const { props, command } = testOperationScreen({});
  let finish!: (value: typeof options) => void;
  const pending = new Promise<typeof options>(resolve => { finish = resolve; });
  props.operations.votingOptions.mockResolvedValueOnce(options)
    .mockRejectedValueOnce(new ChainError("bad-answer", "Vote status unavailable", { what: "vote[]" }))
    .mockReturnValueOnce(pending);
  const { rerender } = render(<VotePage {...props} canSign height={1n} />);
  expect(await screen.findByRole("button", { name: "Withdraw vote" })).toBeTruthy();
  rerender(<VotePage {...props} canSign height={2n} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Vote status unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.queryByRole("button", { name: "Withdraw vote" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Vote for validators" })).toBeNull();
  await act(async () => finish({ ...options, identity: { vote: [], canVote: true } }));
  expect(await screen.findByRole("button", { name: "Vote for validators" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Withdraw vote" })).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test.each(["vote", "withdraw"])("a new %s stops on a broken current allocation before review or signing", async action => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries: action === "vote" ? entries : [] } });
  const current = { name: null, validator: false, nonce: 0n, vote: action === "vote" ? [] : entries };
  props.operations.votingOptions.mockResolvedValue({ ...options, identity: { canVote: true, vote: current.vote } });
  props.operations.votingValidators.mockResolvedValue(options.validators);
  const invalid = new ChainError("bad-answer", "Vote status unavailable", { what: "vote[]" });
  props.operations.identity.mockRejectedValueOnce(invalid).mockResolvedValueOnce(current).mockRejectedValueOnce(invalid);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: action === "vote" ? "Vote for validators" : "Withdraw vote" }));
  if (action === "vote") fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  const review = screen.getByRole("button", { name: "Review transaction" });
  fireEvent.click(review);
  expect(await screen.findByText("Vote status unavailable")).toBeTruthy();
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_vote");
  fireEvent.click(review);
  const sign = await screen.findByRole("button", { name: "Sign and send" });
  expect(screen.queryByText("Vote status unavailable")).toBeNull();
  fireEvent.click(sign);
  expect(await screen.findByText("Vote status unavailable")).toBeTruthy();
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
  expect(props.operations.identity).toHaveBeenCalledTimes(3);
});

test("removing flagged picks across a filter keeps the others and respects the network minimum", async () => {
  const { props, command } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({
    ...options, validators: [{ ...options.validators[0], noAttestation: true }, options.validators[1]],
  });
  render(<VotePage {...props} canSign />);
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "balsam" } });
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Remove flagged/ }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  expect(screen.getByText(/Select 1 more/)).toBeTruthy();
  expect(command).not.toHaveBeenCalled();
});

test.each([true, false])("review refreshes the relay vote verdict to %s without changing the selection", async offline => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  const validators = (voteOffline: boolean) => [{ ...options.validators[0], voteOffline }, options.validators[1]];
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: validators(!offline) });
  props.operations.votingValidators.mockResolvedValue(validators(offline));
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  const choice = screen.getByRole("checkbox", { name: /^alder/ });
  expect(choice.getAttribute("aria-label")?.includes("Vote unavailable")).toBe(!offline);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign and send" }).disabled).toBe(offline);
  if (offline) {
    expect(review.getByRole("alert").textContent).toContain("The relay would reject this vote for alder. Remove the validator or try again later.");
  } else {
    expect(review.queryByRole("alert")).toBeNull();
  }
  fireEvent.click(review.getByRole("button", { name: "View all 2 validators" }));
  expect(review.getAllByText("5000 basis points")).toHaveLength(2);
  expect(!!review.queryByText(/Vote unavailable/)).toBe(offline);
  expect(review.queryByText(/No attestation/)).toBeNull();
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
});

test("validator details explain an explicit relay refusal without claiming a missing attestation", async () => {
  const { props } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({
    ...options, validators: [{ ...options.validators[0], voteOffline: true }, options.validators[1]],
  });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Details for alder" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("The relay would reject this vote for alder. Remove the validator or try again later.")).toBeTruthy();
  expect(dialog.queryByText(/No recent attestation/)).toBeNull();
});

test("a relay refusal and a missing legacy attestation have separate warnings", async () => {
  const { props } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  props.operations.votingValidators.mockResolvedValue([
    { ...options.validators[0], voteOffline: true },
    { ...options.validators[1], noAttestation: true },
  ]);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  const alert = review.getByRole("alert").textContent;
  expect(alert).toContain("The relay would reject this vote for alder.");
  expect(alert).toContain("No recent attestation for balsam.");
});

test("review refreshes warnings without changing the draft and drops the draft on removal", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  props.operations.votingValidators.mockResolvedValue([{ ...options.validators[0], noAttestation: true }, options.validators[1]]);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByRole("alert").textContent).toContain("alder");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign and send" }).disabled).toBe(true);
  fireEvent.click(review.getByRole("button", { name: "View all 2 validators" }));
  expect(review.getAllByText("5000 basis points")).toHaveLength(2);
  await act(async () => fireEvent.click(review.getByRole("button", { name: /Remove flagged/ })));
  expect(command).toHaveBeenCalledWith("id_draft_release", { draft: 7 });
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^alder/ }).checked).toBe(false);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
});

test.each([
  { position: "above", top: 30, height: 60 },
  { position: "below", top: 420, height: 60 },
  { position: "inside", top: 150, height: 60 },
  { position: "taller than the viewport", top: 390, height: 380 },
])("vote warning placement scrolls only the page ($position)", ({ top, height }) => {
  const view = (refusal?: string) => <main className="content">
    <VoteAlert validators={options.validators} flagged={["alder"]} remove={() => {}} refusal={refusal} />
  </main>;
  const { rerender } = render(view());
  const page = screen.getByRole("main");
  const warning = screen.getByRole("alert");
  Object.defineProperty(page, "clientHeight", { value: 300 });
  page.scrollTop = 260;
  page.getBoundingClientRect = () => new DOMRect(0, 80, 800, 300);
  warning.getBoundingClientRect = () => new DOMRect(0, top, 800, height);
  let movedFrame = false;
  warning.scrollIntoView = () => { movedFrame = true; };
  rerender(view("The relay refused this vote."));
  expect(movedFrame).toBe(false);
  const visibleTop = top - (page.scrollTop - 260);
  expect(visibleTop).toBeGreaterThanOrEqual(80);
  expect(visibleTop + Math.min(height, 300)).toBeLessThanOrEqual(380);
  if (top >= 80 && top + height <= 380) expect(page.scrollTop).toBe(260);
});

const verificationWarning = "Could not verify every selected validator. Check again before signing.";

async function reviewPicks({ props }: ReturnType<typeof testOperationScreen>) {
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  for (const name of [/^alder/, /^balsam/]) fireEvent.click(screen.getByRole("checkbox", { name }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  return screen.findByRole<HTMLButtonElement>("button", { name: "Sign and send" });
}

test.each([
  { reason: "missing", fresh: [options.validators[0]] },
  { reason: "replaced", fresh: [options.validators[0], { ...options.validators[1], address: "changed" }] },
  { reason: "blank", fresh: [] },
])("a validator check with a $reason result keeps the original vote unsigned until a complete retry", async ({ fresh }) => {
  const flow = testOperationScreen({ kind: "vote", operation: { entries } });
  const { operations } = flow.props;
  operations.votingOptions.mockResolvedValue(options);
  operations.votingValidators.mockResolvedValueOnce(fresh).mockResolvedValue([...options.validators].reverse());
  const sign = await reviewPicks(flow);
  expect(sign.disabled).toBe(true);
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByRole("alert").textContent).toContain(verificationWarning);
  fireEvent.click(review.getByRole("button", { name: "View all 2 validators" }));
  expect(review.getByText("address of balsam")).toBeTruthy();
  expect(review.getAllByText("5000 basis points")).toHaveLength(2);
  fireEvent.click(review.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(sign.disabled).toBe(false));
  expect(review.queryByRole("alert")).toBeNull();
  expect(review.getByText("address of balsam")).toBeTruthy();
  expect(flow.command.mock.calls.filter(([name]) => name === "id_draft_vote")).toHaveLength(1);
  expect(flow.command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
});

test.each(["missing", "replaced"])("a delayed list with a %s validator cannot change a selection", async change => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  const fresh = [options.validators[0]];
  if (change === "replaced") fresh.push({ ...options.validators[1], address: "changed" });
  let finish!: (value: typeof options) => void;
  const pending = new Promise<typeof options>(resolve => { finish = resolve; });
  props.operations.votingOptions.mockResolvedValueOnce(options).mockReturnValueOnce(pending)
    .mockResolvedValue({ ...options, validators: fresh });
  props.operations.votingValidators.mockResolvedValue(fresh);
  render(<VotePage {...props} canSign height={1n} />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  expect(props.operations.votingOptions).toHaveBeenCalledTimes(2);
  await act(async () => finish({ ...options, validators: fresh }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  fireEvent.click(review.getByRole("button", { name: "View all 2 validators" }));
  expect(review.getByText("address of balsam")).toBeTruthy();
  expect(review.getByText(verificationWarning)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign and send" }).disabled).toBe(true);
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await screen.findByRole("button", { name: "Vote for validators" });
  expect(!!screen.queryByRole("checkbox", { name: /^balsam/ })).toBe(change === "replaced");
});

test.each(["missing", "replaced", "empty", "offline"])("vote review names only unverifiable selections (%s)", async mode => {
  const flow = testOperationScreen({ kind: "vote", operation: { entries } });
  const { operations } = flow.props;
  operations.votingOptions.mockResolvedValue(options);
  const latest = operations.votingValidators;
  if (mode === "offline") latest.mockRejectedValueOnce(new Error("Offline"));
  else latest.mockResolvedValueOnce(mode === "empty" ? [] : mode === "missing" ? [options.validators[0]]
    : [options.validators[0], { ...options.validators[1], address: "changed" }]);
  latest.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(options.validators);
  const sign = await reviewPicks(flow);
  const review = within(screen.getByLabelText("What you sign"));
  const missing = (name: string) => `Could not verify the selection for ${name}.`;
  expect(sign.disabled).toBe(true);
  expect(review.getByText(verificationWarning)).toBeTruthy();
  expect(review.queryAllByText(missing("balsam"))).toHaveLength(mode === "offline" ? 0 : 1);
  expect(review.queryAllByText(missing("alder"))).toHaveLength(mode === "empty" ? 1 : 0);
  expect(review.getByRole("alert").textContent).not.toContain("changed");
  await act(async () => fireEvent.click(review.getByRole("button", { name: "Check again" })));
  expect(sign.disabled).toBe(true);
  expect(review.getByText(verificationWarning)).toBeTruthy();
  expect(review.queryByText(/Could not verify the selection/)).toBeNull();
  fireEvent.click(review.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(sign.disabled).toBe(false));
  expect(review.queryByRole("alert")).toBeNull();
  expect(flow.command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
});

test("an incomplete list distinguishes a fresh refusal from a stale one", async () => {
  const flow = testOperationScreen({ kind: "vote", operation: { entries } });
  const { operations } = flow.props;
  operations.votingOptions.mockResolvedValue({
    ...options, validators: [options.validators[0], { ...options.validators[1], voteOffline: true }],
  });
  operations.votingValidators.mockResolvedValue([{ ...options.validators[0], voteOffline: true }]);
  const sign = await reviewPicks(flow);
  expect(sign.disabled).toBe(true);
  const review = within(screen.getByLabelText("What you sign"));
  expect(review.getByText(verificationWarning)).toBeTruthy();
  expect(review.getByText(/reject this vote for alder\./)).toBeTruthy();
  expect(review.queryByText(/reject .*balsam/)).toBeNull();
  await act(async () => fireEvent.click(review.getByRole("button", { name: "Remove flagged validators" })));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^alder/ }).checked).toBe(false);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
});

test.each([
  { reason: "refusal", change: { voteOffline: true }, notice: /reject this vote for alder/ },
  { reason: "legacy warning", change: { noAttestation: true }, notice: /No recent attestation/ },
  { reason: "missing reply", change: null, notice: verificationWarning },
])("a last-minute $reason stops signing even after a complete review", async ({ change, notice }) => {
  const flow = testOperationScreen({ kind: "vote", operation: { entries } });
  const { operations } = flow.props;
  operations.votingOptions.mockResolvedValue({ ...options, validators: [...options.validators, { name: "cedar", address: "third" }] });
  operations.votingValidators.mockResolvedValueOnce(options.validators);
  if (change) operations.votingValidators.mockResolvedValue([{ ...options.validators[0], ...change }, options.validators[1]]);
  else operations.votingValidators.mockRejectedValue(new Error("Unavailable"));
  const sign = await reviewPicks(flow);
  expect(sign.disabled).toBe(false);
  await act(async () => fireEvent.click(sign));
  expect(operations.votingValidators).toHaveBeenCalledTimes(2);
  expect(screen.getByText(notice)).toBeTruthy();
  expect(sign.disabled).toBe(true);
  expect(flow.command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
});

test("locking during the final vote check discards the reply without signing", async () => {
  const flow = testOperationScreen({ kind: "vote", operation: { entries } });
  const { operations } = flow.props;
  let finish!: (validators: typeof options.validators) => void;
  operations.votingOptions.mockResolvedValue(options);
  operations.votingValidators.mockResolvedValueOnce(options.validators).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const sign = await reviewPicks(flow);
  fireEvent.click(sign);
  fireEvent.click(sign);
  expect(operations.votingValidators).toHaveBeenCalledTimes(2);
  await act(async () => flow.lockAll());
  await act(async () => finish(options.validators));
  expect(screen.queryByLabelText("What you sign")).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
  expect(flow.command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
});

test("a retry names the refused validator by address lookup and keeps earlier uncertainty", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue({
    ...options, validators: options.validators.map(item => ({ ...item, voteOffline: false })),
  });
  props.operations.votingValidators.mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue(options.validators);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const sign = await screen.findByRole<HTMLButtonElement>("button", { name: "Sign and send" });
  expect(screen.getByText(verificationWarning)).toBeTruthy();
  expect(sign.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(sign.disabled).toBe(false));
  expect(command.mock.calls.map(([name]) => name)).not.toContain("id_draft_sign");
  command.mockResolvedValueOnce({ signed: 9, id: transactionId, summary: "{}" })
    .mockRejectedValueOnce(toPqError({ code: "Timeout" }, "send"))
    .mockRejectedValueOnce(toPqError({ code: "NotSent", details: { refusal: "validator_offline", validator: options.validators[1].address } }, "send"));
  try {
    fireEvent.click(sign);
    fireEvent.click(await screen.findByRole("button", { name: "Send again" }));
    const message = (await screen.findByText(/balsam has not confirmed/)).textContent;
    expect(message).toContain("The network may already have received this transaction");
    expect(message).not.toContain("Nothing was sent");
    expect(props.operations.votingValidators).toHaveBeenCalledTimes(3);
    expect(command.mock.calls.filter(([name]) => name === "id_draft_sign")).toHaveLength(1);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send again" }).disabled).toBe(true);
  } finally {
    forgetUnresolved();
  }
});

test("voting requires the network minimum and reviews the exact shares", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  props.operations.votingValidators.mockResolvedValue(options.validators);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect(screen.getByRole("progressbar", { name: "Selected validators" }).getAttribute("aria-valuetext")).toBe("1 selected, minimum 2, maximum 3");
  expect(screen.getByText("Draft share per validator").nextElementSibling?.textContent).toBe("100.00%");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /^balsam/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  const review = within(screen.getByLabelText("What you sign"));
  const toggle = review.getByRole("button", { name: "View all 2 validators", expanded: false });
  expect(review.queryByRole("list")).toBeNull();
  expect(review.getByText("50%").textContent).toContain("per validator");
  expect(review.getByText(transactionId)).toBeTruthy();
  expect(review.getByText("This replaces your current vote.")).toBeTruthy();
  fireEvent.click(toggle);
  const breakdown = review.getByRole("region", { name: "Validator shares and addresses" });
  expect(toggle.getAttribute("aria-controls")).toBe(breakdown.id);
  expect(within(breakdown).getAllByText("5000 basis points")).toHaveLength(2);
  expect(within(breakdown).getByText("address of alder")).toBeTruthy();
  fireEvent.click(toggle);
  expect(review.queryByRole("list")).toBeNull();
  expect(command).toHaveBeenCalledWith("id_draft_vote", { link: 3, key: 2, entries: JSON.stringify(entries), memo: null });
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
});

test("a rounded split follows the checked draft order and matches addresses by name", async () => {
  const draft = [
    { validator: "cedar", basisPoints: 3333 },
    { validator: "balsam", basisPoints: 3333 },
    { validator: "alder", basisPoints: 3334 },
  ];
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries: draft } }, "testnet");
  const validators = [...options.validators, { name: "cedar", address: "address of cedar" }];
  props.operations.votingValidators.mockResolvedValue(validators);
  props.operations.votingOptions.mockResolvedValue({
    ...options, validators,
    identity: { ...options.identity, vote: [] },
  });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  for (const name of [/^alder/, /^balsam/, /^cedar/]) fireEvent.click(screen.getByRole("checkbox", { name }));
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  const review = within(await screen.findByLabelText("What you sign"));
  expect(review.getByText("33.33%–33.34%")).toBeTruthy();
  expect(review.getByText("testnet · Chain 17668")).toBeTruthy();
  expect(review.getByText("0.000000000000001").textContent).toContain("tROOT");
  expect(review.queryByText(/replaces your current vote/)).toBeNull();
  fireEvent.click(review.getByRole("button", { name: "View all 3 validators" }));
  const items = review.getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(within(items[0]).getByText("address of cedar")).toBeTruthy();
  expect(within(items[0]).getByText("33.33%")).toBeTruthy();
  expect(within(items[2]).getByText("address of alder")).toBeTruthy();
  expect(within(items[2]).getByText("3334 basis points")).toBeTruthy();
  expect(command.mock.calls.map(call => call[0])).not.toContain("id_draft_sign");
});

test("withdrawal shows the current vote and drafts an empty replacement", async () => {
  const { props, command } = testOperationScreen({ kind: "vote", operation: { entries: [] } });
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Withdraw vote" }));
  expect(screen.getByText(/Withdrawing removes your current vote/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review transaction" }));
  await screen.findByRole("button", { name: "Sign and send" });
  expect(within(screen.getByLabelText("What you sign")).getByText("Withdraw vote")).toBeTruthy();
  expect(props.operations.votingValidators).not.toHaveBeenCalled();
  expect(command).toHaveBeenCalledWith("id_draft_vote", { link: 3, key: 2, entries: "[]", memo: null });
});

test("a validator account sees the current vote without either signing action", async () => {
  const { props } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({ ...options, identity: { ...options.identity, canVote: false } });
  render(<VotePage {...props} canSign />);
  expect(await screen.findByText("Validator accounts cannot vote.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Vote for validators" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Withdraw vote" })).toBeNull();
});

test("the picker finds validators by name or address, counts the choice and says why Review waits", async () => {
  const { props } = testOperationScreen({ kind: "vote", operation: { entries } });
  props.operations.votingOptions.mockResolvedValue(options);
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  expect(screen.getByText("0 selected of 2")).toBeTruthy();
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  const guidance = screen.getByText("Select 2 more. Minimum 2 validators needed.");
  expect(guidance.getAttribute("role")).toBe("status");
  expect(review.previousElementSibling).toBe(guidance);
  expect(review.getAttribute("aria-describedby")).toBe(guidance.id);
  expect(review.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Find a validator"), { target: { value: "BAL" } });
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /^balsam/ }));
  expect(screen.getByText("1 selected of 2 · 1 shown")).toBeTruthy();
  expect(screen.getByText("Select 1 more. Minimum 2 validators needed.")).toBe(guidance);
  // The choice survives the filter, and the address finds a validator too.
  fireEvent.change(screen.getByLabelText("Find a validator"), { target: { value: "address of alder" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect(guidance.textContent).toBe("");
  expect(review.hasAttribute("aria-describedby")).toBe(false);
  expect(review.disabled).toBe(false);
  const list = screen.getByRole("region", { name: "Validator list" });
  expect(list.tabIndex).toBe(0);
  const search = within(list).getByRole("searchbox");
  search.focus();
  fireEvent.click(search);
  expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
  expect(screen.getByText("2 selected of 2 · 1 shown")).toBeTruthy();
  fireEvent.change(search, { target: { value: "zzz" } });
  expect(screen.getByText(/No validator matches/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear choice" }));
  expect(screen.getByText(/^0 selected of 2/)).toBeTruthy();
  expect(screen.getByText("Select 2 more. Minimum 2 validators needed.")).toBe(guidance);
  expect(review.disabled).toBe(true);
});

test("voteGuidance names the number missing or in excess", () => {
  const rules = { minEntries: 20, maxEntries: 25, maxBasisPointsPerValidator: 500 };
  expect(voteGuidance(18, rules, "x")).toBe("Select 2 more.\nMinimum 20 validators needed.");
  expect(voteGuidance(0, { ...rules, minEntries: 1, maxBasisPointsPerValidator: 10_000 }, "x")).toBe("Select 1 more.\nMinimum 1 validator needed.");
  expect(voteGuidance(27, rules, "x")).toBe("Review needs at most 25 validators: remove 2.");
  expect(voteGuidance(20, rules, null)).toBeNull();
  expect(voteGuidance(20, rules, "Each validator can receive at most 5% of your vote. Choose more validators.")).toBe("Each validator can receive at most 5% of your vote. Choose more validators.");
});

async function votingWallet() {
  const { net } = await recordedNetwork({ overrides: {
    "/network/status": { ...RECORDED.status, metadata: { ...RECORDED.status.metadata, seats: 8 } },
  } });
  const read = await loadWalletData(net, []);
  const validators = [...options.validators, ...Array.from({ length: 26 }, (_, index) => {
    const name = "pine" + String.fromCharCode(97 + index);
    return { name, address: addressFor(name) };
  })].map((candidate, i) => ({ ...read.validators[0], ...candidate, rank: i + 1 }));
  return { net, data: { ...read, validators }, selectedWalletId: "", onSelectWallet: () => {} };
}

test("a payment refresh also withholds the voting balance and its title", async () => {
  const wallet = await votingWallet();
  const ref = { id: "waiting", name: "Sample", address: addressFor("waiting") };
  const data = await loadWalletData(wallet.net, [ref]);
  const { props } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue(options);
  const page = (waiting: boolean) => <VotePage {...props} canSign wallet={{ ...wallet,
    selectedWalletId: ref.id, data: { ...data, wallets: [{ ...data.wallets[0], awaitingRefresh: waiting ? true : undefined }] },
  }} />;
  const view = render(page(true));
  const balance = (await screen.findByText("Voting balance")).nextElementSibling!;
  expect(balance.hasAttribute("title")).toBe(false);
  expect(balance.textContent).toContain("Updating…");
  view.rerender(page(false));
  expect(balance.hasAttribute("title")).toBe(true);
});

test.each([true, false])("voting filters by registration and resignation without offering standby when canSign is %s", async canSign => {
  const wallet = await votingWallet();
  const { props } = testOperationScreen({});
  const statuses = ["active", "resigned-temporary", "resigned-permanent"] as const;
  const validators = statuses.map((status, index) => ({ ...wallet.data.validators[index], status }));
  wallet.data.validators = validators;
  props.operations.votingOptions.mockResolvedValue({ ...options, validators });
  render(<VotePage {...props} canSign={canSign} wallet={wallet} />);
  const filter = await screen.findByRole("combobox", { name: "Filter validators by status" });
  expect(within(filter).getAllByRole("option").map(option => option.textContent)).toEqual([
    "Filters", "registered", "resigned for now", "resigned for good",
  ]);
  for (const { status, name } of validators) {
    fireEvent.change(filter, { target: { value: status } });
    expect(screen.getAllByRole("rowheader")).toHaveLength(1);
    expect(screen.getByRole("button", { name: `Details for ${name}` })).toBeTruthy();
  }
  fireEvent.change(filter, { target: { value: "all" } });
  expect(screen.getAllByRole("rowheader")).toHaveLength(3);
});

test("view-only voting pages by current seats, keeps rank order on refresh and offers no editing", async () => {
  const wallet = await votingWallet();
  const { props } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: [...wallet.data.validators].reverse() });
  const page = (height: bigint) => <VotePage {...props} canSign={false} wallet={wallet} height={height} />;
  const { container, rerender } = render(page(1n));
  await screen.findByRole("button", { name: "Details for alder" });
  const rows = () => [...container.querySelectorAll("tbody .vt-rank")].map(cell => cell.firstChild?.textContent);
  expect(rows()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  expect(screen.getByText("Seat line").closest("tr")?.getAttribute("data-seat-line")).toBe("below");
  fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Compact rows" }));
  await act(async () => rerender(page(2n)));
  expect(props.operations.votingOptions).toHaveBeenCalledTimes(2);
  expect(rows()).toEqual(["9", "10", "11", "12", "13", "14", "15", "16"]);
  expect(screen.queryByText("Seat line")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
});

test("the voting table shows the current vote, edits it across pages and filters and restores it on cancel", async () => {
  const { props, command } = testOperationScreen({});
  const wallet = await votingWallet();
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: wallet.data.validators });
  render(<VotePage {...props} canSign wallet={wallet} />);
  const alder = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^alder/ });
  expect(alder.checked).toBe(true);
  fireEvent.click(alder);
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  const tree = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /^pine/ })[0];
  fireEvent.click(tree);
  const treeName = tree.getAttribute("aria-label")!;
  fireEvent.click(screen.getByRole("button", { name: /^Selected/ }));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: treeName }).checked).toBe(true);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect((await screen.findByRole<HTMLInputElement>("checkbox", { name: /^alder/ })).checked).toBe(true);
  expect(command).not.toHaveBeenCalled();
});

test("selecting the page respects the relay maximum and exact remainder, and never submits on search", async () => {
  const { props, command } = testOperationScreen({});
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: [...options.validators,
    { name: "birch", address: "address of birch" }, { name: "lily", address: "address of lily" }] });
  render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select validators on this page" }));
  expect(screen.getByText("3 selected of 4")).toBeTruthy();
  expect(screen.getByText("33.33% – 33.34%")).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^lily/ }).disabled).toBe(true);
  expect(fireEvent.keyDown(screen.getByLabelText("Find a validator"), { key: "Enter" })).toBe(false);
  expect(command).not.toHaveBeenCalled();
});

test("a view-only wallet can inspect a full address without offering selection or review", async () => {
  const { props, command } = testOperationScreen({});
  const address = addressFor("alder");
  props.operations.votingOptions.mockResolvedValue({ ...options, validators: [{ name: "alder", address }] });
  render(<VotePage {...props} canSign={false} signingPrompt={<p>Choose another wallet.</p>} />);
  const details = await screen.findByRole("button", { name: "Details for alder" });
  expect(details.title).toBe(address);
  expect(within(details).getByText(`${address.slice(0, 10)}…${address.slice(-6)}`)).toBeTruthy();
  expect(within(screen.getByRole("table")).queryByText(address)).toBeNull();
  fireEvent.click(details);
  expect(within(screen.getByRole("dialog")).getByText(address)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Select validator|Deselect validator/ })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Review transaction" })).toBeNull();
  expect(command).not.toHaveBeenCalled();
});

test.each(["Vote for validators", "Withdraw vote"])("a failed re-read keeps %s open and closing waits for fresh data", async action => {
  const { props } = testOperationScreen({});
  let finishRead!: (value: typeof options) => void;
  const afterClose = new Promise<typeof options>(resolve => { finishRead = resolve; });
  props.operations.votingOptions.mockResolvedValueOnce(options).mockRejectedValueOnce(new Error("Relay unavailable"))
    .mockReturnValueOnce(afterClose).mockReturnValue(afterClose);
  render(<VotePage {...props} canSign height={1n} />);
  fireEvent.click(await screen.findByRole("button", { name: action }));
  if (action === "Vote for validators") fireEvent.click(screen.getByRole("checkbox", { name: /^alder/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Relay unavailable");
  if (action === "Vote for validators") {
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^alder/ }).checked).toBe(true);
  } else {
    expect(screen.getByRole("region", { name: "Vote to withdraw" })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("checkbox", { name: /^alder/ })).toBeNull();
  expect(screen.getByRole("status")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Withdraw vote" })).toBeNull();

  await act(async () => finishRead({ ...options, identity: { ...options.identity, vote: [] } }));
  const alder = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^alder/ });
  expect(alder.checked).toBe(false);
  fireEvent.click(alder);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^balsam/ }).checked).toBe(false);
});

test("the least number of validators comes from the rules, never from a fixed number", () => {
  const rules = (maxBasisPointsPerValidator: number, minEntries = 1) => ({ minEntries, maxEntries: 100, maxBasisPointsPerValidator });
  expect(voteMinimum(rules(500))).toBe(20);
  expect(voteMinimum(rules(400))).toBe(25);
  expect(voteMinimum(rules(3000))).toBe(4);
  expect(voteMinimum(rules(5000))).toBe(2);
  expect(voteMinimum(rules(10_000))).toBe(1);
  // A cap that does not divide 10000 rounds up, and the network's own minimum still counts when it is larger.
  expect(voteMinimum(rules(750))).toBe(14);
  expect(voteMinimum(rules(500, 30))).toBe(30);
  expect(voteMinimum(rules(0, 3))).toBe(3);
  expect(voteGuidance(7, rules(500), "x")).toBe("Select 13 more.\nMinimum 20 validators needed.");
  expect(voteGuidance(7, rules(400), "x")).toBe("Select 18 more.\nMinimum 25 validators needed.");
});

test("the picker says how many validators the share cap asks for, with live progress, and marks a share above the cap", async () => {
  const names = Array.from({ length: 24 }, (_, index) => `validator${String.fromCharCode(97 + index)}`);
  const wide = {
    rules: { minEntries: 1, maxEntries: 25, maxBasisPointsPerValidator: 500 },
    validators: names.map(name => ({ name, address: `address of ${name}` })),
    identity: { vote: [], canVote: true },
  };
  const { props } = testOperationScreen({ kind: "vote", operation: { entries: [] } });
  props.operations.votingOptions.mockResolvedValue(wide);
  const { container } = render(<VotePage {...props} canSign />);
  fireEvent.click(await screen.findByRole("button", { name: "Vote for validators" }));
  const minimum = () => container.querySelector(".vt-minimum");
  const share = () => screen.getByText("Draft share per validator").nextElementSibling as HTMLElement;
  const review = screen.getByRole<HTMLButtonElement>("button", { name: "Review transaction" });
  expect(minimum()?.textContent).toBe("Select at least 20 validators0 / 20");
  const boxes = screen.getAllByRole<HTMLInputElement>("checkbox", { name: /^validator/ });
  expect(boxes).toHaveLength(24);
  for (const box of boxes.slice(0, 7)) fireEvent.click(box);
  // Under the Selected validators counter, in step with the choice.
  expect(screen.getByText("Selected validators").parentElement?.contains(minimum())).toBe(true);
  expect(minimum()?.textContent).toBe("Select at least 20 validators7 / 20");
  expect(minimum()?.getAttribute("data-met")).toBe("false");
  expect(share().className).toBe("vt-share-over");
  expect(share().title).toBe("One validator can receive at most 5% of your vote.");
  expect(review.disabled).toBe(true);
  expect(screen.getByText(/Select 13 more/)).toBeTruthy();
  for (const box of boxes.slice(7, 19)) fireEvent.click(box);
  expect(minimum()?.textContent).toBe("Select at least 20 validators19 / 20");
  expect(share().className).toBe("vt-share-over");
  fireEvent.click(boxes[19]!);
  expect(minimum()?.textContent).toBe("At least 20 validators selected20 / 20");
  expect(minimum()?.getAttribute("data-met")).toBe("true");
  expect(share().className).toBe("");
  expect(share().title).toBe("");
  expect(share().textContent).toBe("5.00%");
  expect(review.disabled).toBe(false);
  fireEvent.click(boxes[20]!);
  expect(minimum()?.textContent).toBe("At least 20 validators selected20 / 20");
  expect(review.disabled).toBe(false);
});
