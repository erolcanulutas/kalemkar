import type { Place, Rect } from "./types";

export type StyleId = "halftone" | "hatch" | "squiggle" | "outline";
export type Dialect = "mach3" | "grbl" | "generic";

export interface Settings {
  paper: { preset: string; w: number; h: number; landscape: boolean; margin: number };
  image: {
    scale: number; // % of the size that fits inside the margins
    dx: number; // shift from the centre of the paper, mm
    dy: number;
    rot: number; // degrees, counter-clockwise
    flip: boolean;
    brightness: number;
    contrast: number;
    gamma: number;
    invert: boolean;
  };
  pen: { width: number; color: string };
  style: StyleId;
  halftone: { cell: number; angle: number; fill: "solid" | "circle"; minDot: number; overlap: number };
  hatch: { spacing: number; layers: number; angle: number; minLen: number };
  squiggle: { path: "lines" | "spiral" | "circles"; spacing: number; angle: number; minWave: number; maxWave: number; liftInWhite: boolean };
  outline: { mode: "levels" | "edges"; levels: number; smooth: number; detail: number; edges: number; minLen: number };
  machine: {
    dialect: Dialect;
    zDown: number; // pen on the paper (Z0 = pen tip just touching)
    zUp: number; // pen lifted for travel
    feed: number; // drawing feed, mm/min
    zFeed: number; // pen-down feed, mm/min
    rapid: number; // machine rapid speed, for the time estimate only
    arcs: boolean; // write circles as G2 arcs
    origin: "corner" | "center";
    park: "origin" | "stay";
    workX: number; // machine work area, 0 = don't check
    workY: number;
    pauseMin: number; // M0 pause about every this many minutes, 0 = never
    testStep: number; // Z step between the lines of the pen-pressure test
  };
}

export const DEFAULTS: Settings = {
  paper: { preset: "A4", w: 210, h: 297, landscape: false, margin: 15 },
  image: { scale: 100, dx: 0, dy: 0, rot: 0, flip: false, brightness: 0, contrast: 0, gamma: 1, invert: false },
  pen: { width: 0.5, color: "#1d2a4d" },
  style: "halftone",
  halftone: { cell: 3, angle: 45, fill: "solid", minDot: 0.3, overlap: 0.8 },
  hatch: { spacing: 1.5, layers: 4, angle: 45, minLen: 1 },
  squiggle: { path: "lines", spacing: 2, angle: 0, minWave: 0.8, maxWave: 6, liftInWhite: false },
  outline: { mode: "levels", levels: 5, smooth: 0.6, detail: 0.3, edges: 12, minLen: 2 },
  machine: {
    dialect: "mach3",
    zDown: -0.5,
    zUp: 2,
    feed: 2000,
    zFeed: 1000,
    rapid: 4000,
    arcs: true,
    origin: "corner",
    park: "origin",
    workX: 0,
    workY: 0,
    pauseMin: 0,
    testStep: 0.25,
  },
};

/** Paper sizes in mm, portrait (w <= h). */
export const PAPERS: { id: string; label: string; w: number; h: number }[] = [
  { id: "A5", label: "A5", w: 148, h: 210 },
  { id: "A4", label: "A4", w: 210, h: 297 },
  { id: "A3", label: "A3", w: 297, h: 420 },
  { id: "A2", label: "A2", w: 420, h: 594 },
  { id: "A1", label: "A1", w: 594, h: 841 },
  { id: "A0", label: "A0", w: 841, h: 1189 },
  { id: "B3", label: "B3", w: 353, h: 500 },
  { id: "B2", label: "B2", w: 500, h: 707 },
  { id: "B1", label: "B1", w: 707, h: 1000 },
  { id: "Letter", label: "US Letter", w: 215.9, h: 279.4 },
  { id: "Tabloid", label: "US Tabloid", w: 279.4, h: 431.8 },
  { id: "P30x40", label: "Poster 30×40", w: 300, h: 400 },
  { id: "P40x50", label: "Poster 40×50", w: 400, h: 500 },
  { id: "P50x70", label: "Poster 50×70", w: 500, h: 700 },
  { id: "P61x91", label: "Poster 24×36 in", w: 609.6, h: 914.4 },
  { id: "P70x100", label: "Poster 70×100", w: 700, h: 1000 },
];

/** Deep merge of saved settings over the defaults, so old saves gain new fields. */
export function withDefaults(saved: unknown): Settings {
  const merge = (d: any, s: any): any => {
    if (typeof d !== "object" || d === null) return typeof s === typeof d ? s : d;
    const out: any = {};
    for (const k of Object.keys(d)) out[k] = s && typeof s === "object" && k in s ? merge(d[k], s[k]) : d[k];
    return out;
  };
  return merge(DEFAULTS, saved);
}

/** The paper's size as it lies on the machine. */
export function paperSize(s: Settings): { w: number; h: number } {
  const { w, h, landscape } = s.paper;
  return landscape ? { w: Math.max(w, h), h: Math.min(w, h) } : { w: Math.min(w, h), h: Math.max(w, h) };
}

/** The part of the paper the pen may draw on: inside the margins. */
export function drawArea(s: Settings): Rect {
  const { w, h } = paperSize(s);
  const m = Math.max(0, Math.min(s.paper.margin, w / 2 - 1, h / 2 - 1));
  return { x0: m, y0: m, x1: w - m, y1: h - m };
}

/** Scale (%) at which the image, as turned, just fits inside (cover = false) or just covers (cover = true) the area. */
export function fitScale(s: Settings, imgW: number, imgH: number, cover: boolean): number {
  const a = drawArea(s);
  const aw = a.x1 - a.x0, ah = a.y1 - a.y0;
  const base = Math.min(aw / imgW, ah / imgH);
  const r = (s.image.rot * Math.PI) / 180, c = Math.abs(Math.cos(r)), sn = Math.abs(Math.sin(r));
  const bw = imgW * c + imgH * sn, bh = imgW * sn + imgH * c; // turned bounding box, image px
  const k = cover ? Math.max(aw / bw, ah / bh) : Math.min(aw / bw, ah / bh);
  return (k / base) * 100;
}

/** The image on the paper: fitted inside the margins at 100 %, then scaled, shifted and turned. */
export function placeImage(s: Settings, imgW: number, imgH: number): Place {
  const { w, h } = paperSize(s);
  const a = drawArea(s);
  const fit = Math.min((a.x1 - a.x0) / imgW, (a.y1 - a.y0) / imgH) * (s.image.scale / 100);
  return { cx: w / 2 + s.image.dx, cy: h / 2 + s.image.dy, w: imgW * fit, h: imgH * fit, rot: s.image.rot, flip: s.image.flip };
}
