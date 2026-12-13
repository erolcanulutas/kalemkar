import "./style.css";
import { DEFAULTS, DEFAULT_LAYER, PAPERS, svgPen, STYLE_NAMES, cropPlace, drawArea, fitScale, fullPlace, paperSize, placeImage, placementFor, withDefaults, withLayerDefaults, type Crop, type Layer, type Settings, type StyleId } from "./core/settings";
import { EXT, stats, writeFrame, writeGcode, writePenTest, writeSvg, timeline } from "./core/output";
import { PRESETS } from "./core/presets";
import { INFO } from "./info";
import type { Drawing, Place } from "./core/types";
import { Preview, type Show } from "./preview";
import { loadImage, loadPresets, loadSettings, savePresets, saveImage, saveSettings } from "./store";
import { removeBackground } from "./ai";
import { readSvg, type SvgDrawing } from "./svgin";
import Gen from "./worker?worker";

const S: Settings = loadSettings();
const view = { upto: 1, travel: false, image: false };
let svgSection = null as HTMLElement | null; // SVG as lines: its layers' pens
let svgList = null as HTMLElement | null;
const L = (): Layer => S.layers[S.active];

// ---------- layout ----------

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="top">
    <div class="brand"><span class="mark"></span><h1>Kalemkâr</h1><span class="sub">pen-plotter art for CNC</span></div>
    <div class="actions">
      <button class="btn" id="dl-svg">SVG</button>
      <span class="menu-wrap">
        <button class="btn primary" id="dl-gcode">G-code</button>
        <div class="menu" id="gcode-menu" hidden></div>
      </span>
    </div>
  </header>
  <aside class="panel" id="panel"></aside>
  <section class="stage" id="stage">
    <canvas id="cv"></canvas>
    <div class="busy" id="busy">Drawing…</div>
    <div class="drop" id="drop">Drop an image</div>
    <div class="tools">
      <button class="btn small play" id="v-play" title="Play the drawing in pen order (Space)">▶ Play</button>
      <button class="btn small icon-btn" id="v-stop" title="Stop: back to the whole drawing" disabled>■</button>
      <select id="v-speed" title="How long the replay takes">
        <option value="5">5 s</option><option value="15" selected>15 s</option><option value="30">30 s</option><option value="60">1 min</option>
      </select>
      <label class="scrub"><input type="range" id="v-upto" min="0" max="1000" value="1000" /></label>
      <label class="chk"><input type="checkbox" id="v-image" /> Image</label>
      <label class="chk"><input type="checkbox" id="v-travel" /> Pen-up moves</label>
      <button class="btn small" id="v-move" title="Drag to move the image, wheel to scale it (or hold Shift)">Move image</button>
      <button class="btn small" id="v-crop" title="Drag the edges, corners or the middle of the frame to crop">Crop</button>
      <button class="btn small" id="v-fit">Fit</button>
    </div>
  </section>
  <footer class="stats" id="stats"></footer>
`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $("panel");
const stage = $("stage");
const preview = new Preview($<HTMLCanvasElement>("cv"), {
  move(dx, dy) {
    startGhost();
    if (movingText()) {
      L().text.x += dx;
      L().text.y += dy;
    } else {
      S.image.dx += dx;
      S.image.dy += dy;
    }
    showGhost();
  },
  scale(f) {
    startGhost();
    if (movingText()) L().text.size = Math.min(500, Math.max(1, L().text.size * f));
    else S.image.scale = Math.min(1000, Math.max(5, S.image.scale * f));
    showGhost();
  },
  done() {
    changed();
  },
  crop() {
    // the frame follows the pointer in the preview; settings change when the drag ends
  },
  cropDone(c) {
    setCrop(c, S.image.crop);
    changed();
  },
});
/** With a Text layer selected, Move drags and the wheel sizes the text instead of the image. */
const movingText = () => L().style === "text";
/**
 * While the image or text is dragged, the drawing on screen is moved as it is (a ghost)
 * and redrawn for real when the drag ends. `ghostBase` = where things were at the start.
 */
let ghostBase: { text: boolean; li: number; x: number; y: number; size: number; cx: number; cy: number } | null = null;
function startGhost() {
  if (ghostBase || !result) return;
  const { w, h } = paperSize(S);
  if (movingText()) {
    const t = L().text;
    ghostBase = { text: true, li: S.active, x: t.x, y: t.y, size: t.size, cx: w / 2 + t.x, cy: h / 2 + t.y };
  } else {
    const p = result.place;
    ghostBase = { text: false, li: -1, x: S.image.dx, y: S.image.dy, size: S.image.scale, cx: p.cx, cy: p.cy };
  }
}
let panelFrame = 0;
function showGhost() {
  const b = ghostBase;
  if (!b || !result) return;
  if (b.text) {
    const t = S.layers[b.li].text;
    preview.setGhost({ layers: new Set([b.li]), k: t.size / b.size, cx: b.cx, cy: b.cy, dx: t.x - b.x, dy: t.y - b.y });
  } else {
    const moving = new Set(S.layers.map((l, i) => (l.style === "text" ? -1 : i)).filter((i) => i >= 0));
    preview.setGhost({ layers: moving, k: S.image.scale / b.size, cx: b.cx, cy: b.cy, dx: S.image.dx - b.x, dy: S.image.dy - b.y });
    if (imgW) preview.setPlace(placeImage(S, imgW, imgH));
  }
  // the panel's numbers: once a frame is plenty
  if (!panelFrame) panelFrame = requestAnimationFrame(() => {
    panelFrame = 0;
    for (const l of S.layers) for (const k of ["x", "y", "size"] as const) l.text[k] = Math.round(l.text[k] * 10) / 10;
    updaters.forEach((u) => u());
  });
}

// ---------- form helpers ----------
// A path starting with "L." means the layer being edited.

type Updater = () => void;
const updaters: Updater[] = [];
let regenTimer = 0;

const resolve = (path: string) => (path.startsWith("L.") ? `layers.${S.active}.${path.slice(2)}` : path);
const walk = (root: any, path: string) => path.split(".").reduce((o: any, k) => o[k], root);
function get(path: string): any {
  return walk(S, resolve(path));
}
function set(path: string, v: any) {
  const ks = resolve(path).split(".");
  const last = ks.pop()!;
  ks.reduce((o: any, k) => o[k], S)[last] = v;
}
function defaultOf(path: string): any {
  return path.startsWith("L.") ? walk(DEFAULT_LAYER, path.slice(2)) : walk(DEFAULTS, path);
}
const infoKey = (path: string) => (path.startsWith("image.crop.") ? "crop" : path.startsWith("L.") ? path.slice(2) : path);

function changed(regen = true) {
  saveSettings(S);
  updaters.forEach((u) => u());
  if (regen) {
    clearTimeout(regenTimer);
    regenTimer = window.setTimeout(run, 200);
  } else drawPreview();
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

function section(title: string, info = "", open = true): HTMLElement {
  const d = document.createElement("details");
  d.open = open;
  d.className = "sec";
  d.innerHTML = `<summary><span>${title}</span></summary><div class="body"></div>`;
  const ib = infoButton(info);
  if (ib) d.querySelector("summary span")!.append(ib);
  panel.append(d);
  return d.querySelector(".body")!;
}

/** ↺ button that puts a setting back to its default; shown only when it differs. */
function resetButton(path: string, after?: () => void): HTMLElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "reset";
  b.textContent = "↺";
  const def = () => defaultOf(path);
  const show = (v: unknown) => (typeof v === "object" ? Object.values(v as object).join(" / ") : typeof v === "boolean" ? (v ? "on" : "off") : String(v));
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    set(path, structuredClone(def()));
    after?.();
    changed(!NO_REGEN.has(path));
  });
  updaters.push(() => {
    const differs = JSON.stringify(get(path)) !== JSON.stringify(def());
    b.classList.toggle("on", differs);
    b.disabled = !differs;
    b.title = differs ? `Back to the default: ${show(def())}` : "At its default";
  });
  return b;
}
/** Paths whose change needs no new drawing (machine settings, pen colour). */
const NO_REGEN = new Set<string>();

let uid = 0;
/**
 * One setting: label (tied to its own input only, so clicks elsewhere on the row do
 * nothing), the ⓘ beside it, the input, and the ↺ at the end.
 */
function row(parent: HTMLElement, label: string, input: HTMLElement, hint = "", info = "", reset = "", after?: () => void): HTMLElement {
  const r = document.createElement("div");
  r.className = "row";
  const lw = document.createElement("span");
  lw.className = "lbl";
  const lab = document.createElement("label");
  lab.textContent = label;
  const target = input.matches("input, select, textarea") ? input : input.querySelector<HTMLElement>("input, select, textarea");
  if (target && label) {
    if (!target.id) target.id = `f${++uid}`;
    lab.htmlFor = target.id;
  }
  lw.append(lab);
  const ib = infoButton(info);
  if (ib) lw.append(ib);
  r.append(lw, input);
  if (reset) r.append(resetButton(reset, after));
  if (hint) {
    const h = document.createElement("span");
    h.className = "hint";
    h.textContent = hint;
    r.append(h);
  }
  parent.append(r);
  return r;
}

function num(parent: HTMLElement, label: string, path: string, o: { min?: number; max?: number; step?: number; unit?: string; hint?: string; onSet?: () => void; regen?: boolean; noReset?: boolean } = {}) {
  if (o.regen === false) NO_REGEN.add(path);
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
  updaters.push(() => { if (document.activeElement !== i) i.value = String(+(+get(path)).toFixed(3)); });
  return row(parent, label, wrap, o.hint, infoKey(path), o.noReset ? "" : path, o.onSet);
}

function slider(parent: HTMLElement, label: string, path: string, min: number, max: number, step: number, fmt = (v: number) => String(v)) {
  const wrap = document.createElement("span");
  wrap.className = "slide";
  const i = document.createElement("input");
  i.type = "range";
  Object.assign(i, { min, max, step });
  i.title = "Double-click to reset";
  const out = document.createElement("output");
  wrap.append(i, out);
  i.addEventListener("input", () => { set(path, parseFloat(i.value)); out.textContent = fmt(+i.value); changed(); });
  i.addEventListener("dblclick", () => { set(path, defaultOf(path)); changed(); });
  updaters.push(() => { i.value = String(get(path)); out.textContent = fmt(get(path)); });
  return row(parent, label, wrap, "", infoKey(path), path);
}

function select(parent: HTMLElement, label: string, path: string, opts: [string, string][], o: { onSet?: () => void; regen?: boolean; hint?: string } = {}) {
  if (o.regen === false) NO_REGEN.add(path);
  const s = document.createElement("select");
  s.innerHTML = opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  s.addEventListener("change", () => {
    const cur = get(path);
    set(path, typeof cur === "boolean" ? s.value === "true" : s.value);
    o.onSet?.();
    changed(o.regen ?? true);
  });
  updaters.push(() => (s.value = String(get(path))));
  return row(parent, label, s, o.hint, infoKey(path), path, o.onSet);
}

function check(parent: HTMLElement, label: string, path: string, o: { regen?: boolean; hint?: string } = {}) {
  if (o.regen === false) NO_REGEN.add(path);
  const i = document.createElement("input");
  i.type = "checkbox";
  i.addEventListener("change", () => { set(path, i.checked); changed(o.regen ?? true); });
  updaters.push(() => (i.checked = !!get(path)));
  const r = row(parent, label, i, o.hint, infoKey(path), path);
  r.classList.add("row-check");
  return r;
}

function color(parent: HTMLElement, label: string, path: string, regen = false) {
  if (!regen) NO_REGEN.add(path);
  const i = document.createElement("input");
  i.type = "color";
  i.addEventListener(regen ? "change" : "input", () => { set(path, i.value); changed(regen); });
  updaters.push(() => (i.value = get(path)));
  return row(parent, label, i, "", infoKey(path), path);
}

function buttons(parent: HTMLElement, label: string, list: [string, () => void, string?][], info = "", after: (() => void) | null = () => changed()) {
  const wrap = document.createElement("span");
  wrap.className = "btns";
  for (const [text, fn, title] of list) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn small";
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener("click", (e) => { e.preventDefault(); fn(); after?.(); });
    wrap.append(b);
  }
  return row(parent, label, wrap, "", info);
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// ---------- panel: layers ----------

const STYLES: [StyleId, string, string][] = [
  ["halftone", "Halftone", "Dots on a grid"],
  ["hatch", "Hatching", "Crossing straight lines"],
  ["squiggle", "Squiggle", "Wavy lines"],
  ["outline", "Outline", "Contours or edges"],
  ["stipple", "Stippling", "Evenly spaced dots"],
  ["tsp", "One line", "A single winding line"],
  ["flow", "Flow lines", "Lines along the shapes"],
  ["ridges", "Ridges", "Rows lifted by darkness"],
  ["truchet", "Truchet", "Arc tiles, bands by tone"],
  ["circles", "Circles", "Packed circles by tone"],
  ["text", "Text", "Words or a signature"],
];
const styleName = (id: StyleId) => STYLES.find((s) => s[0] === id)![1];

{
  const b = section("Layers", "layers");
  // presets
  const pr = document.createElement("div");
  pr.className = "presets";
  const sel = document.createElement("select");
  const fill = () => {
    const mine = loadPresets();
    sel.innerHTML =
      `<option value="">Start from a preset…</option><option value="one">One layer (start over)</option><optgroup label="Built-in">${PRESETS.map((p) => `<option value="b:${p.id}">${esc(p.name)}</option>`).join("")}</optgroup>` +
      (mine.length ? `<optgroup label="Saved">${mine.map((p, i) => `<option value="u:${i}">${esc(p.name)}</option>`).join("")}</optgroup>` : "");
  };
  fill();
  sel.addEventListener("change", () => {
    const v = sel.value;
    sel.value = "";
    let layers: Layer[] | undefined;
    if (v === "one") layers = [structuredClone(DEFAULT_LAYER)];
    if (v.startsWith("b:")) layers = PRESETS.find((p) => p.id === v.slice(2))?.layers();
    if (v.startsWith("u:")) layers = structuredClone(loadPresets()[+v.slice(2)]?.layers);
    if (!layers) return;
    S.layers = layers.map(withLayerDefaults);
    S.active = 0;
    changed();
  });
  const save = document.createElement("button");
  save.className = "btn small";
  save.textContent = "Save…";
  save.title = "Save these layers as a preset";
  save.addEventListener("click", () => {
    const name = prompt("Name for this preset:", S.layers.map((l) => l.name).join(" + "));
    if (!name) return;
    const list = loadPresets().filter((p) => p.name !== name);
    list.push({ name, layers: structuredClone(S.layers) });
    savePresets(list);
    fill();
  });
  const del = document.createElement("button");
  del.className = "btn small ghost-x";
  del.textContent = "Delete…";
  del.title = "Delete one of your saved presets";
  del.addEventListener("click", () => {
    const list = loadPresets();
    if (!list.length) { alert("No saved presets yet."); return; }
    const name = prompt(`Delete which preset?\n${list.map((p) => `• ${p.name}`).join("\n")}`);
    if (!name) return;
    const left = list.filter((p) => p.name !== name);
    if (left.length === list.length) { alert(`No preset called “${name}”.`); return; }
    savePresets(left);
    fill();
  });
  pr.append(sel, save, del);
  const prRow = row(b, "Presets", pr, "", "presets");
  prRow.classList.add("row-wide");

  // the list
  const list = document.createElement("div");
  list.className = "layers";
  b.append(list);
  const renderList = () => {
    list.innerHTML = "";
    S.layers.forEach((l, i) => {
      const r = document.createElement("div");
      r.className = "layer" + (i === S.active ? " on" : "") + (l.on ? "" : " off");
      r.innerHTML = `
        <input type="checkbox" title="Draw this layer" ${l.on ? "checked" : ""} />
        <span class="swatch" style="background:${l.pen.color}"></span>
        <span class="lname">${esc(l.name)}</span>
        <span class="lstyle">${styleName(l.style)}</span>
        <span class="lbtns">
          <button type="button" title="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" title="Move down" ${i === S.layers.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" title="Delete" ${S.layers.length === 1 ? "disabled" : ""}>×</button>
        </span>`;
      r.addEventListener("click", () => { if (S.active !== i) { S.active = i; changed(false); } });
      const cb = r.querySelector("input")!;
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.addEventListener("change", () => { l.on = cb.checked; changed(); });
      const [up, down, x] = r.querySelectorAll<HTMLButtonElement>(".lbtns button");
      const swap = (a: number, c: number) => {
        [S.layers[a], S.layers[c]] = [S.layers[c], S.layers[a]];
        S.active = c;
        changed();
      };
      up.addEventListener("click", (e) => { e.stopPropagation(); swap(i, i - 1); });
      down.addEventListener("click", (e) => { e.stopPropagation(); swap(i, i + 1); });
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!confirm(`Delete layer “${l.name}”?`)) return;
        S.layers.splice(i, 1);
        S.active = Math.min(S.active, S.layers.length - 1);
        changed();
      });
      list.append(r);
    });
  };
  updaters.push(renderList);
  const layerBtns = buttons(b, "", [
    ["+ Add layer", () => {
      const copy = structuredClone(L());
      copy.name = `Layer ${S.layers.length + 1}`;
      copy.auto = false;
      S.layers.splice(S.active + 1, 0, copy);
      S.active++;
    }, "a copy of the selected layer, below it"],
    ["Keep only this one", () => {
      if (!confirm(`Delete every layer except “${L().name}”?`)) return;
      S.layers = [L()];
      S.active = 0;
    }, "drop the other layers: back to one pen"],
  ]);
  check(b, "Registration marks", "marks", { hint: "a cross at each corner, drawn first by every pen" });
  const keepOnly = layerBtns.querySelectorAll("button")[1];
  updaters.push(() => { keepOnly.hidden = S.layers.length < 2; });
  const nameIn = document.createElement("input");
  nameIn.type = "text";
  nameIn.className = "text";
  nameIn.addEventListener("change", () => {
    const v = nameIn.value.trim();
    L().auto = !v;
    L().name = v || STYLE_NAMES[L().style];
    changed(false);
  });
  updaters.push(() => { if (document.activeElement !== nameIn) nameIn.value = L().name; });
  const nameRow = row(b, "Name", nameIn, "", "layerName");
  const nameReset = document.createElement("button");
  nameReset.type = "button";
  nameReset.className = "reset";
  nameReset.textContent = "↺";
  nameReset.addEventListener("click", () => { L().auto = true; L().name = STYLE_NAMES[L().style]; changed(false); });
  updaters.push(() => {
    nameReset.classList.toggle("on", !L().auto);
    nameReset.disabled = L().auto;
    nameReset.title = L().auto ? "The name follows the style" : "Let the name follow the style again";
  });
  nameRow.append(nameReset);
}

// ---------- panel: image ----------

{
  // SVG as lines: a pen per layer of the file
  const b = section("SVG layers", "svgLayers");
  svgSection = b.parentElement as HTMLElement;
  svgList = document.createElement("div");
  svgList.className = "layers";
  b.append(svgList);
}
{
  const b = section("Image");
  const open = document.createElement("label");
  open.className = "open";
  open.innerHTML = `<input id="file" type="file" accept="image/*,.svg" hidden /><b>Open image…</b><span id="img-info">or drop one on the preview</span>`;
  b.append(open);
  const svgAs = select(b, "SVG as", "image.svgMode", [["lines", "Its own lines (plot as is)"], ["picture", "A picture (use a style)"]]);
  const svgTx = select(b, "SVG text", "image.svgLetters", [["stroke", "Letter strokes (one line)"], ["outline", "Letter outlines"], ["hatch", "Filled letters"], ["skip", "Leave out"]]);
  const svgReal = buttons(b, "", [["Real size", () => setRealSize(), "1 mm in the file = 1 mm on paper"]], "image.realSize");
  updaters.push(() => {
    svgAs.hidden = !svgData;
    svgTx.hidden = svgReal.hidden = !linesMode();
  });
  const bg = check(b, "Remove background", "image.removeBg");
  updaters.push(() => { bg.hidden = linesMode(); });
  const bgStatus = document.createElement("span");
  bgStatus.className = "hint";
  bgStatus.id = "bg-status";
  bg.append(bgStatus);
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
  const cropHint = document.createElement("p");
  cropHint.className = "note";
  cropHint.textContent = "Crop: drag the frame with Crop under the preview, or type % per side.";
  b.append(cropHint);
  for (const [k, name] of [["l", "Crop left"], ["r", "Crop right"], ["t", "Crop top"], ["b", "Crop bottom"]] as const) {
    const other = { l: "r", r: "l", t: "b", b: "t" } as const;
    num(b, name, `image.crop.${k}`, {
      min: 0, max: 95, step: 1, unit: "%",
      onSet: () => {
        const c = { ...S.image.crop };
        c[other[k]] = Math.min(c[other[k]], 95 - c[k]);
        setCrop(c, cropShown);
      },
    });
  }
}

// ---------- panel: paper ----------

{
  const b = section("Paper");
  const opts: [string, string][] = PAPERS.map((p) => [p.id, `${p.label} · ${+p.w.toFixed(1)}×${+p.h.toFixed(1)}`]);
  opts.push(["custom", "Custom size"]);
  select(b, "Size", "paper.preset", opts, {
    onSet: () => {
      const p = PAPERS.find((q) => q.id === S.paper.preset);
      if (p) { S.paper.w = p.w; S.paper.h = p.h; }
      fitSvgToPaper();
    },
  });
  const toCustom = () => { S.paper.preset = "custom"; };
  const matchPreset = () => {
    const p = PAPERS.find((q) => Math.abs(q.w - Math.min(S.paper.w, S.paper.h)) < 0.05 && Math.abs(q.h - Math.max(S.paper.w, S.paper.h)) < 0.05);
    S.paper.preset = p ? p.id : "custom";
  };
  num(b, "Width", "paper.w", { min: 10, max: 5000, unit: "mm", onSet: matchPreset });
  num(b, "Height", "paper.h", { min: 10, max: 5000, unit: "mm", onSet: matchPreset });
  void toCustom;
  select(b, "Orientation", "paper.landscape", [["false", "Portrait"], ["true", "Landscape"]], { onSet: fitSvgToPaper });
  num(b, "Margin", "paper.margin", { min: 0, max: 500, unit: "mm" });
}

// ---------- panel: the selected layer ----------

{
  const b = section("Style", "style");
  const head = document.createElement("p");
  head.className = "layer-head";
  updaters.push(() => (head.innerHTML = `For layer <b>${esc(L().name)}</b>`));
  b.append(head);
  const pick = document.createElement("div");
  pick.className = "styles";
  for (const [id, name, desc] of STYLES) {
    const btn = document.createElement("button");
    btn.className = "style-btn";
    btn.innerHTML = `<i class="ico ico-${id}"></i><b>${name}</b><span>${desc}</span>`;
    btn.addEventListener("click", () => {
      L().style = id;
      if (L().auto) L().name = STYLE_NAMES[id]; // the layer list shows the new style by name too
      changed();
    });
    updaters.push(() => btn.classList.toggle("on", L().style === id));
    pick.append(btn);
  }
  b.append(pick);

  const ht = document.createElement("div");
  num(ht, "Cell size", "L.halftone.cell", { min: 0.3, max: 50, step: 0.1, unit: "mm", hint: "distance between dot centres" });
  num(ht, "Grid angle", "L.halftone.angle", { min: -180, max: 180, step: 1, unit: "°" });
  select(ht, "Dots", "L.halftone.fill", [["solid", "Filled (rings)"], ["circle", "Outline circle only"]]);
  num(ht, "Smallest dot", "L.halftone.minDot", { min: 0, max: 50, step: 0.05, unit: "mm", hint: "lighter dots are left out" });
  num(ht, "Ring spacing", "L.halftone.overlap", { min: 0.3, max: 2, step: 0.05, unit: "× pen", hint: "below 1 the rings overlap: solid dots" });
  const hh = document.createElement("div");
  num(hh, "Line spacing", "L.hatch.spacing", { min: 0.2, max: 20, step: 0.1, unit: "mm" });
  num(hh, "Layers", "L.hatch.layers", { min: 1, max: 4, step: 1, hint: "each adds a direction for darker tones" });
  num(hh, "Angle", "L.hatch.angle", { min: -180, max: 180, step: 1, unit: "°" });
  num(hh, "Shortest line", "L.hatch.minLen", { min: 0, max: 50, step: 0.1, unit: "mm" });
  const sq = document.createElement("div");
  select(sq, "Path", "L.squiggle.path", [["lines", "Straight lines"], ["spiral", "Spiral from the centre"], ["circles", "Circles round the centre"]]);
  const sqAngle = num(sq, "Direction", "L.squiggle.angle", { min: -180, max: 180, step: 1, unit: "°" });
  const sqDirs = buttons(sq, "", [["—", () => { L().squiggle.angle = 0; }, "horizontal"], ["|", () => { L().squiggle.angle = 90; }, "vertical"], ["/", () => { L().squiggle.angle = 45; }, "45°"], ["\\", () => { L().squiggle.angle = -45; }, "−45°"]]);
  num(sq, "Line spacing", "L.squiggle.spacing", { min: 0.3, max: 30, step: 0.1, unit: "mm" });
  num(sq, "Wave in black", "L.squiggle.minWave", { min: 0.2, max: 50, step: 0.1, unit: "mm", hint: "wavelength in the darkest parts" });
  num(sq, "Wave in white", "L.squiggle.maxWave", { min: 0.2, max: 100, step: 0.1, unit: "mm" });
  check(sq, "Lift in white", "L.squiggle.liftInWhite", { hint: "no flat lines through empty areas" });
  const ol = document.createElement("div");
  select(ol, "Lines", "L.outline.mode", [["levels", "Contours of tone (like a map)"], ["edges", "Edges of shapes"]]);
  const olLevels = num(ol, "Levels", "L.outline.levels", { min: 1, max: 20, step: 1, hint: "one line per tone step" });
  const olEdges = num(ol, "Edge amount", "L.outline.edges", { min: 1, max: 60, step: 1, unit: "%", hint: "more finds fainter edges" });
  num(ol, "Smoothing", "L.outline.smooth", { min: 0, max: 10, step: 0.1, unit: "mm", hint: "blurs the image first: fewer, calmer lines" });
  num(ol, "Detail", "L.outline.detail", { min: 0.1, max: 5, step: 0.05, unit: "mm", hint: "grid step; smaller follows the image closer" });
  num(ol, "Shortest line", "L.outline.minLen", { min: 0, max: 100, step: 0.5, unit: "mm" });
  const st = document.createElement("div");
  num(st, "Dots", "L.stipple.dots", { min: 10, max: 100000, step: 100 });
  num(st, "Relaxation", "L.stipple.iters", { min: 0, max: 50, step: 1, unit: "rounds" });
  num(st, "White below", "L.stipple.white", { min: 0, max: 50, step: 1, unit: "%" });
  select(st, "Dot size", "L.stipple.size", [["same", "Same: one touch"], ["tone", "By tone"]]);
  const stMax = num(st, "Biggest dot", "L.stipple.maxDot", { min: 0.1, max: 10, step: 0.1, unit: "mm" });
  const ts = document.createElement("div");
  num(ts, "Points", "L.tsp.dots", { min: 10, max: 30000, step: 100 });
  num(ts, "Relaxation", "L.tsp.iters", { min: 0, max: 50, step: 1, unit: "rounds" });
  num(ts, "Untangle", "L.tsp.improve", { min: 0, max: 30, step: 0.5, unit: "s" });
  num(ts, "Max jump", "L.tsp.maxJump", { min: 0, max: 500, step: 1, unit: "mm", hint: "longer jumps lift the pen" });
  num(ts, "White below", "L.stipple.white", { min: 0, max: 50, step: 1, unit: "%" });
  const fl = document.createElement("div");
  num(fl, "Spacing in black", "L.flow.minSpace", { min: 0.2, max: 20, step: 0.1, unit: "mm" });
  num(fl, "Spacing in white", "L.flow.maxSpace", { min: 0.2, max: 50, step: 0.1, unit: "mm" });
  slider(fl, "Follow shapes", "L.flow.follow", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`);
  num(fl, "Base direction", "L.flow.angle", { min: -180, max: 180, step: 1, unit: "°", hint: "where the image is flat" });
  num(fl, "Smoothing", "L.flow.smooth", { min: 0.1, max: 20, step: 0.1, unit: "mm", hint: "more: longer, calmer lines" });
  num(fl, "Shortest line", "L.flow.minLen", { min: 0, max: 100, step: 0.5, unit: "mm" });
  num(fl, "White below", "L.flow.white", { min: 0, max: 50, step: 1, unit: "%" });
  const rg = document.createElement("div");
  num(rg, "Row spacing", "L.ridges.spacing", { min: 0.3, max: 30, step: 0.1, unit: "mm" });
  num(rg, "Height", "L.ridges.height", { min: 0, max: 100, step: 0.5, unit: "mm", hint: "how far black lifts a row" });
  num(rg, "Direction", "L.ridges.angle", { min: -180, max: 180, step: 1, unit: "°" });
  num(rg, "Smoothing", "L.ridges.smooth", { min: 0, max: 20, step: 0.1, unit: "mm" });
  const tr = document.createElement("div");
  num(tr, "Tile size", "L.truchet.cell", { min: 1, max: 100, step: 0.5, unit: "mm" });
  num(tr, "Arcs in black", "L.truchet.lines", { min: 1, max: 20, step: 1, hint: "per corner; lighter tiles get fewer" });
  num(tr, "Pattern", "L.truchet.seed", { min: 1, max: 9999, step: 1, hint: "another number turns the tiles differently" });
  num(tr, "White below", "L.truchet.white", { min: 0, max: 50, step: 1, unit: "%" });
  const ci = document.createElement("div");
  num(ci, "Smallest", "L.circles.minR", { min: 0.1, max: 50, step: 0.1, unit: "mm", hint: "radius in black" });
  num(ci, "Biggest", "L.circles.maxR", { min: 0.1, max: 100, step: 0.1, unit: "mm", hint: "radius in light tones" });
  num(ci, "Gap", "L.circles.gap", { min: 0, max: 20, step: 0.1, unit: "mm" });
  slider(ci, "Curve", "L.circles.curve", 0.3, 3, 0.05, (v) => v.toFixed(2));
  num(ci, "Pattern", "L.circles.seed", { min: 1, max: 9999, step: 1 });
  num(ci, "White below", "L.circles.white", { min: 0, max: 50, step: 1, unit: "%" });
  const tx = document.createElement("div");
  const ta = document.createElement("textarea");
  ta.rows = 2;
  ta.addEventListener("change", () => { L().text.text = ta.value; changed(); });
  updaters.push(() => { if (document.activeElement !== ta) ta.value = L().text.text; });
  row(tx, "Text", ta, "Enter for a new line", "text.text", "L.text.text");
  select(tx, "Font", "L.text.font", [["cursive", "Handwriting"], ["serif", "Serif"], ["sans-serif", "Sans serif"], ["monospace", "Typewriter"]]);
  check(tx, "Bold", "L.text.bold");
  num(tx, "Size", "L.text.size", { min: 1, max: 500, step: 0.5, unit: "mm" });
  num(tx, "Move X", "L.text.x", { min: -5000, max: 5000, step: 1, unit: "mm", hint: "from the paper's centre" });
  num(tx, "Move Y", "L.text.y", { min: -5000, max: 5000, step: 1, unit: "mm" });
  buttons(tx, "", [
    ["Bottom right", () => { const { w, h } = paperSize(S); L().text.x = w / 2 - S.paper.margin - L().text.size * 2.5; L().text.y = -h / 2 + S.paper.margin / 2; L().text.angle = 0; }, "where a signature goes"],
    ["Centre", () => { L().text.x = 0; L().text.y = 0; }],
  ]);
  num(tx, "Angle", "L.text.angle", { min: -180, max: 180, step: 1, unit: "°" });
  select(tx, "Draw", "L.text.fill", [["outline", "Outlines"], ["hatch", "Filled with lines"], ["both", "Outlines and fill"]]);
  const txSp = num(tx, "Fill spacing", "L.text.spacing", { min: 0.1, max: 10, step: 0.05, unit: "mm" });
  b.append(ht, hh, sq, ol, st, ts, fl, rg, tr, ci, tx);
  updaters.push(() => {
    const l = L();
    ht.hidden = l.style !== "halftone";
    hh.hidden = l.style !== "hatch";
    sq.hidden = l.style !== "squiggle";
    ol.hidden = l.style !== "outline";
    st.hidden = l.style !== "stipple";
    ts.hidden = l.style !== "tsp";
    fl.hidden = l.style !== "flow";
    rg.hidden = l.style !== "ridges";
    tr.hidden = l.style !== "truchet";
    ci.hidden = l.style !== "circles";
    tx.hidden = l.style !== "text";
    txSp.hidden = l.text.fill === "outline";
    sqAngle.hidden = sqDirs.hidden = l.squiggle.path !== "lines";
    olLevels.hidden = l.outline.mode !== "levels";
    olEdges.hidden = l.outline.mode !== "edges";
    stMax.hidden = l.stipple.size !== "tone";
  });
}
{
  const b = section("Tone");
  const head = document.createElement("p");
  head.className = "layer-head";
  updaters.push(() => (head.innerHTML = `For layer <b>${esc(L().name)}</b>`));
  b.append(head);
  select(b, "Source", "L.source", [["lum", "Lightness"], ["c", "Cyan ink"], ["m", "Magenta ink"], ["y", "Yellow ink"], ["k", "Black ink"], ["color", "Near a colour"]]);
  const sc = color(b, "Colour", "L.sourceColor", true);
  const tol = num(b, "Tolerance", "L.sourceTol", { min: 1, max: 100, step: 1, unit: "%" });
  updaters.push(() => { sc.hidden = tol.hidden = L().source !== "color"; });
  slider(b, "Brightness", "L.tone.brightness", -100, 100, 1);
  slider(b, "Contrast", "L.tone.contrast", -100, 100, 1);
  slider(b, "Gamma", "L.tone.gamma", 0.3, 3, 0.05, (v) => v.toFixed(2));
  check(b, "Invert", "L.tone.invert", { hint: "for a white pen on dark paper" });
}
{
  const b = section("Pen");
  const head = document.createElement("p");
  head.className = "layer-head";
  updaters.push(() => (head.innerHTML = `For layer <b>${esc(L().name)}</b>`));
  b.append(head);
  num(b, "Tip width", "L.pen.width", { min: 0.05, max: 10, step: 0.05, unit: "mm", hint: "the line it really draws" });
  color(b, "Colour", "L.pen.color", true);
  num(b, "Join gaps", "L.pen.join", { min: 0, max: 20, step: 0.5, unit: "mm", hint: "draw short links instead of lifting; 0 = off" });
}

// ---------- panel: machine ----------

{
  const b = section("Machine & G-code", "", false);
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
  num(b, "or every", "machine.pauseM", { min: 0, max: 10000, step: 10, unit: "m", hint: "of drawn line: swap a pen before it fades", regen: false });
}
{
  const b = section("Before you draw", "", false);
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = "Two small G-code files to run first, with the same settings as the drawing.";
  b.append(p);
  buttons(b, "Frame", [["Download air run", () => {
    if (!result) return;
    download(writeFrame(result.drawing, S, `Kalemkar - frame - ${baseName()}`), `${baseName()}-frame.${EXT[S.machine.dialect]}`, "text/plain");
  }]], "frame", null);
  buttons(b, "Pen pressure", [["Download test", () => {
    const { w, h } = paperSize(S);
    const t = writePenTest(S, drawArea(S), { width: w, height: h }, "Kalemkar - pen pressure test");
    download(t.text, `pen-test.${EXT[S.machine.dialect]}`, "text/plain");
  }]], "pentest", null);
  num(b, "Test step", "machine.testStep", { min: 0.05, max: 2, step: 0.05, unit: "mm", regen: false });
  const rs = document.createElement("span");
  rs.className = "note";
  rs.textContent = "Stopped part way? Pause the replay where it stopped, then G-code → From the pen position.";
  row(b, "Resume", rs, "", "resume");
}
{
  const b = section("Settings file", "", false);
  const imp = document.createElement("input");
  imp.type = "file";
  imp.accept = ".json,application/json";
  imp.hidden = true;
  imp.addEventListener("change", async () => {
    const f = imp.files?.[0];
    imp.value = "";
    if (!f) return;
    try {
      Object.assign(S, withDefaults(JSON.parse(await f.text())));
      changed();
    } catch {
      alert("That file is not a Kalemkâr settings file.");
    }
  });
  b.append(imp);
  buttons(b, "", [
    ["Export…", () => download(JSON.stringify(S, null, 2), "kalemkar-settings.json", "application/json"), "everything except the image"],
    ["Import…", () => imp.click()],
    ["Reset all", () => {
      if (!confirm("Reset every setting (layers, paper, machine) to its default?")) return;
      Object.assign(S, structuredClone(DEFAULTS));
    }],
  ], "", null);
  const reset = b.querySelectorAll("button")[2];
  reset.addEventListener("click", () => changed());
}

// ---------- image ----------

const worker = new Gen();
let runId = 0;
let srcBlob: Blob | null = null; // the image as opened
let srcName = "";
let mask: { for: Blob; bmp: ImageBitmap } | null = null; // background-removal mask of srcBlob
let imgBitmap: HTMLCanvasElement | null = null; // the image as drawn from: cropped, background removed
let srcBmp: ImageBitmap | null = null; // the whole image, for crop mode
let srcW = 1;
let srcH = 1;
let cropShown: Crop = { ...S.image.crop }; // the crop the panel showed last: the one before an edit
updaters.push(() => (cropShown = { ...S.image.crop }));
let imgW = 0;
let imgH = 0;
let preparedKey = "";
let result: { drawing: Drawing; place: Place; ms: number } | null = null;

const prepKey = () => JSON.stringify([S.image.crop, S.image.removeBg, srcName, srcBlob?.size, S.image.svgLetters]);

async function openImage(src: Blob, name: string, fresh = true) {
  srcBlob = src;
  srcName = name;
  mask = null;
  preparedKey = "";
  svgFresh = fresh;
  await run();
}

// ---------- SVG as lines ----------

let svgData: SvgDrawing | null = null;

/** The SVG layers list: on/off, colour, pen width, per layer of the file. */
function renderSvgLayers() {
  if (!svgList) return;
  svgList.innerHTML = "";
  if (!svgData) return;
  svgData.layers.forEach((l) => {
    const pen = () => (S.svgPens[l.name] ??= { ...svgPen(S, l) });
    const p = svgPen(S, l);
    const r = document.createElement("div");
    r.className = "svg-layer";
    r.innerHTML = `<input type="checkbox" ${p.on ? "checked" : ""} title="Draw this layer"><input type="color" value="${p.color}" title="Pen colour"><b title="${esc(l.name)}">${esc(l.name)}${l.hidden ? ' <i>hidden in file</i>' : ""}</b><span class="num"><input type="number" min="0.05" max="10" step="0.05" value="${p.width}" title="Pen width"><em>mm</em></span>`;
    const [on, col, wid] = r.querySelectorAll("input");
    on.addEventListener("change", () => { pen().on = on.checked; changed(); });
    col.addEventListener("input", () => { pen().color = col.value; changed(); });
    wid.addEventListener("change", () => { pen().width = Math.max(0.05, +wid.value || 0.3); changed(false); });
    svgList!.append(r);
  });
  const n = document.createElement("p");
  n.className = "note";
  n.textContent = `${svgData.layers.reduce((a, l) => a + l.items.length, 0).toLocaleString()} paths${svgData.texts ? `, ${svgData.texts} texts traced` : ""}. Each layer is one pen; the G-code stops (M0) between them.`;
  svgList.append(n);
  updaters.forEach((u) => u());
}
let svgFresh = false; // just opened: fit the paper to it
let svgFor: Blob | null = null;
let svgTextFor = "";

/** Read an SVG's own lines (once per file and text setting) and hand them to the worker. */
async function loadSvgLines(bmpW: number, bmpH: number) {
  if (!srcBlob || !isSvg(srcBlob, srcName)) {
    if (svgData) { svgData = null; worker.postMessage({ type: "svg", svg: null }); renderSvgLayers(); }
    return;
  }
  if (svgFor === srcBlob && svgTextFor === S.image.svgLetters && svgData) return;
  try {
    svgData = await readSvg(await srcBlob.text(), S.image.svgLetters);
  } catch (e) {
    svgData = null;
    $("img-info").textContent = `${srcName}: could not read its lines (${(e as Error).message})`;
  }
  svgFor = srcBlob;
  svgTextFor = S.image.svgLetters;
  worker.postMessage({ type: "svg", svg: svgData });
  if (svgData && svgFresh) firstSvgFit(svgData);
  svgFresh = false;
  void bmpW; void bmpH;
  renderSvgLayers();
}

/**
 * A new SVG: if it is a known paper size, take that paper; then show it at real size
 * when it fits, so a drawing made in mm comes out in mm.
 */
function firstSvgFit(d: SvgDrawing) {
  const lo = Math.min(d.w, d.h), hi = Math.max(d.w, d.h);
  const p = PAPERS.find((q) => Math.abs(q.w - lo) < 0.6 && Math.abs(q.h - hi) < 0.6);
  if (p) {
    S.paper.preset = p.id;
    S.paper.w = p.w;
    S.paper.h = p.h;
    S.paper.landscape = d.w > d.h;
  }
  Object.assign(S.image, { rot: 0, flip: false, crop: { l: 0, r: 0, t: 0, b: 0 }, dx: 0, dy: 0, scale: 100 });
  const { w, h } = paperSize(S);
  if (d.w <= w + 0.01 && d.h <= h + 0.01) setRealSize();
  saveSettings(S);
  updaters.forEach((u) => u());
}

/** 1 mm in the file = 1 mm on paper (SVG as lines). */
function setRealSize() {
  if (!svgData) return;
  const { w, h } = paperSize(S);
  const cx = w / 2 + S.image.dx, cy = h / 2 + S.image.dy;
  Object.assign(S.image, placementFor(S, { cx, cy, w: svgData.w, h: svgData.h, rot: 0, flip: false }, svgData.w / svgData.h));
}

/** After a paper change: an SVG that no longer fits the drawing area is fitted to it. */
function fitSvgToPaper() {
  if (!svgData) return;
  const p = placeImage(S, svgData.w, svgData.h), a = drawArea(S);
  const r = (p.rot % 180) ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
  const over = p.cx - r.w / 2 < a.x0 - 0.01 || p.cx + r.w / 2 > a.x1 + 0.01 || p.cy - r.h / 2 < a.y0 - 0.01 || p.cy + r.h / 2 > a.y1 + 0.01;
  if (over) Object.assign(S.image, { scale: 100, dx: 0, dy: 0 });
}

const linesMode = () => !!svgData && S.image.svgMode === "lines";

const isSvg = (b: Blob, name: string) => b.type === "image/svg+xml" || /\.svgz?$/i.test(name);

/**
 * The picture as a bitmap. Browsers cannot decode SVG with createImageBitmap, so an SVG
 * is drawn through an <img> onto white paper, about 2000 px on its long side (SVGs that
 * give only a viewBox, or a tiny size, still come out sharp).
 */
async function decode(b: Blob, name: string): Promise<ImageBitmap> {
  if (!isSvg(b, name)) return createImageBitmap(b);
  let text = await b.text();
  // without a width and height some browsers give the image no size at all: take the viewBox's
  const vb = text.match(/<svg[^>]*\bviewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i);
  const tag = text.match(/<svg\b[^>]*>/i)?.[0] ?? "";
  if (vb && !/\bwidth\s*=/.test(tag)) text = text.replace(/<svg\b/i, `<svg width="${vb[1]}" height="${vb[2]}"`);
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth || (vb ? +vb[1] : 1000), h = img.naturalHeight || (vb ? +vb[2] : 1000);
    const k = 2000 / Math.max(w, h);
    w = Math.max(1, Math.round(w * k));
    h = Math.max(1, Math.round(h * k));
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const c = cv.getContext("2d")!;
    c.fillStyle = "#fff"; // transparent parts are paper
    c.fillRect(0, 0, w, h);
    c.drawImage(img, 0, 0, w, h);
    return createImageBitmap(cv);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function bitmapPng(b: ImageBitmap): Promise<Blob> {
  const c = document.createElement("canvas");
  c.width = b.width;
  c.height = b.height;
  c.getContext("2d")!.drawImage(b, 0, 0);
  return new Promise((r) => c.toBlob((x) => r(x!), "image/png"));
}

/** Crop, remove the background if asked, scale to at most 1600 px and hand the pixels to the worker. */
async function prepare() {
  if (!srcBlob) return;
  const key = prepKey();
  const bmp = await decode(srcBlob, srcName);
  srcBmp = bmp;
  srcW = bmp.width;
  srcH = bmp.height;
  const c0 = S.image.crop;
  const sx = (bmp.width * c0.l) / 100, sy = (bmp.height * c0.t) / 100;
  const sw = Math.max(1, bmp.width * (1 - (c0.l + c0.r) / 100)), sh = Math.max(1, bmp.height * (1 - (c0.t + c0.b) / 100));
  const k = Math.min(1, 1600 / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  g.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
  if (S.image.removeBg) {
    const status = (t: string) => ($("bg-status").textContent = t);
    try {
      if (!mask || mask.for !== srcBlob) {
        const input = isSvg(srcBlob, srcName) ? await bitmapPng(bmp) : srcBlob; // the model reads pixels, not SVG
        const m = await removeBackground(input, status);
        mask = { for: srcBlob, bmp: await createImageBitmap(m) };
      }
      // Paint white wherever the mask says background.
      const mc = document.createElement("canvas");
      mc.width = w; mc.height = h;
      const mg = mc.getContext("2d", { willReadFrequently: true })!;
      const kx = mask.bmp.width / bmp.width, ky = mask.bmp.height / bmp.height;
      mg.drawImage(mask.bmp, sx * kx, sy * ky, sw * kx, sh * ky, 0, 0, w, h);
      const a = mg.getImageData(0, 0, w, h).data;
      const im = g.getImageData(0, 0, w, h);
      for (let i = 0; i < w * h; i++) {
        const al = a[i * 4 + 3] / 255;
        for (let q = 0; q < 3; q++) im.data[i * 4 + q] = im.data[i * 4 + q] * al + 255 * (1 - al);
      }
      g.putImageData(im, 0, 0);
      status("");
    } catch (e) {
      status(`Background removal failed: ${(e as Error).message ?? e}`);
    }
  }
  const rgba = g.getImageData(0, 0, w, h).data;
  worker.postMessage({ type: "image", rgba, w, h }, [rgba.buffer]);
  imgBitmap = c;
  imgW = w;
  imgH = h;
  preparedKey = key;
  $("img-info").textContent = `${srcName} · ${bmp.width}×${bmp.height} px`;
  await loadSvgLines(bmp.width, bmp.height);
  if (svgData) $("img-info").textContent = `${srcName} · ${+svgData.w.toFixed(1)} × ${+svgData.h.toFixed(1)} mm, ${svgData.layers.length} layers`;
}

/** A test card for the first visit: a gradient strip, a lit sphere and a coloured square. */
function sampleImage(): Promise<Blob> {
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
  rad.addColorStop(0, "#f8efe4");
  rad.addColorStop(0.6, "#b5552f");
  rad.addColorStop(1, "#2a0f08");
  g.fillStyle = rad;
  g.beginPath();
  g.arc(300, 470, 230, 0, 2 * Math.PI);
  g.fill();
  g.fillStyle = "#1f4fb8";
  g.fillRect(60, 650, 110, 110);
  g.fillStyle = "#000";
  g.font = "bold 56px Georgia, serif";
  g.textAlign = "center";
  g.fillText("Kalemkâr", 340, 765);
  return new Promise((ok) => c.toBlob((b) => ok(b!), "image/png"));
}

$<HTMLInputElement>("file").addEventListener("change", async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  await saveImage(f);
  await openImage(f, f.name);
});
stage.addEventListener("dragover", (e) => { e.preventDefault(); stage.classList.add("dragging"); });
stage.addEventListener("dragleave", () => stage.classList.remove("dragging"));
stage.addEventListener("drop", async (e) => {
  e.preventDefault();
  stage.classList.remove("dragging");
  const f = e.dataTransfer?.files?.[0];
  if (!f || !f.type.startsWith("image/")) return;
  await saveImage(f);
  await openImage(f, f.name);
});

// ---------- run & show ----------

let fresh: Promise<void> = Promise.resolve();
let freshDone = () => {};
async function run() {
  if (!srcBlob) return;
  fresh = new Promise((r) => (freshDone = r));
  $("busy").classList.add("on");
  if (prepKey() !== preparedKey) await prepare();
  worker.postMessage({ type: "run", id: ++runId, settings: structuredClone(S) });
}

worker.onmessage = (e) => {
  if (e.data.id !== runId) return;
  $("busy").classList.remove("on");
  result = e.data;
  drawPreview();
  freshDone();
};

function showOpts(): Show {
  return { upto: view.upto, travel: view.travel, image: view.image, margin: S.paper.margin };
}

function drawPreview() {
  if (!result) return;
  // Pen colours and widths can change without a new drawing.
  result.drawing.layers.forEach((pl, i) => {
    const l = S.layers[i];
    if (l) { pl.color = l.pen.color; pl.name = l.name; }
  });
  ghostBase = null;
  if (preview.cropState && srcBmp) preview.cropState = { full: fullNow(), img: srcBmp, c: { ...S.image.crop } };
  preview.setTimeline(timeline(result.drawing, S));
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
  const st = stats(result.drawing, S);
  const { w, h } = paperSize(S);
  const warn: string[] = [];
  const m = S.machine;
  if (m.workX > 0 && m.workY > 0 && (w > m.workX || h > m.workY)) {
    const fitsTurned = h <= m.workX && w <= m.workY;
    warn.push(`The paper (${+w.toFixed(1)} × ${+h.toFixed(1)} mm) is bigger than the work area${fitsTurned ? ": turn it to the other orientation." : "."}`);
  }
  if (m.zUp <= m.zDown) warn.push("Pen up Z must be above pen down Z.");
  if (m.zDown > 0) warn.push(`Pen down Z is ${m.zDown} mm: above the paper (Z0 = pen tip touching), so the pen will not draw. Use 0 or a little below, e.g. −0.5.`);
  if (m.zDown + 3 * m.testStep >= m.zUp) warn.push("The pen-pressure test's lightest line would be above Pen up Z: use a smaller test step.");
  S.layers.forEach((l) => {
    if (l.on && l.style === "halftone" && l.halftone.cell < l.pen.width * 2) warn.push(`${esc(l.name)}: cells under twice the pen width leave little room for tone.`);
  });
  if (!S.layers.some((l) => l.on)) warn.push("Every layer is switched off.");
  if (S.marks && S.paper.margin < 5) warn.push("Registration marks reach 4 mm into the margin: give it at least 5 mm.");
  const p = result.place;
  $("stats").innerHTML = `
    <span><b>${fmtTime(st.seconds)}</b> estimated</span>
    ${st.pens > 1 ? `<span><b>${st.pens}</b> pens</span>` : ""}
    <span><b>${st.lifts.toLocaleString()}</b> pen-downs</span>
    ${st.pauses ? `<span><b>${st.pauses}</b> pauses</span>` : ""}
    <span><b>${fmtLen(st.drawMm)}</b> drawn</span>
    <span><b>${fmtLen(st.travelMm)}</b> pen-up travel</span>
    <span>Paper <b>${+w.toFixed(1)} × ${+h.toFixed(1)}</b> mm · image <b>${p.w.toFixed(0)} × ${p.h.toFixed(0)}</b> mm</span>
    ${warn.map((t) => `<span class="warn">${t}</span>`).join("")}
  `;
}

const upto = $<HTMLInputElement>("v-upto");
upto.addEventListener("input", () => {
  // scrubbing: playback pauses where you let go, and resumes from there
  if (playing) pausePlay();
  view.upto = +upto.value / 1000;
  if (view.upto >= 1) stopPlay();
  else {
    preview.marker = true;
    setPlayUi("paused");
  }
  preview.update(showOpts());
});
$<HTMLInputElement>("v-travel").addEventListener("change", (e) => { view.travel = (e.target as HTMLInputElement).checked; preview.update(showOpts()); });
$<HTMLInputElement>("v-image").addEventListener("change", (e) => { view.image = (e.target as HTMLInputElement).checked; preview.update(showOpts()); });
$("v-fit").addEventListener("click", () => preview.fit());
/**
 * Use crop `c`, keeping what stays of the image exactly where it was on the paper
 * (scale and shift are adjusted), instead of fitting the new crop afresh.
 */
function setCrop(c: Crop, before: Crop) {
  if (srcBmp) {
    // From the settings alone (not from the last prepared image), so quick edits chain right.
    const full = fullPlace(placeImage(S, cropAspect(before), 1), before);
    Object.assign(S.image, placementFor(S, cropPlace(full, c), cropAspect(c)));
  }
  Object.assign(S.image.crop, c);
}
/** Width / height of the source image after crop `c`. */
const cropAspect = (c: Crop) => (srcW * (1 - (c.l + c.r) / 100)) / (srcH * (1 - (c.t + c.b) / 100));
/** Where the whole uncropped image lies under the current settings. */
const fullNow = () => fullPlace(placeImage(S, cropAspect(S.image.crop), 1), S.image.crop);
function setCropMode(on: boolean) {
  if (on && (!result || !srcBmp)) return;
  preview.cropState = on ? { full: fullNow(), img: srcBmp!, c: { ...S.image.crop } } : null;
  $("v-crop").classList.toggle("on", on);
  stage.classList.toggle("cropping", on);
  if (on) setMoveMode(false);
  preview.render();
}
function setMoveMode(on: boolean) {
  preview.moveMode = on;
  $("v-move").classList.toggle("on", on);
  stage.classList.toggle("moving", on);
  if (on) setCropMode(false);
  preview.render();
}
$("v-crop").addEventListener("click", () => setCropMode(!preview.cropState));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && preview.cropState) setCropMode(false); });
$("v-move").addEventListener("click", () => setMoveMode(!preview.moveMode));
// ---------- animation ----------

// Three states: stopped (the whole drawing), playing, paused (part drawn, pen marker shown).
let playing = 0; // animation frame id while playing
let lastFrame = 0;
const playBtn = $("v-play"), stopBtn = $<HTMLButtonElement>("v-stop"), speed = $<HTMLSelectElement>("v-speed");
function setPlayUi(state: "stopped" | "playing" | "paused") {
  playBtn.textContent = state === "playing" ? "❚❚ Pause" : state === "paused" ? "▶ Resume" : "▶ Play";
  playBtn.classList.toggle("on", state === "playing");
  stopBtn.disabled = state === "stopped";
}
function showProgress() {
  upto.value = String(Math.round(view.upto * 1000));
  preview.update(showOpts());
}
function pausePlay() {
  cancelAnimationFrame(playing);
  playing = 0;
  setPlayUi("paused");
  preview.render();
}
/** Stop: the whole drawing again, no marker. */
function stopPlay() {
  cancelAnimationFrame(playing);
  playing = 0;
  preview.marker = false;
  view.upto = 1;
  setPlayUi("stopped");
  showProgress();
}
function startPlay() {
  if (!result) return;
  if (view.upto >= 0.999) view.upto = 0; // from the start, unless resuming
  preview.marker = true;
  setPlayUi("playing");
  lastFrame = performance.now();
  const step = (now: number) => {
    // advance by the time since the last frame, so a speed change applies at once
    view.upto = Math.min(1, view.upto + (now - lastFrame) / (+speed.value * 1000));
    lastFrame = now;
    if (view.upto >= 1) {
      playing = 0;
      stopPlay();
      return;
    }
    showProgress();
    playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}
playBtn.addEventListener("click", () => (playing ? pausePlay() : startPlay()));
stopBtn.addEventListener("click", stopPlay);
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" || e.repeat) return;
  const t = e.target as HTMLElement;
  if (t.closest("input, select, textarea, button")) return;
  e.preventDefault();
  if (playing) pausePlay();
  else startPlay();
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
const slug = (t: string) => t.replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "") || "kalemkar";
function baseName() {
  const paper = S.paper.preset === "custom" ? `${S.paper.w}x${S.paper.h}` : S.paper.preset;
  return `${slug(srcName || "kalemkar")}-${paper}`;
}
const menu = $("gcode-menu");
async function gcodeFile(which?: number[], from = 0) {
  await fresh; // never write a drawing the settings have already moved on from
  if (!result) return;
  const d = result.drawing;
  const names = (which ?? d.layers.map((_, i) => i)).filter((i) => d.layers[i].items.length).map((i) => slug(d.layers[i].name));
  const ext = EXT[S.machine.dialect];
  const tail = from ? `-from-${from + 1}` : "";
  download(writeGcode(d, S, `Kalemkar - ${baseName()} - ${names.join(" + ")}${from ? ` - resume at ${from + 1}` : ""}`, which, from), `${baseName()}-${names.join("+")}${tail}.${ext}`, "text/plain");
}
$("dl-gcode").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!result) return;
  const used = result.drawing.layers.map((l, i) => [l, i] as const).filter(([l]) => l.items.length);
  const paused = view.upto < 1;
  if (used.length <= 1 && !paused) { gcodeFile(); return; }
  if (!menu.hidden) { menu.hidden = true; return; }
  menu.innerHTML = "";
  const add = (label: string, sub: string, fn: () => void) => {
    const b = document.createElement("button");
    b.innerHTML = `<b>${label}</b><span>${sub}</span>`;
    b.addEventListener("click", () => { menu.hidden = true; fn(); });
    menu.append(b);
  };
  const all = fmtTime(stats(result.drawing, S).seconds);
  add(used.length > 1 ? "All pens, one file" : "The whole drawing", used.length > 1 ? `${all} · stops (M0) to change the pen between layers` : `${all} · from the start`, () => gcodeFile());
  if (paused) {
    const at = preview.doneItems, total = result.drawing.layers.reduce((a, l) => a + l.items.length, 0);
    add("▶ From the pen position", `resume: pen-down ${(at + 1).toLocaleString()} of ${total.toLocaleString()}, where the replay is paused`, () => gcodeFile(undefined, at));
  }
  if (used.length > 1) for (const [l, i] of used) add(`<i class="swatch" style="background:${l.color}"></i>${esc(l.name)} only`, `${fmtTime(stats(result.drawing, S, [i]).seconds)} · ${l.items.length.toLocaleString()} pen-downs`, () => gcodeFile([i]));
  menu.hidden = false;
});
document.addEventListener("click", (e) => { if (!menu.hidden && !(e.target as HTMLElement).closest(".menu")) menu.hidden = true; });
$("dl-svg").addEventListener("click", () => {
  if (!result) return;
  download(writeSvg(result.drawing), `${baseName()}.svg`, "image/svg+xml");
});

// In lines mode the style sections do nothing: show the SVG layers instead.
{
  const secs = Array.from(panel.querySelectorAll<HTMLElement>(":scope > details.sec"));
  const byTitle = (t: string) => secs.find((d) => d.querySelector("summary span")?.firstChild?.textContent === t);
  const styleSecs = ["Layers", "Style", "Tone", "Pen"].map(byTitle).filter(Boolean) as HTMLElement[];
  updaters.push(() => {
    const lines = linesMode();
    for (const d of styleSecs) d.hidden = lines;
    if (svgSection) svgSection.hidden = !lines;
  });
  // crop works on pictures only
  const cropBits = Array.from(panel.querySelectorAll<HTMLElement>(".row, .note")).filter((r) => /^Crop/.test(r.querySelector("label")?.textContent ?? r.textContent ?? ""));
  updaters.push(() => { for (const r of cropBits) r.hidden = linesMode(); });
}

// ---------- start ----------

updaters.forEach((u) => u());
loadImage().then(async (b) => {
  if (b) await openImage(b, (b as File).name || "saved image", false);
  else await openImage(await sampleImage(), "Test card");
});

// Dev only: a handle for the automated UI checks.
if (import.meta.env.DEV) (window as any).__kk = { preview, S, place: () => result?.place };

updaters.push(() => {
  const b = $("v-move");
  b.textContent = movingText() ? "Move text" : "Move image";
  b.title = movingText() ? "Drag to move the text, wheel to size it (or hold Shift)" : "Drag to move the image, wheel to scale it (or hold Shift)";
});
updaters.forEach((u) => u());
