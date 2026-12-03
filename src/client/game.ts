import './styles.css';
import { navigateTo, showLoginPrompt } from '@devvit/web/client';
import { initialDay, postChallenge } from './postDay';
import type { BoardResponse, Challenge, InitResponse, Stats } from '../shared/api';
import {
  CHALLENGE_MIN_CUTS,
  MAX_CUTS,
  NO_TWIST,
  area,
  carve,
  centroid,
  challengeProblem,
  clip,
  dayNumber,
  flipPlane,
  hashString,
  planeFromLine,
  practicePuzzle,
  puzzleForDay,
  randomRotation,
  scorePercent,
  twistLabel,
  type Material,
  type Plane,
  type Poly,
  type Twist,
  type Vec,
} from '../shared/geometry';
import { fetchBoard, fetchInit, postChallenge as publishChallengeReq, postSubmit } from './net';
import {
  CanvasRenderer,
  GLRenderer,
  MAT_COLORS,
  View,
  type BlockRenderer,
  type Fall,
} from './render/renderer';
import { drawThumb, drawWall } from './render/silhouette';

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
type Staged = { a: Vec; b: Vec; userFlip: boolean };
type Drag =
  | { kind: 'press'; id: number; sx: number; sy: number; start: Vec }
  | { kind: 'draw'; id: number; start: Vec }
  | { kind: 'handle'; id: number; which: 'a' | 'b'; off: Vec };
type Chip = { x: number; y: number; vx: number; vy: number; r: number; life: number };

const S = {
  mode: 'post' as Mode,
  /** What this post is: a daily block or a player's challenge. */
  day: initialDay(),
  challenge: postChallenge() as Challenge | null,
  material: 'marble' as Material,
  seed: 0,
  target: [] as Poly,
  twist: NO_TWIST as Twist,
  ghost: true,
  planes: [] as Plane[],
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

const isChallengePost = () => !!S.challenge;
const isOwnChallenge = () =>
  !!S.challenge && !!S.init?.username && S.init.username === S.challenge.creator;

/** The target of this post's puzzle (independent of practice/create mode). */
const postPuzzle = () => {
  if (S.challenge) {
    return {
      target: carve(S.challenge.planes),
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

const currentPoly = () => carve(S.planes);

/** The keep-plane for the staged line (auto keeps the bigger piece). */
const stagedPlane = (): { plane: Plane; valid: boolean } | null => {
  if (!S.staged) return null;
  const pl = planeFromLine(S.staged.a, S.staged.b);
  if (!pl) return null;
  const poly = currentPoly();
  const keepA = area(clip(poly, pl));
  const keepB = area(clip(poly, flipPlane(pl)));
  let plane = keepA >= keepB ? pl : flipPlane(pl);
  if (S.staged.userFlip) plane = flipPlane(plane);
  const valid = keepA > 1e-4 && keepB > 1e-4;
  return { plane, valid };
};

const render = () => {
  const sp = stagedPlane();
  renderer.draw(
    {
      planes: S.planes,
      preview: sp?.valid ? sp.plane : null,
      fall: S.fall,
      material: S.material,
      seed: S.seed,
    },
    view
  );
  drawOverlay(sp);
};

const drawOverlay = (sp: ReturnType<typeof stagedPlane>) => {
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

  if (!S.staged) return;
  const A = view.toScreen(S.staged.a);
  const B = view.toScreen(S.staged.b);
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const far = Math.hypot(size.w, size.h);
  const valid = sp?.valid ?? false;
  const lineCol = valid ? 'rgba(255,255,255,0.95)' : 'rgba(255,120,100,0.95)';

  // infinite guide
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = valid ? 'rgba(255,255,255,0.45)' : 'rgba(255,120,100,0.6)';
  ctx.beginPath();
  ctx.moveTo(A.x - ux * far, A.y - uy * far);
  ctx.lineTo(A.x + ux * far, A.y + uy * far);
  ctx.stroke();
  ctx.restore();

  // solid blade where it crosses the block
  const poly = currentPoly();
  if (poly.length) {
    ctx.save();
    ctx.beginPath();
    poly.forEach((v, i) => {
      const s = view.toScreen(v);
      if (i) ctx.lineTo(s.x, s.y);
      else ctx.moveTo(s.x, s.y);
    });
    ctx.closePath();
    ctx.clip();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = lineCol;
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.moveTo(A.x - ux * far, A.y - uy * far);
    ctx.lineTo(A.x + ux * far, A.y + uy * far);
    ctx.stroke();
    ctx.restore();
  }

  // handles
  if (S.drag?.kind !== 'draw') {
    for (const H of [A, B]) {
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
    drawWall(wallCanvas, { target: currentPoly(), twist: S.twist, ghostBlock: true });
    return;
  }
  drawWall(wallCanvas, {
    target: S.target,
    twist: S.twist,
    ghostBlock: S.ghost,
    compare: S.locked,
    carved: S.locked ? currentPoly() : null,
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

const updateHud = () => {
  const used = S.planes.length;
  const left = MAX_CUTS - used;
  const pips = $('pips');
  pips.replaceChildren();
  for (let i = 0; i < MAX_CUTS; i++) pips.append(el('span', `pip${i < used ? ' used' : ''}`));
  pips.append(el('span', 'label', `${left} cut${left === 1 ? '' : 's'} left`));

  const staged = !!S.staged;
  const sp = stagedPlane();
  stagedBar.classList.toggle('hidden', !staged);
  $('tools').classList.toggle('hidden', staged);
  submitBtn.classList.toggle('hidden', staged);
  confirmBtn.disabled = !sp?.valid;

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
    submitBtn.disabled = used === 0 || S.animating;
    submitBtn.textContent = armed
      ? `Submit with ${left} unused?`
      : S.mode === 'practice'
        ? 'Score it'
        : 'Submit carving';
  }

  let h = '';
  if (S.locked) h = '';
  else if (staged && sp && !sp.valid) h = 'That line misses the block';
  else if (staged) h = 'Tap a piece to choose what falls';
  else if (left === 0) h = S.mode === 'create' ? 'Done? Post it!' : 'Out of cuts. Submit, or undo to rethink';
  else if (used === 0)
    h = S.mode === 'create' ? 'Carve any shape. Others will try to match it' : 'Drag across the block to cut';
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
            ? `SUBMITTED · ${S.init?.mine?.score ?? ''}%`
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
      S.planes = [...S.challenge!.planes];
      S.locked = true;
    } else {
      S.planes = mine ? [...mine.planes] : [];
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
    S.planes = [];
    S.locked = false;
    $('dayLabel').textContent = 'Practice';
  } else {
    applyMaterial(S.create.material);
    S.seed = Math.floor(Math.random() * 1e6);
    S.target = [];
    S.twist = createTwist();
    S.ghost = true;
    S.planes = [];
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

const snapAngle = (a: Vec, b: Vec): Vec => {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const step = Math.PI / 12;
  const s = Math.round(ang / step) * step;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: a.x + Math.cos(s) * len, y: a.y + Math.sin(s) * len };
};

stage.addEventListener('pointerdown', (e) => {
  if (S.locked || S.animating || S.drag) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (S.planes.length >= MAX_CUTS) {
    flashHint(S.mode === 'create' ? 'That’s 5 cuts. Post it, or undo' : 'Out of cuts. Submit, or undo to rethink');
    return;
  }
  stage.setPointerCapture(e.pointerId);
  const p = local(e);
  const w = view.toWorld(p.x, p.y);
  if (S.staged) {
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
  const w = view.toWorld(p.x, p.y);
  if (d.kind === 'press') {
    if (Math.hypot(p.x - d.sx, p.y - d.sy) < 8) return;
    S.drag = { kind: 'draw', id: d.id, start: d.start };
    S.staged = { a: d.start, b: w, userFlip: false };
  } else if (d.kind === 'draw' && S.staged) {
    S.staged.b = e.shiftKey ? snapAngle(S.staged.a, w) : w;
  } else if (d.kind === 'handle' && S.staged) {
    const np = { x: w.x + d.off.x, y: w.y + d.off.y };
    const other = d.which === 'a' ? S.staged.b : S.staged.a;
    S.staged[d.which] = e.shiftKey ? snapAngle(other, np) : np;
  }
  updateHud();
  requestRender();
});

const endDrag = (e: PointerEvent) => {
  const d = S.drag;
  if (!d || d.id !== e.pointerId) return;
  S.drag = null;
  if (d.kind === 'press' && S.staged) {
    // Tap: choose which side falls (the tapped piece is removed).
    const sp = stagedPlane();
    if (sp?.valid) {
      const side = sp.plane.nx * d.start.x + sp.plane.ny * d.start.y - sp.plane.d;
      if (side <= 0) S.staged.userFlip = !S.staged.userFlip;
      buzz(8);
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
  const sp = stagedPlane();
  if (!sp?.valid || S.animating || S.locked) return;
  const before = currentPoly();
  const removed = clip(before, flipPlane(sp.plane));
  const kept = clip(before, sp.plane);
  S.planes.push(sp.plane);
  S.staged = null;
  buzz(18);

  // chips along the cut edge
  const edge = kept.filter(
    (v) => Math.abs(sp.plane.nx * v.x + sp.plane.ny * v.y - sp.plane.d) < 1e-6
  );
  const [e0, e1] =
    edge.length >= 2
      ? [edge[0]!, edge[edge.length - 1]!]
      : [centroid(removed), centroid(removed)];
  if (!reducedMotion) {
    for (let i = 0; i < 26; i++) {
      const t = Math.random();
      S.chips.push({
        x: e0.x + (e1.x - e0.x) * t,
        y: e0.y + (e1.y - e0.y) * t,
        vx: sp.plane.nx * (0.2 + Math.random() * 0.6) + (Math.random() - 0.5) * 0.4,
        vy: sp.plane.ny * (0.2 + Math.random() * 0.6) + Math.random() * 0.5,
        r: 1.5 + Math.random() * 3,
        life: 1,
      });
    }
  }

  if (reducedMotion) {
    finishCut();
    return;
  }
  const pivot = centroid(removed);
  const dir = Math.sign(sp.plane.nx) || 1;
  const fall: Fall = {
    plane: sp.plane,
    before: S.planes.length - 1,
    dx: 0,
    dy: 0,
    angle: 0,
    alpha: 1,
    pivot,
  };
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
    fall.dx = sp.plane.nx * 0.22 * t;
    fall.dy = sp.plane.ny * 0.22 * t - 1.3 * t * t;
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
  } else if (S.planes.length) {
    S.planes.pop();
    if (S.mode === 'create') drawTargetWall();
  }
  updateHud();
  requestRender();
};

const reset = () => {
  if (S.locked || S.animating) return;
  S.planes = [];
  S.staged = null;
  if (S.mode === 'create') drawTargetWall();
  updateHud();
  requestRender();
};

const flip = () => {
  if (!S.staged) return;
  S.staged.userFlip = !S.staged.userFlip;
  updateHud();
  requestRender();
};

const cancel = () => {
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
  if (!S.planes.length || S.animating) return;
  if (MAX_CUTS - S.planes.length > 0 && !armed()) return;
  S.armedSubmit = 0;
  S.staged = null;
  const score = scorePercent(currentPoly(), S.target);

  if (S.mode === 'practice') {
    S.locked = true;
    drawTargetWall();
    updateHud();
    requestRender();
    showResults({ score });
    return;
  }

  if (!S.init?.username) {
    S.locked = true;
    drawTargetWall();
    updateHud();
    showResults({ score, guest: true });
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = 'Submitting…';
  try {
    const res = await postSubmit(S.planes);
    S.stats = res.stats;
    S.init = {
      ...S.init,
      participants: res.participants,
      mine: {
        username: S.init.username,
        score: res.score,
        planes: [...S.planes],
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
    toast(err instanceof Error ? err.message : 'Could not submit');
    updateHud();
  }
};

// ------------------------------------------------------------------ create & publish

const publish = async () => {
  if (S.publishing || S.animating) return;
  const problem = challengeProblem(S.planes);
  if (problem) {
    flashHint(problem);
    return;
  }
  if (!S.init?.username) {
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
      planes: S.planes,
      material: S.material,
      rot: tw.rot,
      mirror: tw.mirror,
    });
    S.board = null;
    showPublished(res.url);
  } catch (err) {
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
  const poly = currentPoly();
  requestAnimationFrame(() => drawWall(c, { target: poly, twist: S.twist, ghostBlock: true }));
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
    rankText = `Rank #${mine.rank} of ${S.init?.participants ?? 1}${isChallengePost() ? ' solvers' : ''} · ${S.planes.length}/${MAX_CUTS} cuts`;
  txt.append(el('div', 'rankline', rankText));
  top.append(wall, txt);
  sheet.append(top);

  const legend = el('div', 'legend');
  const item = (color: string, label: string) => {
    const s = el('span');
    const i = el('i');
    i.style.background = color;
    s.append(i, label);
    return s;
  };
  legend.append(
    item('rgba(70,200,160,0.92)', 'Match'),
    item('rgba(240,90,70,0.75)', 'Extra material'),
    item('rgba(28,24,22,0.86)', 'Missed shadow')
  );
  sheet.append(legend);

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

  const carved = currentPoly();
  requestAnimationFrame(() =>
    drawWall(c, { target: S.target, twist: S.twist, carved, compare: true })
  );
  (row.querySelector('.btn') as HTMLButtonElement | null)?.focus({ preventScroll: true });
};

const share = async (score: number) => {
  const filled = Math.round(score / 10);
  const bar = '🟩'.repeat(filled) + '⬜'.repeat(10 - filled);
  const head = S.challenge
    ? `CARVE challenge by u/${S.challenge.creator}`
    : `CARVE #${dayNumber(S.day)} · ${cap(S.material)}`;
  const text = `${head} · ${twistLabel(S.twist)}\n🗿 ${score}% match · ${S.planes.length}/${MAX_CUTS} cuts\n${bar}`;
  try {
    await navigator.clipboard.writeText(text);
    toast('Result copied. Paste it in the comments!');
  } catch {
    toast('Copy not available here');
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
  if (!S.board || Date.now() - S.board.at > 30_000) {
    if (!S.board) g.replaceChildren(el('div', 'empty', 'Loading the gallery…'));
    try {
      S.board = { at: Date.now(), data: await fetchBoard() };
    } catch {
      g.replaceChildren(el('div', 'empty', 'Could not load the gallery. Try again in a moment.'));
      return;
    }
  }
  renderGallery(S.board.data);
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
      `${ch ? 'Community challenge' : `Carve #${dayNumber(S.day)}`} · ${cap(puzzle.material)} · ${who}${played ? '' : ' · submit yours to reveal their carvings'}`
    )
  );
  if (!b.top.length) {
    g.append(el('div', 'empty', ch ? 'Nobody has matched it yet. Be the first!' : 'No carvings yet. Be the first sculptor today!'));
  } else {
    const grid = el('div', 'grid');
    const todo: [HTMLCanvasElement, Poly][] = [];
    for (const entry of b.top) {
      const card = el('div', `card${entry.username === S.init?.username ? ' me' : ''}`);
      const c = el('canvas');
      c.setAttribute('aria-label', `${entry.username}'s carving, ${entry.score}%`);
      card.append(c);
      card.append(el('span', `rank${entry.rank <= 3 ? ` r${entry.rank}` : ''}`, String(entry.rank)));
      const capEl = el('div', 'cap');
      capEl.append(el('span', 'who', `u/${entry.username}`), el('span', 'pct', `${entry.score}%`));
      card.append(capEl);
      grid.append(card);
      todo.push([c, played ? carve(entry.planes) : []]);
    }
    g.append(grid);
    requestAnimationFrame(() => {
      for (const [c, poly] of todo) drawThumb(c, poly, puzzle.target, puzzle.material);
    });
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
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
  } else if (e.key === 'Enter' && S.staged) {
    e.preventDefault();
    confirmCut();
  } else if (e.key === 'Escape') cancel();
  else if (e.key.toLowerCase() === 'f') flip();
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
    console.warn('init failed; playing offline', err);
  }
  $('loading').remove();
  $('app').classList.remove('hidden');
  setPuzzle('post');
  layout();
  if (S.init?.mine) showResults();
};
void boot();
