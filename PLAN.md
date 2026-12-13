# Kalemkar — Project Plan & Decisions

> Image-to-pen-plotter art for a CNC with a pen holder.

Name: *kalemkâri* is the traditional craft of drawing patterns on cloth with a pen;
a *kalemkâr* is its artist. The repo name is `kalemkar`, without diacritics.
Sister project of `kundekar`, with the same stack and the same deploy.

## 1. Goal

- Input: an image, the paper size, the machine, and the pen (tip width).
- Output: G-code that draws the image with the pen (Z = pen up/down), plus SVG.
- Styles: halftone (dots / circles / lines), stippling, hatching and cross-hatching,
  outline, and later others (spiral, squiggle, TSP art, …).

## 2. Stack

- Vite + TypeScript, no framework; served from GitHub Pages (`gh-pages` branch).
- `src/core/` is DOM-free: image → strokes (`Drawing`) → G-code / SVG.
- Everything runs locally in the browser; images are never uploaded.

## 3. Decisions (2026-12-13)

- **Output:** every common G-code flavour, Mach3 (.tap) first; also GRBL (.nc) and
  generic (.gcode). Metric, absolute, G91.1 incremental arc centres.
- **Pen holder on Z.** Pen up/down is a Z move; both heights are settings. Defaults:
  down −0.5 mm (Z0 = tip touching the paper), up 2 mm. Every halftone dot is one lift,
  so the lift height drives drawing time; 5 mm is safe but slow.
- **Paper:** presets from A5 to A0, B sizes, US sizes and posters up to 70×100, plus a
  custom size; portrait or landscape; a margin.
- **Order:** greedy nearest neighbour on item ends (items may run backwards), with a
  spatial grid so 100k dots order in well under a second.

- **Placement:** the image fits inside the margins at 100 %; scale (to 400 % by slider,
  more by the wheel), shift, turn and mirror freely. Patterns (halftone grid, rows,
  spiral) are anchored on the image centre so they move with it. Everything is cut at
  the margins.
- **Outline:** both modes run on a darkness grid in paper mm and trace with marching
  squares, so lines are continuous. Edges use DoG zero crossings with a gradient floor
  (Canny was tried: fragmented chains, false edges in smooth shading).

## 4. Next

- Stippling (weighted Voronoi), TSP art.
- Several pens / colours (one file per pen).
- Servo pen holders (M3 S / M5) as an option.
