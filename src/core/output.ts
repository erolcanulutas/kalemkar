// G-code and SVG from a Drawing, plus the numbers for the stats panel.
//
// G-code: metric, absolute. X0 Y0 = the paper's bottom-left corner (or its centre),
// Z0 = the pen tip just touching the paper. Pen up/down is a Z move.

import type { Drawing, Item } from "./types";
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
}

export function stats(d: Drawing, s: Settings): Stats {
  const m = s.machine;
  const z = Math.abs(m.zUp - m.zDown);
  let drawMm = 0, travelMm = 0, px = 0, py = 0;
  for (const it of d.items) {
    const [sx, sy, ex, ey] = it.kind === "line"
      ? [it.pts[0], it.pts[1], it.pts[it.pts.length - 2], it.pts[it.pts.length - 1]]
      : [it.cx + it.r[0], it.cy, it.cx + it.r[it.r.length - 1], it.cy];
    travelMm += Math.hypot(sx - px, sy - py);
    drawMm += itemLength(it);
    px = ex; py = ey;
  }
  if (m.park === "origin") travelMm += Math.hypot(px, py);
  const lifts = d.items.length;
  const seconds = 60 * (drawMm / m.feed + travelMm / m.rapid + lifts * (z / m.zFeed + z / m.rapid));
  return { items: d.items.length, lifts, drawMm, travelMm, seconds };
}

export function writeGcode(d: Drawing, s: Settings, title: string): string {
  const m = s.machine;
  const ox = m.origin === "center" ? d.width / 2 : 0;
  const oy = m.origin === "center" ? d.height / 2 : 0;
  const X = (x: number) => n(x - ox), Y = (y: number) => n(y - oy);
  const L: string[] = [];
  const st = stats(d, s);
  const clean = (t: string) => t.replace(/[()]/g, " ").replace(/[^\x20-\x7E]/g, "?");
  L.push(`(${clean(title)})`);
  L.push(`(Paper ${n(d.width)} x ${n(d.height)} mm, X0 Y0 = ${m.origin === "center" ? "paper centre" : "bottom-left corner of the paper"})`);
  L.push(`(Z0 = pen tip touching the paper. Pen down Z${n(m.zDown)}, pen up Z${n(m.zUp)})`);
  L.push(`(Pen ${n(s.pen.width)} mm, ${st.items} pen-downs, about ${Math.round(st.seconds / 60)} min)`);
  L.push("G21");
  L.push("G90");
  L.push("G17");
  if (m.arcs) L.push("G91.1");
  L.push("G94");
  L.push(`G0 Z${n(m.zUp)}`);
  let lastF = 0;
  const F = (f: number) => (f !== lastF ? ((lastF = f), ` F${n(f)}`) : "");
  const down = () => L.push(`G1 Z${n(m.zDown)}${F(m.zFeed)}`);
  const up = () => L.push(`G0 Z${n(m.zUp)}`);
  for (const it of d.items) {
    if (it.kind === "line") {
      const p = it.pts;
      L.push(`G0 X${X(p[0])} Y${Y(p[1])}`);
      down();
      for (let i = 2; i < p.length; i += 2) L.push(`G1 X${X(p[i])} Y${Y(p[i + 1])}${F(m.feed)}`);
      up();
      continue;
    }
    const { cx, cy, r } = it;
    L.push(`G0 X${X(cx + r[0])} Y${Y(cy)}`);
    down();
    r.forEach((rr, i) => {
      if (i) L.push(`G1 X${X(cx + rr)} Y${Y(cy)}${F(m.feed)}`);
      if (rr <= 0) return;
      if (m.arcs) L.push(`G2 X${X(cx + rr)} Y${Y(cy)} I${n(-rr)} J0${F(m.feed)}`);
      else {
        const q = circlePts(cx, cy, rr);
        for (let k = 2; k < q.length; k += 2) L.push(`G1 X${X(q[k])} Y${Y(q[k + 1])}${F(m.feed)}`);
      }
    });
    up();
  }
  if (m.park === "origin") L.push("G0 X0 Y0");
  L.push("M30");
  return L.join(m.dialect === "mach3" ? "\r\n" : "\n") + (m.dialect === "mach3" ? "\r\n" : "\n");
}

export function writeSvg(d: Drawing, s: Settings): string {
  const H = d.height;
  const parts: string[] = [];
  const dots: string[] = [];
  let path = "";
  for (const it of d.items) {
    if (it.kind === "line") {
      const p = it.pts;
      if (p.length === 2) { dots.push(`<circle cx="${n(p[0])}" cy="${n(H - p[1])}" r="${n(s.pen.width / 2)}"/>`); continue; }
      path += `M${n(p[0])} ${n(H - p[1])}`;
      for (let i = 2; i < p.length; i += 2) path += `L${n(p[i])} ${n(H - p[i + 1])}`;
      continue;
    }
    for (const r of it.r) {
      if (r <= 0) dots.push(`<circle cx="${n(it.cx)}" cy="${n(H - it.cy)}" r="${n(s.pen.width / 2)}"/>`);
      else parts.push(`<circle cx="${n(it.cx)}" cy="${n(H - it.cy)}" r="${n(r)}"/>`);
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(d.width)}mm" height="${n(H)}mm" viewBox="0 0 ${n(d.width)} ${n(H)}">`,
    `<g fill="none" stroke="${s.pen.color}" stroke-width="${n(s.pen.width)}" stroke-linecap="round" stroke-linejoin="round">`,
    path ? `<path d="${path}"/>` : "",
    ...parts,
    `</g>`,
    dots.length ? `<g fill="${s.pen.color}">${dots.join("")}</g>` : "",
    `</svg>`,
  ].join("\n");
}
