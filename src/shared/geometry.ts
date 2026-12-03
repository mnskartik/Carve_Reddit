// Pure 2D geometry + daily puzzle generation shared by client and server.
// World space: y points up, the block is centred on the origin.
import {
  BLOCK_AREA,
  blockShape,
  safeApplyCut,
  meaningfulPieces,
  polygonArea,
  shapeArea,
  splitShape,
  type Cut,
  type Shape,
} from './shape';
export * from './shape';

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

// ---------------------------------------------------------------- twists
// The light doesn't always hit the block head-on: the shadow on the wall can be
// rotated and/or mirrored relative to the block, so players have to rotate the
// target in their head. IoU is invariant under these transforms, so scoring
// stays exact: we always compare in block space.

export type Twist = { rot: number; mirror: boolean };
export const NO_TWIST: Twist = { rot: 0, mirror: false };

export const applyTwist = (poly: Poly, t: Twist): Poly => {
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  return poly.map((v) => {
    const x = t.mirror ? -v.x : v.x;
    return { x: c * x - s * v.y, y: s * x + c * v.y };
  });
};

export const isTwisted = (t: Twist) => t.mirror || Math.abs(Math.sin(t.rot / 2)) > 1e-3;

export const twistLabel = (t: Twist): string => {
  const rotated = Math.abs(Math.sin(t.rot / 2)) > 1e-3;
  if (rotated && t.mirror) return 'Rotated & mirrored shadow';
  if (rotated) return 'Rotated shadow';
  if (t.mirror) return 'Mirrored shadow';
  return 'Straight-on shadow';
};

const STEP = Math.PI / 12; // 15°
/** A rotation that is clearly not 0° (multiples of 15°, 30°..330°). */
export const randomRotation = (rng: () => number, quarterOnly = false): number => {
  if (quarterOnly) return (1 + Math.floor(rng() * 3)) * (Math.PI / 2);
  return (2 + Math.floor(rng() * 21)) * STEP;
};

/** Normalise an untrusted twist (from the network). */
export const sanitizeTwist = (rot: unknown, mirror: unknown): Twist | null => {
  if (typeof rot !== 'number' || !Number.isFinite(rot) || typeof mirror !== 'boolean') return null;
  const r = ((rot % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return { rot: Math.round(r * 1e4) / 1e4, mirror };
};

export type Difficulty = { name: string; twist: Twist; ghost: boolean };

/**
 * Weekly difficulty ramp (UTC weekday):
 * Mon straight-on · Tue mirrored · Wed quarter-turn · Thu any angle ·
 * Fri angle + mirror · Sat/Sun angle + mirror with no block outline.
 */
export const difficultyForDay = (dayKey: string, seed: number): Difficulty => {
  const wd = new Date(`${dayKey}T00:00:00Z`).getUTCDay();
  const rng = mulberry32(seed ^ 0x9e3779b9);
  switch (wd) {
    case 1:
      return { name: 'Easy', twist: NO_TWIST, ghost: true };
    case 2:
      return { name: 'Easy+', twist: { rot: 0, mirror: true }, ghost: true };
    case 3:
      return { name: 'Medium', twist: { rot: randomRotation(rng, true), mirror: false }, ghost: true };
    case 4:
      return { name: 'Medium+', twist: { rot: randomRotation(rng), mirror: false }, ghost: true };
    case 5:
      return { name: 'Hard', twist: { rot: randomRotation(rng), mirror: true }, ghost: true };
    default:
      return { name: 'Expert', twist: { rot: randomRotation(rng), mirror: true }, ghost: false };
  }
};

// ---------------------------------------------------------------- challenges

export const CHALLENGE_MIN_CUTS = 2;

/** Why a player-made carving can't be published, or null if it's fine. */
export const challengeProblem = (cuts: readonly Cut[]): string | null => {
  let s = blockShape();
  let real = 0;
  for (const c of cuts) {
    const before = shapeArea(s);
    const next = safeApplyCut(s, c);
    if (!next) return 'That carving could not be read. Try different cuts';
    s = next;
    if (before - shapeArea(s) > BLOCK_AREA * 0.01) real++;
  }
  if (real < CHALLENGE_MIN_CUTS) return `Make at least ${CHALLENGE_MIN_CUTS} real cuts`;
  const ratio = shapeArea(s) / BLOCK_AREA;
  if (ratio < 0.12) return 'Too little left: keep more of the block';
  if (ratio > 0.92) return 'Carve a bit more so the shape is interesting';
  return null;
};

export type Puzzle = {
  seed: number;
  target: Shape;
  material: Material;
  /** Number of cuts used to make the target (always ≤ MAX_CUTS). */
  par: number;
  /** Whether some of the target's edges are curved (needs freehand cuts). */
  curvy: boolean;
  twist: Twist;
  /** Show the uncut block's outline on the wall as a scale hint. */
  ghost: boolean;
  difficulty: string;
};

const polyShape = (p: Poly): Shape => {
  const r = p.map((v): [number, number] => [v.x, v.y]);
  return [[[...r, r[0]!]]];
};

/** A wavy stroke across the block, offset `off` along the normal at angle `ang`. */
const waveStroke = (ang: number, off: number, amp: number, freq: number, phase: number): Vec[] => {
  const nx = Math.cos(ang);
  const ny = Math.sin(ang);
  const ux = -ny;
  const uy = nx;
  const pts: Vec[] = [];
  for (let i = 0; i <= 32; i++) {
    const t = -1.1 + (2.2 * i) / 32;
    const w = off + amp * Math.sin(freq * t + phase);
    pts.push({ x: nx * w + ux * t, y: ny * w + uy * t });
  }
  return pts;
};

/** Apply a curved cut that removes about `frac` of the shape (keeps the biggest piece). */
const curvedCut = (s: Shape, rng: () => number): Shape | null => {
  const ang = rng() * Math.PI * 2;
  const amp = 0.04 + rng() * 0.07;
  const freq = 2.2 + rng() * 2.8;
  const phase = rng() * Math.PI * 2;
  const frac = 0.1 + rng() * 0.15;
  const nx = Math.cos(ang);
  const ny = Math.sin(ang);
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of s) for (const [x, y] of p[0]!) {
    const pr = nx * x + ny * y;
    lo = Math.min(lo, pr);
    hi = Math.max(hi, pr);
  }
  const a0 = shapeArea(s);
  const keepBiggest = (off: number): Shape => {
    const pieces = meaningfulPieces(splitShape(s, waveStroke(ang, off, amp, freq, phase)));
    if (!pieces.length) return s;
    let best = pieces[0]!;
    for (const p of pieces) if (polygonArea(p) > polygonArea(best)) best = p;
    return [best];
  };
  let a = lo;
  let b = hi;
  for (let it = 0; it < 16; it++) {
    const mid = (a + b) / 2;
    // larger offset → less removed
    if (1 - shapeArea(keepBiggest(mid)) / a0 > frac) a = mid;
    else b = mid;
  }
  const next = keepBiggest((a + b) / 2);
  const removed = 1 - shapeArea(next) / a0;
  return removed > 0.05 ? next : null;
};

export const makePuzzle = (seed: number, material: Material): Puzzle => {
  const rng = mulberry32(seed);
  const full = area(blockPoly());
  for (let attempt = 0; attempt < 400; attempt++) {
    // About half the puzzles get 1–2 curved, free-form cuts.
    const curves = rng() < 0.5 ? 0 : 1 + Math.floor(rng() * 2);
    const k = curves ? 2 + Math.floor(rng() * 2) : 3 + Math.floor(rng() * 3);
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
    if (!ok) continue;
    let shape = polyShape(poly);
    for (let c = 0; c < curves && shape; c++) {
      const next: Shape | null = curvedCut(shape, rng);
      if (!next) {
        ok = false;
        break;
      }
      shape = next;
    }
    const ratio = shapeArea(shape) / full;
    if (ok && ratio > 0.34 && ratio < 0.72) {
      return {
        seed,
        target: shape,
        material,
        par: k + curves,
        curvy: curves > 0,
        twist: NO_TWIST,
        ghost: true,
        difficulty: 'Practice',
      };
    }
  }
  // Extremely unlikely fallback: a simple diamond-ish shape.
  return {
    seed,
    material,
    par: 4,
    curvy: false,
    twist: NO_TWIST,
    ghost: true,
    difficulty: 'Practice',
    target: polyShape([
      { x: 0, y: -0.5 },
      { x: 0.4, y: 0 },
      { x: 0, y: 0.5 },
      { x: -0.4, y: 0 },
    ]),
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

const dayCache = new Map<string, Puzzle>();
export const puzzleForDay = (dayKey: string): Puzzle => {
  const hit = dayCache.get(dayKey);
  if (hit) return hit;
  const p = makePuzzle(hashString(`carve:${dayKey}:v2`), materialForDay(dayKey));
  const d = difficultyForDay(dayKey, p.seed);
  const out = { ...p, twist: d.twist, ghost: d.ghost, difficulty: d.name };
  if (dayCache.size > 64) dayCache.clear();
  dayCache.set(dayKey, out);
  return out;
};

/** Random practice block with a random twist. */
export const practicePuzzle = (seed: number): Puzzle => {
  const p = makePuzzle(seed, MATERIALS[seed % MATERIALS.length]!);
  const rng = mulberry32(seed ^ 0x51ed27);
  const roll = rng();
  const twist: Twist =
    roll < 0.25
      ? NO_TWIST
      : { rot: roll < 0.4 ? 0 : randomRotation(rng), mirror: roll > 0.65 || roll < 0.4 };
  return { ...p, twist, ghost: true, difficulty: 'Practice' };
};
