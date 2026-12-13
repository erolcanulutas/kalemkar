// Drawing order: greedy nearest neighbour on the items' ends, so the pen travels
// as little as possible with the pen up. Items may be drawn backwards.

import type { Item } from "./types";

export function ends(it: Item): [number, number, number, number] {
  if (it.kind === "line") {
    const p = it.pts, k = p.length;
    return [p[0], p[1], p[k - 2], p[k - 1]];
  }
  return [it.cx + it.r[0], it.cy, it.cx + it.r[it.r.length - 1], it.cy];
}

function reversed(it: Item): Item {
  if (it.kind === "rings") return { ...it, r: it.r.slice().reverse() };
  const p = it.pts, q: number[] = [];
  for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]);
  return { kind: "line", pts: q };
}

export function order(items: Item[], startX = 0, startY = 0): Item[] {
  const n = items.length;
  if (n < 2) return items;
  const E = items.map(ends);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of E) {
    minX = Math.min(minX, e[0], e[2]); maxX = Math.max(maxX, e[0], e[2]);
    minY = Math.min(minY, e[1], e[3]); maxY = Math.max(maxY, e[1], e[3]);
  }
  const area = Math.max(1, (maxX - minX) * (maxY - minY));
  const cs = Math.max(0.5, Math.sqrt(area / n) * 1.5);
  const gw = Math.max(1, Math.ceil((maxX - minX) / cs) + 1), gh = Math.max(1, Math.ceil((maxY - minY) / cs) + 1);
  const grid: number[][] = Array.from({ length: gw * gh }, () => []);
  const cell = (x: number, y: number) => [Math.min(gw - 1, Math.max(0, Math.floor((x - minX) / cs))), Math.min(gh - 1, Math.max(0, Math.floor((y - minY) / cs)))];
  E.forEach((e, i) => {
    const [ax, ay] = cell(e[0], e[1]);
    grid[ay * gw + ax].push(i * 2);
    const [bx, by] = cell(e[2], e[3]);
    grid[by * gw + bx].push(i * 2 + 1);
  });
  const used = new Uint8Array(n);
  const out: Item[] = [];
  let px = startX, py = startY;
  for (let step = 0; step < n; step++) {
    const [gx, gy] = cell(px, py);
    let best = -1, bd = Infinity;
    const maxK = Math.max(gw, gh);
    for (let k = 0; k <= maxK; k++) {
      for (let dy = -k; dy <= k; dy++) {
        const y = gy + dy;
        if (y < 0 || y >= gh) continue;
        const edge = dy === -k || dy === k;
        for (let dx = -k; dx <= k; dx += edge ? 1 : 2 * k || 1) {
          const x = gx + dx;
          if (x < 0 || x >= gw) continue;
          const b = grid[y * gw + x];
          for (let j = b.length - 1; j >= 0; j--) {
            const id = b[j];
            if (used[id >> 1]) { b[j] = b[b.length - 1]; b.pop(); continue; }
            const e = E[id >> 1], o = (id & 1) * 2;
            const d = (e[o] - px) ** 2 + (e[o + 1] - py) ** 2;
            if (d < bd) { bd = d; best = id; }
          }
        }
      }
      if (best >= 0 && Math.sqrt(bd) <= k * cs) break;
    }
    const i = best >> 1;
    used[i] = 1;
    const it = best & 1 ? reversed(items[i]) : items[i];
    out.push(it);
    const e = ends(it);
    px = e[2]; py = e[3];
  }
  return out;
}
