// Spoiler-free result grid for sharing in comments. It is drawn as the wall shows
// it (twist applied), so it reveals nothing the post doesn't already show, and
// it is too coarse to copy cuts from.

import { blockPoly, applyTwist, type Twist } from './geometry';
import { inShape, twistShape, type Shape } from './shape';

export const SHARE_CELLS = { match: '🟩', extra: '🟥', missed: '🟨', empty: '⬛' } as const;
export const SHARE_KEY = '🟩 match · 🟥 extra · 🟨 missed';

const SUB = 4; // samples per cell side

export const shareGrid = (carved: Shape, target: Shape, twist: Twist, cols = 6): string[] => {
  const block = applyTwist(blockPoly(), twist);
  const xs = block.map((v) => v.x);
  const ys = block.map((v) => v.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const rows = Math.max(4, Math.min(9, Math.round((cols * (y1 - y0)) / (x1 - x0))));
  const cw = (x1 - x0) / cols;
  const ch = (y1 - y0) / rows;
  const c = twistShape(carved, twist.rot, twist.mirror);
  const t = twistShape(target, twist.rot, twist.mirror);

  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let q = 0; q < cols; q++) {
      let m = 0;
      let e = 0;
      let x = 0;
      for (let i = 0; i < SUB; i++) {
        for (let j = 0; j < SUB; j++) {
          const px = x0 + (q + (i + 0.5) / SUB) * cw;
          const py = y1 - (r + (j + 0.5) / SUB) * ch; // row 0 is the top
          const inC = inShape(c, px, py);
          const inT = inShape(t, px, py);
          if (inC && inT) m++;
          else if (inC) e++;
          else if (inT) x++;
        }
      }
      const n = SUB * SUB;
      if (m + e + x < n * 0.3) line += SHARE_CELLS.empty;
      else if (m >= e && m >= x) line += SHARE_CELLS.match;
      else line += e >= x ? SHARE_CELLS.extra : SHARE_CELLS.missed;
    }
    lines.push(line);
  }
  return lines;
};
