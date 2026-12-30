import { expect, test } from "vitest";
import { keepUncertainty, lateRefusalDetail, MAY_HAVE_BEEN_RECEIVED, refusalIsFresh, sentenceFor } from "./pqSentences";

test("a pending lock claim calls for a status check without promising payment or a retry", () => {
  const refusal = "escrow_claim_pending";
  const message = "A claim for this lock is already pending. Check its status before trying again.";
  expect(sentenceFor("NotSent", { refusal }, "send")).toBe(message);
  expect(lateRefusalDetail(refusal)).toBe(message);
  expect(refusalIsFresh(refusal)).toBe(false);
  expect(keepUncertainty(message, true)).toContain(MAY_HAVE_BEEN_RECEIVED);
});

test("a refusal after an unanswered try loses its claim that nothing was sent and keeps the uncertainty", () => {
  expect(keepUncertainty("The network's waiting list is full right now. Nothing was sent. Try again in a moment.", true)).toBe(`The network's waiting list is full right now. Try again in a moment. ${MAY_HAVE_BEEN_RECEIVED}`);
  expect(keepUncertainty("The network did not take the transaction. Nothing was sent.", true)).toBe(`The network did not take the transaction. ${MAY_HAVE_BEEN_RECEIVED}`);
  expect(keepUncertainty(MAY_HAVE_BEEN_RECEIVED, true)).toBe(MAY_HAVE_BEEN_RECEIVED);
});

test("without an earlier unanswered try the sentence is unchanged", () => {
  expect(keepUncertainty("The network did not take the transaction. Nothing was sent.", false)).toBe("The network did not take the transaction. Nothing was sent.");
});
