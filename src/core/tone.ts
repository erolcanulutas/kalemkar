// The image as darkness (0 = white paper, 1 = full ink) on the paper, in mm.

import type { Place } from "./types";
import type { Settings } from "./settings";

export class Tone {
  private dark: Float32Array;
  private sum: Float64Array; // integral image, (w+1) x (h+1)

  constructor(
    lum: Float32Array, // 0 = black .. 1 = white, row-major, row 0 at the top
    readonly w: number,
    readonly h: number,
    adj: Settings["image"],
    readonly place: Place,
  ) {
    const c = Math.pow(2, adj.contrast / 50); // -100..100 -> x0.25..x4
    const b = adj.brightness / 200; // -100..100 -> -0.5..0.5
    const g = Math.max(0.05, adj.gamma);
    this.dark = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      let v = (lum[i] - 0.5) * c + 0.5 + b;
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
  }

  inside(x: number, y: number): boolean {
    const p = this.place;
    return x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h;
  }

  private px(x: number) {
    return ((x - this.place.x) / this.place.w) * this.w;
  }
  private py(y: number) {
    return ((this.place.y + this.place.h - y) / this.place.h) * this.h;
  }

  /** Darkness at a point, bilinear. 0 outside the image. */
  at(x: number, y: number): number {
    if (!this.inside(x, y)) return 0;
    const fx = Math.min(this.w - 1, Math.max(0, this.px(x) - 0.5));
    const fy = Math.min(this.h - 1, Math.max(0, this.py(y) - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(this.w - 1, x0 + 1), y1 = Math.min(this.h - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const d = this.dark, w = this.w;
    const a = d[y0 * w + x0] * (1 - tx) + d[y0 * w + x1] * tx;
    const c = d[y1 * w + x0] * (1 - tx) + d[y1 * w + x1] * tx;
    return a * (1 - ty) + c * ty;
  }

  /** Mean darkness over a square of half-side r mm round x,y (the part on the image). */
  avg(x: number, y: number, r: number): number {
    if (!this.inside(x, y)) return 0;
    const sx = this.w / this.place.w, sy = this.h / this.place.h;
    const cx = this.px(x), cy = this.py(y);
    const x0 = Math.max(0, Math.floor(cx - r * sx)), x1 = Math.min(this.w, Math.ceil(cx + r * sx));
    const y0 = Math.max(0, Math.floor(cy - r * sy)), y1 = Math.min(this.h, Math.ceil(cy + r * sy));
    const n = (x1 - x0) * (y1 - y0);
    if (n <= 1) return this.at(x, y);
    const W = this.w + 1, s = this.sum;
    return (s[y1 * W + x1] - s[y0 * W + x1] - s[y1 * W + x0] + s[y0 * W + x0]) / n;
  }
}
