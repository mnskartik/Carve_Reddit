import './styles.css';
import { navigateTo, showLoginPrompt } from '@devvit/web/client';
import { initialDay, isChallengePost as isChallengePostData, postChallenge } from './postDay';
import type { BoardEntry, BoardResponse, Challenge, InitResponse, Stats } from '../shared/api';
import { SHARE_KEY, shareGrid } from '../shared/share';
import {
  CHALLENGE_MIN_CUTS,
  MAX_CUTS,
  MAX_STROKE_POINTS,
  NO_TWIST,
  MAX_KEEP_POINTS,
  applyTwist,
  blockPoly,
  blockShape,
  challengeProblem,
  compareShapes,
  cutPath,
  dayNumber,
  extendStroke,
  hashString,
  inPolygon,
  inShape,
  interiorPoint,
  meaningfulPieces,
  polygonArea,
  practicePuzzle,
  puzzleForDay,
  randomRotation,
  safeApplyCut,
  safeCarve,
  safeSplit,
  scoreShapes,
  shapeCentroid,
  simplify,
  subtractShapes,
  toFlat,
  twistLabel,
  twistShape,
  type Cut,
  type Material,
  type Polygon,
  type Shape,
  type Twist,
  type Vec,
} from '../shared/geometry';
import { HttpError, fetchBoard, fetchInit, postChallenge as publishChallengeReq, postSubmit } from './net';
import {
  CanvasRenderer,
  GLRenderer,
  MAT_COLORS,
  View,
  traceShape,
  type BlockRenderer,
  type Fall,
} from './render/renderer';
import { drawReplay, drawThumb, drawWall } from './render/silhouette';

// ------------------------------------------------------------------ dom

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const stage = $('stage');
const uiCanvas = $<HTMLCanvasElement>('ui');
const wallCanvas = $<HTMLCanvasElement>('wall');
const hint = $('hint');
const badge = $('badge');
const submitBtn = $<HTMLButtonElement>('submit');
const undoBtn = $<HTMLButtonElement>('undo');
const resetBtn = $<HTMLButtonElement>('reset');
const stagedBar = $('stagedBar');
const confirmBtn = $<HTMLButtonElement>('confirm');

// ------------------------------------------------------------------ state

/** 'post' = this post's ranked puzzle (daily block or a community challenge). */
type Mode = 'post' | 'practice' | 'create';
type TwistKind = 'none' | 'rotate' | 'mirror' | 'both';
type Tool = 'line' | 'free';
/**
 * A cut waiting for confirmation. `stroke` is what gets cut along (a line's two
 * points, or the simplified freehand path); the shape splits into `pieces` and
 * `keep[i]` says which survive.
 */
type Staged = {
  tool: Tool;
  a: Vec;
  b: Vec;
  stroke: Vec[];
  pieces: Polygon[];
  keep: boolean[];
  /** user inverted the default (keep the biggest piece) */
  flipped: boolean;
};
type Drag =
  | { kind: 'press'; id: number; sx: number; sy: number; start: Vec }
  | { kind: 'draw'; id: number; start: Vec }
  | { kind: 'free'; id: number; path: Vec[] }
  | { kind: 'handle'; id: number; which: 'a' | 'b'; off: Vec };
type Chip = { x: number; y: number; vx: number; vy: number; r: number; life: number };

const S = {
  mode: 'post' as Mode,
  /** What this post is: a daily block or a player's challenge. */
  day: initialDay(),
  challenge: postChallenge() as Challenge | null,
  material: 'marble' as Material,
  seed: 0,
  target: [] as Shape,
  twist: NO_TWIST as Twist,
  ghost: true,
  cuts: [] as Cut[],
  /** shapes[i] = the block after i cuts (undo is a pop) */
  shapes: [blockShape()] as Shape[],
  tool: 'line' as Tool,
  locked: false,
  staged: null as Staged | null,
  drag: null as Drag | null,
  fall: null as Fall | null,
  chips: [] as Chip[],
  animating: false,
  init: null as InitResponse | null,
  stats: null as Stats | null,
  armedSubmit: 0,
  publishing: false,
  board: null as { at: number; data: BoardResponse } | null,
  create: { material: 'marble' as Material, kind: 'rotate' as TwistKind, rot: Math.PI / 2 },
};

let submitting = false;
/** Score shown when a carving was scored locally but not saved (guest). */
let localScore: number | null = null;

const isChallengePost = () => !!S.challenge;
const isOwnChallenge = () =>
  !!S.challenge && !!S.init?.username && S.init.username === S.challenge.creator;

/** The target of this post's puzzle (independent of practice/create mode). */
const postPuzzle = () => {
  if (S.challenge) {
    return {
      target: safeCarve(S.challenge.cuts) ?? [],
      material: S.challenge.material,
      twist: { rot: S.challenge.rot, mirror: S.challenge.mirror },
      seed: hashString(`ch:${S.challenge.id}`),
      ghost: true,
      difficulty: 'Challenge',
    };
  }
  return puzzleForDay(S.day);
};

// ------------------------------------------------------------------ rendering

const view = new View();
let renderer: BlockRenderer;
let glCanvas = $<HTMLCanvasElement>('gl');
let size = { w: 1, h: 1, dpr: 1 };

const makeRenderer = (): BlockRenderer => {
  const gl = GLRenderer.create(glCanvas);
  if (gl) return gl;
  // A canvas that failed WebGL may already hold a context: swap in a fresh one.
  const fresh = document.createElement('canvas');
  fresh.id = 'gl';
  fresh.setAttribute('aria-hidden', 'true');
  glCanvas.replaceWith(fresh);
  glCanvas = fresh;
  return new CanvasRenderer(fresh);
};
try {
  renderer = makeRenderer();
} catch (err) {
  console.warn('WebGL shader failed, using 2D fallback', err);
  const fresh = document.createElement('canvas');
  glCanvas.replaceWith(fresh);
  glCanvas = fresh;
  renderer = new CanvasRenderer(fresh);
}
glCanvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
glCanvas.addEventListener('webglcontextrestored', () => {
  renderer = makeRenderer();
  layout();
});

let frameQueued = false;
const requestRender = () => {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    render();
  });
};

const currentShape = (): Shape => S.shapes[S.shapes.length - 1]!;

const setCuts = (cuts: Cut[]) => {
  S.cuts = [...cuts];
  S.shapes = [blockShape()];
  for (const c of S.cuts) S.shapes.push(safeApplyCut(currentShape(), c) ?? currentShape());
};

const lineStroke = (a: Vec, b: Vec): Vec[] => [a, b];

let stageDirty = false;
/** Mark the staged cut's geometry stale; it's recomputed lazily (≤ once per frame). */
const restage = () => {
  stageDirty = true;
};
/** Re-split the current shape along the staged stroke and pick default pieces. */
const ensureStaged = () => {
  const st = S.staged;
  if (!st || !stageDirty) return;
  stageDirty = false;
  if (st.tool === 'line') st.stroke = lineStroke(st.a, st.b);
  const len = Math.hypot(st.b.x - st.a.x, st.b.y - st.a.y);
  const split = st.stroke.length >= 2 && len > 1e-3 ? safeSplit(currentShape(), st.stroke) : null;
  st.pieces = split ? meaningfulPieces(split) : [];
  let big = 0;
  st.pieces.forEach((p, i) => {
    if (polygonArea(p) > polygonArea(st.pieces[big]!)) big = i;
  });
  st.keep = st.pieces.map((_, i) => (i === big) !== st.flipped);
};

const stagedValid = () => {
  ensureStaged();
  const st = S.staged;
  if (!st || st.pieces.length < 2) return false;
  const kept = st.keep.filter(Boolean).length;
  return kept > 0 && kept < st.pieces.length && kept <= MAX_KEEP_POINTS;
};

let doomedCache: { st: Staged | null; keep: string; pieces: Polygon[]; shape: Shape | null } = {
  st: null,
  keep: '',
  pieces: [],
  shape: null,
};
/** The part the staged cut would remove (cached so the mask isn't rebuilt needlessly). */
const doomedShape = (): Shape | null => {
  const st = S.staged;
  if (!st || !stagedValid()) return null;
  const key = st.keep.join();
  if (doomedCache.st === st && doomedCache.pieces === st.pieces && doomedCache.keep === key)
    return doomedCache.shape;
  const shape = st.pieces.filter((_, i) => !st.keep[i]);
  doomedCache = { st, keep: key, pieces: st.pieces, shape };
  return shape;
};

const render = () => {
  ensureStaged();
  renderer.draw(
    {
      shape: currentShape(),
      doomed: doomedShape(),
      fall: S.fall,
      material: S.material,
      seed: S.seed,
    },
    view
  );
  drawOverlay();
};

const screenMap = (x: number, y: number): [number, number] => {
  const p = view.toScreen({ x, y });
  return [p.x, p.y];
};

const strokePath = (ctx: CanvasRenderingContext2D, pts: readonly Vec[]) => {
  ctx.beginPath();
  pts.forEach((v, i) => {
    const p = view.toScreen(v);
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  });
};

const drawOverlay = () => {
  const ctx = uiCanvas.getContext('2d')!;
  ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  ctx.clearRect(0, 0, size.w, size.h);

  // chips flying off a fresh cut
  if (S.chips.length) {
    const col = MAT_COLORS[S.material];
    ctx.fillStyle = col.top;
    for (const c of S.chips) {
      const p = view.toScreen(c);
      ctx.globalAlpha = Math.max(0, c.life);
      ctx.fillRect(p.x - c.r / 2, p.y - c.r / 2, c.r, c.r);
    }
    ctx.globalAlpha = 1;
  }

  // live freehand stroke while drawing
  if (S.drag?.kind === 'free') {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 4;
    strokePath(ctx, S.drag.path);
    ctx.stroke();
    ctx.restore();
    return;
  }

  const st = S.staged;
  if (!st) return;
  const valid = stagedValid();
  const lineCol = valid ? 'rgba(255,255,255,0.95)' : 'rgba(255,120,100,0.95)';
  const full = extendStroke(st.stroke);

  // faint guide along the whole (extended) cut
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = valid ? 'rgba(255,255,255,0.45)' : 'rgba(255,120,100,0.6)';
  strokePath(ctx, full);
  ctx.stroke();
  ctx.restore();

  // solid blade where it crosses the block
  const shape = currentShape();
  if (shape.length) {
    ctx.save();
    traceShape(ctx, shape, screenMap);
    ctx.clip('evenodd');
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = lineCol;
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 4;
    strokePath(ctx, full);
    ctx.stroke();
    ctx.restore();
  }

  // handles (straight cuts only)
  if (st.tool === 'line' && S.drag?.kind !== 'draw') {
    for (const H of [view.toScreen(st.a), view.toScreen(st.b)]) {
      ctx.beginPath();
      ctx.arc(H.x, H.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = lineCol;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(H.x, H.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = lineCol;
      ctx.fill();
    }
  }
};

const layout = () => {
  const r = stage.getBoundingClientRect();
  const w = Math.max(1, r.width);
  const h = Math.max(1, r.height);
  // Cap the shaded pixel count so low-end phones stay smooth.
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  const budget = 2_400_000;
  if (w * h * dpr * dpr > budget) dpr = Math.max(1, Math.sqrt(budget / (w * h)));
  size = { w, h, dpr };
  view.fit(w, h);
  renderer.resize(w, h, dpr);
  const uiDpr = Math.min(window.devicePixelRatio || 1, 2);
  uiCanvas.width = Math.round(w * uiDpr);
  uiCanvas.height = Math.round(h * uiDpr);
  size.dpr = uiDpr;
  drawTargetWall();
  render();
};

const drawTargetWall = () => {
  if (S.mode === 'create') {
    // Live preview of the shadow solvers will be shown.
    drawWall(wallCanvas, { target: currentShape(), twist: S.twist, ghostBlock: true });
    return;
  }
  drawWall(wallCanvas, {
    target: S.target,
    twist: S.twist,
    ghostBlock: S.ghost,
    compare: S.locked,
    carved: S.locked ? currentShape() : null,
  });
};

// ------------------------------------------------------------------ hud

const goalHtml = () => {
  const tw = `<span class="tw">${twistLabel(S.twist)} · the light isn't always head-on</span>`;
  if (S.mode === 'practice') return `Practice block. Match the <b>shadow</b>.<br>${tw}`;
  if (isOwnChallenge()) return `Your challenge. See who can match it in the <b>Gallery</b>.`;
  if (isChallengePost())
    return `Match <b>u/${S.challenge!.creator}</b>'s shadow in ${MAX_CUTS} cuts.<br>${tw}`;
  const d = postPuzzle().difficulty;
  return `Carve the block so its <b>shadow</b> matches.<br><span class="tw">${d} · ${twistLabel(S.twist)}</span>`;
};

const syncTools = () => {
  for (const b of document.querySelectorAll<HTMLButtonElement>('#toolSeg button'))
    b.setAttribute('aria-checked', String(b.dataset.tool === S.tool));
  $('toolSeg').classList.toggle('hidden', S.locked);
};

const updateHud = () => {
  ensureStaged();
  syncTools();
  const used = S.cuts.length;
  const left = MAX_CUTS - used;
  const pips = $('pips');
  pips.replaceChildren();
  for (let i = 0; i < MAX_CUTS; i++) pips.append(el('span', `pip${i < used ? ' used' : ''}`));
  pips.append(el('span', 'label', `${left} cut${left === 1 ? '' : 's'} left`));

  const staged = !!S.staged;
  const valid = stagedValid();
  stagedBar.classList.toggle('hidden', !staged);
  $('tools').classList.toggle('hidden', staged);
  submitBtn.classList.toggle('hidden', staged);
  confirmBtn.disabled = !valid;

  undoBtn.disabled = S.locked || used === 0 || S.animating;
  resetBtn.disabled = S.locked || used === 0 || S.animating;

  const armed = S.armedSubmit > Date.now();
  if (S.mode === 'create') {
    submitBtn.disabled = used < CHALLENGE_MIN_CUTS || S.animating || S.publishing;
    submitBtn.textContent = S.publishing
      ? 'Posting…'
      : armed
        ? 'Tap again to post it'
        : 'Post challenge';
  } else if (S.locked) {
    submitBtn.disabled = isOwnChallenge();
    submitBtn.textContent = isOwnChallenge() ? 'Your challenge' : 'View results';
  } else {
    // Finished early? One tap submits with the remaining cuts unused.
    submitBtn.disabled = used === 0 || S.animating || submitting;
    submitBtn.textContent = submitting
      ? 'Submitting…'
      : S.mode === 'practice'
        ? 'Score it'
        : left > 0 && used > 0
          ? `Submit early · ${left} unused`
          : 'Submit carving';
  }

  let h = '';
  if (S.locked) h = '';
  else if (staged && !valid)
    h =
      S.staged!.pieces.length < 2
        ? `That ${S.staged!.tool === 'free' ? 'stroke' : 'line'} misses the block`
        : S.staged!.keep.filter(Boolean).length > MAX_KEEP_POINTS
          ? 'Too many pieces. Try a simpler cut'
          : 'Keep at least one piece';
  else if (staged) h = 'Tap a piece to choose what falls';
  else if (left === 0) h = S.mode === 'create' ? 'Done? Post it!' : 'Out of cuts. Submit, or undo to rethink';
  else if (used === 0)
    h =
      S.mode === 'create'
        ? 'Carve any shape. Others will try to match it'
        : S.tool === 'free'
          ? 'Draw any curve across the block'
          : 'Drag across the block to cut';
  hint.textContent = h;
  hint.style.opacity = h && S.drag?.kind !== 'draw' ? '1' : '0';

  const badgeText =
    S.mode === 'practice'
      ? 'PRACTICE · UNRANKED'
      : S.mode === 'create'
        ? 'CREATING A CHALLENGE'
        : isOwnChallenge()
          ? `YOUR CHALLENGE · ${S.init?.participants ?? 0} PLAYED`
          : S.locked
            ? S.init?.mine
              ? `SUBMITTED · ${S.init.mine.score}%`
              : `NOT RANKED · ${localScore ?? 0}%`
            : '';
  badge.classList.toggle('hidden', !badgeText);
  badge.textContent = badgeText;

  stage.style.cursor = S.locked ? 'default' : 'crosshair';
  uiCanvas.setAttribute(
    'aria-label',
    `Carving block, ${left} cuts left. Drag to draw a cut, Enter to confirm.`
  );
};

const syncCreateOpts = () => {
  for (const b of document.querySelectorAll<HTMLButtonElement>('#matSeg button'))
    b.setAttribute('aria-checked', String(b.dataset.mat === S.create.material));
  for (const b of document.querySelectorAll<HTMLButtonElement>('#twistSeg button'))
    b.setAttribute('aria-checked', String(b.dataset.twist === S.create.kind));
};

const createTwist = (): Twist => {
  const k = S.create.kind;
  return {
    rot: k === 'rotate' || k === 'both' ? S.create.rot : 0,
    mirror: k === 'mirror' || k === 'both',
  };
};

const applyMaterial = (m: Material) => {
  S.material = m;
  document.documentElement.dataset.mat = m;
  $('swatch').className = `swatch ${m}`;
  $('matName').textContent = `${cap(m)} block`;
};

const setPuzzle = (mode: Mode, seed?: number) => {
  S.mode = mode;
  S.armedSubmit = 0;
  if (mode === 'post') {
    const p = postPuzzle();
    applyMaterial(p.material);
    S.seed = p.seed;
    S.target = p.target;
    S.twist = p.twist;
    S.ghost = p.ghost;
    const mine = S.init?.mine;
    if (isOwnChallenge()) {
      setCuts(S.challenge!.cuts);
      S.locked = true;
    } else {
      setCuts(mine ? mine.cuts : []);
      S.locked = !!mine;
    }
    $('dayLabel').textContent = S.challenge
      ? `Challenge by u/${S.challenge.creator}`
      : `#${dayNumber(S.day)} · ${new Date(`${S.day}T12:00:00Z`).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
        })}`;
  } else if (mode === 'practice') {
    const p = practicePuzzle(seed ?? Math.floor(Math.random() * 2 ** 31));
    applyMaterial(p.material);
    S.seed = p.seed;
    S.target = p.target;
    S.twist = p.twist;
    S.ghost = true;
    setCuts([]);
    S.locked = false;
    $('dayLabel').textContent = 'Practice';
  } else {
    applyMaterial(S.create.material);
    S.seed = Math.floor(Math.random() * 1e6);
    S.target = [];
    S.twist = createTwist();
    S.ghost = true;
    setCuts([]);
    S.locked = false;
    $('dayLabel').textContent = 'New challenge';
    syncCreateOpts();
  }
  const creating = mode === 'create';
  $('createOpts').classList.toggle('hidden', !creating);
  $('goal').classList.toggle('hidden', creating);
  $('goal').innerHTML = creating ? '' : goalHtml();
  $('wallTag').textContent = creating ? 'Solvers see' : 'Target shadow';
  S.staged = null;
  S.fall = null;
  S.chips = [];
  drawTargetWall();
  updateHud();
  requestRender();
};

// ------------------------------------------------------------------ input

const local = (e: PointerEvent) => {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
const clampW = (v: Vec): Vec => ({
  x: Math.max(-2, Math.min(2, v.x)),
  y: Math.max(-2, Math.min(2, v.y)),
});

const snapAngle = (a: Vec, b: Vec): Vec => {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const step = Math.PI / 12;
  const s = Math.round(ang / step) * step;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: a.x + Math.cos(s) * len, y: a.y + Math.sin(s) * len };
};

const newStaged = (tool: Tool, a: Vec, b: Vec, stroke: Vec[]): Staged => ({
  tool,
  a,
  b,
  stroke,
  pieces: [],
  keep: [],
  flipped: false,
});

stage.addEventListener('pointerdown', (e) => {
  // The tool toggle lives on the stage; let its buttons get their clicks.
  if (e.target instanceof Element && e.target.closest('#toolSeg')) return;
  if (S.locked || S.animating || S.drag) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (S.cuts.length >= MAX_CUTS) {
    flashHint(S.mode === 'create' ? 'That’s 5 cuts. Post it, or undo' : 'Out of cuts. Submit, or undo to rethink');
    return;
  }
  stage.setPointerCapture(e.pointerId);
  const p = local(e);
  const w = clampW(view.toWorld(p.x, p.y));
  if (S.staged?.tool === 'line') {
    const hitR = e.pointerType === 'mouse' ? 16 : 30;
    for (const which of ['a', 'b'] as const) {
      const h = view.toScreen(S.staged[which]);
      if (Math.hypot(h.x - p.x, h.y - p.y) < hitR) {
        S.drag = {
          kind: 'handle',
          id: e.pointerId,
          which,
          off: { x: S.staged[which].x - w.x, y: S.staged[which].y - w.y },
        };
        requestRender();
        return;
      }
    }
  }
  S.drag = { kind: 'press', id: e.pointerId, sx: p.x, sy: p.y, start: w };
});

stage.addEventListener('pointermove', (e) => {
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  const p = local(e);
  const w = clampW(view.toWorld(p.x, p.y));
  if (d.kind === 'press') {
    if (Math.hypot(p.x - d.sx, p.y - d.sy) < 8) return;
    S.staged = null;
    if (S.tool === 'free') {
      S.drag = { kind: 'free', id: d.id, path: [d.start, w] };
    } else {
      S.drag = { kind: 'draw', id: d.id, start: d.start };
      S.staged = newStaged('line', d.start, w, []);
      restage();
    }
  } else if (d.kind === 'free') {
    const last = d.path[d.path.length - 1]!;
    if (Math.hypot(w.x - last.x, w.y - last.y) > 0.006) d.path.push(w);
  } else if (d.kind === 'draw' && S.staged) {
    S.staged.b = e.shiftKey ? snapAngle(S.staged.a, w) : w;
    restage();
  } else if (d.kind === 'handle' && S.staged) {
    const np = { x: w.x + d.off.x, y: w.y + d.off.y };
    const other = d.which === 'a' ? S.staged.b : S.staged.a;
    S.staged[d.which] = e.shiftKey ? snapAngle(other, np) : np;
    restage();
  }
  updateHud();
  requestRender();
});

/** Simplify a freehand path until it fits the stroke point budget. */
const fitStroke = (path: Vec[]): Vec[] => {
  let tol = 0.003;
  let out = simplify(path, tol);
  while (out.length > MAX_STROKE_POINTS) {
    tol *= 1.5;
    out = simplify(path, tol);
  }
  return out;
};

const endDrag = (e: PointerEvent) => {
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  S.drag = null;
  if (d.kind === 'press' && S.staged) {
    // Tap: the tapped piece falls (or is spared, if it was already falling).
    const st = S.staged;
    const i = st.pieces.findIndex((pc) => inPolygon(pc, d.start.x, d.start.y));
    if (i >= 0 && st.pieces.length >= 2) {
      const next = [...st.keep];
      next[i] = !next[i];
      const kept = next.filter(Boolean).length;
      if (kept === 0) {
        // the tapped piece was the only one kept: make it fall, keep the rest
        st.keep = st.keep.map((k) => !k);
        st.flipped = !st.flipped;
      } else if (kept === next.length) {
        // tapping the last falling piece: swap which side falls instead
        st.keep = st.keep.map((k) => !k);
        st.flipped = !st.flipped;
      } else st.keep = next;
      buzz(8);
    }
  } else if (d.kind === 'free') {
    let length = 0;
    for (let i = 1; i < d.path.length; i++)
      length += Math.hypot(d.path[i]!.x - d.path[i - 1]!.x, d.path[i]!.y - d.path[i - 1]!.y);
    if (length > 0.05) {
      const stroke = fitStroke(d.path);
      S.staged = newStaged('free', stroke[0]!, stroke[stroke.length - 1]!, stroke);
      restage();
    }
  } else if (d.kind === 'draw' && S.staged) {
    const A = view.toScreen(S.staged.a);
    const B = view.toScreen(S.staged.b);
    if (Math.hypot(A.x - B.x, A.y - B.y) < 16) S.staged = null;
  }
  updateHud();
  requestRender();
};
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', (e) => {
  if (S.drag?.kind === 'draw') S.staged = null;
  endDrag(e);
});

const buzz = (ms: number) => {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* unsupported */
  }
};

let hintTimer = 0;
const flashHint = (text: string) => {
  hint.textContent = text;
  hint.style.opacity = '1';
  window.clearTimeout(hintTimer);
  hintTimer = window.setTimeout(updateHud, 1800);
};

// ------------------------------------------------------------------ actions

const confirmCut = () => {
  const st = S.staged;
  if (!st || !stagedValid() || S.animating || S.locked) return;
  const before = currentShape();
  const kept = st.pieces.filter((_, i) => st.keep[i]);
  const removed = st.pieces.filter((_, i) => !st.keep[i]);
  const cut: Cut = { pts: toFlat(st.stroke), keep: toFlat(kept.map(interiorPoint)) };
  // Re-derive through the same code path the server uses, so what you see is what's scored.
  const next = safeApplyCut(before, cut);
  if (!next || !next.length) {
    flashHint('That cut could not be made. Try a slightly different one');
    return;
  }
  S.cuts.push(cut);
  S.shapes.push(next);
  S.staged = null;
  buzz(18);

  // chips along the stroke where it crossed the block
  const full = extendStroke(st.stroke);
  const along: Vec[] = [];
  for (let i = 0; i + 1 < full.length; i++) {
    const a = full[i]!;
    const b = full[i + 1]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.01));
    for (let k = 0; k < n; k++) {
      const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      if (inShape(before, q.x, q.y)) along.push(q);
    }
  }
  const keptC = shapeCentroid(kept);
  const remC = shapeCentroid(removed);
  let dx = remC.x - keptC.x;
  let dy = remC.y - keptC.y;
  const dl = Math.hypot(dx, dy) || 1;
  dx /= dl;
  dy /= dl;
  if (!reducedMotion && along.length) {
    for (let i = 0; i < 26; i++) {
      const q = along[Math.floor(Math.random() * along.length)]!;
      S.chips.push({
        x: q.x,
        y: q.y,
        vx: dx * (0.2 + Math.random() * 0.6) + (Math.random() - 0.5) * 0.4,
        vy: dy * (0.2 + Math.random() * 0.6) + Math.random() * 0.5,
        r: 1.5 + Math.random() * 3,
        life: 1,
      });
    }
  }

  if (reducedMotion) {
    finishCut();
    return;
  }
  const dir = Math.sign(dx) || 1;
  const fall: Fall = { shape: removed, dx: 0, dy: 0, angle: 0, alpha: 1, pivot: remC };
  S.fall = fall;
  S.animating = true;
  updateHud();
  const t0 = performance.now();
  let last = t0;
  const dur = 720;
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / dur);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    fall.dx = dx * 0.22 * t;
    fall.dy = dy * 0.22 * t - 1.3 * t * t;
    fall.angle = -dir * 0.8 * t * t;
    fall.alpha = 1 - t * t * t;
    for (const c of S.chips) {
      c.vy -= 2.6 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.life -= dt * 1.6;
    }
    S.chips = S.chips.filter((c) => c.life > 0);
    render();
    if (t < 1 || S.chips.length) requestAnimationFrame(step);
    else finishCut();
  };
  requestAnimationFrame(step);
};

const finishCut = () => {
  S.fall = null;
  S.chips = [];
  S.animating = false;
  if (S.mode === 'create') drawTargetWall();
  updateHud();
  requestRender();
};

const undo = () => {
  if (S.locked || S.animating) return;
  if (S.staged) {
    S.staged = null;
  } else if (S.cuts.length) {
    S.cuts.pop();
    S.shapes.pop();
    if (S.mode === 'create') drawTargetWall();
  }
  updateHud();
  requestRender();
};

const reset = () => {
  if (S.locked || S.animating) return;
  setCuts([]);
  S.staged = null;
  if (S.mode === 'create') drawTargetWall();
  updateHud();
  requestRender();
};

const flip = () => {
  const st = S.staged;
  if (!st || st.pieces.length < 2) return;
  st.flipped = !st.flipped;
  st.keep = st.keep.map((k) => !k);
  updateHud();
  requestRender();
};

const cancel = () => {
  S.staged = null;
  updateHud();
  requestRender();
};

const setTool = (t: Tool) => {
  S.tool = t;
  S.staged = null;
  updateHud();
  requestRender();
};

const verdict = (s: number) =>
  s >= 98
    ? 'Flawless.'
    : s >= 93
      ? 'A masterwork.'
      : s >= 85
        ? 'Fine work.'
        : s >= 70
          ? 'Getting there.'
          : 'A rough cut.';

/** Two-tap confirm: returns true if the action should proceed now. */
const armed = () => {
  if (S.armedSubmit > Date.now()) {
    S.armedSubmit = 0;
    return true;
  }
  S.armedSubmit = Date.now() + 3000;
  updateHud();
  window.setTimeout(updateHud, 3100);
  return false;
};

const submit = async () => {
  if (S.mode === 'create') {
    await publish();
    return;
  }
  if (S.locked) {
    if (!isOwnChallenge()) showResults();
    return;
  }
  if (!S.cuts.length || S.animating || submitting) return;
  S.armedSubmit = 0;
  S.staged = null;
  const score = scoreShapes(currentShape(), S.target);

  if (S.mode === 'practice') {
    S.locked = true;
    drawTargetWall();
    updateHud();
    requestRender();
    showResults({ score });
    return;
  }

  const asGuest = () => {
    localScore = score;
    S.locked = true;
    drawTargetWall();
    updateHud();
    showResults({ score, guest: true });
  };
  if (S.init && !S.init.username) {
    asGuest();
    return;
  }

  submitting = true;
  submitBtn.disabled = true;
  submitBtn.textContent = 'Submitting…';
  try {
    const res = await withTimeoutRetry(() => postSubmit(S.cuts));
    S.stats = res.stats;
    const base: InitResponse = S.init ?? {
      type: 'init',
      puzzle: S.challenge ? { kind: 'challenge', challenge: S.challenge } : { kind: 'daily', day: S.day, number: dayNumber(S.day) },
      today: S.day,
      username: null,
      participants: 0,
      mine: null,
      stats: null,
      topScore: null,
    };
    S.init = {
      ...base,
      participants: res.participants,
      mine: {
        username: base.username ?? 'you',
        score: res.score,
        cuts: [...S.cuts],
        ts: Date.now(),
        rank: res.rank,
      },
      stats: res.stats,
    };
    S.board = null;
    S.locked = true;
    drawTargetWall();
    updateHud();
    requestRender();
    showResults();
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) asGuest();
    else toast(err instanceof Error ? err.message : 'Could not submit');
  } finally {
    submitting = false;
    updateHud();
  }
};

/** Submissions are idempotent server-side (one per player), so a retry is safe. */
const withTimeoutRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError && (err.status === 0 || err.status >= 500)) return fn();
    throw err;
  }
};

// ------------------------------------------------------------------ create & publish

const publish = async () => {
  if (S.publishing || S.animating) return;
  const problem = challengeProblem(S.cuts);
  if (problem) {
    flashHint(problem);
    return;
  }
  if (S.init && !S.init.username) {
    toast('Log in to post a challenge');
    showLoginPrompt();
    return;
  }
  if (!armed()) return;
  S.staged = null;
  S.publishing = true;
  updateHud();
  try {
    const tw = S.twist;
    const res = await publishChallengeReq({
      cuts: S.cuts,
      material: S.material,
      rot: tw.rot,
      mirror: tw.mirror,
    });
    S.board = null;
    showPublished(res.url);
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) showLoginPrompt();
    toast(err instanceof Error ? err.message : 'Could not post your challenge');
  } finally {
    S.publishing = false;
    updateHud();
  }
};

const showPublished = (url: string) => {
  const sheet = openSheet('Challenge posted');
  const top = el('div', 'result-top');
  const wall = el('div', 'wall');
  const c = el('canvas');
  wall.append(c, el('span', 'tag', 'Your challenge'), el('span', 'lamp'));
  const txt = el('div');
  txt.append(
    el('div', 'verdict', 'Your challenge is live!'),
    el('div', 'rankline', 'It’s a new post in this community. Anyone who matches your shadow lands on its leaderboard.')
  );
  top.append(wall, txt);
  sheet.append(top);
  const row = el('div', 'row');
  row.style.marginTop = '16px';
  const open = el('button', 'btn primary', 'Open my challenge');
  open.addEventListener('click', () => navigateTo(url));
  const again = el('button', 'btn', 'Make another');
  again.addEventListener('click', () => {
    closeSheet();
    setPuzzle('create');
  });
  row.append(open, again);
  sheet.append(row);
  const shape = currentShape();
  requestAnimationFrame(() => drawWall(c, { target: shape, twist: S.twist, ghostBlock: true }));
};

const pickTwist = (kind: TwistKind) => {
  // Tapping Rotate/Both again rolls a new angle.
  if ((kind === 'rotate' || kind === 'both') && (S.create.kind === kind || S.create.rot === 0)) {
    let r = S.create.rot;
    while (r === S.create.rot) r = randomRotation(Math.random);
    S.create.rot = r;
  }
  S.create.kind = kind;
  S.twist = createTwist();
  syncCreateOpts();
  drawTargetWall();
};

// ------------------------------------------------------------------ sheets

const closeSheet = () => $('sheetRoot').replaceChildren();

const openSheet = (label: string) => {
  const back = el('div', 'sheet-backdrop');
  back.addEventListener('click', (e) => {
    if (e.target === back) closeSheet();
  });
  const sheet = el('div', 'sheet');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', label);
  back.append(sheet);
  $('sheetRoot').replaceChildren(back);
  return sheet;
};

const COLORS = {
  match: 'rgba(70,200,160,0.92)',
  extra: 'rgba(240,90,70,0.75)',
  missed: 'rgba(28,24,22,0.86)',
};

/** Where the biggest piece of a region sits, as seen on the wall. */
const whereOnWall = (region: Shape): string => {
  let big: Polygon | null = null;
  for (const p of region) if (!big || polygonArea(p) > polygonArea(big)) big = p;
  if (!big) return 'the middle';
  const c = shapeCentroid(twistShape([big], S.twist.rot, S.twist.mirror));
  const block = applyTwist(blockPoly(), S.twist);
  const ex = Math.max(...block.map((v) => Math.abs(v.x)));
  const ey = Math.max(...block.map((v) => Math.abs(v.y)));
  const v = c.y > ey * 0.2 ? 'top' : c.y < -ey * 0.2 ? 'bottom' : '';
  const h = c.x > ex * 0.2 ? 'right' : c.x < -ex * 0.2 ? 'left' : '';
  if (v && h) return `the ${v} ${h}`;
  return v || h ? `the ${v || h}` : 'the middle';
};

/**
 * Match / extra / missed, as a bar that adds up to 100%, plus one tip on
 * where most of the score was lost.
 */
const breakdownEl = (score: number, carved: Shape): HTMLElement | null => {
  const b = compareShapes(carved, S.target);
  if (!b) return null;
  // Use the authoritative score for the match part and split the rest by area.
  const loss = Math.max(0, Math.round((100 - score) * 10) / 10);
  const errs = b.extra + b.missed;
  const extra = errs > 0 ? Math.round(((loss * b.extra) / errs) * 10) / 10 : 0;
  const missed = Math.max(0, Math.round((loss - extra) * 10) / 10);

  const box = el('div', 'breakdown');
  const bar = el('div', 'bd-bar');
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `${score}% match, ${extra}% extra material, ${missed}% missed shadow`);
  for (const [cls, v] of [['match', score], ['extra', extra], ['missed', missed]] as const) {
    if (v <= 0) continue;
    const seg = el('span', `bd-${cls}`);
    seg.style.flexGrow = String(v);
    bar.append(seg);
  }
  box.append(bar);

  const legend = el('div', 'legend');
  const item = (color: string, label: string, v: number) => {
    const sp = el('span');
    const i = el('i');
    i.style.background = color;
    sp.append(i, `${label} `, el('b', '', `${v}%`));
    return sp;
  };
  legend.append(
    item(COLORS.match, 'Match', score),
    item(COLORS.extra, 'Extra material', extra),
    item(COLORS.missed, 'Missed shadow', missed)
  );
  box.append(legend);

  let tip: string;
  if (loss < 0.5) tip = 'Nothing to fix. That’s the shadow, exactly.';
  else if (extra >= missed)
    tip = `Most of your loss is extra material, mostly at ${whereOnWall(b.extraShape)} of the shadow. Cut deeper there.`;
  else
    tip = `Most of your loss is shadow you cut away, mostly at ${whereOnWall(b.missedShape)}. Leave more there.`;
  box.append(el('p', 'bd-tip', tip));
  return box;
};

const showResults = (local?: { score: number; guest?: boolean }) => {
  const mine = S.init?.mine;
  const score = local?.score ?? mine?.score ?? 0;
  const ranked = S.mode === 'post' && !local?.guest;
  const sheet = openSheet('Your result');

  const top = el('div', 'result-top');
  const wall = el('div', 'wall');
  const c = el('canvas');
  wall.append(c, el('span', 'tag', 'Your shadow'), el('span', 'lamp'));
  const txt = el('div');
  txt.append(el('div', 'score', `${score}%`), el('div', 'verdict', verdict(score)));
  let rankText = '';
  if (local?.guest) rankText = 'Log in to put this on the leaderboard.';
  else if (S.mode === 'practice') rankText = 'Practice block · not ranked';
  else if (mine)
    rankText = `Rank #${mine.rank} of ${S.init?.participants ?? 1}${isChallengePost() ? ' solvers' : ''} · ${S.cuts.length}/${MAX_CUTS} cuts`;
  txt.append(el('div', 'rankline', rankText));
  top.append(wall, txt);
  sheet.append(top);

  const bd = breakdownEl(score, currentShape());
  if (bd) sheet.append(bd);

  const st = S.stats ?? S.init?.stats;
  if (st && ranked && !isChallengePost()) {
    const stats = el('div', 'stats');
    for (const [v, l] of [
      [st.played, 'Played'],
      [st.streak, 'Streak'],
      [`${st.best}%`, 'Best'],
      [st.wins, 'Wins'],
    ] as const) {
      const s = el('div', 'stat');
      s.append(el('b', '', String(v)), el('span', '', l));
      stats.append(s);
    }
    sheet.append(stats);
  } else {
    const spacer = el('div');
    spacer.style.height = '16px';
    sheet.append(spacer);
  }

  const row = el('div', 'row');
  const btn = (label: string, cls: string, fn: () => void) => {
    const b = el('button', `btn ${cls}`, label);
    b.addEventListener('click', fn);
    row.append(b);
    return b;
  };
  if (local?.guest) btn('Log in to rank', 'primary', () => showLoginPrompt());
  if (S.mode === 'post') {
    btn('Share result', local?.guest ? '' : 'primary', () => void share(score));
    if (mine && !local?.guest) btn('Watch the best carving', '', () => void watchBest());
    btn('See gallery', '', () => {
      closeSheet();
      switchTab('gallery');
    });
  } else {
    btn('Next practice block', 'primary', () => {
      closeSheet();
      setPuzzle('practice');
    });
    btn('Back to this post', '', () => {
      closeSheet();
      setPuzzle('post');
    });
  }
  btn('Create a challenge', '', () => {
    closeSheet();
    switchTab('create');
  });
  if (S.mode === 'post') {
    btn('Practice block', '', () => {
      closeSheet();
      setPuzzle('practice');
    });
  }
  sheet.append(row);
  if (ranked && !isChallengePost()) {
    sheet.append(
      el('p', 'note', 'Top 3 sculptors each day earn flair: 🥇 Master · 🥈 Fine · 🥉 Sculptor')
    );
  }

  const carved = currentShape();
  requestAnimationFrame(() =>
    drawWall(c, { target: S.target, twist: S.twist, carved, compare: true })
  );
  (row.querySelector('.btn') as HTMLButtonElement | null)?.focus({ preventScroll: true });
};

const share = async (score: number) => {
  const head = S.challenge
    ? `CARVE challenge by u/${S.challenge.creator}`
    : `CARVE #${dayNumber(S.day)} · ${cap(S.material)}`;
  const mine = S.mode === 'post' ? S.init?.mine : null;
  const rank = mine ? ` · #${mine.rank} of ${S.init?.participants ?? 1}` : '';
  // The grid is drawn as the wall shows it and is too coarse to copy cuts from.
  const grid = shareGrid(currentShape(), S.target, S.twist);
  const lines = [
    `${head} · ${twistLabel(S.twist)}`,
    `🗿 ${score}% match · ${S.cuts.length}/${MAX_CUTS} cuts${rank}`,
    '',
    ...grid,
    SHARE_KEY,
  ];
  // Two trailing spaces keep line breaks when pasted into a markdown comment.
  const text = lines.join('  \n');
  if (await copyText(text)) toast('Result copied. Paste it in the comments!');
  else toast('Copy not available here');
};

const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for embedded views where the async clipboard API is blocked.
    const ta = el('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
};

let toastTimer = 0;
const toast = (msg: string) => {
  document.querySelector('.toast')?.remove();
  const t = el('div', 'toast', msg);
  t.setAttribute('role', 'status');
  document.body.append(t);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.remove(), 2600);
};

// ------------------------------------------------------------------ replay

/** The board, refetched if older than 30 s. */
const getBoard = async (): Promise<BoardResponse> => {
  if (!S.board || Date.now() - S.board.at > 30_000) S.board = { at: Date.now(), data: await fetchBoard() };
  return S.board.data;
};

const watchBest = async () => {
  let best: BoardEntry | undefined;
  try {
    best = (await getBoard()).top[0];
  } catch {
    toast('Could not load the gallery. Try again in a moment');
    return;
  }
  if (!best || !best.cuts.length) {
    toast('No carvings to watch yet');
    return;
  }
  showReplay(best, () => showResults());
};

type ReplayEntry = { username: string; score: number; cuts: Cut[]; rank?: number };

/** Watch a carving being made, cut by cut, with the match % after each cut. */
const showReplay = (entry: ReplayEntry, back?: () => void) => {
  const puzzle = postPuzzle();
  const target = puzzle.target;
  const material = puzzle.material;
  const shapes: Shape[] = [blockShape()];
  const removed: (Shape | null)[] = [null];
  for (const cut of entry.cuts) {
    const prev = shapes[shapes.length - 1]!;
    const next = safeApplyCut(prev, cut) ?? prev;
    let gone: Shape | null = null;
    try {
      gone = subtractShapes(prev, next);
    } catch {
      gone = null;
    }
    shapes.push(next);
    removed.push(gone);
  }
  const blades = entry.cuts.map(cutPath);
  const scores = shapes.map((sh) => scoreShapes(sh, target));
  const n = entry.cuts.length;
  const me = entry.username === S.init?.username;

  const sheet = openSheet(`Replay of u/${entry.username}'s carving`);
  const head = el('div', 'replay-head');
  head.append(
    el('div', 'who', `${entry.rank ? `#${entry.rank} · ` : ''}u/${entry.username}${me ? ' (you)' : ''}`),
    el('div', 'pct', `${entry.score}%`)
  );
  sheet.append(head);
  const box = el('div', 'replay');
  const canvas = el('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  box.append(canvas);
  sheet.append(box);
  const cap = el('div', 'replay-cap');
  cap.setAttribute('aria-live', 'polite');
  sheet.append(cap);
  if (S.twist.rot || S.twist.mirror) {
    sheet.append(el('p', 'note', 'The dashed outline is the target turned back to face the block, the way the cuts see it.'));
  }

  const row = el('div', 'row replay-ctl');
  const prevBtn = el('button', 'btn', '‹ Prev');
  const playBtn = el('button', 'btn primary', 'Pause');
  const nextBtn = el('button', 'btn', 'Next ›');
  row.append(prevBtn, playBtn, nextBtn);
  sheet.append(row);
  const row2 = el('div', 'row');
  row2.style.marginTop = '8px';
  const mine = S.init?.mine;
  if (mine && !me) {
    const b = el('button', 'btn', 'Replay mine');
    b.addEventListener('click', () => showReplay(mine, back));
    row2.append(b);
  }
  const done = el('button', 'btn', back ? 'Back to results' : 'Close');
  done.addEventListener('click', () => (back ? back() : closeSheet()));
  row2.append(done);
  sheet.append(row2);

  // Timeline: `t` runs 0→1 while cut `step` is made, then we hold before the next.
  const CUT_MS = 1100;
  const HOLD_MS = 750;
  let step = 0;
  let t = 1;
  let hold = 500;
  let playing = n > 0;
  let last = 0;

  const draw = () => {
    const showing = t < 0.4 ? step - 1 : step;
    if (step > 0 && t < 1) {
      const blade = blades[step - 1]!;
      const clipTo = shapes[step - 1]!;
      if (t < 0.4) {
        drawReplay(canvas, { target, material, shape: clipTo, blade, bladeClip: clipTo, bladeAlpha: t / 0.4 });
      } else {
        const f = (t - 0.4) / 0.6;
        drawReplay(canvas, {
          target,
          material,
          shape: shapes[step]!,
          blade,
          bladeClip: clipTo,
          bladeAlpha: 1 - f,
          falling: removed[step] ?? null,
          fall: f,
        });
      }
    } else {
      drawReplay(canvas, { target, material, shape: shapes[step]! });
    }
    const k = Math.max(0, showing);
    cap.textContent =
      k === 0
        ? `Uncut block · ${scores[0]}% match`
        : `Cut ${k} of ${n} · ${scores[k]}% match${k > 1 ? ` (${scores[k]! - scores[k - 1]! >= 0 ? '+' : ''}${Math.round((scores[k]! - scores[k - 1]!) * 10) / 10})` : ''}`;
    prevBtn.disabled = step === 0 && t >= 1;
    nextBtn.disabled = step === n && t >= 1;
    playBtn.textContent = playing ? 'Pause' : step === n && t >= 1 ? 'Replay' : 'Play';
  };

  const tick = (now: number) => {
    if (!canvas.isConnected || !playing) return;
    const dt = last ? Math.min(100, now - last) : 16;
    last = now;
    if (t < 1) {
      t = Math.min(1, t + dt / CUT_MS);
      if (t >= 1) hold = HOLD_MS;
    } else if (hold > 0) {
      hold -= dt;
    } else if (step < n) {
      step++;
      t = reducedMotion ? 1 : 0;
      hold = reducedMotion ? HOLD_MS * 1.5 : 0;
    } else {
      playing = false;
    }
    draw();
    if (playing) requestAnimationFrame(tick);
  };
  const play = () => {
    if (step === n && t >= 1) {
      step = 0;
      t = 1;
      hold = 400;
    }
    playing = true;
    last = 0;
    requestAnimationFrame(tick);
  };
  const jump = (to: number) => {
    playing = false;
    step = Math.max(0, Math.min(n, to));
    t = 1;
    draw();
  };
  prevBtn.addEventListener('click', () => jump(step - 1));
  nextBtn.addEventListener('click', () => jump(t < 1 ? step : step + 1));
  playBtn.addEventListener('click', () => {
    if (playing) {
      playing = false;
      draw();
    } else play();
  });

  requestAnimationFrame(() => {
    draw();
    if (playing) play();
  });
  playBtn.focus({ preventScroll: true });
};

// ------------------------------------------------------------------ tabs & gallery

type Tab = 'play' | 'create' | 'gallery';
const switchTab = (tab: Tab) => {
  $('tabPlay').setAttribute('aria-selected', String(tab === 'play'));
  $('tabCreate').setAttribute('aria-selected', String(tab === 'create'));
  $('tabGallery').setAttribute('aria-selected', String(tab === 'gallery'));
  $('viewPlay').classList.toggle('hidden', tab === 'gallery');
  $('viewGallery').classList.toggle('hidden', tab !== 'gallery');
  if (tab === 'gallery') {
    void loadGallery();
    return;
  }
  if (tab === 'create' && S.mode !== 'create') setPuzzle('create');
  if (tab === 'play' && S.mode === 'create') setPuzzle('post');
  layout();
};

const loadGallery = async () => {
  const g = $('viewGallery');
  if (!S.board) g.replaceChildren(el('div', 'empty', 'Loading the gallery…'));
  try {
    renderGallery(await getBoard());
  } catch {
    g.replaceChildren(el('div', 'empty', 'Could not load the gallery. Try again in a moment.'));
  }
};

const renderGallery = (b: BoardResponse) => {
  const g = $('viewGallery');
  const puzzle = postPuzzle();
  const played = !!S.init?.mine || isOwnChallenge();
  const ch = S.challenge;
  g.replaceChildren();
  g.append(el('h2', '', ch ? `Best matches for u/${ch.creator}'s challenge` : "Today's finest carvings"));
  const who = `${b.participants.toLocaleString()} ${ch ? 'solver' : 'sculptor'}${b.participants === 1 ? '' : 's'}`;
  g.append(
    el(
      'div',
      'meta',
      `${ch ? 'Community challenge' : `Carve #${dayNumber(S.day)}`} · ${cap(puzzle.material)} · ${who}${played ? ' · tap a carving to watch it being cut' : ' · submit yours to reveal their carvings'}`
    )
  );
  if (!b.top.length) {
    g.append(el('div', 'empty', ch ? 'Nobody has matched it yet. Be the first!' : 'No carvings yet. Be the first sculptor today!'));
  } else {
    const grid = el('div', 'grid');
    const todo: [HTMLCanvasElement, Cut[]][] = [];
    for (const entry of b.top) {
      const canReplay = played && entry.cuts.length > 0;
      const card = el(
        canReplay ? 'button' : 'div',
        `card${entry.username === S.init?.username ? ' me' : ''}${canReplay ? ' replayable' : ''}`
      );
      const c = el('canvas');
      card.append(c);
      if (canReplay) {
        card.setAttribute('aria-label', `Watch u/${entry.username}'s carving, ${entry.score}%`);
        c.setAttribute('aria-hidden', 'true');
        card.append(el('span', 'play-ico', '▶'));
        card.addEventListener('click', () => showReplay(entry));
      } else {
        c.setAttribute('aria-label', `${entry.username}'s carving, ${entry.score}%`);
      }
      card.append(el('span', `rank${entry.rank <= 3 ? ` r${entry.rank}` : ''}`, String(entry.rank)));
      const capEl = el('div', 'cap');
      capEl.append(el('span', 'who', `u/${entry.username}`), el('span', 'pct', `${entry.score}%`));
      card.append(capEl);
      grid.append(card);
      todo.push([c, entry.cuts]);
    }
    g.append(grid);
    const drawSome = () => {
      if (!g.contains(grid)) return; // gallery re-rendered meanwhile
      const t0 = performance.now();
      while (todo.length && performance.now() - t0 < 8) {
        const [c, cuts] = todo.shift()!;
        drawThumb(c, played ? (safeCarve(cuts) ?? []) : [], puzzle.target, puzzle.material);
      }
      if (todo.length) requestAnimationFrame(drawSome);
    };
    requestAnimationFrame(drawSome);
  }

  // Community challenges: player-made puzzles to play next.
  g.append(el('h2', '', 'Community challenges'));
  g.append(el('div', 'meta', 'Shapes carved by players. Match them, or post your own.'));
  const ctaRow = el('div', 'cta-row');
  const make = el('button', 'btn primary', '+ Create a challenge');
  make.addEventListener('click', () => switchTab('create'));
  ctaRow.append(make);
  g.append(ctaRow);
  if (!b.challenges.length) {
    g.append(el('div', 'empty', 'No challenges yet. Carve the first one!'));
  } else {
    const ul = el('ul', 'challenges');
    for (const c of b.challenges) {
      const li = el('li');
      li.append(
        el('span', `swatch ${c.material}`),
        el('span', 'u', `u/${c.creator}`),
        el('span', 'n', `${c.plays} played`)
      );
      const playBtn = el('button', 'btn', 'Play');
      playBtn.setAttribute('aria-label', `Play u/${c.creator}'s challenge`);
      playBtn.addEventListener('click', () => navigateTo(c.url));
      li.append(playBtn);
      ul.append(li);
    }
    g.append(ul);
  }

  if (!ch) {
    g.append(el('h2', '', 'Hall of Sculptors'));
    g.append(el('div', 'meta', 'All-time points (sum of daily match %). Daily top 3 earn flair.'));
    if (!b.hall.length) {
      g.append(el('div', 'empty', 'The hall is empty, for now.'));
    } else {
      const ol = el('ol', 'hall');
      b.hall.forEach((h, i) => {
        const li = el('li');
        li.append(
          el('span', 'n', `${i + 1}`),
          el('span', 'u', `u/${h.username}${h.wins ? `  ·  🥇×${h.wins}` : ''}`),
          el('span', 'p', h.points.toLocaleString())
        );
        ol.append(li);
      });
      g.append(ol);
    }
  }
};

// ------------------------------------------------------------------ wiring

$('tabPlay').addEventListener('click', () => switchTab('play'));
$('tabCreate').addEventListener('click', () => switchTab('create'));
$('tabGallery').addEventListener('click', () => switchTab('gallery'));
undoBtn.addEventListener('click', undo);
resetBtn.addEventListener('click', reset);
$('flip').addEventListener('click', flip);
$('cancel').addEventListener('click', cancel);
for (const b of document.querySelectorAll<HTMLButtonElement>('#toolSeg button')) {
  b.addEventListener('click', () => setTool(b.dataset.tool as Tool));
}
confirmBtn.addEventListener('click', confirmCut);
submitBtn.addEventListener('click', () => void submit());
for (const b of document.querySelectorAll<HTMLButtonElement>('#matSeg button')) {
  b.addEventListener('click', () => {
    S.create.material = b.dataset.mat as Material;
    applyMaterial(S.create.material);
    syncCreateOpts();
    requestRender();
  });
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#twistSeg button')) {
  b.addEventListener('click', () => pickTwist(b.dataset.twist as TwistKind));
}

window.addEventListener('keydown', (e) => {
  if ($('sheetRoot').childElementCount) {
    if (e.key === 'Escape') closeSheet();
    return;
  }
  if ($('viewPlay').classList.contains('hidden') || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
  } else if (e.ctrlKey || e.metaKey) {
    return;
  } else if (e.key === 'Enter' && S.staged) {
    e.preventDefault();
    confirmCut();
  } else if (e.key === 'Escape') cancel();
  else if (e.key.toLowerCase() === 'f') flip();
  else if (e.key.toLowerCase() === 'l') setTool('line');
  else if (e.key.toLowerCase() === 'd') setTool('free');
  else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) reset();
});

let resizeQueued = false;
new ResizeObserver(() => {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    if (!$('viewPlay').classList.contains('hidden')) layout();
  });
}).observe(stage);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) requestRender();
});

// ------------------------------------------------------------------ boot

const boot = async () => {
  try {
    S.init = await fetchInit();
    if (S.init.puzzle.kind === 'challenge') S.challenge = S.init.puzzle.challenge;
    else {
      S.challenge = null;
      S.day = S.init.puzzle.day;
    }
    S.stats = S.init.stats;
  } catch (err) {
    console.warn('init failed', err);
    if (isChallengePostData() && !S.challenge?.cuts.length) {
      // Without the server we don't know this challenge's shape: don't guess.
      const l = $('loading');
      l.textContent = 'Couldn’t load this challenge. Tap to retry';
      l.style.cursor = 'pointer';
      l.addEventListener(
        'click',
        () => {
          l.textContent = 'CARVE';
          l.style.cursor = '';
          void boot();
        },
        { once: true }
      );
      return;
    }
    toast('You seem to be offline. Your carving will be saved when you submit');
  }
  $('loading').remove();
  $('app').classList.remove('hidden');
  setPuzzle('post');
  layout();
  if (S.init?.mine) showResults();
};
void boot();
