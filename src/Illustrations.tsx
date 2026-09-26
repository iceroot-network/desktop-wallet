/** Decorative, code-native artwork. These shapes do not represent network data. */
export function IceLandscape({ compact = false }: { compact?: boolean }) {
  return <figure className={`ice-landscape ${compact ? "compact" : ""}`}>
    <svg viewBox="0 0 620 310" fill="none" role="img" aria-label="An icy landscape and its roots">
      <g className="landscape-contours" stroke="currentColor" strokeWidth=".8">
        {[0, 1, 2, 3, 4, 5, 6].map(index => <path key={index} d={`M-20 ${252 + index * 12} C100 ${150 + index * 14} 170 ${310 + index * 5} 300 ${221 + index * 10} S470 ${170 + index * 14} 650 ${228 + index * 9}`} />)}
      </g>
      <g className="landscape-mountains">
        <path d="m72 210 110-112 75 79 108-145 166 178H72Z" className="mountain-base" />
        <path d="m257 177 108-145 23 178H238l19-33Z" className="mountain-face" />
        <path d="m365 32 23 178 75-63L365 32Z" className="mountain-shadow" />
        <path d="m72 210 110-112 28 112H72Z" className="mountain-side" />
        <path d="m182 98 75 79-19 33h-28L182 98Z" className="mountain-shadow" />
        <path d="m463 147 68 63h-143l75-63Z" className="mountain-side" />
        <path d="m72 210 110-112 75 79 108-145 166 178" stroke="currentColor" strokeWidth="1" />
      </g>
      <g className="landscape-roots" stroke="currentColor" strokeWidth="1.1">
        <path d="M308 212v27l-39 23v29M330 212v50l34 20v28M281 212l-38 30-50 15v25M353 212l40 31 42 10v30M238 212l-28 20-60 12M389 212l36 20 54 15" />
        <circle cx="269" cy="291" r="3" /><circle cx="193" cy="282" r="3" /><circle cx="435" cy="283" r="3" />
      </g>
    </svg>
  </figure>;
}

export function AssetIllustration() {
  return <figure className="asset-illustration">
    <svg viewBox="0 0 300 210" fill="none" role="img" aria-label="Layered asset records">
      <ellipse cx="150" cy="171" rx="104" ry="26" className="art-orbit" />
      <g className="asset-sheet rear"><rect x="69" y="33" width="146" height="128" rx="17" transform="rotate(-12 142 97)" /></g>
      <g className="asset-sheet middle"><rect x="85" y="27" width="146" height="128" rx="17" transform="rotate(8 158 91)" /></g>
      <g className="asset-sheet front"><rect x="73" y="36" width="146" height="128" rx="17" /><path d="M91 135h37m-37 9h20" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /><circle cx="189" cy="140" r="9" /><path d="m114 106 22-30 17 20 19-38 24 48h-82Z" fill="currentColor" opacity=".6" /></g>
    </svg>
  </figure>;
}

export function NetworkIllustration() {
  return <figure className="network-illustration">
    <svg viewBox="0 0 300 210" fill="none" role="img" aria-label="Participation in a connected network">
      <circle cx="150" cy="104" r="72" className="art-orbit" /><circle cx="150" cy="104" r="97" className="art-orbit faint" />
      <g className="network-lines" stroke="currentColor"><path d="m150 32 63 36v72l-63 36-63-36V68l63-36Z" /><path d="m150 32 63 108H87L150 32Zm0 144L87 68h126l-63 108Z" /><path d="M150 32v144M87 68l126 72M87 140l126-72" /></g>
      {[[150,32],[213,68],[213,140],[150,176],[87,140],[87,68]].map(([x,y], index) => <g key={index}><circle cx={x} cy={y} r="11" className="network-node" /><circle cx={x} cy={y} r="3" fill="currentColor" /></g>)}
      <circle cx="150" cy="104" r="23" className="network-core" /><path d="m140 104 7 7 13-14" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </figure>;
}
