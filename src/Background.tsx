import { useEffect, useId, useState } from "react";
import type { CSSProperties } from "react";
import { Check } from "lucide-react";
import { ExtraBackdropArtwork, ExtraBackgroundPreview } from "./ExtraBackgrounds";
import "./background.css";

export const backgroundOptions = [
  { id: "roots", label: "Roots" },
  { id: "alpine", label: "Alpine" },
  { id: "daybreak", label: "Daybreak" },
  { id: "glacier", label: "Glacier" },
  { id: "contours", label: "Contours" },
  { id: "stars", label: "Stars" },
  { id: "crystal", label: "Crystal" },
  { id: "aurora", label: "Aurora" },
  { id: "icefall", label: "Icefall" },
  { id: "frost", label: "Frost" },
  { id: "tides", label: "Tides" },
  { id: "orbit", label: "Orbit" },
  { id: "halo", label: "Halo" },
  { id: "plain", label: "Plain" }
] as const;
export type BackgroundId = typeof backgroundOptions[number]["id"];

function backgroundId(value?: string | null): BackgroundId {
  return backgroundOptions.find(option => option.id === value)?.id ?? "roots";
}
export function backgroundName(value?: string | null): string {
  return backgroundOptions.find(option => option.id === backgroundId(value))?.label ?? "Roots";
}

function reducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(() => reducedMotionQuery()?.matches ?? false);
  useEffect(() => {
    const query = reducedMotionQuery();
    if (!query) return;
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reducedMotion;
}

const rootRoutes = [
  "M1256-35v98c0 35-11 47-44 70l-71 50c-29 20-40 43-40 75v96",
  "M1256 35c38 0 57 15 71 46l29 62c13 29 35 41 68 44l82 8c33 4 58 25 67 54l45 141",
  "M1356 143c-4 36 1 63 21 89l51 66c15 20 22 39 22 62v83"
];

function RootFlow({ mirrored = false }: { mirrored?: boolean }) {
  return <g className="backdrop-root-flow">{rootRoutes.map((route, index) => <g key={route} style={{ "--root-duration": `${18 + index * 4}s`, "--root-delay": `${-index * 7 - (mirrored ? 9 : 2)}s` } as CSSProperties}>
    <path className="ambient-motion root-flow-halo" d={route} pathLength="100" />
    <path className="ambient-motion root-flow-point" d={route} pathLength="100" />
  </g>)}</g>;
}

function RootBranches() {
  return <g className="backdrop-branches">
    <path d="M1256-35v98c0 35-11 47-44 70l-71 50c-29 20-40 43-40 75v96" />
    <path d="M1256 35c38 0 57 15 71 46l29 62c13 29 35 41 68 44l82 8c33 4 58 25 67 54l45 141" />
    <path d="M1228 119c-30-5-59-3-82 7l-72 31c-18 8-32 27-38 44l-22 64" />
    <path d="M1191 152c-3 31-12 46-34 67l-11 12c-15 14-21 27-21 45v124" />
    <path d="M1139 189c-31 4-45 12-63 33l-35 40c-13 15-25 21-49 27l-25 7" />
    <path d="M1356 143c-4 36 1 63 21 89l51 66c15 20 22 39 22 62v83" />
    <path d="M1390 178c5 40 22 69 51 84l64 34c14 8 24 22 27 39l9 56" />
    <path d="M1424 187c31-23 47-35 79-39l76-10c30-4 45-16 64-40" />
    <path d="M1506 195c32 23 51 46 56 84l7 54" />
    <path d="M1101 271c-17 13-37 32-42 51l-15 53" />
    <path d="M1125 310c16 16 23 30 23 55v24" />
    <path d="M1428 298c-17 16-26 34-26 54v28" />
    <path d="M1473 279c-7 16-6 30 3 45l23 39" />
    <path d="M1600 28c-79 12-126 24-159 8l-42-21c-35-18-49-40-53-76" />
    <path d="M1518 43c-10 24-9 44 2 65l18 38" />
    <path d="M1298 63c-13-13-21-29-22-48l-1-32" />
    <g className="backdrop-root-tips"><circle cx="1101" cy="354" r="2.3" /><circle cx="1125" cy="400" r="1.8" /><circle cx="1450" cy="443" r="2.3" /><circle cx="1014" cy="265" r="1.6" /><circle cx="1044" cy="375" r="1.7" /><circle cx="1148" cy="389" r="1.5" /><circle cx="1402" cy="380" r="1.5" /><circle cx="1499" cy="363" r="1.8" /></g>
  </g>;
}

function BackdropArtwork({ kind, animated }: { kind: BackgroundId; animated: boolean }) {
  const gradientId = useId().replaceAll(":", "");
  if (kind === "plain") return null;
  if (kind === "alpine" || kind === "daybreak") return <div className="scenic-panorama" />;
  if (["aurora", "icefall", "frost", "tides", "orbit", "halo"].includes(kind)) return <ExtraBackdropArtwork kind={kind} />;
  return <svg className={`backdrop-artwork backdrop-artwork-${kind}`} viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" fill="none" xmlns="http://www.w3.org/2000/svg" focusable="false" aria-hidden="true">
    {kind === "roots" && <>
      <RootBranches />
      <g transform="translate(1560 1080) rotate(180)"><RootBranches /></g>
      <g className="backdrop-facets"><path d="m1209 34 48-90 52 90-38 18Z" /><path d="m1257-56 14 108-62-18 48-90Z" /><path d="m149 986 31-57 46 76-44 11Z" /></g>
      {animated && <><RootFlow /><g transform="translate(1560 1080) rotate(180)"><RootFlow mirrored /></g></>}
    </>}
    {kind === "glacier" && <>
      <g className="backdrop-glacier-ridge"><path d="M-60 317 34 119l80 93L249-57l117 211 80-80 179 212" /><path d="m34 119 27 231m53-138 31 67 104-336 51 286 66-75-25 142m105-222-28 202" /><path d="m-20 186 76-83 52 24 85-57m273 44 77-61 114 18 100-78" /><path d="m998 1042 129-218 57 65 119-241 147 204 70-99 132 196" /><path d="m1127 824 29 192m28-127 42 61 77-302 63 285 84-81 53 122m117-221-25 236" /></g>
      <g className="backdrop-glacier-faces"><path d="m34 119 80 93 135-269L145 279 61 350Z" /><path d="m249-57 117 211-66 75Z" /><path d="m1303 648-77 302 140-17Z" /><path d="m1450 852 70-99-25 236Z" /></g>
      <g className="backdrop-secondary-lines"><path d="M-50 450c160-108 194-77 305-126s202-66 340-23" /><path d="M1036 991c147-77 192-15 348-78s200-33 283-23" /></g>
    </>}
    {kind === "contours" && <>
      {animated && <g className="backdrop-contour-ribbons"><path className="ambient-motion contour-ribbon-a" d="M765-80C1175-61 950 210 1290 192S1480 434 1690 330" /><path className="ambient-motion contour-ribbon-b" d="M-80 373C182 242 346 639 207 779S355 1057 651 1100" /></g>}
      <g className="backdrop-contours ambient-motion">
      {Array.from({ length: 10 }, (_, index) => <path key={`top-${index}`} d={`M${821 + index * 29} -90C${1034 + index * 16} ${-57 + index * 7} ${935 + index * 24} ${94 + index * 18} ${1163 + index * 14} ${81 + index * 25}S${1436 + index * 26} ${202 + index * 24} 1660 ${57 + index * 39}`} />)}
      {Array.from({ length: 10 }, (_, index) => <path key={`bottom-${index}`} d={`M-90 ${431 + index * 23}C${88 + index * 5} ${350 + index * 31} ${166 + index * 25} ${547 + index * 25} ${99 + index * 26} ${674 + index * 18}S${50 + index * 48} ${993 - index * 3} ${390 + index * 33} 1080`} />)}
      <path d="M-10 570c129-77 304 102 158 252s133 221 377 220" />
    </g></>}
    {kind === "stars" && <>
      <g className="backdrop-constellations"><path d="m1086 62 94 20 62-41 76 72 91-31 97 66 77-20" /><path d="m1180 82 24 102 114-71m91-31 5-102" /><path d="m13 714 65 60 86-31 30 97 76 41-43 78m-149-185 16 97 100-31" /></g>
      <g className="backdrop-stars">{[[1086,62],[1180,82],[1242,41],[1318,113],[1409,82],[1506,148],[1583,128],[1204,184],[13,714],[78,774],[164,743],[194,840],[270,881],[227,959],[94,871]].map(([x,y], index) => <circle className="ambient-motion backdrop-star" key={index} cx={x} cy={y} r={index % 3 === 0 ? 2.1 : 1.45} />)}
      {Array.from({ length: 58 }, (_, index) => { const x = (index * 277 + 49) % 1600; const y = (index * 193 + 18) % 1000; const nearEdge = y < 170 || y > 870 || x < 150 || x > 1450; return nearEdge ? <circle className="ambient-motion backdrop-stardust" key={`dust-${index}`} cx={x} cy={y} r={index % 4 === 0 ? 1.1 : .65} opacity={index % 3 === 0 ? .5 : .25} /> : null; })}</g>
      <g className="backdrop-star-glints"><path d="M1242 34v14m-7-7h14M164 737v12m-6-6h12" /></g>
      {animated && <>
        <defs><linearGradient id={`${gradientId}-meteor`} x1="0" y1="0" x2="86" y2="-30" gradientUnits="userSpaceOnUse"><stop stopColor="currentColor" stopOpacity="0" /><stop offset=".78" stopColor="currentColor" stopOpacity=".4" /><stop offset="1" stopColor="currentColor" stopOpacity=".9" /></linearGradient></defs>
        <g className="backdrop-meteor-origin" transform="translate(1050 82)"><g className="ambient-motion backdrop-meteor meteor-a"><path d="M0 0 86-30" stroke={`url(#${gradientId}-meteor)`} strokeWidth="1.2" /><circle cx="86" cy="-30" r="1.1" fill="currentColor" /></g></g>
        <g className="backdrop-meteor-origin" transform="translate(-90 919)"><g className="ambient-motion backdrop-meteor meteor-b"><path d="M0 0 86-30" stroke={`url(#${gradientId}-meteor)`} strokeWidth="1" /><circle cx="86" cy="-30" r=".9" fill="currentColor" /></g></g>
      </>}
    </>}
    {kind === "crystal" && <>
      <g className="backdrop-crystal-lines"><path d="M-30 204 41 45 184-39 233 113 104 267-30 204Z" /><path d="m41 45 63 222 129-154L41 45Zm0 0 103 19 40-103M144 64l89 49" /><path d="m1398-43-77 128 47 172 169 58 102-122-18-194-223-42Z" /><path d="m1398-43 52 198 87 160m-216-230 129 70 189 38m-271 64 82-102 171-154" /><path d="m-21 836 161-38 115 152-57 101-239 7 20-222Z" /><path d="m140 798-37 143 152 9m-276-114 124 105 95 110" /><path d="m1262 1053 58-193 159-168 154 40 24 233-135 105-260-17Z" /><path d="m1320 860 114 54 45-222m-217 361 172-139 88 156m-43-378 70 194 108 79m-223-51 115-28 84-154" /></g>
      <g className="backdrop-crystal-faces"><path d="m41 45 63 222 129-154Z" /><path d="m1398-43 52 198 171-154Z" /><path d="m1450 155-82 102 169 58Z" /><path d="m140 798-37 143 152 9Z" /><path d="m1320 860 114 54 45-222Z" /><path d="m1434 914 115-28-27 184Z" /></g>
    </>}
  </svg>;
}

/** Decorative edges of the app frame; always behind the readable surfaces. */
export function WalletBackdrop({ backgroundId: value, motion = false }: { backgroundId?: string | null; motion?: boolean }) {
  const kind = backgroundId(value);
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const animated = motion && !reducedMotion && kind !== "plain";
  return <div key={kind} className={`wallet-backdrop wallet-backdrop-${kind}${animated ? " has-background-motion" : ""}`} data-motion={animated && visible ? "true" : "false"} aria-hidden="true"><BackdropArtwork kind={kind} animated={animated} /></div>;
}

function BackgroundPreview({ kind }: { kind: BackgroundId }) {
  if (kind === "alpine" || kind === "daybreak") return <span className="scenic-thumbnail" aria-hidden="true" />;
  if (["aurora", "icefall", "frost", "tides", "orbit", "halo"].includes(kind)) return <ExtraBackgroundPreview kind={kind} />;
  return <svg viewBox="0 0 240 116" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true" focusable="false" className={`background-preview-art background-preview-${kind}`}>
    {kind === "roots" && <><g className="preview-lines"><path d="M127-8v33l-21 17c-9 8-14 15-14 24v35M127 16l24 16c10 7 13 14 13 25v35M106 42 76 51 54 71v22m53-40 14 17v43m30-81 39 10 17 23m-43-8 20 19v33m-92-30-18 10v21" /><circle cx="92" cy="102" r="2" /><circle cx="164" cy="93" r="2" /><circle cx="54" cy="95" r="1.5" /><circle cx="184" cy="109" r="1.5" /></g><path className="preview-fill" d="m109 20 18-33 22 33-20 12Z" /></>}
    {kind === "glacier" && <><g className="preview-lines"><path d="m-11 119 62-77 23 22 39-72 54 88 18-25 73 83" /><path d="m51 42 15 58 47-108 10 111 44-23m18-25 9 59" /><path d="M-14 114c53-25 87-13 128-12s94-8 142 6" /></g><path className="preview-fill" d="m51 42 15 58 47-108-39 72Z" /><path className="preview-fill faint" d="m113-8 10 111 44-23Z" /></>}
    {kind === "contours" && <g className="preview-lines">{Array.from({ length: 7 }, (_, index) => <path key={index} d={`M${15 + index * 17}-8C${80 + index * 16} 21 ${50 + index * 13} 68 ${120 + index * 12} ${57 + index * 4}S${199 + index * 8} 129 ${255 + index * 14} 84`} />)}</g>}
    {kind === "stars" && <><g className="preview-lines"><path d="m44 24 41 16 33-17 21 38 46-19 24 31m-124-33 6 45 48-24" /></g><g className="preview-points">{[[44,24],[85,40],[118,23],[139,61],[185,42],[209,73],[91,85],[23,85],[47,103],[176,97],[217,20],[156,10],[68,15]].map(([x,y], index) => <circle key={index} cx={x} cy={y} r={index < 7 ? 1.5 : .7} />)}</g><g className="preview-lines"><path d="M118 18v10m-5-5h10" /></g></>}
    {kind === "crystal" && <><g className="preview-lines"><path d="m-12 6 66-21 35 54-32 64-61-29-8-68Zm66-21-15 68 50-14M-4 74l43-21 18 50M194-12l-41 35 8 68 57 41 41-59-21-60-44-25Zm-41 35 47 34 38-44m-77 78 39-34 18 75m-18-75 59 16" /></g><path className="preview-fill" d="m54-15-15 68 50-14Z" /><path className="preview-fill faint" d="m153 23 47 34-39 34Z" /></>}
  </svg>;
}

export function BackgroundPicker({ value, onChange }: { value?: string | null; onChange: (id: string) => void }) {
  const selected = backgroundId(value);
  const name = useId();
  return <fieldset className="background-picker"><legend>Wallet background</legend><div className="background-picker-options">{backgroundOptions.map(option => <label key={option.id} className={`background-choice ${option.id === selected ? "selected" : ""}`}>
    <input type="radio" name={`background-${name}`} value={option.id} checked={option.id === selected} onChange={() => onChange(option.id)} />
    <span className={`background-choice-preview background-choice-preview-${option.id}`}><BackgroundPreview kind={option.id} />{option.id === selected && <span className="background-choice-check"><Check size={12} strokeWidth={2.5} /></span>}</span>
    <span className="background-choice-label">{option.label}</span>
  </label>)}</div></fieldset>;
}

export function BackgroundMotionToggle({ value, onChange, disabled = false }: { value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const reducedMotion = useReducedMotion();
  const id = useId();
  const showReducedHint = value && reducedMotion;
  return <div className="background-motion-control"><div><span id={`${id}-label`}>Background motion</span>{showReducedHint && <small id={`${id}-hint`}>Paused by your system’s reduced-motion setting.</small>}</div><button type="button" className={`toggle ${value ? "on" : ""}`} role="switch" aria-checked={value} aria-labelledby={`${id}-label`} aria-describedby={showReducedHint ? `${id}-hint` : undefined} disabled={disabled} onClick={() => onChange(!value)}><span /></button></div>;
}
