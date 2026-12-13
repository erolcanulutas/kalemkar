// Core types. Nothing in src/core touches the DOM, so it can later run in Node.

/** A polyline in millimetres, drawn with the pen down from first to last point. */
export type Stroke = { x: number; y: number }[];

/** Everything the pen draws, in drawing order, in millimetres from the origin. */
export interface Drawing {
  width: number;
  height: number;
  strokes: Stroke[];
}
