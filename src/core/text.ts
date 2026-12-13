// Text and signatures: the letters come in as a mask (rendered by the browser's own fonts
// in the worker), and leave as their outlines, optionally filled with hatching.

import type { Item } from "./types";
import { contours, type Grid } from "./outline";
import { simplify } from "./simplify";

/**
 * Pen paths for a text mask. `g` is in the text's own frame (mm, y up, origin at the text's
 * centre); `place` turns and moves it onto the paper.
 */
export function textItems(g: Grid, place: { cx: number; cy: number; rot: number }, fill: "outline" | "hatch" | "both", spacing: number, inside: (x: number, y: number) => boolean): Item[] {
  const a = (place.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const tf = (x: number, y: number): [number, number] => [place.cx + x * c - y * s, place.cy + x * s + y * c];
  const lines: number[][] = [];
  if (fill !== "hatch") for (const q of contours(g, 0.5)) lines.push(q);
  if (fill !== "outline") {
    // scanlines across the letters, every `spacing` mm, alternate rows reversed
    const sp = Math.max(g.res, spacing);
    let flip = false;
    for (let y = g.y0 + sp / 2; y < g.y0 + (g.ny - 1) * g.res; y += sp) {
      const j = Math.round((y - g.y0) / g.res), row: number[] = [];
      let start = -1;
      for (let i = 0; i <= g.nx; i++) {
        const on = i < g.nx && g.v[j * g.nx + i] >= 0.5;
        if (on && start < 0) start = i;
        if (!on && start >= 0) {
          if (i - start >= 2) row.push(g.x0 + start * g.res, y, g.x0 + (i - 1) * g.res, y);
          start = -1;
        }
      }
      for (let k = 0; k < row.length; k += 4) lines.push(flip ? [row[k + 2], row[k + 3], row[k], row[k + 1]] : row.slice(k, k + 4));
      flip = !flip;
    }
  }
  const out: Item[] = [];
  for (const q of lines) {
    let cur: number[] = [];
    const flush = () => { if (cur.length >= 4) out.push({ kind: "line", pts: simplify(cur, 0.02) }); cur = []; };
    for (let i = 0; i < q.length; i += 2) {
      const [x, y] = tf(q[i], q[i + 1]);
      if (inside(x, y)) cur.push(x, y);
      else flush();
    }
    flush();
  }
  return out;
}
