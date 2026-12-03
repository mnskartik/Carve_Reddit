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

test('daily puzzles are deterministic, solvable and in range', () => {
  const full = area(blockPoly());
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(2026, 11, 1) + i * 86400000).toISOString().slice(0, 10);
    const a = puzzleForDay(day);
    const b = puzzleForDay(day);
    assert.deepEqual(a, b);
    assert.ok(a.par >= 3 && a.par <= 5);
    const r = area(a.target) / full;
    assert.ok(r > 0.3 && r < 0.75, `ratio ${r} on ${day}`);
    assert.equal(a.material, materialForDay(day));
  }
});

test('the generating cuts reproduce the target exactly', () => {
  // Re-derive the target's edge planes: carving with them scores 100.
  const p = makePuzzle(12345, 'wood');
  const planes: Plane[] = [];
  const t = p.target;
  for (let i = 0; i < t.length; i++) {
    const u = t[i]!;
    const v = t[(i + 1) % t.length]!;
    const pl = planeFromLine(u, v)!;
    // keep the side containing the target's centre
    const cx = t.reduce((s, q) => s + q.x, 0) / t.length;
    const cy = t.reduce((s, q) => s + q.y, 0) / t.length;
    planes.push(pl.nx * cx + pl.ny * cy <= pl.d ? pl : { nx: -pl.nx, ny: -pl.ny, d: -pl.d });
  }
  assert.ok(scorePercent(carve(planes), t) >= 99.9);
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
  assert.match(challengeProblem([{ nx: 1, ny: 0, d: 0.46 }, { nx: 0, ny: 1, d: 0.58 }])!, /Carve a bit more/);
  assert.equal(challengeProblem([{ nx: 1, ny: 0, d: 0.2 }, { nx: 0.6, ny: 0.8, d: 0.2 }]), null);
  assert.equal(sanitizeTwist('x', true), null);
  assert.deepEqual(sanitizeTwist(-Math.PI / 2, false), { rot: 4.7124, mirror: false });
});
