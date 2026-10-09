// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { useLayoutEffect, useState } from "react";
import { cleanup, fireEvent, isInaccessible, render, screen } from "@testing-library/react";
import { PhraseCard } from "./PhraseCard";
import { wordsOnPage } from "./test/phraseOnPage";

afterEach(() => { cleanup(); });

const REVEAL = "Reveal recovery phrase";
const REMINDER = "Make sure no one can see your screen.";
// Two phrases of 24 recovery phrase words, the words of one shorter than the other's at every position.
const SHORT = ["act", "add", "age", "aim", "air", "all", "any", "arm", "art", "ask", "bag", "bar", "bid", "box", "boy", "bus", "can", "car", "cat", "cry", "cup", "dad", "day", "dog"];
const LONG = ["abstract", "accident", "acoustic", "actress", "adjust", "advance", "aerobic", "airport", "alcohol", "amazing", "analyst", "announce", "ancient", "another", "anxiety", "approve", "arrange", "artefact", "athlete", "attitude", "auction", "average", "awkward", "bachelor"];

const shownWords = () => [...document.querySelectorAll(".phrase-word")].map(word => word.textContent ?? "");
const head = () => document.querySelector(".phrase-card-head")?.textContent;

/** The page's markup, with React's `useId` values numbered in the order they appear. */
function markup(): string {
  const ids = new Map<string, string>();
  return document.body.innerHTML.replace(/_[rR]_[0-9a-zA-Z]+_/g, id => {
    if (!ids.has(id)) ids.set(id, `id-${ids.size}`);
    return ids.get(id)!;
  });
}

test("at first no word is on the page: one button reveals them, named and described for screen readers", () => {
  render(<PhraseCard words={LONG} />);
  expect(head()).toBe("24 WORDS");
  expect(shownWords()).toEqual([]);
  expect(wordsOnPage(document.body, LONG)).toEqual([]);
  expect(screen.queryByRole("list", { name: "Recovery phrase" })).toBeNull();
  expect(screen.queryAllByRole("listitem")).toEqual([]);
  // One native button, reachable with Tab, whose Enter and Space are the browser's own.
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(1);
  const [button] = buttons as HTMLButtonElement[];
  expect(button.tagName).toBe("BUTTON");
  expect(button.getAttribute("type")).toBe("button");
  expect(button.disabled).toBe(false);
  expect(button.hasAttribute("tabindex")).toBe(false);
  // Its name is the label alone; the reminder is its description, and is not read a second time.
  expect(screen.getByRole("button", { name: REVEAL, description: REMINDER })).toBe(button);
  const reminder = screen.getByText(REMINDER);
  expect(button.contains(reminder)).toBe(false);
  expect(isInaccessible(reminder)).toBe(true);
  // Placeholders stand in for the words: one for each, after its number, holding nothing.
  const placeholders = [...document.querySelectorAll(".phrase-placeholder")];
  expect(placeholders).toHaveLength(24);
  expect(placeholders.every(placeholder => placeholder.childNodes.length === 0)).toBe(true);
  expect(placeholders.map(placeholder => placeholder.previousElementSibling?.textContent)).toEqual(LONG.map((_, index) => String(index + 1)));
  // With no word on the page, copy does its default.
  expect(fireEvent.copy(document)).toBe(true);
});

test("the reminder sits on a panel under the button, which still covers every placeholder, and the panel adds no text", () => {
  render(<PhraseCard words={LONG} />);
  const cover = document.querySelector(".phrase-cover")!;
  const panel = cover.querySelector(":scope > .phrase-cover-panel")!;
  const button = screen.getByRole("button", { name: REVEAL, description: REMINDER });
  expect(panel).not.toBeNull();
  expect(panel.contains(screen.getByText(REMINDER))).toBe(true);
  expect(panel.textContent).toBe(REMINDER);
  expect(panel.contains(button)).toBe(false);
  // Before the button in the cover, so the button and its label are drawn over the panel.
  expect(button.parentElement).toBe(cover);
  expect(panel.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(cover.querySelectorAll(".phrase-placeholder")).toHaveLength(24);
  expect(panel.querySelector(".phrase-placeholder")).toBeNull();
});

test("a click shows every word in order at once and moves focus to the list", () => {
  render(<PhraseCard words={LONG} />);
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  const list = screen.getByRole("list", { name: "Recovery phrase" });
  expect(shownWords()).toEqual(LONG);
  expect(list.contains(document.querySelector(".phrase-word"))).toBe(true);
  expect(document.activeElement).toBe(list);
  expect(list.tabIndex).toBe(-1);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByText(REMINDER)).toBeNull();
  expect(head()).toBe("24 WORDS");
  // Control for the check that found no word while covered: it finds every word now.
  expect(wordsOnPage(document.body, LONG)).toEqual(LONG);
});

/** Dispatches a cancelable copy from its own layout effect and keeps how many words were on the page and whether the copy did its default. */
function CopyProbe({ results }: { results: { words: number; copied: boolean }[] }) {
  useLayoutEffect(() => {
    results.push({ words: document.querySelectorAll(".phrase-word").length, copied: document.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true })) });
  }, [results]);
  return null;
}

/** The card, and a probe after it that the click on the card mounts in the same commit as the words. */
function Probed({ results }: { results: { words: number; copied: boolean }[] }) {
  const [clicked, setClicked] = useState(false);
  return <div onClickCapture={() => setClicked(true)}><PhraseCard words={LONG} />{clicked && <CopyProbe results={results} />}</div>;
}

test("the copy guard is on inside the commit that puts the words on the page, and off once they leave", () => {
  const results: { words: number; copied: boolean }[] = [];
  const view = render(<Probed results={results} />);
  expect(fireEvent.copy(document)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  // Cancelled before the commit ends: a guard set by a later passive effect would let it through.
  expect(results).toEqual([{ words: 24, copied: false }]);
  view.unmount();
  expect(fireEvent.copy(document)).toBe(true);
});

test("covered, any two phrases of the same length give the same markup", () => {
  render(<PhraseCard words={SHORT} />);
  const short = markup();
  cleanup();
  render(<PhraseCard words={LONG} />);
  expect(markup()).toBe(short);

  // Control: shown, the two phrases give different markup.
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  const long = markup();
  cleanup();
  render(<PhraseCard words={SHORT} />);
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  expect(markup()).not.toBe(long);
});

test("mounted again, the card starts covered", () => {
  const view = render(<PhraseCard key="first" words={LONG} />);
  fireEvent.click(screen.getByRole("button", { name: REVEAL }));
  expect(shownWords()).toEqual(LONG);
  view.rerender(<PhraseCard key="second" words={LONG} />);
  expect(shownWords()).toEqual([]);
  expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
  view.unmount();
  render(<PhraseCard words={LONG} />);
  expect(shownWords()).toEqual([]);
  expect(screen.getByRole("button", { name: REVEAL })).toBeTruthy();
});

test("without words yet it shows what it is given in their place, and no button", () => {
  render(<PhraseCard words={[]} size={24} pending={<p role="status">Not ready</p>} />);
  expect(head()).toBe("24 WORDS");
  expect(screen.getByRole("status").textContent).toBe("Not ready");
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.querySelector(".phrase-placeholder")).toBeNull();
});
