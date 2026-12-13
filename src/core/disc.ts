// A filled dot of radius r drawn with a pen: concentric rings from the middle out.

import type { Item } from "./types";

/**
 * Item for a dot of outer radius `r` (the ink's edge), pen width `pen`, rings `step` apart.
 * Small dots are a single touch of the pen.
 */
export function disc(x: number, y: number, r: number, pen: number, step: number, solid = true): Item {
  const outer = r - pen / 2; // the ring's centre line; the pen adds half its width
  if (outer < pen * 0.3) return { kind: "line", pts: [x, y] };
  if (!solid) return { kind: "rings", cx: x, cy: y, r: [outer] };
  const radii: number[] = [];
  for (let rr = outer; rr > step * 0.5 || !radii.length; rr -= step) radii.push(rr);
  if (radii[radii.length - 1] > pen * 0.6) radii.push(0); // close the hole in the middle
  radii.reverse();
  return { kind: "rings", cx: x, cy: y, r: radii };
}
