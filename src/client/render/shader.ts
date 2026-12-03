// Single full-screen-quad fragment shader that ray-marches nothing: the carved
// block is a convex polygon (box ∩ ≤5 half-planes), so its signed distance is
// just a max() of plane distances. That gives us an exact bevel, a pseudo-3D
// extruded side, soft shadow and procedural materials in one cheap pass.

export const VERT = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

export const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec3 u_view;      // centre px x, centre px y, px per world unit
uniform vec2 u_wc;        // world point at centre
uniform vec4 u_planes[5]; // nx, ny, d, unused
uniform float u_n;        // active planes on main shape
uniform vec4 u_fallPlane; // keep-plane of cut that removes the falling piece; w = active
uniform float u_fallN;    // planes preceding the falling cut
uniform vec4 u_fallX;     // dx, dy, angle, alpha
uniform vec2 u_pivot;
uniform vec4 u_prev;      // preview keep-plane; w = active
uniform float u_mat;      // 0 marble, 1 wood, 2 ice
uniform float u_seed;
uniform vec2 u_sup;       // main shape support along +M / -M
uniform vec2 u_supF;      // falling piece support along +M / -M

const vec2 HB = vec2(0.5, 0.62);
const vec2 EXT = vec2(0.075, -0.055);
const vec2 M = vec2(0.59137, 0.80641); // unit normal perpendicular to EXT

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}

// Signed distance (exact inside) and outward normal of the nearest edge.
float sdf(vec2 p, float n, vec4 extra, out vec2 nrm) {
  vec2 q = abs(p) - HB;
  float d;
  if (q.x > q.y) { d = q.x; nrm = vec2(sign(p.x), 0.0); }
  else { d = q.y; nrm = vec2(0.0, sign(p.y)); }
  for (int i = 0; i < 5; i++) {
    if (float(i) >= n) break;
    vec4 pl = u_planes[i];
    float e = dot(pl.xy, p) - pl.z;
    if (e > d) { d = e; nrm = pl.xy; }
  }
  if (extra.w > 0.5) {
    float e = dot(extra.xy, p) - extra.z;
    if (e > d) { d = e; nrm = extra.xy; }
  }
  return d;
}

// One constraint of the extruded (swept) solid: n·(p - tE) <= dd for some t in [0,1].
// Updates the swept signed distance and the feasible t-interval (lo, hi).
void sweep(vec2 p, vec2 n, float dd, inout float sd, inout float lo, inout float hi, inout vec2 sn) {
  float a = dot(n, EXT);
  float b = dot(n, p) - dd;
  sd = max(sd, b - max(a, 0.0));
  if (a > 1e-5) {
    float t = b / a;
    if (t > lo) { lo = t; sn = n; }
  } else if (a < -1e-5) {
    hi = min(hi, b / a);
  } else if (b > 0.0) {
    lo = 2.0;
  }
}

// Exact Minkowski sum of the convex shape with segment [0, EXT].
// Returns signed distance; t = first slice containing p; sn = visible side normal.
float swept(vec2 p, float n, vec4 extra, vec2 sup, out float t, out vec2 sn) {
  float sd = -1e5;
  float lo = 0.0;
  float hi = 1.0;
  sn = vec2(1.0, 0.0);
  sweep(p, vec2(1.0, 0.0), HB.x, sd, lo, hi, sn);
  sweep(p, vec2(-1.0, 0.0), HB.x, sd, lo, hi, sn);
  sweep(p, vec2(0.0, 1.0), HB.y, sd, lo, hi, sn);
  sweep(p, vec2(0.0, -1.0), HB.y, sd, lo, hi, sn);
  for (int i = 0; i < 5; i++) {
    if (float(i) >= n) break;
    sweep(p, u_planes[i].xy, u_planes[i].z, sd, lo, hi, sn);
  }
  if (extra.w > 0.5) sweep(p, extra.xy, extra.z, sd, lo, hi, sn);
  sd = max(sd, dot(M, p) - sup.x);
  sd = max(sd, -dot(M, p) - sup.y);
  t = clamp(lo, 0.0, 1.0);
  return sd;
}

vec3 material(vec2 p) {
  vec2 v = p + vec2(u_seed * 0.37, u_seed * 0.71);
  if (u_mat < 0.5) {
    // Carrara-style marble: soft warm-white body, wispy grey veins, faint gold.
    vec2 w = v * 1.3 + vec2(fbm(v * 1.7), fbm(v * 1.7 + 4.1)) * 1.4;
    float n = fbm(w * 2.0);
    float vein = abs(sin((p.x * 1.2 + p.y * 2.1 + n * 5.0) * 2.4));
    float v1 = pow(1.0 - smoothstep(0.0, 0.32, vein), 3.0);
    float fine = abs(sin((-p.x * 2.4 + p.y * 0.9 + fbm(w * 3.6) * 3.4) * 5.2));
    float v2 = pow(1.0 - smoothstep(0.0, 0.12, fine), 2.0);
    vec3 base = mix(vec3(0.95, 0.94, 0.91), vec3(0.86, 0.86, 0.85), fbm(v * 5.0));
    vec3 col = mix(base, vec3(0.52, 0.55, 0.61), v1 * 0.55);
    col = mix(col, vec3(0.62, 0.64, 0.68), v2 * 0.25);
    return mix(col, vec3(0.82, 0.68, 0.44), v2 * fbm(w * 6.0) * 0.35);
  } else if (u_mat < 1.5) {
    // Flat-sawn plank: long gently-warped growth rings + fine longitudinal grain.
    float warp = fbm(v * vec2(1.1, 2.4)) * 0.9 + fbm(v * vec2(3.0, 0.8)) * 0.25;
    float r = length(vec2((p.x + 1.6) * 1.0, p.y * 0.12)) * 7.5 + warp;
    float ring = fract(r);
    float late = smoothstep(0.55, 0.85, ring) * (1.0 - smoothstep(0.9, 1.0, ring));
    float grain = fbm(v * vec2(70.0, 2.2));
    vec3 early = vec3(0.84, 0.62, 0.40);
    vec3 dark = vec3(0.56, 0.34, 0.18);
    vec3 col = mix(early, dark, late * 0.85);
    col *= 0.88 + 0.22 * grain;
    float knot = smoothstep(0.075, 0.0, length((p - vec2(0.2, 0.24)) * vec2(1.0, 0.55)) - fbm(v * 6.0) * 0.03);
    col = mix(col, vec3(0.34, 0.19, 0.09), knot * 0.85);
    return col;
  }
  float depth = fbm(v * 2.6);
  float c = abs(fbm(v * 5.5 + 3.0) - 0.5);
  float crack = 1.0 - smoothstep(0.0, 0.018, c);
  vec3 col = mix(vec3(0.50, 0.76, 0.91), vec3(0.88, 0.97, 1.0), depth);
  col += crack * 0.32;
  float h = hash(floor(p * 160.0) + u_seed);
  col += step(0.997, h) * 0.5;
  return col;
}

vec3 tint(vec3 col, vec2 p) {
  if (u_prev.w > 0.5 && dot(u_prev.xy, p) - u_prev.z > 0.0) {
    float hatch = step(0.5, fract((p.x - p.y) * 28.0));
    return mix(col, vec3(1.0, 0.32, 0.26), 0.38 + 0.16 * hatch);
  }
  return col;
}

// Returns premultiplied colour of one extruded shape at world point p.
vec4 shape(vec2 p, float n, vec4 extra, vec2 sup, float aa, bool preview) {
  vec2 nrm;
  float d = sdf(p, n, extra, nrm);
  vec4 outc = vec4(0.0);
  vec3 L = normalize(vec3(-0.45, 0.65, 0.85));

  // --- extruded side (analytic sweep: exact, no sampling)
  if (d > -aa) {
    float t;
    vec2 sn;
    float sd = swept(p, n, extra, sup, t, sn);
    float sa = 1.0 - smoothstep(-aa, aa, sd);
    if (sa > 0.0) {
      vec2 q = p - t * EXT;
      vec3 N = normalize(vec3(sn, 0.25));
      float lit = 0.38 + 0.55 * max(dot(N, L), 0.0);
      vec3 sc = material(q) * lit * (1.0 - 0.3 * t);
      if (u_mat > 1.5) sc = sc * 1.25 + vec3(0.05, 0.1, 0.14);
      if (preview) sc = tint(sc, q);
      float alpha = u_mat > 1.5 ? 0.85 : 1.0;
      outc = vec4(sc * sa * alpha, sa * alpha);
    }
  }

  // --- top face with bevel
  float ta = 1.0 - smoothstep(-aa, aa, d);
  if (ta > 0.0) {
    vec3 base = material(p);
    float bw = 0.02;
    float b = clamp(1.0 + d / bw, 0.0, 1.0);
    b = b * b;
    vec3 N = normalize(vec3(nrm * b * 1.1, 1.0));
    float diff = max(dot(N, L), 0.0);
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float specP = u_mat > 1.5 ? 60.0 : (u_mat < 0.5 ? 40.0 : 12.0);
    float specK = u_mat > 1.5 ? 0.55 : (u_mat < 0.5 ? 0.25 : 0.06);
    float spec = pow(max(dot(N, H), 0.0), specP) * specK;
    vec3 col = base * (0.42 + 0.62 * diff) + spec;
    if (u_mat > 1.5) {
      // ice: bright rim + a hint of depth toward the middle
      col += vec3(0.25, 0.35, 0.4) * smoothstep(-0.06, 0.0, d);
      col *= 0.92 + 0.08 * smoothstep(-0.35, 0.0, d);
    }
    // gentle spotlight falloff from top-left
    col *= 1.04 - 0.16 * clamp(length(p - vec2(-0.3, 0.5)) * 0.6, 0.0, 1.0);
    if (preview) col = tint(col, p);
    float alpha = u_mat > 1.5 ? 0.9 : 1.0;
    vec4 top = vec4(col * ta * alpha, ta * alpha);
    outc = top + outc * (1.0 - top.a);
  }
  return outc;
}

void main() {
  vec2 p = (gl_FragCoord.xy - u_view.xy) / u_view.z + u_wc;
  float aa = 1.0 / u_view.z;
  vec4 none = vec4(0.0);

  // soft contact shadow on the floor/wall behind the block
  vec2 sn;
  float sd = sdf(p - vec2(0.05, -0.07), u_n, none, sn);
  float sh = (1.0 - smoothstep(-0.03, 0.09, sd)) * 0.42;
  vec4 col = vec4(0.0, 0.0, 0.0, sh);

  vec4 mainC = shape(p, u_n, none, u_sup, aa, true);
  col = mainC + col * (1.0 - mainC.a);

  if (u_fallPlane.w > 0.5 && u_fallX.w > 0.0) {
    float c = cos(-u_fallX.z);
    float s = sin(-u_fallX.z);
    vec2 r = p - u_pivot - u_fallX.xy;
    vec2 fp = vec2(c * r.x - s * r.y, s * r.x + c * r.y) + u_pivot;
    vec4 inv = vec4(-u_fallPlane.xyz, 1.0);
    vec4 fc = shape(fp, u_fallN, inv, u_supF, aa, false) * u_fallX.w;
    col = fc + col * (1.0 - fc.a);
  }
  gl_FragColor = col;
}
`;
