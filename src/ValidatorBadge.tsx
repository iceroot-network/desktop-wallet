/** Geometric address markers. Shape, orientation and colour are independent of rank. */
export function ValidatorBadge({ address }: { address: string }) {
  let seed = 2166136261;
  for (const letter of address) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619) >>> 0;
  const sides = 3 + ((seed >>> 16) % 4);
  const shape = (seed >>> 8) % 3;
  return <i className={`vt-badge vt-tone-${(seed >>> 10) % 7}`} aria-hidden="true">
    <svg viewBox="-15 -15 30 30" fill="currentColor" width="100%" height="100%">
      {Array.from({ length: sides }, (_, i) => <path key={i} transform={`rotate(${i * 360 / sides + (seed % 2) * 30})`}
        d={["M0 -12 4 -5 0 -2 -4 -5Z", "M0 -12 5 -8 1 -1 -4 -5Z", "M0 -12 3 -4 0 0 -3 -4Z"][shape]} />)}
      {seed % 3 === 0 && <circle r="2.2" />}
    </svg>
  </i>;
}
