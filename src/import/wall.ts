import { mapCorner } from "../core/geo";
import { type Crop, HUD_Y } from "../core/terrain";
import { type Corners, perspective } from "./frame";
import { FRAME_H, FRAME_W, type RGBAImage } from "./image";
import type { Position } from "./ocr";

/** Maps hung edge to edge in item frames on a wall, as found in a full-size screenshot. */
export interface Wall {
  /**
   * The wall's outer corners in screenshot pixels: top left, top right, bottom right, bottom left.
   * Edges sit on pixel boundaries, like a crop: the top and left on the first row and column of map,
   * the bottom and right just past the last.
   */
  corners: Corners;
  cols: number;
  rows: number;
  /** The grid cells that hold a map, row by row. A wall needn't be a full rectangle. */
  maps: { col: number; row: number }[];
}

/** Every map is this many map pixels across, whatever its zoom level. */
const MAP_PX = 128;
/** The mask is worked out on every STEP-th pixel; edges are then refined at full size. */
const STEP = 2;
/** Brightness spread (0–255) across a 5×5 patch above which it's map, not the wall's flat texels. */
const TEXTURE = 24;
/** Brighter than this is map even where it's flat (water, snow, sand): the wall behind is darker. */
const BRIGHT = 80;
/** More colour (max minus min channel) than this is map: the stone behind the frames is near grey, up to about 22. */
const COLOURFUL = 32;
/** An empty item frame's inside is red-brown, red over twice its green; map dirt is about 1.6. */
const FRAME_RED = 1.8;
/**
 * Half the side, in grid cells, of the square the mask is opened with: 49 pixels across, thicker than
 * F3 text or an empty item frame's wooden ring (about 31), which touch the wall in places.
 */
const OPEN = 12;
/** Colour difference (sum over channels) from the wall just outside that marks the first pixel of map. */
const NOT_WALL = 36;
/** The most maps across or down a wall that's looked for. */
const MAX_GRID = 12;
/** Fewest screenshot pixels to a map pixel for the lattice to be seen: below this it's lost in the sampling. */
const MIN_PITCH = 2;
/** The steepest slant of a wall's edge that's looked for, as a gradient: a wall seen from below or beside. */
const MAX_SLANT = 0.12;
/**
 * How strongly map pixels must line up, across and down, for a wall: walls give 0.46–0.57, and held
 * maps and scenery at most 0.16.
 */
const MIN_LATTICE = 0.3;
/** Fewest half-map-pixel samples in a frame marker's green blob (it's about 5×3 map pixels: 60). */
const MARKER_MIN = 20;
/** Widest or tallest a frame marker's green blob may be, in half map pixels. */
const MARKER_MAX = 16;
/** Darker than this (each channel, on average) is the marker's black outline. */
const MARKER_OUTLINE = 30;
/**
 * Furthest, in blocks, the frame a marker shows may be from the player: it's on the wall they stand
 * at, which may be a few maps wide.
 */
const FRAME_REACH = 16;
/** How far from 128 per map the lattice's repeat is looked for, either side: 2%, short of the next count's. */
const LATTICE_SLACK = 0.02;

/** Luma of every pixel. */
function lumaOf(img: RGBAImage): Float32Array {
  const { width: W, height: H, data: d } = img, L = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) L[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return L;
}

/**
 * Whether the pixel at (x, y) of `img` looks like map: fine texture, brighter than any wall, or
 * colourful (forest is flat dark green across a tree, but the stone behind is near grey). The
 * inside of an empty item frame is colourful too, a dark red-brown, so that hue doesn't count.
 */
function isMap(img: RGBAImage, L: Float32Array, x: number, y: number): boolean {
  const { width: W, height: H, data: d } = img, c = L[y * W + x];
  if (c > BRIGHT) return true;
  const o = (y * W + x) * 4, r = d[o], g = d[o + 1], b = d[o + 2];
  if (Math.max(r, g, b) - Math.min(r, g, b) > COLOURFUL && !(r > FRAME_RED * g)) return true;
  let lo = c, hi = c;
  for (let dy = -2; dy <= 2; dy++) {
    const yy = Math.min(H - 1, Math.max(0, y + dy));
    for (let dx = -2; dx <= 2; dx++) {
      const v = L[yy * W + Math.min(W - 1, Math.max(0, x + dx))];
      if (v < lo) lo = v; else if (v > hi) hi = v;
    }
  }
  return hi - lo > TEXTURE;
}

/** The map-like region holding the pixel nearest the screen's centre, on a grid of every STEP-th pixel. */
function centreRegion(img: RGBAImage, L: Float32Array): { m: Uint8Array; w: number; h: number } | null {
  const w = Math.floor(img.width / STEP), h = Math.floor(img.height / STEP), raw = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * w + x] = +isMap(img, L, x * STEP, y * STEP);
  // open (erode, then dilate, over a square) so thin bridges don't join the wall to things beside it:
  // F3 text laid across its edge, or a texel edge in the stone. The wall itself is solid and keeps its shape.
  const pass = (src: Uint8Array, keep: 0 | 1, across: boolean) => {
    const out = new Uint8Array(w * h), n = across ? w : h, lines = across ? h : w;
    for (let l = 0; l < lines; l++) {
      const at = (k: number) => (across ? l * w + k : k * w + l);
      let count = 0; // cells within OPEN of k that are `keep`
      for (let k = 0; k < Math.min(n, OPEN); k++) count += +(src[at(k)] === keep);
      for (let k = 0; k < n; k++) {
        if (k + OPEN < n) count += +(src[at(k + OPEN)] === keep);
        if (k - OPEN - 1 >= 0) count -= +(src[at(k - OPEN - 1)] === keep);
        out[at(k)] = count > 0 ? keep : src[at(k)];
      }
    }
    return out;
  };
  const morph = (src: Uint8Array, keep: 0 | 1) => pass(pass(src, keep, true), keep, false);
  const open = morph(morph(raw, 0), 1);
  // the seed: the map pixel nearest the centre, where the player is looking
  let seed = -1;
  for (let r = 0; r < Math.min(w, h) / 4 && seed < 0; r++) {
    for (let dy = -r; dy <= r && seed < 0; dy++) for (let dx = -r; dx <= r; dx++) {
      const i = (Math.floor(h / 2) + dy) * w + Math.floor(w / 2) + dx;
      if (open[i]) { seed = i; break; }
    }
  }
  if (seed < 0) return null;
  const m = new Uint8Array(w * h), stack = [seed];
  m[seed] = 1;
  while (stack.length) {
    const i = stack.pop()!, x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j >= 0 && j < w * h && open[j] && !m[j]) { m[j] = 1; stack.push(j); }
    }
  }
  return { m, w, h };
}

/** A straight edge, s = a·t + b: for the top and bottom t is x and s is y; for the sides, the other way round. */
interface Line { a: number; b: number }

/**
 * The wall's edge on one side, from the region's outermost point in each row or column (`pts`, as
 * [t, s] pairs): the straight line through the most of them, less those beyond it. A step in the
 * wall has the rest of the wall beyond it, and a line crossing the edge at a slant has about as many
 * beyond it as on it; the player's arm, laid over the wall, reaches past the edge for fewer rows than
 * the edge runs.
 */
function edgeLine(pts: [number, number][], outward: 1 | -1): { line: Line; along: number[] } | null {
  if (!pts.length) return null;
  // lines are measured where they cross the middle of the points, so a tilt doesn't move them
  const mid = pts.reduce((sum, [t]) => sum + t, 0) / pts.length;
  let best: { a: number; k: number; score: number } | null = null;
  for (let a = -MAX_SLANT; a <= MAX_SLANT + 1e-9; a += 0.002) {
    // offsets from the line, outward positive, sorted
    const o = pts.map(([t, s]) => outward * (s - a * (t - mid))).sort((p, q) => p - q);
    const below = (v: number) => { let lo = 0, hi = o.length; while (lo < hi) { const m = (lo + hi) >> 1; if (o[m] < v) lo = m + 1; else hi = m; } return lo; };
    for (let k = Math.ceil(o[0]); k <= o[o.length - 1]; k++) {
      const on = below(k + 1.5) - below(k - 1.5), beyond = o.length - below(k + 2);
      const score = on - beyond;
      if (!best || score > best.score) best = { a, k: outward * k, score };
    }
  }
  if (!best || best.score <= 0) return null;
  const line = { a: best.a, b: best.k - best.a * mid };
  // where the edge runs along the wall, not across an empty cell beside a step, nor under the arm
  const along = pts.filter(([t, s]) => Math.abs(s - (line.a * t + line.b)) <= 1.5).map(([t]) => t);
  return { line, along };
}

/**
 * Moves a line found on the coarse grid onto the boundary between map and wall at full size. At each
 * place `along` it (grid positions where the region's edge was on the line), it walks in from the
 * wall outside and stops at the first pixel that isn't the wall's colour: the strongest change
 * across the line is no good, as edges inside the map (dark forest against light) are as strong as
 * map against stone. Then a straight line through those, dropping strays.
 */
function refine(img: RGBAImage, line: Line, horizontal: boolean, outward: 1 | -1, along: number[]): Line {
  const { width: W, height: H, data: d } = img;
  const px = (t: number, s: number) => (horizontal ? (s * W + t) * 4 : (t * W + s) * 4);
  const limit = horizontal ? H : W, reach = 2 * STEP + 4;
  const pts: [number, number][] = [];
  for (const t of along.map((g) => g * STEP)) {
    const s0 = Math.round(line.a * t + line.b), out = s0 + outward * reach;
    if (Math.min(out, out + outward * 3, s0 - outward * reach) < 0 || Math.max(out, out + outward * 3, s0 - outward * reach) >= limit) continue;
    // the wall's colour here: a few pixels further out
    const wall = [0, 1, 2].map((c) => [0, 1, 2, 3].reduce((sum, k) => sum + d[px(t, out + outward * k) + c], 0) / 4);
    for (let s = out; s !== s0 - outward * reach; s -= outward) {
      const o = px(t, s);
      if (Math.abs(d[o] - wall[0]) + Math.abs(d[o + 1] - wall[1]) + Math.abs(d[o + 2] - wall[2]) > NOT_WALL) {
        // the boundary is before this pixel going in: s itself on the top and left, just past it on the bottom and right
        pts.push([t, outward < 0 ? s : s + 1]);
        break;
      }
    }
  }
  let fit = line;
  for (let round = 0; round < 4; round++) {
    const keep = pts.filter(([t, s]) => Math.abs(s - (fit.a * t + fit.b)) <= (round === 0 ? reach : 1.5));
    if (keep.length < 2) break;
    let st = 0, ss = 0, stt = 0, sts = 0;
    for (const [t, s] of keep) { st += t; ss += s; stt += t * t; sts += t * s; }
    const n = keep.length, a = (n * sts - st * ss) / (n * stt - st * st);
    fit = { a, b: (ss - a * st) / n };
  }
  return fit;
}

/** Where a top or bottom edge (y = a·x + b) meets a side (x = a·y + b). */
function meet(h: Line, v: Line): [number, number] {
  const y = (h.a * v.b + h.b) / (1 - h.a * v.a);
  return [v.a * y + v.b, y];
}

/**
 * How many maps across the straightened wall `R` (w×h luma) is: map pixels make a lattice of edges,
 * 128 to a map, so the edges repeat 128·n times across a wall n maps wide. The fewest n whose
 * repeat is strong is the answer (a wall 2 wide repeats at 256, 512, … too).
 */
function mapsAcross(R: Float32Array, w: number, h: number, across: boolean): { count: number; strength: number } {
  const n = across ? w : h, G = new Float64Array(n);
  for (let v = 0; v < (across ? h : w); v++) {
    for (let u = 1; u < n; u++) {
      const i = across ? v * w + u : u * w + v, j = across ? i - 1 : i - w;
      G[u] += Math.abs(R[i] - R[j]);
    }
  }
  const total = G.reduce((s, g) => s + g, 0) || 1;
  const at = (f: number) => {
    let re = 0, im = 0;
    for (let u = 0; u < n; u++) { const ph = (2 * Math.PI * f * u) / n; re += G[u] * Math.cos(ph); im += G[u] * Math.sin(ph); }
    return Math.hypot(re, im) / total;
  };
  // the corners are only good to a pixel or so, and half a map pixel too wide or narrow over the
  // whole wall puts the far end's edges out of step, so the repeat is looked for a little either side
  const power = (k: number) => {
    let best = 0;
    for (let f = MAP_PX * k * (1 - LATTICE_SLACK); f <= MAP_PX * k * (1 + LATTICE_SLACK); f += 0.25) best = Math.max(best, at(f));
    return best;
  };
  const P = Array.from({ length: Math.max(1, Math.min(MAX_GRID, Math.floor(n / (MAP_PX * MIN_PITCH)))) }, (_, i) => power(i + 1));
  const max = Math.max(...P);
  const count = P.findIndex((p) => p >= 0.5 * max) + 1;
  return { count, strength: P[count - 1] };
}

/**
 * Finds a wall of maps in item frames: Java draws them edge to edge with no border, filling each
 * block, so the wall is one rectangle of map (a little tapered when it's seen from below or above),
 * against the darker, flatter wall it hangs on. The player looks at it, so it's the map-like region
 * nearest the screen's centre. Works on the screenshot as taken, not the 1280×720 frame, where a far
 * wall's maps would be smaller than their own 128 map pixels. Returns null when there's no such
 * region, or when its map pixels don't line up as a wall's do (a held map, scenery).
 */
export function findWall(img: RGBAImage): Wall | null {
  const { width: W, height: H } = img, L = lumaOf(img);
  const region = centreRegion(img, L);
  if (!region) return null;
  const { m, w, h } = region;
  const top: [number, number][] = [], bottom: [number, number][] = [], left: [number, number][] = [], right: [number, number][] = [];
  for (let x = 0; x < w; x++) {
    let first = -1, last = -1;
    for (let y = 0; y < h; y++) if (m[y * w + x]) { if (first < 0) first = y; last = y; }
    if (first < 0) continue;
    if (first > 1) top.push([x, first]);
    if (last < h - 2) bottom.push([x, last + 1]);
  }
  for (let y = 0; y < h; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (m[y * w + x]) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    if (first > 1) left.push([y, first]);
    if (last < w - 2) right.push([y, last + 1]);
  }
  const edges = [edgeLine(top, -1), edgeLine(right, 1), edgeLine(bottom, 1), edgeLine(left, -1)];
  if (edges.some((e) => !e)) return null;
  // grid lines to screenshot pixels: s = a·t + b on the grid is S = a·T + b·STEP at full size
  const [top2, right2, bottom2, left2] = edges.map((e, i) => refine(img, { a: e!.line.a, b: e!.line.b * STEP }, i % 2 === 0, i === 0 || i === 3 ? -1 : 1, e!.along));
  const corners: Corners = [meet(top2, left2), meet(top2, right2), meet(bottom2, right2), meet(bottom2, left2)];

  // straighten the wall, then count maps across and down from the lattice of map pixels
  const at = perspective(corners);
  const rw = Math.round((corners[1][0] - corners[0][0] + corners[2][0] - corners[3][0]) / 2);
  const rh = Math.round((corners[3][1] - corners[0][1] + corners[2][1] - corners[1][1]) / 2);
  const R = new Float32Array(rw * rh);
  for (let v = 0; v < rh; v++) for (let u = 0; u < rw; u++) {
    const [x, y] = at((u + 0.5) / rw, (v + 0.5) / rh);
    R[v * rw + u] = L[Math.min(H - 1, Math.max(0, Math.floor(y))) * W + Math.min(W - 1, Math.max(0, Math.floor(x)))];
  }
  const across = mapsAcross(R, rw, rh, true), down = mapsAcross(R, rw, rh, false);
  // a wall's map pixels line up in both directions; anything else found (a held map in its frame,
  // scenery) doesn't, even where it's map
  if (Math.min(across.strength, down.strength) < MIN_LATTICE) return null;
  const cols = across.count, rows = down.count;

  // a cell holds a map when most of it looks like map; an empty frame or bare wall is flat and dark
  const maps: Wall["maps"] = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    let hit = 0, n = 0;
    for (let j = 1; j < 10; j++) for (let i = 1; i < 10; i++) {
      const [x, y] = at((col + i / 10) / cols, (row + j / 10) / rows);
      hit += +isMap(img, L, Math.min(W - 1, Math.max(0, Math.round(x))), Math.min(H - 1, Math.max(0, Math.round(y))));
      n++;
    }
    if (hit / n >= 0.5) maps.push({ col, row });
  }
  return { corners, cols, rows, maps };
}

export interface WallPlacement {
  /** Zoom level of the wall's maps. */
  scale: number;
  /** The map whose frame marker placed the wall. */
  anchor: { col: number; row: number };
  /** Every map on the wall, where it is in the world. */
  maps: { col: number; row: number; x: number; z: number; size: number }[];
}

/** Java's frame marker: bright green with a little blue (map foliage has none), outlined in black. */
function markerGreen(r: number, g: number, b: number): boolean {
  return g > 90 && r < 0.2 * g && b > 0.1 * g && b < 0.4 * g;
}

/**
 * Where on map (col, row) of `wall` its frame marker is, in map pixels (0–128 across and down), or
 * null if it has none. Java marks the item frame holding a map on that map, when the frame is on
 * ground the map shows: so on a wall, the map of the ground the wall stands on.
 */
function frameMarker(img: RGBAImage, wall: Wall, col: number, row: number): [number, number] | null {
  const at = perspective(wall.corners), N = MAP_PX * 2; // sampled at half map pixels
  const pixel = (u: number, v: number) => {
    const [x, y] = at((col + u / MAP_PX) / wall.cols, (row + v / MAP_PX) / wall.rows);
    const px = Math.min(img.width - 1, Math.max(0, Math.floor(x))), py = Math.min(img.height - 1, Math.max(0, Math.floor(y)));
    const o = (py * img.width + px) * 4;
    return [img.data[o], img.data[o + 1], img.data[o + 2]] as const;
  };
  const green = new Uint8Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) green[j * N + i] = +markerGreen(...pixel((i + 0.5) / 2, (j + 0.5) / 2));
  // the marker is one solid blob of green, about 5×3 map pixels; cactus in a desert is green specks
  const seen = new Uint8Array(N * N);
  for (let start = 0; start < N * N; start++) {
    if (!green[start] || seen[start]) continue;
    const blob = [start];
    seen[start] = 1;
    for (let k = 0; k < blob.length; k++) {
      const i = blob[k] % N, j = (blob[k] - i) / N;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj, q = jj * N + ii;
        if (ii >= 0 && jj >= 0 && ii < N && jj < N && green[q] && !seen[q]) { seen[q] = 1; blob.push(q); }
      }
    }
    if (blob.length < MARKER_MIN) continue;
    const is = blob.map((q) => q % N), js = blob.map((q) => Math.floor(q / N));
    const wide = Math.max(...is) - Math.min(...is) + 1, tall = Math.max(...js) - Math.min(...js) + 1;
    if (wide > MARKER_MAX || tall > MARKER_MAX || blob.length < 0.5 * wide * tall) continue;
    const mu = (is.reduce((a, b) => a + b, 0) / blob.length + 0.5) / 2, mv = (js.reduce((a, b) => a + b, 0) / blob.length + 0.5) / 2;
    // outlined in black: a ring just outside the blob
    let black = 0;
    for (let k = 0; k < 32; k++) {
      const a = (2 * Math.PI * k) / 32, [r, g, b] = pixel(mu + (wide / 4 + 0.75) * Math.cos(a), mv + (tall / 4 + 0.75) * Math.sin(a));
      if (r + g + b < 3 * MARKER_OUTLINE) black++;
    }
    if (black >= 0.5 * 32) return [mu, mv];
  }
  return null;
}

/**
 * Where every map on `wall` is, from a screenshot taken at `pos`, standing by the wall. One map shows
 * its own frame's marker (see frameMarker), and the frame is on the wall, close to the player: so
 * for each zoom level, the map that would put the frame nearest the player is tried, and the
 * nearest of all, if near enough, places that map. The others follow on the grid, north up, as
 * maps hung edge to edge are. Null if no marker is found or none puts the frame near the player.
 */
export function placeWall(img: RGBAImage, wall: Wall, pos: Position): WallPlacement | null {
  let anchor: { col: number; row: number; m: [number, number] } | null = null;
  for (const { col, row } of wall.maps) {
    const m = frameMarker(img, wall, col, row);
    if (m) { if (anchor) return null; anchor = { col, row, m }; } // two markers: not a wall that's understood
  }
  if (!anchor) return null;
  let best: { scale: number; x: number; z: number; d: number } | null = null;
  for (let scale = 0; scale <= 4; scale++) {
    const base = mapCorner(pos.x, pos.z, scale), size = base.size, bpp = size / MAP_PX;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const x = base.x + dx * size, z = base.z + dz * size;
      // the marker's centre is the frame's block, so the frame is up to half a map pixel either side
      const fx = x + anchor.m[0] * bpp, fz = z + anchor.m[1] * bpp;
      const d = Math.max(Math.abs(fx - pos.x - 0.5), Math.abs(fz - pos.z - 0.5)) - bpp / 2;
      if (!best || d < best.d) best = { scale, x, z, d };
    }
  }
  if (!best || best.d > FRAME_REACH) return null;
  return anchorWall(wall, anchor, best, best.scale);
}

/**
 * Place every map on `wall` from a spot on one of them: the map at `cell` is the one at zoom level
 * `scale` that covers `spot`, and the rest follow on the grid, north up. For a wall placeWall can't
 * place, where the user picks the map and types a spot on it.
 */
export function anchorWall(wall: Wall, cell: { col: number; row: number }, spot: { x: number; z: number }, scale: number): WallPlacement {
  const { x, z, size } = mapCorner(spot.x, spot.z, scale);
  return {
    scale,
    anchor: { col: cell.col, row: cell.row },
    maps: wall.maps.map(({ col, row }) => ({ col, row, x: x + (col - cell.col) * size, z: z + (row - cell.row) * size, size })),
  };
}

/** Image pixels to a map pixel in a wall map's own image: 512 across, as crisp as the map. */
const WALL_MAP_PX = 4;

/**
 * Where a wall map sits in the frame it's stored in: centred across, and clear of the hotbar, where
 * terrain isn't read (HUD_Y). Maps are stored as 1280×720 frames with a crop, however they were
 * found, so the map view and terrain reading treat every map alike.
 */
export const WALL_CROP: Crop = { x: (FRAME_W - MAP_PX * WALL_MAP_PX) / 2, y: (HUD_Y - MAP_PX * WALL_MAP_PX) / 2, size: MAP_PX * WALL_MAP_PX };

/**
 * Each map on `wall` straightened into a frame of its own, in the order of `wall.maps`: the colour at
 * the centre of each of its 128×128 map pixels, drawn as a WALL_MAP_PX square at WALL_CROP, so it's as
 * crisp as the map and the wall's perspective is gone. The rest of the frame is clear.
 */
export function wallImages(img: RGBAImage, wall: Wall): RGBAImage[] {
  const at = perspective(wall.corners), { x: X0, y: Y0 } = WALL_CROP;
  return wall.maps.map(({ col, row }) => {
    const data = new Uint8ClampedArray(FRAME_W * FRAME_H * 4);
    for (let j = 0; j < MAP_PX; j++) for (let i = 0; i < MAP_PX; i++) {
      const [x, y] = at((col + (i + 0.5) / MAP_PX) / wall.cols, (row + (j + 0.5) / MAP_PX) / wall.rows);
      const o = (Math.min(img.height - 1, Math.max(0, Math.floor(y))) * img.width + Math.min(img.width - 1, Math.max(0, Math.floor(x)))) * 4;
      for (let dy = 0; dy < WALL_MAP_PX; dy++) for (let dx = 0; dx < WALL_MAP_PX; dx++) {
        const q = ((Y0 + j * WALL_MAP_PX + dy) * FRAME_W + X0 + i * WALL_MAP_PX + dx) * 4;
        data[q] = img.data[o]; data[q + 1] = img.data[o + 1]; data[q + 2] = img.data[o + 2]; data[q + 3] = 255;
      }
    }
    return { width: FRAME_W, height: FRAME_H, data };
  });
}
