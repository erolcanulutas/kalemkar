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

/** What one pen draws, in drawing order. */
export interface PenLayer {
  name: string;
  color: string;
  width: number; // pen tip, mm
  items: Item[];
}

/** Everything drawn on one sheet: the pens in the order they are used. */
export interface Drawing {
  width: number;
  height: number;
  layers: PenLayer[];
}

/** Where the image sits on the paper (mm, Y up): its centre, size, turn (degrees, counter-clockwise) and mirror. */
export interface Place {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rot: number;
  flip: boolean;
}

/** An axis-aligned rectangle on the paper (mm). */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
