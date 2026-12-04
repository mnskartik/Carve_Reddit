// General (possibly non-convex, multi-piece) shapes and cuts.
// Straight cuts are half-planes; freehand cuts are strokes that split the shape
// into pieces, of which the ones containing a "keep" point survive.
// Everything here is deterministic so the server can re-score submissions.

import * as pcNs from 'polygon-clipping';
import type { MultiPolygon, Pair, Polygon } from 'polygon-clipping';
import type { Plane, Vec } from './geometry';

// The package's runtime ESM export is a default object while its types declare
// named exports; support both shapes.
const pc: typeof pcNs =
  (pcNs as unknown as { default?: typeof pcNs }).default ?? pcNs;

export type Shape = MultiPolygon;
export type { Pair, Polygon };

/** A freehand (or straight) stroke cut. Flat [x0, y0, x1, y1, …] arrays keep payloads small. */
export type Stroke = { pts: number[]; keep: number[] };
export type Cut = Plane | Stroke;

export const isStroke = (c: Cut): c is Stroke => 'pts' in c;

export const HW = 0.5;
export const HH = 0.62;
const FAR = 3;
const KERF = 0.0015;
export const MAX_STROKE_POINTS = 64;
export const MAX_KEEP_POINTS = 8;

export const blockShape = (): Shape => [
  [
    [
      [-HW, -HH],
      [HW, -HH],
      [HW, HH],
      [-HW, HH],
      [-HW, -HH],
    ],
  ],
];
export const BLOCK_AREA = 4 * HW * HH;

export const toPts = (flat: readonly number[]): Vec[] => {
  const out: Vec[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ x: flat[i]!, y: flat[i + 1]! });
  return out;
};
export const toFlat = (pts: readonly Vec[]): number[] =>
  pts.flatMap((p) => [Math.round(p.x * 1e4) / 1e4, Math.round(p.y * 1e4) / 1e4]);

// ---------------------------------------------------------------- measures

const ringArea = (r: readonly Pair[]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const u = r[i]!;
    const v = r[(i + 1) % r.length]!;
    a += u[0] * v[1] - v[0] * u[1];
  }
  return Math.abs(a) / 2;
};

export const polygonArea = (p: Polygon): number =>
  p.reduce((s, r, i) => s + (i === 0 ? ringArea(r) : -ringArea(r)), 0);

export const shapeArea = (s: Shape): number => s.reduce((a, p) => a + polygonArea(p), 0);

const inRing = (r: readonly Pair[], x: number, y: number): boolean => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i]!;
    const [xj, yj] = r[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

export const inPolygon = (p: Polygon, x: number, y: number): boolean =>
  p.length > 0 && inRing(p[0]!, x, y) && !p.slice(1).some((h) => inRing(h, x, y));

export const inShape = (s: Shape, x: number, y: number): boolean =>
  s.some((p) => inPolygon(p, x, y));

const segDist = (px: number, py: number, a: Pair, b: Pair): number => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
};

const edgeDist = (p: Polygon, x: number, y: number): number => {
  let m = Infinity;
  for (const r of p) for (let i = 0; i < r.length; i++) m = Math.min(m, segDist(x, y, r[i]!, r[(i + 1) % r.length]!));
  return m;
};

/** A point well inside the polygon (deterministic grid search for the deepest point). */
export const interiorPoint = (p: Polygon): Vec => {
  const outer = p[0]!;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of outer) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  let best = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  let bestD = -1;
  const N = 18;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const x = minX + ((maxX - minX) * (i + 0.5)) / (N + 1);
      const y = minY + ((maxY - minY) * (j + 0.5)) / (N + 1);
      if (!inPolygon(p, x, y)) continue;
      const d = edgeDist(p, x, y);
      if (d > bestD) {
        bestD = d;
        best = { x, y };
      }
    }
  }
  return { x: Math.round(best.x * 1e4) / 1e4, y: Math.round(best.y * 1e4) / 1e4 };
};

export const shapeCentroid = (s: Shape): Vec => {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (const p of s) {
    p.forEach((r, ri) => {
      const sign = ri === 0 ? 1 : -1;
      let ra = 0;
      let rx = 0;
      let ry = 0;
      for (let i = 0; i < r.length; i++) {
        const u = r[i]!;
        const v = r[(i + 1) % r.length]!;
        const c = u[0] * v[1] - v[0] * u[1];
        ra += c;
        rx += (u[0] + v[0]) * c;
        ry += (u[1] + v[1]) * c;
      }
      const k = Math.sign(ra) * sign;
      a += Math.abs(ra) * sign;
      cx += rx * k;
      cy += ry * k;
    });
  }
  return Math.abs(a) < 1e-12 ? { x: 0, y: 0 } : { x: cx / (3 * a), y: cy / (3 * a) };
};

// ---------------------------------------------------------------- cutting

const halfPlaneShape = (pl: Plane): Shape => {
  const cx = pl.nx * pl.d;
  const cy = pl.ny * pl.d;
  const ux = -pl.ny;
  const uy = pl.nx;
  const a: Pair = [cx - FAR * ux, cy - FAR * uy];
  const b: Pair = [cx + FAR * ux, cy + FAR * uy];
  const c: Pair = [b[0] - FAR * pl.nx, b[1] - FAR * pl.ny];
  const d: Pair = [a[0] - FAR * pl.nx, a[1] - FAR * pl.ny];
  return [[[a, b, c, d, a]]];
};

/** Extend both ends of a stroke straight outwards so it always crosses the shape. */
export const extendStroke = (pts: readonly Vec[]): Vec[] => {
  if (pts.length < 2) return [...pts];
  const dirAt = (from: Vec, list: readonly Vec[]) => {
    let to = list[0]!;
    for (const q of list) {
      to = q;
      if (Math.hypot(q.x - from.x, q.y - from.y) > 0.03) break;
    }
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  };
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const d0 = dirAt(first, pts.slice(1));
  const d1 = dirAt(last, [...pts].reverse().slice(1));
  return [
    { x: first.x + d0.x * FAR, y: first.y + d0.y * FAR },
    ...pts,
    { x: last.x + d1.x * FAR, y: last.y + d1.y * FAR },
  ];
};

/** Thin "kerf" polygon along a polyline (segment quads + joint diamonds). */
const kerf = (pts: readonly Vec[]): Shape => {
  const out: Shape = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy);
    if (l < 1e-9) continue;
    const nx = (-dy / l) * KERF;
    const ny = (dx / l) * KERF;
    const q: Pair[] = [
      [a.x + nx, a.y + ny],
      [b.x + nx, b.y + ny],
      [b.x - nx, b.y - ny],
      [a.x - nx, a.y - ny],
    ];
    out.push([[...q, q[0]!]]);
  }
  for (const p of pts) {
    const k = KERF * 1.5;
    const d: Pair[] = [
      [p.x + k, p.y],
      [p.x, p.y + k],
      [p.x - k, p.y],
      [p.x, p.y - k],
    ];
    out.push([[...d, d[0]!]]);
  }
  return out;
};

/** Split a shape along a stroke (ends extended). Returns the separate pieces. */
export const splitShape = (s: Shape, stroke: readonly Vec[]): Polygon[] => {
  if (!s.length || stroke.length < 2) return s;
  const k = kerf(extendStroke(stroke));
  if (!k.length) return s;
  return pc.difference(s, k);
};

const MIN_PIECE = BLOCK_AREA * 0.0015;

/** Pieces that matter (tiny crumbs from a wobbly hand are dropped). */
export const meaningfulPieces = (pieces: Polygon[]): Polygon[] =>
  pieces.filter((p) => polygonArea(p) > MIN_PIECE);

export const applyCut = (s: Shape, cut: Cut): Shape => {
  if (!s.length) return s;
  if (!isStroke(cut)) return pc.intersection(s, halfPlaneShape(cut));
  const keep = toPts(cut.keep);
  const pieces = meaningfulPieces(splitShape(s, toPts(cut.pts)));
  return pieces.filter((p) => keep.some((k) => inPolygon(p, k.x, k.y)));
};

export const carveCuts = (cuts: readonly Cut[]): Shape =>
  cuts.reduce<Shape>((s, c) => applyCut(s, c), blockShape());

/**
 * Like carveCuts, but returns null instead of throwing on degenerate geometry
 * (polygon booleans can fail on pathological, e.g. hand-crafted, input).
 */
export const safeCarve = (cuts: readonly Cut[]): Shape | null => {
  try {
    return carveCuts(cuts);
  } catch {
    return null;
  }
};

/** Split, or null if the geometry library rejects the input. */
export const safeSplit = (s: Shape, stroke: readonly Vec[]): Polygon[] | null => {
  try {
    return splitShape(s, stroke);
  } catch {
    return null;
  }
};

export const safeApplyCut = (s: Shape, cut: Cut): Shape | null => {
  try {
    return applyCut(s, cut);
  } catch {
    return null;
  }
};

export const intersectShapes = (a: Shape, b: Shape): Shape =>
  a.length && b.length ? pc.intersection(a, b) : [];
export const subtractShapes = (a: Shape, b: Shape): Shape =>
  !a.length ? [] : !b.length ? a : pc.difference(a, b);

export const iouShapes = (a: Shape, b: Shape): number => {
  if (!a.length || !b.length) return 0;
  try {
    const inter = shapeArea(pc.intersection(a, b));
    const uni = shapeArea(pc.union(a, b));
    return uni > 0 ? Math.min(1, inter / uni) : 0;
  } catch {
    return 0;
  }
};

export const scoreShapes = (carved: Shape, target: Shape): number =>
  Math.round(iouShapes(carved, target) * 1000) / 10;

/** Ramer–Douglas–Peucker simplification for freehand strokes. */
export const simplify = (pts: readonly Vec[], tol: number): Vec[] => {
  if (pts.length <= 2) return [...pts];
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = pts[s]!;
    const b = pts[e]!;
    let md = -1;
    let mi = -1;
    for (let i = s + 1; i < e; i++) {
      const p = pts[i]!;
      const d = segDist(p.x, p.y, [a.x, a.y], [b.x, b.y]);
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > tol && mi > 0) {
      keep[mi] = true;
      stack.push([s, mi], [mi, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
};

/** Validate & normalise untrusted cuts (from the network). */
export const sanitizeCuts = (raw: unknown, maxCuts: number): Cut[] | null => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > maxCuts) return null;
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 4;
  const out: Cut[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) return null;
    const o = r as Record<string, unknown>;
    if ('pts' in o) {
      const { pts, keep } = o;
      if (!Array.isArray(pts) || !Array.isArray(keep)) return null;
      if (pts.length < 4 || pts.length % 2 || pts.length > MAX_STROKE_POINTS * 2) return null;
      if (keep.length < 2 || keep.length % 2 || keep.length > MAX_KEEP_POINTS * 2) return null;
      if (!pts.every(fin) || !keep.every(fin)) return null;
      out.push({ pts: [...pts], keep: [...keep] });
    } else {
      const { nx, ny, d } = o;
      if (!fin(nx) || !fin(ny) || !fin(d)) return null;
      const len = Math.hypot(nx, ny);
      if (len < 1e-6) return null;
      out.push({ nx: nx / len, ny: ny / len, d: d / len });
    }
  }
  return out;
};

/** Compact rounding for storage/transport. */
export const packCuts = (cuts: readonly Cut[]): Cut[] =>
  cuts.map((c) =>
    isStroke(c)
      ? { pts: c.pts.map((v) => Math.round(v * 1e4) / 1e4), keep: c.keep.map((v) => Math.round(v * 1e4) / 1e4) }
      : {
          nx: Math.round(c.nx * 1e5) / 1e5,
          ny: Math.round(c.ny * 1e5) / 1e5,
          d: Math.round(c.d * 1e5) / 1e5,
        }
  );

export const twistShape = (s: Shape, rot: number, mirror: boolean): Shape => {
  const c = Math.cos(rot);
  const sn = Math.sin(rot);
  return s.map((p) =>
    p.map((r) =>
      r.map(([x0, y]): Pair => {
        const x = mirror ? -x0 : x0;
        return [c * x - sn * y, sn * x + c * y];
      })
    )
  );
};

/**
 * Where a carving wins and loses: each part as a fraction of the union, so
 * match + extra + missed = 1 and match is the IoU. `extraShape` is material left
 * outside the target; `missedShape` is target that was cut away.
 */
export type Breakdown = {
  match: number;
  extra: number;
  missed: number;
  extraShape: Shape;
  missedShape: Shape;
};

export const compareShapes = (carved: Shape, target: Shape): Breakdown | null => {
  try {
    const inter = shapeArea(intersectShapes(carved, target));
    const extraShape = subtractShapes(carved, target);
    const missedShape = subtractShapes(target, carved);
    const e = shapeArea(extraShape);
    const x = shapeArea(missedShape);
    const u = inter + e + x;
    if (u <= 0) return null;
    return { match: inter / u, extra: e / u, missed: x / u, extraShape, missedShape };
  } catch {
    return null;
  }
};

/** The line a cut runs along, extended past the block (for drawing replays). */
export const cutPath = (cut: Cut): Vec[] => {
  if (isStroke(cut)) return extendStroke(toPts(cut.pts));
  const cx = cut.nx * cut.d;
  const cy = cut.ny * cut.d;
  return [
    { x: cx + FAR * cut.ny, y: cy - FAR * cut.nx },
    { x: cx - FAR * cut.ny, y: cy + FAR * cut.nx },
  ];
};
