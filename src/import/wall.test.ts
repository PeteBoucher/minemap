import fs from "node:fs";
import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import { HUD_Y } from "../core/terrain";
import { analyzeScreenshot } from "./analyze";
import { FRAME_H, FRAME_W } from "./image";
import { anchorWall, findWall, placeWall } from "./wall";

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

// Where the walls' maps are. The held map in 2026-12-29_11.41.56 (fixtures/java) is one of them: it
// shows the same ground, and the existing importer places it by its player marker at zoom level 0,
// corner (−64, −64). The rest of each wall follows on the grid, north up. Positions are the F3
// screen's "Block:" line in each screenshot.
const PLACED = [
  { file: "2026-12-29_11.44.04.jpg", position: { x: 7, y: 82, z: -13 }, reference: { col: 1, row: 0 } },
  { file: "2026-12-29_11.43.08.jpg", position: { x: 7, y: 81, z: -13 }, reference: { col: 1, row: 0 } },
  { file: "2026-12-29_11.46.07.jpg", position: { x: 7, y: 82, z: -12 }, reference: { col: 1, row: 0 } },
  { file: "2026-12-29_12.01.05.jpg", position: { x: 6, y: 81, z: -11 }, reference: { col: 1, row: 1 } },
];

describe("placeWall", () => {
  it.each(PLACED)("places every map in $file from the frame marker", ({ file, position, reference }) => {
    const img = readWall(file), wall = findWall(img)!;
    const placed = placeWall(img, wall, position);
    expect(placed).not.toBeNull();
    expect(placed!.scale).toBe(0);
    expect(placed!.anchor).toEqual(reference);
    expect(placed!.maps).toEqual(
      wall.maps.map(({ col, row }) => ({ col, row, x: -64 + (col - reference.col) * 128, z: -64 + (row - reference.row) * 128, size: 128 })),
    );
  });

  it("places nothing when the player is too far from the frame the marker shows", () => {
    const img = readWall("2026-12-29_11.44.04.jpg");
    expect(placeWall(img, findWall(img)!, { x: 7 + 1000, y: 82, z: -13 })).toBeNull();
  });
});

describe("anchorWall", () => {
  // a wall with no frame marker or no position: the user says which map a spot is on
  const wall = { corners: [[0, 0], [256, 0], [256, 256], [0, 256]] as [number, number][], cols: 3, rows: 2, maps: full(3, 2).filter(({ col, row }) => !(col === 2 && row === 0)) };

  it("places every map from a spot on the one the user picked", () => {
    // (-100, 10) is on the level 0 map from (-192, -64); the picked map is in column 0, row 1
    expect(anchorWall(wall, { col: 0, row: 1 }, { x: -100, z: 10 }, 0)).toEqual({
      scale: 0,
      anchor: { col: 0, row: 1 },
      maps: [
        { col: 0, row: 0, x: -192, z: -192, size: 128 },
        { col: 1, row: 0, x: -64, z: -192, size: 128 },
        { col: 0, row: 1, x: -192, z: -64, size: 128 },
        { col: 1, row: 1, x: -64, z: -64, size: 128 },
        { col: 2, row: 1, x: 64, z: -64, size: 128 },
      ],
    });
  });

  it("spaces the maps by their size at the zoom level", () => {
    // (300, 300) is on the level 2 map from (-64, -64), 512 across; the picked map is the middle of the top row
    const placed = anchorWall(wall, { col: 1, row: 0 }, { x: 300, z: 300 }, 2);
    expect(placed.maps.map(({ x, z, size }) => [x, z, size])).toEqual([[-576, -64, 512], [-64, -64, 512], [-576, 448, 512], [-64, 448, 512], [448, 448, 512]]);
  });
});

describe("analyzeScreenshot with a wall", () => {
  const readJava = (file: string) =>
    jpeg.decode(fs.readFileSync(new URL(`./fixtures/java/${file}`, import.meta.url)), { useTArray: true, maxMemoryUsageInMB: 1024 });
  /** Brightness at the centre of each of a map's 128×128 pixels, `size` image pixels across from (x0, y0). */
  const mapLuma = (img: { width: number; data: Uint8Array | Uint8ClampedArray }, x0: number, y0: number, size: number) =>
    Array.from({ length: 128 * 128 }, (_, k) => {
      const x = Math.floor(x0 + ((k % 128) + 0.5) * (size / 128)), y = Math.floor(y0 + (Math.floor(k / 128) + 0.5) * (size / 128));
      const o = (y * img.width + x) * 4;
      return 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
    });
  const correlation = (p: number[], q: number[]) => {
    const mp = p.reduce((a, b) => a + b) / p.length, mq = q.reduce((a, b) => a + b) / q.length;
    let pq = 0, pp = 0, qq = 0;
    p.forEach((v, i) => { pq += (v - mp) * (q[i] - mq); pp += (v - mp) ** 2; qq += (q[i] - mq) ** 2; });
    return pq / Math.sqrt(pp * qq);
  };

  it("finds the wall, places it, and straightens each map into a frame of its own, as a held map is stored", () => {
    const a = analyzeScreenshot(readWall("2026-12-29_11.44.04.jpg"), 0);
    expect(a.crop).toBeNull();
    expect(a.placement).toBeNull();
    expect(a.edition).toBe("java");
    const w = a.wall!;
    expect({ cols: w.wall.cols, rows: w.wall.rows }).toEqual({ cols: 2, rows: 2 });
    expect(w.placement!.maps.map(({ x, z }) => [x, z])).toEqual([[-192, -64], [-64, -64], [-192, 64], [-64, 64]]);
    expect(w.images).toHaveLength(4);
    // stored and drawn like a held map: a 1280×720 frame with the map square in it, clear of the hotbar
    w.images.forEach((img) => expect([img.width, img.height]).toEqual([FRAME_W, FRAME_H]));
    expect(w.crop.size).toBe(512);
    expect(w.crop.x + w.crop.size).toBeLessThanOrEqual(FRAME_W);
    expect(w.crop.y + w.crop.size).toBeLessThanOrEqual(HUD_Y);

    // the reference held map is the wall's map (1, 0): the same ground, pixel for pixel. Held and on
    // the wall it's lit differently, so brightness is compared by correlation, not value.
    const held = analyzeScreenshot(readJava("2026-12-29_11.41.56.jpg"), 0);
    const ref = mapLuma(held.frame, held.crop!.x, held.crop!.y, held.crop!.size);
    const onWall = (col: number, row: number) => mapLuma(w.images[w.wall.maps.findIndex((m) => m.col === col && m.row === row)], w.crop.x, w.crop.y, w.crop.size);
    expect(correlation(onWall(1, 0), ref)).toBeGreaterThan(0.8);
    expect(correlation(onWall(0, 0), ref)).toBeLessThan(0.3); // and isn't just any map
  });

  it("leaves a held map to the held-map importer", () => {
    const a = analyzeScreenshot(readJava("2026-12-29_11.41.56.jpg"), 0);
    expect(a.wall).toBeNull();
    expect(a.placement).toEqual({ x: -64, z: -64, size: 128, basis: "marker" });
  });
});
