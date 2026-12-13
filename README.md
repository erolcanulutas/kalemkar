# Kalemkâr

Pen-plotter art for a CNC with a pen holder, in the browser.

**Open the app:** https://erolcanulutas.github.io/kalemkar/

Kalemkar turns an image into line art a pen can draw: halftone, stippling, hatching,
outline and similar styles. It outputs G-code for the CNC (pen up/down on Z) and SVG.

*Kalemkâri* is the traditional craft of drawing and painting patterns on cloth with a
pen (*kalem*); a *kalemkâr* is the artist who does it. Sister project of
[Kündekâr](https://github.com/erolcanulutas/kundekar).

## Roadmap

- [x] Repo setup
- [x] **MVP 1:** image in, real-scale preview, G-code (Mach3 .tap, GRBL .nc, generic) and SVG out;
      halftone, hatching and squiggle; nearest-neighbour drawing order; time estimate;
      paper presets from A5 to 70×100 posters or a custom size
- [x] Outline style (tone contours or edges); squiggle along lines, a spiral or circles;
      place the image freely: scale up to 400 %, move, turn, mirror, run off the paper
- [x] ⓘ help on every setting; *Before you draw*: an air-run frame file (pen up, stops
      at each corner) and a pen-pressure test (7 lines round Pen down Z); optional M0
      pauses every N minutes to check the pen
- [ ] Stacked styles (e.g. outline + hatching on one sheet), several pens / colours
- [ ] More styles: stippling, TSP art; drawing animation; saved presets
- [ ] Multiple pens / colors

See [PLAN.md](PLAN.md) for the design.

## How it works

Pick an image, a paper size and a style; the preview shows the drawing at real scale
with the real pen width. Place the image with **Size**, **Move**, **Rotate** and **Mirror**,
or switch on **Move image** under the preview and drag it (the wheel scales it; Shift does
the same without the switch). The image may run off the paper: the pen only draws inside
the margins. **G-code** draws it with the pen on Z:

- X0 Y0 = the paper's bottom-left corner (or its centre), Z0 = the pen tip just touching
  the paper.
- Pen down is a feed move to *Pen down Z* (default −0.5 mm, a little pressure on a
  spring-loaded holder); pen up is a rapid to *Pen up Z* (default 2 mm).
- Halftone dots are filled with concentric full circles (G2), so files stay small.
- **Before you draw** gives two short files: a frame run (the pen stays up and goes
  round the drawing, stopping at each corner) and a pen-pressure test (seven lines
  at seven depths round your Pen down Z; pick the lightest solid one).

| Style | What it draws |
|---|---|
| Halftone | A rotated grid of dots, each dot's area following the darkness |
| Hatching | Straight lines in up to four directions, each layer for a darker tone |
| Squiggle | Lines (any direction), a spiral or circles that wave harder and faster where the image is darker |
| Outline | *Contours of tone*: one line per tone step, like a contour map. *Edges*: the outlines of shapes (zero crossings of a difference of blurs, kept where the tone changes fast) |

Everything runs locally in the browser; images are never uploaded. Settings and the
last image are kept in the browser.

## Development

Requires Node 20+.

```sh
npm install
npm run dev       # local dev server
npm run build     # type-check + production build into dist/
npm run deploy    # build and publish dist/ to the gh-pages branch
```

The core (`src/core/`) has no DOM dependencies, so it can later run in Node.

## Safety

Generated G-code drives a real machine. Simulate it first, check the zero points and
the pen-up height, and do an air run before drawing.
