import {
  BLOCK_HH,
  BLOCK_HW,
  NO_TWIST,
  applyTwist,
  blockPoly,
  twistShape,
  type Material,
  type Poly,
  type Shape,
  type Twist,
  type Vec,
} from '../../shared/geometry';
import { MAT_COLORS, traceShape } from './renderer';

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

const traceS = (ctx: CanvasRenderingContext2D, s: Shape, m: ReturnType<typeof mapper>) =>
  traceShape(ctx, s, m);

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
  target: Shape;
  /** how the light turns the shadow relative to the block */
  twist?: Twist;
  carved?: Shape | null;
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
  const target = twistShape(o.target, tw.rot, tw.mirror);
  const carvedT = o.carved ? twistShape(o.carved, tw.rot, tw.mirror) : null;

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
  if (target.length) {
    traceS(ctx, target, m);
    ctx.fillStyle = 'rgba(28,24,22,0.86)';
    ctx.fill('evenodd');
  }
  ctx.restore();

  if (o.compare && carvedT && carvedT.length) {
    const carved = carvedT;
    // overlap = carved ∩ target in teal
    ctx.save();
    traceS(ctx, carved, m);
    ctx.clip('evenodd');
    traceS(ctx, target, m);
    ctx.fillStyle = 'rgba(70,200,160,0.92)';
    ctx.fill('evenodd');
    ctx.restore();
    // excess = carved outside target in red (draw behind existing pixels)
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    traceS(ctx, carved, m);
    ctx.fillStyle = 'rgba(240,90,70,0.75)';
    ctx.fill('evenodd');
    ctx.restore();
    ctx.save();
    traceS(ctx, carved, m);
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.stroke();
    ctx.restore();
  }
};

type Mapper = ReturnType<typeof mapper>;

/** Flat material fill of a carving with a little extruded side. */
const paintCarving = (
  ctx: CanvasRenderingContext2D,
  carved: Shape,
  m: Mapper,
  w: number,
  h: number,
  material: Material
) => {
  if (!carved.length) return;
  const col = MAT_COLORS[material];
  ctx.save();
  ctx.translate(w * 0.03, h * 0.025);
  traceS(ctx, carved, m);
  ctx.fillStyle = col.side;
  ctx.fill('evenodd');
  ctx.restore();
  traceS(ctx, carved, m);
  const [gx0, gy0] = m(-0.5, 0.6);
  const [gx1, gy1] = m(0.5, -0.6);
  const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
  g.addColorStop(0, col.top);
  g.addColorStop(1, col.side);
  ctx.fillStyle = g;
  ctx.fill('evenodd');
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.stroke();
};

const targetGhost = (ctx: CanvasRenderingContext2D, target: Shape, m: Mapper) => {
  traceS(ctx, target, m);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fill('evenodd');
};

const targetOutline = (ctx: CanvasRenderingContext2D, target: Shape, m: Mapper, width = 1) => {
  ctx.save();
  traceS(ctx, target, m);
  ctx.setLineDash([3 * width, 3 * width]);
  ctx.lineWidth = width;
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.stroke();
  ctx.restore();
};

/** Small flat rendering of a carving (gallery thumbnails). */
export const drawThumb = (
  canvas: HTMLCanvasElement,
  carved: Shape,
  target: Shape,
  material: Material
) => {
  const { ctx, w, h } = setupCanvas(canvas, 2);
  ctx.clearRect(0, 0, w, h);
  const m = mapper(w, h, 0.78);
  targetGhost(ctx, target, m);
  if (!carved.length) return;
  paintCarving(ctx, carved, m, w, h, material);
  targetOutline(ctx, target, m);
};

/** One frame of a cut-by-cut replay, drawn in block space. */
export type ReplayFrame = {
  target: Shape;
  material: Material;
  /** what is left of the block now */
  shape: Shape;
  /** the blade of the current cut, drawn across `bladeClip` */
  blade?: Vec[] | null;
  bladeClip?: Shape | null;
  bladeAlpha?: number;
  /** the piece the cut removed, and how far it has fallen (0..1) */
  falling?: Shape | null;
  fall?: number;
};

export const drawReplay = (canvas: HTMLCanvasElement, f: ReplayFrame) => {
  const { ctx, w, h } = setupCanvas(canvas, 2);
  ctx.clearRect(0, 0, w, h);
  const m = mapper(w, h, 0.74);

  // uncut block outline for scale
  ctx.save();
  trace(ctx, blockPoly(), m);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  targetGhost(ctx, f.target, m);

  if (f.falling?.length) {
    const t = f.fall ?? 0;
    const s = Math.min(w / (BLOCK_HW * 2), h / (BLOCK_HH * 2)) * 0.74;
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - t * t);
    ctx.translate(0, t * t * 0.9 * s);
    traceS(ctx, f.falling, m);
    ctx.fillStyle = MAT_COLORS[f.material].side;
    ctx.fill('evenodd');
    ctx.restore();
  }

  paintCarving(ctx, f.shape, m, w, h, f.material);
  targetOutline(ctx, f.target, m, 1.25);

  if (f.blade && f.blade.length >= 2 && (f.bladeAlpha ?? 1) > 0) {
    ctx.save();
    if (f.bladeClip?.length) {
      traceS(ctx, f.bladeClip, m);
      ctx.clip('evenodd');
    }
    ctx.globalAlpha = f.bladeAlpha ?? 1;
    ctx.beginPath();
    f.blade.forEach((v, i) => {
      const [x, y] = m(v.x, v.y);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = MAT_COLORS[f.material].accent;
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 4;
    ctx.stroke();
    ctx.restore();
  }
};
