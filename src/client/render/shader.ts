// One full-screen-quad fragment shader. The carved shape can be any outline
// (straight or freehand cuts), so it is rasterised on the CPU into a mask
// texture at roughly screen resolution:
//   R = current shape, G = falling piece (in its original place), B = doomed preview.
// The shader samples that mask for the top face, a bevel (edge taps), the
// extruded side (sweep along EXT), a soft shadow, and procedural materials.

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
uniform sampler2D u_mask;
uniform vec4 u_rect;      // mask world rect: min x, min y, width, height
uniform vec4 u_fallX;     // dx, dy, angle, alpha (alpha 0 = no falling piece)
uniform vec2 u_pivot;
uniform float u_mat;      // 0 marble, 1 wood, 2 ice
uniform float u_seed;
uniform vec4 u_box;       // bounds of the shape incl. extrusion: min x, min y, max x, max y
uniform vec4 u_boxF;      // same for the falling piece (in its own frame)

const vec2 EXT = vec2(0.075, -0.055);
const vec3 R = vec3(1.0, 0.0, 0.0);
const vec3 G = vec3(0.0, 1.0, 0.0);

vec3 S(vec2 p) {
  vec2 uv = (p - u_rect.xy) / u_rect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);
  return texture2D(u_mask, uv).rgb;
}
float M(vec2 p, vec3 c) { return dot(S(p), c); }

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
  if (S(p).b > 0.5) {
    float hatch = step(0.5, fract((p.x - p.y) * 28.0));
    return mix(col, vec3(1.0, 0.32, 0.26), 0.38 + 0.16 * hatch);
  }
  return col;
}

// Premultiplied colour of one extruded shape (mask channel c) at world point p.
vec4 shape(vec2 p, vec3 c, bool preview) {
  float m = M(p, c);
  vec4 outc = vec4(0.0);
  vec3 L = normalize(vec3(-0.45, 0.65, 0.85));

  // --- extruded side: sweep the mask back along EXT
  if (m < 0.999) {
    float best = 0.0;
    float tHit = -1.0;
    for (int i = 1; i <= 20; i++) {
      float t = float(i) / 20.0;
      float mt = M(p - t * EXT, c);
      best = max(best, mt);
      if (mt > 0.5 && tHit < 0.0) tHit = t;
    }
    if (best > 0.003) {
      float t = tHit < 0.0 ? 1.0 : tHit;
      // refine the first slice that reaches p, so shading is continuous
      if (tHit > 0.0) {
        float lo = t - 0.05;
        float hi = t;
        for (int k = 0; k < 4; k++) {
          float mid = 0.5 * (lo + hi);
          if (M(p - mid * EXT, c) > 0.5) hi = mid; else lo = mid;
        }
        t = hi;
      }
      vec2 q = p - t * EXT;
      float h = 0.012;
      vec2 g = vec2(M(q + vec2(h, 0.0), c) - M(q - vec2(h, 0.0), c),
                    M(q + vec2(0.0, h), c) - M(q - vec2(0.0, h), c));
      vec2 sn = length(g) > 1e-3 ? -normalize(g) : normalize(EXT);
      vec3 N = normalize(vec3(sn, 0.25));
      float lit = 0.38 + 0.55 * max(dot(N, L), 0.0);
      vec3 sc = material(q) * lit * (1.0 - 0.3 * t);
      if (u_mat > 1.5) sc = sc * 1.25 + vec3(0.05, 0.1, 0.14);
      if (preview) sc = tint(sc, q);
      float alpha = (u_mat > 1.5 ? 0.85 : 1.0) * best;
      outc = vec4(sc * alpha, alpha);
    }
  }

  // --- top face with a bevel estimated from edge taps
  if (m > 0.001) {
    float bw = 0.02;
    float acc = 0.0;
    vec2 gs = vec2(0.0);
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.7853982;
      vec2 d = vec2(cos(a), sin(a));
      float mk = M(p + d * bw, c);
      acc += mk;
      gs += d * (1.0 - mk);
    }
    float b = clamp((1.0 - acc / 8.0) * 2.2, 0.0, 1.0);
    vec2 nrm = length(gs) > 1e-3 ? normalize(gs) : vec2(0.0);
    vec3 base = material(p);
    vec3 N = normalize(vec3(nrm * b * 1.1, 1.0));
    float diff = max(dot(N, L), 0.0);
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float specP = u_mat > 1.5 ? 60.0 : (u_mat < 0.5 ? 40.0 : 12.0);
    float specK = u_mat > 1.5 ? 0.55 : (u_mat < 0.5 ? 0.25 : 0.06);
    float spec = pow(max(dot(N, H), 0.0), specP) * specK;
    vec3 col = base * (0.42 + 0.62 * diff) + spec;
    if (u_mat > 1.5) {
      // ice: bright rim + a hint of depth toward the middle
      col += vec3(0.25, 0.35, 0.4) * b;
      col *= 0.92 + 0.08 * b;
    }
    col *= 1.04 - 0.16 * clamp(length(p - vec2(-0.3, 0.5)) * 0.6, 0.0, 1.0);
    if (preview) col = tint(col, p);
    float alpha = (u_mat > 1.5 ? 0.9 : 1.0) * m;
    vec4 top = vec4(col * alpha, alpha);
    outc = top + outc * (1.0 - top.a);
  }
  return outc;
}

void main() {
  vec2 p = (gl_FragCoord.xy - u_view.xy) / u_view.z + u_wc;

  // soft contact shadow
  vec2 so = p - vec2(0.05, -0.07);
  float sh = (M(so, R) * 0.4 + M(so + vec2(0.03, 0.0), R) * 0.15 + M(so - vec2(0.03, 0.0), R) * 0.15
            + M(so + vec2(0.0, 0.03), R) * 0.15 + M(so - vec2(0.0, 0.03), R) * 0.15) * 0.42;
  vec4 col = vec4(0.0, 0.0, 0.0, sh);

  // skip pixels outside the shape's bounds (cheap and exact)
  if (p.x > u_box.x && p.y > u_box.y && p.x < u_box.z && p.y < u_box.w) {
    vec4 mainC = shape(p, R, true);
    col = mainC + col * (1.0 - mainC.a);
  }

  if (u_fallX.w > 0.0) {
    float c = cos(-u_fallX.z);
    float s = sin(-u_fallX.z);
    vec2 r = p - u_pivot - u_fallX.xy;
    vec2 fp = vec2(c * r.x - s * r.y, s * r.x + c * r.y) + u_pivot;
    if (fp.x > u_boxF.x && fp.y > u_boxF.y && fp.x < u_boxF.z && fp.y < u_boxF.w) {
      vec4 fc = shape(fp, G, false) * u_fallX.w;
      col = fc + col * (1.0 - fc.a);
    }
  }
  gl_FragColor = col;
}
`;
