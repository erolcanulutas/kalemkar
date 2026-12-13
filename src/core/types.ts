// Core types. Nothing in src/core touches the DOM, so it can later run in Node.
// All coordinates are millimetres on the paper, X right and Y up, with 0,0 at the
// paper's bottom-left corner.

/**
 * One pen-down piece of the drawing.
 * - line: a polyline (flat x,y pairs). A single point is a touch: pen down and up again.
 * - rings: concentric circles round cx,cy, drawn in the order of r, stepping from one
 *   radius to the next without lifting. r = 0 is a touch at the centre.
 */
export type Item =
  | { kind: "line"; pts: number[] }
  | { kind: "rings"; cx: number; cy: number; r: number[] };

/** Everything the pen draws, in drawing order. */
export interface Drawing {
  width: number;
  height: number;
  items: Item[];
}

/** Where the image sits on the paper (mm, Y up). */
export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}
