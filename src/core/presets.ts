// Built-in starting points: whole layer stacks. The image, paper and machine stay as they are.

import { DEFAULT_LAYER, type Layer } from "./settings";

type Part = { [K in keyof Layer]?: Layer[K] extends object ? Partial<Layer[K]> : Layer[K] };
const L = (o: Part): Layer => {
  const base = structuredClone(DEFAULT_LAYER);
  base.auto = !o.name; // a preset's own names stay
  for (const [k, v] of Object.entries(o)) (base as any)[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...(base as any)[k], ...v } : v;
  return base;
};

export const PRESETS: { id: string; name: string; layers: () => Layer[] }[] = [
  { id: "halftone", name: "Classic halftone", layers: () => [L({ name: "Halftone" })] },
  { id: "fine-halftone", name: "Fine halftone, outline dots", layers: () => [L({ name: "Halftone", halftone: { cell: 2, fill: "circle", angle: 45 } as any, pen: { width: 0.3, color: "#1d2a4d" } })] },
  {
    id: "outline-hatch",
    name: "Outline + hatching (2 pens)",
    layers: () => [
      L({ name: "Shading", style: "hatch", tone: { brightness: 25 } as any, hatch: { spacing: 1.8, layers: 3 } as any, pen: { width: 0.3, color: "#5a6170" } }),
      L({ name: "Outline", style: "outline", outline: { mode: "levels", levels: 1, smooth: 0.8 } as any, pen: { width: 0.7, color: "#111111" } }),
    ],
  },
  {
    id: "cmyk",
    name: "CMYK halftone (4 pens)",
    layers: () => [
      L({ name: "Cyan", source: "c", halftone: { cell: 2.5, angle: 15 } as any, pen: { width: 0.5, color: "#0098d8" } }),
      L({ name: "Magenta", source: "m", halftone: { cell: 2.5, angle: 75 } as any, pen: { width: 0.5, color: "#d6007e" } }),
      L({ name: "Yellow", source: "y", halftone: { cell: 2.5, angle: 0 } as any, pen: { width: 0.5, color: "#f2d200" } }),
      L({ name: "Black", source: "k", halftone: { cell: 2.5, angle: 45 } as any, pen: { width: 0.5, color: "#111111" } }),
    ],
  },
  { id: "spiral", name: "Spiral squiggle", layers: () => [L({ name: "Spiral", style: "squiggle", squiggle: { path: "spiral", spacing: 1.6, minWave: 0.7, maxWave: 8 } as any })] },
  { id: "stipple", name: "Stippling", layers: () => [L({ name: "Stipple", style: "stipple", pen: { width: 0.5, color: "#111111" } })] },
  { id: "tsp", name: "TSP one-line art", layers: () => [L({ name: "One line", style: "tsp", pen: { width: 0.4, color: "#111111" } })] },
  {
    id: "contour-map",
    name: "Contour map",
    layers: () => [L({ name: "Contours", style: "outline", outline: { mode: "levels", levels: 8, smooth: 1.2 } as any, pen: { width: 0.4, color: "#7a3b16" } })],
  },
  { id: "flow", name: "Flow lines, like an engraving", layers: () => [L({ style: "flow" })] },
  { id: "ridges", name: "Ridges, fine pen", layers: () => [L({ style: "ridges", ridges: { spacing: 2, height: 7 }, pen: { width: 0.3 } })] },
];
