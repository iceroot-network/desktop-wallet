import { expect, test } from "vitest";
import { qrModules, qrPath } from "./QrCode";

/** Reads the finder pattern's 7 by 7 square at a corner: dark ring, light ring, 3 by 3 dark centre. */
function finder(modules: boolean[][], row: number, column: number): string[] {
  return Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) => modules[row + y]![column + x] ? "#" : ".").join(""));
}

test("a QR code is a square with the three finder patterns of the standard, made without a network", () => {
  const modules = qrModules("tice1a6tx5cs3yja4fnf2tya27kkkrn65f0yy6a3gjq9rxve2y2uvyzzs4j38de");
  const size = modules.length;
  // Versions 1 to 40 are 21 to 177 modules wide, in steps of 4.
  expect((size - 17) % 4).toBe(0);
  expect(size).toBeGreaterThanOrEqual(21);
  const expected = ["#######", "#.....#", "#.###.#", "#.###.#", "#.###.#", "#.....#", "#######"];
  expect(finder(modules, 0, 0)).toEqual(expected);
  expect(finder(modules, 0, size - 7)).toEqual(expected);
  expect(finder(modules, size - 7, 0)).toEqual(expected);
});

test("the same text gives the same code, and another text another", () => {
  expect(qrModules("tice1abc")).toEqual(qrModules("tice1abc"));
  expect(qrPath(qrModules("tice1abc"))).not.toBe(qrPath(qrModules("tice1abd")));
});

test("the path draws exactly the dark modules, offset by the quiet zone", () => {
  expect(qrPath([[true, true, false], [false, false, true]])).toBe("M4 4h2v1h-2zM6 5h1v1h-1z");
  expect(qrPath([[false, false]])).toBe("");
});
