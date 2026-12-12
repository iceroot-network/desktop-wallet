// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { addressFor } from "./test/addresses";
import { WalletVoteSplit } from "./WalletVoteSplit";

afterEach(cleanup);

test("an empty vote has no chart or allocation list", () => {
  const { container } = render(<WalletVoteSplit entries={[]} />);
  expect(screen.getByText("This wallet does not vote.")).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
  expect(container.querySelector("svg")).toBeNull();
});

test("the chart uses the actual basis points and preserves a one-point slice, with just names and percentages in the legend", () => {
  const entries = [
    { validator: "alder", basisPoints: 5001 },
    { validator: "birch", basisPoints: 4998 },
    { validator: "cedar", basisPoints: 1 },
  ].map(entry => ({ ...entry, address: addressFor(entry.validator) }));
  const { container } = render(<WalletVoteSplit entries={entries} />);
  const legend = within(screen.getByRole("list", { name: "Vote allocation" }));
  expect(legend.getAllByRole("listitem").map(item => item.textContent)).toEqual(["alder50.01%", "birch49.98%", "cedar0.01%"]);
  for (const { address } of entries) expect(container.innerHTML).not.toContain(address);
  expect(screen.queryByText(/% each$/)).toBeNull();

  // A 32-point gap is shared across both ends of a slice. The smallest slice retains 84% of its arc.
  const arcs = [...container.querySelectorAll("svg circle[stroke-dasharray]")];
  expect(arcs.map(arc => arc.getAttribute("pathLength"))).toEqual(["10000", "10000", "10000"]);
  expect(arcs.map(arc => arc.getAttribute("stroke-dasharray"))).toEqual(["4969 10000", "4966 10000", "0.84 10000"]);
  expect(arcs.map(arc => Number(arc.getAttribute("stroke-dashoffset")))).toEqual([-16, -5017, -9999.08]);
});

test("hovering a slice or legend row highlights both, then leaving restores the equal-share summary", () => {
  const entries = Array.from({ length: 20 }, (_, i) => ({ validator: `node-${i}`, basisPoints: 500 }));
  const { container } = render(<WalletVoteSplit entries={entries} />);
  const legend = screen.getByRole("list", { name: "Vote allocation" });
  const rows = within(legend).getAllByRole("listitem");
  const chart = container.querySelector<HTMLElement>(".split-chart")!;
  const arcs = chart.querySelectorAll("svg circle[stroke-dasharray]");
  const summary = within(chart);
  expect(summary.getByText("20")).toBeTruthy();
  expect(summary.getByText("5% each")).toBeTruthy();

  fireEvent.mouseEnter(arcs[3]);
  expect(summary.getByText("node-3")).toBeTruthy();
  expect(summary.getByText("5%")).toBeTruthy();
  expect(rows[3].classList.contains("highlighted")).toBe(true);
  fireEvent.mouseLeave(chart);
  expect(summary.getByText("5% each")).toBeTruthy();

  fireEvent.mouseEnter(rows[7]);
  expect(summary.getByText("node-7")).toBeTruthy();
  expect(arcs[7].getAttribute("opacity")).toBe("1");
  expect(Number(arcs[3].getAttribute("opacity"))).toBeLessThan(1);
  fireEvent.mouseLeave(legend);
  expect(summary.getByText("5% each")).toBeTruthy();
  expect(legend.querySelector(".highlighted")).toBeNull();
  expect([...arcs].every(arc => arc.getAttribute("opacity") === "1")).toBe(true);
});
