// Real-scale preview of the paper and the pen paths. Wheel zooms to the pointer,
// drag pans, double-click fits.

import type { Drawing, Place } from "./core/types";

export interface Show {
  penWidth: number;
  penColor: string;
  upto: number; // 0..1 of the items, in drawing order
  travel: boolean;
  image: boolean;
  margin: number;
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
  private ink = new Path2D();
  private dots = new Path2D();
  private trav = new Path2D();
  private builtFor = "";

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const mx = (e.clientX - r.left) * devicePixelRatio, my = (e.clientY - r.top) * devicePixelRatio;
      const k = Math.exp(-e.deltaY * 0.0015);
      this.ox = mx - (mx - this.ox) * k;
      this.oy = my - (my - this.oy) * k;
      this.s *= k;
      this.render();
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      this.ox += (e.clientX - drag.x) * devicePixelRatio;
      this.oy += (e.clientY - drag.y) * devicePixelRatio;
      drag = { x: e.clientX, y: e.clientY };
      this.render();
    });
    canvas.addEventListener("pointerup", () => (drag = null));
    canvas.addEventListener("dblclick", () => this.fit());
  }

  set(drawing: Drawing, place: Place, img: CanvasImageSource | null, show: Show) {
    const sizeChanged = !this.drawing || this.drawing.width !== drawing.width || this.drawing.height !== drawing.height;
    this.drawing = drawing;
    this.place = place;
    this.img = img;
    this.show = show;
    this.builtFor = "";
    if (sizeChanged || !this.fitted) this.fit();
    else this.render();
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

  private build() {
    const d = this.drawing!, sh = this.show!;
    const key = `${sh.upto}|${sh.penWidth}`;
    if (key === this.builtFor) return;
    this.builtFor = key;
    const ink = new Path2D(), dots = new Path2D(), trav = new Path2D();
    const last = Math.round(d.items.length * sh.upto);
    const pr = sh.penWidth / 2;
    let px = 0, py = 0;
    for (let i = 0; i < last; i++) {
      const it = d.items[i];
      if (it.kind === "line") {
        const p = it.pts;
        trav.moveTo(px, py); trav.lineTo(p[0], p[1]);
        if (p.length === 2) { dots.moveTo(p[0] + pr, p[1]); dots.arc(p[0], p[1], pr, 0, 2 * Math.PI); }
        else {
          ink.moveTo(p[0], p[1]);
          for (let k = 2; k < p.length; k += 2) ink.lineTo(p[k], p[k + 1]);
        }
        px = p[p.length - 2]; py = p[p.length - 1];
      } else {
        trav.moveTo(px, py); trav.lineTo(it.cx + it.r[0], it.cy);
        for (const r of it.r) {
          if (r <= 0) { dots.moveTo(it.cx + pr, it.cy); dots.arc(it.cx, it.cy, pr, 0, 2 * Math.PI); }
          else { ink.moveTo(it.cx + r, it.cy); ink.arc(it.cx, it.cy, r, 0, 2 * Math.PI); }
        }
        px = it.cx + it.r[it.r.length - 1]; py = it.cy;
      }
    }
    this.ink = ink; this.dots = dots; this.trav = trav;
  }

  render() {
    const c = this.ctx, d = this.drawing, sh = this.show;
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
    if (sh.image && this.img && this.place) {
      const p = this.place;
      c.globalAlpha = 0.28;
      c.drawImage(this.img, this.ox + p.x * s, this.oy + (H - p.y - p.h) * s, p.w * s, p.h * s);
      c.globalAlpha = 1;
    }
    // margin
    const m = Math.min(sh.margin, d.width / 2, d.height / 2);
    c.setLineDash([4 * devicePixelRatio, 4 * devicePixelRatio]);
    c.strokeStyle = "rgba(60,70,140,.35)";
    c.lineWidth = devicePixelRatio;
    c.strokeRect(this.ox + m * s, this.oy + m * s, (d.width - 2 * m) * s, (d.height - 2 * m) * s);
    c.setLineDash([]);
    // ink, in paper mm (Y up)
    c.setTransform(s, 0, 0, -s, this.ox, this.oy + H * s);
    c.lineCap = "round";
    c.lineJoin = "round";
    c.strokeStyle = sh.penColor;
    c.fillStyle = sh.penColor;
    c.lineWidth = sh.penWidth;
    c.stroke(this.ink);
    c.fill(this.dots);
    if (sh.travel) {
      c.strokeStyle = "rgba(190,60,40,.55)";
      c.lineWidth = Math.max(1 / s, 0.05);
      c.stroke(this.trav);
    }
    c.setTransform(1, 0, 0, 1, 0, 0);
  }
}
