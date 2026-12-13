// Truchet tiles and circle packing: patterns whose pieces carry the tone.
//
// truchet: a grid of square tiles, each with quarter arcs round two opposite corners,
//          turned at random (seeded). Darker tiles get more concentric arcs, and the arcs
//          meet their neighbours' at the tile edges, so they form long winding bands.
// circles: circles packed without touching, small and close where dark, big where light.

import type { Item } from "./types";
import type { Layer } from "./settings";
import type { Tone } from "./tone";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Quarter arc round (cx, cy), radius r, from angle a0 over 90°, as a polyline cut to the image. */
function arc(t: Tone, cx: number, cy: number, r: number, a0: number, out: Item[]) {
  const n = Math.max(4, Math.ceil(r * 1.2));
  let cur: number[] = [];
  const flush = () => { if (cur.length >= 4) out.push({ kind: "line", pts: cur }); cur = []; };
  for (let i = 0; i <= n; i++) {
    const a = a0 + (i / n) * (Math.PI / 2), x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    if (t.inside(x, y)) cur.push(x, y);
    else flush();
  }
  flush();
}

export function truchet(t: Tone, l: Layer): Item[] {
  const p = l.truchet;
  const cell = Math.max(l.pen.width * 2, p.cell);
  const maxN = Math.max(1, Math.floor(Math.min(p.lines, cell / 2 / Math.max(l.pen.width, 0.05))));
  const b = t.bounds!;
  const rnd = rng(p.seed);
  const out: Item[] = [];
  // the grid is anchored on the image centre, so it moves with the image
  const ax = t.place.cx, ay = t.place.cy;
  const i0 = Math.floor((b.x0 - ax) / cell), i1 = Math.ceil((b.x1 - ax) / cell);
  const j0 = Math.floor((b.y0 - ay) / cell), j1 = Math.ceil((b.y1 - ay) / cell);
  for (let j = j0; j < j1; j++)
    for (let i = i0; i < i1; i++) {
      const flip = rnd() < 0.5; // draw a random number for every tile, so the pattern stays put as the tone changes
      const x = ax + i * cell, y = ay + j * cell;
      const d = t.avg(x + cell / 2, y + cell / 2, cell / 2);
      const n = Math.round(d * maxN);
      if (n <= 0 || d * 100 < p.white) continue;
      // n arcs per corner, spread evenly round the tile's mid radius (cell / 2)
      const gap = cell / (2 * maxN);
      for (let k = 0; k < n; k++) {
        const r = cell / 2 + (k - (n - 1) / 2) * gap;
        if (r <= 0 || r >= cell) continue;
        if (flip) {
          arc(t, x, y, r, 0, out); // bottom-left corner
          arc(t, x + cell, y + cell, r, Math.PI, out); // top-right corner
        } else {
          arc(t, x + cell, y, r, Math.PI / 2, out); // bottom-right corner
          arc(t, x, y + cell, r, -Math.PI / 2, out); // top-left corner
        }
      }
    }
  return out;
}

export function circles(t: Tone, l: Layer): Item[] {
  const p = l.circles;
  const minR = Math.max(l.pen.width, p.minR), maxR = Math.max(minR, p.maxR), gap = Math.max(0, p.gap) + l.pen.width;
  const b = t.bounds!;
  const W = b.x1 - b.x0, H = b.y1 - b.y0;
  const cs = maxR * 2 + gap;
  const gw = Math.ceil(W / cs) + 1, gh = Math.ceil(H / cs) + 1;
  const grid: number[][] = Array.from({ length: gw * gh }, () => []);
  const placed: number[] = []; // x, y, r
  const rnd = rng(p.seed);
  const fits = (x: number, y: number, r: number) => {
    const gi = Math.floor((x - b.x0) / cs), gj = Math.floor((y - b.y0) / cs);
    for (let j = Math.max(0, gj - 1); j <= Math.min(gh - 1, gj + 1); j++)
      for (let i = Math.max(0, gi - 1); i <= Math.min(gw - 1, gi + 1); i++)
        for (const q of grid[j * gw + i]) {
          const dx = placed[q] - x, dy = placed[q + 1] - y, rr = placed[q + 2] + r + gap;
          if (dx * dx + dy * dy < rr * rr) return false;
        }
    return true;
  };
  // Many random tries; each picks its radius from the tone where it lands.
  const tries = Math.min(2_000_000, Math.ceil((W * H) / (minR * minR)) * 4);
  const white = p.white / 100;
  for (let k = 0; k < tries; k++) {
    const x = b.x0 + rnd() * W, y = b.y0 + rnd() * H;
    if (!t.inside(x, y)) continue;
    const d = t.avg(x, y, minR);
    if (d <= white) continue;
    const r = minR + (maxR - minR) * (1 - (d - white) / (1 - white)) ** p.curve;
    // the whole circle on the image and inside the margins
    if (!t.inside(x - r, y) || !t.inside(x + r, y) || !t.inside(x, y - r) || !t.inside(x, y + r)) continue;
    if (!fits(x, y, r)) continue;
    const q = placed.length;
    placed.push(x, y, r);
    grid[Math.floor((y - b.y0) / cs) * gw + Math.floor((x - b.x0) / cs)].push(q);
  }
  const out: Item[] = [];
  for (let q = 0; q < placed.length; q += 3) out.push({ kind: "rings", cx: placed[q], cy: placed[q + 1], r: [placed[q + 2]] });
  return out;
}
