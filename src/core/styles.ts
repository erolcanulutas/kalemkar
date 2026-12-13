// Drawing styles: image darkness -> pen items.

import type { Item } from "./types";
import type { Settings } from "./settings";
import type { Tone } from "./tone";
import { simplify } from "./simplify";

const RAD = Math.PI / 180;

/** Rows across the image: parallel lines at `spacing`, angle `deg`, covering the image. */
function rows(t: Tone, spacing: number, deg: number, offset = 0) {
  const p = t.place;
  const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
  const R = Math.hypot(p.w, p.h) / 2 + spacing;
  const dx = Math.cos(deg * RAD), dy = Math.sin(deg * RAD);
  const out: { x0: number; y0: number; dx: number; dy: number; nx: number; ny: number; len: number }[] = [];
  const n = Math.ceil(R / spacing);
  for (let k = -n; k <= n; k++) {
    const o = k * spacing + offset;
    out.push({ x0: cx - dx * R - dy * o, y0: cy - dy * R + dx * o, dx, dy, nx: -dy, ny: dx, len: 2 * R });
  }
  return out;
}

/** Classic halftone: a rotated grid of dots whose area follows the darkness. */
export function halftone(t: Tone, s: Settings): Item[] {
  const pen = s.pen.width;
  const p = s.halftone;
  const cell = Math.max(p.cell, pen);
  const step = Math.max(0.05, pen * p.overlap);
  const items: Item[] = [];
  const pl = t.place;
  const cx = pl.x + pl.w / 2, cy = pl.y + pl.h / 2;
  const n = Math.ceil(Math.hypot(pl.w, pl.h) / 2 / cell) + 1;
  const c = Math.cos(p.angle * RAD), sn = Math.sin(p.angle * RAD);
  for (let j = -n; j <= n; j++) {
    for (let i = -n; i <= n; i++) {
      const u = i * cell, v = j * cell;
      const x = cx + u * c - v * sn, y = cy + u * sn + v * c;
      if (!t.inside(x, y)) continue;
      const d = t.avg(x, y, cell / 2);
      // Ink area / cell area = darkness; capped where neighbouring dots fully cover.
      const r = Math.min(cell * Math.sqrt(d / Math.PI), cell * 0.71);
      if (2 * r < Math.max(p.minDot, 0.01)) continue;
      const outer = r - pen / 2; // the ring's centre line; the pen adds half its width
      if (outer < pen * 0.3) {
        items.push({ kind: "line", pts: [x, y] });
        continue;
      }
      if (p.fill === "circle") {
        items.push({ kind: "rings", cx: x, cy: y, r: [outer] });
        continue;
      }
      const radii: number[] = [];
      for (let rr = outer; rr > step * 0.5 || !radii.length; rr -= step) radii.push(rr);
      if (radii[radii.length - 1] > pen * 0.6) radii.push(0); // close the hole in the middle
      radii.reverse();
      items.push({ kind: "rings", cx: x, cy: y, r: radii });
    }
  }
  return items;
}

/** Hatching: straight lines in up to four directions, each layer for a darker tone. */
export function hatch(t: Tone, s: Settings): Item[] {
  const p = s.hatch;
  const layers = Math.max(1, Math.min(4, Math.round(p.layers)));
  const spacing = Math.max(p.spacing, s.pen.width * 0.5);
  const turns = [0, 90, 45, 135];
  const items: Item[] = [];
  const st = Math.min(0.25, spacing / 2);
  for (let li = 0; li < layers; li++) {
    const thr = (li + 1) / (layers + 1);
    let flip = false;
    for (const r of rows(t, spacing, p.angle + turns[li], (li % 2) * spacing * 0.5)) {
      const runs: number[][] = [];
      let start = -1;
      const steps = Math.ceil(r.len / st);
      for (let k = 0; k <= steps; k++) {
        const a = k * st;
        const x = r.x0 + r.dx * a, y = r.y0 + r.dy * a;
        const on = k < steps && t.inside(x, y) && t.avg(x, y, spacing / 2) > thr;
        if (on && start < 0) start = a;
        if (!on && start >= 0) {
          const e = a - st;
          if (e - start >= p.minLen) runs.push([r.x0 + r.dx * start, r.y0 + r.dy * start, r.x0 + r.dx * e, r.y0 + r.dy * e]);
          start = -1;
        }
      }
      if (flip) runs.reverse().forEach((q) => q.splice(0, 4, q[2], q[3], q[0], q[1]));
      flip = !flip;
      for (const q of runs) items.push({ kind: "line", pts: q });
    }
  }
  return items;
}

/** Squiggle: parallel lines that wave harder and faster where the image is darker. */
export function squiggle(t: Tone, s: Settings): Item[] {
  const p = s.squiggle;
  const spacing = Math.max(p.spacing, s.pen.width);
  const amp = Math.max(0, spacing / 2 - s.pen.width / 2) * 0.95;
  const minW = Math.max(0.2, Math.min(p.minWave, p.maxWave));
  const maxW = Math.max(minW, p.maxWave);
  const st = Math.min(0.2, minW / 10);
  const items: Item[] = [];
  let flip = false;
  for (const r of rows(t, spacing, p.angle)) {
    const line: number[][] = [];
    let cur: number[] | null = null;
    let phase = 0;
    const steps = Math.ceil(r.len / st);
    for (let k = 0; k <= steps; k++) {
      const a = k * st;
      const x = r.x0 + r.dx * a, y = r.y0 + r.dy * a;
      const inside = t.inside(x, y);
      const d = inside ? t.avg(x, y, spacing / 2) : 0;
      const on = inside && !(p.liftInWhite && d < 0.03);
      if (!on) {
        if (cur) line.push(cur);
        cur = null;
        continue;
      }
      phase += (2 * Math.PI * st) / (maxW + (minW - maxW) * d);
      const off = amp * d * Math.sin(phase);
      (cur ??= []).push(x + r.nx * off, y + r.ny * off);
    }
    if (cur) line.push(cur);
    if (flip) {
      line.reverse();
      for (const q of line) {
        const rev: number[] = [];
        for (let i = q.length - 2; i >= 0; i -= 2) rev.push(q[i], q[i + 1]);
        q.splice(0, q.length, ...rev);
      }
    }
    flip = !flip;
    for (const q of line) if (q.length >= 4) items.push({ kind: "line", pts: simplify(q, 0.03) });
  }
  return items;
}

export function generate(t: Tone, s: Settings): Item[] {
  switch (s.style) {
    case "hatch":
      return hatch(t, s);
    case "squiggle":
      return squiggle(t, s);
    default:
      return halftone(t, s);
  }
}
