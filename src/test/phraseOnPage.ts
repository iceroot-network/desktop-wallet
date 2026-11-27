// Where the words of a recovery phrase are on a page: the tests use it to check that a covered
// phrase holds none of them, and, as its control, that a shown one holds all of them.

/** React's `useId` values (`_r_1f_`): their letters count ids in base 32 and are no words. */
const REACT_ID = /_[rR]_[0-9a-zA-Z]+_/g;

/**
 * Attributes whose values the markup fixes and no data reaches: the names of the style rules,
 * keyword states, and an icon's line drawing. Their values are ordinary English words, many of them
 * recovery phrase words ("phrase", "word", "card", "true", "step", "round").
 */
const MARKUP = new Set([
  "class", "style", "role", "type", "tabindex", "inert", "autocomplete", "autocapitalize", "spellcheck",
  "aria-hidden", "aria-current", "aria-busy", "aria-live", "aria-atomic", "aria-haspopup", "aria-modal", "aria-expanded", "aria-disabled",
  "stroke-linecap", "stroke-linejoin",
]);

/**
 * The words of `words` that are on the page under `root`, in their order in `words`. A word counts
 * when it equals, letter case included, the trimmed text of a text node, or when it is a whole
 * token of an attribute's value (the value split on everything but letters). A word inside a longer
 * text does not count, so page copy made of ordinary words does not; neither do the attributes in
 * `MARKUP` or React's `useId` values.
 */
export function wordsOnPage(root: Element, words: readonly string[]): string[] {
  const wanted = new Set(words);
  const found = new Set<string>();
  const texts = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = (node.nodeValue ?? "").trim();
    if (wanted.has(text)) found.add(text);
  }
  for (const element of [root, ...root.querySelectorAll("*")]) {
    for (const { name, value } of Array.from(element.attributes)) {
      if (MARKUP.has(name)) continue;
      for (const token of value.replace(REACT_ID, " ").split(/[^A-Za-z]+/)) if (wanted.has(token)) found.add(token);
    }
  }
  return words.filter(word => found.has(word));
}
