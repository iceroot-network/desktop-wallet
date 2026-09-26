import "./brand-assets.css";

export default function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={`brand ${compact ? "brand-compact" : ""}`}>
    {compact
      ? <span className="brand-mark" role="img" aria-label="IceRoot logo"><img src="/brand/iceroot-symbol.png" alt="" /></span>
      : <span className="brand-lockup" role="img" aria-label="IceRoot wallet"><img className="brand-lockup-image" src="/brand/iceroot_horizontal_transparent.png" alt="" width="250" height="64" /><small aria-hidden="true">WALLET</small></span>}
  </div>;
}
