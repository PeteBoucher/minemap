import { type Corners, perspective } from "./frame";
import type { RGBAImage } from "./image";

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
