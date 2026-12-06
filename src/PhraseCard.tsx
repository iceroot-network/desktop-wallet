import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Eye } from "lucide-react";
import { PhraseGrid } from "./PhraseGrid";

/**
 * Covers the place of a recovery phrase's words until its button is used. `children` are the
 * placeholders: they hold no word and depend on none, and screen readers skip them. One native
 * button, named "Reveal recovery phrase", lies over them; a click, Enter or Space calls `onReveal`.
 * The reminder under its label is outside the button and only its description, so it is heard once,
 * with the button. It sits on a panel that comes before the button, so the button's label is drawn
 * over the same panel and neither is drawn over the placeholders.
 */
export function PhraseCover({ onReveal, children }: { onReveal: () => void; children: ReactNode }) {
  const reminder = useId();
  return <div className="phrase-cover">
    {children}
    <div className="phrase-cover-panel"><p id={reminder} className="phrase-cover-note" aria-hidden="true">Make sure no one can see your screen.</p></div>
    <button type="button" className="phrase-cover-button" aria-describedby={reminder} onClick={onReveal}><span className="phrase-cover-label"><Eye size={16} aria-hidden="true" />Reveal recovery phrase</span></button>
  </div>;
}

/**
 * The card that shows a recovery phrase: its size (`size`, the number of words unless given), then
 * its words (PhraseGrid). The words are not on the page until the cover's button is used: until
 * then numbered placeholders of one fixed width stand in, so the covered card is the same for every
 * phrase of its length. Whether they show is this card's own state, so a card mounted again, as a
 * step that comes back or folds away, starts covered. Once they show, focus moves to their list,
 * and `onReveal` is called, so the step can wait for that. With no words yet, `pending` stands in
 * their place.
 */
export function PhraseCard({ words, size = words.length, pending, onReveal }: { words: readonly string[]; size?: number; pending?: ReactNode; onReveal?: () => void }) {
  const [revealed, setRevealed] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  // In the commit that shows the words: the button that had focus is gone with the cover.
  useLayoutEffect(() => { if (revealed) list.current?.focus(); }, [revealed]);
  return <div className="phrase-card">
    <div className="phrase-card-head"><span className="eyebrow">{size} WORDS</span></div>
    {words.length === 0 ? pending : revealed ? <PhraseGrid ref={list} words={words} /> : <PhraseCover onReveal={() => { setRevealed(true); onReveal?.(); }}>
      <div className="phrase-grid-frame" aria-hidden="true"><ol className="phrase-grid">{Array.from({ length: words.length }, (_, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-placeholder" /></li>)}</ol></div>
    </PhraseCover>}
  </div>;
}
