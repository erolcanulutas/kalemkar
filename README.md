# Kalemkâr

Pen-plotter art for a CNC with a pen holder, in the browser.

**Open the app:** https://erolcanulutas.github.io/kalemkar/ (coming soon)

Kalemkar turns an image into line art a pen can draw: halftone, stippling, hatching,
outline and similar styles. It outputs G-code for the CNC (pen up/down on Z) and SVG.

*Kalemkâri* is the traditional craft of drawing and painting patterns on cloth with a
pen (*kalem*); a *kalemkâr* is the artist who does it. Sister project of
[Kündekâr](https://github.com/erolcanulutas/kundekar).

## Roadmap

- [x] Repo setup
- [ ] **MVP 1:** image in, one style (halftone), real-scale preview, G-code and SVG out
- [ ] More styles: stippling, hatching / cross-hatching, outline, spiral, squiggle
- [ ] Path optimisation (shortest pen-up travel), drawing-time estimate
- [ ] Multiple pens / colors

See [PLAN.md](PLAN.md) for the design.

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
