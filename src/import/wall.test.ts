import fs from "node:fs";
import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import { findWall } from "./wall";

const readWall = (file: string) =>
  jpeg.decode(fs.readFileSync(new URL(`./fixtures/java/walls/${file}`, import.meta.url)), { useTArray: true, maxMemoryUsageInMB: 1024 });

/** Every cell of a cols×rows grid, row by row: a wall with no gaps. */
const full = (cols: number, rows: number) =>
  Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => ({ col, row }))).flat();

// Corners measured by hand on the full-size screenshots (3024×1898), zoomed 8×: top left, top right,
// bottom right, bottom left of the wall's maps, where map meets the wall behind it.
const WALLS = [
  { file: "2026-12-29_11.44.04.jpg", seen: "2×2, close up, a little from below", cols: 2, rows: 2, corners: [[922, 374], [2178, 376], [2130, 1577], [964, 1579]] },
  { file: "2026-12-29_11.43.08.jpg", seen: "2×3, tall", cols: 2, rows: 3, corners: [[1076, 138], [2147, 137], [2110, 1697], [1101, 1696]] },
  // its top left is under F3's text and its bottom right under the player's arm: those two are where
  // the edges, measured where they show, meet
  { file: "2026-12-29_11.46.07.jpg", seen: "3×2, wide, the most from below", cols: 3, rows: 2, corners: [[405, 312], [2322, 326], [2243, 1515], [515, 1533]] },
  // not a full rectangle: two columns of four, with two of two beside their middle rows. Its corners
  // are in empty cells, so they're where the outer edges meet; the arm covers the bottom right.
  {
    file: "2026-12-29_12.01.05.jpg", seen: "4×4 with gaps, from further back", cols: 4, rows: 4,
    corners: [[779, 67], [2276, 57], [2277, 1564], [776, 1557]],
    maps: full(4, 4).filter(({ col, row }) => col >= 2 || row === 1 || row === 2),
  },
];

describe("findWall", () => {
  it.each(WALLS)("finds the wall in $file ($seen)", ({ file, cols, rows, corners: measured, maps = full(cols, rows) }) => {
    const wall = findWall(readWall(file));
    expect(wall).not.toBeNull();
    expect({ cols: wall!.cols, rows: wall!.rows }).toEqual({ cols, rows });
    wall!.corners.forEach(([x, y], i) => {
      expect(Math.abs(x - measured[i][0]), `corner ${i} x`).toBeLessThanOrEqual(3);
      expect(Math.abs(y - measured[i][1]), `corner ${i} y`).toBeLessThanOrEqual(3);
    });
    expect(wall!.maps).toEqual(maps);
  });

  // held maps (in daylight, shade, tilted, with unexplored edges), F3 over scenery with no map, and
  // iPhone Bedrock screenshots
  const others = [
    ...fs.readdirSync(new URL("./fixtures/java/", import.meta.url)).filter((f) => f.endsWith(".jpg")).map((f) => `java/${f}`),
    ...fs.readdirSync(new URL("./fixtures/ios/", import.meta.url)).filter((f) => f.endsWith(".jpg")).map((f) => `ios/${f}`),
  ];
  it.each(others)("finds no wall in %s", (file) => {
    const img = jpeg.decode(fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url)), { useTArray: true, maxMemoryUsageInMB: 1024 });
    expect(findWall(img)).toBeNull();
  });
});
