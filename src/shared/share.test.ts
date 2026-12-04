import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_TWIST,
  blockShape,
  carveCuts,
  compareShapes,
  cutPath,
  iouShapes,
  puzzleForDay,
  type Cut,
} from './geometry.ts';
import { SHARE_CELLS, shareGrid } from './share.ts';

const left: Cut[] = [{ nx: 1, ny: 0, d: 0 }]; // keeps x <= 0

test('breakdown parts sum to 1 and match is the IoU', () => {
  const carved = carveCuts(left);
  const target = carveCuts([{ nx: 0, ny: 1, d: 0 }]);
  const b = compareShapes(carved, target)!;
  assert.ok(Math.abs(b.match + b.extra + b.missed - 1) < 1e-9);
  assert.ok(Math.abs(b.match - iouShapes(carved, target)) < 1e-9);
  assert.ok(Math.abs(b.extra - b.missed) < 1e-9); // symmetric quarters
});

test('leaving the whole block on is all extra, no missed', () => {
  const b = compareShapes(blockShape(), carveCuts(left))!;
  assert.ok(b.extra > 0.49 && b.missed < 1e-9);
});

test('a straight cut path lies on its plane', () => {
  const pl = { nx: 0.6, ny: 0.8, d: 0.1 };
  for (const p of cutPath(pl)) assert.ok(Math.abs(pl.nx * p.x + pl.ny * p.y - pl.d) < 1e-9);
});

test('a stroke cut path is extended past both ends', () => {
  const path = cutPath({ pts: [-0.2, 0, 0.2, 0], keep: [0, 0.3] });
  assert.equal(path.length, 4);
  assert.ok(path[0]!.x < -1 && path[3]!.x > 1);
});

test('a perfect carving shares as all match/empty', () => {
  const p = puzzleForDay('2026-03-05');
  const grid = shareGrid(p.target, p.target, p.twist).join('');
  assert.ok(!grid.includes(SHARE_CELLS.extra) && !grid.includes(SHARE_CELLS.missed));
  assert.ok(grid.includes(SHARE_CELLS.match));
});

test('share grid is 6 wide and shows the extra material', () => {
  const rows = shareGrid(blockShape(), carveCuts(left), NO_TWIST);
  assert.ok(rows.length >= 4 && rows.length <= 9);
  for (const r of rows) assert.equal([...r].length, 6);
  // right half of the block is extra, left half matches
  assert.equal(rows[0], SHARE_CELLS.match.repeat(3) + SHARE_CELLS.extra.repeat(3));
});
