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
import { channel, svgPen, drawArea, paperSize, placeImage, type Settings } from "./core/settings";
import type { Drawing, PenLayer, Place } from "./core/types";
import type { SvgDrawing } from "./svgin";

let img: { rgba: Uint8ClampedArray; w: number; h: number } | null = null;
const channels = new Map<string, Float32Array>();

export type Req =
  | { type: "image"; rgba: Uint8ClampedArray; w: number; h: number }
  | { type: "svg"; svg: SvgDrawing | null }
  | { type: "run"; id: number; settings: Settings };

let svg: SvgDrawing | null = null;


/** One segment cut to a rectangle (Liang-Barsky), or null when it misses. */
function clipSeg(x0: number, y0: number, x1: number, y1: number, r: { x0: number; y0: number; x1: number; y1: number }): [number, number, number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - r.x0], [dx, r.x1 - x0], [-dy, y0 - r.y0], [dy, r.y1 - y0]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/** The SVG's lines placed like an image (scale, move, turn, mirror), cut to the paper. */
function svgLayers(s: Settings, place: Place, paper: { w: number; h: number }): PenLayer[] {
  const d = svg!;
  const kx = place.w / d.w, ky = place.h / d.h;
  const a = (place.rot * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  const P = (u: number, v: number): [number, number] => {
    let x = (u - d.w / 2) * kx;
    const y = (d.h / 2 - v) * ky;
    if (place.flip) x = -x;
    return [place.cx + x * c - y * sn, place.cy + x * sn + y * c];
  };
  const R = { x0: 0, y0: 0, x1: paper.w, y1: paper.h };
  return d.layers.map((l) => {
    const pen = svgPen(s, l);
    const items: Item[] = [];
    if (pen.on) for (const it of l.items) {
      if (it.kind === "rings") {
        const [x, y] = P(it.cx, it.cy), r = it.r[0] * Math.sqrt(Math.abs(kx * ky));
        if (x - r >= 0 && x + r <= paper.w && y - r >= 0 && y + r <= paper.h) { items.push({ kind: "rings", cx: x, cy: y, r: [r] }); continue; }
        // runs off the paper: as a polyline, cut below
        const q: number[] = [];
        for (let k = 0; k <= 96; k++) q.push(x + r * Math.cos((k / 48) * Math.PI), y + r * Math.sin((k / 48) * Math.PI));
        cutInto(q, R, items);
        continue;
      }
      const q: number[] = [];
      for (let k = 0; k < it.pts.length; k += 2) q.push(...P(it.pts[k], it.pts[k + 1]));
      cutInto(q, R, items);
    }
    let out = joinLines(order(items, 0, 0), 0);
    if (s.marks && out.length) out = [...marks(drawArea(s)), ...out];
    return { name: l.name, color: pen.color, width: pen.width, items: out };
  });
}
function cutInto(q: number[], R: { x0: number; y0: number; x1: number; y1: number }, items: Item[]) {
  let cur: number[] = [];
  const flush = () => { if (cur.length >= 4) items.push({ kind: "line", pts: cur }); cur = []; };
  if (q.length === 2) { if (q[0] >= R.x0 && q[0] <= R.x1 && q[1] >= R.y0 && q[1] <= R.y1) items.push({ kind: "line", pts: q }); return; }
  for (let k = 2; k < q.length; k += 2) {
    const seg = clipSeg(q[k - 2], q[k - 1], q[k], q[k + 1], R);
    if (!seg) { flush(); continue; }
    if (!cur.length || Math.abs(cur[cur.length - 2] - seg[0]) > 1e-9 || Math.abs(cur[cur.length - 1] - seg[1]) > 1e-9) { flush(); cur.push(seg[0], seg[1]); }
    cur.push(seg[2], seg[3]);
    if (seg[2] !== q[k] || seg[3] !== q[k + 1]) flush();
  }
  flush();
}

self.onmessage = (e: MessageEvent<Req>) => {
  const msg = e.data;
  if (msg.type === "svg") {
    svg = msg.svg;
    return;
  }
  if (msg.type === "image") {
    img = { rgba: msg.rgba, w: msg.w, h: msg.h };
    channels.clear();
    return;
  }
  if (!img) return;
  const s = msg.settings;
  const t0 = performance.now();
  const { w, h } = paperSize(s);
  if (svg && s.image.svgMode === "lines") {
    const place = placeImage(s, svg.w, svg.h);
    self.postMessage({ id: msg.id, drawing: { width: w, height: h, layers: svgLayers(s, place, { w, h }) }, place, ms: performance.now() - t0 });
    return;
  }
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
