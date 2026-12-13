// Generates the drawing off the main thread: one pen layer per enabled layer.

import { Tone } from "./core/tone";
import { generate } from "./core/styles";
import { order } from "./core/order";
import { joinLines, marks } from "./core/post";
import { textItems } from "./core/text";
import type { Grid } from "./core/outline";
import type { Layer } from "./core/settings";
import type { Item } from "./core/types";

/** The layer's text as a mask grid in its own frame (mm, y up, centred), via the browser's fonts. */
function textGrid(l: Layer): Grid | null {
  const p = l.text, lines = p.text.split("\n");
  if (!p.text.trim() || typeof OffscreenCanvas === "undefined") return null;
  const size = Math.max(1, p.size);
  const k = Math.min(20, Math.max(4, 300 / size)); // pixels per mm: finer for small text
  const font = `${p.bold ? "bold " : ""}${size * k}px ${p.font}`;
  const probe = new OffscreenCanvas(1, 1).getContext("2d")!;
  probe.font = font;
  const lh = size * k * 1.25;
  const w = Math.ceil(Math.max(...lines.map((s) => probe.measureText(s).width)) + size * k);
  const h = Math.ceil(lines.length * lh + size * k * 0.6);
  if (w * h > 40_000_000) return null;
  const cv = new OffscreenCanvas(w, h), c = cv.getContext("2d")!;
  c.font = font;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = "#000";
  lines.forEach((s, i) => c.fillText(s, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lh));
  const px = c.getImageData(0, 0, w, h).data, v = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) v[j * w + i] = px[((h - 1 - j) * w + i) * 4 + 3] / 255; // y up
  return { nx: w, ny: h, x0: -w / 2 / k, y0: -h / 2 / k, res: 1 / k, v };
}

function textLayer(l: Layer, paper: { w: number; h: number }): Item[] {
  const g = textGrid(l);
  if (!g) return [];
  const p = l.text;
  return textItems(g, { cx: paper.w / 2 + p.x, cy: paper.h / 2 + p.y, rot: p.angle }, p.fill, Math.max(l.pen.width * 0.8, p.spacing), (x, y) => x >= 0 && x <= paper.w && y >= 0 && y <= paper.h);
}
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
    let items = joinLines(order(l.style === "text" ? textLayer(l, { w, h }) : generate(tone, l), 0, 0), l.pen.join);
    if (s.marks && items.length) items = [...marks(clip), ...items];
    return { name: l.name, color: l.pen.color, width: l.pen.width, items };
  });
  const drawing: Drawing = { width: w, height: h, layers };
  self.postMessage({ id: msg.id, drawing, place, ms: performance.now() - t0 });
};
