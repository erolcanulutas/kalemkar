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

## 3. Open questions

- Machine controller and G-code dialect (Mach3 .tap like Kundekar? GRBL?).
- Pen holder: spring-loaded on Z, or a servo/solenoid (M3/M5)?
- Pen-down Z, pen-up Z, draw and travel feeds.
- Typical paper/board sizes and pen widths.
