import "./style.css";
import { DEFAULTS, PAPERS, drawArea, fitScale, paperSize, placeImage, type Settings } from "./core/settings";
import { EXT, stats, writeFrame, writeGcode, writePenTest, writeSvg, type Stats } from "./core/output";
import { INFO } from "./info";
import type { Drawing, Place } from "./core/types";
import { Preview, type Show } from "./preview";
import { loadImage, loadSettings, saveImage, saveSettings } from "./store";
import Gen from "./worker?worker";

const S: Settings = loadSettings();
const view = { upto: 1, travel: false, image: false };

// ---------- layout ----------

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="top">
    <div class="brand"><span class="mark"></span><h1>Kalemkâr</h1><span class="sub">pen-plotter art for CNC</span></div>
    <div class="actions">
      <button class="btn" id="dl-svg">SVG</button>
      <button class="btn primary" id="dl-gcode">G-code</button>
    </div>
  </header>
  <aside class="panel" id="panel"></aside>
  <section class="stage" id="stage">
    <canvas id="cv"></canvas>
    <div class="busy" id="busy">Drawing…</div>
    <div class="drop" id="drop">Drop an image</div>
    <div class="tools">
      <label class="chk"><input type="checkbox" id="v-image" /> Image</label>
      <label class="chk"><input type="checkbox" id="v-travel" /> Pen-up moves</label>
      <label class="scrub">Progress <input type="range" id="v-upto" min="0" max="1000" value="1000" /></label>
      <button class="btn small" id="v-move" title="Drag to move the image, wheel to scale it (or hold Shift)">Move image</button>
      <button class="btn small" id="v-fit">Fit</button>
    </div>
  </section>
  <footer class="stats" id="stats"></footer>
`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $("panel");
const preview = new Preview($<HTMLCanvasElement>("cv"), {
  move(dx, dy) {
    S.image.dx += dx;
    S.image.dy += dy;
    livePlace();
  },
  scale(f) {
    S.image.scale = Math.min(1000, Math.max(5, S.image.scale * f));
    livePlace();
  },
  done() {
    changed();
  },
});
/** Move the image frame in the preview at once; the drawing follows when the worker is done. */
function livePlace() {
  if (!imgW) return;
  updaters.forEach((u) => u());
  preview.setPlace(placeImage(S, imgW, imgH));
  saveSettings(S);
  clearTimeout(regenTimer);
  regenTimer = window.setTimeout(run, 150);
}

// ---------- form helpers ----------

type Updater = () => void;
const updaters: Updater[] = [];
let regenTimer = 0;

function get(path: string): any {
  return path.split(".").reduce((o: any, k) => o[k], S);
}
function set(path: string, v: any) {
  const ks = path.split(".");
  const last = ks.pop()!;
  ks.reduce((o: any, k) => o[k], S)[last] = v;
}
function changed(regen = true) {
  saveSettings(S);
  updaters.forEach((u) => u());
  if (regen) {
    clearTimeout(regenTimer);
    regenTimer = window.setTimeout(run, 200);
  } else drawPreview();
}

function section(title: string, cls = "", info = ""): HTMLElement {
  const d = document.createElement("details");
  d.open = true;
  d.className = "sec " + cls;
  d.innerHTML = `<summary><span>${title}</span></summary><div class="body"></div>`;
  const ib = infoButton(info);
  if (ib) d.querySelector("summary span")!.append(ib);
  panel.append(d);
  return d.querySelector(".body")!;
}

const tip = document.createElement("div");
tip.className = "tip";
tip.setAttribute("role", "tooltip");
document.body.append(tip);
let tipFor: HTMLElement | null = null;
function showTip(b: HTMLElement) {
  tipFor = b;
  tip.textContent = b.dataset.info!;
  tip.classList.add("on");
  const r = b.getBoundingClientRect();
  const w = Math.min(320, window.innerWidth - 16);
  tip.style.width = `${w}px`;
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left - 12))}px`;
  const below = r.bottom + 8;
  tip.style.top = `${below}px`;
  const h = tip.offsetHeight;
  if (below + h > window.innerHeight - 8) tip.style.top = `${Math.max(8, r.top - h - 8)}px`;
}
function hideTip() {
  tipFor = null;
  tip.classList.remove("on");
}
document.addEventListener("click", (e) => { if (tipFor && !(e.target as HTMLElement).closest(".info")) hideTip(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideTip(); });
panel.addEventListener("scroll", hideTip);

/** The ⓘ button: hover or focus shows the text, click pins it. */
function infoButton(key: string): HTMLElement | null {
  const text = INFO[key];
  if (!text) return null;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "info";
  b.textContent = "i";
  b.dataset.info = text;
  b.setAttribute("aria-label", "About this setting");
  b.addEventListener("mouseenter", () => showTip(b));
  b.addEventListener("mouseleave", () => { if (!b.classList.contains("pinned")) hideTip(); });
  b.addEventListener("focus", () => showTip(b));
  b.addEventListener("blur", () => { b.classList.remove("pinned"); hideTip(); });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    b.classList.toggle("pinned");
    if (b.classList.contains("pinned")) showTip(b);
    else hideTip();
  });
  return b;
}

function row(parent: HTMLElement, label: string, input: HTMLElement, hint = "", info = ""): HTMLElement {
  const r = document.createElement("label");
  r.className = "row";
  r.innerHTML = `<span class="lbl">${label}</span>`;
  const ib = infoButton(info);
  if (ib) r.querySelector(".lbl")!.append(ib);
  r.append(input);
  if (hint) {
    const h = document.createElement("span");
    h.className = "hint";
    h.textContent = hint;
    r.append(h);
  }
  parent.append(r);
  return r;
}

function num(parent: HTMLElement, label: string, path: string, o: { min?: number; max?: number; step?: number; unit?: string; hint?: string; onSet?: () => void; regen?: boolean } = {}) {
  const wrap = document.createElement("span");
  wrap.className = "num";
  const i = document.createElement("input");
  i.type = "number";
  if (o.min !== undefined) i.min = String(o.min);
  if (o.max !== undefined) i.max = String(o.max);
  i.step = String(o.step ?? "any");
  wrap.append(i);
  if (o.unit) wrap.insertAdjacentHTML("beforeend", `<em>${o.unit}</em>`);
  i.addEventListener("change", () => {
    let v = parseFloat(i.value);
    if (!isFinite(v)) v = get(path);
    if (o.min !== undefined) v = Math.max(o.min, v);
    if (o.max !== undefined) v = Math.min(o.max, v);
    set(path, v);
    o.onSet?.();
    changed(o.regen ?? true);
  });
  updaters.push(() => { if (document.activeElement !== i) i.value = String(+get(path).toFixed(3)); });
  return row(parent, label, wrap, o.hint, path);
}

function slider(parent: HTMLElement, label: string, path: string, min: number, max: number, step: number, fmt = (v: number) => String(v)) {
  const wrap = document.createElement("span");
  wrap.className = "slide";
  const i = document.createElement("input");
  i.type = "range";
  Object.assign(i, { min, max, step });
  const out = document.createElement("output");
  wrap.append(i, out);
  i.addEventListener("input", () => { set(path, parseFloat(i.value)); out.textContent = fmt(+i.value); changed(); });
  i.addEventListener("dblclick", () => { set(path, path.split(".").reduce((o: any, k) => o[k], DEFAULTS)); changed(); });
  updaters.push(() => { i.value = String(get(path)); out.textContent = fmt(get(path)); });
  return row(parent, label, wrap, "", path);
}

function select(parent: HTMLElement, label: string, path: string, opts: [string, string][], o: { onSet?: () => void; regen?: boolean; hint?: string } = {}) {
  const s = document.createElement("select");
  s.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  s.addEventListener("change", () => {
    const cur = get(path);
    set(path, typeof cur === "boolean" ? s.value === "true" : s.value);
    o.onSet?.();
    changed(o.regen ?? true);
  });
  updaters.push(() => (s.value = String(get(path))));
  return row(parent, label, s, o.hint, path);
}

function check(parent: HTMLElement, label: string, path: string, o: { regen?: boolean; hint?: string } = {}) {
  const i = document.createElement("input");
  i.type = "checkbox";
  i.addEventListener("change", () => { set(path, i.checked); changed(o.regen ?? true); });
  updaters.push(() => (i.checked = !!get(path)));
  const r = row(parent, label, i, o.hint, path);
  r.classList.add("row-check");
  return r;
}

function color(parent: HTMLElement, label: string, path: string) {
  const i = document.createElement("input");
  i.type = "color";
  i.addEventListener("input", () => { set(path, i.value); changed(false); });
  updaters.push(() => (i.value = get(path)));
  return row(parent, label, i, "", path);
}

function buttons(parent: HTMLElement, label: string, list: [string, () => void, string?][], info = "") {
  const wrap = document.createElement("span");
  wrap.className = "btns";
  for (const [text, fn, title] of list) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn small";
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener("click", (e) => { e.preventDefault(); fn(); changed(); });
    wrap.append(b);
  }
  return row(parent, label, wrap, "", info);
}

// ---------- panel ----------

{
  const b = section("Image");
  const open = document.createElement("label");
  open.className = "open";
  open.innerHTML = `<input id="file" type="file" accept="image/*" hidden /><b>Open image…</b><span id="img-info">or drop one on the preview</span>`;
  b.append(open);
  slider(b, "Size", "image.scale", 10, 400, 1, (v) => `${Math.round(v)}%`);
  buttons(b, "", [
    ["Fit", () => { S.image.scale = imgW ? fitScale(S, imgW, imgH, false) : 100; S.image.dx = S.image.dy = 0; }, "whole image inside the margins"],
    ["Fill", () => { S.image.scale = imgW ? fitScale(S, imgW, imgH, true) : 100; S.image.dx = S.image.dy = 0; }, "cover the whole area; the rest is cut at the margins"],
    ["Centre", () => { S.image.dx = S.image.dy = 0; }],
  ], "fit");
  num(b, "Move X", "image.dx", { step: 1, unit: "mm", hint: "from the paper's centre; or use Move image on the preview" });
  num(b, "Move Y", "image.dy", { step: 1, unit: "mm" });
  slider(b, "Rotate", "image.rot", -180, 180, 1, (v) => `${v}°`);
  buttons(b, "", [
    ["⟲ 90°", () => { S.image.rot = ((S.image.rot + 90 + 540) % 360) - 180; }],
    ["⟳ 90°", () => { S.image.rot = ((S.image.rot - 90 + 540) % 360) - 180; }],
    ["0°", () => { S.image.rot = 0; }],
  ]);
  check(b, "Mirror", "image.flip");
}
{
  const b = section("Tone");
  slider(b, "Brightness", "image.brightness", -100, 100, 1);
  slider(b, "Contrast", "image.contrast", -100, 100, 1);
  slider(b, "Gamma", "image.gamma", 0.3, 3, 0.05, (v) => v.toFixed(2));
  check(b, "Invert", "image.invert", { hint: "for white pen on dark paper" });
}
{
  const b = section("Paper");
  const opts: [string, string][] = PAPERS.map((p) => [p.id, `${p.label} · ${+p.w.toFixed(1)}×${+p.h.toFixed(1)}`]);
  opts.push(["custom", "Custom size"]);
  select(b, "Size", "paper.preset", opts, {
    onSet: () => {
      const p = PAPERS.find((q) => q.id === S.paper.preset);
      if (p) { S.paper.w = p.w; S.paper.h = p.h; }
    },
  });
  const toCustom = () => { S.paper.preset = "custom"; };
  num(b, "Width", "paper.w", { min: 10, max: 5000, unit: "mm", onSet: toCustom });
  num(b, "Height", "paper.h", { min: 10, max: 5000, unit: "mm", onSet: toCustom });
  select(b, "Orientation", "paper.landscape", [["false", "Portrait"], ["true", "Landscape"]]);
  num(b, "Margin", "paper.margin", { min: 0, max: 500, unit: "mm" });
}
{
  const b = section("Style", "", "style");
  const pick = document.createElement("div");
  pick.className = "styles";
  const styles: [Settings["style"], string, string][] = [
    ["halftone", "Halftone", "Dots on a grid, bigger where darker"],
    ["hatch", "Hatching", "Straight lines, crossing where darker"],
    ["squiggle", "Squiggle", "Wavy lines, stronger where darker"],
    ["outline", "Outline", "Contour lines or the image's edges"],
  ];
  for (const [id, name, desc] of styles) {
    const btn = document.createElement("button");
    btn.className = "style-btn";
    btn.innerHTML = `<i class="ico ico-${id}"></i><b>${name}</b><span>${desc}</span>`;
    btn.addEventListener("click", () => { S.style = id; changed(); });
    updaters.push(() => btn.classList.toggle("on", S.style === id));
    pick.append(btn);
  }
  b.append(pick);

  const ht = document.createElement("div");
  num(ht, "Cell size", "halftone.cell", { min: 0.3, max: 50, step: 0.1, unit: "mm", hint: "distance between dot centres" });
  num(ht, "Grid angle", "halftone.angle", { min: -180, max: 180, step: 1, unit: "°" });
  select(ht, "Dots", "halftone.fill", [["solid", "Filled (rings)"], ["circle", "Outline circle only"]]);
  num(ht, "Smallest dot", "halftone.minDot", { min: 0, max: 50, step: 0.05, unit: "mm", hint: "lighter dots are left out" });
  num(ht, "Ring spacing", "halftone.overlap", { min: 0.3, max: 2, step: 0.05, unit: "× pen", hint: "below 1 the rings overlap: solid dots" });
  const hh = document.createElement("div");
  num(hh, "Line spacing", "hatch.spacing", { min: 0.2, max: 20, step: 0.1, unit: "mm" });
  num(hh, "Layers", "hatch.layers", { min: 1, max: 4, step: 1, hint: "each layer adds a direction for darker tones" });
  num(hh, "Angle", "hatch.angle", { min: -180, max: 180, step: 1, unit: "°" });
  num(hh, "Shortest line", "hatch.minLen", { min: 0, max: 50, step: 0.1, unit: "mm" });
  const sq = document.createElement("div");
  select(sq, "Path", "squiggle.path", [["lines", "Straight lines"], ["spiral", "Spiral from the centre"], ["circles", "Circles round the centre"]]);
  const sqAngle = num(sq, "Direction", "squiggle.angle", { min: -180, max: 180, step: 1, unit: "°" });
  const sqDirs = buttons(sq, "", [["—", () => { S.squiggle.angle = 0; }, "horizontal"], ["|", () => { S.squiggle.angle = 90; }, "vertical"], ["/", () => { S.squiggle.angle = 45; }, "45°"], ["\\", () => { S.squiggle.angle = -45; }, "−45°"]]);
  num(sq, "Line spacing", "squiggle.spacing", { min: 0.3, max: 30, step: 0.1, unit: "mm" });
  num(sq, "Wave in black", "squiggle.minWave", { min: 0.2, max: 50, step: 0.1, unit: "mm", hint: "wavelength in the darkest parts" });
  num(sq, "Wave in white", "squiggle.maxWave", { min: 0.2, max: 100, step: 0.1, unit: "mm" });
  check(sq, "Lift in white", "squiggle.liftInWhite", { hint: "no flat lines through empty areas" });
  const ol = document.createElement("div");
  select(ol, "Lines", "outline.mode", [["levels", "Contours of tone (like a map)"], ["edges", "Edges of shapes"]]);
  const olLevels = num(ol, "Levels", "outline.levels", { min: 1, max: 20, step: 1, hint: "one line per tone step" });
  const olEdges = num(ol, "Edge amount", "outline.edges", { min: 1, max: 60, step: 1, unit: "%", hint: "more finds fainter edges" });
  num(ol, "Smoothing", "outline.smooth", { min: 0, max: 10, step: 0.1, unit: "mm", hint: "blurs the image first: fewer, calmer lines" });
  num(ol, "Detail", "outline.detail", { min: 0.1, max: 5, step: 0.05, unit: "mm", hint: "grid step; smaller follows the image closer" });
  num(ol, "Shortest line", "outline.minLen", { min: 0, max: 100, step: 0.5, unit: "mm" });
  b.append(ht, hh, sq, ol);
  updaters.push(() => {
    ht.hidden = S.style !== "halftone";
    hh.hidden = S.style !== "hatch";
    sq.hidden = S.style !== "squiggle";
    ol.hidden = S.style !== "outline";
    sqAngle.hidden = sqDirs.hidden = S.squiggle.path !== "lines";
    olLevels.hidden = S.outline.mode !== "levels";
    olEdges.hidden = S.outline.mode !== "edges";
  });
}
{
  const b = section("Pen");
  num(b, "Tip width", "pen.width", { min: 0.05, max: 10, step: 0.05, unit: "mm", hint: "the line it really draws" });
  color(b, "Preview color", "pen.color");
}
{
  const b = section("Machine & G-code");
  select(b, "Output", "machine.dialect", [["mach3", "Mach3 (.tap)"], ["grbl", "GRBL (.nc)"], ["generic", "Generic (.gcode)"]], { regen: false });
  num(b, "Pen down Z", "machine.zDown", { min: -20, max: 20, step: 0.1, unit: "mm", hint: "Z0 = pen tip just touching the paper. A little below 0 presses a spring-loaded holder.", regen: false });
  num(b, "Pen up Z", "machine.zUp", { min: 0, max: 50, step: 0.1, unit: "mm", hint: "every dot lifts the pen: keep it low on flat paper", regen: false });
  num(b, "Draw feed", "machine.feed", { min: 10, max: 50000, step: 50, unit: "mm/min", regen: false });
  num(b, "Pen-down feed", "machine.zFeed", { min: 10, max: 20000, step: 50, unit: "mm/min", regen: false });
  num(b, "Rapid speed", "machine.rapid", { min: 10, max: 50000, step: 100, unit: "mm/min", hint: "your machine's G0 speed, for the time estimate", regen: false });
  select(b, "X0 Y0", "machine.origin", [["corner", "Paper bottom-left corner"], ["center", "Paper centre"]], { regen: false });
  select(b, "At the end", "machine.park", [["origin", "Return to X0 Y0"], ["stay", "Stay where it ends"]], { regen: false });
  check(b, "Circles as arcs", "machine.arcs", { hint: "G2 full circles: much smaller files", regen: false });
  num(b, "Work area X", "machine.workX", { min: 0, max: 10000, unit: "mm", hint: "0 = don't check", regen: false });
  num(b, "Work area Y", "machine.workY", { min: 0, max: 10000, unit: "mm", regen: false });
  num(b, "Pause every", "machine.pauseMin", { min: 0, max: 1000, step: 5, unit: "min", hint: "M0 to check the pen; 0 = never", regen: false });
  const reset = document.createElement("button");
  reset.className = "btn small ghost";
  reset.textContent = "Reset all settings";
  reset.addEventListener("click", () => {
    if (!confirm("Reset every setting to its default?")) return;
    Object.assign(S, structuredClone(DEFAULTS));
    changed();
  });
  b.append(reset);
}

{
  const b = section("Before you draw");
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = "Two small G-code files to run first, with the same settings as the drawing.";
  b.append(p);
  buttons(b, "Frame", [["Download air run", () => {
    if (!result) return;
    download(writeFrame(result.drawing, S, `Kalemkar - frame - ${baseName()}`), `${baseName()}-frame.${EXT[S.machine.dialect]}`, "text/plain");
  }]], "frame");
  buttons(b, "Pen pressure", [["Download test", () => {
    const { w, h } = paperSize(S);
    const t = writePenTest(S, drawArea(S), { width: w, height: h }, "Kalemkar - pen pressure test");
    download(t.text, `pen-test.${EXT[S.machine.dialect]}`, "text/plain");
  }]], "pentest");
  num(b, "Test step", "machine.testStep", { min: 0.05, max: 2, step: 0.05, unit: "mm", regen: false });
}

// ---------- image ----------

const worker = new Gen();
let runId = 0;
let imgBitmap: ImageBitmap | HTMLCanvasElement | null = null;
let imgName = "";
let imgW = 0;
let imgH = 0;
let result: { drawing: Drawing; place: Place; stats: Stats; ms: number } | null = null;

async function useImage(src: Blob | HTMLCanvasElement, name: string) {
  const bmp = src instanceof Blob ? await createImageBitmap(src) : src;
  const max = 1600;
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4] / 255, gg = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255;
    lum[i] = 0.2126 * r ** 2.2 + 0.7152 * gg ** 2.2 + 0.0722 * b ** 2.2; // linear light
    lum[i] = lum[i] ** (1 / 2.2);
  }
  worker.postMessage({ type: "image", lum, w, h }, [lum.buffer]);
  imgW = w;
  imgH = h;
  imgBitmap = bmp;
  imgName = name;
  $("img-info").textContent = `${name} · ${bmp.width}×${bmp.height} px`;
  run();
}

/** A test card for the first visit: a gradient strip and a lit sphere. */
function sampleImage(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 600; c.height = 800;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, 600, 800);
  const lin = g.createLinearGradient(40, 0, 560, 0);
  lin.addColorStop(0, "#fff");
  lin.addColorStop(1, "#000");
  g.fillStyle = lin;
  g.fillRect(40, 40, 520, 110);
  const rad = g.createRadialGradient(240, 380, 20, 300, 470, 260);
  rad.addColorStop(0, "#f4f4f4");
  rad.addColorStop(0.6, "#777");
  rad.addColorStop(1, "#111");
  g.fillStyle = rad;
  g.beginPath();
  g.arc(300, 470, 230, 0, 2 * Math.PI);
  g.fill();
  g.fillStyle = "#000";
  g.font = "bold 56px Georgia, serif";
  g.textAlign = "center";
  g.fillText("Kalemkâr", 300, 765);
  return c;
}

$<HTMLInputElement>("file").addEventListener("change", async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  await saveImage(f);
  await useImage(f, f.name);
});

const stage = $("stage");
stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("dragging"); });
stage.addEventListener("dragleave", () => stage.classList.remove("dragging"));
stage.addEventListener("drop", async (e) => {
  e.preventDefault();
  stage.classList.remove("dragging");
  const f = e.dataTransfer?.files?.[0];
  if (!f || !f.type.startsWith("image/")) return;
  await saveImage(f);
  await useImage(f, f.name);
});

// ---------- run & show ----------

function run() {
  if (!imgBitmap) return;
  $("busy").classList.add("on");
  worker.postMessage({ type: "run", id: ++runId, settings: structuredClone(S) });
}

worker.onmessage = (e) => {
  if (e.data.id !== runId) return;
  $("busy").classList.remove("on");
  result = e.data;
  drawPreview();
};

function showOpts(): Show {
  return { penWidth: S.pen.width, penColor: S.pen.color, upto: view.upto, travel: view.travel, image: view.image, margin: S.paper.margin };
}

function drawPreview() {
  if (!result) return;
  preview.set(result.drawing, result.place, imgBitmap, showOpts());
  renderStats();
}

const fmtTime = (sec: number) => {
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
};
const fmtLen = (mm: number) => (mm >= 1000 ? `${(mm / 1000).toFixed(1)} m` : `${Math.round(mm)} mm`);

function renderStats() {
  if (!result) return;
  // Machine settings change the estimate without a new drawing.
  {
    const st = stats(result!.drawing, S);
    const { w, h } = paperSize(S);
    const warn: string[] = [];
    const m = S.machine;
    if (m.workX > 0 && m.workY > 0 && (w > m.workX || h > m.workY)) {
      const fitsTurned = h <= m.workX && w <= m.workY;
      warn.push(`The paper (${+w.toFixed(1)} × ${+h.toFixed(1)} mm) is bigger than the work area${fitsTurned ? ": turn it to the other orientation." : "."}`);
    }
    if (m.zUp <= m.zDown) warn.push("Pen up Z must be above pen down Z.");
    if (m.zDown + 3 * m.testStep >= m.zUp) warn.push("The pen-pressure test's lightest line would be above Pen up Z: use a smaller test step.");
    if (S.style === "halftone" && S.halftone.cell < S.pen.width * 2) warn.push("Cells under twice the pen width leave little room for tone.");
    const p = result!.place;
    $("stats").innerHTML = `
      <span><b>${fmtTime(st.seconds)}</b> estimated</span>
      <span><b>${st.lifts.toLocaleString()}</b> pen-downs</span>
      ${st.pauses ? `<span><b>${st.pauses}</b> pauses</span>` : ""}
      <span><b>${fmtLen(st.drawMm)}</b> drawn</span>
      <span><b>${fmtLen(st.travelMm)}</b> pen-up travel</span>
      <span>Paper <b>${+w.toFixed(1)} × ${+h.toFixed(1)}</b> mm · image <b>${p.w.toFixed(0)} × ${p.h.toFixed(0)}</b> mm</span>
      ${warn.map((t) => `<span class="warn">${t}</span>`).join("")}
    `;
  }
}

$<HTMLInputElement>("v-upto").addEventListener("input", (e) => {
  view.upto = +(e.target as HTMLInputElement).value / 1000;
  preview.update(showOpts());
});
$<HTMLInputElement>("v-travel").addEventListener("change", (e) => { view.travel = (e.target as HTMLInputElement).checked; preview.update(showOpts()); });
$<HTMLInputElement>("v-image").addEventListener("change", (e) => { view.image = (e.target as HTMLInputElement).checked; preview.update(showOpts()); });
$("v-fit").addEventListener("click", () => preview.fit());
$("v-move").addEventListener("click", () => {
  preview.moveMode = !preview.moveMode;
  $("v-move").classList.toggle("on", preview.moveMode);
  stage.classList.toggle("moving", preview.moveMode);
  preview.render();
});

// ---------- downloads ----------

function download(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function baseName() {
  const img = (imgName || "kalemkar").replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_");
  const paper = S.paper.preset === "custom" ? `${S.paper.w}x${S.paper.h}` : S.paper.preset;
  return `${img}-${S.style}-${paper}`;
}
$("dl-gcode").addEventListener("click", () => {
  if (!result) return;
  const title = `Kalemkar - ${S.style} - ${baseName()}`;
  download(writeGcode(result.drawing, S, title), `${baseName()}.${EXT[S.machine.dialect]}`, "text/plain");
});
$("dl-svg").addEventListener("click", () => {
  if (!result) return;
  download(writeSvg(result.drawing, S), `${baseName()}.svg`, "image/svg+xml");
});

// ---------- start ----------

updaters.forEach((u) => u());
loadImage().then((b) => (b ? useImage(b, (b as File).name || "saved image") : useImage(sampleImage(), "Test card")));
