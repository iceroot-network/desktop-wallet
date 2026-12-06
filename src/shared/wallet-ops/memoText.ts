// How a memo is shown on the review: exactly the characters that are signed, with nothing hidden.
// A character that cannot be seen (a line break, a tab, a space that is not a plain space, a control, a
// formatting or direction mark, an unassigned or private code point) is written as its code point, `⟨U+000A⟩`,
// so two memos that look alike but differ are shown differently, and a memo made only of such characters is
// not shown as empty. A plain space is kept as it is; the review shows the line with its spaces preserved.

const INVISIBLE = /^[\p{C}\p{Z}]$/u;

/** The memo as it is signed, with every character that is not plainly visible written as its code point. */
export function memoText(memo: string): string {
  return Array.from(memo, (char) => {
    if (char === ' ' || !INVISIBLE.test(char)) return char;
    const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
    return `\u27E8U+${code}\u27E9`;
  }).join('');
}
