import "./phrase-grid.css";

/**
 * The words of a recovery phrase in order, numbered, as a list named "Recovery phrase". Inside a
 * `.phrase-card` it is the card the creation's Backup step shows.
 */
export function PhraseGrid({ words }: { words: readonly string[] }) {
  return <div className="phrase-grid-frame"><ol className="phrase-grid" aria-label="Recovery phrase">{words.map((word, index) => <li key={index}><span className="phrase-index">{index + 1}</span><span className="phrase-word">{word}</span></li>)}</ol></div>;
}
