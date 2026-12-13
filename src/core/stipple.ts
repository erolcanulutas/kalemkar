// Stippling and TSP art.
//
// Stippling: weighted Voronoi stippling (Secord 2002). Dots are scattered by darkness,
// then each moves to the darkness-weighted centroid of its own region (Lloyd), a dozen
// times, which spaces them evenly while keeping the tone. Seeded, so the same settings
// always give the same dots.
//
// TSP art: the same dots joined into one line, nearest neighbour first, then untangled
// with 2-opt (neighbour lists, within a time budget). The pen goes down once.

import type { Item } from "./types";
import type { Layer } from "./settings";
import type { Tone } from "./tone";
import { disc } from "./disc";

const MAX_CELLS = 400_000;

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Evenly spaced dots, denser where darker. Flat x,y. */
export function stippleDots(t: Tone, count: number, iters: number, white: number): Float64Array {
  const b = t.bounds!;
  const W = b.x1 - b.x0, H = b.y1 - b.y0;
  const res = Math.max(0.1, Math.sqrt((W * H) / MAX_CELLS));
  const nx = Math.max(1, Math.ceil(W / res)), ny = Math.max(1, Math.ceil(H / res));
  const rho = new Float32Array(nx * ny);
  const cut = Math.max(0, white) / 100;
  let total = 0;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = b.x0 + (i + 0.5) * res, y = b.y0 + (j + 0.5) * res;
      let d = t.inside(x, y) ? t.avg(x, y, res / 2) : 0;
      d = d <= cut ? 0 : (d - cut) / (1 - cut); // pure paper stays empty
      rho[j * nx + i] = d;
      total += d;
    }
  const n = Math.max(1, Math.round(count));
  const P = new Float64Array(n * 2);
  if (total <= 0) return new Float64Array(0);
  // Scatter by darkness: walk the cumulative sum at sorted random positions.
  const rand = rng(1);
  const picks = Array.from({ length: n }, () => rand() * total).sort((a, c) => a - c);
  let acc = 0, k = 0;
  for (let c = 0; c < rho.length && k < n; c++) {
    acc += rho[c];
    while (k < n && picks[k] <= acc) {
      const i = c % nx, j = (c - i) / nx;
      P[2 * k] = b.x0 + (i + rand()) * res;
      P[2 * k + 1] = b.y0 + (j + rand()) * res;
      k++;
    }
  }
  for (; k < n; k++) { P[2 * k] = b.x0 + rand() * W; P[2 * k + 1] = b.y0 + rand() * H; }

  // Lloyd: each cell goes to its nearest dot; dots move to their weighted centroids.
  const sx = new Float64Array(n), sy = new Float64Array(n), sw = new Float64Array(n);
  for (let it = 0; it < iters; it++) {
    const grid = new PointGrid(P, b.x0, b.y0, W, H);
    sx.fill(0); sy.fill(0); sw.fill(0);
    let hint = 0;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const w = rho[j * nx + i];
        if (w <= 0) continue;
        const x = b.x0 + (i + 0.5) * res, y = b.y0 + (j + 0.5) * res;
        const q = grid.nearest(x, y, hint);
        hint = q;
        sx[q] += w * x; sy[q] += w * y; sw[q] += w;
      }
    for (let q = 0; q < n; q++) if (sw[q] > 0) { P[2 * q] = sx[q] / sw[q]; P[2 * q + 1] = sy[q] / sw[q]; }
  }
  // Drop dots that ended on paper (no darkness of their own) or outside.
  const keep: number[] = [];
  for (let q = 0; q < n; q++) if ((iters === 0 || sw[q] > 0) && t.inside(P[2 * q], P[2 * q + 1])) keep.push(P[2 * q], P[2 * q + 1]);
  return Float64Array.from(keep);
}

/** Bucket grid for nearest-point queries. */
class PointGrid {
  private cs: number;
  private gw: number;
  private gh: number;
  private start: Int32Array;
  private ids: Int32Array;
  constructor(private P: Float64Array, private x0: number, private y0: number, W: number, H: number) {
    const n = P.length / 2;
    this.cs = Math.max(1e-3, Math.sqrt((W * H) / Math.max(1, n)) * 1.2);
    this.gw = Math.max(1, Math.ceil(W / this.cs) + 1);
    this.gh = Math.max(1, Math.ceil(H / this.cs) + 1);
    const cnt = new Int32Array(this.gw * this.gh + 1);
    const cellOf = new Int32Array(n);
    for (let q = 0; q < n; q++) {
      const c = this.cell(P[2 * q], P[2 * q + 1]);
      cellOf[q] = c;
      cnt[c + 1]++;
    }
    for (let c = 0; c < this.gw * this.gh; c++) cnt[c + 1] += cnt[c];
    this.start = cnt.slice();
    this.ids = new Int32Array(n);
    const fill = cnt.slice();
    for (let q = 0; q < n; q++) this.ids[fill[cellOf[q]]++] = q;
  }
  private cell(x: number, y: number) {
    const i = Math.min(this.gw - 1, Math.max(0, Math.floor((x - this.x0) / this.cs)));
    const j = Math.min(this.gh - 1, Math.max(0, Math.floor((y - this.y0) / this.cs)));
    return j * this.gw + i;
  }
  /** Nearest point to x,y; `hint` (a likely answer) bounds the search early. */
  nearest(x: number, y: number, hint: number): number {
    const P = this.P;
    let best = hint, bd = (P[2 * hint] - x) ** 2 + (P[2 * hint + 1] - y) ** 2;
    const gi = Math.min(this.gw - 1, Math.max(0, Math.floor((x - this.x0) / this.cs)));
    const gj = Math.min(this.gh - 1, Math.max(0, Math.floor((y - this.y0) / this.cs)));
    const maxK = Math.max(this.gw, this.gh);
    for (let k = 0; k <= maxK; k++) {
      // Every cell on ring k is at least (k - 1) cells away.
      if (k > 1 && ((k - 1) * this.cs) ** 2 > bd) break;
      for (let dj = -k; dj <= k; dj++) {
        const j = gj + dj;
        if (j < 0 || j >= this.gh) continue;
        const edge = dj === -k || dj === k;
        for (let di = -k; di <= k; di += edge ? 1 : 2 * k || 1) {
          const i = gi + di;
          if (i < 0 || i >= this.gw) continue;
          const c = j * this.gw + i;
          for (let a = this.start[c]; a < this.start[c + 1]; a++) {
            const q = this.ids[a];
            const d = (P[2 * q] - x) ** 2 + (P[2 * q + 1] - y) ** 2;
            if (d < bd) { bd = d; best = q; }
          }
        }
      }
    }
    return best;
  }
  /** Up to k nearest other points of point q. */
  knn(q: number, k: number): number[] {
    const P = this.P, x = P[2 * q], y = P[2 * q + 1];
    const gi = Math.min(this.gw - 1, Math.max(0, Math.floor((x - this.x0) / this.cs)));
    const gj = Math.min(this.gh - 1, Math.max(0, Math.floor((y - this.y0) / this.cs)));
    const found: [number, number][] = [];
    const maxK = Math.max(this.gw, this.gh);
    for (let r = 0; r <= maxK; r++) {
      if (found.length >= k && ((r - 1) * this.cs) ** 2 > found[k - 1][0]) break;
      for (let dj = -r; dj <= r; dj++) {
        const j = gj + dj;
        if (j < 0 || j >= this.gh) continue;
        const edge = dj === -r || dj === r;
        for (let di = -r; di <= r; di += edge ? 1 : 2 * r || 1) {
          const i = gi + di;
          if (i < 0 || i >= this.gw) continue;
          const c = j * this.gw + i;
          for (let a = this.start[c]; a < this.start[c + 1]; a++) {
            const o = this.ids[a];
            if (o !== q) found.push([(P[2 * o] - x) ** 2 + (P[2 * o + 1] - y) ** 2, o]);
          }
        }
      }
      found.sort((a, b) => a[0] - b[0]);
      if (found.length > k) found.length = k;
    }
    return found.map((f) => f[1]);
  }
}

export function stipple(t: Tone, l: Layer): Item[] {
  const P = stippleDots(t, l.stipple.dots, Math.max(0, Math.round(l.stipple.iters)), l.stipple.white);
  const items: Item[] = [];
  const pen = l.pen.width;
  if (l.stipple.size !== "tone") {
    for (let q = 0; q < P.length; q += 2) items.push({ kind: "line", pts: [P[q], P[q + 1]] });
    return items;
  }
  // Dot size by darkness too: from the pen's own dot in light areas to maxDot in black.
  const b = t.bounds!;
  const spacing = Math.sqrt(((b.x1 - b.x0) * (b.y1 - b.y0)) / Math.max(1, l.stipple.dots));
  const big = Math.max(pen, l.stipple.maxDot);
  for (let q = 0; q < P.length; q += 2) {
    const d = t.avg(P[q], P[q + 1], spacing / 2);
    items.push(disc(P[q], P[q + 1], (pen + (big - pen) * d) / 2, pen, pen * 0.8));
  }
  return items;
}

/** One line through every dot: nearest-neighbour tour, then 2-opt for `budget` seconds. */
export function tourPath(P: Float64Array, budget: number): number[] {
  const n = P.length / 2;
  if (n < 2) return Array.from(P);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let q = 0; q < n; q++) {
    x0 = Math.min(x0, P[2 * q]); x1 = Math.max(x1, P[2 * q]);
    y0 = Math.min(y0, P[2 * q + 1]); y1 = Math.max(y1, P[2 * q + 1]);
  }
  const grid = new PointGrid(P, x0, y0, Math.max(1e-3, x1 - x0), Math.max(1e-3, y1 - y0));
  const K = 8;
  const nb = Array.from({ length: n }, (_, q) => grid.knn(q, K));
  const dist = (a: number, b: number) => Math.hypot(P[2 * a] - P[2 * b], P[2 * a + 1] - P[2 * b + 1]);

  // Nearest-neighbour tour, using the neighbour lists and a fallback scan.
  const tour = new Int32Array(n), pos = new Int32Array(n), used = new Uint8Array(n);
  let cur = 0;
  used[0] = 1;
  for (let i = 1; i < n; i++) {
    let next = -1, bd = Infinity;
    for (const o of nb[cur]) if (!used[o]) { const d = dist(cur, o); if (d < bd) { bd = d; next = o; } }
    if (next < 0) {
      // all neighbours used: nearest unused by a wider search
      for (let o = 0; o < n; o++) if (!used[o]) { const d = dist(cur, o); if (d < bd) { bd = d; next = o; } }
    }
    tour[i] = next;
    used[next] = 1;
    cur = next;
  }
  for (let i = 0; i < n; i++) pos[tour[i]] = i;

  // 2-opt on the closed tour with neighbour lists and a queue of cities to look at.
  const succ = (a: number) => tour[(pos[a] + 1) % n];
  const pred = (a: number) => tour[(pos[a] - 1 + n) % n];
  const reverse = (i: number, j: number) => {
    // reverse tour[i..j] (cyclic), or the complement if that is shorter: same cycle
    let len = ((j - i + n) % n) + 1;
    if (2 * len > n) { const ni = (j + 1) % n, nj = (i - 1 + n) % n; i = ni; j = nj; len = n - len; }
    for (let s = 0; s < Math.floor(len / 2); s++) {
      const a = (i + s) % n, b = (j - s + n) % n;
      const ca = tour[a], cb = tour[b];
      tour[a] = cb; pos[cb] = a;
      tour[b] = ca; pos[ca] = b;
    }
  };
  const queue: number[] = Array.from({ length: n }, (_, i) => n - 1 - i);
  const inQ = new Uint8Array(n).fill(1);
  const push = (c: number) => { if (!inQ[c]) { inQ[c] = 1; queue.push(c); } };
  const deadline = performance.now() + budget * 1000;
  let steps = 0;
  while (queue.length) {
    if ((++steps & 255) === 0 && performance.now() > deadline) break;
    const a = queue.pop()!;
    inQ[a] = 0;
    let improved = false;
    // edge (a, succ a)
    {
      const b = succ(a), dab = dist(a, b);
      for (const c of nb[a]) {
        const dac = dist(a, c);
        if (dac >= dab) break;
        const d = succ(c);
        if (c === b || d === a) continue;
        if (dac + dist(b, d) < dab + dist(c, d) - 1e-9) {
          reverse(pos[b], pos[c]);
          push(a); push(b); push(c); push(d);
          improved = true;
          break;
        }
      }
    }
    if (improved) continue;
    // edge (pred a, a)
    {
      const p = pred(a), dpa = dist(p, a);
      for (const c of nb[a]) {
        const dac = dist(a, c);
        if (dac >= dpa) break;
        const q = pred(c);
        if (c === p || q === a) continue;
        if (dac + dist(p, q) < dpa + dist(q, c) - 1e-9) {
          reverse(pos[c], pos[p]);
          push(a); push(p); push(c); push(q);
          break;
        }
      }
    }
  }
  // Open the cycle at its longest edge.
  let cutAt = 0, longest = -1;
  for (let i = 0; i < n; i++) {
    const d = dist(tour[i], tour[(i + 1) % n]);
    if (d > longest) { longest = d; cutAt = i; }
  }
  const out: number[] = [];
  for (let s = 1; s <= n; s++) {
    const c = tour[(cutAt + s) % n];
    out.push(P[2 * c], P[2 * c + 1]);
  }
  return out;
}

export function tsp(t: Tone, l: Layer): Item[] {
  const P = stippleDots(t, l.tsp.dots, Math.max(0, Math.round(l.tsp.iters)), l.stipple.white);
  if (P.length < 4) return [];
  const path = tourPath(P, Math.max(0, l.tsp.improve));
  // Lift the pen over long jumps (across white, between separate parts).
  const items: Item[] = [];
  const jump = l.tsp.maxJump > 0 ? l.tsp.maxJump : Infinity;
  let cur: number[] = [path[0], path[1]];
  for (let i = 2; i < path.length; i += 2) {
    if (Math.hypot(path[i] - path[i - 2], path[i + 1] - path[i - 1]) > jump) {
      items.push({ kind: "line", pts: cur });
      cur = [];
    }
    cur.push(path[i], path[i + 1]);
  }
  items.push({ kind: "line", pts: cur });
  return items;
}
