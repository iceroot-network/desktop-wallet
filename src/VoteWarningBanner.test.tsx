// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { VoteWarningBanner } from "./VoteWarningBanner";

afterEach(cleanup);

test("shows nothing without a warning", () => {
  const { container } = render(<VoteWarningBanner warnings={[]} />);
  expect(container.innerHTML).toBe("");
});

test("lists each warning, then says the vote stays as it is, in one note", () => {
  render(<VoteWarningBanner warnings={[{ walletId: "main", text: "Main: genesis_12: Validator resigned for now" }, { walletId: "", text: "Could not check your kept vote selections." }]} />);
  const note = within(screen.getByRole("note"));
  expect(note.getAllByText(/./).map(line => line.textContent)).toEqual(["Main: genesis_12: Validator resigned for now", "Could not check your kept vote selections.", "Your vote stays as it is until you sign a new one."]);
  expect(screen.getByRole("note").className).toBe("error-banner");
});
