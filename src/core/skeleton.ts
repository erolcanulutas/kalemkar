// Centre lines of shapes in a mask: Zhang-Suen thinning down to one pixel, then the
// thin pixels walked into polylines. Used to draw letters with a single stroke.

/** Polylines (pixel centres, x right, y down) along the middle of the mask's shapes. */
export function skeletonPaths(v: Float32Array, W: number, H: number, threshold = 0.5): number[][] {
  // a frame of empty pixels round the mask keeps the neighbour lookups simple
  const w = W + 2, h = H + 2;
  const im = new Uint8Array(w * h);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (v[j * W + i] >= threshold) im[(j + 1) * w + i + 1] = 1;
  thin(im, w, h);
  return trace(im, w, h).map((p) => p.map((c, k) => c - 1 + (k % 2 === 0 ? 0.5 : 0.5)));
}

// neighbours P2..P9 clockwise from north
const DX = [0, 1, 1, 1, 0, -1, -1, -1], DY = [-1, -1, 0, 1, 1, 1, 0, -1];

function thin(im: Uint8Array, w: number, h: number) {
  const del: number[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const o = y * w + x;
          if (!im[o]) continue;
          const p = DX.map((dx, k) => im[(y + DY[k]) * w + x + dx]);
          const b = p.reduce((a, c) => a + c, 0);
          if (b < 2 || b > 6) continue;
          let a = 0;
          for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) a++;
          if (a !== 1) continue;
          if (pass === 0 ? p[0] * p[2] * p[4] || p[2] * p[4] * p[6] : p[0] * p[2] * p[6] || p[0] * p[4] * p[6]) continue;
          del.push(o);
        }
      for (const o of del) im[o] = 0;
      if (del.length) changed = true;
    }
  }
}

/** Walk the one-pixel lines into polylines: from ends and forks first, then closed loops. */
function trace(im: Uint8Array, w: number, h: number): number[][] {
  // Neighbours along the line: the four straight ones, and a diagonal one only when no
  // straight neighbour already links the two (on a staircase the corner pixel carries
  // the line; counting the diagonal too would make every step look like a fork).
  const nb = (o: number): number[] => {
    const x = o % w, y = (o - x) / w, out: number[] = [];
    for (let k = 0; k < 8; k++) {
      const q = (y + DY[k]) * w + x + DX[k];
      if (!im[q]) continue;
      if (k % 2 === 1 && (im[(y + DY[k]) * w + x] || im[y * w + x + DX[k]])) continue;
      out.push(q);
    }
    return out;
  };
  const deg = new Uint8Array(w * h);
  const on: number[] = [];
  for (let o = 0; o < w * h; o++) if (im[o]) { deg[o] = nb(o).length; on.push(o); }
  const used = new Set<number>(); // edges, as a * N + b with a < b
  const N = w * h;
  const ek = (a: number, b: number) => (a < b ? a * N + b : b * N + a);
  const xy = (o: number) => [o % w, Math.floor(o / w)];
  const out: number[][] = [];
  const walk = (start: number, next: number) => {
    const path = [...xy(start)];
    let prev = start, cur = next;
    used.add(ek(prev, cur));
    for (;;) {
      path.push(...xy(cur));
      if (deg[cur] !== 2) break;
      const n = nb(cur).find((q) => q !== prev && !used.has(ek(cur, q)));
      if (n === undefined) break;
      used.add(ek(cur, n));
      prev = cur;
      cur = n;
    }
    if (path.length >= 4) out.push(path);
  };
  for (const o of on) if (deg[o] !== 2) for (const q of nb(o)) if (!used.has(ek(o, q))) walk(o, q);
  for (const o of on) for (const q of nb(o)) if (!used.has(ek(o, q))) walk(o, q); // loops (O, 0)
  for (const o of on) if (deg[o] === 0) out.push([...xy(o)]); // a dot (the stop of an i)
  return out;
}

/**
 * Takes out the pixel staircase of a traced centre line: a few rounds of neighbour
 * averaging (the ends stay put, so strokes still meet), for straight diagonals and
 * round curves. Then simplify with about a pixel's tolerance.
 */
export function smoothPath(p: number[], rounds = 3): number[] {
  const n = p.length / 2;
  if (n < 3) return p;
  const closed = Math.hypot(p[0] - p[p.length - 2], p[1] - p[p.length - 1]) < 1e-9;
  let a = p.slice();
  for (let r = 0; r < rounds; r++) {
    const b = a.slice();
    for (let i = 1; i < n - 1; i++)
      for (const c of [0, 1]) b[2 * i + c] = (a[2 * (i - 1) + c] + 2 * a[2 * i + c] + a[2 * (i + 1) + c]) / 4;
    if (closed && n > 3) {
      // a loop (O, 0) has no ends: smooth through the joint too
      for (const c of [0, 1]) b[c] = b[2 * (n - 1) + c] = (a[2 * (n - 2) + c] + 2 * a[c] + a[2 + c]) / 4;
    }
    a = b;
  }
  return a;
}
