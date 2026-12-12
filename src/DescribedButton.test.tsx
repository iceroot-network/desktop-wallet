// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Tag } from "lucide-react";
import { DESCRIPTION_DELAY_MS, DescribedButton } from "./DescribedButton";
import { SettingsWallets } from "./SettingsWallets";
import type { WalletReference } from "./storage";
import { loadSheet, reachable } from "./test/stylesheets";

const DESCRIPTION = "Gives it another name in this profile. Nothing else changes.";

/** Renders one described button in a list, with a plain button before it to hold focus elsewhere. */
function renderButton(onClick = vi.fn()) {
  const view = render(<div><button type="button">Elsewhere</button><ul role="list"><DescribedButton label="Rename" name="Rename, Main" description={DESCRIPTION} icon={Tag} onClick={onClick} /></ul></div>);
  const button = screen.getByRole("button", { name: "Rename, Main" });
  const wrapper = button.closest("li")!;
  const tooltip = document.getElementById(button.getAttribute("aria-describedby") ?? "")!;
  return { ...view, button, wrapper, tooltip, onClick };
}

const shownTip = () => screen.queryByRole("tooltip");
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

/** Makes `:focus-visible` match, not match, or be unknown to the engine, as `matches` reports it. */
function focusVisible(mode: "keyboard" | "mouse" | "unsupported") {
  const original = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
    if (selector !== ":focus-visible") return original.call(this, selector);
    if (mode === "unsupported") throw new SyntaxError("':focus-visible' is not a valid selector");
    return mode === "keyboard";
  });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

test("the delay is half a second", () => {
  expect(DESCRIPTION_DELAY_MS).toBe(500);
});

test("a resting mouse shows the description after the delay, not before", () => {
  const { wrapper } = renderButton();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS - 1);
  expect(shownTip()).toBeNull();
  advance(1);
  expect(shownTip()?.textContent).toBe(DESCRIPTION);
});

test("leaving before the delay cancels it, and entering again waits the whole delay", () => {
  const { wrapper } = renderButton();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(250);
  fireEvent.pointerLeave(wrapper, { pointerType: "mouse" });
  advance(750);
  expect(shownTip()).toBeNull();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS - 1);
  expect(shownTip()).toBeNull();
  advance(1);
  expect(shownTip()).not.toBeNull();
});

test("leaving the button and its description hides it at once", () => {
  const { wrapper } = renderButton();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS);
  expect(shownTip()).not.toBeNull();
  fireEvent.pointerLeave(wrapper, { pointerType: "mouse" });
  expect(shownTip()).toBeNull();
});

test("the pointer can move from the button onto the description without hiding it", () => {
  const { wrapper, button, tooltip } = renderButton();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS);
  fireEvent.pointerOut(button, { pointerType: "mouse", relatedTarget: tooltip });
  fireEvent.pointerOver(tooltip, { pointerType: "mouse", relatedTarget: button });
  expect(shownTip()).not.toBeNull();
});

test("Escape hides a hover-shown description without moving focus, and it stays hidden until the pointer enters again", () => {
  const { wrapper } = renderButton();
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(shownTip()).toBeNull();
  expect(document.activeElement).toBe(elsewhere);
  advance(2000);
  expect(shownTip()).toBeNull();
  fireEvent.pointerLeave(wrapper, { pointerType: "mouse" });
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(DESCRIPTION_DELAY_MS - 1);
  expect(shownTip()).toBeNull();
  advance(1);
  expect(shownTip()).not.toBeNull();
});

test("keyboard focus shows the description after the same delay, blur hides it, and Escape hides it with focus kept", () => {
  focusVisible("keyboard");
  const { button } = renderButton();
  act(() => button.focus());
  advance(DESCRIPTION_DELAY_MS - 1);
  expect(shownTip()).toBeNull();
  advance(1);
  expect(shownTip()?.textContent).toBe(DESCRIPTION);
  act(() => button.blur());
  expect(shownTip()).toBeNull();

  act(() => button.focus());
  advance(DESCRIPTION_DELAY_MS);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(shownTip()).toBeNull();
  expect(document.activeElement).toBe(button);
  advance(2000);
  expect(shownTip()).toBeNull();
});

test("Escape during the delay keeps the description from showing, for keyboard focus and for the mouse", () => {
  focusVisible("keyboard");
  const { button, wrapper } = renderButton();
  act(() => button.focus());
  advance(250);
  fireEvent.keyDown(document, { key: "Escape" });
  advance(2000);
  expect(shownTip()).toBeNull();
  expect(document.activeElement).toBe(button);
  act(() => button.blur());

  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(250);
  fireEvent.keyDown(document, { key: "Escape" });
  advance(2000);
  expect(shownTip()).toBeNull();
});

test("focus from a mouse click shows nothing by itself", () => {
  focusVisible("mouse");
  const { button } = renderButton();
  act(() => button.focus());
  advance(2000);
  expect(shownTip()).toBeNull();
});

test("touch and pen never show a description", () => {
  const { wrapper } = renderButton();
  for (const pointerType of ["touch", "pen"]) {
    fireEvent.pointerEnter(wrapper, { pointerType });
    advance(2000);
    expect(shownTip(), pointerType).toBeNull();
    fireEvent.pointerLeave(wrapper, { pointerType });
  }
});

test("the description is the button's accessible description while it is hidden, and the name starts with the visible label", () => {
  const { button, tooltip } = renderButton();
  expect(tooltip.hidden).toBe(true);
  expect(screen.getByRole("button", { name: "Rename, Main", description: DESCRIPTION })).toBe(button);
  expect(button.textContent).toBe("Rename");
  expect(tooltip.getAttribute("role")).toBe("tooltip");
  const icon = button.querySelector("svg")!;
  expect(icon.getAttribute("aria-hidden")).toBe("true");
  expect(icon.classList.contains("lucide-tag")).toBe(true);
});

test("a press calls the action", () => {
  const { button, onClick } = renderButton();
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("unmounting during the delay leaves no timer behind, so the description's timer never runs", () => {
  const { wrapper, unmount } = renderButton();
  fireEvent.pointerEnter(wrapper, { pointerType: "mouse" });
  advance(250);
  expect(vi.getTimerCount()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test("a description that would pass the window's right edge moves left to end 16 px inside it, never past the left edge, and one that fits stays", () => {
  expect(window.innerWidth).toBe(1024);
  const rect = { left: 900, right: 1100 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("settings-wallets-tooltip")
      ? { x: rect.left, y: 0, left: rect.left, right: rect.right, top: 0, bottom: 40, width: rect.right - rect.left, height: 40, toJSON: () => ({}) } as DOMRect
      : { x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
  });
  const { wrapper, tooltip } = renderButton();
  const show = () => { fireEvent.pointerEnter(wrapper, { pointerType: "mouse" }); advance(DESCRIPTION_DELAY_MS); expect(shownTip()).not.toBeNull(); };
  const leave = () => fireEvent.pointerLeave(wrapper, { pointerType: "mouse" });

  // 92 px past the edge less its 16 px (1100 - 1008): it moves left by exactly that.
  show();
  expect(tooltip.style.left).toBe("-92px");
  leave();
  expect(tooltip.style.left).toBe("");

  // Wider than the room left of it: it moves only as far as the left edge.
  rect.left = 40;
  show();
  expect(tooltip.style.left).toBe("-40px");
  leave();

  // One that fits, up to the 16 px itself, does not move.
  for (const [left, right] of [[100, 300], [808, 1008]]) {
    rect.left = left;
    rect.right = right;
    show();
    expect(tooltip.style.left, `${left} to ${right}`).toBe("");
    leave();
  }
});

test("an engine without :focus-visible counts focus as keyboard focus", () => {
  focusVisible("unsupported");
  const { button } = renderButton();
  act(() => button.focus());
  advance(DESCRIPTION_DELAY_MS);
  expect(shownTip()).not.toBeNull();
});

test("the button has no title, so no second, browser-timed tooltip shows", () => {
  const { button } = renderButton();
  expect(button.hasAttribute("title")).toBe(false);
  expect(button.closest("[title]")).toBeNull();
});

const created = "2026-01-01";
/** A line of each kind, with a recovery phrase's second address nested under its first. */
const LINES: WalletReference[] = [
  { id: "main", name: "Main", kind: "phrase", address: "addr-main", index: 0, createdAt: created },
  { id: "main-1", name: "Main 1", kind: "phrase", address: "addr-main-1", index: 1, firstAddress: "addr-main", createdAt: created },
  { id: "watched", name: "Watched", kind: "watch", address: "addr-watched", createdAt: created },
];

/** Renders the Settings wallet list of `LINES` inside the elements Settings places it in, and returns its section. */
function renderLines(): HTMLElement {
  render(<div className="app-shell"><div className="app-main"><div className="workspace-row"><main className="content" data-page="settings"><div className="page-frame"><div className="settings-grid">
    <SettingsWallets wallets={LINES} selectedId="watched" onChoose={vi.fn()} onOpen={vi.fn()} onRename={vi.fn()} onRemove={vi.fn()}
      focusId={null} onFocusTaken={vi.fn()} offered={new Set(["main", "main-1"])} onShowPhrase={vi.fn()} />
  </div></div></main></div></div></div>);
  return screen.getByRole("region", { name: "Wallets" });
}

test("the description's own rules, in every kind of Settings line: hidden stays hidden, it wraps, it can be hovered, and it neither fades nor slides", () => {
  const sheets = [loadSheet("settings-wallets.css"), loadSheet("styles.css")];
  const section = renderLines();
  // Control: every line, top-level and nested, holds descriptions in the lines' own markup, so
  // rules scoped through that markup reach them.
  const lines = [...section.querySelectorAll(".settings-wallets-line")];
  expect(lines.length).toBe(LINES.length);
  for (const line of lines) expect(line.querySelector("[role=tooltip]"), line.textContent ?? "").not.toBeNull();
  const opens = within(section).getAllByRole("button", { name: /^Open wallet,/ });
  expect(opens).toHaveLength(LINES.length);
  for (const open of opens) expect(document.getElementById(open.getAttribute("aria-describedby")!)?.getAttribute("role")).toBe("tooltip");
  const tooltips = [...section.querySelectorAll<HTMLElement>("[role=tooltip]")];
  for (const tooltip of tooltips) expect(tooltip.closest(".settings-wallets-list > li .settings-wallets-line > .settings-wallets-actions > .settings-wallets-action")).not.toBeNull();
  expect(tooltips.some(tooltip => tooltip.closest(".settings-wallets-nested"))).toBe(true);
  // Control: the same reader finds a display that styles.css declares.
  const toggle = document.createElement("button");
  toggle.className = "toggle";
  const knob = document.createElement("span");
  toggle.append(knob);
  document.body.append(toggle);
  expect(reachable(sheets, knob, "display", "screen")).toContain("block");
  toggle.remove();

  for (const tooltip of tooltips) {
    const name = tooltip.previousElementSibling?.getAttribute("aria-label") ?? tooltip.id;
    const box = tooltip.firstElementChild!;
    expect(tooltip.hidden, name).toBe(true);
    // No rule gives the hidden description a display that would undo `hidden`.
    expect(reachable(sheets, tooltip, "display", "screen").filter(value => value !== "none"), name).toEqual([]);
    expect(reachable(sheets, tooltip, "max-width", "screen"), name).not.toEqual([]);
    expect(reachable(sheets, tooltip, "white-space", "screen"), name).toEqual(["normal"]);
    expect(reachable(sheets, tooltip, "overflow-wrap", "screen"), name).toEqual(["anywhere"]);
    expect(reachable(sheets, tooltip, "pointer-events", "screen"), name).not.toContain("none");
    // The strip between the button and the visible box is part of the description, unpainted.
    for (const property of ["background", "background-color", "background-image"]) expect(reachable(sheets, tooltip, property, "screen"), `${property} on ${name}`).toEqual([]);
    const strip = reachable(sheets, tooltip, "padding-top", "screen");
    expect(strip.length, name).toBeGreaterThan(0);
    for (const value of strip) expect(parseFloat(value), `${value} on ${name}`).toBeGreaterThanOrEqual(8);
    expect(reachable(sheets, box, "background", "screen"), name).not.toEqual([]);
    for (const element of [tooltip, box]) for (const property of ["animation", "animation-name", "transition", "transition-property"]) {
      expect(reachable(sheets, element, property, "screen"), `${property} on ${element.className} of ${name}`).toEqual([]);
    }
  }
});
