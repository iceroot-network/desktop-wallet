// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { WatchStopped } from "./WatchStopped";

afterEach(cleanup);

test("a watch that stopped says so, points to Activity, and offers to check again", () => {
  const again = vi.fn();
  render(<WatchStopped onAgain={again} />);
  expect(screen.getByText(/Stopped checking\./).textContent).toBe("Stopped checking. Open Activity to see where this stands.");
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(again).toHaveBeenCalledTimes(1);
});
