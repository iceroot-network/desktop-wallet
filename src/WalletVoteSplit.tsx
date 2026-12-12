import { useState } from "react";
import type { VoteEntry } from "./chainTypes";
import { safeText } from "./walletData";
import { formatShare } from "./WalletPages";
import "./wallet-vote-split.css";

// The chart shows the reported basis points, including any small rounding differences.
// Keep the full addresses in the directory and in the transaction review.
export function WalletVoteSplit({ entries }: { entries: readonly VoteEntry[] }) {
  const [highlight, setHighlight] = useState<string | null>(null);
  if (!entries.length) return <p>This wallet does not vote.</p>;

  let offset = 0;
  const slices = entries.map(({ validator, basisPoints }, index) => {
    const start = offset;
    offset += basisPoints;
    const gap = Math.min(32, basisPoints * 0.16);
    const hue = (188 + index * 360 / entries.length) % 360;
    return {
      validator, name: safeText(validator), percent: formatShare(basisPoints),
      color: `hsl(${hue} 78% 67%)`, length: basisPoints - gap, start: start + gap / 2,
    };
  });
  const active = slices.find(slice => slice.validator === highlight);
  const even = entries.every(entry => entry.basisPoints === entries[0].basisPoints);
  return <div className="vote-split">
    <div className="split-chart" aria-hidden="true" onMouseLeave={() => setHighlight(null)}>
      <svg viewBox="0 0 200 200" fill="none" strokeWidth={18}>
        <circle r="85" cx="100" cy="100" stroke="var(--line)" />
        {slices.map(slice => <circle key={slice.validator} cx="100" cy="100" r="85"
          transform="rotate(-90 100 100)" pathLength={10000}
          stroke={slice.color} strokeDasharray={`${slice.length} 10000`} strokeDashoffset={-slice.start}
          strokeWidth={slice === active ? 23 : 18} opacity={!active || slice === active ? 1 : 0.25}
          onMouseEnter={() => setHighlight(slice.validator)} />)}
      </svg>
      <div className="split-total">
        <strong>{active?.percent ?? entries.length}</strong>
        <span>{active?.name ?? (entries.length === 1 ? "Validator" : "Validators")}</span>
        {!active && even && <small>{slices[0].percent} each</small>}
      </div>
    </div>
    <ul aria-label="Vote allocation" className="split-legend" onMouseLeave={() => setHighlight(null)}>
      {slices.map(slice => <li key={slice.validator} className={active === slice ? "highlighted" : ""}
        onMouseEnter={() => setHighlight(slice.validator)}>
        <i aria-hidden="true" style={{ background: slice.color }} />
        <span>{slice.name}</span><strong>{slice.percent}</strong>
      </li>)}
    </ul>
  </div>;
}
