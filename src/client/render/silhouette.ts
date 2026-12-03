import {
  BLOCK_HH,
  BLOCK_HW,
  NO_TWIST,
  applyTwist,
  blockPoly,
  type Material,
  type Poly,
  type Twist,
} from '../../shared/geometry';
import { MAT_COLORS } from './renderer';

/** Prepare a 2D canvas at device resolution for a CSS box; returns ctx + size. */
export const setupCanvas = (canvas: HTMLCanvasElement, maxDpr = 2) => {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
};

/** Map world → box-fitted screen coords with the block filling `fill` of the box. */
const mapper = (w: number, h: number, fill = 0.8, lift = 0) => {
  const s = Math.min(w / (BLOCK_HW * 2), h / (BLOCK_HH * 2)) * fill;
  const cy = h / 2 - h * lift;
  return (x: number, y: number): [number, number] => [w / 2 + x * s, cy - y * s];
};

const trace = (ctx: CanvasRenderingContext2D, poly: Poly, m: ReturnType<typeof mapper>) => {
  ctx.beginPath();
  poly.forEach((v, i) => {
    const [x, y] = m(v.x, v.y);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
};

export type WallOpts = {
  target: Poly;
  /** how the light turns the shadow relative to the block */
  twist?: Twist;
  carved?: Poly | null;
  /** show where the carving matches / misses */
  compare?: boolean;
  /** show faint outline of the uncarved block for scale */
  ghostBlock?: boolean;
};

/** Draw the "shadow on the wall" panel. */
export const drawWall = (canvas: HTMLCanvasElement, o: WallOpts) => {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const tw = o.twist ?? NO_TWIST;
  // Fit the (possibly rotated) block, leaving room for the label at the bottom.
  const block = applyTwist(blockPoly(), tw);
  const ex = Math.max(...block.map((v) => Math.abs(v.x)));
  const ey = Math.max(...block.map((v) => Math.abs(v.y)));
  const s = Math.min(w / (2 * ex), h / (2 * ey)) * 0.8;
  const cy = h / 2 - h * 0.035;
  const m = (x: number, y: number): [number, number] => [w / 2 + x * s, cy - y * s];
  const target = applyTwist(o.target, tw);
  const carvedT = o.carved ? applyTwist(o.carved, tw) : null;

  if (o.ghostBlock) {
    trace(ctx, block, m);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(40,30,20,0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // soft cast shadow
  ctx.save();
  ctx.shadowColor = 'rgba(10,8,6,0.55)';
  ctx.shadowBlur = Math.max(3, w * 0.025);
  if (target.length >= 3) {
    trace(ctx, target, m);
    ctx.fillStyle = 'rgba(28,24,22,0.86)';
    ctx.fill();
  }
  ctx.restore();

  if (o.compare && carvedT && carvedT.length >= 3) {
    const carved = carvedT;
    // overlap = carved ∩ target in teal
    ctx.save();
    trace(ctx, carved, m);
    ctx.clip();
    trace(ctx, target, m);
    ctx.fillStyle = 'rgba(70,200,160,0.92)';
    ctx.fill();
    ctx.restore();
    // excess = carved outside target in red (draw behind existing pixels)
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    trace(ctx, carved, m);
    ctx.fillStyle = 'rgba(240,90,70,0.75)';
    ctx.fill();
    ctx.restore();
    ctx.save();
    trace(ctx, carved, m);
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.stroke();
    ctx.restore();
  }
};

/** Small flat rendering of a carving (gallery thumbnails). */
export const drawThumb = (
  canvas: HTMLCanvasElement,
  carved: Poly,
  target: Poly,
  material: Material
) => {
  const { ctx, w, h } = setupCanvas(canvas, 2);
  ctx.clearRect(0, 0, w, h);
  const m = mapper(w, h, 0.78);
  const col = MAT_COLORS[material];
  // target ghost
  trace(ctx, target, m);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fill();
  if (carved.length < 3) return;
  // side
  ctx.save();
  ctx.translate(w * 0.03, h * 0.025);
  trace(ctx, carved, m);
  ctx.fillStyle = col.side;
  ctx.fill();
  ctx.restore();
  trace(ctx, carved, m);
  const [gx0, gy0] = m(-0.5, 0.6);
  const [gx1, gy1] = m(0.5, -0.6);
  const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
  g.addColorStop(0, col.top);
  g.addColorStop(1, col.side);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.stroke();
  // target outline on top
  trace(ctx, target, m);
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.stroke();
  ctx.setLineDash([]);
};
