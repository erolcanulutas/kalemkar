// Drawing styles: image darkness -> pen items. Every style covers t.bounds (the image as
// placed, cut to the margins) and anchors its pattern on the image's centre, so the
// pattern moves and turns with the image.

import type { Item, Rect } from "./types";
import type { Layer } from "./settings";
import type { Tone } from "./tone";
import { simplify } from "./simplify";
import { outline } from "./outline";
import { stipple, tsp } from "./stipple";

const RAD = Math.PI / 180;

const corners = (b: Rect) => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];

/** Parallel lines `spacing` apart at angle `deg` through the image centre (+ offset), each cut to the bounds' extent. */
function rows(t: Tone, spacing: number, deg: number, offset = 0) {
  const b = t.bounds!;
  const ax = t.place.cx, ay = t.place.cy;
  const dx = Math.cos(deg * RAD), dy = Math.sin(deg * RAD), nx = -dy, ny = dx;
  let nMin = Infinity, nMax = -Infinity, tMin = Infinity, tMax = -Infinity;
  for (const [x, y] of corners(b)) {
    const n = (x - ax) * nx + (y - ay) * ny, d = (x - ax) * dx + (y - ay) * dy;
    nMin = Math.min(nMin, n); nMax = Math.max(nMax, n);
    tMin = Math.min(tMin, d); tMax = Math.max(tMax, d);
  }
  const out: { x0: number; y0: number; dx: number; dy: number; nx: number; ny: number; len: number }[] = [];
  for (let k = Math.ceil((nMin - offset) / spacing); k * spacing + offset <= nMax; k++) {
    const o = k * spacing + offset;
    out.push({ x0: ax + nx * o + dx * tMin, y0: ay + ny * o + dy * tMin, dx, dy, nx, ny, len: tMax - tMin });
  }
  return out;
}

/** Classic halftone: a grid of dots at the screen angle whose area follows the darkness. */
export function halftone(t: Tone, s: Layer): Item[] {
  const pen = s.pen.width;
  const p = s.halftone;
  const cell = Math.max(p.cell, pen);
  const step = Math.max(0.05, pen * p.overlap);
  const items: Item[] = [];
  const ax = t.place.cx, ay = t.place.cy;
  const c = Math.cos(p.angle * RAD), sn = Math.sin(p.angle * RAD);
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (const [x, y] of corners(t.bounds!)) {
    const u = ((x - ax) * c + (y - ay) * sn) / cell, v = (-(x - ax) * sn + (y - ay) * c) / cell;
    i0 = Math.min(i0, u); i1 = Math.max(i1, u); j0 = Math.min(j0, v); j1 = Math.max(j1, v);
  }
  for (let j = Math.floor(j0); j <= Math.ceil(j1); j++) {
    for (let i = Math.floor(i0); i <= Math.ceil(i1); i++) {
      const u = i * cell, v = j * cell;
      const x = ax + u * c - v * sn, y = ay + u * sn + v * c;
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
export function hatch(t: Tone, s: Layer): Item[] {
  const p = s.hatch;
  const layers = Math.max(1, Math.min(4, Math.round(p.layers)));
  const spacing = Math.max(p.spacing, s.pen.width * 0.5);
  const turns = [0, 90, 45, 135];
  const items: Item[] = [];
  const st = Math.min(0.25, spacing / 2);
  for (let li = 0; li < layers; li++) {
    const thr = (li + 1) / (layers + 1);
    for (const r of rows(t, spacing, p.angle + turns[li], (li % 2) * spacing * 0.5)) {
      let start = -1;
      const steps = Math.ceil(r.len / st);
      for (let k = 0; k <= steps + 1; k++) {
        const a = Math.min(k * st, r.len);
        const x = r.x0 + r.dx * a, y = r.y0 + r.dy * a;
        const on = k <= steps && t.inside(x, y) && t.avg(x, y, spacing / 2) > thr;
        if (on && start < 0) start = a;
        if (!on && start >= 0) {
          const e = Math.min(r.len, (k - 1) * st);
          if (e - start >= p.minLen) items.push({ kind: "line", pts: [r.x0 + r.dx * start, r.y0 + r.dy * start, r.x0 + r.dx * e, r.y0 + r.dy * e] });
          start = -1;
        }
      }
    }
  }
  return items;
}

type Guide = { x: number; y: number; nx: number; ny: number };

/** Squiggle: guide paths (lines, a spiral or circles) that wave harder and faster where the image is darker. */
export function squiggle(t: Tone, s: Layer): Item[] {
  const p = s.squiggle;
  const spacing = Math.max(p.spacing, s.pen.width);
  const amp = Math.max(0, spacing / 2 - s.pen.width / 2) * 0.95;
  // Wavelengths in black and in white, as given (white may even be the shorter one).
  // The frequency (1 / wavelength) is what blends with the tone, so dark greys stay close
  // to the black setting; blending the wavelengths let the white setting pull them along.
  const fBlack = 1 / Math.max(0.2, p.minWave), fWhite = 1 / Math.max(0.2, p.maxWave);
  const st = Math.min(0.2, 1 / Math.max(fBlack, fWhite) / 10);
  const items: Item[] = [];
  const b = t.bounds!;
  const ax = t.place.cx, ay = t.place.cy;

  const run = (guide: Iterable<Guide>) => {
    let cur: number[] | null = null;
    let phase = 0;
    const flush = () => {
      if (cur && cur.length >= 4) items.push({ kind: "line", pts: simplify(cur, 0.03) });
      cur = null;
    };
    for (const g of guide) {
      const inside = t.inside(g.x, g.y);
      const d = inside ? t.avg(g.x, g.y, spacing / 2) : 0;
      if (!inside || (p.liftInWhite && d < 0.03)) { flush(); continue; }
      phase += 2 * Math.PI * st * (fWhite + (fBlack - fWhite) * d);
      const off = amp * d * Math.sin(phase);
      (cur ??= []).push(g.x + g.nx * off, g.y + g.ny * off);
    }
    flush();
  };

  const g: Guide = { x: 0, y: 0, nx: 0, ny: 0 };
  const far = Math.max(...corners(b).map(([x, y]) => Math.hypot(x - ax, y - ay)));
  const near = Math.hypot(Math.max(b.x0 - ax, 0, ax - b.x1), Math.max(b.y0 - ay, 0, ay - b.y1));

  if (p.path === "spiral") {
    const k = spacing / (2 * Math.PI); // r = k * theta
    run((function* () {
      for (let th = 0; k * th <= far + spacing; ) {
        const r = k * th, c = Math.cos(th), sn = Math.sin(th);
        g.x = ax + r * c; g.y = ay + r * sn; g.nx = c; g.ny = sn;
        yield g;
        th += st / Math.hypot(r, k);
      }
    })());
  } else if (p.path === "circles") {
    for (let R = spacing; R <= far + spacing; R += spacing) {
      if (R < near - spacing) continue;
      const n = Math.ceil((2 * Math.PI * R) / st);
      run((function* () {
        for (let i = 0; i <= n; i++) {
          const a = (i / n) * 2 * Math.PI, c = Math.cos(a), sn = Math.sin(a);
          g.x = ax + R * c; g.y = ay + R * sn; g.nx = c; g.ny = sn;
          yield g;
        }
      })());
    }
  } else {
    for (const r of rows(t, spacing, p.angle)) {
      run((function* () {
        const steps = Math.ceil(r.len / st);
        for (let k = 0; k <= steps; k++) {
          const a = Math.min(k * st, r.len);
          g.x = r.x0 + r.dx * a; g.y = r.y0 + r.dy * a; g.nx = r.nx; g.ny = r.ny;
          yield g;
        }
      })());
    }
  }
  return items;
}

export function generate(t: Tone, s: Layer): Item[] {
  if (!t.bounds) return [];
  switch (s.style) {
    case "hatch":
      return hatch(t, s);
    case "squiggle":
      return squiggle(t, s);
    case "outline":
      return outline(t, s);
    case "stipple":
      return stipple(t, s);
    case "tsp":
      return tsp(t, s);
    default:
      return halftone(t, s);
  }
}
