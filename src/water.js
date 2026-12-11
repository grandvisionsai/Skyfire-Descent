// Mirror harbour: planar reflection, golden glitter path, the dragon's wake, and the spray.
// Everything is a pure function of frame.t (the only cache is the reflection image, reused for
// sub-frames less than a few milliseconds apart).
import * as THREE from 'three';
import { WORLD, pathAt, sAt, timeAtS, smooth, clamp, lerp } from './choreography.js';
import { COMMON_GLSL, commonUniforms, rng } from './shared.js';

const QUAY = WORLD.quayZ;

// ---------------------------------------------------------------- procedural textures
function makeTexture(size, data, repeat = true) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Tileable ripple slopes (dh/dx in R, dh/dy in G) from a handful of integer-frequency waves. */
function rippleTexture(size = 512) {
  const r = rng(71);
  const sx = new Float32Array(size * size), sy = new Float32Array(size * size);
  const TAU = Math.PI * 2;
  for (let w = 0; w < 34; w++) {
    let kx = 0, ky = 0;
    const mag = 3 * Math.pow(14, r());
    const ang = r() * TAU;
    kx = Math.round(Math.cos(ang) * mag); ky = Math.round(Math.sin(ang) * mag);
    if (!kx && !ky) kx = 3;
    const k = Math.hypot(kx, ky), amp = Math.pow(k, -0.25), phase = r() * TAU;
    // cos(a + b) split into per-row / per-column tables
    const cx = new Float32Array(size), sxn = new Float32Array(size), cy = new Float32Array(size), syn = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      const a = TAU * kx * i / size + phase, b = TAU * ky * i / size;
      cx[i] = Math.cos(a); sxn[i] = Math.sin(a); cy[i] = Math.cos(b); syn[i] = Math.sin(b);
    }
    const dx = amp * kx / k, dy = amp * ky / k;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const c = cx[x] * cy[y] - sxn[x] * syn[y];
      sx[y * size + x] += c * dx; sy[y * size + x] += c * dy;
    }
  }
  let sum = 0;
  for (let i = 0; i < sx.length; i++) sum += sx[i] * sx[i] + sy[i] * sy[i];
  const rms = Math.sqrt(sum / (2 * sx.length));
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = clamp(128 + sx[i] / rms * 0.36 * 127, 0, 255);
    data[i * 4 + 1] = clamp(128 + sy[i] / rms * 0.36 * 127, 0, 255);
    data[i * 4 + 2] = 128; data[i * 4 + 3] = 255;
  }
  return makeTexture(size, data);
}

/** Four independent tileable fbm channels, each stretched to the full 0..1 range. */
function noiseTexture(size = 256) {
  const data = new Uint8Array(size * size * 4);
  for (let ch = 0; ch < 4; ch++) {
    const r = rng(101 + ch * 13);
    const out = new Float32Array(size * size);
    let amp = 1;
    for (const period of [8, 16, 32, 64]) {
      const lat = Float32Array.from({ length: period * period }, () => r());
      for (let y = 0; y < size; y++) {
        const fy = y / size * period, y0 = Math.floor(fy), ty = fy - y0, wy = ty * ty * (3 - 2 * ty);
        for (let x = 0; x < size; x++) {
          const fx = x / size * period, x0 = Math.floor(fx), tx = fx - x0, wx = tx * tx * (3 - 2 * tx);
          const a = lat[(y0 % period) * period + (x0 % period)], b = lat[(y0 % period) * period + ((x0 + 1) % period)];
          const c = lat[((y0 + 1) % period) * period + (x0 % period)], d = lat[((y0 + 1) % period) * period + ((x0 + 1) % period)];
          out[y * size + x] += amp * lerp(lerp(a, b, wx), lerp(c, d, wx), wy);
        }
      }
      amp *= 0.55;
    }
    let lo = 1e9, hi = -1e9;
    for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < out.length; i++) data[i * 4 + ch] = Math.round((out[i] - lo) / (hi - lo) * 255);
  }
  return makeTexture(size, data);
}

/** Soft ragged puff in R (and a finer version in G) for mist sprites. */
function puffTexture(size = 128) {
  const r = rng(5);
  const lat = Float32Array.from({ length: 32 * 32 }, () => r());
  const vn = (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
    const at = (i, j) => lat[((j & 31) * 32) + (i & 31)];
    return lerp(lerp(at(x0, y0), at(x0 + 1, y0), tx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), tx), ty);
  };
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / (size - 1) * 2 - 1, v = y / (size - 1) * 2 - 1;
    const n = vn(x / 20 + 3, y / 20 + 7) * 0.55 + vn(x / 9, y / 9) * 0.3 + vn(x / 4, y / 4) * 0.15;
    const d = Math.hypot(u, v) + (n - 0.5) * 0.75;
    const a = clamp(1 - smooth(0.15, 0.98, d), 0, 1) * (0.45 + n * 0.9) * (1 - smooth(0.8, 1.0, Math.hypot(u, v)));
    const o = (y * size + x) * 4;
    data[o] = data[o + 1] = data[o + 2] = clamp(a * 255, 0, 255); data[o + 3] = 255;
  }
  return makeTexture(size, data, false);
}

// ---------------------------------------------------------------- the flight over the water
/** First time the dragon's head satisfies pred(position). */
function findTime(pred, from, to) {
  for (let t = from; t <= to; t += 1 / 240) if (pred(pathAt(sAt(t)).p)) return t;
  return to;
}

function flightData() {
  const tTouch = findTime(p => p[1] < 6.5, 23, 29);
  const tLift = findTime(p => p[1] > 8, 31, 37);
  const s0 = sAt(tTouch - 0.6), s1 = sAt(36.4);
  const DS = 0.5, n = Math.ceil((s1 - s0) / DS) + 2;
  const rows = [];
  for (let i = 0; i < n; i++) {
    const s = s0 + i * DS, f = pathAt(s);
    const h = Math.hypot(f.t[0], f.t[2]) || 1;
    rows.push({ s, p: f.p, t: f.t, hx: f.t[0] / h, hz: f.t[2] / h, tb: timeAtS(s) + 0.12 });   // thrown up from under the body, so it never masks the head
  }
  const at = s => {
    const x = clamp((s - s0) / DS, 0, n - 1.001), i = Math.floor(x), k = x - i, a = rows[i], b = rows[i + 1];
    const mix3 = (u, v) => [lerp(u[0], v[0], k), lerp(u[1], v[1], k), lerp(u[2], v[2], k)];
    return { p: mix3(a.p, b.p), t: mix3(a.t, b.t), hx: lerp(a.hx, b.hx, k), hz: lerp(a.hz, b.hz, k), tb: lerp(a.tb, b.tb, k) };
  };
  return { tTouch, tLift, s0, s1, at, sTouch: sAt(tTouch), sLift: sAt(tLift) };
}

const strengthAt = y => 1 - smooth(5, 17, y);

/** z -> (path x, path y, time the head passes, dx/dz), valid where the flight moves monotonically in -Z. */
function wakeLUT(fd) {
  const zMax = Math.min(pathAt(fd.s0).p[2], QUAY), zMin = pathAt(sAt(36.2)).p[2];
  const N = 1024, data = new Float32Array(N * 4);
  const sLo = fd.s0 - 80, sHi = sAt(36.4);
  for (let i = 0; i < N; i++) {
    const z = zMin + (zMax - zMin) * i / (N - 1);
    let lo = sLo, hi = sHi;
    for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (pathAt(m).p[2] > z) lo = m; else hi = m; }
    const s = (lo + hi) / 2, f = pathAt(s);
    data.set([f.p[0], f.p[1], timeAtS(s), f.t[0] / (f.t[2] || -1)], i * 4);
  }
  const tex = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { tex, range: new THREE.Vector3(zMin, zMax, N) };
}

// ---------------------------------------------------------------- water surface
const WAKE_GLSL = /* glsl */`
uniform sampler2D uLut, uNoise;
uniform vec3 uLutR;     // zMin, zMax, texels
uniform vec3 uSplash, uSplashUp;   // x, z, time of touchdown / of lift-off
uniform float uTime;
// height of the disturbed surface; info = (foam amount, signed offset from the flight line, age)
float wake(vec2 xz, out vec3 info) {
  float h = 0.0, foam = 0.0, off = xz.x, age = -1.0;
  for (int j = 0; j < 2; j++) {
    vec3 sp = j == 0 ? uSplash : uSplashUp;
    float sa = uTime - sp.z;
    if (sa <= 0.0 || sa > 8.0) continue;
    float rs = length(xz - sp.xy);
    float ring = rs - 5.0 - 32.0 * sa;
    float w = 12.0 + 22.0 * sa;
    float e = exp(-ring * ring / w);
    h += 1.4 * e * cos(ring * 0.75) * exp(-sa * 0.9) * smoothstep(0.0, 0.15, sa);
    foam += (exp(-rs * rs / (90.0 + 420.0 * sa)) * exp(-sa * 0.45) + 0.55 * exp(-ring * ring / (w * 1.6)) * exp(-sa * 0.8)) * smoothstep(0.0, 0.1, sa);
  }
  float u = (xz.y - uLutR.x) / (uLutR.y - uLutR.x);
  if (u > 0.0 && u < 1.0) {
    vec4 L = textureLod(uLut, vec2((u * (uLutR.z - 1.0) + 0.5) / uLutR.z, 0.5), 0.0);
    float d = (xz.x - L.r) * inversesqrt(1.0 + L.a * L.a);
    float a = uTime - L.b;
    float ad = abs(d);
    float k = (1.0 - smoothstep(5.0, 17.0, L.g)) * smoothstep(-0.1, 0.07, a);
    off = d; age = a;
    if (k > 0.001 && ad < 130.0 + 55.0 * max(a, 0.0)) {
      float aa = max(a, 0.0);
      float arm = 3.5 + 40.0 * aa;                       // outer V
      float wa = 1.4 + 3.4 * aa;
      float x1 = (ad - arm) / wa;
      float h1 = 1.45 * exp(-x1 * x1) * exp(-aa * 0.7);
      float inner = arm - ad;
      float rip = 0.42 * sin(inner * 1.15) * smoothstep(0.0, 3.0, inner) * exp(-inner * 0.085) * exp(-aa * 0.75);
      float arm2 = 2.5 + 14.0 * aa;                      // inner V
      float x2 = (ad - arm2) / (1.3 + 2.0 * aa);
      float h2 = 0.7 * exp(-x2 * x2) * exp(-aa * 0.9);
      float tw = 4.0 + 8.0 * aa;
      float trench = -1.25 * exp(-d * d / (tw * tw)) * exp(-aa * 1.7);
      float transv = 0.34 * sin(aa * 32.0) * exp(-aa * 0.9) * (1.0 - smoothstep(arm * 0.35, arm + 0.5, ad)) * smoothstep(0.1, 0.4, aa);
      float churn = (textureLod(uNoise, xz * 0.071 + vec2(0.0, uTime * 0.55), 0.0).r - 0.45) * 1.9 * exp(-d * d / 70.0) * exp(-aa * 1.2);
      h += (h1 + h2 + rip + trench + transv + churn) * k;
      float fw = 3.4 + 9.0 * sqrt(aa);
      float core = exp(-d * d / (fw * fw)) * (1.2 * exp(-aa * 1.1) + 0.46 * exp(-aa * 0.13)) * (0.55 + 0.45 * smoothstep(0.5, 5.0, ad));
      float x3 = (ad - arm) / (wa * 1.1);
      float edge = exp(-x3 * x3) * (0.95 * exp(-aa * 0.8) + 0.22 * exp(-aa * 0.18));
      float x4 = (ad - arm2) / (1.0 + 1.5 * aa);
      float edge2 = exp(-x4 * x4) * 0.5 * exp(-aa * 0.9);
      float bow = 0.9 * exp(-d * d / 34.0) * exp(-aa * aa * 30.0);
      foam += (core + edge + edge2 + bow) * k;
    }
  }
  info = vec3(foam, off, age);
  return h;
}
`;

const WATER_VERT = /* glsl */`
${WAKE_GLSL}
uniform vec2 uCenter;
varying vec3 vWorld;
void main() {
  vec3 p = vec3(position.x + uCenter.x, 0.0, min(position.z + uCenter.y, ${QUAY.toFixed(1)}));
  vec3 info;
  float h = wake(p.xz, info);
  float dc = length(p.xz - cameraPosition.xz);
  p.y = min(h, max(cameraPosition.y - 1.2 + dc * 0.06, 0.3));   // never swallow the lens
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const WATER_FRAG = /* glsl */`
${COMMON_GLSL}
${WAKE_GLSL}
uniform sampler2D uRipple, uRefl;
uniform mat4 uReflMatrix;
uniform float uReflMix;
uniform vec2 uRightXZ, uFwdXZ;
varying vec3 vWorld;
void main() {
  vec3 P = vWorld;
  vec3 toC = cameraPosition - P;
  float dist = length(toC);
  vec3 V = toC / dist;
  vec3 info, tmpA, tmpB;
  float h0 = wake(P.xz, info);
  float e = clamp(dist * 0.004, 0.3, 7.0);
  float hx = wake(P.xz + vec2(e, 0.0), tmpA);
  float hz = wake(P.xz + vec2(0.0, e), tmpB);
  vec2 grad = vec2(hx - h0, hz - h0) / e;
  float t = uTime;

  vec2 r1 = texture(uRipple, P.xz / 23.0 + t * vec2(0.021, 0.034)).rg * 2.0 - 1.0;
  vec2 r2 = texture(uRipple, P.zx / 71.0 - t * vec2(0.009, 0.006)).gr * 2.0 - 1.0;
  vec2 r3 = texture(uRipple, P.xz / 6.9 + t * vec2(-0.12, 0.09)).rg * 2.0 - 1.0;
  float rough = clamp(info.x, 0.0, 1.0);
  float swell = 0.65 + 0.7 * texture(uNoise, P.xz / 900.0 + t * 0.004).a;   // cat's paws and glassy lanes
  vec2 rip = (r1 * 0.065 + r2 * 0.045 + r3 * 0.040) * swell * (1.0 + 2.6 * rough);
  vec3 N = normalize(vec3(-(grad.x + rip.x), 1.0, -(grad.y + rip.y)));

  // reflection
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 refl = skyColor(R);
  float sunOpen = 1.0;
  if (uReflMix > 0.001) {
    vec4 rc = uReflMatrix * vec4(P.x, 0.0, P.z, 1.0);
    vec2 uv = rc.xy / max(rc.w, 1e-4) * 0.5 + 0.5;
    float k = 1.0 / (1.0 + dist * 0.0022);
    vec2 off = vec2(dot(N.xz, uRightXZ) * 0.22, dot(N.xz, uFwdXZ) * 0.42) * k;
    vec2 st = uv + off;
    float sp = 0.0025 + 0.008 * rough;
    vec3 c = textureLod(uRefl, clamp(st, 0.001, 0.999), 0.0).rgb * 0.46
           + textureLod(uRefl, clamp(st + vec2(0.0, sp), 0.001, 0.999), 0.0).rgb * 0.27
           + textureLod(uRefl, clamp(st - vec2(0.0, sp), 0.001, 0.999), 0.0).rgb * 0.27;
    c = min(c, vec3(10.0));
    float lum = dot(c, vec3(0.3, 0.55, 0.15));
    sunOpen = mix(1.0, smoothstep(0.12, 0.9, lum), uReflMix);   // no glitter in the mirror image of a cliff
    refl = mix(refl, c, uReflMix);
  }

  // sun glitter: a long road of gold, rougher with distance
  vec3 H = normalize(V + uSunDir);
  float ndh = max(dot(N, H), 0.0), ndv = max(dot(N, V), 0.02);
  float al = mix(0.055, 0.17, smoothstep(20.0, 1600.0, dist)) + 0.10 * rough;
  float a2 = al * al, den = ndh * ndh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159 * den * den);
  float Fh = 0.025 + 0.975 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  vec3 spec = uSunColor * min(D * Fh / max(ndv * 4.0, 0.3) * 0.17, 3.2) * sunOpen;

  // body of the water and light inside the crests
  float toward = max(dot(-V, uSunDir), 0.0);
  vec3 body = vec3(0.0035, 0.027, 0.040) + vec3(0.002, 0.012, 0.012) * ndv;
  body += vec3(0.015, 0.15, 0.125) * clamp(h0 * 0.75 + 0.06, 0.0, 1.0) * (0.15 + toward * toward);
  float F = 0.05 + 0.95 * pow(1.0 - ndv, 4.2);
  vec3 col = mix(body, refl * vec3(0.93, 0.96, 1.0), F);

  // churned foam: lace stretched along the flight line
  vec2 fuv = vec2(info.y, P.z);
  float l1 = texture(uNoise, fuv * vec2(0.043, 0.0090) + vec2(0.0, t * 0.015)).r;
  float l2 = texture(uNoise, fuv * vec2(0.17, 0.047) + vec2(t * 0.045, 0.0)).g;
  float l3 = texture(uNoise, fuv * vec2(0.61, 0.23) - vec2(0.0, t * 0.1)).b;
  float lace = clamp((l1 * 0.40 + l2 * 0.36 + l3 * 0.24 - 0.5) * 2.1 + 0.5, 0.0, 1.0);
  float cover = smoothstep(0.02, 0.55, info.x * 0.52 - (1.0 - lace) * 1.15 + 0.38) * clamp(info.x * 2.0, 0.0, 1.0);
  if (cover > 0.001) {
    float ndl = max(dot(N, uSunDir), 0.0);
    vec3 fc = vec3(0.30, 0.42, 0.56) * (0.22 + 0.55 * l3)
            + uSunColor * (0.02 + 0.22 * ndl + 0.17 * pow(toward, 6.0)) * (0.25 + 1.3 * l2 * l2);
    fc += dragonLight(P, vec3(0.0, 1.0, 0.0), vec3(0.28));
    col = mix(col, fc, cover * 0.88);
    spec *= 1.0 - cover * 0.85;
  }
  col += spec + dragonLight(P, N, vec3(0.012, 0.022, 0.030));
  col = applyAtmosphere(col, P);
  gl_FragColor = vec4(col, 1.0);
}
`;

/** A rectangular grid that is 0.73 m fine around its centre and stretches to the horizon. */
function waterGrid(SEG = 384) {
  const g = u => Math.sign(u) * (140 * Math.abs(u) + 170000 * Math.pow(Math.abs(u), 9));
  const n = SEG + 1, pos = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([g(i / SEG * 2 - 1), 0, g(j / SEG * 2 - 1)], (j * n + i) * 3);
  const idx = new Uint32Array(SEG * SEG * 6);
  let o = 0;
  for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    idx.set([a, c, b, b, c, d], o); o += 6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return { geo, spacing: 280 / SEG };
}

// ---------------------------------------------------------------- curtains of spray (ribbon sheets)
const SHEET_FRAG = /* glsl */`
${COMMON_GLSL}
uniform float uTime;
uniform sampler2D uNoise;
varying vec3 vWorld;
varying vec4 vQ;      // along (m), height fraction, age, sheet height (m)
varying vec2 vK;      // strength, seed
void main() {
  float s = vQ.x, v = vQ.y, age = vQ.z, H = vQ.w;
  vec2 q = vec2(s, v * max(H, 1.0));
  vec4 n = texture(uNoise, q * vec2(0.034, 0.058) + vec2(vK.y, -age * 0.95));
  vec4 m = texture(uNoise, q * vec2(0.19, 0.085) + vec2(vK.y * 3.0, -age * 2.1));
  vec4 f = texture(uNoise, q * vec2(0.55, 0.30) + vec2(0.0, -age * 3.4));
  float dens = (1.0 - v) * 1.05 + (n.r - 0.52) * 1.7 + (m.g - 0.5) * 1.05 + (f.b - 0.5) * 0.55 - 0.12;
  float alpha = smoothstep(0.10, 0.78, dens) * smoothstep(0.0, 0.025, age) * exp(-age * 1.15) * vK.x;
  alpha *= 1.0 - smoothstep(0.9, 1.0, v);
  vec3 d = vWorld - cameraPosition;
  float dist = length(d);
  vec3 V = d / dist;
  alpha *= smoothstep(2.5, 15.0, dist) * (uTime > 34.9 ? 0.35 : 0.82);   // thinner on the pull-up
  if (alpha < 0.004) discard;
  float fwd = max(dot(V, uSunDir), 0.0);
  float thin = 1.0 - alpha * 0.7;
  float grain = 0.45 + 1.1 * m.a * f.r + 0.25 * n.b;
  vec3 col = vec3(0.09, 0.18, 0.30) * (0.7 + 0.5 * v)
           + uSunColor * vec3(1.0, 0.88, 0.66) * (0.06 + (0.27 * fwd * fwd * fwd + 0.55 * pow(fwd, 22.0)) * (0.35 + thin)) * grain;
  col += uSunColor * smoothstep(0.74, 0.92, f.a) * (0.15 + 1.1 * fwd * fwd * fwd * fwd) * thin;    // glints
  col += dragonLight(vWorld, vec3(0.0, 1.0, 0.0), vec3(0.75));
  col = applyAtmosphere(col, vWorld);
  gl_FragColor = vec4(col * alpha, alpha * 0.86);
}
`;

const SHEET_VERT = /* glsl */`
attribute vec4 aBase;   // x, z, birth time, arc length
attribute vec4 aDir;    // heading x, z, side (-1/+1), layer
attribute vec2 aV;      // height fraction, flight height
uniform float uTime;
uniform sampler2D uNoise;
varying vec3 vWorld;
varying vec4 vQ;
varying vec2 vK;
void main() {
  float s = aBase.w, side = aDir.z, layer = aDir.w, v = aV.x;
  float age = uTime - aBase.z, a = max(age, 0.0);
  vec2 tang = aDir.xy, right = vec2(-tang.y, tang.x);
  float n1 = textureLod(uNoise, vec2(s * 0.0063 + side * 0.31 + layer * 0.57, 0.37), 0.0).r;
  float n2 = textureLod(uNoise, vec2(s * 0.027 + side * 0.77, 0.11 + layer * 0.3), 0.0).g;
  float inner = 1.0 - step(0.5, layer);
  float grow = 1.0 - exp(-a * mix(11.0, 17.0, inner));
  float k = 1.0 - smoothstep(5.0, 15.0, aV.y);
  float H = mix(5.0, 7.5, inner) * (0.25 + 1.15 * n1 * n1 + 0.7 * n2) * grow * exp(-a * a * 0.9 - a * 0.45) * k;
  // keep the curtain on the lens side low so a side view still sees the dragon
  float camLat = dot(cameraPosition.xz - aBase.xy, right) * side;
  H *= mix(1.75, 0.42, smoothstep(-10.0, 12.0, camLat));   // a towering wall on the far side, low on the lens side
  float lat = mix(5.5 + 40.0 * a, 4.6 + 13.0 * a, inner) + v * v * H * 0.95 + (n2 - 0.5) * 2.5;
  float carry = 14.0 * (1.0 - exp(-a * 2.5)) * (0.3 + v);
  float wob = sin(s * 0.83 + v * 8.0 - a * 15.0 + side) * 0.55 + sin(s * 0.29 + v * 15.0 + a * 11.0) * 0.4;
  vec2 xz = aBase.xy + right * side * (lat + wob * v) + tang * carry;
  float y = H * v * (1.0 + wob * 0.09) - 0.5;
  if (age <= 0.0 || k <= 0.0) y = -4.0;
  vWorld = vec3(xz.x, y, xz.y);
  vQ = vec4(s + layer * 37.0 + side * 91.0, v, age, H);
  vK = vec2(k, 0.17 * layer + 0.43 * side);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const RIBBON_VERT = /* glsl */`
attribute vec3 aRight, aUp;
attribute vec4 aInfo;   // arc length, birth time, ribbon angle, v across the ribbon
uniform float uTime;
varying vec3 vWorld;
varying vec4 vQ;
varying vec2 vK;
void main() {
  float s = aInfo.x, v = aInfo.w;
  float age = uTime - aInfo.y, a = max(age, 0.0);
  float ang = aInfo.z + s * 0.11 + a * 5.5 + v * 0.9;
  float rad = (4.2 + 8.5 * (1.0 - exp(-a * 1.8))) * (1.0 + 0.22 * sin(s * 0.23 + aInfo.z * 3.0));
  rad += (v - 0.5) * 5.5;
  vec3 p = position + (aRight * cos(ang) + aUp * sin(ang)) * rad;
  p.y -= 3.5 * a * a;
  if (age <= 0.0) p = position - vec3(0.0, 500.0, 0.0);
  vWorld = p;
  float edge = 1.0 - abs(v * 2.0 - 1.0);
  vQ = vec4(s * 1.35 + aInfo.z * 40.0, 0.12 + (1.0 - edge) * 0.78, a * 0.45, 17.0);
  vK = vec2(1.0 * smoothstep(-0.4, 1.5, p.y) * (1.0 - smoothstep(90.0, 170.0, p.y)), aInfo.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const premultiplied = {
  transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
};

function curtains(fd, noise) {
  const DS = 1.1, ROWS = 14;
  const sA = fd.s0, sB = sAt(35.4);
  const cols = Math.ceil((sB - sA) / DS) + 1;
  const sheets = [[-1, 0], [1, 0], [-1, 1], [1, 1]];
  const per = sheets.length * (ROWS + 1);
  const pos = new Float32Array(cols * per * 3), base = new Float32Array(cols * per * 4),
    dir = new Float32Array(cols * per * 4), av = new Float32Array(cols * per * 2);
  for (let c = 0; c < cols; c++) {
    const s = sA + c * DS, f = fd.at(s);
    sheets.forEach(([side, layer], k) => {
      for (let r = 0; r <= ROWS; r++) {
        const o = c * per + k * (ROWS + 1) + r;
        base.set([f.p[0], f.p[2], f.tb, s], o * 4);
        dir.set([f.hx, f.hz, side, layer], o * 4);
        av.set([r / ROWS, f.p[1]], o * 2);
      }
    });
  }
  const perCol = sheets.length * ROWS * 6;
  const idx = new Uint32Array((cols - 1) * perCol);
  let o = 0;
  for (let c = 0; c < cols - 1; c++) for (let k = 0; k < sheets.length; k++) for (let r = 0; r < ROWS; r++) {
    const a = c * per + k * (ROWS + 1) + r, b = a + per, d = a + 1, e = b + 1;
    idx.set([a, b, d, d, b, e], o); o += 6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aBase', new THREE.BufferAttribute(base, 4));
  geo.setAttribute('aDir', new THREE.BufferAttribute(dir, 4));
  geo.setAttribute('aV', new THREE.BufferAttribute(av, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: commonUniforms({ uNoise: { value: noise } }), vertexShader: SHEET_VERT, fragmentShader: SHEET_FRAG, ...premultiplied,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return {
    mesh,
    update(headS, t) {
      const c1 = Math.min(cols - 1, Math.ceil((headS + 3 - sA) / DS));
      const c0 = Math.max(0, Math.floor((sAt(t - 2.3) - sA) / DS));
      mesh.visible = c1 > c0;
      if (mesh.visible) geo.setDrawRange(c0 * perCol, (c1 - c0) * perCol);
    },
  };
}

/** 2x2 atlas of splash plumes drawn droplet by droplet: R = water density, G = bright glints. */
function plumeAtlas(cell = 512) {
  const size = cell * 2, dens = new Float32Array(size * size), glint = new Float32Array(size * size);
  const r = rng(2024);
  const gauss = () => (r() + r() + r() - 1.5) / 1.5;
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * cell, oy = Math.floor(v / 2) * cell;
    const dot = (x, y, rad, a, buf) => {
      const x0 = Math.max(0, Math.floor(x - rad)), x1 = Math.min(cell - 1, Math.ceil(x + rad));
      const y0 = Math.max(0, Math.floor(y - rad)), y1 = Math.min(cell - 1, Math.ceil(y + rad));
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
        const d = Math.hypot(i - x, j - y) / rad;
        if (d >= 1) continue;
        const o = (oy + j) * size + ox + i;
        buf[o] += a * (1 - d * d) * (1 - d * d);
      }
    };
    // jets: ragged fingers of water, each a bundle of droplets on nearly the same ballistic arc
    for (let jet = 0; jet < 46; jet++) {
      const vx = gauss() * 0.55 + (v - 1.5) * 0.05, vy = 0.52 + 0.58 * Math.pow(r(), 0.8) * (1 - Math.abs(vx) * 0.5);
      const reach = 0.5 + r() * 0.75, x0 = 0.5 + gauss() * 0.16;
      const beads = 70 + Math.floor(r() * 90);
      for (let k = 0; k < beads; k++) {
        const t = Math.pow(r(), 0.8) * reach;
        const spread = 0.006 + 0.04 * t * t;
        const px = x0 + vx * t * 0.55 + gauss() * spread, py = 0.02 + vy * t * 1.7 - 0.82 * t * t + gauss() * spread;
        if (px < 0.03 || px > 0.97 || py < 0.01 || py > 0.97) continue;
        const rad = (1.1 + Math.pow(r(), 3) * 7.5 * (1.1 - t)) * cell / 512;
        dot(px * cell, py * cell, rad, 0.55 * (1.15 - t * 0.72), dens);
        if (r() < 0.05) dot(px * cell, py * cell, 1.6 + r() * 1.8, 1.0, glint);
      }
      // soft body along the lower part of the jet
      for (let k = 0; k < 9; k++) {
        const t = k / 9 * reach * 0.7;
        const px = x0 + vx * t * 0.55, py = 0.04 + vy * t * 1.7 - 0.82 * t * t;
        dot(px * cell, py * cell, (0.022 + 0.05 * t) * cell, 0.15, dens);
      }
    }
    for (let k = 0; k < 240; k++) dot((0.5 + gauss() * 0.33) * cell, (0.03 + r() * r() * 0.2) * cell, (0.015 + r() * 0.045) * cell, 0.11, dens);
  }
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const cx = (i % cell) / cell, cy = Math.floor(i / size) % cell / cell;
    const edge = smooth(0.0, 0.09, cx) * (1 - smooth(0.91, 1.0, cx)) * (1 - smooth(0.88, 1.0, cy)) * smooth(0.0, 0.03, cy);
    data[i * 4] = clamp((1 - Math.exp(-dens[i] * 1.7)) * edge * 255, 0, 255);
    data[i * 4 + 1] = clamp(glint[i] * edge * 255, 0, 255);
    data[i * 4 + 3] = 255;
  }
  return makeTexture(size, data, false);
}

const PLUME_VERT = /* glsl */`
${COMMON_GLSL}
uniform float uTime;
attribute vec4 aBase;   // x, z, birth time, seed
attribute vec4 aDir;    // heading x, z, side, flight height
attribute vec4 aShape;  // width, height, outward speed, forward speed
varying vec2 vUv;
varying vec3 vLit, vGlint;
varying float vAlpha;
void main() {
  float age = uTime - aBase.z, seed = aBase.w;
  float k = 1.0 - smoothstep(5.0, 15.0, aDir.w);
  if (age <= 0.0 || age > 2.2 || k <= 0.01) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
  vec2 tang = aDir.xy, right = vec2(-tang.y, tang.x) * aDir.z;
  float rise = 1.0 - exp(-age * 15.0);
  float H = aShape.y * rise * max(1.0 - age * age * 0.30, 0.0) * k * mix(1.6, 0.55, smoothstep(-8.0, 12.0, dot(cameraPosition.xz - aBase.xy, right)));
  float W = aShape.x * (0.55 + 0.45 * rise + age * 0.9);
  vec2 xz = aBase.xy + right * aShape.z * (1.0 - exp(-age * 2.0)) * 0.5 + tang * aShape.w * (1.0 - exp(-age * 2.2)) / 2.2;
  vec3 base = vec3(xz.x, -0.35, xz.y);
  vec2 toCam = normalize(cameraPosition.xz - xz);
  vec3 axis = vec3(toCam.y, 0.0, -toCam.x);
  vec3 up = normalize(vec3(right.x * 0.28, 1.0, right.y * 0.28));      // lean away from the flight line
  vec3 p = base + axis * position.x * W * 0.5 + up * (position.y * 0.5 + 0.5) * H;
  float dist = length(p - cameraPosition);
  float camLat = dot(cameraPosition.xz - xz, right);
  vAlpha = k * smoothstep(0.0, 0.03, age) * exp(-age * 0.95) * smoothstep(5.0, 17.0, length(xz - cameraPosition.xz))
         * (1.0 - 0.38 * smoothstep(2.0, 11.0, camLat) - 0.46 * smoothstep(9.0, 19.0, camLat));
  float cell = floor(fract(seed * 9.73) * 4.0);
  float flip = step(0.5, fract(seed * 3.3)) * 2.0 - 1.0;
  vUv = (vec2(position.x * flip, position.y) * 0.5 + 0.5 + vec2(mod(cell, 2.0), floor(cell * 0.5))) * 0.5;
  vec3 V = (p - cameraPosition) / max(dist, 1e-3);
  float fw = max(dot(V, uSunDir), 0.0);
  vec3 lit = vec3(0.10, 0.19, 0.31) + uSunColor * vec3(1.0, 0.85, 0.60) * (0.07 + 0.30 * fw * fw * fw + 0.55 * pow(fw, 22.0));
  lit += dragonLight(p, vec3(0.0, 1.0, 0.0), vec3(0.6));
  vLit = applyAtmosphere(lit, p);
  vGlint = uSunColor * (0.25 + 1.8 * fw * fw * fw * fw);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const PLUME_FRAG = /* glsl */`
uniform sampler2D uPlume;
varying vec2 vUv;
varying vec3 vLit, vGlint;
varying float vAlpha;
void main() {
  vec2 s = texture(uPlume, vUv).rg;
  float a = s.r * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vLit * (0.55 + 1.0 * s.r) * a + vGlint * s.g * vAlpha * 1.3, a * 0.92);
}
`;

function plumes(fd) {
  const r = rng(477), list = [];
  const R = (a, b) => a + (b - a) * r();
  const add = (s, side, lat, w, h, out, fwd) => {
    const f = fd.at(s), rx = -f.hz * side, rz = f.hx * side;
    list.push([f.p[0] + rx * lat, f.p[2] + rz * lat, f.tb + r() * 0.02, r(), f.hx, f.hz, side, f.p[1], w, h, out, fwd]);
  };
  const sEnd = sAt(fd.tLift + 0.35);
  for (const side of [-1, 1]) {
    for (let s = fd.sTouch - 6; s < sEnd; s += R(2.2, 3.6)) {
      const surge = Math.pow(0.5 + 0.5 * Math.sin(s * 0.081 + side * 1.9) * Math.sin(s * 0.029 + 1.0), 2);
      add(s, side, R(5.5, 9.5), R(5, 9), 6 + 17 * surge + R(0, 4), R(6, 18), R(10, 38));
    }
    for (let s = fd.sTouch; s < sEnd; s += R(5, 9)) add(s, side, R(11, 19), R(6, 11), R(3, 8), R(14, 34), R(8, 26));
    for (let s = fd.sTouch + (side > 0 ? 14 : 40); s < sEnd; s += 34) {       // claw strikes: tall rooster tails
      add(s, side, 7, 10, R(28, 40), 12, 30); add(s + 2.5, side, 10, 13, R(18, 27), 22, 26); add(s + 5, side, 6, 7, R(22, 32), 7, 44);
    }
  }
  // the touchdown and lift-off crowns
  for (let i = 0; i < 26; i++) add(fd.sTouch + R(-3, 14), r() < 0.5 ? -1 : 1, R(4, 13), R(7, 13), R(12, 28), R(10, 40), R(5, 45));
  for (let i = 0; i < 24; i++) add(fd.sLift + R(-10, 10), r() < 0.5 ? -1 : 1, R(3, 12), R(7, 14), R(16, 38), R(10, 34), R(5, 40));
  list.sort((a, b) => a[2] - b[2]);
  const n = list.length, buf = new Float32Array(n * 12);
  list.forEach((q, i) => buf.set(q, i * 12));
  const ib = new THREE.InstancedInterleavedBuffer(buf, 12);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  ['aBase', 'aDir', 'aShape'].forEach((name, k) => geo.setAttribute(name, new THREE.InterleavedBufferAttribute(ib, 4, k * 4)));
  geo.instanceCount = n;
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: commonUniforms({ uPlume: { value: plumeAtlas() } }), vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG, ...premultiplied,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  const t0 = list[0][2], t1 = list[n - 1][2] + 2.2;
  return { mesh, update(t) { mesh.visible = t >= t0 && t <= t1; } };
}

/** Spiral ribbons of water wrapped round the flight line where the dragon tears itself off the sea. */
function waterColumn(fd, noise) {
  const sA = sAt(fd.tLift - 0.25), sB = sAt(36.2), DS = 1.6, ACROSS = 4, RIBBONS = 5;
  const cols = Math.ceil((sB - sA) / DS) + 1;
  const pos = [], right = [], up = [], info = [], idx = [];
  for (let k = 0; k < RIBBONS; k++) {
    const start = pos.length / 3;
    for (let c = 0; c < cols; c++) {
      const s = sA + c * DS, f = pathAt(s), tb = timeAtS(s);
      for (let r = 0; r <= ACROSS; r++) {
        pos.push(...f.p); right.push(...f.r); up.push(...f.u);
        info.push(s, tb, k / RIBBONS * Math.PI * 2, r / ACROSS);
      }
    }
    for (let c = 0; c < cols - 1; c++) for (let r = 0; r < ACROSS; r++) {
      const a = start + c * (ACROSS + 1) + r, b = a + ACROSS + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aRight', new THREE.Float32BufferAttribute(right, 3));
  geo.setAttribute('aUp', new THREE.Float32BufferAttribute(up, 3));
  geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 4));
  geo.setIndex(idx);
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    uniforms: commonUniforms({ uNoise: { value: noise } }), vertexShader: RIBBON_VERT, fragmentShader: SHEET_FRAG, ...premultiplied,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  const t0 = fd.tLift - 0.4;
  return { mesh, update(t) { mesh.visible = t > t0 && t < 39.5; } };
}

// ---------------------------------------------------------------- droplets and mist (GPU ballistic particles)
const PARTICLE_VERT = /* glsl */`
${COMMON_GLSL}
uniform float uTime;
uniform vec3 uCamVel;
attribute vec4 aBirth;   // position, birth time
attribute vec4 aVel;     // velocity, life
attribute vec4 aShape;   // size, growth, seed, drag
attribute vec4 aMore;    // swirl radius, swirl speed, swirl phase, gravity
varying vec3 vColor;
varying float vAlpha, vLen;
varying vec2 vQ;
void main() {
  float age = uTime - aBirth.w, life = aVel.w;
  if (age < 0.0 || age > life) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
  float k = aShape.w, ex = exp(-k * age), f = (1.0 - ex) / k;
  vec3 p = aBirth.xyz + aVel.xyz * f;
  p.y -= aMore.w * (age - f) / k;
  vec3 vel = aVel.xyz * ex;
  vel.y -= aMore.w * f;
  if (aMore.x > 0.0) {
    float ang = aMore.z + aMore.y * age, r = aMore.x * (0.45 + age * 1.6);
    p.xz += vec2(cos(ang), sin(ang)) * r;
    vel.xz += vec2(-sin(ang), cos(ang)) * r * aMore.y;
  }
  if (p.y < -0.4) { gl_Position = vec4(3.0, 3.0, 3.0, 1.0); return; }
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float z = -mv.z;
  float size = aShape.x + aShape.y * age;
  float q = age / life;
  float alpha = smoothstep(0.0, 0.035, age) * (1.0 - smoothstep(0.55, 1.0, q));
  float fw = dot(normalize(p - cameraPosition), uSunDir);
  fw = max(fw, 0.0);
#ifdef MIST
  // the pull-up sees the whole mist bank from afar, where it stacks into a flat grey slab: thin it and feather its foot
  float up = step(34.5, uTime);
  alpha *= smoothstep(5.0, 22.0, z) * mix(1.0, 0.16, up);
  vec3 lit = vec3(0.12, 0.21, 0.35) + uSunColor * vec3(1.0, 0.84, 0.58) * (0.07 + 0.30 * fw * fw * fw + 0.50 * pow(fw, 24.0));
  lit += dragonLight(p, vec3(0.0, 1.0, 0.0), vec3(0.55));
  float rot = aShape.z * 6.2831 + age * (aShape.z - 0.5) * 2.0;
  mat2 R = mat2(cos(rot), sin(rot), -sin(rot), cos(rot));
  vec2 off = R * position.xy * size;
  mv.xy += off;
  vQ = position.xy;
  vLen = up * (p.y + (inverse(mat3(viewMatrix)) * vec3(off, 0.0)).y);
#else
  // streak along the apparent motion so fast droplets stay continuous across sub-frames
  vec3 rv = mat3(viewMatrix) * (vel - uCamVel);
  vec2 sv = rv.xy + mv.xy * (rv.z / max(z, 1.0));
  float sl = length(sv);
  vec2 dir = sl > 1e-3 ? sv / sl : vec2(0.0, 1.0);
  float minSize = z * 0.00075;
  if (size < minSize) { alpha *= pow(size / minSize, 1.3); size = minSize; }
  float len = min(sl * 0.0021, 0.35 + z * 0.010);
  mv.xy += dir * position.x * (size + len * 0.5) + vec2(-dir.y, dir.x) * position.y * size;
  vQ = position.xy;
  vLen = len * 0.5 / size;
  alpha *= smoothstep(2.5, 11.0, z) / (1.0 + vLen * 0.16);
  float glint = step(0.90, fract(aShape.z * 7.77 + age * 3.1));
  vec3 lit = vec3(0.10, 0.19, 0.32) + uSunColor * vec3(1.0, 0.85, 0.60) * (0.10 + 0.36 * fw * fw * fw + 0.7 * pow(fw, 24.0)) * (1.0 + glint * 3.2);
  lit += dragonLight(p, vec3(0.0, 1.0, 0.0), vec3(0.45));
#endif
  vColor = applyAtmosphere(lit, p);
  vAlpha = alpha;
  gl_Position = projectionMatrix * mv;
}
`;

const DROP_FRAG = /* glsl */`
varying vec3 vColor;
varying float vAlpha, vLen;
varying vec2 vQ;
void main() {
  float x = max(abs(vQ.x) * (1.0 + vLen) - vLen, 0.0);
  float a = (1.0 - smoothstep(0.25, 1.0, length(vec2(x, vQ.y)))) * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor * a, a * 0.45);
}
`;

const MIST_FRAG = /* glsl */`
uniform sampler2D uPuff;
varying vec3 vColor;
varying float vAlpha, vLen;
varying vec2 vQ;
void main() {
  float a = texture(uPuff, vQ * 0.5 + 0.5).r * vAlpha * 0.36;
  if (vLen != 0.0) a *= smoothstep(0.0, 11.0, vLen);   // MIST: vLen carries the height above the sea (0 outside the pull-up)
  if (a < 0.002) discard;
  gl_FragColor = vec4(vColor * a, a);
}
`;

/** Collects particle records, then bakes them into time-sliced instanced meshes. */
class Spray {
  constructor() { this.list = []; }
  add(t, x, y, z, vx, vy, vz, life, size, grow, seed, drag, grav, swirlR = 0, swirlW = 0, swirlP = 0) {
    this.list.push([x, y, z, t, vx, vy, vz, life, size, grow, seed, drag, swirlR, swirlW, swirlP, grav]);
  }
  build(material, renderOrder, group) {
    this.list.sort((a, b) => a[3] - b[3]);
    const quadPos = new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3);
    const chunks = [];
    for (let i = 0; i < this.list.length;) {
      let j = i, tMax = 0;
      const t0 = this.list[i][3];
      while (j < this.list.length && this.list[j][3] < t0 + 0.6) { tMax = Math.max(tMax, this.list[j][3] + this.list[j][7]); j++; }
      const n = j - i, buf = new Float32Array(n * 16);
      for (let k = 0; k < n; k++) buf.set(this.list[i + k], k * 16);
      const ib = new THREE.InstancedInterleavedBuffer(buf, 16);
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', quadPos);
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      ['aBirth', 'aVel', 'aShape', 'aMore'].forEach((name, k) => geo.setAttribute(name, new THREE.InterleavedBufferAttribute(ib, 4, k * 4)));
      geo.instanceCount = n;
      const mesh = new THREE.Mesh(geo, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = renderOrder;
      group.add(mesh);
      chunks.push({ mesh, t0, t1: tMax });
      i = j;
    }
    const count = this.list.length;
    this.list = null;
    return { count, update: t => { for (const c of chunks) c.mesh.visible = t >= c.t0 && t <= c.t1; } };
  }
}

function makeSpray(fd) {
  const r = rng(913), drops = new Spray(), mist = new Spray();
  const R = (a, b) => a + (b - a) * r();
  const TAU = Math.PI * 2;

  // the two flanks of the wake, thrown up from under the body
  const sEnd = sAt(fd.tLift + 0.5);
  for (let s = fd.s0; s < sEnd; s += 1 / 68) {
    const f = fd.at(s), k = strengthAt(f.p[1]);
    if (k <= 0.02 || r() > k) continue;
    const side = r() < 0.5 ? -1 : 1, rx = -f.hz * side, rz = f.hx * side;
    const arm = r() < 0.22;
    const lat = arm ? R(6, 9) : R(3.6, 7.5), up = Math.pow(r(), 1.7);
    const out = arm ? R(26, 46) : R(3, 17), fwd = R(12, 80);
    const clump = 0.55 + 0.45 * Math.sin(s * 0.37 + side) * Math.sin(s * 0.093);
    drops.add(f.tb + r() * 0.07, f.p[0] + rx * lat, R(0.0, 0.8), f.p[2] + rz * lat + R(-1, 1),
      rx * out + f.hx * fwd, (8 + 46 * up) * (0.6 + clump * 0.6) * (arm ? 0.6 : 1), rz * out + f.hz * fwd,
      R(0.45, 1.25), R(0.035, 0.085) * (r() < 0.03 ? 2.4 : 1), 0.0, r(), 0.9, 17);
  }
  // rooster tails: the claws slash the sea, left and right in turn
  let side = 1;
  for (let s = fd.sTouch + 12; s < fd.sLift - 4; s += 27) {
    side = -side;
    const f = fd.at(s + R(-5, 5)), rx = -f.hz * side, rz = f.hx * side;
    const lat = R(4.2, 6.5), reach = R(0.75, 1.25);
    const cx = f.p[0] + rx * lat, cz = f.p[2] + rz * lat;
    for (let i = 0; i < 520; i++) {
      const q = r(), a = r() * TAU, spread = R(0, 3.5);
      const out = 11 + Math.cos(a) * spread * 2, fwd = R(35, 95) + Math.sin(a) * spread * 2;
      drops.add(f.tb + q * 0.05, cx + f.hx * q * 5, R(0, 0.6), cz + f.hz * q * 5,
        rx * out + f.hx * fwd, (14 + 34 * Math.pow(r(), 0.8)) * reach, rz * out + f.hz * fwd,
        R(0.5, 1.35), R(0.045, 0.11), 0, r(), 0.75, 20);
    }
    for (let i = 0; i < 11; i++) {
      mist.add(f.tb + i * 0.006, cx + R(-2, 2), R(0.5, 3), cz + R(-2, 2),
        rx * R(4, 13) + f.hx * R(30, 85), R(6, 24) * reach, rz * R(4, 13) + f.hz * R(30, 85),
        R(0.7, 1.5), R(1.2, 2.2), R(3, 7), r(), 2.0, 6);
    }
  }
  // a low backlit mist rolling along behind the head
  for (let s = fd.s0; s < sEnd; s += 0.30) {
    const f = fd.at(s), k = strengthAt(f.p[1]);
    if (k <= 0.05 || r() > k) continue;
    const sd = r() < 0.5 ? -1 : 1, rx = -f.hz * sd, rz = f.hx * sd, lat = R(2.5, 13);
    mist.add(f.tb + r() * 0.08, f.p[0] + rx * lat, R(0.2, 2.2), f.p[2] + rz * lat,
      rx * R(1, 11) + f.hx * R(12, 55), R(1, 9), rz * R(1, 11) + f.hz * R(12, 55),
      R(0.9, 2.3), R(1.1, 2.4), R(2.0, 5.5), r(), 1.7, 2.2);
  }
  // touchdown: a crown of water
  {
    const f = fd.at(fd.sTouch);
    for (let i = 0; i < 7000; i++) {
      const a = r() * TAU, ring = R(2, 9), v = R(8, 30) * (r() < 0.2 ? 1.5 : 1), fwd = R(15, 70);
      drops.add(fd.tTouch + r() * 0.12, f.p[0] + Math.cos(a) * ring, R(0, 0.8), f.p[2] + Math.sin(a) * ring,
        Math.cos(a) * v + f.hx * fwd, R(8, 46) * (0.4 + r() * 0.6), Math.sin(a) * v + f.hz * fwd,
        R(0.7, 2.0), R(0.045, 0.12), 0, r(), 0.8, 19);
    }
    for (let i = 0; i < 150; i++) {
      const a = r() * TAU, v = R(6, 24);
      mist.add(fd.tTouch + r() * 0.15, f.p[0] + Math.cos(a) * 5, R(0.5, 5), f.p[2] + Math.sin(a) * 5,
        Math.cos(a) * v + f.hx * R(10, 60), R(3, 22), Math.sin(a) * v + f.hz * R(10, 60),
        R(1.0, 2.4), R(2, 4), R(4, 9), r(), 1.8, 3);
    }
  }
  // pull-up: the sea is dragged into the sky after the dragon, spinning
  const sUp0 = sAt(fd.tLift - 0.35), sUp1 = sAt(35.9);
  for (let s = sUp0; s < sUp1; s += 1 / 120) {
    const f = fd.at(s), h = smooth(6, 55, f.p[1]);
    if (r() < h * 0.8) continue;
    const a = r() * TAU, rad = R(1, 7), up = R(22, 62);
    drops.add(f.tb + r() * 0.12, f.p[0] + Math.cos(a) * rad, R(0, 2) + f.p[1] * r() * 0.35, f.p[2] + Math.sin(a) * rad,
      f.t[0] * up + Math.cos(a) * R(2, 10), Math.max(0.2, f.t[1]) * up + R(2, 18), f.t[2] * up + Math.sin(a) * R(2, 10),
      R(0.8, 2.0), R(0.045, 0.12), 0, r(), 0.9, 15, R(0.6, 2.6), R(5, 9), a);
  }
  for (let s = sUp0; s < sUp1; s += 0.22) {
    const f = fd.at(s);
    if (r() < smooth(6, 60, f.p[1])) continue;
    const a = r() * TAU, up = R(12, 40);
    mist.add(f.tb + r() * 0.15, f.p[0] + Math.cos(a) * 4, R(0.5, 5), f.p[2] + Math.sin(a) * 4,
      f.t[0] * up + Math.cos(a) * 6, R(4, 26), f.t[2] * up + Math.sin(a) * 6,
      R(1.2, 2.8), R(1.8, 3.5), R(3, 8), r(), 1.5, 3, R(0.5, 2), R(3, 6), a);
  }
  {
    const f = fd.at(fd.sLift);
    for (let i = 0; i < 5000; i++) {
      const a = r() * TAU, ring = R(2, 10), v = R(7, 28), fwd = R(15, 60);
      drops.add(fd.tLift + r() * 0.15, f.p[0] + Math.cos(a) * ring, R(0, 1), f.p[2] + Math.sin(a) * ring,
        Math.cos(a) * v + f.hx * fwd, R(12, 58) * (0.4 + r() * 0.6), Math.sin(a) * v + f.hz * fwd,
        R(0.8, 2.2), R(0.05, 0.12), 0, r(), 0.8, 18);
    }
  }
  // water streaming off the dragon as it climbs: bright needles flashing past the lens
  for (let s = sAt(fd.tLift + 0.1); s < sAt(37.1); s += 1 / 15) {
    const f = pathAt(s), tb = timeAtS(s), a = r() * TAU, rad = R(3, 9), v = R(25, 80);
    const cx = Math.cos(a), sx = Math.sin(a);
    drops.add(tb + r() * 0.1, f.p[0] + (f.r[0] * cx + f.u[0] * sx) * rad, f.p[1] + (f.r[1] * cx + f.u[1] * sx) * rad, f.p[2] + (f.r[2] * cx + f.u[2] * sx) * rad,
      f.t[0] * v, f.t[1] * v, f.t[2] * v, R(0.5, 1.2), R(0.04, 0.09), 0, r(), 1.6, 14);
  }
  return { drops, mist };
}

// ---------------------------------------------------------------- module
export async function create({ scene, camera, renderer, size }) {
  const fd = flightData();
  const noise = noiseTexture(), ripple = rippleTexture(), lut = wakeLUT(fd);

  // planar reflection
  const rw = Math.max(2, Math.round(size.w / 2)), rh = Math.max(2, Math.round(size.h / 2));
  const reflRT = new THREE.WebGLRenderTarget(rw, rh, {
    type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(rw, rh, THREE.FloatType),
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  const mirror = new THREE.PerspectiveCamera();
  const reversed = renderer.capabilities.reversedDepthBuffer;
  mirror._reversedDepth = reversed;   // keeps three from overwriting the oblique projection below

  const touch = fd.at(fd.sTouch), lift = fd.at(fd.sLift);
  const waterUniforms = commonUniforms({
    uLut: { value: lut.tex }, uLutR: { value: lut.range }, uNoise: { value: noise }, uRipple: { value: ripple },
    uSplash: { value: new THREE.Vector3(touch.p[0], touch.p[2], fd.tTouch) },
    uSplashUp: { value: new THREE.Vector3(lift.p[0], lift.p[2], fd.tLift) },
    uRefl: { value: reflRT.texture }, uReflMatrix: { value: new THREE.Matrix4() }, uReflMix: { value: 0 },
    uCenter: { value: new THREE.Vector2() }, uRightXZ: { value: new THREE.Vector2(1, 0) }, uFwdXZ: { value: new THREE.Vector2(0, -1) },
  });
  const grid = waterGrid();
  const water = new THREE.Mesh(grid.geo, new THREE.ShaderMaterial({ uniforms: waterUniforms, vertexShader: WATER_VERT, fragmentShader: WATER_FRAG }));
  water.frustumCulled = false;
  water.renderOrder = 1;

  const group = new THREE.Group();
  scene.add(group);
  group.add(water);
  const sheets = curtains(fd, noise);
  const column = waterColumn(fd, noise);
  const spouts = plumes(fd);
  group.add(sheets.mesh, column.mesh, spouts.mesh);

  const camVel = { value: new THREE.Vector3() };
  const particleMaterial = (mistLike) => new THREE.ShaderMaterial({
    uniforms: commonUniforms({ uCamVel: camVel, uPuff: { value: mistLike ? puffTexture() : null } }),
    defines: mistLike ? { MIST: '' } : {},
    vertexShader: PARTICLE_VERT, fragmentShader: mistLike ? MIST_FRAG : DROP_FRAG, ...premultiplied,
  });
  const records = makeSpray(fd);
  const mist = records.mist.build(particleMaterial(true), 6, group);
  const drops = records.drops.build(particleMaterial(false), 7, group);

  const fwd = new THREE.Vector3(), up = new THREE.Vector3(), look = new THREE.Vector3();
  const plane = new THREE.Vector4(), mT = new THREE.Matrix4();
  let lastRefl = -1e9;

  function reflectionWeight() {
    const p = camera.position;
    camera.getWorldDirection(fwd);
    const halfDiag = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.hypot(1, camera.aspect));
    if (Math.asin(clamp(fwd.y, -1, 1)) - halfDiag > 0.02) return 0;            // looking entirely above the horizon
    const deepInStreets = smooth(800, 930, p.z) * (1 - smooth(110, 190, p.y));
    return (1 - smooth(900, 1500, p.y)) * (1 - deepInStreets);
  }

  function renderReflection() {
    const p = camera.position;
    mirror.position.set(p.x, -p.y, p.z);
    camera.getWorldDirection(fwd); fwd.y = -fwd.y;
    up.set(0, 1, 0).applyQuaternion(camera.quaternion); up.y = -up.y;
    mirror.up.copy(up);
    mirror.lookAt(look.copy(mirror.position).add(fwd));
    mirror.updateMatrixWorld(true);
    mirror.projectionMatrix.copy(camera.projectionMatrix);
    const e = mirror.projectionMatrix.elements;
    if (reversed) {
      // oblique near plane on the water surface (reversed-Z, clip depth 0..1)
      plane.set(0, 1, 0, 0.12).applyMatrix4(mT.copy(mirror.matrixWorld).transpose());
      let m = -1e9;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        m = Math.max(m, plane.x * (sx + e[8]) / e[0] + plane.y * (sy + e[9]) / e[5] - plane.z);
      }
      if (m <= 1e-3) return false;
      const a = 0.99 / m;
      e[2] = -a * plane.x; e[6] = -a * plane.y; e[10] = -1 - a * plane.z; e[14] = -a * plane.w;
    }
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
    waterUniforms.uReflMatrix.value.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);
    const prev = renderer.getRenderTarget();
    group.visible = false;
    renderer.setRenderTarget(reflRT);
    renderer.clear();
    renderer.render(scene, mirror);
    renderer.setRenderTarget(prev);
    group.visible = true;
    return true;
  }

  let weight = 0;
  return {
    update(frame) {
      const t = frame.t;
      if (frame.camVel) camVel.value.set(...frame.camVel); else camVel.value.set(...frame.head.t).multiplyScalar(frame.speed);
      const step = grid.spacing;
      camera.getWorldDirection(fwd);
      waterUniforms.uCenter.value.set(
        Math.round((camera.position.x + fwd.x * 38) / step) * step,
        Math.round((camera.position.z + fwd.z * 38) / step) * step);
      const h = Math.hypot(fwd.x, fwd.z) || 1;
      waterUniforms.uFwdXZ.value.set(fwd.x / h, fwd.z / h);
      waterUniforms.uRightXZ.value.set(-fwd.z / h, fwd.x / h);
      sheets.update(frame.headS, t);
      spouts.update(t);
      column.update(t);
      mist.update(t);
      drops.update(t);
    },
    preRender(frame) {
      weight = reflectionWeight();
      // one reflection image serves sub-frames a few milliseconds apart (it is re-projected, so it stays put)
      if (weight > 0.001 && Math.abs(frame.t - lastRefl) > 0.0036) {
        if (renderReflection()) lastRefl = frame.t; else weight = 0;
      }
      waterUniforms.uReflMix.value = weight;
    },
  };
}
