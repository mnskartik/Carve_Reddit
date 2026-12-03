import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  area,
  blockPoly,
  carve,
  clip,
  dayNumber,
  iou,
  makePuzzle,
  materialForDay,
  planeFromLine,
  puzzleForDay,
  sanitizePlanes,
  scorePercent,
  applyTwist,
  challengeProblem,
  difficultyForDay,
  sanitizeTwist,
  BLOCK_AREA,
  blockShape,
  carveCuts,
  inShape,
  interiorPoint,
  meaningfulPieces,
  sanitizeCuts,
  scoreShapes,
  shapeArea,
  splitShape,
  toPts,
  type Plane,
} from './geometry.ts';

test('uncut block vs itself is 100%', () => {
  assert.equal(scorePercent(blockPoly(), blockPoly()), 100);
});

test('half the block scores 50%', () => {
  const half = carve([{ nx: 1, ny: 0, d: 0 }]);
  assert.ok(Math.abs(area(half) - area(blockPoly()) / 2) < 1e-9);
  assert.equal(scorePercent(half, blockPoly()), 50);
});

test('iou is symmetric and orientation independent', () => {
  const a = carve([{ nx: 0.6, ny: 0.8, d: 0.1 }]);
  const b = carve([{ nx: -0.8, ny: 0.6, d: 0.05 }]);
  const rev = [...b].reverse();
  assert.ok(Math.abs(iou(a, b) - iou(b, a)) < 1e-9);
  assert.ok(Math.abs(iou(a, b) - iou(a, rev)) < 1e-9);
});

test('planeFromLine keeps one side', () => {
  const pl = planeFromLine({ x: 0, y: -1 }, { x: 0, y: 1 })!;
  const kept = clip(blockPoly(), pl);
  assert.ok(Math.abs(area(kept) - area(blockPoly()) / 2) < 1e-9);
});

test('daily puzzles are deterministic and in range, about half curvy', () => {
  let curvy = 0;
  const t0 = Date.now();
  for (let i = 0; i < 120; i++) {
    const day = new Date(Date.UTC(2026, 11, 1) + i * 86400000).toISOString().slice(0, 10);
    const a = puzzleForDay(day);
    assert.deepEqual(a, makePuzzle(a.seed, a.material) && puzzleForDay(day));
    assert.ok(a.par >= 3 && a.par <= 5, `par ${a.par}`);
    const r = shapeArea(a.target) / BLOCK_AREA;
    assert.ok(r > 0.3 && r < 0.75, `ratio ${r} on ${day}`);
    assert.equal(a.material, materialForDay(day));
    if (a.curvy) curvy++;
  }
  assert.ok(curvy > 30 && curvy < 90, `curvy ${curvy}`);
  assert.ok(Date.now() - t0 < 20000);
});

test('the target scores 100% against itself; straight carve matches legacy', () => {
  const p = puzzleForDay('2026-12-09');
  assert.equal(scoreShapes(p.target, p.target), 100);
  const planes: Plane[] = [{ nx: 0.6, ny: 0.8, d: 0.1 }, { nx: -1, ny: 0, d: 0.3 }];
  assert.ok(Math.abs(shapeArea(carveCuts(planes)) - area(carve(planes))) < 1e-9);
});

test('freehand stroke splits the block; keep point picks the piece', () => {
  // A wavy stroke across the block, keeping the lower piece.
  const pts: number[] = [];
  for (let i = 0; i <= 20; i++) {
    const x = -0.7 + (1.4 * i) / 20;
    pts.push(x, 0.1 * Math.sin(x * 8));
  }
  const pieces = meaningfulPieces(splitShape(blockShape(), toPts(pts)));
  assert.equal(pieces.length, 2);
  const lower = carveCuts([{ pts, keep: [0, -0.4] }]);
  const upper = carveCuts([{ pts, keep: [0, 0.4] }]);
  assert.ok(Math.abs(shapeArea(lower) + shapeArea(upper) - BLOCK_AREA) < 0.01);
  assert.ok(inShape(lower, 0, -0.4) && !inShape(lower, 0, 0.4));
  // the cut edge is curved: the shape is not convex
  assert.ok(lower[0]![0]!.length > 10);
  const ip = interiorPoint(lower[0]!);
  assert.ok(inShape(lower, ip.x, ip.y));
});

test('a stroke that ends inside the block is extended through it', () => {
  const s = carveCuts([{ pts: [-0.8, 0.2, -0.1, 0.2], keep: [0, -0.3] }]);
  assert.ok(Math.abs(shapeArea(s) - 1.0 * (0.2 + 0.62)) < 0.01);
});

test('sanitizeCuts', () => {
  assert.equal(sanitizeCuts([{ pts: [0, 0], keep: [0, 0] }], 5), null);
  assert.equal(sanitizeCuts([{ pts: [0, 0, 1, 1], keep: [9, 0] }], 5), null);
  assert.deepEqual(sanitizeCuts([{ pts: [0, 0, 1, 1], keep: [0.1, 0] }], 5), [
    { pts: [0, 0, 1, 1], keep: [0.1, 0] },
  ]);
  assert.deepEqual(sanitizeCuts([{ nx: 2, ny: 0, d: 1 }], 5), [{ nx: 1, ny: 0, d: 0.5 }]);
});

test('sanitizePlanes rejects junk', () => {
  assert.equal(sanitizePlanes(null), null);
  assert.equal(sanitizePlanes([]), null);
  assert.equal(sanitizePlanes(new Array(6).fill({ nx: 1, ny: 0, d: 0 })), null);
  assert.equal(sanitizePlanes([{ nx: 'a', ny: 0, d: 0 }]), null);
  assert.equal(sanitizePlanes([{ nx: NaN, ny: 0, d: 0 }]), null);
  assert.equal(sanitizePlanes([{ nx: 0, ny: 0, d: 0 }]), null);
  const ok = sanitizePlanes([{ nx: 2, ny: 0, d: 1 }]);
  assert.deepEqual(ok, [{ nx: 1, ny: 0, d: 0.5 }]);
});

test('day numbering', () => {
  assert.equal(dayNumber('2026-12-01'), 1);
  assert.equal(dayNumber('2026-12-03'), 3);
});

test('twists preserve the score (IoU is invariant)', () => {
  const a = carve([{ nx: 0.6, ny: 0.8, d: 0.1 }, { nx: -1, ny: 0, d: 0.3 }]);
  const b = carve([{ nx: 0.8, ny: 0.6, d: 0.15 }]);
  const t = { rot: 1.234, mirror: true };
  assert.ok(Math.abs(iou(a, b) - iou(applyTwist(a, t), applyTwist(b, t))) < 1e-9);
});

test('weekly difficulty ramp', () => {
  assert.equal(difficultyForDay('2026-12-07', 1).twist.rot, 0); // Monday
  assert.equal(difficultyForDay('2026-12-07', 1).twist.mirror, false);
  assert.equal(difficultyForDay('2026-12-08', 1).twist.mirror, true); // Tuesday
  const sat = difficultyForDay('2026-12-05', 1);
  assert.equal(sat.ghost, false);
  assert.ok(sat.twist.rot > 0 && sat.twist.mirror);
});

test('challenge validation', () => {
  assert.match(challengeProblem([{ nx: 1, ny: 0, d: 0.2 }])!, /at least/);
  assert.equal(challengeProblem([{ nx: 1, ny: 0, d: 0.2 }, { pts: [-0.8, 0.8, 0.8, -0.3], keep: [-0.2, -0.3] }]), null);
  assert.match(challengeProblem([{ nx: 1, ny: 0, d: 0.46 }, { nx: 0, ny: 1, d: 0.58 }])!, /Carve a bit more/);
  assert.equal(challengeProblem([{ nx: 1, ny: 0, d: 0.2 }, { nx: 0.6, ny: 0.8, d: 0.2 }]), null);
  assert.equal(sanitizeTwist('x', true), null);
  assert.deepEqual(sanitizeTwist(-Math.PI / 2, false), { rot: 4.7124, mirror: false });
});
