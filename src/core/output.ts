// G-code and SVG from a Drawing, plus the numbers for the stats panel.
//
// G-code: metric, absolute. X0 Y0 = the paper's bottom-left corner (or its centre),
// Z0 = the pen tip just touching the paper. Pen up/down is a Z move.

import type { Drawing, Item, PenLayer } from "./types";
import type { Settings } from "./settings";

const n = (v: number) => {
  const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
};

export const EXT: Record<Settings["machine"]["dialect"], string> = { mach3: "tap", grbl: "nc", generic: "gcode" };

/** Points of a full circle as a polygon, starting and ending at angle 0. */
function circlePts(cx: number, cy: number, r: number): number[] {
  const seg = Math.max(8, Math.ceil((2 * Math.PI * r) / 0.3));
  const out: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * 2 * Math.PI;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return out;
}

function itemLength(it: Item): number {
  if (it.kind === "line") {
    let L = 0;
    for (let i = 2; i < it.pts.length; i += 2) L += Math.hypot(it.pts[i] - it.pts[i - 2], it.pts[i + 1] - it.pts[i - 1]);
    return L;
  }
  let L = 0;
  it.r.forEach((r, i) => {
    L += 2 * Math.PI * r;
    if (i) L += Math.abs(r - it.r[i - 1]);
  });
  return L;
}

export interface Stats {
  items: number;
  lifts: number;
  drawMm: number;
  travelMm: number;
  seconds: number;
  pauses: number;
  pens: number; // layers with something to draw
}

/** The layers to write, by index (default: all with items), in order. */
function pick(d: Drawing, which?: number[]): PenLayer[] {
  return (which ?? d.layers.map((_, i) => i)).map((i) => d.layers[i]).filter((l) => l && l.items.length);
}

function itemEnds(it: Item): [number, number, number, number] {
  return it.kind === "line"
    ? [it.pts[0], it.pts[1], it.pts[it.pts.length - 2], it.pts[it.pts.length - 1]]
    : [it.cx + it.r[0], it.cy, it.cx + it.r[it.r.length - 1], it.cy];
}

/** Seconds for each item: the travel to it, pen down, drawing, pen up. */
function itemTimes(layers: PenLayer[], s: Settings): { t: number[]; len: number[]; drawMm: number; travelMm: number } {
  const m = s.machine;
  const z = Math.abs(m.zUp - m.zDown);
  const lift = z / m.zFeed + z / m.rapid;
  const t: number[] = [], len: number[] = [];
  let drawMm = 0, travelMm = 0, px = 0, py = 0;
  for (const it of layers.flatMap((l) => l.items)) {
    const [sx, sy, ex, ey] = itemEnds(it);
    const tr = Math.hypot(sx - px, sy - py), dr = itemLength(it);
    travelMm += tr;
    drawMm += dr;
    t.push(60 * (tr / m.rapid + dr / m.feed + lift));
    len.push(dr);
    px = ex; py = ey;
  }
  if (m.park === "origin") travelMm += Math.hypot(px, py);
  return { t, len, drawMm, travelMm };
}

/** Seconds per item across all layers in drawing order: the replay's clock. */
export function timeline(d: Drawing, s: Settings): number[] {
  return itemTimes(d.layers, s).t;
}

/**
 * Indices of the items after which the program pauses (M0): about every `everyMin`
 * minutes of machine time or every `everyM` metres drawn, whichever comes first.
 */
function pausePoints(t: number[], len: number[], everyMin: number, everyM = 0): Set<number> {
  const out = new Set<number>();
  const byT = everyMin > 0, byL = everyM > 0;
  if (!byT && !byL) return out;
  let at = 0, al = 0;
  for (let i = 0; i < t.length - 1; i++) {
    at += t[i];
    al += len[i];
    if ((byT && at >= everyMin * 60) || (byL && al >= everyM * 1000)) { out.add(i); at = 0; al = 0; }
  }
  return out;
}

export function stats(d: Drawing, s: Settings, which?: number[]): Stats {
  const layers = pick(d, which);
  const items = layers.flatMap((l) => l.items);
  const { t, len, drawMm, travelMm } = itemTimes(layers, s);
  const back = s.machine.park === "origin" && items.length ? (60 * Math.hypot(...(itemEnds(items[items.length - 1]).slice(2) as [number, number]))) / s.machine.rapid : 0;
  const seconds = t.reduce((a, b) => a + b, 0) + back;
  return { items: items.length, lifts: items.length, drawMm, travelMm, seconds, pauses: pausePoints(t, len, s.machine.pauseMin, s.machine.pauseM).size, pens: layers.length };
}

const nl = (s: Settings) => (s.machine.dialect === "mach3" ? "\r\n" : "\n");
const clean = (t: string) => t.replace(/[()]/g, " ").replace(/[^\x20-\x7E]/g, "?");

/** Program start: comments, modes, pen up. */
function header(s: Settings, d: { width: number; height: number }, title: string, notes: string[]): string[] {
  const m = s.machine;
  return [
    `(${clean(title)})`,
    `(Paper ${n(d.width)} x ${n(d.height)} mm, X0 Y0 = ${m.origin === "center" ? "paper centre" : "bottom-left corner of the paper"})`,
    `(Z0 = pen tip touching the paper. Pen down Z${n(m.zDown)}, pen up Z${n(m.zUp)})`,
    ...notes.map((t) => `(${clean(t)})`),
    "G21",
    "G90",
    "G17",
    ...(m.arcs ? ["G91.1"] : []),
    "G94",
    `G0 Z${n(m.zUp)}`,
  ];
}

/** Writes moves in paper mm, shifted to the chosen origin, with modal feeds. */
class Writer {
  L: string[];
  private lastF = 0;
  private ox: number;
  private oy: number;
  constructor(private s: Settings, d: { width: number; height: number }, head: string[]) {
    this.L = head;
    this.ox = s.machine.origin === "center" ? d.width / 2 : 0;
    this.oy = s.machine.origin === "center" ? d.height / 2 : 0;
  }
  X = (x: number) => n(x - this.ox);
  Y = (y: number) => n(y - this.oy);
  F(f: number) {
    if (f === this.lastF) return "";
    this.lastF = f;
    return ` F${n(f)}`;
  }
  rapid(x: number, y: number) { this.L.push(`G0 X${this.X(x)} Y${this.Y(y)}`); }
  line(x: number, y: number, f = this.s.machine.feed) { this.L.push(`G1 X${this.X(x)} Y${this.Y(y)}${this.F(f)}`); }
  circle(cx: number, cy: number, r: number) {
    const m = this.s.machine;
    if (m.arcs) this.L.push(`G2 X${this.X(cx + r)} Y${this.Y(cy)} I${n(-r)} J0${this.F(m.feed)}`);
    else {
      const q = circlePts(cx, cy, r);
      for (let k = 2; k < q.length; k += 2) this.line(q[k], q[k + 1]);
    }
  }
  down(z = this.s.machine.zDown) { this.L.push(`G1 Z${n(z)}${this.F(this.s.machine.zFeed)}`); }
  up() { this.L.push(`G0 Z${n(this.s.machine.zUp)}`); }
  end() {
    if (this.s.machine.park === "origin") this.L.push("G0 X0 Y0");
    this.L.push("M30");
    const e = nl(this.s);
    return this.L.join(e) + e;
  }
}

/**
 * G-code for the chosen layers (default: all). With more than one layer the program
 * stops (M0) before each new pen, with the pen lifted 10 mm, and says which pen.
 * `from` (an index into all items, every layer in order, as the preview counts them)
 * starts part way: to finish a drawing that was stopped.
 */
export function writeGcode(d: Drawing, s: Settings, title: string, which?: number[], from = 0): string {
  const m = s.machine;
  const layers = pick(d, which);
  const st = stats(d, s, which);
  const { t, len } = itemTimes(layers, s);
  const pauses = pausePoints(t, len, m.pauseMin, m.pauseM);
  // where each picked layer starts among all items
  const base = new Map<PenLayer, number>();
  let acc = 0;
  for (const l of d.layers) { base.set(l, acc); acc += l.items.length; }
  from = Math.max(0, Math.min(acc, Math.round(from)));
  const resume = from > 0;
  const notes = [`${st.items} pen-downs, about ${Math.round(st.seconds / 60)} min`];
  if (m.zDown > 0) notes.unshift(`WARNING: pen down Z${n(m.zDown)} is above Z0, the pen will not touch the paper`);
  if (resume) {
    const left = layers.reduce((a, l) => a + Math.max(0, Math.min(l.items.length, base.get(l)! + l.items.length - from)), 0);
    notes.unshift(`RESUMES at pen-down ${from + 1} of ${acc}: ${left} pen-downs left. Keep the paper and X0 Y0 exactly as before`);
  }
  layers.forEach((l, i) => notes.push(`Pen ${i + 1}: ${l.name}, ${l.color}, ${n(l.width)} mm, ${l.items.length} pen-downs`));
  // Layers drawn with the same pen (colour and width) as the one before need no stop.
  const samePen = (a: PenLayer, b: PenLayer) => a.color.toLowerCase() === b.color.toLowerCase() && Math.abs(a.width - b.width) < 1e-6;
  const pens = layers.filter((l, i) => i === 0 || !samePen(l, layers[i - 1])).length;
  const stops = pens > 1 || resume;
  if (stops) notes.push("Stops M0 before each new pen: change it, then Cycle Start");
  if (pauses.size) notes.push(`${pauses.size} M0 pauses to check the pen, then Cycle Start`);
  const w = new Writer(s, d, header(s, d, title, notes));
  let pauseNo = 0, idx = 0, started = false;
  layers.forEach((l, li) => {
    const b0 = base.get(l)!;
    if (b0 + l.items.length <= from) { idx += l.items.length; return; } // all drawn already
    const prev = layers[li - 1];
    if (stops && !(started && prev && samePen(l, prev))) {
      if (started) w.L.push(`G0 Z${n(m.zUp + 10)}`);
      w.L.push(`(Pen ${li + 1} of ${layers.length}: ${clean(l.name)}, ${l.color}, ${n(l.width)} mm. Fit it, Z0 at its tip, then Cycle Start)`);
      w.L.push("M0");
    }
    started = true;
    for (let k = 0; k < l.items.length; k++) {
      const it = l.items[k];
      if (b0 + k < from) {
        if (pauses.has(idx++)) pauseNo++;
        continue;
      }
      if (it.kind === "line") {
        const p = it.pts;
        w.rapid(p[0], p[1]);
        w.down();
        for (let k = 2; k < p.length; k += 2) w.line(p[k], p[k + 1]);
      } else {
        const { cx, cy, r } = it;
        w.rapid(cx + r[0], cy);
        w.down();
        r.forEach((rr, k) => {
          if (k) w.line(cx + rr, cy);
          if (rr > 0) w.circle(cx, cy, rr);
        });
      }
      w.up();
      if (pauses.has(idx++)) {
        pauseNo++;
        w.L.push(`G0 Z${n(m.zUp + 10)}`);
        w.L.push(`(Pause ${pauseNo} of ${pauses.size}: check or change the pen, then Cycle Start)`);
        w.L.push("M0");
      }
    }
  });
  return w.end();
}

/** The drawing's extents (mm), or null if it is empty. */
export function extents(d: Drawing): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of d.layers.flatMap((l) => l.items)) {
    if (it.kind === "line") {
      for (let i = 0; i < it.pts.length; i += 2) {
        x0 = Math.min(x0, it.pts[i]); x1 = Math.max(x1, it.pts[i]);
        y0 = Math.min(y0, it.pts[i + 1]); y1 = Math.max(y1, it.pts[i + 1]);
      }
    } else {
      const R = Math.max(...it.r);
      x0 = Math.min(x0, it.cx - R); x1 = Math.max(x1, it.cx + R);
      y0 = Math.min(y0, it.cy - R); y1 = Math.max(y1, it.cy + R);
    }
  }
  return x1 >= x0 ? { x0, y0, x1, y1 } : null;
}

/**
 * Air run: with the pen up, go round the drawing's extents at drawing feed, stopping at
 * each corner (M0) so the pen tip can be checked against the paper. Nothing is drawn.
 */
export function writeFrame(d: Drawing, s: Settings, title: string): string {
  const e = extents(d) ?? { x0: 0, y0: 0, x1: d.width, y1: d.height };
  const w = new Writer(s, d, header(s, d, title, [
    `Frame of the drawing: ${n(e.x1 - e.x0)} x ${n(e.y1 - e.y0)} mm, pen up the whole time`,
    "Stops at each corner: look where the pen tip is, then Cycle Start",
  ]));
  const pts: [number, number, string][] = [[e.x0, e.y0, "bottom-left"], [e.x1, e.y0, "bottom-right"], [e.x1, e.y1, "top-right"], [e.x0, e.y1, "top-left"]];
  w.rapid(pts[0][0], pts[0][1]);
  pts.forEach(([x, y, name], i) => {
    if (i) w.line(x, y);
    w.L.push(`(Corner: ${name})`);
    w.L.push("M0");
  });
  w.line(pts[0][0], pts[0][1]);
  return w.end();
}

/**
 * Pen-pressure test: seven short lines, each a little deeper than the one before, round
 * the current pen-down Z. Each line has a small circle at its end and 1-7 dots at its
 * start, so you can tell them apart. Drawn at the bottom-left of the drawing area.
 */
export function writePenTest(s: Settings, area: { x0: number; y0: number }, paper: { width: number; height: number }, title: string): { text: string; zs: number[] } {
  const m = s.machine;
  const step = Math.max(0.05, m.testStep);
  const zs = Array.from({ length: 7 }, (_, k) => m.zDown + (3 - k) * step);
  const notes = [
    "Pen-pressure test: 7 lines, 1 dot = lightest, 7 dots = deepest",
    ...zs.map((z, k) => `Line ${k + 1}: Z${n(z)}${k === 3 ? " (current pen down)" : ""}`),
    "Pick the lightest line that is solid all along and the circle closes, set it as Pen down Z",
  ];
  const w = new Writer(s, paper, header(s, paper, title, notes));
  const x = area.x0 + 5, len = 30, gap = 7;
  zs.forEach((z, k) => {
    const y = area.y0 + 5 + k * gap;
    for (let dot = 0; dot <= k; dot++) {
      w.rapid(x + dot * 1.5, y + 3.5);
      w.down(z);
      w.up();
    }
    w.rapid(x, y);
    w.down(z);
    w.line(x + len, y);
    w.line(x + len + 3, y);
    w.circle(x + len, y, 3); // ends where it starts, on the right of the circle
    w.up();
  });
  return { text: w.end(), zs };
}

/** SVG with one group per pen (Inkscape layers), in drawing order. */
export function writeSvg(d: Drawing): string {
  const H = d.height;
  const groups = d.layers.filter((l) => l.items.length).map((l, li) => {
    const parts: string[] = [];
    const dots: string[] = [];
    let path = "";
    const dot = (x: number, y: number) => dots.push(`<circle cx="${n(x)}" cy="${n(H - y)}" r="${n(l.width / 2)}"/>`);
    for (const it of l.items) {
      if (it.kind === "line") {
        const p = it.pts;
        if (p.length === 2) { dot(p[0], p[1]); continue; }
        path += `M${n(p[0])} ${n(H - p[1])}`;
        for (let i = 2; i < p.length; i += 2) path += `L${n(p[i])} ${n(H - p[i + 1])}`;
        continue;
      }
      for (const r of it.r) {
        if (r <= 0) dot(it.cx, it.cy);
        else parts.push(`<circle cx="${n(it.cx)}" cy="${n(H - it.cy)}" r="${n(r)}"/>`);
      }
    }
    const name = l.name.replace(/[<&"]/g, "");
    return [
      `<g id="pen${li + 1}" inkscape:groupmode="layer" inkscape:label="${li + 1} ${name}">`,
      `<g fill="none" stroke="${l.color}" stroke-width="${n(l.width)}" stroke-linecap="round" stroke-linejoin="round">`,
      path ? `<path d="${path}"/>` : "",
      ...parts,
      `</g>`,
      dots.length ? `<g fill="${l.color}">${dots.join("")}</g>` : "",
      `</g>`,
    ].join("\n");
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${n(d.width)}mm" height="${n(H)}mm" viewBox="0 0 ${n(d.width)} ${n(H)}">`,
    ...groups,
    `</svg>`,
  ].join("\n");
}
