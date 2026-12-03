import type { Material, Shape, Vec } from '../../shared/geometry';
import { FRAG, VERT } from './shader';

export type Fall = {
  /** the removed piece(s), in their original position */
  shape: Shape;
  dx: number;
  dy: number;
  angle: number;
  alpha: number;
  pivot: Vec;
};

export type Scene = {
  shape: Shape;
  /** part of the shape that the staged cut would remove */
  doomed: Shape | null;
  fall: Fall | null;
  material: Material;
  seed: number;
};

/** World → CSS pixel mapping for a stage of size w×h. */
export class View {
  cx = 0;
  cy = 0;
  s = 1;
  // world box that must stay visible (block + extrusion + shadow)
  static readonly WC = { x: 0.04, y: -0.1 };
  static readonly SIZE = { w: 1.34, h: 1.66 };

  fit(w: number, h: number) {
    this.s = Math.min(w / View.SIZE.w, h / View.SIZE.h) * 0.94;
    this.cx = w / 2;
    this.cy = h / 2;
  }
  toScreen(p: Vec): Vec {
    return { x: this.cx + (p.x - View.WC.x) * this.s, y: this.cy - (p.y - View.WC.y) * this.s };
  }
  toWorld(x: number, y: number): Vec {
    return { x: (x - this.cx) / this.s + View.WC.x, y: -(y - this.cy) / this.s + View.WC.y };
  }
}

const MAT_INDEX: Record<Material, number> = { marble: 0, wood: 1, ice: 2 };

/** Bounds of a shape grown by the extrusion and bevel, for the shader's early-out. */
const shapeBox = (s: Shape | null): [number, number, number, number] => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of s ?? []) {
    for (const [x, y] of p[0] ?? []) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  if (x0 > x1) return [0, 0, 0, 0];
  const m = 0.03;
  return [x0 - m, y0 - 0.055 - m, x1 + 0.075 + m, y1 + m];
};

export interface BlockRenderer {
  resize(w: number, h: number, dpr: number): void;
  draw(scene: Scene, view: View): void;
  dispose(): void;
}

/** Trace a (multi)polygon with holes as one path; fill with 'evenodd'. */
export const traceShape = (
  ctx: CanvasRenderingContext2D,
  s: Shape,
  map: (x: number, y: number) => [number, number]
) => {
  ctx.beginPath();
  for (const poly of s) {
    for (const ring of poly) {
      ring.forEach(([x, y], i) => {
        const [sx, sy] = map(x, y);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
    }
  }
};

// Mask covers the block plus a margin for bevel taps.
const RECT = { x: -0.6, y: -0.72, w: 1.2, h: 1.44 };

/** CPU-side rasteriser for the shader's shape mask (R shape, G falling, B doomed). */
class Mask {
  readonly canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d', { alpha: false })!;
  private key: unknown[] = [];
  ppw = 0;

  setResolution(ppw: number) {
    // Cap the long side so uploads stay cheap on phones.
    const p = Math.max(120, Math.min(ppw, 1100 / RECT.h));
    if (Math.abs(p - this.ppw) < 1) return;
    this.ppw = p;
    this.canvas.width = Math.round(RECT.w * p);
    this.canvas.height = Math.round(RECT.h * p);
    this.key = [];
  }

  /** Redraws only when one of the shapes changed. Returns true if it did. */
  update(shape: Shape, fall: Shape | null, doomed: Shape | null): boolean {
    const key = [shape, fall, doomed];
    if (this.key.length && key.every((k, i) => k === this.key[i])) return false;
    this.key = key;
    const { ctx, canvas } = this;
    const sx = canvas.width / RECT.w;
    const sy = canvas.height / RECT.h;
    const map = (x: number, y: number): [number, number] => [
      (x - RECT.x) * sx,
      (RECT.y + RECT.h - y) * sy,
    ];
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'lighter';
    for (const [s, color] of [
      [shape, '#f00'],
      [fall, '#0f0'],
      [doomed, '#00f'],
    ] as const) {
      if (!s || !s.length) continue;
      traceShape(ctx, s, map);
      ctx.fillStyle = color;
      ctx.fill('evenodd');
    }
    return true;
  }
}

export class GLRenderer implements BlockRenderer {
  private gl: WebGLRenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private dpr = 1;
  private tex: WebGLTexture;
  private mask = new Mask();

  static create(canvas: HTMLCanvasElement): GLRenderer | null {
    try {
      const gl = canvas.getContext('webgl', {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: 'low-power',
        depth: false,
        stencil: false,
      });
      if (!gl) return null;
      return new GLRenderer(gl);
    } catch {
      return null;
    }
  }

  private constructor(gl: WebGLRenderingContext) {
    this.gl = gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
      }
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link failed');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const name of ['u_view', 'u_wc', 'u_mask', 'u_rect', 'u_fallX', 'u_pivot', 'u_mat', 'u_seed', 'u_box', 'u_boxF']) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }
    this.tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.u.u_mask!, 0);
  }

  resize(w: number, h: number, dpr: number) {
    this.dpr = dpr;
    const c = this.gl.canvas as HTMLCanvasElement;
    c.width = Math.max(1, Math.round(w * dpr));
    c.height = Math.max(1, Math.round(h * dpr));
    this.gl.viewport(0, 0, c.width, c.height);
  }

  draw(scene: Scene, view: View) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const c = gl.canvas as HTMLCanvasElement;
    const u = this.u;
    const f = scene.fall;

    this.mask.setResolution(view.s * this.dpr);
    if (this.mask.update(scene.shape, f?.shape ?? null, scene.doomed)) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.mask.canvas);
    }

    gl.uniform3f(u.u_view!, view.cx * this.dpr, c.height - view.cy * this.dpr, view.s * this.dpr);
    gl.uniform2f(u.u_wc!, View.WC.x, View.WC.y);
    gl.uniform4f(u.u_rect!, RECT.x, RECT.y, RECT.w, RECT.h);
    gl.uniform4f(u.u_fallX!, f?.dx ?? 0, f?.dy ?? 0, f?.angle ?? 0, f ? f.alpha : 0);
    gl.uniform2f(u.u_pivot!, f?.pivot.x ?? 0, f?.pivot.y ?? 0);
    gl.uniform1f(u.u_mat!, MAT_INDEX[scene.material]);
    gl.uniform1f(u.u_seed!, (scene.seed % 1000) / 37);
    gl.uniform4f(u.u_box!, ...shapeBox(scene.shape));
    gl.uniform4f(u.u_boxF!, ...shapeBox(f?.shape ?? null));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

// ------------------------------------------------------------------ fallback

export const MAT_COLORS: Record<Material, { top: string; side: string; accent: string }> = {
  marble: { top: '#ecebe6', side: '#a9a8a3', accent: '#d9b35b' },
  wood: { top: '#b98252', side: '#6e4426', accent: '#e39a4f' },
  ice: { top: '#bfe6f7', side: '#6fa9c6', accent: '#7fd8ff' },
};

const EXT = { x: 0.075, y: -0.055 };

export class CanvasRenderer implements BlockRenderer {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  constructor(canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }
  resize(w: number, h: number, dpr: number) {
    this.dpr = dpr;
    const c = this.ctx.canvas;
    c.width = Math.max(1, Math.round(w * dpr));
    c.height = Math.max(1, Math.round(h * dpr));
  }
  private solid(s: Shape, view: View, mat: Material, doomed: Shape | null) {
    if (!s.length) return;
    const ctx = this.ctx;
    const col = MAT_COLORS[mat];
    // extrusion: stack translated copies along EXT
    for (let i = 8; i >= 1; i--) {
      const t = i / 8;
      traceShape(ctx, s, (x, y) => {
        const p = view.toScreen({ x: x + EXT.x * t, y: y + EXT.y * t });
        return [p.x, p.y];
      });
      ctx.fillStyle = col.side;
      ctx.fill('evenodd');
    }
    const map = (x: number, y: number): [number, number] => {
      const p = view.toScreen({ x, y });
      return [p.x, p.y];
    };
    traceShape(ctx, s, map);
    ctx.fillStyle = col.top;
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (doomed?.length) {
      traceShape(ctx, doomed, map);
      ctx.fillStyle = 'rgba(255,80,60,0.45)';
      ctx.fill('evenodd');
    }
  }
  draw(scene: Scene, view: View) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (scene.shape.length) {
      traceShape(ctx, scene.shape, (x, y) => {
        const p = view.toScreen({ x: x + 0.05, y: y - 0.07 });
        return [p.x, p.y];
      });
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill('evenodd');
    }
    this.solid(scene.shape, view, scene.material, scene.doomed);
    const f = scene.fall;
    if (f) {
      ctx.save();
      const piv = view.toScreen(f.pivot);
      const off = view.toScreen({ x: f.pivot.x + f.dx, y: f.pivot.y + f.dy });
      ctx.globalAlpha = f.alpha;
      ctx.translate(off.x, off.y);
      ctx.rotate(-f.angle);
      ctx.translate(-piv.x, -piv.y);
      this.solid(f.shape, view, scene.material, null);
      ctx.restore();
    }
  }
  dispose() {}
}
