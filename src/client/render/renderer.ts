import {
  carve,
  clip,
  flipPlane,
  type Material,
  type Plane,
  type Poly,
  type Vec,
} from '../../shared/geometry';
import { FRAG, VERT } from './shader';

export type Fall = {
  plane: Plane; // keep-plane of the cut
  before: number; // number of planes before this cut
  dx: number;
  dy: number;
  angle: number;
  alpha: number;
  pivot: Vec;
};

export type Scene = {
  planes: Plane[];
  preview: Plane | null;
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

// Unit normal perpendicular to the extrusion vector (must match shader M).
const M = { x: 0.59137, y: 0.80641 };
const support = (poly: Poly): [number, number] => {
  if (!poly.length) return [-10, -10];
  let a = -Infinity;
  let b = -Infinity;
  for (const v of poly) {
    const d = M.x * v.x + M.y * v.y;
    a = Math.max(a, d);
    b = Math.max(b, -d);
  }
  return [a, b];
};

const MAT_INDEX: Record<Material, number> = { marble: 0, wood: 1, ice: 2 };

export interface BlockRenderer {
  resize(w: number, h: number, dpr: number): void;
  draw(scene: Scene, view: View): void;
  dispose(): void;
}

export class GLRenderer implements BlockRenderer {
  private gl: WebGLRenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private dpr = 1;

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
        const log = gl.getShaderInfoLog(sh);
        throw new Error(`shader: ${log}`);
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
    for (const name of [
      'u_view',
      'u_wc',
      'u_planes',
      'u_n',
      'u_fallPlane',
      'u_fallN',
      'u_fallX',
      'u_pivot',
      'u_prev',
      'u_mat',
      'u_seed',
      'u_sup',
      'u_supF',
    ]) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }
  }

  get lost() {
    return this.gl.isContextLost();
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
    gl.uniform3f(u.u_view!, view.cx * this.dpr, c.height - view.cy * this.dpr, view.s * this.dpr);
    gl.uniform2f(u.u_wc!, View.WC.x, View.WC.y);
    const arr = new Float32Array(20);
    scene.planes.slice(0, 5).forEach((p, i) => arr.set([p.nx, p.ny, p.d, 0], i * 4));
    gl.uniform4fv(u.u_planes!, arr);
    gl.uniform1f(u.u_n!, Math.min(5, scene.planes.length));
    const pv = scene.preview;
    gl.uniform4f(u.u_prev!, pv?.nx ?? 0, pv?.ny ?? 0, pv?.d ?? 0, pv ? 1 : 0);
    const f = scene.fall;
    gl.uniform4f(u.u_fallPlane!, f?.plane.nx ?? 0, f?.plane.ny ?? 0, f?.plane.d ?? 0, f ? 1 : 0);
    gl.uniform1f(u.u_fallN!, f?.before ?? 0);
    gl.uniform4f(u.u_fallX!, f?.dx ?? 0, f?.dy ?? 0, f?.angle ?? 0, f?.alpha ?? 0);
    gl.uniform2f(u.u_pivot!, f?.pivot.x ?? 0, f?.pivot.y ?? 0);
    gl.uniform1f(u.u_mat!, MAT_INDEX[scene.material]);
    gl.uniform1f(u.u_seed!, (scene.seed % 1000) / 37);
    const sm = support(carve(scene.planes.slice(0, 5)));
    gl.uniform2f(u.u_sup!, sm[0], sm[1]);
    const sf = f
      ? support(clip(carve(scene.planes.slice(0, f.before)), flipPlane(f.plane)))
      : [0, 0];
    gl.uniform2f(u.u_supF!, sf[0]!, sf[1]!);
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

const hull = (pts: Vec[]): Vec[] => {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o: Vec, a: Vec, b: Vec) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0)
      lower.pop();
    lower.push(q);
  }
  const upper: Vec[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0)
      upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
};

export const extruded = (poly: Poly): Poly =>
  hull([...poly, ...poly.map((v) => ({ x: v.x + EXT.x, y: v.y + EXT.y }))]);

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
  private path(poly: Poly, view: View, off: Vec = { x: 0, y: 0 }) {
    const ctx = this.ctx;
    ctx.beginPath();
    poly.forEach((v, i) => {
      const s = view.toScreen({ x: v.x + off.x, y: v.y + off.y });
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
  }
  private drawPoly(poly: Poly, view: View, mat: Material, preview: Plane | null, alpha = 1) {
    if (poly.length < 3) return;
    const ctx = this.ctx;
    const col = MAT_COLORS[mat];
    ctx.globalAlpha = alpha;
    this.path(extruded(poly), view);
    ctx.fillStyle = col.side;
    ctx.fill();
    this.path(poly, view);
    ctx.fillStyle = col.top;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (preview) {
      const doomed = clip(poly, flipPlane(preview));
      if (doomed.length) {
        this.path(extruded(doomed), view);
        ctx.fillStyle = 'rgba(255,80,60,0.45)';
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
  draw(scene: Scene, view: View) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const poly = carve(scene.planes);
    if (poly.length) {
      this.path(poly, view, { x: 0.05, y: -0.07 });
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fill();
    }
    this.drawPoly(poly, view, scene.material, scene.preview);
    const f = scene.fall;
    if (f) {
      const piece = clip(carve(scene.planes.slice(0, f.before)), flipPlane(f.plane));
      const moved = piece.map((v) => {
        const rx = v.x - f.pivot.x;
        const ry = v.y - f.pivot.y;
        const c = Math.cos(f.angle);
        const s = Math.sin(f.angle);
        return { x: c * rx - s * ry + f.pivot.x + f.dx, y: s * rx + c * ry + f.pivot.y + f.dy };
      });
      this.drawPoly(moved, view, scene.material, null, f.alpha);
    }
  }
  dispose() {}
}
