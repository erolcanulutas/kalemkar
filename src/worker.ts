// Generates the drawing off the main thread: one pen layer per enabled layer.

import { Tone } from "./core/tone";
import { generate } from "./core/styles";
import { order } from "./core/order";
import { joinLines, marks } from "./core/post";
import { channel, drawArea, paperSize, placeImage, type Settings } from "./core/settings";
import type { Drawing, PenLayer } from "./core/types";

let img: { rgba: Uint8ClampedArray; w: number; h: number } | null = null;
const channels = new Map<string, Float32Array>();

export type Req = { type: "image"; rgba: Uint8ClampedArray; w: number; h: number } | { type: "run"; id: number; settings: Settings };

self.onmessage = (e: MessageEvent<Req>) => {
  const msg = e.data;
  if (msg.type === "image") {
    img = { rgba: msg.rgba, w: msg.w, h: msg.h };
    channels.clear();
    return;
  }
  if (!img) return;
  const s = msg.settings;
  const t0 = performance.now();
  const { w, h } = paperSize(s);
  const place = placeImage(s, img.w, img.h);
  const clip = drawArea(s);
  const layers: PenLayer[] = s.layers.map((l) => {
    if (!l.on) return { name: l.name, color: l.pen.color, width: l.pen.width, items: [] };
    const key = l.source === "color" ? `color|${l.sourceColor}|${l.sourceTol}` : l.source;
    let lum = channels.get(key);
    if (!lum) channels.set(key, (lum = channel(img!.rgba, img!.w * img!.h, l)));
    const tone = new Tone(lum, img!.w, img!.h, l.tone, place, clip);
    let items = joinLines(order(generate(tone, l), 0, 0), l.pen.join);
    if (s.marks && items.length) items = [...marks(clip), ...items];
    return { name: l.name, color: l.pen.color, width: l.pen.width, items };
  });
  const drawing: Drawing = { width: w, height: h, layers };
  self.postMessage({ id: msg.id, drawing, place, ms: performance.now() - t0 });
};
