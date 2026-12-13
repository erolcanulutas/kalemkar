// Real-scale preview of the paper and the pen paths. Wheel zooms to the pointer, drag pans,
// double-click fits. In move mode (or with Shift held) dragging moves the image and the
// wheel scales it.

import type { Drawing, Place } from "./core/types";

export interface Show {
  upto: number; // 0..1 of all items, in drawing order (layer after layer)
  travel: boolean;
  image: boolean;
  margin: number;
}

export interface MoveHooks {
  move(dxMm: number, dyMm: number): void;
  scale(factor: number): void;
  done(): void;
}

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
      this.render();
    }, { passive: false });
    let drag: { x: number; y: number; image: boolean } | null = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY, image: this.moveMode || e.shiftKey };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = (e.clientX - drag.x) * devicePixelRatio, dy = (e.clientY - drag.y) * devicePixelRatio;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.image) this.hooks.move(dx / this.s, -dy / this.s);
      else {
        this.ox += dx;
        this.oy += dy;
        this.render();
      }
    });
    canvas.addEventListener("pointerup", () => {
      if (drag?.image) this.hooks.done();
      drag = null;
    });
    canvas.addEventListener("dblclick", () => this.fit());
  }

  set(drawing: Drawing, place: Place, img: CanvasImageSource | null, show: Show) {
    const sizeChanged = !this.drawing || this.drawing.width !== drawing.width || this.drawing.height !== drawing.height;
    this.drawing = drawing;
    this.place = place;
    this.img = img;
    this.show = show;
    this.built = -1;
    if (sizeChanged || !this.fitted) this.fit();
    else this.render();
  }

  /** Show the image somewhere new straight away (while dragging), before the drawing catches up. */
  setPlace(place: Place) {
    this.place = place;
    this.render();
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
    const want = Math.round(total * sh.upto);
    if (this.built < 0 || want < this.built) {
      this.ink = d.layers.map(() => new Path2D());
      this.dots = d.layers.map(() => new Path2D());
      this.trav = new Path2D();
      this.built = 0;
      this.bx = this.by = 0;
    }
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
    });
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
