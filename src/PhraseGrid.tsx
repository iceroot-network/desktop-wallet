import type { Ref } from "react";
import { usePhraseGuard } from "./phraseGuard";
import "./phrase-grid.css";

/**
 * The words of a recovery phrase in order, numbered, as a list named "Recovery phrase" that only a
 * script can focus (`ref`). The phrase card shows it once its button is used (PhraseCard.tsx).
 * While it is mounted the page offers the words to no copy, menu, drag, save or print
 * (phraseGuard.ts), and the words cannot be selected.
 */
export function PhraseGrid({ words, ref }: { words: readonly string[]; ref?: Ref<HTMLOListElement> }) {
  usePhraseGuard();
  return <div className="phrase-grid-frame"><ol ref={ref} tabIndex={-1} className="phrase-grid" aria-label="Recovery phrase">{words.map((word, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{word}</span></li>)}</ol></div>;
}
