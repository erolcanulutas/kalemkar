// Outline styles, on a darkness grid sampled in paper mm (so scaling, turning and the
// margins are already applied):
// - levels: iso-tone contour lines (marching squares), like a contour map of the image
// - edges:  zero crossings of a difference of blurs (DoG), kept where the tone changes fast

import type { Item } from "./types";
import type { Layer } from "./settings";
import type { Tone } from "./tone";
import { simplify } from "./simplify";

const MAX_CELLS = 3_000_000;

export interface Grid {
  nx: number;
  ny: number;
  x0: number;
  y0: number;
  res: number;
  v: Float32Array;
}

export function sampleGrid(t: Tone, detail: number, smooth: number): Grid {
  const b = t.bounds!;
  const W = b.x1 - b.x0, H = b.y1 - b.y0;
  const res = Math.max(detail, 0.05, Math.sqrt((W * H) / MAX_CELLS));
  const nx = Math.max(2, Math.ceil(W / res) + 1), ny = Math.max(2, Math.ceil(H / res) + 1);
  const v = new Float32Array(nx * ny);
  // Each grid point takes the mean of its own cell (no aliasing), then a Gaussian blur.
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) v[j * nx + i] = t.avgClamped(b.x0 + i * res, b.y0 + j * res, res / 2);
  blur(v, nx, ny, smooth / res);
  return { nx, ny, x0: b.x0, y0: b.y0, res, v };
}

/** Separable Gaussian blur in place; sigma in grid cells. Edges repeat the border value. */
function blur(v: Float32Array, nx: number, ny: number, sigma: number) {
  if (sigma < 0.3) return;
  const R = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * R + 1);
  let sum = 0;
  for (let i = -R; i <= R; i++) sum += k[i + R] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const line = new Float32Array(Math.max(nx, ny));
  for (let j = 0; j < ny; j++) {
    const o = j * nx;
    for (let i = 0; i < nx; i++) line[i] = v[o + i];
    for (let i = 0; i < nx; i++) {
      let a = 0;
      for (let q = -R; q <= R; q++) a += k[q + R] * line[Math.min(nx - 1, Math.max(0, i + q))];
      v[o + i] = a;
    }
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) line[j] = v[j * nx + i];
    for (let j = 0; j < ny; j++) {
      let a = 0;
      for (let q = -R; q <= R; q++) a += k[q + R] * line[Math.min(ny - 1, Math.max(0, j + q))];
      v[j * nx + i] = a;
    }
  }
}

/** Cut polylines where they leave the image or the margins; drop short ones; simplify. */
export function finish(t: { inside(x: number, y: number): boolean }, lines: number[][], minLen: number, tol: number, out: Item[], keep: (x: number, y: number) => boolean = () => true) {
  for (const q of lines) {
    let cur: number[] = [];
    const flush = () => {
      if (cur.length >= 4) {
        let L = 0;
        for (let i = 2; i < cur.length; i += 2) L += Math.hypot(cur[i] - cur[i - 2], cur[i + 1] - cur[i - 1]);
        if (L >= minLen) out.push({ kind: "line", pts: simplify(cur, tol) });
      }
      cur = [];
    };
    for (let i = 0; i < q.length; i += 2) {
      if (t.inside(q[i], q[i + 1]) && keep(q[i], q[i + 1])) cur.push(q[i], q[i + 1]);
      else flush();
    }
    flush();
  }
}

// Marching squares. Corners a (i,j), b (i+1,j), c (i+1,j+1), d (i,j+1); edges 0 bottom, 1 right, 2 top, 3 left.
const SEGS: number[][][] = [
  [], [[3, 0]], [[0, 1]], [[3, 1]], [[1, 2]], [], [[0, 2]], [[2, 3]],
  [[2, 3]], [[0, 2]], [], [[1, 2]], [[3, 1]], [[0, 1]], [[3, 0]], [],
];

export function contours(g: Grid, T: number): number[][] {
  const { nx, ny, v, res, x0, y0 } = g;
  const pt = new Map<number, [number, number]>();
  const link = new Map<number, number[]>();
  const edgeId = (i: number, j: number, e: number) => {
    // horizontal edge (i,j)-(i+1,j): even ids; vertical edge (i,j)-(i,j+1): odd ids
    switch (e) {
      case 0: return (j * nx + i) * 2;
      case 1: return (j * nx + i + 1) * 2 + 1;
      case 2: return ((j + 1) * nx + i) * 2;
      default: return (j * nx + i) * 2 + 1;
    }
  };
  const point = (id: number) => {
    let p = pt.get(id);
    if (p) return p;
    const k = id >> 1, i = k % nx, j = (k - i) / nx;
    const va = v[k];
    if (id & 1) {
      const vb = v[k + nx];
      const f = (T - va) / (vb - va);
      p = [x0 + i * res, y0 + (j + f) * res];
    } else {
      const vb = v[k + 1];
      const f = (T - va) / (vb - va);
      p = [x0 + (i + f) * res, y0 + j * res];
    }
    pt.set(id, p);
    return p;
  };
  const add = (e1: number, e2: number) => {
    let l = link.get(e1);
    if (!l) link.set(e1, (l = []));
    l.push(e2);
    let m = link.get(e2);
    if (!m) link.set(e2, (m = []));
    m.push(e1);
  };
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = v[j * nx + i], b = v[j * nx + i + 1], c = v[(j + 1) * nx + i + 1], d = v[(j + 1) * nx + i];
      const cs = (a >= T ? 1 : 0) | (b >= T ? 2 : 0) | (c >= T ? 4 : 0) | (d >= T ? 8 : 0);
      if (cs === 0 || cs === 15) continue;
      let segs = SEGS[cs];
      if (cs === 5 || cs === 10) {
        const high = (a + b + c + d) / 4 >= T;
        // 5: a,c high. 10: b,d high.
        segs = (cs === 5) === high ? [[0, 1], [2, 3]] : [[3, 0], [1, 2]];
      }
      for (const [e1, e2] of segs) add(edgeId(i, j, e1), edgeId(i, j, e2));
    }
  }
  // Walk chains: open ones (an end with one link) first, then closed loops.
  const done = new Set<number>();
  const lines: number[][] = [];
  const walk = (start: number) => {
    const q: number[] = [];
    let prev = -1, cur = start;
    for (;;) {
      done.add(cur);
      const p = point(cur);
      q.push(p[0], p[1]);
      const nb = link.get(cur)!;
      const next = nb.find((e) => e !== prev && !done.has(e));
      if (next === undefined) {
        if (nb.includes(start) && cur !== start && q.length > 4) q.push(q[0], q[1]); // close the loop
        break;
      }
      prev = cur;
      cur = next;
    }
    lines.push(q);
  };
  for (const [e, nb] of link) if (nb.length === 1 && !done.has(e)) walk(e);
  for (const e of link.keys()) if (!done.has(e)) walk(e);
  return lines;
}

function levels(t: Tone, s: Layer): Item[] {
  const p = s.outline;
  const g = sampleGrid(t, p.detail, p.smooth);
  const n = Math.max(1, Math.min(20, Math.round(p.levels)));
  const out: Item[] = [];
  for (let k = 1; k <= n; k++) finish(t, contours(g, k / (n + 1)), p.minLen, Math.min(0.05, g.res * 0.25), out);
  return out;
}

function edges(t: Tone, s: Layer): Item[] {
  const p = s.outline;
  const fine = sampleGrid(t, p.detail, p.smooth);
  const { nx, ny, res, x0, y0 } = fine;
  const coarse = sampleGrid(t, p.detail, Math.max(p.smooth, res / 2) * 1.6);
  const dog: Grid = { ...fine, v: new Float32Array(nx * ny) };
  for (let k = 0; k < dog.v.length; k++) dog.v[k] = fine.v[k] - coarse.v[k];
  // Tone change per mm on the fine grid.
  const v = fine.v;
  const grad = (i: number, j: number) => {
    i = Math.min(nx - 2, Math.max(1, i));
    j = Math.min(ny - 2, Math.max(1, j));
    const k = j * nx + i;
    return Math.hypot(v[k + 1] - v[k - 1], v[k + nx] - v[k - nx]) / (2 * res);
  };
  // Keep the steepest `edges` % of the image, and never gentle shading.
  const bins = new Uint32Array(1024);
  const top = 4; // per mm; anything steeper counts as the top bin
  let n = 0;
  for (let j = 1; j < ny - 1; j += 2)
    for (let i = 1; i < nx - 1; i += 2) {
      if (!t.inside(x0 + i * res, y0 + j * res)) continue;
      bins[Math.min(1023, Math.floor((grad(i, j) / top) * 1024))]++;
      n++;
    }
  const want = n * Math.max(0.001, Math.min(1, p.edges / 100));
  let acc = 0, bin = 1023;
  for (; bin > 0; bin--) { acc += bins[bin]; if (acc >= want) break; }
  const thr = Math.max((bin / 1024) * top, 0.05);
  const keep = (x: number, y: number) => grad(Math.round((x - x0) / res), Math.round((y - y0) / res)) >= thr;
  const out: Item[] = [];
  finish(t, contours(dog, 0), p.minLen, Math.min(0.05, res * 0.25), out, keep);
  return out;
}

export function outline(t: Tone, s: Layer): Item[] {
  return s.outline.mode === "edges" ? edges(t, s) : levels(t, s);
}
