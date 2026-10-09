// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { useLayoutEffect } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { PhraseGrid } from "./PhraseGrid";
import { PhraseGuard } from "./phraseGuard";

afterEach(() => { cleanup(); });

const WORDS = ["abandon", "ability", "able", "about"];

/**
 * Dispatches a cancelable copy on the page from its own layout effect, so it runs inside the commit
 * that mounts it, right after the layout effects of the siblings before it, and keeps whether the
 * copy did its default.
 */
function CopyProbe({ results }: { results: boolean[] }) {
  useLayoutEffect(() => { results.push(document.dispatchEvent(new Event("copy", { bubbles: true, cancelable: true }))); }, [results]);
  return null;
}

test("the grid's guard is on inside the commit that puts the words on the page, and off once they leave", () => {
  const results: boolean[] = [];
  const view = render(<><PhraseGrid words={WORDS} /><CopyProbe results={results} /></>);
  // Cancelled before the commit ends: a guard attached by a later passive effect would let it through.
  expect(results).toEqual([false]);
  expect(document.querySelectorAll(".phrase-word")).toHaveLength(4);
  view.unmount();
  expect(fireEvent.copy(document)).toBe(true);
});

test("while it is mounted, copy, cut, the menu and a drag are cancelled anywhere on the page, and paste is not", () => {
  const view = render(<><PhraseGuard /><input aria-label="Wallet name" /></>);
  const field = view.getByLabelText("Wallet name");
  for (const target of [document, document.body, field]) {
    expect(fireEvent.copy(target)).toBe(false);
    expect(fireEvent.cut(target)).toBe(false);
    expect(fireEvent.contextMenu(target)).toBe(false);
    expect(fireEvent.dragStart(target)).toBe(false);
  }
  expect(fireEvent.paste(field)).toBe(true);
  view.unmount();
  for (const target of [document, document.body]) {
    expect(fireEvent.copy(target)).toBe(true);
    expect(fireEvent.cut(target)).toBe(true);
    expect(fireEvent.contextMenu(target)).toBe(true);
    expect(fireEvent.dragStart(target)).toBe(true);
  }
});

test("Ctrl or Cmd with S or P is cancelled by its character or its physical key, never with Alt", () => {
  render(<PhraseGuard />);
  const cancelled = [
    { key: "s", code: "KeyS", ctrlKey: true },
    { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true },
    { key: "s", code: "KeyS", metaKey: true },
    { key: "p", code: "KeyP", metaKey: true },
    // A Cyrillic layout: the characters are not Latin, the physical keys are S and P.
    { key: "\u044b", code: "KeyS", ctrlKey: true },
    { key: "\u0437", code: "KeyP", ctrlKey: true },
    // A Dvorak layout: the characters are S and P, the physical keys are not.
    { key: "s", code: "Semicolon", ctrlKey: true },
    { key: "P", code: "KeyR", ctrlKey: true, shiftKey: true },
  ];
  for (const init of cancelled) expect(fireEvent.keyDown(document, init), JSON.stringify(init)).toBe(false);
  const typed = [
    { key: "a", code: "KeyA", ctrlKey: true },
    { key: "s", code: "KeyS" },
    { key: "p", code: "KeyP", shiftKey: true },
    // AltGr, which reports Ctrl and Alt together, types a letter on a Polish layout.
    { key: "\u015b", code: "KeyS", ctrlKey: true, altKey: true },
  ];
  for (const init of typed) expect(fireEvent.keyDown(document, init), JSON.stringify(init)).toBe(true);
});

test("a cancelled shortcut still reaches the window's own listeners, as the inactivity lock's reset", () => {
  render(<PhraseGuard />);
  const heard: string[] = [];
  const listener = (event: Event) => heard.push((event as KeyboardEvent).key);
  window.addEventListener("keydown", listener);
  try {
    expect(fireEvent.keyDown(document.body, { key: "s", code: "KeyS", ctrlKey: true })).toBe(false);
    expect(heard).toEqual(["s"]);
  } finally { window.removeEventListener("keydown", listener); }
});
