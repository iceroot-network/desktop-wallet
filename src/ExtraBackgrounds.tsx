import { useId } from "react";
import type { CSSProperties, ReactNode } from "react";
import "./extra-backgrounds.css";

const extraKinds = new Set(["aurora", "icefall", "frost", "tides", "orbit", "halo"]);

function FrostCrystal() {
  return <>{[0, 60, 120, 180, 240, 300].map(angle => <g key={angle} transform={`rotate(${angle})`}>
    <path d="M0 0V-180M0-34-28-54M0-34 28-54M0-69-46-100M0-69 46-100M0-112-37-139M0-112 37-139M0-146-19-165M0-146 19-165" />
    <path className="extra-frost-fine" d="m-28-54-3-19m31 4 17-27m11 42 3-19m-59-20-13-1m13 1-2-19m56 19 13-1m-13 1 2-19m-33-26-13-6m13 6-1-13m17 13 13-6m-13 6 1-13" />
  </g>)}</>;
}

function AuroraCurtains() {
  return <g className="extra-aurora-curtains extra-ambient">
    <path className="extra-aurora-fill" d="M810-90c286 18 177 173 398 143s220 168 478 134v82c-271 42-267-155-489-123S1084-13 810 25Z" />
    <path className="extra-aurora-fill extra-aurora-second" d="M965-75c203 27 103 153 292 128s177 160 406 108v38c-232 41-231-122-417-102S1157-24 965-30Z" />
    <g className="extra-aurora-lines">
      {Array.from({ length: 7 }, (_, index) => <path key={index} d={`M${811 + index * 16} ${-55 + index * 12}C${1100 + index * 4} ${-36 + index * 10} ${964 + index * 8} ${119 + index * 12} ${1209 + index * 3} ${90 + index * 9}S${1411 + index * 2} ${247 + index * 8} 1690 ${212 + index * 11}`} />)}
    </g>
  </g>;
}

function TideSwells() {
  return <g className="extra-tide-swells extra-ambient">
    <path className="extra-tide-fill" d="M-70 736c159-144 234 139 453 57s211 93 276 136v64c-107-48-102-176-267-111S78 694-70 833Z" />
    <path className="extra-tide-fill extra-tide-second" d="M-60 840c137-95 197 132 382 83s173 70 254 140H-60Z" />
    {Array.from({ length: 6 }, (_, index) => <path key={index} className="extra-tide-line" d={`M-70 ${735 + index * 26}C${89 + index * 7} ${597 + index * 29} ${164 + index * 4} ${864 + index * 21} ${383 + index * 3} ${793 + index * 24}S${588 + index * 8} ${889 + index * 20} ${674 + index * 3} ${934 + index * 22}`} />)}
  </g>;
}

function OrbitSystem({ small = false }: { small?: boolean }) {
  return <>
    <g className="extra-orbit-rings"><ellipse rx={small ? 200 : 320} ry={small ? 101 : 160} /><ellipse rx={small ? 255 : 383} ry={small ? 131 : 200} /><ellipse rx={small ? 309 : 448} ry={small ? 160 : 244} /></g>
    <g className="extra-orbit-traces extra-ambient"><ellipse rx={small ? 200 : 320} ry={small ? 101 : 160} /><ellipse rx={small ? 309 : 448} ry={small ? 160 : 244} /></g>
    <g className="extra-orbit-points"><circle cx={small ? -157 : -251} cy={small ? -63 : -99} r="2" /><circle cx={small ? 113 : 166} cy={small ? 118 : 180} r="1.6" /></g>
  </>;
}

/** Full-size decorative scenery, deliberately concentrated around the frame. */
export function ExtraBackdropArtwork({ kind }: { kind: string }) {
  const gradientId = `extra-halo-${useId().replaceAll(":", "")}`;
  if (!extraKinds.has(kind)) return null;
  let artwork: ReactNode;
  switch (kind) {
    case "aurora":
      artwork = <><AuroraCurtains /><g transform="translate(1600 1060) rotate(180)"><AuroraCurtains /></g></>;
      break;
    case "icefall":
      artwork = <>
        <g className="extra-icefall-sheets"><path d="m-40-30 160 3-36 306-41 143-22-264Z" /><path d="m1510-23 100-5-39 264-25 62-7-182Z" /><path d="m16 752 48-72 30 290-32 92Z" /><path d="m1461 721 69-36 31 376-120-4Z" /></g>
        <g className="extra-icefall-guides"><path d="M52-30 45 247M92 491l-9 206M1538-30l-21 401M1582 621l-11 323M1441 821l-5 160" /></g>
        {Array.from({ length: 24 }, (_, index) => {
          const right = index % 2 === 1;
          const x = right ? 1453 + (index * 37) % 170 : (index * 41) % 164 - 22;
          const y = (index * 137 + 31) % 1060 - 30;
          const size = 3 + index % 4;
          return <g key={index} className="extra-icefall-particle extra-ambient" style={{ "--extra-delay": `${-index * 2.7}s` } as CSSProperties}>
            <path d={`m${x} ${y - size * 2} ${size * .58} ${size * 2}-${size * .58} ${size * 2}-${size * .58}-${size * 2}Z`} />
            {index % 3 === 0 && <path className="extra-icefall-tail" d={`M${x} ${y - size * 3}v-17`} />}
          </g>;
        })}
      </>;
      break;
    case "frost":
      artwork = <>
        <g transform="translate(130 58) rotate(14)"><g className="extra-frost-crystal extra-ambient"><FrostCrystal /></g></g>
        <g transform="translate(1510 921) rotate(36) scale(1.55)"><g className="extra-frost-crystal extra-frost-later extra-ambient"><FrostCrystal /></g></g>
        <g transform="translate(25 828) rotate(9) scale(.56)"><g className="extra-frost-crystal extra-ambient"><FrostCrystal /></g></g>
        <g transform="translate(1597 218) rotate(18) scale(.43)"><g className="extra-frost-crystal extra-frost-later extra-ambient"><FrostCrystal /></g></g>
        <g className="extra-frost-dust"><circle cx="285" cy="116" r="1.5" /><circle cx="310" cy="82" r=".9" /><circle cx="154" cy="258" r="1.2" /><circle cx="1412" cy="656" r="1.4" /><circle cx="1385" cy="691" r=".8" /><circle cx="1321" cy="786" r="1.1" /></g>
      </>;
      break;
    case "tides":
      artwork = <><TideSwells /><g transform="translate(1610 1010) rotate(180)"><TideSwells /></g></>;
      break;
    case "orbit":
      artwork = <><g transform="translate(1534 52) rotate(-28)"><OrbitSystem /></g><g transform="translate(43 975) rotate(-31)"><OrbitSystem small /></g></>;
      break;
    default:
      artwork = <>
        <defs><radialGradient id={gradientId}><stop offset="0" stopColor="currentColor" stopOpacity=".075" /><stop offset=".42" stopColor="currentColor" stopOpacity=".025" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient></defs>
        <g className="extra-halo-glow extra-ambient"><circle cx="1510" cy="66" r="410" fill={`url(#${gradientId})`} /><circle cx="34" cy="1023" r="348" fill={`url(#${gradientId})`} /></g>
        <g transform="translate(1510 66)"><g className="extra-halo-rings extra-ambient">{[94, 166, 239, 311, 383].map(radius => <circle key={radius} r={radius} />)}</g></g>
        <g transform="translate(34 1023)"><g className="extra-halo-rings extra-halo-later extra-ambient">{[92, 158, 223, 287, 351].map(radius => <circle key={radius} r={radius} />)}</g></g>
        <g className="extra-halo-arcs"><path d="M1234 85a277 277 0 0 1 256-295M7 739a285 285 0 0 1 267 334" /></g>
      </>;
  }
  return <svg className={`backdrop-artwork extra-backdrop-artwork extra-backdrop-${kind}`} viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false" aria-hidden="true">{artwork}</svg>;
}

/** Static thumbnails keep picking a background calm, even when motion is on. */
export function ExtraBackgroundPreview({ kind }: { kind: string }) {
  const gradientId = `extra-preview-halo-${useId().replaceAll(":", "")}`;
  if (!extraKinds.has(kind)) return null;
  return <svg className={`background-preview-art extra-background-preview extra-background-preview-${kind}`} viewBox="0 0 240 116" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true" focusable="false">
    {kind === "aurora" && <><path className="extra-preview-fill" d="M-12 7C59-1 29 75 103 45S156 122 256 78V39C164 80 177 7 107 13S60-19-12-23Z" /><g className="extra-preview-stroke">{Array.from({ length: 5 }, (_, index) => <path key={index} d={`M-12 ${7 + index * 10}C59 ${-1 + index * 9} 29 ${75 + index * 10} 103 ${45 + index * 9}S156 ${122 + index * 7} 256 ${78 + index * 9}`} />)}</g></>}
    {kind === "icefall" && <><g className="extra-preview-fill"><path d="m17-5 31 2-6 62-10 28-4-53Z" /><path d="m199-10 18 3-4 63-8 22Z" /></g><g className="extra-preview-stroke">{[[77,25],[125,65],[170,26],[47,92],[203,89],[19,64],[100,110]].map(([x,y], index) => <path key={index} d={`M${x} ${y - 7}l3 7-3 7-3-7Zm0-7v-8`} />)}</g></>}
    {kind === "frost" && <><g className="extra-preview-stroke" transform="translate(179 23) rotate(18) scale(.5)"><FrostCrystal /></g><g className="extra-preview-stroke" transform="translate(42 103) rotate(32) scale(.3)"><FrostCrystal /></g></>}
    {kind === "tides" && <><path className="extra-preview-fill" d="M-20 29c49-44 68 36 132 12s77 30 143 18v34c-67 10-78-39-141-18S26 2-20 65Z" /><g className="extra-preview-stroke">{Array.from({ length: 5 }, (_, index) => <path key={index} d={`M-20 ${29 + index * 15}c49-44 68 36 132 12s77 30 143 18`} />)}</g></>}
    {kind === "orbit" && <><g className="extra-preview-stroke" transform="translate(172 37) rotate(-28)"><ellipse rx="73" ry="33" /><ellipse rx="100" ry="50" /><ellipse rx="124" ry="67" /></g><g className="extra-preview-stroke" transform="translate(9 121) rotate(-28)"><ellipse rx="63" ry="33" /><ellipse rx="84" ry="46" /></g><g className="extra-preview-points"><circle cx="109" cy="42" r="2" /><circle cx="202" cy="77" r="1.5" /><circle cx="44" cy="103" r="1.5" /></g></>}
    {kind === "halo" && <><defs><radialGradient id={gradientId}><stop stopColor="currentColor" stopOpacity=".2" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient></defs><circle cx="216" cy="11" r="110" fill={`url(#${gradientId})`} /><circle cx="13" cy="132" r="94" fill={`url(#${gradientId})`} /><g className="extra-preview-stroke">{[30, 53, 77, 100].map(radius => <circle key={radius} cx="216" cy="11" r={radius} />)}{[31, 51, 72].map(radius => <circle key={radius} cx="13" cy="132" r={radius} />)}</g></>}
  </svg>;
}
