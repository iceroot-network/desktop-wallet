import qrcode from "qrcode-generator";

/** The quiet zone round a code, in modules: the QR standard asks for four. */
const QUIET = 4;

/** The dark modules of a QR code for `text` (byte mode, error correction M, the smallest version that fits), row by row. Made here, with no network. */
export function qrModules(text: string): boolean[][] {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => code.isDark(row, column)));
}

/** The path of the dark modules, one run per row, inside the quiet zone. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  modules.forEach((line, row) => {
    for (let column = 0; column < line.length; column += 1) {
      if (!line[column]) continue;
      let end = column;
      while (end + 1 < line.length && line[end + 1]) end += 1;
      parts.push(`M${column + QUIET} ${row + QUIET}h${end - column + 1}v1h-${end - column + 1}z`);
      column = end;
    }
  });
  return parts.join("");
}

/** A QR code of `text` as an inline image, dark on a light ground whatever the theme, so that any reader can scan it. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const modules = qrModules(text);
  const side = modules.length + 2 * QUIET;
  return <svg className="qr-code" role="img" aria-label={label} viewBox={`0 0 ${side} ${side}`} shapeRendering="crispEdges" xmlns="http://www.w3.org/2000/svg">
    <rect width={side} height={side} fill="#ffffff" />
    <path d={qrPath(modules)} fill="#000000" />
  </svg>;
}
