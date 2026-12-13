// After ordering: fewer pen lifts, and registration marks.

import type { Item, Rect } from "./types";

/**
 * Joins lines whose end is within `gap` mm of the next one's start into one line,
 * drawing the short link instead of lifting the pen (hatching becomes a zigzag).
 * Single dots and rings stay as they are. Also drops lines drawn twice.
 */
export function joinLines(items: Item[], gap: number): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>();
  // the whole line, either way round: only a true repeat is dropped (mirrored halves that
  // share their ends are not repeats)
  const key = (p: number[]) => {
    const r = (v: number) => Math.round(v * 20); // 0.05 mm
    let f = "", b = "";
    for (let i = 0; i < p.length; i += 2) f += `${r(p[i])},${r(p[i + 1])};`;
    for (let i = p.length - 2; i >= 0; i -= 2) b += `${r(p[i])},${r(p[i + 1])};`;
    return f < b ? f : b;
  };
  let cur: number[] | null = null;
  for (const it of items) {
    if (it.kind !== "line" || it.pts.length < 4) {
      if (cur) { out.push({ kind: "line", pts: cur }); cur = null; }
      out.push(it);
      continue;
    }
    const k = key(it.pts);
    if (seen.has(k)) continue;
    seen.add(k);
    const p = it.pts;
    if (cur && gap > 0 && Math.hypot(p[0] - cur[cur.length - 2], p[1] - cur[cur.length - 1]) <= gap) {
      for (let i = 0; i < p.length; i++) cur.push(p[i]);
    } else {
      if (cur) out.push({ kind: "line", pts: cur });
      cur = p.slice();
    }
  }
  if (cur) out.push({ kind: "line", pts: cur });
  return out;
}

/**
 * Registration marks at the corners of `r`: a cross with a circle, so every pen draws
 * the same four targets first and any shift between pens shows at once.
 * Bottom-left, bottom-right, top-right, top-left: one short round.
 */
export function marks(r: Rect, arm = 4): Item[] {
  const out: Item[] = [];
  for (const [x, y] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]]) {
    out.push({ kind: "line", pts: [x - arm, y, x + arm, y] });
    out.push({ kind: "line", pts: [x, y - arm, x, y + arm] });
    out.push({ kind: "rings", cx: x, cy: y, r: [arm * 0.5] });
  }
  return out;
}
