import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_AREA,
  MAX_CUTS,
  challengeProblem,
  interiorPoint,
  meaningfulPieces,
  mulberry32,
  safeApplyCut,
  safeCarve,
  safeSplit,
  sanitizeCuts,
  scoreShapes,
  shapeArea,
  blockShape,
  toFlat,
  puzzleForDay,
  type Cut,
  type Shape,
  type Vec,
} from './geometry.ts';

/** Simulates a player: random wobbly strokes, keeping random pieces, like the client does. */
const randomGame = (seed: number): Cut[] => {
  const rng = mulberry32(seed);
  let shape: Shape = blockShape();
  const cuts: Cut[] = [];
  for (let i = 0; i < MAX_CUTS; i++) {
    const n = 2 + Math.floor(rng() * 40);
    const pts: Vec[] = [];
    let x = rng() * 1.6 - 0.8;
    let y = rng() * 1.6 - 0.8;
    for (let k = 0; k < n; k++) {
      x += (rng() - 0.5) * 0.25;
      y += (rng() - 0.5) * 0.25;
      pts.push({ x, y });
    }
    const pieces = safeSplit(shape, pts);
    if (!pieces) continue;
    const real = meaningfulPieces(pieces);
    if (real.length < 2) continue;
    const kept = real.filter(() => rng() < 0.5).slice(0, 8);
    if (!kept.length) kept.push(real[0]!);
    const cut: Cut = { pts: toFlat(pts), keep: toFlat(kept.map(interiorPoint)) };
    const next = safeApplyCut(shape, cut);
    if (!next || !next.length) continue;
    shape = next;
    cuts.push(cut);
  }
  return cuts;
};

test('fuzz: random freehand games never throw, re-score identically, stay in range', () => {
  const target = puzzleForDay('2026-12-14').target;
  for (let seed = 1; seed <= 150; seed++) {
    const cuts = randomGame(seed);
    // round-trip through the wire format like a real submission
    const wire = sanitizeCuts(JSON.parse(JSON.stringify(cuts)), MAX_CUTS);
    if (!cuts.length) continue;
    assert.ok(wire, `sanitize failed for seed ${seed}`);
    const a = safeCarve(wire);
    const b = safeCarve(wire);
    assert.ok(a && b);
    assert.deepEqual(a, b, 'deterministic');
    const area = shapeArea(a);
    assert.ok(area >= 0 && area <= BLOCK_AREA + 1e-9);
    const score = scoreShapes(a, target);
    assert.ok(score >= 0 && score <= 100);
    challengeProblem(wire); // must not throw
  }
});

test('hostile inputs are rejected or harmless', () => {
  const huge = Array.from({ length: 200 }, (_, i) => i / 100);
  assert.equal(sanitizeCuts([{ pts: huge, keep: [0, 0] }], MAX_CUTS), null); // too many points
  assert.equal(sanitizeCuts([{ pts: [0, 0, 1, 1], keep: Array(40).fill(0) }], MAX_CUTS), null);
  assert.equal(sanitizeCuts([{ pts: [0, 0, 1e9, 1], keep: [0, 0] }], MAX_CUTS), null);
  assert.equal(sanitizeCuts('nope', MAX_CUTS), null);
  assert.equal(sanitizeCuts(Array(6).fill({ pts: [0, 0, 1, 1], keep: [0, 0] }), MAX_CUTS), null);
  // degenerate: all points identical, keep point outside
  const odd = sanitizeCuts([{ pts: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1], keep: [3, 3] }], MAX_CUTS)!;
  const r = safeCarve(odd);
  assert.ok(r === null || shapeArea(r) <= BLOCK_AREA + 1e-9);
  // self-intersecting scribble
  const scribble = sanitizeCuts(
    [{ pts: [-0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, -0.5, 0.4, 0.3], keep: [0.01, 0.4] }],
    MAX_CUTS
  )!;
  const s = safeCarve(scribble);
  assert.ok(s === null || shapeArea(s) <= BLOCK_AREA + 1e-9);
});
