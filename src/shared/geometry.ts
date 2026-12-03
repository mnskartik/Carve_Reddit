// Pure 2D geometry + daily puzzle generation shared by client and server.
// World space: y points up, the block is centred on the origin.

export type Vec = { x: number; y: number };
export type Poly = Vec[];
/** Half-plane that is KEPT: nx*x + ny*y <= d. (nx, ny) is a unit vector. */
export type Plane = { nx: number; ny: number; d: number };

export type Material = 'marble' | 'wood' | 'ice';
export const MATERIALS: readonly Material[] = ['marble', 'wood', 'ice'];

export const BLOCK_HW = 0.5;
export const BLOCK_HH = 0.62;
export const MAX_CUTS = 5;

export const blockPoly = (): Poly => [
  { x: -BLOCK_HW, y: -BLOCK_HH },
  { x: BLOCK_HW, y: -BLOCK_HH },
  { x: BLOCK_HW, y: BLOCK_HH },
  { x: -BLOCK_HW, y: BLOCK_HH },
];

export const area = (p: Poly): number => {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const u = p[i]!;
    const v = p[(i + 1) % p.length]!;
    a += u.x * v.y - v.x * u.y;
  }
  return Math.abs(a) / 2;
};

export const centroid = (p: Poly): Vec => {
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const u = p[i]!;
    const v = p[(i + 1) % p.length]!;
    const c = u.x * v.y - v.x * u.y;
    a += c;
    cx += (u.x + v.x) * c;
    cy += (u.y + v.y) * c;
  }
  if (Math.abs(a) < 1e-12) {
    const n = Math.max(1, p.length);
    return {
      x: p.reduce((s, q) => s + q.x, 0) / n,
      y: p.reduce((s, q) => s + q.y, 0) / n,
    };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
};

/** Sutherland–Hodgman clip of a convex polygon against one half-plane. */
export const clip = (poly: Poly, pl: Plane): Poly => {
  const out: Poly = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const da = pl.nx * a.x + pl.ny * a.y - pl.d;
    const db = pl.nx * b.x + pl.ny * b.y - pl.d;
    if (da <= 0) out.push(a);
    if ((da <= 0) !== (db <= 0)) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out.length >= 3 ? out : [];
};

export const flipPlane = (pl: Plane): Plane => ({
  nx: -pl.nx,
  ny: -pl.ny,
  d: -pl.d,
});

/** Plane through segment a→b; returns null for degenerate segments. */
export const planeFromLine = (a: Vec, b: Vec): Plane | null => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return null;
  const nx = -dy / len;
  const ny = dx / len;
  return { nx, ny, d: nx * a.x + ny * a.y };
};

export const carve = (planes: readonly Plane[]): Poly => {
  let p = blockPoly();
  for (const pl of planes) {
    if (p.length === 0) break;
    p = clip(p, pl);
  }
  return p;
};

/** Intersection-over-union of two convex polygons (0..1). */
export const iou = (a: Poly, b: Poly): number => {
  if (a.length < 3 || b.length < 3) return 0;
  let inter: Poly = a;
  // Ensure b is counter-clockwise so edge normals point outward.
  const ccw = signedArea(b) > 0;
  for (let i = 0; i < b.length && inter.length; i++) {
    const u = b[i]!;
    const v = b[(i + 1) % b.length]!;
    const pl = planeFromLine(u, v);
    if (!pl) continue;
    // For CCW polygon the interior is on the left of u→v, i.e. n·p >= d.
    inter = clip(inter, ccw ? flipPlane(pl) : pl);
  }
  const ai = area(inter);
  const u = area(a) + area(b) - ai;
  return u > 0 ? ai / u : 0;
};

const signedArea = (p: Poly): number => {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const u = p[i]!;
    const v = p[(i + 1) % p.length]!;
    s += u.x * v.y - v.x * u.y;
  }
  return s / 2;
};

export const scorePercent = (carved: Poly, target: Poly): number =>
  Math.round(iou(carved, target) * 1000) / 10;

/** Validate & normalise untrusted planes (from the network). */
export const sanitizePlanes = (raw: unknown): Plane[] | null => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CUTS) return null;
  const out: Plane[] = [];
  for (const r of raw) {
    if (typeof r !== 'object' || r === null) return null;
    const { nx, ny, d } = r as Record<string, unknown>;
    if (typeof nx !== 'number' || typeof ny !== 'number' || typeof d !== 'number') return null;
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(d)) return null;
    const len = Math.hypot(nx, ny);
    if (len < 1e-6 || Math.abs(d) > 4) return null;
    out.push({ nx: nx / len, ny: ny / len, d: d / len });
  }
  return out;
};

/** Compact rounding for storage/transport. */
export const packPlanes = (planes: readonly Plane[]): Plane[] =>
  planes.map((p) => ({
    nx: Math.round(p.nx * 1e5) / 1e5,
    ny: Math.round(p.ny * 1e5) / 1e5,
    d: Math.round(p.d * 1e5) / 1e5,
  }));

// ---------------------------------------------------------------- daily puzzle

export const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const hashString = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const minEdge = (p: Poly): number => {
  let m = Infinity;
  for (let i = 0; i < p.length; i++) {
    const u = p[i]!;
    const v = p[(i + 1) % p.length]!;
    m = Math.min(m, Math.hypot(v.x - u.x, v.y - u.y));
  }
  return m;
};

export type Puzzle = {
  seed: number;
  target: Poly;
  material: Material;
  /** Number of cuts used to make the target (always ≤ MAX_CUTS). */
  par: number;
};

export const makePuzzle = (seed: number, material: Material): Puzzle => {
  const rng = mulberry32(seed);
  const full = area(blockPoly());
  for (let attempt = 0; attempt < 400; attempt++) {
    const k = 3 + Math.floor(rng() * 3); // 3..5 cuts
    let poly = blockPoly();
    const used: number[] = [];
    let ok = true;
    for (let i = 0; i < k && ok; i++) {
      let placed = false;
      for (let tries = 0; tries < 30 && !placed; tries++) {
        const ang = rng() * Math.PI * 2;
        // Avoid axis-aligned cuts and near-duplicate directions.
        const axisDist = Math.min(
          ...[0, 0.5, 1, 1.5, 2].map((q) => Math.abs(((ang / Math.PI) % 2) - q))
        );
        if (axisDist < 0.07) continue;
        if (used.some((u) => Math.abs(Math.atan2(Math.sin(u - ang), Math.cos(u - ang))) < 0.45))
          continue;
        const nx = Math.cos(ang);
        const ny = Math.sin(ang);
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of poly) {
          const pr = nx * v.x + ny * v.y;
          lo = Math.min(lo, pr);
          hi = Math.max(hi, pr);
        }
        const a0 = area(poly);
        const frac = 0.08 + rng() * 0.2;
        const want = a0 * (1 - frac);
        let a = lo;
        let b = hi;
        for (let it = 0; it < 40; it++) {
          const mid = (a + b) / 2;
          if (area(clip(poly, { nx, ny, d: mid })) < want) a = mid;
          else b = mid;
        }
        const next = clip(poly, { nx, ny, d: (a + b) / 2 });
        if (next.length < 3 || minEdge(next) < 0.07) continue;
        poly = next;
        used.push(ang);
        placed = true;
      }
      if (!placed) ok = false;
    }
    const ratio = area(poly) / full;
    if (ok && ratio > 0.34 && ratio < 0.72) {
      return { seed, target: poly, material, par: k };
    }
  }
  // Extremely unlikely fallback: a simple diamond-ish shape.
  return {
    seed,
    material,
    par: 4,
    target: [
      { x: 0, y: -0.5 },
      { x: 0.4, y: 0 },
      { x: 0, y: 0.5 },
      { x: -0.4, y: 0 },
    ],
  };
};

// ---------------------------------------------------------------- days

const EPOCH = Date.UTC(2026, 11, 1); // Carve #1 = 2026-12-01

export const dayKeyFor = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const dayNumber = (dayKey: string): number => {
  const t = Date.parse(`${dayKey}T00:00:00Z`);
  return Math.floor((t - EPOCH) / 86400000) + 1;
};

export const isDayKey = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export const materialForDay = (dayKey: string): Material => {
  const n = dayNumber(dayKey);
  return MATERIALS[((n % 3) + 3) % 3]!;
};

export const puzzleForDay = (dayKey: string): Puzzle =>
  makePuzzle(hashString(`carve:${dayKey}:v1`), materialForDay(dayKey));
