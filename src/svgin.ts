// SVG in as lines: every visible shape of the file becomes pen paths in millimetres, at
// the file's own size, one group per Inkscape layer (top-level <g>). Text is traced from
// the browser's own rendering of it (outlines, or filled with lines).
//
// The browser does the hard parts: computed styles, transforms (getCTM) and text layout.
// Paths are flattened here; coordinates come out in mm with y down from the top left.

import type { Item } from "./core/types";
import { contours, type Grid } from "./core/outline";
import { simplify } from "./core/simplify";
import { skeletonPaths, smoothPath } from "./core/skeleton";
import { glyph, hasGlyph } from "./core/font";

export interface SvgLayer {
  name: string;
  hidden: boolean; // hidden in the file (display:none)
  items: Item[];
}
export interface SvgDrawing {
  w: number; // mm
  h: number;
  layers: SvgLayer[];
  texts: number; // text elements traced
}

const UNIT: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, "": 25.4 / 96 };

/** A length attribute in mm, or null for % or missing. */
function lengthMm(v: string | null): number | null {
  const m = v?.trim().match(/^([-+]?[\d.]+(?:e[-+]?\d+)?)\s*(mm|cm|in|pt|pc|px)?$/i);
  return m ? +m[1] * UNIT[(m[2] ?? "").toLowerCase()] : null;
}

type M = DOMMatrix;
const tf = (m: M, x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];

/** Flattened subpaths of a path's d (user units). `tol` = segment length to aim for. */
export function flattenPath(d: string, tol: number): number[][] {
  const tok = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const out: number[][] = [];
  let cur: number[] = [];
  let i = 0, cmd = "", x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, qx = 0, qy = 0, prev = "";
  const num = () => +tok[i++];
  const isNum = () => i < tok.length && !/[a-zA-Z]/.test(tok[i]);
  const push = (px: number, py: number) => { cur.push(px, py); x = px; y = py; };
  const close = () => { if (cur.length >= 4) out.push(cur); cur = []; };
  const steps = (len: number) => Math.min(256, Math.max(2, Math.ceil(len / tol)));
  const cubic = (x1: number, y1: number, x2: number, y2: number, ex: number, ey: number) => {
    const x0 = x, y0 = y;
    const n = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2));
    for (let k = 1; k <= n; k++) {
      const t = k / n, u = 1 - t;
      push(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey);
    }
  };
  const quad = (x1: number, y1: number, ex: number, ey: number) => {
    const x0 = x, y0 = y;
    const n = steps(Math.hypot(x1 - x0, y1 - y0) + Math.hypot(ex - x1, ey - y1));
    for (let k = 1; k <= n; k++) {
      const t = k / n, u = 1 - t;
      push(u * u * x0 + 2 * u * t * x1 + t * t * ex, u * u * y0 + 2 * u * t * y1 + t * t * ey);
    }
  };
  // SVG arc, endpoint form -> centre form (SVG spec, appendix F.6)
  const arc = (rx: number, ry: number, phi: number, large: number, sweep: number, ex: number, ey: number) => {
    const x0 = x, y0 = y;
    if (!rx || !ry) { push(ex, ey); return; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const p = (phi * Math.PI) / 180, cp = Math.cos(p), sp = Math.sin(p);
    const dx = (x0 - ex) / 2, dy = (y0 - ey) / 2;
    const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
    const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    let co = Math.sqrt(Math.max(0, num2 / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
    if (large === sweep) co = -co;
    const cxp = (co * rx * y1) / ry, cyp = (-co * ry * x1) / rx;
    const ccx = cp * cxp - sp * cyp + (x0 + ex) / 2, ccy = sp * cxp + cp * cyp + (y0 + ey) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
    let dt = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = steps(Math.abs(dt) * Math.max(rx, ry));
    for (let k = 1; k <= n; k++) {
      const t = t1 + (dt * k) / n;
      push(ccx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, ccy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp);
    }
    x = ex; y = ey;
  };
  while (i < tok.length) {
    if (!isNum()) cmd = tok[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase() && cmd !== "z" ? 1 : 0;
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (cmd.toUpperCase()) {
      case "M": {
        close();
        const px = num() + ox, py = num() + oy;
        cur = [px, py]; x = sx = px; y = sy = py;
        cmd = rel ? "l" : "L"; // further pairs are lines
        break;
      }
      case "L": push(num() + ox, num() + oy); break;
      case "H": push(num() + ox, y); break;
      case "V": push(x, num() + oy); break;
      case "C": {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy, ex = num() + ox, ey = num() + oy;
        cubic(x1, y1, x2, y2, ex, ey); cx = x2; cy = y2; break;
      }
      case "S": {
        const r = /[CcSs]/.test(prev);
        const x1 = r ? 2 * x - cx : x, y1 = r ? 2 * y - cy : y;
        const x2 = num() + ox, y2 = num() + oy, ex = num() + ox, ey = num() + oy;
        cubic(x1, y1, x2, y2, ex, ey); cx = x2; cy = y2; break;
      }
      case "Q": {
        const x1 = num() + ox, y1 = num() + oy, ex = num() + ox, ey = num() + oy;
        quad(x1, y1, ex, ey); qx = x1; qy = y1; break;
      }
      case "T": {
        const r = /[QqTt]/.test(prev);
        const x1 = r ? 2 * x - qx : x, y1 = r ? 2 * y - qy : y;
        const ex = num() + ox, ey = num() + oy;
        quad(x1, y1, ex, ey); qx = x1; qy = y1; break;
      }
      case "A": {
        const rx = num(), ry = num(), phi = num(), la = num(), sw = num(), ex = num() + ox, ey = num() + oy;
        arc(rx, ry, phi, la, sw, ex, ey); break;
      }
      case "Z":
        if (cur.length >= 2) push(sx, sy);
        close();
        cur = [sx, sy];
        break;
      default:
        i++;
    }
    if (!cur.length) cur = [x, y];
    prev = cmd;
    if (cmd.toUpperCase() === "Z") { prev = "z"; cmd = ""; }
  }
  close();
  return out;
}

function ellipse(cx: number, cy: number, rx: number, ry: number, tol: number): number[] {
  const n = Math.min(512, Math.max(16, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / tol)));
  const p: number[] = [];
  for (let k = 0; k <= n; k++) p.push(cx + rx * Math.cos((2 * Math.PI * k) / n), cy + ry * Math.sin((2 * Math.PI * k) / n));
  return p;
}

const pts = (el: Element, a: string) => (el.getAttribute(a) ?? "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
const len = (el: Element, a: string) => parseFloat(el.getAttribute(a) ?? "0") || 0;

/**
 * A <text> in the pen font, letter by letter where the browser laid it out (position,
 * advance, per-letter turn), in the text's own user units. Null when the font lacks a
 * letter or the layout cannot be matched to the text: then it is traced instead.
 */
function penFontText(t: SVGTextElement): number[][] | null {
  const str = (t.textContent ?? "").replace(/\s+/g, " ").trim();
  let n: number;
  try { n = t.getNumberOfChars(); } catch { return null; }
  if (!str || n !== str.length) return null;
  for (const ch of str) if (!hasGlyph(ch)) return null;
  const fs = parseFloat(getComputedStyle(t).fontSize) || 16;
  const sc = (0.72 * fs) / 6; // capitals of the pen font as tall as a typical font's
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const strokes = glyph(str[i]);
    if (!strokes?.length) continue;
    const a = t.getStartPositionOfChar(i), b = t.getEndPositionOfChar(i);
    const adv = Math.hypot(b.x - a.x, b.y - a.y);
    const scx = Math.min(sc, (adv * 0.7) / 4); // leave a gap between letters; narrow cells squeeze it
    const r = (t.getRotationOfChar(i) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    for (const q of strokes) {
      const p: number[] = [];
      for (let k = 0; k < q.length; k += 2) {
        const u = adv / 2 + (q[k] - 2) * scx, v = -q[k + 1] * sc; // y down
        p.push(a.x + u * c - v * s, a.y + u * s + v * c);
      }
      out.push(p);
    }
  }
  return out;
}

/** Rasterise one <text> and trace it; returns polylines in the text's own user units. */
async function traceText(t: SVGTextElement, fill: "stroke" | "outline" | "hatch", unitsPerMm: number): Promise<number[][]> {
  let bb: DOMRect;
  try { bb = t.getBBox(); } catch { return []; }
  if (!bb.width || !bb.height) return [];
  const pad = bb.height * 0.2;
  const x0 = bb.x - pad, y0 = bb.y - pad, bw = bb.width + 2 * pad, bh = bb.height + 2 * pad;
  // about 0.04 mm per pixel, within reason
  const k = Math.min(40000 / Math.max(bw, bh), unitsPerMm / 0.04);
  const W = Math.max(2, Math.ceil(bw * k)), H = Math.max(2, Math.ceil(bh * k));
  const cs = getComputedStyle(t);
  const clone = t.cloneNode(true) as SVGTextElement;
  clone.removeAttribute("transform");
  clone.removeAttribute("class");
  const style = ["font-family", "font-size", "font-weight", "font-style", "letter-spacing", "word-spacing", "text-anchor", "dominant-baseline", "font-stretch"]
    .map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";");
  clone.setAttribute("style", `${style};fill:#000;stroke:none`);
  const src = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${x0} ${y0} ${bw} ${bh}">${new XMLSerializer().serializeToString(clone)}</svg>`;
  const url = URL.createObjectURL(new Blob([src], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const c = cv.getContext("2d", { willReadFrequently: true })!;
    c.drawImage(img, 0, 0, W, H);
    const a = c.getImageData(0, 0, W, H).data, v = new Float32Array(W * H);
    for (let q = 0; q < W * H; q++) v[q] = a[q * 4 + 3] / 255;
    if (fill === "stroke")
      return skeletonPaths(v, W, H).map((p) => simplify(smoothPath(p), 0.7).map((c, i) => (i % 2 ? y0 : x0) + c / k));
    const g: Grid = { nx: W, ny: H, x0, y0, res: 1 / k, v };
    if (fill === "outline") return contours(g, 0.5);
    // fill: horizontal lines 0.3 mm apart, plus the outline for crisp edges
    const lines = contours(g, 0.5);
    const sp = Math.max(1, Math.round((0.3 * unitsPerMm) * k));
    for (let j = Math.floor(sp / 2); j < H; j += sp) {
      let s = -1;
      for (let i = 0; i <= W; i++) {
        const on = i < W && v[j * W + i] >= 0.5;
        if (on && s < 0) s = i;
        if (!on && s >= 0) { if (i - s >= 2) lines.push([x0 + s / k, y0 + j / k, x0 + (i - 1) / k, y0 + j / k]); s = -1; }
      }
    }
    return lines;
  } catch {
    return [];
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Reads an SVG file's shapes as pen paths in mm. Text: "outline" | "hatch" | "skip". */
export async function readSvg(text: string, textMode: "stroke" | "outline" | "hatch" | "skip" = "stroke"): Promise<SvgDrawing> {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement as unknown as SVGSVGElement;
  if (root.nodeName.toLowerCase() !== "svg") throw new Error("not an SVG file");
  // size in mm: width/height with units, scaled by the viewBox
  const vbA = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const wMm = lengthMm(root.getAttribute("width")), hMm = lengthMm(root.getAttribute("height"));
  const vb = vbA.length === 4 && vbA.every(isFinite) && vbA[2] > 0 && vbA[3] > 0
    ? { x: vbA[0], y: vbA[1], w: vbA[2], h: vbA[3] }
    : { x: 0, y: 0, w: (wMm ?? 210) / UNIT.px, h: (hMm ?? 297) / UNIT.px };
  let sx = wMm ? wMm / vb.w : hMm ? hMm / vb.h : UNIT.px;
  let sy = hMm ? hMm / vb.h : sx;
  if (!wMm && hMm) sx = sy;
  // measure in viewBox units: the root's viewport equals its viewBox
  root.setAttribute("width", String(vb.w));
  root.setAttribute("height", String(vb.h));
  root.setAttribute("preserveAspectRatio", "none");

  // Top-level groups are the layers; their display:none is noted and lifted for measuring.
  const layerOf = new Map<Element, SvgLayer>();
  const layers: SvgLayer[] = [];
  const loose: SvgLayer = { name: "Drawing", hidden: false, items: [] };
  for (const el of Array.from(root.children)) {
    if (el.nodeName.toLowerCase() !== "g") continue;
    const hidden = el.getAttribute("display") === "none" || /display\s*:\s*none/.test(el.getAttribute("style") ?? "");
    const name = el.getAttribute("inkscape:label") ?? el.getAttribute("id") ?? `Layer ${layers.length + 1}`;
    if (hidden) {
      el.removeAttribute("display");
      el.setAttribute("style", (el.getAttribute("style") ?? "").replace(/display\s*:\s*none\s*;?/g, ""));
    }
    const L: SvgLayer = { name, hidden, items: [] };
    layers.push(L);
    layerOf.set(el, L);
  }

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-99999px;top:0;width:10px;height:10px;overflow:hidden;opacity:0;pointer-events:none";
  const live = document.importNode(root, true) as unknown as SVGSVGElement;
  host.append(live);
  document.body.append(host);
  // the imported copy: map its top-level groups to layers by position
  const liveLayers = new Map<Element, SvgLayer>();
  {
    const orig = Array.from(root.children), copy = Array.from(live.children);
    orig.forEach((el, i) => { const L = layerOf.get(el); if (L) liveLayers.set(copy[i], L); });
  }
  const layerFor = (el: Element): SvgLayer => {
    for (let e: Element | null = el; e && e !== live; e = e.parentElement) {
      const L = liveLayers.get(e);
      if (L) return L;
    }
    return loose;
  };

  const tol = 0.1 / Math.max(sx, sy); // ~0.1 mm segments, in user units
  const toMm = (x: number, y: number): [number, number] => [(x - vb.x) * sx, (y - vb.y) * sy];
  let texts = 0;
  const textJobs: Promise<void>[] = [];
  try {
    for (const el of Array.from(live.querySelectorAll("path,line,rect,circle,ellipse,polyline,polygon,text"))) {
      if (el.closest("defs,clipPath,mask,marker,pattern,symbol,metadata")) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const g = el as SVGGraphicsElement;
      const m = g.getCTM();
      if (!m) continue;
      const L = layerFor(el);
      const tag = el.nodeName.toLowerCase();
      const map = (q: number[]) => {
        const o: number[] = [];
        for (let k = 0; k < q.length; k += 2) o.push(...toMm(...tf(m, q[k], q[k + 1])));
        return o;
      };
      const add = (q: number[]) => {
        if (q.length === 2) { L.items.push({ kind: "line", pts: map(q) }); return; } // a dot (the point of an i)
        if (q.length < 4) return;
        const p = simplify(map(q), 0.01);
        if (p.length >= 4) L.items.push({ kind: "line", pts: p });
      };
      if (tag === "text") {
        if (textMode === "skip") continue;
        texts++;
        const unitsPerMm = 1 / Math.max(sx, sy) / Math.max(1e-9, Math.hypot(m.a, m.b));
        const pen = textMode === "stroke" ? penFontText(el as SVGTextElement) : null;
        if (pen) { for (const q of pen) add(q); continue; }
        textJobs.push(traceText(el as SVGTextElement, textMode, 1 / unitsPerMm).then((lines) => { for (const q of lines) add(q); }));
        continue;
      }
      if (cs.stroke === "none" && cs.fill === "none") continue;
      switch (tag) {
        case "path":
          for (const q of flattenPath(el.getAttribute("d") ?? "", tol)) add(q);
          break;
        case "line":
          add([len(el, "x1"), len(el, "y1"), len(el, "x2"), len(el, "y2")]);
          break;
        case "polyline":
        case "polygon": {
          const q = pts(el, "points");
          if (tag === "polygon" && q.length >= 4) q.push(q[0], q[1]);
          add(q);
          break;
        }
        case "rect": {
          const x = len(el, "x"), y = len(el, "y"), w = len(el, "width"), h = len(el, "height");
          if (w > 0 && h > 0) add([x, y, x + w, y, x + w, y + h, x, y + h, x, y]);
          break;
        }
        case "circle":
        case "ellipse": {
          const cx = len(el, "cx"), cy = len(el, "cy");
          const rx = tag === "circle" ? len(el, "r") : len(el, "rx"), ry = tag === "circle" ? rx : len(el, "ry");
          if (rx <= 0 || ry <= 0) break;
          // a true circle on paper becomes a ring item: one G2 arc in the G-code
          const uniform = Math.abs(m.a - m.d) < 1e-9 && Math.abs(m.b + m.c) < 1e-9 && Math.abs(sx - sy) < 1e-9;
          if (rx === ry && uniform) {
            const [px, py] = toMm(...tf(m, cx, cy));
            L.items.push({ kind: "rings", cx: px, cy: py, r: [rx * Math.hypot(m.a, m.b) * sx] });
          } else add(ellipse(cx, cy, rx, ry, tol));
          break;
        }
      }
    }
    await Promise.all(textJobs);
  } finally {
    host.remove();
  }
  const all = loose.items.length ? [loose, ...layers] : layers;
  return { w: vb.w * sx, h: vb.h * sy, layers: all.filter((l) => l.items.length), texts };
}
