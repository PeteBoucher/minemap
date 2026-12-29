// Screenshot import dialog: one step per screenshot. Shows the map found in the screenshot, what was
// read from it, and where it will go; the user confirms, adjusts the zoom level or spot, or skips.
import type { Edition } from "../core/edition";
import { mapCorner, mapSize } from "../core/geo";
import type { Crop } from "../core/terrain";
import { type Analysis, analyzeScreenshot, keepsOriginal } from "../import/analyze";
import type { RGBAImage } from "../import/image";
import { anchorWall } from "../import/wall";
import { h } from "./dom";
import { type HowTo, howToContent } from "./howto";

export interface ImportHost {
  /** Zoom level to assume when it can't be detected (the last one the user chose). */
  lastScale(): number;
  setLastScale(scale: number): void;
  addMap(map: { x: number; z: number; size: number; crop: Crop }, image: Blob): Promise<void>;
  /** True if a wall of maps can be added: walls are part of the full version (ADR 0006). */
  unlockWalls(): Promise<boolean>;
  addPlace(place: { name: string; x: number; z: number }): Promise<void>;
  /** The world's edition, for instructions; set from a screenshot whose coordinates were read. */
  edition(): Edition;
  setEdition(edition: Edition): void;
}

/** The screenshot fitted into the 1280×720 frame (the size the importer and map drawing work in). */
interface Shot { blob: Blob; canvas: HTMLCanvasElement }

/** The screenshot's pixels at full size: coordinates are read from these before it's shrunk. */
async function readPixels(file: File): Promise<ImageData> {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

/** Draw the analysed frame onto a canvas and encode it for storage. */
async function toShot(file: File, original: ImageData, a: Analysis): Promise<Shot> {
  const { frame } = a;
  const canvas = document.createElement("canvas");
  canvas.width = frame.width;
  canvas.height = frame.height;
  const data = new Uint8ClampedArray(frame.data);
  canvas.getContext("2d")!.putImageData(new ImageData(data, frame.width, frame.height), 0, 0);
  // keep the original file when it's already the frame (and the map wasn't straightened), otherwise store the frame
  const blob = keepsOriginal(file, original, a)
    ? file
    : await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't encode image"))), "image/jpeg", 0.9));
  return { blob, canvas };
}

const nf = (v: number) => v.toLocaleString("en-GB");

/** Run the import dialog over `files`. Returns how many maps were added. */
export async function importScreenshots(files: File[], host: ImportHost): Promise<number> {
  const dlg = document.getElementById("importDlg") as HTMLDialogElement;
  let added = 0;
  for (let i = 0; i < files.length; i++) {
    let shot: Shot | null = null, a: Analysis | null = null, error = "";
    try {
      const original = await readPixels(files[i]);
      a = analyzeScreenshot(original, host.lastScale());
      if (a.edition) host.setEdition(a.edition);
      shot = await toShot(files[i], original, a);
    } catch (e) { error = (e as Error).message; }
    const input = { index: i, total: files.length, name: files[i].name, shot, analysis: a, error, host };
    const result = a?.wall ? await wallStep(dlg, input, a.wall) : await step(dlg, input);
    if (result === "cancel") break;
    added += result;
  }
  dlg.close();
  return added;
}

interface StepInput { index: number; total: number; name: string; shot: Shot | null; analysis: Analysis | null; error: string; host: ImportHost }

/** One screenshot of a held map: resolves to the number of maps added (0 or 1), or "cancel". */
function step(dlg: HTMLDialogElement, s: StepInput): Promise<number | "cancel"> {
  return new Promise((resolve) => {
    const { shot, analysis: a, host } = s;
    const crop = a?.crop ?? null, pos = a?.position ?? null, placement = a?.placement ?? null;

    const title = h("h2", {}, s.total > 1 ? `SCREENSHOT ${s.index + 1} OF ${s.total}` : "ADD A MAP SCREENSHOT");
    const status = h("p", { className: "status" });
    const body = h("div", { className: "imp" });

    // preview of the map found in the screenshot
    const thumb = h("canvas", { width: 256, height: 256, className: "thumb" });
    if (shot && crop) thumb.getContext("2d")!.drawImage(shot.canvas, crop.x, crop.y, crop.size, crop.size, 0, 0, 256, 256);
    else if (shot) { thumb.width = 320; thumb.height = 180; thumb.getContext("2d")!.drawImage(shot.canvas, 0, 0, 320, 180); }

    // zoom level and a spot that's on the map
    const scaleSel = h("select", { ariaLabel: "Zoom level" });
    for (let z = 0; z <= 4; z++) scaleSel.add(new Option(`Level ${z} · ${nf(mapSize(z))} blocks across`, String(z)));
    scaleSel.value = String(placement ? Math.log2(placement.size / 128) : host.lastScale());
    const sx = h("input", { type: "number", placeholder: "X", ariaLabel: "X", value: pos ? String(pos.x) : "" });
    const sz = h("input", { type: "number", placeholder: "Z", ariaLabel: "Z", value: pos ? String(pos.z) : "" });
    const covers = h("p", { className: "covers" });

    const savePlace = h("input", { type: "checkbox" });
    const placeName = h("input", { placeholder: "Place name", ariaLabel: "Place name" });
    const placeRow = h("label", { className: "check" }, savePlace, " Also save where I was standing as a place ", placeName);

    const skip = h("button", { type: "button", className: "btn ghost", textContent: s.total > 1 ? "Skip" : "Cancel" });
    const cancelAll = h("button", { type: "button", className: "btn ghost", textContent: "Stop importing", hidden: s.total < 2 || s.index === s.total - 1 });
    const add = h("button", { type: "button", className: "btn", textContent: "Add map" });

    const spot = () => (sx.value !== "" && sz.value !== "" ? { x: Math.round(+sx.value), z: Math.round(+sz.value) } : null);
    const corner = () => { const p = spot(); return crop && p ? mapCorner(p.x, p.z, +scaleSel.value) : null; };
    function refresh(): void {
      const c = corner();
      covers.textContent = c ? `Map covers X ${nf(c.x)} to ${nf(c.x + c.size)}, Z ${nf(c.z)} to ${nf(c.z + c.size)}` : "";
      add.disabled = !c && !(savePlace.checked && pos && placeName.value.trim());
      add.textContent = c || crop ? "Add map" : "Save place";
      add.hidden = !crop && !pos; // nothing this screenshot can add
    }

    // an instruction with the edition toggle; switching it updates the world and redraws the text
    const howto = (which: HowTo, after = "") => {
      const show = (e: Edition) => status.replaceChildren(...howToContent(which, e, (n) => { host.setEdition(n); show(n); }), after);
      show(host.edition());
    };
    if (s.error) status.textContent = s.error;
    else if (!crop) howto("nomap", pos ? " You can still save where you were standing." : "");
    else if (!pos) howto("unread");
    else if (placement?.basis === "marker") status.textContent = `Read your position (${nf(pos.x)}, ${nf(pos.z)}) and found your marker on the map, so it's placed exactly and the zoom level is set for you.`;
    else status.textContent = `Read your position (${nf(pos.x)}, ${nf(pos.z)}). Placed assuming you were standing on this map — check the zoom level. If the map shows somewhere else, type a spot that's on it.`;

    const fields = h("div", { className: "fields" });
    if (crop) fields.append(h("label", {}, "Zoom level ", scaleSel), h("div", { className: "spot" }, "A spot on this map ", sx, sz), covers);
    if (pos) fields.append(placeRow);
    body.append(thumb, h("div", {}, status, fields));

    dlg.replaceChildren(h("form", { method: "dialog" }, title, h("p", { className: "fname" }, s.name), body, h("menu", {}, cancelAll, skip, add)));
    // typing a name means saving the place: tick the box (it can still be unticked)
    placeName.addEventListener("input", () => { if (placeName.value.trim()) savePlace.checked = true; });
    [scaleSel, sx, sz, savePlace, placeName].forEach((el) => el.addEventListener("input", refresh));
    refresh();

    const done = (r: number | "cancel") => { dlg.oncancel = null; resolve(r); };
    skip.onclick = () => done(s.total > 1 ? 0 : "cancel");
    cancelAll.onclick = () => done("cancel");
    dlg.oncancel = (e) => { e.preventDefault(); done("cancel"); };
    add.onclick = async () => {
      add.disabled = true;
      const c = corner();
      if (c && shot && crop) {
        host.setLastScale(+scaleSel.value);
        await host.addMap({ ...c, crop }, shot.blob);
      }
      if (savePlace.checked && pos && placeName.value.trim()) await host.addPlace({ name: placeName.value.trim(), x: pos.x, z: pos.z });
      done(c ? 1 : 0);
    };
    if (!dlg.open) dlg.showModal();
  });
}

/** A straightened map as a canvas, to draw and encode. */
function toCanvas(img: RGBAImage): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

const png = (c: HTMLCanvasElement) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't encode image"))), "image/png"));

/**
 * One screenshot of a wall of maps in item frames. Placed from the frame marker when it was found;
 * otherwise the user picks a map and types a spot on it. Resolves to the number of maps added, or "cancel".
 */
function wallStep(dlg: HTMLDialogElement, s: StepInput, found: NonNullable<Analysis["wall"]>): Promise<number | "cancel"> {
  return new Promise((resolve) => {
    const { analysis: a, host } = s;
    const { wall, placement: auto, images, crop } = found;
    const pos = a?.position ?? null, n = wall.maps.length;
    const where = (m: { col: number; row: number }) => `Row ${m.row + 1}, column ${m.col + 1}`;

    const title = h("h2", {}, s.total > 1 ? `SCREENSHOT ${s.index + 1} OF ${s.total}` : "ADD A WALL OF MAPS");
    const status = h("p", { className: "status" });
    const note = h("p", { className: "status", role: "status" });
    const body = h("div", { className: "imp" });

    // the wall, straightened; without the marker, the map the user picked is outlined
    const tiles = images.map(toCanvas);
    const cell = Math.floor(256 / Math.max(wall.cols, wall.rows));
    const preview = h("canvas", { width: wall.cols * cell, height: wall.rows * cell, className: "thumb" });
    preview.setAttribute("role", "img");
    preview.setAttribute("aria-label", `A wall of ${n} maps, ${wall.cols} across and ${wall.rows} down`);
    let anchor = auto?.anchor ?? wall.maps[0];
    function draw(): void {
      const ctx = preview.getContext("2d")!;
      ctx.clearRect(0, 0, preview.width, preview.height);
      wall.maps.forEach((m, i) => ctx.drawImage(tiles[i], crop.x, crop.y, crop.size, crop.size, m.col * cell + 1, m.row * cell + 1, cell - 2, cell - 2));
      if (auto) return; // the user picks a map only when it wasn't placed for them
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#000";
      ctx.strokeRect(anchor.col * cell + 1.5, anchor.row * cell + 1.5, cell - 3, cell - 3);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#fff";
      ctx.strokeRect(anchor.col * cell + 1.5, anchor.row * cell + 1.5, cell - 3, cell - 3);
    }

    // without the marker: which map, a spot on it, and the zoom level
    const pick = h("select", { ariaLabel: "Map the spot is on" });
    wall.maps.forEach((m, i) => pick.add(new Option(where(m), String(i))));
    pick.value = String(wall.maps.indexOf(anchor));
    const scaleSel = h("select", { ariaLabel: "Zoom level" });
    for (let z = 0; z <= 4; z++) scaleSel.add(new Option(`Level ${z} · ${nf(mapSize(z))} blocks across`, String(z)));
    scaleSel.value = String(host.lastScale());
    const sx = h("input", { type: "number", placeholder: "X", ariaLabel: "X", value: pos ? String(pos.x) : "" });
    const sz = h("input", { type: "number", placeholder: "Z", ariaLabel: "Z", value: pos ? String(pos.z) : "" });
    const covers = h("p", { className: "covers" });

    const savePlace = h("input", { type: "checkbox" });
    const placeName = h("input", { placeholder: "Place name", ariaLabel: "Place name" });
    const placeRow = h("label", { className: "check" }, savePlace, " Also save where I was standing as a place ", placeName);

    const skip = h("button", { type: "button", className: "btn ghost", textContent: s.total > 1 ? "Skip" : "Cancel" });
    const cancelAll = h("button", { type: "button", className: "btn ghost", textContent: "Stop importing", hidden: s.total < 2 || s.index === s.total - 1 });
    const add = h("button", { type: "button", className: "btn", textContent: `Add ${n} maps` });

    const placement = () => {
      if (auto) return auto;
      if (sx.value === "" || sz.value === "") return null;
      return anchorWall(wall, anchor, { x: Math.round(+sx.value), z: Math.round(+sz.value) }, +scaleSel.value);
    };
    function refresh(): void {
      const p = placement();
      if (p) {
        const xs = p.maps.map((m) => m.x), zs = p.maps.map((m) => m.z), size = p.maps[0].size;
        covers.textContent = `The wall covers X ${nf(Math.min(...xs))} to ${nf(Math.max(...xs) + size)}, Z ${nf(Math.min(...zs))} to ${nf(Math.max(...zs) + size)}`;
      } else covers.textContent = "";
      add.disabled = !p;
      draw();
    }

    const shape = `${wall.cols} × ${wall.rows}`;
    if (auto && pos) status.textContent = `Found a ${shape} wall of ${n} maps, read your position (${nf(pos.x)}, ${nf(pos.z)}) and found the frame's marker, so every map is placed exactly, at zoom level ${auto.scale}.`;
    else if (pos) status.textContent = `Found a ${shape} wall of ${n} maps and read your position (${nf(pos.x)}, ${nf(pos.z)}), but no frame's marker on the wall. Pick the map that shows where you're standing (click it), and check the zoom level.`;
    else status.textContent = `Found a ${shape} wall of ${n} maps. Pick a map (click it), type a spot that's on it, and choose the zoom level. With F3 open when you take the screenshot, the wall is placed for you.`;

    const fields = h("div", { className: "fields" });
    if (!auto) {
      fields.append(h("label", {}, "Map with the spot ", pick), h("label", {}, "Zoom level ", scaleSel), h("div", { className: "spot" }, "A spot on that map ", sx, sz));
      preview.style.cursor = "pointer";
      preview.onclick = (e) => {
        const r = preview.getBoundingClientRect();
        const col = Math.floor(((e.clientX - r.left) / r.width) * wall.cols), row = Math.floor(((e.clientY - r.top) / r.height) * wall.rows);
        const i = wall.maps.findIndex((m) => m.col === col && m.row === row);
        if (i < 0) return;
        anchor = wall.maps[i];
        pick.value = String(i);
        refresh();
      };
      pick.addEventListener("input", () => { anchor = wall.maps[+pick.value]; refresh(); });
    }
    fields.append(covers);
    if (pos) fields.append(placeRow);
    body.append(preview, h("div", {}, status, fields, note));

    dlg.replaceChildren(h("form", { method: "dialog" }, title, h("p", { className: "fname" }, s.name), body, h("menu", {}, cancelAll, skip, add)));
    placeName.addEventListener("input", () => { if (placeName.value.trim()) savePlace.checked = true; });
    [scaleSel, sx, sz].forEach((el) => el.addEventListener("input", refresh));
    refresh();

    const done = (r: number | "cancel") => { dlg.oncancel = null; resolve(r); };
    skip.onclick = () => done(s.total > 1 ? 0 : "cancel");
    cancelAll.onclick = () => done("cancel");
    dlg.oncancel = (e) => { e.preventDefault(); done("cancel"); };
    add.onclick = async () => {
      const p = placement();
      if (!p) return;
      add.disabled = true;
      if (!(await host.unlockWalls())) {
        note.textContent = "Adding a wall of maps is part of the full version. You can skip this screenshot, or add its maps one at a time from screenshots of each map held in your hand.";
        add.disabled = false;
        return;
      }
      host.setLastScale(p.scale);
      for (let i = 0; i < p.maps.length; i++) {
        const { x, z, size } = p.maps[i];
        await host.addMap({ x, z, size, crop }, await png(tiles[i]));
      }
      if (savePlace.checked && pos && placeName.value.trim()) await host.addPlace({ name: placeName.value.trim(), x: pos.x, z: pos.z });
      done(p.maps.length);
    };
    if (!dlg.open) dlg.showModal();
  });
}
