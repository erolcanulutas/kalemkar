// The image as darkness (0 = white paper, 1 = full ink) on the paper, in mm.
// The image may be scaled, shifted, turned and mirrored; the pen only draws inside `clip`.

import type { Place, Rect } from "./types";
import type { Settings } from "./settings";

export class Tone {
  private dark: Float32Array;
  private sum: Float64Array; // integral image, (w+1) x (h+1)
  private c: number;
  private s: number;
  readonly bounds: Rect | null; // the part of the paper the image covers, inside clip

  constructor(
    lum: Float32Array, // 0 = black .. 1 = white, row-major, row 0 at the top
    readonly w: number,
    readonly h: number,
    adj: Settings["image"],
    readonly place: Place,
    readonly clip: Rect,
  ) {
    const con = Math.pow(2, adj.contrast / 50); // -100..100 -> x0.25..x4
    const b = adj.brightness / 200; // -100..100 -> -0.5..0.5
    const g = Math.max(0.05, adj.gamma);
    this.dark = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      let v = (lum[i] - 0.5) * con + 0.5 + b;
      v = Math.min(1, Math.max(0, v));
      v = Math.pow(v, g);
      this.dark[i] = adj.invert ? v : 1 - v;
    }
    const W = w + 1;
    this.sum = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += this.dark[y * w + x];
        this.sum[(y + 1) * W + x + 1] = this.sum[y * W + x + 1] + row;
      }
    }
    const r = (place.rot * Math.PI) / 180;
    this.c = Math.cos(r);
    this.s = Math.sin(r);
    // Turned image's bounding box, cut to the clip.
    const ex = (Math.abs(this.c) * place.w + Math.abs(this.s) * place.h) / 2;
    const ey = (Math.abs(this.s) * place.w + Math.abs(this.c) * place.h) / 2;
    const bx0 = Math.max(clip.x0, place.cx - ex), bx1 = Math.min(clip.x1, place.cx + ex);
    const by0 = Math.max(clip.y0, place.cy - ey), by1 = Math.min(clip.y1, place.cy + ey);
    this.bounds = bx1 > bx0 && by1 > by0 ? { x0: bx0, y0: by0, x1: bx1, y1: by1 } : null;
  }

  /** Paper mm -> image px (float, may be outside the image). */
  private toPx(x: number, y: number): [number, number] {
    const p = this.place;
    const dx = x - p.cx, dy = y - p.cy;
    let lx = dx * this.c + dy * this.s;
    const ly = -dx * this.s + dy * this.c;
    if (p.flip) lx = -lx;
    return [(lx / p.w + 0.5) * this.w, (0.5 - ly / p.h) * this.h];
  }

  inClip(x: number, y: number): boolean {
    const c = this.clip;
    return x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1;
  }

  /** On the image and inside the clip. */
  inside(x: number, y: number): boolean {
    if (!this.inClip(x, y)) return false;
    const [u, v] = this.toPx(x, y);
    return u >= 0 && u <= this.w && v >= 0 && v <= this.h;
  }

  private bilinear(u: number, v: number): number {
    const fx = Math.min(this.w - 1, Math.max(0, u - 0.5));
    const fy = Math.min(this.h - 1, Math.max(0, v - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(this.w - 1, x0 + 1), y1 = Math.min(this.h - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const d = this.dark, w = this.w;
    const a = d[y0 * w + x0] * (1 - tx) + d[y0 * w + x1] * tx;
    const c = d[y1 * w + x0] * (1 - tx) + d[y1 * w + x1] * tx;
    return a * (1 - ty) + c * ty;
  }

  /** Integral of darkness over [0,u) x [0,v) in px, exact for fractional u, v (bilinear in the table). */
  private integral(u: number, v: number): number {
    const W = this.w + 1, s = this.sum;
    const x0 = Math.min(this.w - 1, Math.floor(u)), y0 = Math.min(this.h - 1, Math.floor(v));
    const tx = u - x0, ty = v - y0;
    const a = s[y0 * W + x0] * (1 - tx) + s[y0 * W + x0 + 1] * tx;
    const b = s[(y0 + 1) * W + x0] * (1 - tx) + s[(y0 + 1) * W + x0 + 1] * tx;
    return a * (1 - ty) + b * ty;
  }

  /**
   * Mean over a box of half-side r mm round image px u,v. The box edges fall between pixels
   * as they may (area-weighted), so the mean changes smoothly as the point moves: snapping
   * them to whole pixels made outlines step at every pixel.
   */
  private box(u: number, v: number, r: number): number {
    const ru = (r * this.w) / this.place.w, rv = (r * this.h) / this.place.h;
    if (ru < 1 && rv < 1) return this.bilinear(u, v); // enlarged image: bilinear is already smooth
    const u0 = Math.max(0, u - ru), u1 = Math.min(this.w, u + ru);
    const v0 = Math.max(0, v - rv), v1 = Math.min(this.h, v + rv);
    const area = (u1 - u0) * (v1 - v0);
    if (area <= 1e-9) return this.bilinear(u, v);
    const m = (this.integral(u1, v1) - this.integral(u0, v1) - this.integral(u1, v0) + this.integral(u0, v0)) / area;
    return Math.min(1, Math.max(0, m)); // rounding can leave a hair below 0 in white areas
  }

  /** Darkness at a point, bilinear. 0 off the image or outside the clip. */
  at(x: number, y: number): number {
    if (!this.inside(x, y)) return 0;
    const [u, v] = this.toPx(x, y);
    return this.bilinear(u, v);
  }

  /** Mean darkness over a square of half-side r mm round x,y (the part on the image). 0 off it. */
  avg(x: number, y: number, r: number): number {
    if (!this.inside(x, y)) return 0;
    const [u, v] = this.toPx(x, y);
    return this.box(u, v, r);
  }

  /** Like avg, but off the image it takes the nearest edge of the image (no false contours at its border). */
  avgClamped(x: number, y: number, r: number): number {
    const [u, v] = this.toPx(x, y);
    return this.box(Math.min(this.w, Math.max(0, u)), Math.min(this.h, Math.max(0, v)), r);
  }
}
