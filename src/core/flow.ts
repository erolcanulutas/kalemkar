// Two line styles that follow the picture rather than a fixed grid.
//
// flow:   evenly spaced streamlines (Jobard & Lefer 1997) along the image's contours
//         (across the tone gradient), closer together where darker.
// ridges: rows lifted by the darkness under them, each hiding what lies behind it
//         (a horizon is kept per position), so the picture reads as a ridged landscape.

import type { Item } from "./types";
import type { Layer } from "./settings";
import type { Tone } from "./tone";
import { finish, sampleGrid, type Grid } from "./outline";

const RAD = Math.PI / 180;

/** Bilinear value of the grid at x, y (clamped to its edge). */
function sample(g: Grid, x: number, y: number): number {
  const fx = Math.min(g.nx - 1.001, Math.max(0, (x - g.x0) / g.res));
  const fy = Math.min(g.ny - 1.001, Math.max(0, (y - g.y0) / g.res));
  const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, o = j * g.nx + i;
  return (g.v[o] * (1 - u) + g.v[o + 1] * u) * (1 - v) + (g.v[o + g.nx] * (1 - u) + g.v[o + g.nx + 1] * u) * v;
}

/** Points already drawn, bucketed for "anything closer than r?" queries. */
class Occupancy {
  private cells = new Map<number, number[]>();
  constructor(private cs: number) {}
  private key(i: number, j: number) { return i * 1_000_003 + j; }
  add(x: number, y: number) {
    const k = this.key(Math.floor(x / this.cs), Math.floor(y / this.cs));
    const c = this.cells.get(k);
    if (c) c.push(x, y);
    else this.cells.set(k, [x, y]);
  }
  near(x: number, y: number, r: number): boolean {
    const R = Math.ceil(r / this.cs), ci = Math.floor(x / this.cs), cj = Math.floor(y / this.cs), r2 = r * r;
    for (let j = cj - R; j <= cj + R; j++)
      for (let i = ci - R; i <= ci + R; i++) {
        const c = this.cells.get(this.key(i, j));
        if (!c) continue;
        for (let q = 0; q < c.length; q += 2) if ((c[q] - x) ** 2 + (c[q + 1] - y) ** 2 < r2) return true;
      }
    return false;
  }
}

export function flow(t: Tone, l: Layer): Item[] {
  const f = l.flow;
  const minS = Math.max(l.pen.width, f.minSpace), maxS = Math.max(minS, f.maxSpace);
  const g = sampleGrid(t, Math.max(0.25, minS / 2), Math.max(0.1, f.smooth));
  const white = Math.max(0, f.white) / 100;
  const h = Math.max(0.15, minS * 0.35); // step along a line
  const bx = Math.cos(f.angle * RAD), by = Math.sin(f.angle * RAD);
  const follow = Math.min(1, Math.max(0, f.follow));
  const ref = 0.008; // a "clear" contour: darkness change per mm (0.8 % per mm)
  const dsep = (d: number) => maxS - (maxS - minS) * d;

  /** Direction at x, y, kept on the side of (px, py) so the line does not turn back. */
  const dir = (x: number, y: number, px: number, py: number): [number, number] => {
    const e = g.res;
    const gx = (sample(g, x + e, y) - sample(g, x - e, y)) / (2 * e);
    const gy = (sample(g, x, y + e) - sample(g, x, y - e)) / (2 * e);
    const m = Math.hypot(gx, gy);
    let tx = -gy / (m || 1), ty = gx / (m || 1);
    if (tx * px + ty * py < 0) { tx = -tx; ty = -ty; }
    let ux = bx, uy = by;
    if (ux * px + uy * py < 0) { ux = -ux; uy = -uy; }
    const w = m > 0 ? follow * Math.min(1, m / ref) : 0;
    const dx = w * tx + (1 - w) * ux, dy = w * ty + (1 - w) * uy, n = Math.hypot(dx, dy) || 1;
    return [dx / n, dy / n];
  };

  const occ = new Occupancy(minS);
  const lines: number[][] = [];
  const dark = (x: number, y: number) => (t.inside(x, y) ? sample(g, x, y) : -1);
  const usable = (d: number) => d > white;
  const tone = (d: number) => Math.min(1, (d - white) / (1 - white));
  const maxSteps = 20000;

  const lag = Math.ceil((2 * maxS) / h); // a line's own points count once it has moved this many steps on
  /** One half of a streamline from (x, y) heading roughly (px, py); `other` = the other half. */
  const trace = (x: number, y: number, px: number, py: number, other: Occupancy | null): number[] => {
    const out: number[] = [];
    const own = new Occupancy(minS);
    const pend: number[] = [];
    for (let s = 0; s < maxSteps; s++) {
      // midpoint step (RK2)
      const [d1x, d1y] = dir(x, y, px, py);
      const [d2x, d2y] = dir(x + (d1x * h) / 2, y + (d1y * h) / 2, d1x, d1y);
      const nx = x + d2x * h, ny = y + d2y * h;
      const d = dark(nx, ny);
      if (!usable(d)) break;
      const test = dsep(tone(d)) * 0.5;
      if (occ.near(nx, ny, test) || own.near(nx, ny, test) || other?.near(nx, ny, test)) break;
      out.push(nx, ny);
      pend.push(nx, ny);
      if (pend.length > 2 * lag) own.add(pend.shift()!, pend.shift()!);
      px = d2x; py = d2y; x = nx; y = ny;
    }
    return out;
  };

  // Seeds: a jittered grid at the finest spacing, in a fixed shuffled order.
  const b = t.bounds!;
  const seeds: number[] = [];
  let r = 7;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = b.y0 + minS / 2; y < b.y1; y += minS) for (let x = b.x0 + minS / 2; x < b.x1; x += minS) seeds.push(x + (rnd() - 0.5) * minS, y + (rnd() - 0.5) * minS);
  const idx = Array.from({ length: seeds.length / 2 }, (_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  // Lines from the darkest seeds first, so dark areas get their dense lines before light ones crowd them.
  const dk = idx.map((i) => dark(seeds[2 * i], seeds[2 * i + 1]));
  const order = idx.map((_, k) => k).sort((a, c) => dk[c] - dk[a]);

  for (const k of order) {
    const i = idx[k], x = seeds[2 * i], y = seeds[2 * i + 1], d = dk[k];
    if (!usable(d) || occ.near(x, y, dsep(tone(d)))) continue;
    const fwd = trace(x, y, bx, by, null);
    const half = new Occupancy(minS); // the forward half, without its start near the seed
    for (let q = 2 * lag; q < fwd.length; q += 2) half.add(fwd[q], fwd[q + 1]);
    const back = trace(x, y, -bx, -by, half);
    const pts: number[] = [];
    for (let q = back.length - 2; q >= 0; q -= 2) pts.push(back[q], back[q + 1]);
    pts.push(x, y, ...fwd);
    if ((pts.length / 2 - 1) * h < f.minLen) continue;
    for (let q = 0; q < pts.length; q += 2) occ.add(pts[q], pts[q + 1]);
    lines.push(pts);
  }
  const out: Item[] = [];
  finish(t, lines, f.minLen, 0.02, out);
  return out;
}

export function ridges(t: Tone, l: Layer): Item[] {
  const p = l.ridges;
  const sp = Math.max(l.pen.width, p.spacing);
  const a = p.angle * RAD, dx = Math.cos(a), dy = Math.sin(a), nx = -dy, ny = dx;
  const b = t.bounds!;
  const ax = t.place.cx, ay = t.place.cy;
  // the extent of the bounds along the row (s) and across it (o)
  let s0 = Infinity, s1 = -Infinity, o0 = Infinity, o1 = -Infinity;
  for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]]) {
    const s = (x - ax) * dx + (y - ay) * dy, o = (x - ax) * nx + (y - ay) * ny;
    s0 = Math.min(s0, s); s1 = Math.max(s1, s); o0 = Math.min(o0, o); o1 = Math.max(o1, o);
  }
  const step = Math.max(0.15, Math.min(0.5, sp / 4));
  const n = Math.max(2, Math.ceil((s1 - s0) / step) + 1);
  const horizon = new Float64Array(n).fill(-Infinity);
  const r = Math.max(sp / 2, p.smooth);
  const lines: number[][] = [];
  // front row first: the lowest across the row direction (the bottom, at angle 0)
  for (let k = Math.floor(o0 / sp); k * sp <= o1; k++) {
    const o = k * sp;
    let cur: number[] = [];
    const flush = () => { if (cur.length >= 4) lines.push(cur); cur = []; };
    let prev: { vis: boolean; x: number; y: number; h: number; hz: number } | null = null;
    for (let i = 0; i < n; i++) {
      const s = s0 + i * step;
      const x0 = ax + dx * s + nx * o, y0 = ay + dy * s + ny * o;
      if (!t.inside(x0, y0)) { flush(); prev = null; continue; }
      const lift = p.height * t.avg(x0, y0, r);
      const hgt = o + lift, x = x0 + nx * lift, y = y0 + ny * lift;
      const hz = horizon[i];
      const vis = hgt > hz + 1e-6;
      if (prev && vis !== prev.vis && isFinite(hz) && isFinite(prev.hz)) {
        // cut where the row crosses the horizon, for a clean edge
        const u = (prev.h - prev.hz) / (prev.h - prev.hz - (hgt - hz));
        const cx = prev.x + (x - prev.x) * u, cy = prev.y + (y - prev.y) * u;
        if (prev.vis) { cur.push(cx, cy); flush(); }
        else cur.push(cx, cy);
      } else if (!vis && prev?.vis) flush();
      if (vis) { cur.push(x, y); horizon[i] = hgt; }
      prev = { vis, x, y, h: hgt, hz };
    }
    flush();
  }
  const out: Item[] = [];
  // the lifted line may rise past the image's top edge: keep it inside the margins only
  const c = t.clip;
  finish({ inside: (x, y) => x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1 }, lines, p.minLen, 0.02, out);
  return out;
}
