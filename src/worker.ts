// Generates the drawing off the main thread.

import { Tone } from "./core/tone";
import { generate } from "./core/styles";
import { order } from "./core/order";
import { stats } from "./core/output";
import { drawArea, paperSize, placeImage, type Settings } from "./core/settings";
import type { Drawing } from "./core/types";

let img: { lum: Float32Array; w: number; h: number } | null = null;

export type Req = { type: "image"; lum: Float32Array; w: number; h: number } | { type: "run"; id: number; settings: Settings };

self.onmessage = (e: MessageEvent<Req>) => {
  const msg = e.data;
  if (msg.type === "image") { img = { lum: msg.lum, w: msg.w, h: msg.h }; return; }
  if (!img) return;
  const s = msg.settings;
  const t0 = performance.now();
  const { w, h } = paperSize(s);
  const place = placeImage(s, img.w, img.h);
  const tone = new Tone(img.lum, img.w, img.h, s.image, place, drawArea(s));
  const items = order(generate(tone, s), 0, 0);
  const drawing: Drawing = { width: w, height: h, items };
  self.postMessage({ id: msg.id, drawing, place, stats: stats(drawing, s), ms: performance.now() - t0 });
};
