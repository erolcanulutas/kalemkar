// Real-scale preview of the paper and the pen paths. Wheel zooms to the pointer, drag pans,
// double-click fits. In move mode (or with Shift held) dragging moves the image and the
// wheel scales it.

import type { Drawing, Place } from "./core/types";
import type { Crop } from "./core/settings";

export interface Show {
  upto: number; // 0..1 of the machine's time, in drawing order (layer after layer)
  travel: boolean;
  image: boolean;
  margin: number;
}

export interface MoveHooks {
  move(dxMm: number, dyMm: number): void;
  scale(factor: number): void;
  done(): void;
  crop(c: Crop): void; // while dragging a crop edge
  cropDone(c: Crop): void;
}

/** Crop mode: the whole image where it lies, and the crop being edited. */
export interface CropState {
  full: Place;
  img: CanvasImageSource;
  c: Crop;
}

/**
 * A move shown before the new drawing is ready: layers in `layers` (all when null)
 * scaled by k round (cx, cy) and shifted by dx, dy (paper mm).
 */
export interface Ghost {
  layers: Set<number> | null;
  k: number;
  cx: number;
  cy: number;
  dx: number;
  dy: number;
}

type Grip = { l?: boolean; r?: boolean; t?: boolean; b?: boolean; move?: boolean };

export class Preview {
  private ctx: CanvasRenderingContext2D;
  private s = 1;
  private ox = 0;
  private oy = 0;
  private fitted = false;
  private drawing: Drawing | null = null;
  private place: Place | null = null;
  private img: CanvasImageSource | null = null;
  private show: Show | null = null;
  private ink: Path2D[] = [];
  private dots: Path2D[] = [];
  private trav = new Path2D();
  private built = 0; // items already in the paths
  private bx = 0; // where the pen was after the last built item
  private by = 0;
  moveMode = false;
  marker = false; // show where the pen is (during the animation)
  private cum: Float64Array | null = null; // cumulative seconds at the end of each item
  private part: { li: number; path: Path2D; dots: Path2D } | null = null; // the item being drawn
  cropState: CropState | null = null;
  ghost: Ghost | null = null;
  // While something moves (drag, pan, zoom), the ink is drawn once into bitmaps and those
  // are moved instead: stroking tens of thousands of paths per mouse event is what stutters.
  private fast = false;
  private fastTimer = 0;
  private cache: { still: HTMLCanvasElement; moving: HTMLCanvasElement | null; key: string } | null = null;
  private frame = 0;

  constructor(private canvas: HTMLCanvasElement, private hooks: MoveHooks) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    let wheelTimer = 0;
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      if (this.moveMode || e.shiftKey) {
        this.hooks.scale(Math.exp(-(e.deltaY || e.deltaX) * 0.001));
        clearTimeout(wheelTimer);
        wheelTimer = window.setTimeout(() => this.hooks.done(), 250);
        return;
      }
      const r = canvas.getBoundingClientRect();
      const mx = (e.clientX - r.left) * devicePixelRatio, my = (e.clientY - r.top) * devicePixelRatio;
      const k = Math.exp(-e.deltaY * 0.0015);
      this.ox = mx - (mx - this.ox) * k;
      this.oy = my - (my - this.oy) * k;
      this.s *= k;
      this.interact();
    }, { passive: false });
    let drag: { x: number; y: number; image: boolean } | null = null;
    let crop: { grip: Grip; u: number; v: number; c0: Crop } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      if (this.cropState) {
        const grip = this.grip(e.clientX, e.clientY);
        if (grip) {
          const [u, v] = this.toUV(e.clientX, e.clientY);
          crop = { grip, u, v, c0: { ...this.cropState.c } };
          return;
        }
      }
      drag = { x: e.clientX, y: e.clientY, image: this.moveMode || e.shiftKey };
    });
    canvas.addEventListener("pointermove", (e) => {
      if (this.cropState && !drag) {
        if (crop) {
          const [u, v] = this.toUV(e.clientX, e.clientY);
          this.cropState.c = dragCrop(crop.c0, crop.grip, (u - crop.u) * 100, (v - crop.v) * 100);
          this.hooks.crop(this.cropState.c);
          this.render();
        } else canvas.style.cursor = cursorFor(this.grip(e.clientX, e.clientY));
        return;
      }
      if (!drag) return;
      const dx = (e.clientX - drag.x) * devicePixelRatio, dy = (e.clientY - drag.y) * devicePixelRatio;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.image) this.hooks.move(dx / this.s, -dy / this.s);
      else {
        this.ox += dx;
        this.oy += dy;
        this.interact();
      }
    });
    canvas.addEventListener("pointerup", () => {
      if (crop && this.cropState) this.hooks.cropDone(this.cropState.c);
      crop = null;
      if (drag?.image) this.hooks.done();
      drag = null;
    });
    canvas.addEventListener("dblclick", () => this.fit());
  }

  /** Screen point -> the whole image's own 0..1 coordinates (u right, v down). */
  private toUV(clientX: number, clientY: number): [number, number] {
    const f = this.cropState!.full, r = this.canvas.getBoundingClientRect();
    const sx = (clientX - r.left) * devicePixelRatio, sy = (clientY - r.top) * devicePixelRatio;
    const x = (sx - this.ox) / this.s, y = this.drawing!.height - (sy - this.oy) / this.s;
    const a = (f.rot * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
    const dx = x - f.cx, dy = y - f.cy;
    let lx = dx * c + dy * sn;
    const ly = -dx * sn + dy * c;
    if (f.flip) lx = -lx;
    return [lx / f.w + 0.5, 0.5 - ly / f.h];
  }

  /** Which crop edges (or the whole crop) the pointer would drag, if any. */
  private grip(clientX: number, clientY: number): Grip | null {
    if (!this.cropState || !this.drawing) return null;
    const { full: f, c } = this.cropState;
    const [u, v] = this.toUV(clientX, clientY);
    const tu = (9 * devicePixelRatio) / (f.w * this.s), tv = (9 * devicePixelRatio) / (f.h * this.s);
    const u0 = c.l / 100, u1 = 1 - c.r / 100, v0 = c.t / 100, v1 = 1 - c.b / 100;
    const inU = u > u0 - tu && u < u1 + tu, inV = v > v0 - tv && v < v1 + tv;
    const g: Grip = {
      l: inV && Math.abs(u - u0) < tu,
      r: inV && Math.abs(u - u1) < tu,
      t: inU && Math.abs(v - v0) < tv,
      b: inU && Math.abs(v - v1) < tv,
    };
    if (g.l && g.r) g.r = false;
    if (g.t && g.b) g.b = false;
    if (g.l || g.r || g.t || g.b) return g;
    return u > u0 && u < u1 && v > v0 && v < v1 ? { move: true } : null;
  }

  /** Seconds per item (all layers, in order), so the replay runs at the machine's pace. */
  setTimeline(t: number[]) {
    const c = new Float64Array(t.length);
    let a = 0;
    t.forEach((v, i) => (c[i] = a += Math.max(1e-6, v)));
    this.cum = c;
    this.built = -1;
  }

  set(drawing: Drawing, place: Place, img: CanvasImageSource | null, show: Show) {
    const sizeChanged = !this.drawing || this.drawing.width !== drawing.width || this.drawing.height !== drawing.height;
    this.drawing = drawing;
    this.place = place;
    this.img = img;
    this.show = show;
    this.built = -1;
    this.ghost = null;
    this.cache = null;
    if (sizeChanged || !this.fitted) this.fit();
    else this.render();
  }

  /** Show the image somewhere new straight away (while dragging), before the drawing catches up. */
  setPlace(place: Place) {
    this.place = place;
    this.interact();
  }

  /** Show layers moved (or none: null) until the next drawing arrives. */
  setGhost(g: Ghost | null) {
    this.ghost = g;
    this.interact();
  }

  /** Something is moving: draw from the bitmaps, at most once a frame; full quality when it stops. */
  interact() {
    this.fast = true;
    clearTimeout(this.fastTimer);
    this.fastTimer = window.setTimeout(() => { this.fast = false; this.cache = null; this.requestRender(); }, 180);
    this.requestRender();
  }

  requestRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }


  update(show: Show) {
    this.show = show;
    this.render();
  }

  private resize() {
    const p = this.canvas.parentElement!;
    this.canvas.width = Math.max(1, p.clientWidth * devicePixelRatio);
    this.canvas.height = Math.max(1, p.clientHeight * devicePixelRatio);
    if (this.fitted) this.fit();
    else this.render();
  }

  fit() {
    if (!this.drawing) return;
    // Room below for the floating toolbar.
    const W = this.canvas.width, H = this.canvas.height, k = devicePixelRatio, pad = 28 * k, bottom = 64 * k;
    const d = this.drawing;
    this.s = Math.min((W - 2 * pad) / d.width, (H - pad - bottom) / d.height);
    this.ox = (W - d.width * this.s) / 2;
    this.oy = pad + (H - pad - bottom - d.height * this.s) / 2;
    this.fitted = true;
    this.render();
  }

  /** Bring the paths up to `upto`, adding only the new items when it grew. */
  private build() {
    const d = this.drawing!, sh = this.show!;
    const total = d.layers.reduce((a, l) => a + l.items.length, 0);
    const cum = this.cum && this.cum.length === total ? this.cum : null;
    // items finished by now, and how far into the next one (0..1)
    let want = total, frac = 0;
    if (sh.upto < 1) {
      if (cum) {
        const T = cum[total - 1] * sh.upto;
        let lo = 0, hi = total; // first item ending after T
        while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] <= T) lo = m + 1; else hi = m; }
        want = lo;
        const t0 = lo ? cum[lo - 1] : 0;
        if (lo < total) frac = (T - t0) / (cum[lo] - t0);
      } else {
        const x = total * sh.upto;
        want = Math.floor(x);
        frac = x - want;
      }
    }
    this.buildTo(want);
    this.part = want < total && frac > 0 ? this.partial(want, frac) : null;
  }

  /** The item at global index `k`, drawn `f` (0..1) of the way; moves the pen marker there. */
  private partial(k: number, f: number): { li: number; path: Path2D; dots: Path2D } | null {
    const d = this.drawing!;
    let li = 0;
    while (li < d.layers.length && k >= d.layers[li].items.length) k -= d.layers[li++].items.length;
    const L = d.layers[li];
    if (!L) return null;
    const it = L.items[k], path = new Path2D(), dots = new Path2D(), pr = L.width / 2;
    let x0 = k === 0 ? 0 : this.bx, y0 = k === 0 ? 0 : this.by;
    if (it.kind === "line") {
      const p = it.pts;
      if (p.length === 2) {
        dots.moveTo(p[0] + pr, p[1]); dots.arc(p[0], p[1], pr, 0, 2 * Math.PI);
        this.bx = p[0]; this.by = p[1];
        return { li, path, dots };
      }
      let len = 0;
      for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
      let left = len * f;
      path.moveTo(p[0], p[1]);
      x0 = p[0]; y0 = p[1];
      for (let i = 2; i < p.length; i += 2) {
        const seg = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
        if (seg >= left) {
          const u = seg ? left / seg : 0;
          x0 = p[i - 2] + (p[i] - p[i - 2]) * u; y0 = p[i - 1] + (p[i + 1] - p[i - 1]) * u;
          path.lineTo(x0, y0);
          break;
        }
        left -= seg;
        x0 = p[i]; y0 = p[i + 1];
        path.lineTo(x0, y0);
      }
    } else {
      // whole rings first, then the open part of the current one
      const n = it.r.length, x = f * n, full = Math.floor(x);
      for (let j = 0; j < full; j++) {
        const r = it.r[j];
        if (r <= 0) { dots.moveTo(it.cx + pr, it.cy); dots.arc(it.cx, it.cy, pr, 0, 2 * Math.PI); }
        else { path.moveTo(it.cx + r, it.cy); path.arc(it.cx, it.cy, r, 0, 2 * Math.PI); }
      }
      const r = it.r[Math.min(full, n - 1)], a = (x - full) * 2 * Math.PI;
      if (full < n && r > 0) { path.moveTo(it.cx + r, it.cy); path.arc(it.cx, it.cy, r, 0, a); }
      x0 = it.cx + r * Math.cos(a); y0 = it.cy + r * Math.sin(a);
    }
    this.bx = x0; this.by = y0;
    return { li, path, dots };
  }

  /** Add whole items to the paths until `want` of them are in. */
  private buildTo(want: number) {
    const d = this.drawing!;
    if (this.built < 0 || want < this.built) {
      this.ink = d.layers.map(() => new Path2D());
      this.dots = d.layers.map(() => new Path2D());
      this.trav = new Path2D();
      this.built = 0;
      this.bx = this.by = 0;
      this.lastEnd = null;
    }
    if (this.lastEnd) { this.bx = this.lastEnd[0]; this.by = this.lastEnd[1]; } // undo the partial item's marker
    if (want === this.built) return;
    let base = 0;
    for (let li = 0; li < d.layers.length; li++) {
      const L = d.layers[li], ink = this.ink[li], dots = this.dots[li], trav = this.trav;
      const pr = L.width / 2;
      const from = Math.max(0, this.built - base), to = Math.min(L.items.length, want - base);
      for (let i = from; i < to; i++) {
        const it = L.items[i];
        if (i === 0) { this.bx = 0; this.by = 0; } // each pen starts from the origin
        if (it.kind === "line") {
          const p = it.pts;
          trav.moveTo(this.bx, this.by); trav.lineTo(p[0], p[1]);
          if (p.length === 2) { dots.moveTo(p[0] + pr, p[1]); dots.arc(p[0], p[1], pr, 0, 2 * Math.PI); }
          else {
            ink.moveTo(p[0], p[1]);
            for (let k = 2; k < p.length; k += 2) ink.lineTo(p[k], p[k + 1]);
          }
          this.bx = p[p.length - 2]; this.by = p[p.length - 1];
        } else {
          trav.moveTo(this.bx, this.by); trav.lineTo(it.cx + it.r[0], it.cy);
          for (const r of it.r) {
            if (r <= 0) { dots.moveTo(it.cx + pr, it.cy); dots.arc(it.cx, it.cy, pr, 0, 2 * Math.PI); }
            else { ink.moveTo(it.cx + r, it.cy); ink.arc(it.cx, it.cy, r, 0, 2 * Math.PI); }
          }
          this.bx = it.cx + it.r[it.r.length - 1]; this.by = it.cy;
        }
      }
      base += L.items.length;
    }
    this.built = want;
    this.lastEnd = [this.bx, this.by];
  }
  private lastEnd: [number, number] | null = null;

  /** The ink (and pen-up moves) into a bitmap the size of the paper, at most ~8 Mpx. */
  private paint(layers: (li: number) => boolean, travel: boolean): HTMLCanvasElement {
    const d = this.drawing!;
    const sc = Math.min(this.s, Math.sqrt(8e6 / (d.width * d.height)));
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.ceil(d.width * sc));
    cv.height = Math.max(1, Math.ceil(d.height * sc));
    const c = cv.getContext("2d")!;
    c.setTransform(sc, 0, 0, -sc, 0, d.height * sc);
    c.lineCap = "round";
    c.lineJoin = "round";
    d.layers.forEach((L, li) => {
      if (!this.ink[li] || !layers(li)) return;
      c.strokeStyle = L.color;
      c.fillStyle = L.color;
      c.lineWidth = L.width;
      c.stroke(this.ink[li]);
      c.fill(this.dots[li]);
    });
    if (travel) {
      c.strokeStyle = "rgba(190,60,40,.55)";
      c.lineWidth = Math.max(1 / sc, 0.05);
      c.stroke(this.trav);
    }
    return cv;
  }

  private drawCached(H: number) {
    const c = this.ctx, d = this.drawing!, s = this.s, g = this.ghost;
    const moves = (li: number) => !!g && (!g.layers || g.layers.has(li));
    const key = `${this.built}|${g ? [...(g.layers ?? ["all"])].join(",") : "-"}|${this.show!.travel}`;
    if (!this.cache || this.cache.key !== key) {
      this.cache = {
        still: this.paint((li) => !moves(li), this.show!.travel && !g),
        moving: g ? this.paint(moves, false) : null,
        key,
      };
    }
    // paper mm with y down from the paper's top edge, in screen pixels
    c.setTransform(s, 0, 0, s, this.ox, this.oy);
    c.drawImage(this.cache.still, 0, 0, d.width, H);
    if (g && this.cache.moving) {
      const cv = H - g.cy;
      c.translate(g.cx + g.dx, cv - g.dy);
      c.scale(g.k, g.k);
      c.translate(-g.cx, -cv);
      c.drawImage(this.cache.moving, 0, 0, d.width, H);
    }
  }

  /** Crop mode: the whole image, the part cut off darkened, the crop frame and its grips. */
  private drawCrop(H: number) {
    const c = this.ctx, s = this.s, dpr = devicePixelRatio;
    const { full: f, img, c: cr } = this.cropState!;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.translate(this.ox + f.cx * s, this.oy + (H - f.cy) * s);
    c.rotate((-f.rot * Math.PI) / 180);
    if (f.flip) c.scale(-1, 1);
    const W = f.w * s, Hh = f.h * s, x0 = -W / 2, y0 = -Hh / 2;
    c.globalAlpha = 0.9;
    c.drawImage(img, x0, y0, W, Hh);
    c.globalAlpha = 1;
    const cx0 = x0 + (W * cr.l) / 100, cx1 = x0 + W * (1 - cr.r / 100);
    const cy0 = y0 + (Hh * cr.t) / 100, cy1 = y0 + Hh * (1 - cr.b / 100);
    c.beginPath();
    c.rect(x0, y0, W, Hh);
    c.rect(cx0, cy0, cx1 - cx0, cy1 - cy0);
    c.fillStyle = "rgba(25,20,15,.62)";
    c.fill("evenodd");
    c.strokeStyle = "#fff";
    c.lineWidth = 1.5 * dpr;
    c.strokeRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
    // thirds, as in photo editors
    c.strokeStyle = "rgba(255,255,255,.35)";
    c.lineWidth = dpr;
    c.beginPath();
    for (const k of [1 / 3, 2 / 3]) {
      c.moveTo(cx0 + (cx1 - cx0) * k, cy0); c.lineTo(cx0 + (cx1 - cx0) * k, cy1);
      c.moveTo(cx0, cy0 + (cy1 - cy0) * k); c.lineTo(cx1, cy0 + (cy1 - cy0) * k);
    }
    c.stroke();
    const g = 7 * dpr;
    c.fillStyle = "#fff";
    c.strokeStyle = "#27346b";
    for (const x of [cx0, (cx0 + cx1) / 2, cx1])
      for (const y of [cy0, (cy0 + cy1) / 2, cy1]) {
        if (x === (cx0 + cx1) / 2 && y === (cy0 + cy1) / 2) continue;
        c.fillRect(x - g / 2, y - g / 2, g, g);
        c.strokeRect(x - g / 2, y - g / 2, g, g);
      }
    c.restore();
  }

  /** Items fully drawn at the current replay position (index of the one in progress). */
  get doneItems(): number {
    return Math.max(0, this.built);
  }

  /** Where the pen is now (paper mm), for the animation's marker. */
  penAt(): [number, number] {
    return [this.bx, this.by];
  }

  render() {
    const c = this.ctx, d = this.drawing, sh = this.show;
    const dpr = devicePixelRatio;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!d || !sh) return;
    this.build();
    const s = this.s, H = d.height;
    // paper
    c.fillStyle = "rgba(40,30,20,.18)";
    c.fillRect(this.ox + 4, this.oy + 6, d.width * s, d.height * s);
    c.fillStyle = "#fffdf8";
    c.fillRect(this.ox, this.oy, d.width * s, d.height * s);
    // the image as placed: faint picture (optional) and its frame, which may run off the paper
    if (this.place) {
      const p = this.place;
      c.save();
      c.translate(this.ox + p.cx * s, this.oy + (H - p.cy) * s);
      c.rotate((-p.rot * Math.PI) / 180);
      if (p.flip) c.scale(-1, 1);
      if (sh.image && this.img) {
        c.globalAlpha = 0.28;
        c.drawImage(this.img, (-p.w / 2) * s, (-p.h / 2) * s, p.w * s, p.h * s);
        c.globalAlpha = 1;
      }
      c.setLineDash([6 * dpr, 4 * dpr]);
      c.strokeStyle = this.moveMode ? "rgba(70,110,230,.95)" : "rgba(150,160,210,.55)";
      c.lineWidth = (this.moveMode ? 1.5 : 1) * dpr;
      c.strokeRect((-p.w / 2) * s, (-p.h / 2) * s, p.w * s, p.h * s);
      c.restore();
    }
    // margin
    const m = Math.min(sh.margin, d.width / 2, d.height / 2);
    c.setLineDash([4 * dpr, 4 * dpr]);
    c.strokeStyle = "rgba(60,70,140,.35)";
    c.lineWidth = dpr;
    c.strokeRect(this.ox + m * s, this.oy + m * s, (d.width - 2 * m) * s, (d.height - 2 * m) * s);
    c.setLineDash([]);
    if ((this.fast || this.ghost) && !this.marker && !this.cropState) {
      this.drawCached(H);
      c.setTransform(1, 0, 0, 1, 0, 0);
      return;
    }
    // ink, in paper mm (Y up)
    c.setTransform(s, 0, 0, -s, this.ox, this.oy + H * s);
    c.lineCap = "round";
    c.lineJoin = "round";
    d.layers.forEach((L, li) => {
      if (!this.ink[li]) return;
      c.strokeStyle = L.color;
      c.fillStyle = L.color;
      c.lineWidth = L.width;
      c.stroke(this.ink[li]);
      c.fill(this.dots[li]);
      if (this.part?.li === li) { c.stroke(this.part.path); c.fill(this.part.dots); }
    });
    if (this.cropState) this.drawCrop(H);
    if (this.marker) {
      c.beginPath();
      c.arc(this.bx, this.by, 6 / s, 0, 2 * Math.PI);
      c.lineWidth = 2 / s;
      c.strokeStyle = "rgba(200,70,40,.9)";
      c.stroke();
    }
    if (sh.travel) {
      c.strokeStyle = "rgba(190,60,40,.55)";
      c.lineWidth = Math.max(1 / s, 0.05);
      c.stroke(this.trav);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
  }
}

/** The crop after dragging `grip` by du, dv (% of the whole image). At least 5 % stays. */
function dragCrop(c0: Crop, g: Grip, du: number, dv: number): Crop {
  const c = { ...c0 };
  const lim = (v: number, max: number) => Math.min(max, Math.max(0, v));
  if (g.move) {
    const mu = Math.min(Math.max(du, -c0.l), c0.r), mv = Math.min(Math.max(dv, -c0.t), c0.b);
    c.l = c0.l + mu; c.r = c0.r - mu; c.t = c0.t + mv; c.b = c0.b - mv;
  }
  if (g.l) c.l = lim(c0.l + du, 95 - c0.r);
  if (g.r) c.r = lim(c0.r - du, 95 - c0.l);
  if (g.t) c.t = lim(c0.t + dv, 95 - c0.b);
  if (g.b) c.b = lim(c0.b - dv, 95 - c0.t);
  for (const k of ["l", "r", "t", "b"] as const) c[k] = Math.round(c[k] * 10) / 10;
  return c;
}

function cursorFor(g: Grip | null): string {
  if (!g) return "grab";
  if (g.move) return "move";
  if ((g.l || g.r) && (g.t || g.b)) return (g.l && g.t) || (g.r && g.b) ? "nwse-resize" : "nesw-resize";
  return g.l || g.r ? "ew-resize" : "ns-resize";
}
