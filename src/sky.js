// Sky: a camera-relative dome (golden-hour gradient, HDR sun, painted cirrus / altocumulus / horizon
// cumulus) and a raymarched volumetric cloud sea composited over the scene with true depth occlusion.
// All noise is baked on the GPU at start-up. Everything is a pure function of time.
import * as THREE from 'three';
import { WORLD } from './choreography.js';
import { COMMON_GLSL, commonUniforms } from './shared.js';
import { fullscreen, VIEW_GLSL, viewUniforms } from './pipeline.js';

// The hole the great roar blows in the cloud sea (director's cut only: effects.js drives it from fxcues.js).
// uBlast = anchor.xyz + radius; uBlastK = 0 leaves the sky exactly as it was.
export const blast = {
  uBlast: { value: new THREE.Vector4() }, uBlastAxis: { value: new THREE.Vector3(0, 1, 0) },
  uBlastK: { value: 0 }, uBlastGlow: { value: new THREE.Vector3() },
};

// ---------------------------------------------------------------- noise baking (tileable, on the GPU)
const BAKE_COMMON = /* glsl */`
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 h33(vec3 c, float seed) { return vec3(pcg(uvec3(ivec3(c) + 1000 + int(seed) * 71)) >> 8u) / 16777215.0; }
float worley(vec3 uv, float f, float seed) {
  vec3 p = uv * f, i = floor(p), fr = p - i;
  float m = 1.5;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(x, y, z);
    vec3 d = o + h33(mod(i + o, f), seed) - fr;
    m = min(m, dot(d, d));
  }
  return clamp(1.0 - sqrt(m), 0.0, 1.0);
}
float grad(vec3 c, vec3 d, float f, float seed) { return dot(normalize(h33(mod(c, f), seed) * 2.0 - 1.0 + 1e-4), d); }
float perlin(vec3 uv, float f, float seed) {
  vec3 p = uv * f, i = floor(p), fr = p - i;
  vec3 u = fr * fr * fr * (fr * (fr * 6.0 - 15.0) + 10.0);
  float a = grad(i, fr, f, seed), b = grad(i + vec3(1, 0, 0), fr - vec3(1, 0, 0), f, seed);
  float c = grad(i + vec3(0, 1, 0), fr - vec3(0, 1, 0), f, seed), d = grad(i + vec3(1, 1, 0), fr - vec3(1, 1, 0), f, seed);
  float e = grad(i + vec3(0, 0, 1), fr - vec3(0, 0, 1), f, seed), g = grad(i + vec3(1, 0, 1), fr - vec3(1, 0, 1), f, seed);
  float h = grad(i + vec3(0, 1, 1), fr - vec3(0, 1, 1), f, seed), k = grad(i + vec3(1, 1, 1), fr - vec3(1, 1, 1), f, seed);
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}
`;

function bake3D(renderer, N) {
  const rt = new THREE.WebGL3DRenderTarget(N, N, N, {
    depthBuffer: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
  });
  rt.texture.wrapS = rt.texture.wrapT = rt.texture.wrapR = THREE.RepeatWrapping;
  rt.texture.generateMipmaps = true;
  rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
  rt.texture.mipmapsAutoUpdate = false;
  const pass = fullscreen(`
    uniform float uZ;
    ${BAKE_COMMON}
    void main() {
      vec3 p = vec3(vUv, uZ);
      float w4 = worley(p, 4.0, 1.0), w8 = worley(p, 8.0, 2.0), w16 = worley(p, 16.0, 3.0), w32 = worley(p, 32.0, 4.0), w64 = worley(p, 48.0, 5.0);
      float pf = perlin(p, 4.0, 6.0) + perlin(p, 8.0, 7.0) * 0.5 + perlin(p, 16.0, 8.0) * 0.25 + perlin(p, 32.0, 9.0) * 0.125;
      pf = clamp(0.5 + pf * 0.85, 0.0, 1.0);
      float wLow = w4 * 0.625 + w8 * 0.25 + w16 * 0.125;
      float pw = clamp(wLow + pf * (1.0 - wLow), 0.0, 1.0);            // perlin-worley: connected billows
      fragColor = vec4(pw, wLow, w8 * 0.625 + w16 * 0.25 + w32 * 0.125, w16 * 0.625 + w32 * 0.25 + w64 * 0.125);
    }`, { uZ: { value: 0 } });
  for (let z = 0; z < N; z++) {
    pass.uniforms.uZ.value = (z + 0.5) / N;
    if (z === N - 1) rt.texture.mipmapsAutoUpdate = true;
    renderer.setRenderTarget(rt, z);
    renderer.render(passMesh(pass), bakeCam);
  }
  renderer.setRenderTarget(null);
  return rt.texture;
}

// fullscreen() renders to a plain target; for 3D layers we need to drive the draw ourselves
const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const meshCache = new Map();
function passMesh(pass) {
  if (!meshCache.has(pass)) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const m = new THREE.Mesh(g, pass.material);
    m.frustumCulled = false;
    meshCache.set(pass, m);
  }
  return meshCache.get(pass);
}

function bake2D(renderer, N) {
  const rt = new THREE.WebGLRenderTarget(N, N, {
    depthBuffer: false, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
  });
  rt.texture.generateMipmaps = true;
  rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
  rt.texture.anisotropy = 4;
  const pass = fullscreen(`
    ${BAKE_COMMON}
    float fbmP(vec2 uv, float f, float seed) {
      float s = 0.0, a = 1.0;
      for (int i = 0; i < 6; i++) { s += a * perlin(vec3(uv, 0.37), f, seed + float(i)); f *= 2.0; a *= 0.52; }
      return clamp(0.5 + s * 0.75, 0.0, 1.0);
    }
    float worley2(vec2 uv, float f, float seed) {
      vec2 p = uv * f, i = floor(p), fr = p - i; float m = 2.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(x, y);
        vec2 d = o + h33(vec3(mod(i + o, f), 0.0), seed).xy - fr;
        m = min(m, dot(d, d));
      }
      return clamp(1.0 - sqrt(m), 0.0, 1.0);
    }
    void main() {
      float wo = worley2(vUv, 8.0, 31.0) * 0.6 + worley2(vUv, 16.0, 32.0) * 0.28 + worley2(vUv, 32.0, 33.0) * 0.12;
      fragColor = vec4(fbmP(vUv, 4.0, 11.0), fbmP(vUv, 5.0, 21.0), wo, fbmP(vUv, 16.0, 41.0));
    }`);
  pass.render(renderer, rt);
  renderer.setRenderTarget(null);
  return rt.texture;
}

// ---------------------------------------------------------------- weather (shared by dome reflection + march)
const WEATHER_GLSL = /* glsl */`
uniform sampler2D uNoise2;
float segDist(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
// x = coverage, y = relative cloud-top height
vec2 weather(vec2 xz, float lod) {
  vec2 w = xz + vec2(9.0, 5.0) * uTime;
  float a = textureLod(uNoise2, w / 19000.0, lod).r;
  float b = textureLod(uNoise2, w / 6200.0 + vec2(0.31, 0.77), lod).g;
  float cov = smoothstep(0.44, 0.70, a * 0.45 + b * 0.55) * 0.86;
  float ht = 0.45 + 0.55 * smoothstep(0.35, 0.68, textureLod(uNoise2, w / 8100.0 + 0.13, lod).r);
  // the start of the flight and the dive stay open
  cov *= smoothstep(380.0, 1500.0, segDist(xz, vec2(20.0, 4500.0), vec2(-80.0, 2700.0)));
  // the opening vista: the whole basin and the sun beyond are revealed (the clouds close in again
  // while the camera is diving and looking down)
  float opening = 1.0 - smoothstep(3.2, 5.5, uTime);
  if (opening > 0.0) cov *= 1.0 - opening * (1.0 - smoothstep(2400.0, 5200.0, segDist(xz, vec2(0.0, 4300.0), vec2(500.0, -6500.0))));
  // the final reveal: an open avenue towards the city and the sun
  float dz = -2100.0 - xz.y;
  if (dz > 0.0) {
    float side = smoothstep(0.9, 1.9, abs(xz.x - (300.0 + 0.11 * dz)) / (1500.0 + 0.30 * dz));
    cov *= mix(1.0, mix(0.14, 1.12, side), smoothstep(0.0, 900.0, dz));
  }
  // the golden bank that the vertical climb punches through
  float r = length(xz - vec2(0.0, -1530.0)) + (b - 0.5) * 520.0;
  float bank = 1.0 - smoothstep(280.0, 720.0, r);
  cov = mix(cov, 1.0, bank);
  ht = mix(ht, 1.0, bank);
  return vec2(clamp(cov, 0.0, 1.0), ht);
}
`;

// ---------------------------------------------------------------- the dome
const DOME_FRAG = /* glsl */`
${COMMON_GLSL}
uniform float uTime;
${WEATHER_GLSL}
varying vec3 vDir;

float cumulusField(vec2 q, float layer, float height) {
  // q = (azimuth turns, elevation rad). Positive inside the cloud.
  float h = textureLod(uNoise2, vec2(q.x * 3.0 + layer * 0.37, 0.21 + layer * 0.41), 1.0).r;
  float tower = textureLod(uNoise2, vec2(q.x * 7.0 + 0.61 + layer * 0.29, 0.77), 0.0).g;
  float H = height * (0.12 + 2.4 * max(h - 0.40, 0.0) + 2.2 * max(tower - 0.56, 0.0));
  float billow = textureLod(uNoise2, vec2(q.x * 14.0, q.y * 3.9) + layer * 0.53, 0.0).b - 0.45;
  float fine = textureLod(uNoise2, vec2(q.x * 52.0, q.y * 14.0) + layer * 0.19, 0.0).b - 0.45;
  float amp = clamp(H / height, 0.25, 1.4);
  return H + (billow * 0.060 + fine * 0.017) * amp - q.y;
}

void main() {
  vec3 d = normalize(vDir);
  vec3 col = skyColor(d);
  float sd = dot(d, uSunDir);
  vec2 az2 = normalize(d.xz + vec2(1e-5)), saz = normalize(uSunDir.xz);
  float toward = clamp(0.5 + 0.5 * dot(az2, saz), 0.0, 1.0);
  float t2 = toward * toward, t4 = t2 * t2;
  float nearSun = pow(max(sd, 0.0), 40.0);
  float cover = 0.0;                       // how much painted cloud sits in front of the sun

  if (d.y > 0.0) {
    // ---- cirrus: long, wind-combed streaks very high up
    vec2 p = d.xz / (d.y + 0.07) + cameraPosition.xz / 80000.0 + uTime * vec2(0.0016, 0.0007);
    vec2 q = mat2(0.80, -0.60, 0.60, 0.80) * p;
    vec2 warp = texture(uNoise2, q * 0.10).rg - 0.5;
    float s1 = texture(uNoise2, (q + warp * 1.5) * vec2(0.075, 0.36)).r;
    float s2 = texture(uNoise2, (q + warp * 0.9) * vec2(0.22, 1.35) + 0.4).g;
    float cir = smoothstep(0.50, 0.86, s1 * 0.68 + s2 * 0.42);
    cir *= smoothstep(0.38, 0.62, texture(uNoise2, q * 0.055 + 0.5).g);
    cir *= smoothstep(0.015, 0.20, d.y);
    // fine combed fibres, so the streaks never read as brush strokes overhead
    float fib = texture(uNoise2, (q + warp * 0.8) * vec2(0.55, 5.2)).a;
    float fib2 = texture(uNoise2, (q + warp * 0.6) * vec2(1.9, 13.0) + 0.21).a;
    cir *= clamp(0.55 + 1.35 * (fib - 0.36) + 0.45 * (fib2 - 0.45), 0.0, 1.2);
    cir *= 1.0 - 0.55 * smoothstep(0.35, 0.90, d.y);
    vec3 cirCol = mix(vec3(0.62, 0.42, 0.62), vec3(1.75, 0.80, 0.40), t4) + vec3(1.8, 0.95, 0.35) * nearSun;
    cirCol = mix(cirCol, cirCol * vec3(0.72, 0.82, 1.15), smoothstep(0.35, 0.9, d.y));
    col = mix(col, cirCol, cir * 0.72);
    cover = cir * 0.30;

    // ---- altocumulus: rows of small lit puffs in patches
    vec2 p2 = d.xz / (d.y + 0.11) + cameraPosition.xz / 45000.0 + uTime * vec2(0.0028, 0.0011);
    vec2 warp2 = texture(uNoise2, p2 * 0.17).ar - 0.5;
    vec2 a2 = (p2 + warp2 * 0.35) * vec2(0.46, 0.62);
    // overhead the cells would look huge, so they are broken into finer ones towards the zenith
    float over = smoothstep(0.30, 0.80, d.y);
    float puff = mix(texture(uNoise2, a2).b, texture(uNoise2, a2 * 2.7 + 0.37).b, over)
               + (texture(uNoise2, a2 * 3.1).a - 0.5) * 0.26 + (texture(uNoise2, a2 * 7.3).a - 0.5) * 0.09;
    float patch_ = smoothstep(0.50, 0.68, texture(uNoise2, p2 * 0.072 + vec2(0.17, 0.62)).r);
    float alto = smoothstep(0.34, 0.80, puff) * patch_ * smoothstep(0.03, 0.17, d.y) * (1.0 - 0.42 * over);
    vec2 aS = a2 + normalize(uSunDir.xz) * 0.018;
    float puffS = mix(texture(uNoise2, aS).b, texture(uNoise2, aS * 2.7 + 0.37).b, over)
                + (texture(uNoise2, aS * 3.1).a - 0.5) * 0.26 + (texture(uNoise2, aS * 7.3).a - 0.5) * 0.09;
    float rim = clamp((puff - puffS) * (3.0 - 1.9 * over) + 0.28, 0.0, 1.0) * (1.0 - smoothstep(0.55, 0.85, puff) * 0.6);
    // overhead: open the layer into drifting, translucent patches rather than a tiled mackerel sheet
    alto *= mix(1.0, smoothstep(0.40, 0.66, texture(uNoise2, a2 * 0.43 + warp2 * 0.5 + 0.3).g) * 0.9, over);
    rim = mix(rim, 0.58, over * 0.45);
    vec3 body = mix(vec3(0.27, 0.20, 0.40), vec3(0.80, 0.34, 0.27), t2);
    vec3 lit = mix(vec3(1.00, 0.55, 0.52), vec3(2.35, 1.22, 0.52), t2) + vec3(2.0, 1.1, 0.4) * nearSun;
    col = mix(col, mix(body, lit, rim), alto * 0.86);
    cover = max(cover, alto * 0.5);
  }

  // ---- far towering cumulus sitting on the horizon
  if (d.y > -0.05 && d.y < 0.22) {
    float turns = atan(d.x, -d.z) / 6.2831853;
    float el = asin(clamp(d.y, -1.0, 1.0));
    vec2 sunq = vec2(atan(uSunDir.x, -uSunDir.z) / 6.2831853, asin(uSunDir.y));
    // keep the horizon below the sun low so the disc is never swallowed
    float open_ = 0.38 + 0.62 * smoothstep(0.012, 0.085, abs(turns - sunq.x));
    for (int k = 0; k < 2; k++) {
      float layer = float(k);
      float height = (k == 0 ? 0.095 : 0.052) * open_;
      vec2 q = vec2(turns, el);
      float f = cumulusField(q, layer, height);
      float alpha = smoothstep(-0.0028, 0.0050, f) * smoothstep(-0.035, -0.004, el);
      if (alpha <= 0.0) continue;
      vec2 to = vec2((sunq.x - turns) * 6.2831853, sunq.y - el);
      to = normalize(to + vec2(1e-5));
      float f2 = cumulusField(q + vec2(to.x / 6.2831853, to.y) * 0.016, layer, height);
      float lightAmt = clamp((f - f2) * 42.0 + 0.18, 0.0, 1.0);
      float edge = 1.0 - smoothstep(0.0, 0.017, f);
      vec3 dark = mix(vec3(0.30, 0.23, 0.44), vec3(0.66, 0.31, 0.28), t2);
      vec3 lit = mix(vec3(0.98, 0.58, 0.55), vec3(2.10, 1.10, 0.48), t2);
      vec3 cc = mix(dark, lit, lightAmt);
      cc += vec3(1.7, 0.95, 0.38) * edge * (0.12 + 0.88 * pow(max(sd, 0.0), 10.0));
      vec3 hz = skyColor(vec3(d.x, 0.015, d.z));
      cc = mix(cc, hz, (k == 0 ? 0.40 : 0.24) + 0.45 * (1.0 - smoothstep(-0.01, 0.045, el)));
      col = mix(col, cc, alpha);
    }
  }

  // ---- when the sea mirrors the sky, paint the volumetric cloud layer too
  if (cameraPosition.y < -0.5 && d.y > 0.03) {
    float t = (2050.0 - cameraPosition.y) / d.y;
    vec2 xz = cameraPosition.xz + d.xz * t;
    vec2 w = weather(xz, 0.0);
    vec2 cp = (xz + vec2(9.0, 5.0) * uTime) / 2300.0;
    float n = texture(uNoise2, cp).b + (texture(uNoise2, cp * 3.7).b - 0.45) * 0.55 + (texture(uNoise2, cp * 11.0).a - 0.5) * 0.30;
    float a = smoothstep(0.36, 0.70, n * 0.85 + w.x * 0.50 - 0.18) * w.x * (1.0 - smoothstep(14000.0, 30000.0, t));
    a *= 1.0 - 0.9 * smoothstep(0.990, 0.998, sd);
    vec3 cc = mix(vec3(0.30, 0.22, 0.40), vec3(1.10, 0.56, 0.32), t2) + vec3(1.6, 0.9, 0.35) * nearSun;
    cc *= 1.25 - 0.55 * smoothstep(0.45, 0.85, n);       // darker cores, bright ragged edges
    col = mix(col, cc, a * 0.85);
  }

  // ---- the sun
  float ang = acos(clamp(sd, -1.0, 1.0));
  const float R = 0.0100;
  float disc = 1.0 - smoothstep(R * 0.90, R * 1.08, ang);
  float limb = 1.0 - 0.42 * clamp(ang * ang / (R * R), 0.0, 1.0);
  col += vec3(40.0, 27.0, 14.0) * disc * limb * (1.0 - cover * 0.8);
  col += vec3(1.5, 0.80, 0.30) * exp(-ang * 48.0) * (1.0 - cover * 0.5);

  gl_FragColor = vec4(col, 1.0);
}
`;

// ---------------------------------------------------------------- volumetric march
const TOWERS = [
  // x, z, radius, top
  [-3000, -4300, 800, 4100], [3400, -3700, 760, 3900], [-2500, -8600, 1150, 4400], [4700, -9800, 1500, 4800],
  [-6800, -13500, 1900, 5000], [8200, -16500, 2300, 5200], [-4300, 1700, 900, 3600], [4300, -500, 950, 3700],
  [-4900, -1800, 1100, 4000], [2900, 5300, 900, 3500], [-12000, -23000, 3200, 5200], [12500, -27000, 3600, 5200],
];

const f1 = v => v.toFixed(1);
const MARCH_FRAG = /* glsl */`
${VIEW_GLSL}
${COMMON_GLSL}
uniform float uTime;
uniform highp sampler3D uNoise3;
uniform float uSeed;
uniform float uPixel;
${WEATHER_GLSL}

const float BASE = ${f1(WORLD.cloudBase)}, TOP = ${f1(WORLD.cloudTop)}, CEIL = 5350.0, SIGMA = 0.018, MAXD = 38000.0;
float gShade = 1.0;   // brightness structure for the fast wisps
const int NT = ${TOWERS.length};
const vec4 TOWERS[NT] = vec4[NT](${TOWERS.map(t => `vec4(${t.map(f1).join(',')})`).join(',')});

uniform vec4 uBlast;
uniform vec3 uBlastAxis, uBlastGlow;
uniform float uBlastK;

// distance from the roar's axis in units of the hole's radius, with ragged radial fingers (1 = the rim)
float blastRadial(vec3 p) {
  vec3 q = p - uBlast.xyz;
  float along = dot(q, uBlastAxis);
  vec3 perp = q - uBlastAxis * along;
  float pl = length(perp);
  vec3 dir = perp / max(pl, 1.0);
  // fingers: noise looked up mostly by direction, so the torn cloud streams outwards from the middle
  float f = textureLod(uNoise3, dir * 0.9 + vec3((pl - uBlast.w) / 2600.0), 1.0).g;
  float f2 = textureLod(uNoise3, p / 230.0, 1.5).b;
  float R = uBlast.w * (1.0 + (f - 0.45) * 0.85 + (f2 - 0.45) * 0.55);
  return length(vec2(pl, max(along - 120.0, 0.0) * 1.6)) / max(R, 1.0);
}
// push the middle aside and heap what was there into a billowing rim
float blasted(vec3 p, float d, float lod) {
  float x = blastRadial(p);
  if (x > 1.9) return d;
  float hole = 1.0 - smoothstep(0.52, 1.08, x);
  float rim = exp(-pow((x - 1.20) / 0.20, 2.0));
  float n = textureLod(uNoise3, (p - uBlastAxis * uBlast.w * 0.6) / 170.0, lod).g;
  float mist = rim * smoothstep(0.46, 0.80, n) * 0.16 * smoothstep(BASE, BASE + 200.0, p.y) * (1.0 - smoothstep(TOP + 60.0, TOP + 230.0, p.y));
  float heaped = max(min(d * (1.0 + 2.4 * rim), 1.0), mist);
  // a torn veil is left in the middle, so it never looks cut out of paper
  float veil = max(d * 0.20, 0.022 * smoothstep(0.45, 0.85, n) * step(p.y, TOP)) * smoothstep(0.30, 0.72, n);
  return mix(d, mix(heaped, veil, hole), uBlastK);
}

float towerSDF(vec3 p) {
  float m = 1e5;
  for (int i = 0; i < NT; i++) {
    vec4 T = TOWERS[i];
    float dh = length(p.xz - T.xy) - T.z * 1.4;
    m = min(m, max(dh, p.y - T.w - 100.0));
  }
  return m;
}

float towerDensity(vec3 p, float lod, bool detail) {
  float d = 0.0;
  for (int i = 0; i < NT; i++) {
    vec4 T = TOWERS[i];
    float h = (p.y - BASE) / (T.w - BASE);
    if (h > 1.12) continue;
    float rr = T.z * (1.0 - 0.50 * smoothstep(0.30, 1.0, h));
    float q = length(p.xz - T.xy) / rr;
    if (q > 1.55) continue;
    float body = min(1.0 - q, (1.0 - h) * 2.4);
    vec4 n = textureLod(uNoise3, (p + vec3(0.0, -6.0, 0.0) * uTime) / 1700.0, max(lod - 1.0, 0.0));
    float v = body * 0.95 + (n.r - 0.74) * 2.4 + (n.b - 0.40) * 0.65;
    if (detail) {
      vec4 dn = textureLod(uNoise3, p / 520.0, max(lod - 0.5, 0.0));
      v += (dn.g - 0.45) * 0.62 + (textureLod(uNoise3, p / 170.0, lod).b - 0.42) * 0.30;
    }
    d = max(d, smoothstep(0.0, 0.52, v) * smoothstep(0.0, 0.07, h));
  }
  return d * 0.85;
}

float density(vec3 p, float lod, bool detail) {
  if (p.y <= BASE) return 0.0;
  float d = 0.0;
  vec3 wind = vec3(9.0, 0.0, 5.0) * uTime;
  if (p.y < TOP) {
    float h = (p.y - BASE) / (TOP - BASE);
    vec2 w = weather(p.xz, max(lod - 2.0, 0.0));
    if (w.x > 0.02 && h < w.y) {
      float prof = smoothstep(0.0, 0.09, h) * (1.0 - smoothstep(w.y * 0.45, w.y, h));
      vec4 n = textureLod(uNoise3, (p + wind) / 2500.0, max(lod - 2.5, 0.0));
      float low = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
      float shape = clamp((n.r - (low - 1.0)) / (2.0 - low), 0.0, 1.0);
      shape = clamp((shape - 0.52) * 2.4, 0.0, 1.0);
      float v = clamp((shape * (0.55 + 0.45 * prof) * smoothstep(0.0, 0.25, prof) - (1.0 - w.x)) / max(w.x, 0.001), 0.0, 1.0);
      v = clamp(v + 0.25 * smoothstep(0.9, 1.0, w.x) * prof, 0.0, 1.0);
      if (v > 0.0 && detail) {
        vec4 dn = textureLod(uNoise3, (p + wind * 1.6) / 420.0, lod);
        float hf = dn.g * 0.625 + dn.b * 0.25 + dn.a * 0.125;
        float er = mix(1.0 - hf, hf, clamp(h * 3.5, 0.0, 1.0));
        v = clamp((v - er * 0.46) / (1.0 - er * 0.46), 0.0, 1.0);
      }
      d = v;
    }
  }
  d = max(d, towerDensity(p, lod, detail));
  if (uBlastK > 0.0) d = blasted(p, d, lod);
  return d;
}

// extra structure that only the primary ray sees: fast wisps in the bank, thin veils at the very start
float wisps(vec3 p, float d, float lod) {
  if (d > 0.0) {
    float r = length(p.xz - vec2(0.0, -1530.0));
    float k = (1.0 - smoothstep(160.0, 420.0, r)) * step(p.y, TOP + 60.0);
    if (k > 0.0) {
      // clumps, gaps and ragged streaks, lit from the sun side so the bank reads as towering billows
      vec3 sc = vec3(520.0, 660.0, 520.0);
      float n = textureLod(uNoise3, p / sc, max(lod - 0.5, 0.0)).g;
      float ns = textureLod(uNoise3, (p + uSunDir * 60.0) / sc, max(lod - 0.5, 0.0)).g;
      float n2 = textureLod(uNoise3, p / vec3(120.0, 210.0, 120.0), lod).b;
      float m = smoothstep(0.46, 0.66, n * 0.74 + n2 * 0.34);
      d = mix(d, d * (0.004 + 0.78 * m * m), k);      // separate billows with clear gaps between: parallax on the way up
      gShade = mix(1.0, clamp(0.76 + (n - ns) * 5.2 + (n2 - 0.45) * 1.5, 0.12, 2.1), k);
      // long ragged streaks drawn out along the climb, whipping past the lens
      float st = textureLod(uNoise3, p / vec3(150.0, 700.0, 150.0), lod).g;
      float sw = k * (1.0 - smoothstep(180.0, 420.0, length(p - uCamPos)));
      float sm = smoothstep(0.38, 0.64, st);
      d = mix(d, d * (0.12 + 1.9 * sm), sw);
      gShade *= mix(1.0, 0.62 + 0.80 * sm, sw);
    }
  }
  if (uTime < 3.0 && p.z > 2900.0 && p.y > 1815.0 && p.y < 2085.0 && abs(p.x) < 1000.0) {
    float n = textureLod(uNoise3, p / vec3(620.0, 260.0, 420.0) + vec3(0.0, 0.0, uTime * 0.02), lod).g;
    float n2 = textureLod(uNoise3, p / vec3(150.0, 90.0, 190.0), lod).b;
    float v = smoothstep(0.56, 0.86, n * 0.78 + n2 * 0.34);
    v *= 1.0 - smoothstep(0.35, 1.0, abs(p.y - 1935.0) / 135.0);
    float R = mix(12.0, 430.0, smoothstep(0.1, 2.0, uTime));
    float ax = mix(-90.0, 6.0, smoothstep(3000.0, 3900.0, p.z)), ay = mix(1730.0, 1908.0, smoothstep(3200.0, 3900.0, p.z));
    v *= smoothstep(R * 0.35, R, length(vec2(p.x - ax, (p.y - ay) * 1.6))) * (1.0 - smoothstep(1.7, 2.9, uTime));
    v *= smoothstep(2900.0, 3200.0, p.z);
    d = max(d, v * 0.11);
  }
  return d;
}

float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5); }

float lightDepth(vec3 p, float lod) {
  float od = 0.0, st = 24.0;
  vec3 q = p;
  for (int i = 0; i < 6; i++) {
    q += uSunDir * st * 0.5;
    od += density(q, lod + 0.5 + float(i) * 0.5, i < 3) * st;
    q += uSunDir * st * 0.5;
    st *= 1.85;
  }
  return od * SIGMA;
}

void main() {
  vec3 rd = viewRay(vUv), ro = uCamPos;
  float sceneD = sceneDistance(vUv, rd);
  float dy = abs(rd.y) < 1e-4 ? 1e-4 : rd.y;
  float ta = (BASE - ro.y) / dy, tb = (CEIL - ro.y) / dy;
  float t0 = max(min(ta, tb), 0.0), t1 = min(max(ta, tb), min(sceneD, MAXD));
  if (t1 <= t0) { fragColor = vec4(0.0); return; }

  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uSeed);
  float cosT = dot(rd, uSunDir);
  float phaseA = mix(hg(cosT, 0.62), hg(cosT, -0.22), 0.34);
  float phaseB = mix(hg(cosT, 0.34), hg(cosT, -0.12), 0.34);
  float phaseC = mix(hg(cosT, 0.18), hg(cosT, -0.06), 0.34);
  float silver = hg(cosT, 0.86) * 0.085;
  float holeK = smoothstep(0.9890, 0.9985, cosT);

  float t = t0 + jit * max(10.0, t0 * 0.045);
  float T = 1.0, depthSum = 0.0;
  vec3 L = vec3(0.0);
  float dragonNear = length(uDragonGlowPos[3].xyz - ro);

  bool inside = false;
  int empty = 0;
  float coarse = 0.0;      // length of the last long step through empty air
  for (int i = 0; i < 170; i++) {
    if (t >= t1 || T < 0.012) break;
    float dt = max(10.0, t * 0.046);
    vec3 p = ro + rd * t;
    if (p.y > TOP + 10.0) {
      float sdf = towerSDF(p);
      if (sdf > 0.0) {
        float skip = max(dt, sdf);
        if (rd.y < -1e-4) skip = min(skip, max((p.y - TOP) / -rd.y, 8.0));
        t += skip + jit * dt;
        coarse = dt; inside = false;
        continue;
      }
    }
    float foot = max(t * uPixel, dt * 0.22);
    float lod = log2(max(foot / 8.0, 1.0));
    gShade = 1.0;
    float dens = density(p, lod, t < 9000.0);
    dens = wisps(p, dens, lod);
    float shade = gShade;
    dens *= 1.0 - 0.93 * holeK * smoothstep(220.0, 900.0, t);
    if (dens > 0.002) {
      // first contact after a long stride: step back and walk in finely (no terraced edges)
      if (!inside && coarse > 0.0) { t -= coarse * (0.55 + 0.4 * jit); coarse = 0.0; inside = true; empty = 0; continue; }
      inside = true; empty = 0;
      float step_ = min(dt * 0.72, max(t1 - t, 1.0));
      float h = clamp((p.y - BASE) / (TOP - BASE), 0.0, 1.0);
      float od = lightDepth(p, lod);
      float e0 = exp(-od);
      float sunE = e0 * phaseA + 0.46 * exp(-od * 0.42) * phaseB + 0.17 * exp(-od * 0.14) * phaseC + silver * exp(-od * 0.55);
      float powder = 1.0 - 0.62 * exp(-dens * 6.0 - od * 0.4);
      sunE *= mix(powder, 1.0, clamp(cosT * 0.5 + 0.55, 0.0, 1.0));
      vec3 sunCol = mix(vec3(1.0, 0.36, 0.13), vec3(1.0, 0.54, 0.20), smoothstep(0.05, 0.85, h)) * 3.6;
      vec3 amb = mix(vec3(0.115, 0.075, 0.245), vec3(0.270, 0.310, 0.640), h);
      amb += vec3(0.20, 0.070, 0.045) * (1.0 - h);
      // the bank on the climb glows warm from within
      amb += vec3(0.46, 0.20, 0.045) * (1.0 - smoothstep(260.0, 820.0, length(p.xz - vec2(0.0, -1530.0))));
      vec3 src = sunCol * sunE * 0.86 + amb * 0.72;
      src *= mix(vec3(0.40, 0.34, 0.66), vec3(1.50, 1.15, 0.76), clamp((shade - 0.30) / 1.40, 0.0, 1.0)) / mix(vec3(0.40, 0.34, 0.66), vec3(1.50, 1.15, 0.76), 0.5);
      if (dragonNear < 400.0 && t < 260.0) src += dragonLight(p, vec3(0.0), vec3(1.0)) * 2.2;
      if (uBlastK > 0.0) {                    // the rim of the hole is lit by the roar
        float x = blastRadial(p);
        // gold on the inner face of the rim, violet shadow outside it, so the ring reads
        float inner = exp(-pow((x - 1.02) / 0.17, 2.0)), outer = exp(-pow((x - 1.45) / 0.20, 2.0));
        src = src * (1.0 - 0.42 * uBlastK * outer) + uBlastGlow * uBlastK * inner * 1.7;
      }
      float sig = dens * SIGMA;
      // the lens sits a little in front of the thickest air, so the dragon stays readable in cloud
      sig *= mix(0.42, 1.0, smoothstep(10.0, 150.0, t));
      float tr = exp(-sig * step_);
      float w = T * (1.0 - tr);
      L += src * w;
      depthSum += t * w;
      T *= tr;
      t += step_;
    } else {
      empty++;
      if (empty > 3) inside = false;
      float step_ = inside ? dt * 0.72 : dt * 1.5;
      coarse = inside ? 0.0 : step_;
      t += step_;
    }
  }

  float alpha = clamp((1.0 - T) / 0.988, 0.0, 1.0);
  if (alpha <= 0.001) { fragColor = vec4(0.0); return; }
  float depth = depthSum / max(1.0 - T, 1e-4);
  vec3 col = L / max(1.0 - T, 1e-4);
  vec3 wp = ro + rd * depth;
  float haze = min(hazeAmount(ro, wp), 0.96) * 0.72;
  col = mix(col, hazeColor(ro, wp) * vec3(1.04, 0.94, 0.86), haze);
  alpha *= 1.0 - smoothstep(MAXD * 0.62, MAXD * 0.97, depth);
  fragColor = vec4(col * alpha, alpha);
}
`;

const COMPOSITE_FRAG = /* glsl */`
${VIEW_GLSL}
uniform sampler2D uColor, uCloud;
uniform vec2 uLow;
float distAt(vec2 uv) { return min(sceneDistance(uv, viewRay(uv)), 60000.0); }
void main() {
  vec3 base = texture(uColor, vUv).rgb;
  float dF = distAt(vUv);
  vec2 st = vUv * uLow - 0.5, i0 = floor(st), f = st - i0;
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  for (int j = 0; j < 4; j++) {
    vec2 o = vec2(float(j & 1), float(j >> 1));
    vec2 uv = (i0 + o + 0.5) / uLow;
    float bil = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y);
    float dL = distAt(uv);
    float rel = abs(dF - dL) / max(min(dF, dL), 1.0);
    float w = (bil + 0.02) / (1.0 + rel * rel * 90.0);
    acc += texture(uCloud, uv) * w;
    ws += w;
  }
  vec4 c = acc / max(ws, 1e-6);
  fragColor = vec4(base * (1.0 - c.a) + c.rgb, 1.0);
}
`;

export async function create({ renderer, scene, size }) {
  const noise2 = bake2D(renderer, 512);
  const noise3 = bake3D(renderer, 128);

  // ---------------- dome
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 96, 48), new THREE.ShaderMaterial({
    side: THREE.DoubleSide, depthWrite: false, depthTest: false,
    uniforms: commonUniforms({ uNoise2: { value: noise2 } }),
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
      }`,
    fragmentShader: DOME_FRAG,
  }));
  dome.name = 'skyDome';
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  scene.add(dome);

  // ---------------- clouds
  const lw = Math.max(2, size.w >> 1), lh = Math.max(2, size.h >> 1);
  const cloudRT = new THREE.WebGLRenderTarget(lw, lh, {
    type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  const march = fullscreen(MARCH_FRAG, {
    ...viewUniforms,
    ...blast,
    ...commonUniforms({ uNoise2: { value: noise2 }, uNoise3: { value: noise3 }, uSeed: { value: 0 }, uPixel: { value: 0.002 } }),
  });
  const comp = fullscreen(COMPOSITE_FRAG, {
    ...viewUniforms, uColor: { value: null }, uCloud: { value: cloudRT.texture }, uLow: { value: new THREE.Vector2(lw, lh) },
  });

  return {
    composite({ renderer, color, target, frame, sampleIndex }) {
      march.uniforms.uSeed.value = (sampleIndex * 0.61803398875 + (Math.round(frame.t * 60) % 64) * 0.7548776662) % 1;
      march.uniforms.uPixel.value = 2 * viewUniforms.uTan.value.y / lh;
      march.render(renderer, cloudRT);
      comp.uniforms.uColor.value = color;
      comp.render(renderer, target);
    },
  };
}
