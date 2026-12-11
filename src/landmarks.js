// The grand set pieces: the 430 m pagoda, the three great bridges, temples on the karst pillars,
// the water gate, the harbour wall, junks, pavilion islands, lantern pylons and water lanterns.
// Everything is one patched material driven by a per-vertex "kind" id, so draw calls stay low.
import * as THREE from 'three';
import * as choreo from './choreography.js';
import { standard, rng } from './shared.js';

const { WORLD } = choreo;
const TAU = Math.PI * 2;

// material ids
const RED = 0, JADE = 1, GOLD = 2, MARBLE = 3, STONE = 4, WINDOW = 5, LANTERN = 6, WOOD = 7, YELLOW = 8,
  SAIL_RED = 9, ROCK = 10, LEAF = 11, PEARL = 12, FRIEZE = 13, DARK = 14, SAIL_OCHRE = 15, SAIL_CREAM = 16, BLOSSOM = 17, PAVING = 18;

/** Where ordinary city blocks must not go (x, z, radius). */
export const KEEPOUT = [];

// ------------------------------------------------------------------ geometry kit
const lerp = (a, b, k) => a + (b - a) * k;
const L2 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
const L3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

class Kit {
  constructor() { this.P = []; this.N = []; this.A = []; this.I = []; this.n = 0; this.seed = 0.5; }
  v(p, nr, m, u = 0, w = 0, s = this.seed) {
    this.P.push(p[0], p[1], p[2]); this.N.push(nr[0], nr[1], nr[2]); this.A.push(m, u, w, s);
    return this.n++;
  }
  /** triangle by vertex index, wound to agree with the vertex normals */
  t(a, b, c) {
    const P = this.P, N = this.N;
    const ax = P[b * 3] - P[a * 3], ay = P[b * 3 + 1] - P[a * 3 + 1], az = P[b * 3 + 2] - P[a * 3 + 2];
    const bx = P[c * 3] - P[a * 3], by = P[c * 3 + 1] - P[a * 3 + 1], bz = P[c * 3 + 2] - P[a * 3 + 2];
    const d = (ay * bz - az * by) * (N[a * 3] + N[b * 3] + N[c * 3])
            + (az * bx - ax * bz) * (N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1])
            + (ax * by - ay * bx) * (N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]);
    if (d >= 0) this.I.push(a, b, c); else this.I.push(a, c, b);
  }
  q(a, b, c, d) { this.t(a, b, c); this.t(a, c, d); }
  /** flat quad a-b-c-d with the normal facing `out`; uv = [[u,w] x4] */
  quad(a, b, c, d, out, m, uv) {
    let nr = cross(sub(c, a), sub(d, b));
    if (dot(nr, out) < 0) nr = [-nr[0], -nr[1], -nr[2]];
    nr = norm(nr);
    const U = uv || [[0, a[1]], [1, b[1]], [1, c[1]], [0, d[1]]];
    this.q(this.v(a, nr, m, U[0][0], U[0][1]), this.v(b, nr, m, U[1][0], U[1][1]),
      this.v(c, nr, m, U[2][0], U[2][1]), this.v(d, nr, m, U[3][0], U[3][1]));
  }
  /** box centred (cx,cz), from y0 to y0+sy, rotated about Y. side uv = (metres along, world y | 0..1 for windows) */
  box(cx, y0, cz, sx, sy, sz, m, rot = 0, taper = 1) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const at = (x, y, z) => [cx + x * c + z * s, y, cz - x * s + z * c];
    const hx = sx / 2, hz = sz / 2, tx = hx * taper, tz = hz * taper, y1 = y0 + sy;
    const lo = [at(-hx, y0, -hz), at(hx, y0, -hz), at(hx, y0, hz), at(-hx, y0, hz)];
    const hi = [at(-tx, y1, -tz), at(tx, y1, -tz), at(tx, y1, tz), at(-tx, y1, tz)];
    const v0 = m === WINDOW ? 0 : y0, v1 = m === WINDOW ? 1 : y1;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4, len = (i % 2 ? sz : sx);
      const mid = [(lo[i][0] + lo[j][0]) / 2 - cx, 0, (lo[i][2] + lo[j][2]) / 2 - cz];
      this.quad(lo[i], lo[j], hi[j], hi[i], mid, m, [[0, v0], [len, v0], [len, v1], [0, v1]]);
    }
    this.quad(hi[0], hi[1], hi[2], hi[3], [0, 1, 0], m === WINDOW ? WOOD : m, [[0, 0], [sx, 0], [sx, sz], [0, sz]]);
    this.quad(lo[0], lo[1], lo[2], lo[3], [0, -1, 0], m === WINDOW ? WOOD : m, [[0, 0], [sx, 0], [sx, sz], [0, sz]]);
  }
  /** polygonal prism walls (and optional top cap) */
  prism(cx, y0, cz, r, h, sides, rot, m, cap = true, r1 = r) {
    let along = 0;
    for (let i = 0; i < sides; i++) {
      const a = rot + i / sides * TAU, b = rot + (i + 1) / sides * TAU;
      const p = (ang, rr, y) => [cx + Math.cos(ang) * rr, y, cz + Math.sin(ang) * rr];
      const edge = 2 * r * Math.sin(Math.PI / sides);
      const v0 = m === WINDOW ? 0 : y0, v1 = m === WINDOW ? 1 : y0 + h;
      this.quad(p(a, r, y0), p(b, r, y0), p(b, r1, y0 + h), p(a, r1, y0 + h), [Math.cos((a + b) / 2), 0, Math.sin((a + b) / 2)], m,
        [[along, v0], [along + edge, v0], [along + edge, v1], [along, v1]]);
      along += edge;
    }
    if (cap) this.disk(cx, y0 + h, cz, r1, sides, rot, m === WINDOW ? WOOD : m);
  }
  disk(cx, y, cz, r, sides, rot, m, up = 1) {
    const n = [0, up, 0], c = this.v([cx, y, cz], n, m, 0, 0);
    const ring = [];
    for (let i = 0; i <= sides; i++) {
      const a = rot + i / sides * TAU, x = Math.cos(a) * r, z = Math.sin(a) * r;
      ring.push(this.v([cx + x, y, cz + z], n, m, x, z));
    }
    for (let i = 0; i < sides; i++) this.t(c, ring[i], ring[i + 1]);
  }
  cyl(cx, y0, cz, r0, r1, h, seg, m, cap = false) {
    const ids = [];
    for (let i = 0; i <= seg; i++) {
      const a = i / seg * TAU, c = Math.cos(a), s = Math.sin(a), nr = norm([c, (r0 - r1) / Math.max(h, 1e-3), s]);
      ids.push(this.v([cx + c * r0, y0, cz + s * r0], nr, m, a * r0, y0), this.v([cx + c * r1, y0 + h, cz + s * r1], nr, m, a * r0, y0 + h));
    }
    for (let i = 0; i < seg; i++) this.q(ids[i * 2], ids[i * 2 + 2], ids[i * 2 + 3], ids[i * 2 + 1]);
    if (cap) this.disk(cx, y0 + h, cz, r1, seg, 0, m);
  }
  sphere(cx, cy, cz, r, m, nu = 8, nv = 6, sy = 1) {
    const rows = [];
    for (let j = 0; j <= nv; j++) {
      const th = j / nv * Math.PI, row = [];
      for (let i = 0; i <= nu; i++) {
        const ph = i / nu * TAU, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
        row.push(this.v([cx + d[0] * r, cy + d[1] * r * sy, cz + d[2] * r], norm([d[0], d[1] / sy, d[2]]), m, i / nu, j / nv));
      }
      rows.push(row);
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) this.q(rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]);
  }
  tube(pts, r, m, seg = 5, rEnd = r) {
    const rings = [];
    let len = 0;
    for (let i = 0; i < pts.length; i++) {
      const T = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
      const ref = Math.abs(T[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0];
      const R = norm(cross(T, ref)), U = cross(R, T);
      if (i) len += Math.hypot(...sub(pts[i], pts[i - 1]));
      const rr = lerp(r, rEnd, i / Math.max(1, pts.length - 1)), ring = [];
      for (let k = 0; k <= seg; k++) {
        const a = k / seg * TAU, nr = [R[0] * Math.cos(a) + U[0] * Math.sin(a), R[1] * Math.cos(a) + U[1] * Math.sin(a), R[2] * Math.cos(a) + U[2] * Math.sin(a)];
        ring.push(this.v([pts[i][0] + nr[0] * rr, pts[i][1] + nr[1] * rr, pts[i][2] + nr[2] * rr], nr, m, len, k / seg));
      }
      rings.push(ring);
    }
    for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < seg; k++) this.q(rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.N, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.A, 4));
    g.setIndex(new THREE.Uint32BufferAttribute(this.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

// ------------------------------------------------------------------ the one material
function makeMaterial() {
  const gateX = pathAtZ(WORLD.quayZ, 22, 26)[0];
  return standard({ color: 0xffffff, roughness: 0.6, metalness: 0 }, {
    key: 'landmarks',
    vertexPars: 'attribute vec4 aInfo; varying vec4 vInfo; varying vec3 vWN;',
    vertexTransform: `
      vInfo = aInfo;
      {
        vec3 nn = objectNormal;
        #ifdef USE_INSTANCING
          nn = mat3(instanceMatrix) * nn;
        #endif
        vWN = normalize(mat3(modelMatrix) * nn);
      }`,
    fragmentPars: `
      varying vec4 vInfo; varying vec3 vWN;
      vec3 lmE; float lmR, lmM;
      // anti-aliased periodic line: 1 within width/2 of every multiple of period
      float lmLine(float x, float period, float width) {
        float d = abs(fract(x / period + 0.5) - 0.5) * period;
        float aa = fwidth(x) + 1e-4;
        float v = 1.0 - smoothstep(width * 0.5, width * 0.5 + aa, d);
        return mix(v, min(width / period, 1.0), clamp(aa / period * 2.0 - 0.4, 0.0, 1.0));
      }
      float lmFade(float x, float period) { return 1.0 - clamp(fwidth(x) / period * 2.2 - 0.3, 0.0, 1.0); }`,
    color: `
    {
      int m = int(vInfo.x + 0.5);
      float u = vInfo.y, w = vInfo.z, sd = vInfo.w;
      vec3 P = vWorldPos;
      float hor = abs(vWN.x) > abs(vWN.z) ? P.z : P.x;
      vec3 c = vec3(0.5); lmR = 0.6; lmM = 0.0; lmE = vec3(0.0);
      float grime = noise3(P * 0.07) * 0.6 + noise3(P * 0.31) * 0.4;
      if (m == 0) {                       // vermilion lacquer
        c = vec3(0.40, 0.030, 0.014) * (0.85 + 0.3 * grime);
        c *= 1.0 - 0.35 * lmLine(hor, 1.6, 0.14);
        lmR = 0.34;
      } else if (m == 1 || m == 8) {      // glazed tile roofs
        vec3 base = m == 1 ? vec3(0.012, 0.19, 0.15) : vec3(0.72, 0.36, 0.028);
        float f = lmFade(u, 1.15);
        float rib = 0.5 + 0.5 * cos(u / 1.15 * 6.28318);
        float row = fract(w / 1.3);
        c = base * (0.80 + 0.4 * noise2(vec2(floor(u / 1.15) + sd * 17.0, floor(w / 1.3))) * f + 0.2 * grime);
        c *= mix(0.86, 0.45 + 0.75 * rib, f);
        c *= 1.0 - 0.3 * smoothstep(0.75, 1.0, row) * lmFade(w, 1.3);
        lmR = 0.24; lmM = 0.28;
      } else if (m == 2) {                // gilding
        c = vec3(1.0, 0.68, 0.24) * (0.82 + 0.3 * grime);
        lmR = 0.30; lmM = 1.0;
        lmE = vec3(0.09, 0.045, 0.008);
      } else if (m == 3) {                // white marble
        c = vec3(0.66, 0.62, 0.56) * (0.86 + 0.24 * grime);
        float course = floor(w / 2.2);
        c *= 1.0 - 0.28 * max(lmLine(w, 2.2, 0.12), lmLine(hor + course * 1.7, 4.6, 0.12) * lmFade(w, 2.2));
        c *= 1.0 - 0.22 * smoothstep(0.45, 0.8, noise2(vec2(hor * 0.35, P.y * 0.025)));
        lmR = 0.55;
      } else if (m == 4) {                // grey stone, courses, moss and water streaks
        c = vec3(0.285, 0.245, 0.215) * (0.72 + 0.5 * grime);
        float course = floor(w / 3.4);
        c *= 0.86 + 0.28 * hash12(vec2(course, floor((hor + course * 3.1) / 7.0))) * lmFade(w, 3.4);
        c *= 1.0 - 0.35 * max(lmLine(w, 3.4, 0.22), lmLine(hor + course * 3.1, 7.0, 0.22) * lmFade(w, 3.4));
        float streak = smoothstep(0.5, 0.85, noise2(vec2(hor * 0.16, P.y * 0.012)) );
        c *= 1.0 - 0.38 * streak;
        c = mix(c, vec3(0.045, 0.085, 0.03), smoothstep(0.56, 0.82, noise3(P * 0.045)) * 0.65);
        lmR = 0.85;
      } else if (m == 5) {                // lit lattice windows; u = metres, w = 0..1 up the wall
        float bay = floor(u / 3.6);
        float bu = fract(u / 3.6);
        float inside = smoothstep(0.10, 0.14, bu) * (1.0 - smoothstep(0.86, 0.90, bu))
                     * smoothstep(0.12, 0.17, w) * (1.0 - smoothstep(0.80, 0.85, w));
        float fine = lmFade(u, 0.9);
        float lattice = max(lmLine(u, 0.6, 0.09), lmLine(w * 8.0, 1.0, 0.14)) * fine;
        float rnd = hash12(vec2(bay + sd * 91.0, floor(P.y / 6.0)));
        float lit = rnd < 0.22 ? 0.10 : 0.40 + 0.75 * rnd;
        lit *= 0.93 + 0.07 * sin(uTime * 5.0 + rnd * 40.0);
        c = mix(vec3(0.28, 0.022, 0.012), vec3(0.12, 0.05, 0.02), inside);
        vec3 glow = vec3(1.0, 0.48, 0.15) * (1.25 - 0.8 * abs(w - 0.45)) * lit * 2.2;
        float f2 = lmFade(u, 3.6);
        lmE = mix(vec3(1.0, 0.48, 0.17) * 0.85, glow * inside * (1.0 - 0.72 * lattice), f2);
        c = mix(vec3(0.2, 0.03, 0.015), c, f2);
        lmR = 0.45;
      } else if (m == 6) {                // paper lanterns
        c = vec3(0.35, 0.02, 0.008);
        float rib = 0.75 + 0.25 * cos(u * 6.28318 * 10.0);
        float fl = 0.9 + 0.1 * sin(uTime * 7.0 + sd * 40.0 + P.x * 0.7);
        lmE = vec3(1.0, 0.27, 0.055) * 4.6 * fl * mix(0.9, rib * (1.2 - abs(w - 0.5)), lmFade(u * 10.0, 1.0));
      } else if (m == 7) {                // dark timber
        c = vec3(0.095, 0.042, 0.018) * (0.7 + 0.6 * grime);
        c *= 1.0 - 0.35 * lmLine(w, 0.7, 0.09);
        lmR = 0.55;
      } else if (m == 9 || m == 15 || m == 16) {   // battened sails; w = metres up
        c = m == 9 ? vec3(0.34, 0.030, 0.016) : m == 15 ? vec3(0.42, 0.16, 0.025) : vec3(0.34, 0.23, 0.12);
        c *= 0.75 + 0.45 * noise2(vec2(u * 0.55, w * 0.22) + sd * 31.0);
        c *= 1.0 - 0.7 * lmLine(w, 2.1, 0.40);
        c *= 1.0 - 0.3 * lmLine(u, 3.4, 0.18);
        vec3 V = normalize(P - cameraPosition);
        lmE = c * vec3(1.6, 1.0, 0.55) * pow(max(dot(V, uSunDir), 0.0), 3.0) * 1.7;
        lmR = 0.85;
      } else if (m == 10) {               // island rock
        c = vec3(0.20, 0.165, 0.135) * (0.55 + 0.9 * noise3(vec3(P.x * 0.22, P.y * 0.07, P.z * 0.22)));
        c = mix(c, vec3(0.05, 0.10, 0.035), smoothstep(0.55, 0.9, vWN.y) * smoothstep(0.3, 0.65, noise3(P * 0.13)));
        c *= 0.35 + 0.65 * smoothstep(0.1, 2.2, P.y);
        lmR = 0.9;
      } else if (m == 11) {               // pine foliage
        c = vec3(0.022, 0.085, 0.038) * (0.5 + 1.2 * noise3(P * 0.9));
        lmR = 0.8;
      } else if (m == 12) {               // flaming pearl
        c = vec3(1.0, 0.7, 0.3);
        lmE = vec3(1.0, 0.70, 0.30) * 9.0;
      } else if (m == 13) {               // painted dougong frieze
        float k = floor(u / 1.7);
        float t = fract(u / 1.7);
        vec3 a = mod(k, 2.0) < 0.5 ? vec3(0.012, 0.16, 0.20) : vec3(0.015, 0.05, 0.22);
        float f = lmFade(u, 1.7);
        c = mix(vec3(0.12, 0.10, 0.11), a, f);
        float diamond = 1.0 - smoothstep(0.22, 0.3, abs(t - 0.5) + abs(fract(w / 1.1) - 0.5) * 0.5);
        c = mix(c, vec3(0.75, 0.45, 0.08), max(diamond, lmLine(u, 1.7, 0.16)) * f);
        lmR = 0.4; lmM = 0.15;
        lmE = c * 0.10;
      } else if (m == 14) {
        c = vec3(0.015, 0.008, 0.007); lmE = vec3(0.10, 0.04, 0.012);
      } else if (m == 18) {               // bridge deck paving; u = metres across, w = metres along
        float mid = abs(u - sd);
        c = vec3(0.40, 0.34, 0.28) * (0.75 + 0.5 * grime);
        c *= 0.86 + 0.26 * hash12(floor(vec2(u / 3.2, w / 4.4))) * lmFade(w, 4.4);
        c *= 1.0 - 0.4 * max(lmLine(u, 3.2, 0.2), lmLine(w, 4.4, 0.2));
        float lane = 1.0 - smoothstep(4.0, 4.4, mid);
        c = mix(c, vec3(0.30, 0.035, 0.02) * (0.8 + 0.4 * grime), lane);
        float edge = 1.0 - smoothstep(0.3, 0.8, abs(mid - 4.6));
        float edge2 = 1.0 - smoothstep(0.2, 0.7, abs(mid - 10.5));
        c = mix(c, vec3(0.95, 0.60, 0.18), max(edge, edge2 * 0.8));
        float med = 1.0 - smoothstep(2.0, 2.6, abs(mid) + abs(fract(w / 22.0) - 0.5) * 22.0 * 0.7);
        c = mix(c, vec3(0.95, 0.62, 0.2), med);
        lmE = vec3(0.12, 0.06, 0.012) * max(edge, med);
        lmR = 0.45;
      } else if (m == 17) {               // blossom
        c = vec3(0.80, 0.26, 0.36) * (0.6 + 0.8 * noise3(P * 0.8));
        lmE = c * 0.12; lmR = 0.8;
      }
      // water gate towers: the sun stands behind the lens there, so the storeys need the shade under their eaves
      if ((m == 0 || m == 5 || m == 13 || m == 7 || m == 14) && P.y > 20.0 && P.y < 76.2 && abs(P.z - ${WORLD.quayZ.toFixed(1)}) < 20.0) {
        float ax = abs(P.x - ${gateX.toFixed(2)});
        if (ax > 22.0 && ax < 59.0) {
          float eave = P.y < 34.2 ? 34.2 : P.y < 45.2 ? 45.2 : P.y < 56.2 ? 56.2 : 76.0;
          float shade = smoothstep(5.2, 0.6, eave - P.y);
          float rise = 0.70 + 0.30 * smoothstep(24.0, 70.0, P.y);
          c *= (1.0 - 0.72 * shade) * rise * 0.85;
          lmE *= (1.0 - 0.55 * shade) * (m == 5 ? 0.88 : 1.0);
        }
      }
      diffuseColor.rgb = c;
    }`,
    surface: 'roughnessFactor = lmR; metalnessFactor = lmM;',
    emissive: 'totalEmissiveRadiance += lmE;',
  });
}

// ------------------------------------------------------------------ roofs
const ctr = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
/** One slope of a Chinese roof: concave profile, upturned flaring corners, soffit and gilded eave. */
function roofFace(K, c, IA, IB, OA, OB, yEave, H, up, m, nu = 8, nv = 5, o = {}) {
  const flare = o.flare ?? 0.075, th = o.th ?? Math.max(0.35, H * 0.07);
  const P = (u, v) => {
    const k = Math.pow(Math.abs(2 * u - 1), 3.2);
    const I = L2(IA, IB, u), O = L2(OA, OB, u), p = L2(I, O, v);
    const f = flare * k * v * v;
    return [p[0] + (p[0] - c[0]) * f, yEave + H * Math.pow(1 - v, 1.85) + up * k * Math.pow(v, 2.4), p[1] + (p[1] - c[1]) * f];
  };
  const width = Math.hypot(OB[0] - OA[0], OB[1] - OA[1]);
  const slope = Math.hypot(H, Math.hypot(ctr(OA, OB)[0] - ctr(IA, IB)[0], ctr(OA, OB)[1] - ctr(IA, IB)[1]));
  const top = [], bot = [];
  for (let j = 0; j <= nv; j++) {
    const v = j / nv, rt = [], rb = [];
    for (let i = 0; i <= nu; i++) {
      const u = i / nu, p = P(u, v);
      const du = sub(P(Math.min(1, u + 1e-3), v), P(Math.max(0, u - 1e-3), v));
      const dv = sub(P(u, Math.min(1, v + 1e-3)), P(u, Math.max(0, v - 1e-3)));
      let n = norm(cross(du, dv));
      if (!(n[1] >= 0)) n = [-n[0], -n[1], -n[2]];
      if (!isFinite(n[0])) n = [0, 1, 0];
      const uu = (u - 0.5) * width, ww = v * slope;
      rt.push(K.v(p, n, m, uu, ww));
      rb.push(K.v([p[0], p[1] - th * (0.35 + 0.65 * v), p[2]], [-n[0], -n[1], -n[2]], o.soffit ?? WOOD, uu, ww));
    }
    top.push(rt); bot.push(rb);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    K.q(top[j][i], top[j][i + 1], top[j + 1][i + 1], top[j + 1][i]);
    if (o.under !== false) K.q(bot[j][i], bot[j][i + 1], bot[j + 1][i + 1], bot[j + 1][i]);
  }
  // gilded fascia along the eave
  for (let i = 0; i < nu; i++) {
    const a = P(i / nu, 1), b = P((i + 1) / nu, 1), t2 = th * 1.15;
    const out = [(a[0] + b[0]) / 2 - c[0], 0, (a[2] + b[2]) / 2 - c[1]];
    K.quad([a[0], a[1] - t2, a[2]], [b[0], b[1] - t2, b[2]], [b[0], b[1] + 0.06, b[2]], [a[0], a[1] + 0.06, a[2]], out, o.fascia ?? GOLD);
  }
  return P;
}
/** ridge along a slope's side edge, finishing in an upswept tip */
function cornerRidge(K, P, u, c, rad, m, seg = 8) {
  const pts = [];
  for (let j = 0; j <= seg; j++) { const p = P(u, j / seg); pts.push([p[0], p[1] + rad * 0.6, p[2]]); }
  const e = pts[pts.length - 1], d = norm([e[0] - c[0], 0, e[2] - c[1]]);
  pts.push([e[0] + d[0] * rad * 2.6, e[1] + rad * 1.5, e[2] + d[2] * rad * 2.6]);
  pts.push([e[0] + d[0] * rad * 3.8, e[1] + rad * 4.2, e[2] + d[2] * rad * 3.8]);
  K.tube(pts, rad, m, 5, rad * 0.55);
}
function polyRoof(K, cx, cz, yEave, H, rIn, rOut, sides, rot, up, tile, o = {}) {
  const c = [cx, cz], tips = [];
  for (let i = 0; i < sides; i++) {
    const a = rot + i / sides * TAU, b = rot + (i + 1) / sides * TAU;
    const pt = (ang, r) => [cx + Math.cos(ang) * r, cz + Math.sin(ang) * r];
    const P = roofFace(K, c, pt(a, rIn), pt(b, rIn), pt(a, rOut), pt(b, rOut), yEave, H, up, tile, o.nu ?? 8, o.nv ?? 5, o);
    cornerRidge(K, P, 0, c, o.ridge ?? Math.max(0.25, rOut * 0.016), o.ridgeMat ?? GOLD, o.nv ?? 5);
    tips.push(P(0, 1));
  }
  return tips;
}
/** Hip roof over a rectangle half-width w (local x) and half-depth d, with a main ridge. */
function hipRoof(K, cx, cz, yEave, H, w, d, rot, up, tile, o = {}) {
  const co = Math.cos(rot), s = Math.sin(rot);
  const at = (x, z) => [cx + x * co + z * s, cz - x * s + z * co];
  const rh = Math.max(0, w - d * (o.hip ?? 0.8));
  const c = [cx, cz], A = at(-w, -d), B = at(w, -d), C = at(w, d), D = at(-w, d), R0 = at(-rh, 0), R1 = at(rh, 0);
  const faces = [[R0, R1, D, C], [R1, R0, B, A], [R1, R1, C, B], [R0, R0, A, D]];
  const tips = [], rr = o.ridge ?? Math.max(0.28, d * 0.045);
  for (const [ia, ib, oa, ob] of faces) {
    const P = roofFace(K, c, ia, ib, oa, ob, yEave, H, up, tile, o.nu ?? 8, o.nv ?? 5, o);
    cornerRidge(K, P, 0, c, rr, GOLD, o.nv ?? 5);
    tips.push(P(0, 1));
  }
  // main ridge with owl-tail ornaments
  K.box(cx, yEave + H - rr, cz, rh * 2 + rr * 2, rr * 2.4, rr * 2.2, o.ridgeTop ?? GOLD, rot);
  for (const sg of [-1, 1]) {
    const p0 = at(sg * rh, 0), p1 = at(sg * (rh + rr * 1.5), 0), p2 = at(sg * (rh + rr * 0.2), 0);
    K.tube([[p0[0], yEave + H, p0[1]], [p1[0], yEave + H + rr * 3.5, p1[1]], [p2[0], yEave + H + rr * 5.5, p2[1]]], rr * 1.1, GOLD, 5, rr * 0.35);
  }
  return tips;
}

// ------------------------------------------------------------------ small furniture
function lantern(K, x, y, z, r, nu = 7, nv = 5) {
  K.seed = (Math.abs(x * 13.1 + y * 7.7 + z * 3.3) % 97) / 97;
  K.sphere(x, y, z, r, LANTERN, nu, nv, 1.12);
  K.cyl(x, y + r * 1.0, z, r * 0.45, r * 0.45, r * 0.35, 6, GOLD, true);
  K.cyl(x, y - r * 1.35, z, r * 0.4, r * 0.4, r * 0.3, 6, GOLD);
}
function balustrade(K, pts, y, spacing, o = {}) {
  const h = o.h ?? 2.4;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < 0.1) continue;
    const rot = Math.atan2(-dz, dx), n = Math.max(1, Math.round(len / spacing));
    for (let k = 0; k <= n; k++) {
      const x = a[0] + dx * k / n, z = a[1] + dz * k / n;
      K.box(x, y, z, h * 0.28, h * 1.1, h * 0.28, o.post ?? MARBLE, rot);
      if (o.lanternEvery && k % o.lanternEvery === 0 && k < n) lantern(K, x, y + h * 1.1 + h * 0.5, z, h * 0.32, 6, 4);
    }
    K.box((a[0] + b[0]) / 2, y + h * 0.78, (a[1] + b[1]) / 2, len, h * 0.16, h * 0.18, o.rail ?? MARBLE, rot);
    K.box((a[0] + b[0]) / 2, y + h * 0.18, (a[1] + b[1]) / 2, len, h * 0.42, h * 0.1, o.panel ?? o.rail ?? MARBLE, rot);
  }
}
const ngon = (cx, cz, r, n, rot) => Array.from({ length: n + 1 }, (_, i) => [cx + Math.cos(rot + i / n * TAU) * r, cz + Math.sin(rot + i / n * TAU) * r]);

function pine(K, x, y, z, h, r) {
  const lean = (r() - 0.5) * h * 0.5, lz = (r() - 0.5) * h * 0.5;
  const trunk = [[x, y, z], [x + lean * 0.4, y + h * 0.4, z + lz * 0.2], [x + lean * 0.3, y + h * 0.7, z + lz * 0.6], [x + lean, y + h, z + lz]];
  K.tube(trunk, h * 0.05, WOOD, 5, h * 0.015);
  const pads = 3 + (r() * 3 | 0);
  for (let i = 0; i < pads; i++) {
    const k = 0.45 + 0.55 * i / (pads - 1), px = x + lean * k + (r() - 0.5) * h * 0.55, pz = z + lz * k + (r() - 0.5) * h * 0.55;
    K.sphere(px, y + h * k + (r() - 0.5) * h * 0.1, pz, h * (0.2 + r() * 0.14) * (1.15 - k * 0.4), LEAF, 7, 4, 0.34);
  }
}
function blossomTree(K, x, y, z, h, r) {
  K.tube([[x, y, z], [x + (r() - 0.5) * h * 0.2, y + h * 0.45, z + (r() - 0.5) * h * 0.2], [x + (r() - 0.5) * h * 0.4, y + h * 0.7, z]], h * 0.06, WOOD, 5, h * 0.025);
  for (let i = 0; i < 5; i++)
    K.sphere(x + (r() - 0.5) * h * 0.8, y + h * (0.65 + r() * 0.35), z + (r() - 0.5) * h * 0.8, h * (0.2 + r() * 0.12), BLOSSOM, 7, 5, 0.7);
}

/** hall: stone plinth, red columns, lit lattice walls, painted frieze, one or two hip roofs */
function hall(K, cx, y, cz, w, d, h, rot, o = {}) {
  const co = Math.cos(rot), s = Math.sin(rot);
  const at = (x, z) => [cx + x * co + z * s, cz - x * s + z * co];
  const roof = o.roof ?? JADE;
  K.box(cx, y, cz, w * 2 + 3, 2, d * 2 + 3, MARBLE, rot);
  K.box(cx, y + 2, cz, w * 1.82, h, d * 1.75, WINDOW, rot);
  const nx = Math.max(2, Math.round(w * 2 / 6)), cr = o.col ?? Math.max(0.35, h * 0.05);
  for (let i = 0; i <= nx; i++) for (const side of [-1, 1]) {
    const p = at(-w + 2 * w * i / nx, side * d);
    K.cyl(p[0], y + 2, p[1], cr, cr, h, 7, RED);
  }
  for (const side of [-1, 1]) { const p = at(side * w, 0); K.cyl(p[0], y + 2, p[1], cr, cr, h, 7, RED); }
  K.box(cx, y + 2 + h, cz, w * 2.06, h * 0.16, d * 2.06, FRIEZE, rot);
  let ye = y + 2 + h * 1.12;
  const H = o.H ?? Math.max(3, d * 0.75), up = H * 0.34;
  if (o.double) {
    hipRoof(K, cx, cz, ye, H * 0.6, w + d * 0.45, d * 1.55, rot, up * 0.8, roof, o);
    K.box(cx, ye + H * 0.2, cz, w * 1.55, h * 0.6, d * 1.35, WINDOW, rot);
    K.box(cx, ye + H * 0.2 + h * 0.6, cz, w * 1.62, h * 0.12, d * 1.42, FRIEZE, rot);
    ye += H * 0.2 + h * 0.72;
  }
  const tips = hipRoof(K, cx, cz, ye, H, w + d * 0.34, d * 1.38, rot, up, roof, o);
  if (o.lanterns !== false) for (const t of tips) lantern(K, t[0], t[1] - h * 0.22, t[2], Math.max(0.5, h * 0.085), 6, 4);
  return ye + H;
}

/** tiered pagoda. tiers: [{h, r}] from the bottom. Returns the top height. */
function pagoda(K, cx, y0, cz, tiers, o = {}) {
  const sides = o.sides ?? 8, rot = o.rot ?? Math.PI / sides, roof = o.roof ?? JADE, detail = o.detail ?? 1;
  let y = y0;
  for (let i = 0; i < tiers.length; i++) {
    const { h, r } = tiers[i], last = i === tiers.length - 1;
    const wallH = h * 0.6, rOut = r * 1.30 + (o.eave ?? h * 0.14), nextR = last ? r * 0.08 : tiers[i + 1].r;
    K.seed = (i * 0.37 + cx * 0.011) % 1;
    K.prism(cx, y, cz, r, wallH, sides, rot, WINDOW, false);
    const cr = Math.max(0.3, r * 0.034);
    for (let k = 0; k < sides; k++) {
      const a = rot + k / sides * TAU;
      K.cyl(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, cr * 1.4, cr * 1.4, wallH, 7, RED);
      if (detail > 0) {
        const b = rot + (k + 0.5) / sides * TAU, ra = r * Math.cos(Math.PI / sides);
        for (const off of [-0.17, 0.17]) {
          const t = off * 2 * r * Math.sin(Math.PI / sides);
          K.cyl(cx + Math.cos(b) * (ra + 0.1) - Math.sin(b) * t, y, cz + Math.sin(b) * (ra + 0.1) + Math.cos(b) * t, cr * 0.7, cr * 0.7, wallH, 5, RED);
        }
      }
    }
    // balcony
    const br = r * 1.14 + 1;
    K.prism(cx, y - h * 0.025, cz, br, h * 0.045, sides, rot, WOOD);
    if (detail > 0) balustrade(K, ngon(cx, cz, br - 0.4, sides, rot), y + h * 0.02, Math.max(2.5, r * 0.16), { h: Math.max(1.2, h * 0.085), post: RED, rail: GOLD, panel: RED });
    // bracket frieze and brackets
    K.prism(cx, y + wallH, cz, r * 1.04, h * 0.09, sides, rot, FRIEZE, false);
    K.prism(cx, y + wallH + h * 0.09, cz, r * 1.13, h * 0.035, sides, rot, GOLD, true);
    if (detail > 1) for (let k = 0; k < sides; k++) {
      const a = rot + k / sides * TAU, b = rot + (k + 1) / sides * TAU;
      for (let j = 0; j < 7; j++) {
        const t = (j + 0.5) / 7;
        const x = lerp(Math.cos(a), Math.cos(b), t) * r * 1.1, z = lerp(Math.sin(a), Math.sin(b), t) * r * 1.1;
        K.box(cx + x, y + wallH + h * 0.02, cz + z, r * 0.05, h * 0.075, r * 0.12, j % 2 ? FRIEZE : RED, -(a + b) / 2 + Math.PI / 2);
      }
    }
    const roofY = y + wallH + h * 0.115, H = last ? h * (o.capH ?? 0.8) : h * 0.37;
    const tips = polyRoof(K, cx, cz, roofY, H, last ? r * 0.06 : nextR * 0.98, rOut, sides, rot, Math.max(1, h * 0.14), last && o.topRoof != null ? o.topRoof : roof,
      { nu: detail > 1 ? 10 : 6, nv: detail > 1 ? 7 : 4 });
    const lr = Math.max(0.55, h * (detail > 1 ? 0.062 : 0.075));
    for (let k = 0; k < sides; k++) {
      const t = tips[k];
      lantern(K, t[0], t[1] - lr * 2.6, t[2], lr, detail > 1 ? 8 : 6, detail > 1 ? 6 : 4);
      if (detail > 1) {
        K.box(t[0], t[1] - lr * 1.4, t[2], 0.18, lr * 1.2, 0.18, GOLD);
        const u = tips[(k + 1) % sides];
        for (const q of [0.33, 0.67]) lantern(K, lerp(t[0], u[0], q) * 0.985 + cx * 0.015, lerp(t[1], u[1], q) - (o.up ?? 0) - h * 0.2, lerp(t[2], u[2], q) * 0.985 + cz * 0.015, lr * 0.62, 6, 4);
      }
    }
    y += h;
    if (last) y = roofY + H;
  }
  // finial: spire, rings and flaming pearl
  const F = o.finial ?? tiers[tiers.length - 1].h * 0.9;
  K.cyl(cx, y - F * 0.05, cz, F * 0.07, F * 0.05, F * 0.16, 8, GOLD, true);
  K.cyl(cx, y, cz, F * 0.022, F * 0.012, F * 0.85, 6, GOLD);
  for (let i = 0; i < 9; i++) {
    const yy = y + F * (0.2 + i * 0.058), rr = F * (0.085 - i * 0.0055);
    K.tube(ngon(cx, cz, rr, 10, 0).map(p => [p[0], yy, p[1]]), F * 0.01, GOLD, 4);
  }
  K.sphere(cx, y + F * 0.87, cz, F * 0.058, PEARL, 10, 8);
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * TAU, c = Math.cos(a), s = Math.sin(a), rr = F * 0.06;
    K.tube([[cx + c * rr, y + F * 0.84, cz + s * rr], [cx + c * rr * 1.9, y + F * 0.9, cz + s * rr * 1.9], [cx + c * rr * 1.4, y + F * 1.0, cz + s * rr * 1.4]], F * 0.009, GOLD, 4, F * 0.002);
  }
  return y + F;
}
const taperTiers = (n, h0, h1, r0, r1, e = 0.9) => Array.from({ length: n }, (_, i) => {
  const k = n > 1 ? i / (n - 1) : 0;
  return { h: lerp(h0, h1, k), r: lerp(r0, r1, Math.pow(k, e)) };
});

// ------------------------------------------------------------------ 1. the grand pagoda
function grandPagoda(K) {
  const { x: cx, z: cz, base } = WORLD.grandPagoda;
  const rot = Math.PI / 8, r = rng(11);
  const levels = [[100, 10], [66, 10], [56, 10]];
  let y = base;
  for (let li = 0; li < 3; li++) {
    const [rad, h] = levels[li];
    K.prism(cx, y, cz, rad, h, 8, rot, MARBLE, true);
    K.prism(cx, y + h - 1.4, cz, rad + 0.9, 1.4, 8, rot, MARBLE, true);
    K.prism(cx, y + h * 0.42, cz, rad + 0.35, h * 0.18, 8, rot, FRIEZE, false);
    const top = y + h, ap = rad * Math.cos(Math.PI / 8);
    // grand stairs on the four cardinal faces
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2, c = Math.cos(a), s = Math.sin(a), steps = 14, run = li === 0 ? 7 : 8;
      for (let j = 0; j < steps; j++) {
        const d = ap + (steps - j - 0.5) * run / steps;
        K.box(cx + c * d, y, cz + s * d, run / steps + 0.1, h * (j + 1) / steps, 15, MARBLE, -a);
      }
      for (const side of [-8.4, 8.4]) for (let j = 0; j <= 4; j++) {
        const d = ap + run * (1 - j / 4);
        const px = cx + c * d - s * side, pz = cz + s * d + c * side;
        K.box(px, y, pz, 1, h * j / 4 + 2.6, 1, MARBLE, -a);
        lantern(K, px, y + h * j / 4 + 3.4, pz, 0.75, 6, 4);
      }
    }
    const ring = ngon(cx, cz, rad - 0.8, 8, rot);
    for (let i = 0; i < 8; i++) {   // leave the stair heads open
      const a = ring[i], b = ring[i + 1], mid = Math.atan2((a[1] + b[1]) / 2 - cz, (a[0] + b[0]) / 2 - cx);
      const cardinal = Math.abs(Math.sin(mid * 2)) < 0.2;
      if (cardinal) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]), k = 0.5 - 8.4 / len;
        balustrade(K, [a, L2(a, b, k)], top, 4, { h: 2.4, lanternEvery: 2 });
        balustrade(K, [L2(a, b, 1 - k), b], top, 4, { h: 2.4, lanternEvery: 2 });
      } else balustrade(K, [a, b], top, 4, { h: 2.4, lanternEvery: 2 });
    }
    y = top;
  }
  // halls and blossom gardens on the lower terrace, diagonals
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + k * Math.PI / 2, d = 82;
    const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
    hall(K, x, base + 10, z, 13, 7.5, 9, -a + Math.PI / 2, { roof: YELLOW, double: true, H: 6 });
    for (const off of [-0.27, 0.27]) blossomTree(K, cx + Math.cos(a + off) * 84, base + 10, cz + Math.sin(a + off) * 84, 11, r);
  }
  const tiers = taperTiers(13, 29, 21.2, 43, 19, 0.92);
  pagoda(K, cx, y, cz, tiers, { sides: 8, rot, roof: JADE, topRoof: YELLOW, detail: 2, eave: 4.5, capH: 0.95, finial: 58 });
  KEEPOUT.push({ x: cx, z: cz, r: 112 });
}

// ------------------------------------------------------------------ 2. the great bridges
function pathAtZ(z, t0, t1) {
  for (let t = t0; t < t1; t += 0.01) { const p = choreo.stateAt(t).head.p; if (p[2] <= z) return p; }
  return [0, 0, z];
}

/** A stone arch span with open spandrels. */
function archSpan(K, z, xa, xb, spring, crown, deckY, thick, width, o = {}) {
  const mid = (xa + xb) / 2, a = (xb - xa) / 2, rise = crown - spring, ringT = o.ringT ?? Math.max(3, a * 0.055);
  const yi = x => spring + rise * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(x - mid) / a, 2)), o.pow ?? 0.55);
  const yo = x => Math.min(yi(x) + ringT, deckY(x) - thick);
  const hw = width / 2, N = Math.max(24, Math.round(a / 2.5));
  // small relief arches through the haunches
  const holes = [];
  for (const sg of [-1, 1]) {
    let hx = mid + sg * a * 0.80, rr = a * 0.13;
    for (let i = 0; i < 2; i++) {
      const top = deckY(hx) - thick - 1.5, bottom = yo(hx) + 2;
      const rad = Math.min(rr, (top - bottom) * 0.46);
      if (rad > 2) holes.push({ x: hx, y: top - rad, r: rad });
      hx -= sg * (rr * 1.25 + a * 0.085); rr *= 0.72;
    }
  }
  const spans = x => {   // vertical solid intervals of the spandrel at x
    let list = [[yo(x), deckY(x) - thick]];
    for (const h of holes) {
      const dx = x - h.x;
      if (Math.abs(dx) >= h.r) continue;
      const k = Math.sqrt(h.r * h.r - dx * dx), lo = h.y - k, hi = h.y + k;
      const next = [];
      for (const [b, t] of list) {
        if (hi <= b || lo >= t) { next.push([b, t]); continue; }
        if (lo > b) next.push([b, lo]);
        if (hi < t) next.push([hi, t]);
      }
      list = next;
    }
    return list;
  };
  const xs = [];
  for (let i = 0; i <= N; i++) xs.push(xa + (xb - xa) * i / N);
  for (const h of holes) for (let i = 0; i <= 14; i++) xs.push(h.x - h.r * Math.cos(i / 14 * Math.PI));
  xs.sort((p, q) => p - q);
  const uniq = xs.filter((x, i) => i === 0 || x - xs[i - 1] > 0.05);
  for (let i = 0; i < uniq.length - 1; i++) {
    const x0 = uniq[i], x1 = uniq[i + 1], xm = (x0 + x1) / 2;
    const mids = spans(xm);
    for (const [bm, tm] of mids) {
      const pick = x => {   // find the interval at x that corresponds to the one at xm
        const l = spans(x);
        let best = l[0], bd = 1e9;
        for (const iv of l) { const d = Math.abs((iv[0] + iv[1]) / 2 - (bm + tm) / 2); if (d < bd) { bd = d; best = iv; } }
        return best || [bm, tm];
      };
      const e = 0.001, I0 = pick(x0 + e), I1 = pick(x1 - e);
      for (const sg of [-1, 1]) {
        const zz = z + sg * hw;
        K.quad([x0, I0[0], zz], [x1, I1[0], zz], [x1, I1[1], zz], [x0, I0[1], zz], [0, 0, sg], o.face ?? STONE);
      }
    }
    // arch ring (voussoirs) and soffit
    for (const sg of [-1, 1]) {
      const zz = z + sg * (hw + 1.0);
      K.quad([x0, yi(x0), zz], [x1, yi(x1), zz], [x1, yo(x1), zz], [x0, yo(x0), zz], [0, 0, sg], MARBLE,
        [[0, x0 * 0.8], [1, x1 * 0.8], [1, x1 * 0.8], [0, x0 * 0.8]]);
    }
    K.quad([x0, yi(x0), z - hw - 1], [x1, yi(x1), z - hw - 1], [x1, yi(x1), z + hw + 1], [x0, yi(x0), z + hw + 1], [0, -1, 0], STONE,
      [[0, x0], [0, x1], [width, x1], [width, x0]]);
    K.quad([x0, yo(x0), z - hw - 1], [x1, yo(x1), z - hw - 1], [x1, yo(x1), z - hw], [x0, yo(x0), z - hw], [0, 1, 0], MARBLE);
    K.quad([x0, yo(x0), z + hw], [x1, yo(x1), z + hw], [x1, yo(x1), z + hw + 1], [x0, yo(x0), z + hw + 1], [0, 1, 0], MARBLE);
  }
  // reveals inside the little openings
  for (const h of holes) {
    const M = 20;
    for (let i = 0; i < M; i++) {
      const p = j => [h.x + Math.cos(j / M * TAU) * h.r, h.y + Math.sin(j / M * TAU) * h.r];
      const a0 = p(i), a1 = p(i + 1), cm = [h.x - (a0[0] + a1[0]) / 2, h.y - (a0[1] + a1[1]) / 2, 0];
      K.quad([a0[0], a0[1], z - hw], [a1[0], a1[1], z - hw], [a1[0], a1[1], z + hw], [a0[0], a0[1], z + hw], cm, STONE);
    }
    for (const sg of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= M; i++) pts.push([h.x + Math.cos(i / M * TAU) * h.r, h.y + Math.sin(i / M * TAU) * h.r, z + sg * (hw + 0.2)]);
      K.tube(pts, Math.max(0.5, h.r * 0.07), MARBLE, 4);
    }
  }
  // gilded line following the extrados, lanterns swinging beneath the arch faces
  for (const sg of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 28; i++) { const x = xa + (xb - xa) * i / 28; pts.push([x, yo(x) + 0.3, z + sg * (hw + 1.2)]); }
    K.tube(pts, Math.max(0.4, ringT * 0.11), GOLD, 4);
  }
  // a necklace of lanterns tracing the intrados on both faces
  const lr = o.lantern ?? Math.max(0.8, ringT * 0.2), arc = Math.PI * Math.sqrt((a * a + rise * rise) / 2);
  const count = Math.max(6, Math.round(arc / (lr * 8)));
  for (let i = 1; i < count; i++) {
    const x = mid - a * Math.cos(i / count * Math.PI), y = yi(x) - lr * 1.5;
    if (y < 4) continue;
    for (const sg of [-1, 1]) lantern(K, x, y, z + sg * (hw + 1.1), lr, 6, 4);
  }
}

/** deck slab, cornice, balustrades with lanterns, following deckY(x) */
function bridgeDeck(K, z, x0, x1, deckY, thick, width, o = {}) {
  const N = Math.round((x1 - x0) / 7), hw = width / 2 + 2;
  for (let i = 0; i < N; i++) {
    const a = x0 + (x1 - x0) * i / N, b = x0 + (x1 - x0) * (i + 1) / N, ya = deckY(a), yb = deckY(b);
    K.seed = hw;      // paving shader reads the deck centre line from here
    K.quad([a, ya, z - hw], [b, yb, z - hw], [b, yb, z + hw], [a, ya, z + hw], [0, 1, 0], PAVING, [[0, a], [0, b], [hw * 2, b], [hw * 2, a]]);
    K.seed = 0.5;
    K.quad([a, ya - thick, z - hw], [b, yb - thick, z - hw], [b, yb - thick, z + hw], [a, ya - thick, z + hw], [0, -1, 0], WOOD, [[0, a], [0, b], [width, b], [width, a]]);
    for (const sg of [-1, 1]) {
      const zz = z + sg * hw;
      K.quad([a, ya - thick, zz], [b, yb - thick, zz], [b, yb, zz], [a, ya, zz], [0, 0, sg], MARBLE);
      K.quad([a, ya - thick * 0.72, zz + sg * 0.15], [b, yb - thick * 0.72, zz + sg * 0.15], [b, yb - thick * 0.28, zz + sg * 0.15], [a, ya - thick * 0.28, zz + sg * 0.15], [0, 0, sg], FRIEZE,
        [[a, 0], [b, 0], [b, 1], [a, 1]]);
    }
  }
  const h = o.rail ?? 3, step = o.step ?? 7;
  const n = Math.round((x1 - x0) / step);
  for (const sg of [-1, 1]) {
    const zz = z + sg * (hw - 0.6);
    for (let i = 0; i <= n; i++) {
      const x = x0 + (x1 - x0) * i / n, y = deckY(x);
      K.box(x, y, zz, h * 0.3, h * 1.15, h * 0.3, MARBLE);
      if (i % 3 === 0) {
        K.box(x, y + h, zz, 0.45, h * 1.4, 0.45, RED);
        lantern(K, x, y + h * 2.55, zz + sg * 0.9, h * 0.44, 7, 5);
      }
      if (i % 2 === 1) lantern(K, x, y - thick - h * 0.7, z + sg * hw, h * 0.34, 6, 4);   // hung under the cornice
    }
    for (let i = 0; i < n; i++) {
      const a = x0 + (x1 - x0) * i / n, b = x0 + (x1 - x0) * (i + 1) / n;
      for (const k of [0.82, 0.34]) K.tube([[a, deckY(a) + h * k, zz], [b, deckY(b) + h * k, zz]], h * (k > 0.5 ? 0.11 : 0.2), MARBLE, 4);
    }
  }
}

/** gate tower straddling the deck: red piers, painted frieze, stacked hip roofs */
function deckTower(K, x, y, z, w, d, h, tiers, roof) {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) K.cyl(x + sx * w * 0.8, y, z + sz * d * 0.8, h * 0.06, h * 0.06, h, 8, RED);
  K.box(x, y + h * 0.72, z, w * 1.8, h * 0.28, d * 1.8, WINDOW);
  K.box(x, y + h, z, w * 2, h * 0.12, d * 2, FRIEZE);
  let yy = y + h * 1.14, ww = w, dd = d;
  for (let i = 0; i < tiers; i++) {
    const H = dd * 0.62;
    const tips = hipRoof(K, x, z, yy, H, ww * 1.45, dd * 1.5, 0, H * 0.42, roof, { nu: 7, nv: 4 });
    for (const t of tips) lantern(K, t[0], t[1] - h * 0.17, t[2], h * 0.065, 6, 4);
    yy += H * 0.55;
    if (i < tiers - 1) {
      ww *= 0.76; dd *= 0.8;
      K.box(x, yy, z, ww * 1.7, h * 0.48, dd * 1.7, WINDOW);
      K.box(x, yy + h * 0.48, z, ww * 1.86, h * 0.1, dd * 1.86, FRIEZE);
      yy += h * 0.6;
    }
  }
}

function bridgeDive(K) {            // z 2640: the soaring bridge on colossal piers
  const B = WORLD.bridges[0], z = B.z, px = pathAtZ(z, 4, 12)[0];
  const deck = x => B.y, thick = 11, width = 28, ground = WORLD.cityGroundY;
  const piers = [px - 150, px + 150];
  for (let x = px - 150 - 245; x > -860; x -= 245) piers.unshift(x);
  for (let x = px + 150 + 245; x < 860; x += 245) piers.push(x);
  const nodes = [-B.halfSpan, ...piers, B.halfSpan];
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i] + (i ? 16 : 22), b = nodes[i + 1] - (i < nodes.length - 2 ? 16 : 22);
    const half = (b - a) / 2, crown = B.y - thick - 4;
    archSpan(K, z, a, b, crown - half * 0.98, crown, deck, thick, width, { ringT: 7, pow: 0.55 });
  }
  const towers = [-B.halfSpan, ...piers, B.halfSpan];
  for (let i = 0; i < towers.length; i++) {
    const x = towers[i], end = i === 0 || i === towers.length - 1;
    const w = end ? 52 : 32, d = end ? 52 : 40, h = B.y - thick - ground;
    K.box(x, ground, z, w * 1.55, 34, d * 1.55, MARBLE, 0, 0.92);
    K.box(x, ground, z, w * 1.25, h, d * 1.15, STONE, 0, 0.8);
    // pilasters and roofed galleries up the shaft give the pier its scale
    for (let k = 1; k <= 5; k++) {
      const yy = ground + k * 122;
      if (yy > B.y - 90) break;
      const t = (yy - ground) / h, sw = w * 1.25 * (1 - 0.2 * t) / 2, sd = d * 1.15 * (1 - 0.2 * t) / 2;
      K.box(x, yy - 16, z, sw * 2 + 2.4, 13, sd * 2 + 2.4, WINDOW);
      K.box(x, yy - 3, z, sw * 2 + 3.5, 3, sd * 2 + 3.5, FRIEZE);
      hipRoof(K, x, z, yy, 9, sw + 8, sd + 8, 0, 4.5, JADE, { nu: 7, nv: 3, hip: 0.5 });
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      K.box(x + sx * w * 0.50, ground, z + sz * d * 0.46, 4.5, h * 0.985, 4.5, MARBLE, 0, 0.8);
    deckTower(K, x, B.y, z, end ? 20 : 12, end ? 20 : 13, end ? 32 : 21, end ? 3 : (Math.abs(x - px) < 200 ? 3 : 2), Math.abs(x - px) < 200 ? YELLOW : JADE);
    KEEPOUT.push({ x, z, r: w });
  }
  bridgeDeck(K, z, -B.halfSpan, B.halfSpan, deck, thick, width, { rail: 3.2, step: 8 });
}

function bridgeCity(K) {            // z 2060 over the lower city
  const B = WORLD.bridges[1], z = B.z, px = pathAtZ(z, 8, 14)[0];
  const deck = x => B.y, thick = 8, width = B.width, ground = WORLD.cityGroundY;
  const piers = [px - 108, px + 108];
  for (let x = px - 108 - 168; x > -560; x -= 168) piers.unshift(x);
  for (let x = px + 108 + 168; x < 560; x += 168) piers.push(x);
  const nodes = [-B.halfSpan, ...piers, B.halfSpan];
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i] + 11, b = nodes[i + 1] - 11, crown = B.y - thick - 3;
    const rise = Math.min((b - a) / 2 * 0.95, crown - ground - 30);
    archSpan(K, z, a, b, crown - rise, crown, deck, thick, width, { ringT: 5, pow: 0.52 });
  }
  for (let i = 0; i < nodes.length; i++) {
    const x = nodes[i], end = i === 0 || i === nodes.length - 1, w = end ? 30 : 20;
    K.box(x, ground, z, w * 1.5, 14, width * 1.65, MARBLE, 0, 0.9);
    K.box(x, ground, z, w * 1.12, B.y - thick - ground, width * 1.18, STONE, 0, 0.86);
    const my = ground + (B.y - ground) * 0.42;
    K.box(x, my - 8, z, w * 1.1, 7, width * 1.22, WINDOW);
    hipRoof(K, x, z, my, 5, w * 0.8, width * 0.85, 0, 3, JADE, { nu: 6, nv: 3, hip: 0.5 });
    const main = Math.abs(x - px) < 130;
    deckTower(K, x, B.y, z, end ? 13 : 8, end ? 13 : 9, end ? 20 : 15, main || end ? 3 : 1, main ? YELLOW : JADE);
    KEEPOUT.push({ x, z, r: w });
  }
  bridgeDeck(K, z, -B.halfSpan, B.halfSpan, deck, thick, width, { rail: 2.6, step: 6 });
}

function bridgeMoon(K) {            // z -470: the great moon bridge over the harbour
  const B = WORLD.bridges[2], z = B.z, px = pathAtZ(z, 28, 34)[0];
  const thick = 4.5, width = B.width;
  const deck = x => B.y - 40 * Math.pow(Math.min(1, Math.abs(x - px) / (B.halfSpan - Math.abs(px))), 1.7);
  const main = 96;
  const crown = B.y - thick - 2.5;
  archSpan(K, z, px - main, px + main, -9, crown, deck, thick, width, { ringT: 4.2, pow: 0.5 });
  for (const sg of [-1, 1]) {
    const widths = [78, 68, 62, 54];
    let x = px + sg * main;
    let end = sg < 0 ? -B.halfSpan : B.halfSpan;
    for (let i = 0; i < widths.length; i++) {
      const pierW = i === 0 ? 16 : 10;
      const a0 = x + sg * pierW, b0 = a0 + sg * widths[i];
      const a = Math.min(a0, b0), b = Math.max(a0, b0);
      const dmin = Math.min(deck(a), deck(b)) - thick - 2;
      archSpan(K, z, a, b, -3, Math.min(dmin, (b - a) * 0.5), deck, thick, width, { ringT: 2.6, pow: 0.5 });
      // pier with pointed cutwaters
      const mx = x + sg * pierW / 2, top = deck(mx) - thick;
      K.box(mx, -6, z, pierW, top + 6, width + 2, STONE);
      K.box(mx, -6, z, pierW * 0.72, 12, width + 15, STONE, 0, 0.8);
      for (const s2 of [-1, 1]) {
        K.box(mx, 6, z + s2 * (width / 2 + 3.4), pierW * 0.5, 2.5, 4, MARBLE);
        lantern(K, mx, 10.5, z + s2 * (width / 2 + 4.6), 1.5);
      }
      if (i === 0) deckTower(K, mx, deck(mx), z, 6.5, 8, 11, 2, JADE);
      x = b0;
    }
    // abutment and great end tower
    const a = Math.min(x, end), b = Math.max(x, end), mx = (a + b) / 2;
    K.box(mx, -6, z, b - a, deck(mx) - thick + 6, width + 8, STONE, 0, 0.94);
    deckTower(K, mx, deck(mx), z, 13, 12, 17, 3, JADE);
    KEEPOUT.push({ x: mx, z, r: Math.max(20, (b - a) / 2) });
  }
  bridgeDeck(K, z, -B.halfSpan, B.halfSpan, deck, thick, width, { rail: 2.2, step: 5.5 });
  // crowning pavilion at the top of the hump
  deckTower(K, px, deck(px), z, 15, 10, 12, 3, YELLOW);
}

// ------------------------------------------------------------------ 3. temples on the karst pillars
function pillarTemple(K, p, i) {
  const r = rng(100 + i * 7);
  const base = p.z < WORLD.quayZ ? WORLD.waterY : WORLD.cityGroundY;
  const top = base + p.h, R = p.r * 0.54, cx = p.x, cz = p.z;
  const sides = 8, rot = Math.PI / 8 + r() * 0.3;
  K.seed = r();
  K.prism(cx, top - 7, cz, R * 0.96, 9.5, 12, rot, MARBLE, true);
  K.prism(cx, top + 1.2, cz, R, 1.3, 12, rot, MARBLE, true);
  const y = top + 2.5;
  balustrade(K, ngon(cx, cz, R - 0.8, 12, rot), y, Math.max(4, R * 0.14), { h: Math.max(1.8, R * 0.05), post: RED, rail: GOLD, panel: RED, lanternEvery: 2 });
  const nTiers = Math.max(3, Math.min(7, Math.round(p.r / 22) + 2));
  const tr = R * 0.34, th = Math.max(7, R * 0.31);
  const roof = i % 3 === 0 ? YELLOW : JADE;
  if (p.r < 55) {
    pagoda(K, cx, y, cz, taperTiers(4, th * 1.25, th * 0.95, tr * 1.2, tr * 0.62), { sides: 6, rot: r(), roof, detail: 0 });
  } else {
    // main hall in front, pagoda behind, pavilions round the rim
    const a0 = Math.atan2(-cz, -cx) + (r() - 0.5);   // main hall looks toward the middle of the basin
    const bx = cx - Math.cos(a0) * R * 0.28, bz = cz - Math.sin(a0) * R * 0.28;
    K.prism(bx, y, bz, tr * 1.55, th * 0.35, 8, rot, MARBLE, true);
    pagoda(K, bx, y + th * 0.35, bz, taperTiers(nTiers, th * 1.15, th * 0.82, tr, tr * 0.55), { sides, rot, roof, topRoof: YELLOW, detail: 0, finial: th * 1.9 });
    hall(K, cx + Math.cos(a0) * R * 0.38, y, cz + Math.sin(a0) * R * 0.38, R * 0.27, R * 0.15, R * 0.17, -a0 + Math.PI / 2, { roof: roof === JADE ? YELLOW : JADE, double: true, nu: 6, nv: 4 });
    for (const off of [1.75, -1.75, 2.7, -2.7]) {
      const a = a0 + off, x = cx + Math.cos(a) * R * 0.72, z = cz + Math.sin(a) * R * 0.72;
      if (Math.abs(off) < 2) hall(K, x, y, z, R * 0.14, R * 0.11, R * 0.13, -a + Math.PI / 2, { roof: JADE, nu: 5, nv: 3 });
      else pagoda(K, x, y, z, taperTiers(2, R * 0.2, R * 0.17, R * 0.1, R * 0.075), { sides: 6, rot: a, roof: JADE, detail: 0 });
    }
  }
  // pines clinging to the rim and a few blossom crowns
  const nPine = Math.round(5 + p.r / 14);
  for (let k = 0; k < nPine; k++) {
    const a = r() * TAU, d = R * (0.84 + r() * 0.1), h = 6 + r() * Math.min(14, R * 0.22);
    if (k % 4 === 3) blossomTree(K, cx + Math.cos(a) * d, y, cz + Math.sin(a) * d, h * 0.8, r);
    else pine(K, cx + Math.cos(a) * (d + R * 0.12), top - 2 - r() * 6, cz + Math.sin(a) * (d + R * 0.12), h, r);
  }
  // hanging gallery stair that winds down the cliff on cantilever struts
  const dir = r() < 0.5 ? -1 : 1, start = r() * TAU, turn = 1.9 + r() * 0.8;
  const drop = Math.min(p.h * 0.45, p.r * 1.25), rad = p.r * 0.74;
  const steps = Math.max(18, Math.round(rad * turn / 4.2));
  let prev = null;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, a = start + dir * turn * t, rr = lerp(R + 0.5, rad, Math.min(1, t * 4)) + (r() - 0.5);
    const q = [cx + Math.cos(a) * rr, top + 1.5 - drop * t, cz + Math.sin(a) * rr];
    K.box(q[0], q[1] - 0.8, q[2], 6.5, 1, 5.2, WOOD, -a);
    if (prev) {
      K.tube([[prev[0] + Math.cos(a) * 3, prev[1] + 2.8, prev[2] + Math.sin(a) * 3], [q[0] + Math.cos(a) * 3, q[1] + 2.8, q[2] + Math.sin(a) * 3]], 0.35, RED, 4);
      K.tube([[prev[0], prev[1] - 0.6, prev[2]], [q[0], q[1] - 0.6, q[2]]], 0.55, WOOD, 4);
    }
    if (k % 2 === 0) {
      K.box(q[0] + Math.cos(a) * 3, q[1], q[2] + Math.sin(a) * 3, 0.5, 3, 0.5, RED);
      K.tube([[q[0], q[1] - 0.8, q[2]], [cx + Math.cos(a) * p.r * 0.34, q[1] - Math.max(10, p.r * 0.22), cz + Math.sin(a) * p.r * 0.34]], 0.5, WOOD, 4);
    }
    if (k % 4 === 0) lantern(K, q[0] + Math.cos(a) * 3.6, q[1] + 3.6, q[2] + Math.sin(a) * 3.6, 1.25, 6, 4);
    if (k === steps || k === Math.round(steps * 0.55)) hall(K, q[0], q[1] - 0.5, q[2], 6.5, 4.5, 5.5, -a + Math.PI / 2, { roof, nu: 5, nv: 3 });
    prev = q;
  }
  // strings of lanterns from the finial down to the rim
  if (p.r >= 55) for (let s = 0; s < 4; s++) {
    const a = rot + s * Math.PI / 2 + 0.4, topY = y + th * nTiers * 0.82;
    for (let k = 1; k < 9; k++) {
      const t = k / 9, d = lerp(R * 0.1, R * 0.95, t);
      lantern(K, cx + Math.cos(a) * d, lerp(topY, y + 5, t) - Math.sin(t * Math.PI) * R * 0.14, cz + Math.sin(a) * d, Math.max(0.9, R * 0.022), 5, 4);
    }
  }
}

// ------------------------------------------------------------------ 4. water gate and harbour wall
function waterGate(K) {
  const zq = WORLD.quayZ, mouth = pathAtZ(zq, 22, 26), gx = mouth[0], py = mouth[1];
  const half = 23, tw = 34, td = 34, wallTop = 76;
  // storeys step in from the outer side (the passage face stays put): a pagoda silhouette instead of a slab
  const floors = [23, 34.2, 45.2, 56.2, wallTop], widths = [tw, tw - 2.6, tw - 5.2, tw - 7.8];
  /** a tiled skirt roof around a rectangular storey, from the inner rectangle out to the eave */
  const skirt = (c, inner, outer, y) => {
    const ring = ([x0, x1, z0, z1]) => [[x1, z1], [x0, z1], [x0, z0], [x1, z0]];
    const I = ring(inner), O = ring(outer);
    for (let i = 0; i < 4; i++) {
      const P = roofFace(K, c, I[i], I[(i + 1) % 4], O[i], O[(i + 1) % 4], y, 3.4, 3.2, JADE, 12, 5);
      cornerRidge(K, P, 0, c, 0.55, GOLD, 5);
    }
  };
  for (const sg of [-1, 1]) {
    const x = gx + sg * (half + tw / 2), mid = k => gx + sg * (half + widths[k] / 2);
    K.box(x, -8, zq, tw + 8, 14, td + 12, STONE, 0, 0.93);
    K.box(x, 6, zq, tw, 17, td, STONE, 0, 0.97);
    for (let k = 0; k < 4; k++) {
      const y0 = floors[k], w = widths[k], cx = mid(k), low = Math.max(0, k - 1), cl = mid(low), wl = widths[low];
      K.box(cx, y0, zq, w, floors[k + 1] - y0, td, RED);
      skirt([cl, zq], [cx - w / 2, cx + w / 2, zq - td / 2, zq + td / 2],
        [cl - wl / 2 - 4.4, cl + wl / 2 + 4.4, zq - td / 2 - 4.4, zq + td / 2 + 4.4], y0);
      K.box(cl, y0 - 1.6, zq, wl + 0.5, 1.6, td + 0.5, FRIEZE);
      // a railed gallery above each roof, standing proud of the lattice
      K.box(cx, y0 + 3.3, zq, w + 2.0, 0.4, td + 2.0, WOOD);
      const rail = { h: 1.8, post: DARK, rail: WOOD, panel: DARK };
      for (const s2 of [-1, 1]) {
        const zr = zq + s2 * (td / 2 + 1.05);
        balustrade(K, [[cx - w / 2 - 1.0, zr], [cx + w / 2 + 1.0, zr]], y0 + 3.7, 2.4, rail);
        // three framed lattice windows between lacquer panels, a lamp in each interval
        const step = w / 2 - 6, yy = y0 + 3.5, wh = k === 3 ? 5.4 : 6.6, face = zq + s2 * td / 2;
        for (const off of [-step, 0, step]) {
          K.box(cx + off, yy, zq + s2 * (td / 2 * 0.985), 5, wh, 1.4, WINDOW);
          for (const e of [-2.85, 2.85]) K.box(cx + off + e, yy - 0.4, face + s2 * 0.5, 0.7, wh + 1.0, 1.1, DARK);
          K.box(cx + off, yy + wh, face + s2 * 0.6, 6.8, 0.65, 1.3, DARK);
          K.box(cx + off, yy + wh + 0.65, face + s2 * 0.75, 7.4, 0.28, 1.3, GOLD);
        }
        for (const e of [-1, 1]) K.box(cx + e * (w / 2 - 0.4), y0, face + s2 * 0.35, 1.1, floors[k + 1] - y0, 0.9, DARK);
        if (k < 3) for (const e of [-1, 1]) {
          K.box(cx + e * step / 2, yy + 6.5, face + s2 * 1.4, 0.2, 0.2, 2.6, DARK);
          lantern(K, cx + e * step / 2, yy + 4.7, face + s2 * 2.4, 1.15, 10, 7);
        }
      }
      for (const off of [-0.5, -0.25, 0.25, 0.5]) K.box(cx + sg * (w / 2 + 0.25), y0, zq + off * (td - 1), 0.6, floors[k + 1] - y0, 0.9, DARK);
    }
    const top = mid(3), wt = widths[3];
    K.box(top, wallTop, zq, wt + 3, 3, td + 3, MARBLE);
    K.box(top, wallTop - 9, zq, wt + 0.6, 4, td + 0.6, FRIEZE);
    for (const s2 of [-1, 1]) {
      balustrade(K, [[top - wt / 2, zq + s2 * td / 2], [top + wt / 2, zq + s2 * td / 2]], wallTop + 3, 4, { h: 2.4, lanternEvery: 2 });
      lantern(K, top, 68, zq + s2 * (td / 2 + 3.5), 3.1, 12, 8);
    }
    // inner face of the passage: lit windows, gilded string courses and big lanterns
    const fx = gx + sg * half;
    for (let yy = 27; yy < 62; yy += 11) {
      K.box(fx - sg * 0.2, yy + 7.6, zq, 1.1, 1.0, td * 0.96, yy > 55 ? FRIEZE : GOLD);
      for (const off of [-11, 0, 11]) K.box(fx, yy, zq + off, 1.0, 6, 4.6, WINDOW);
    }
    for (const off of [-13, 13]) {
      K.box(fx - sg * 1.2, 56, zq + off, 2.6, 0.5, 0.5, GOLD);
      lantern(K, fx - sg * 2.0, 53, zq + off, 1.6, 10, 7);
    }
    // three-roofed gate pavilion
    hall(K, top, wallTop + 3, zq, wt * 0.39, td * 0.30, 11, 0, { roof: JADE, double: true, H: 8, col: 0.9 });
    hall(K, top, wallTop + 3 + 11 * 1.9 + 8, zq, wt * 0.21, td * 0.15, 6, 0, { roof: YELLOW, H: 6 });
  }
  // the arch over the passage: springing well above the flight, crowned by a gallery
  const spring = py + 26, crown = spring + 16, deckY = x => crown + 8;
  const N = 36, hz = 11;
  const yi = x => spring + (crown - spring) * Math.pow(Math.max(0, 1 - ((x - gx) / half) ** 2), 0.55);
  for (let i = 0; i < N; i++) {
    const a = gx - half + 2 * half * i / N, b = gx - half + 2 * half * (i + 1) / N;
    for (const sg of [-1, 1]) {
      const zz = zq + sg * hz;
      K.quad([a, yi(a), zz], [b, yi(b), zz], [b, deckY(b), zz], [a, deckY(a), zz], [0, 0, sg], RED);
      K.quad([a, yi(a), zz + sg * 0.3], [b, yi(b), zz + sg * 0.3], [b, yi(b) + 2.4, zz + sg * 0.3], [a, yi(a) + 2.4, zz + sg * 0.3], [0, 0, sg], GOLD);
      K.quad([a, deckY(a) - 4.5, zz + sg * 0.35], [b, deckY(b) - 4.5, zz + sg * 0.35], [b, deckY(b) - 0.5, zz + sg * 0.35], [a, deckY(a) - 0.5, zz + sg * 0.35], [0, 0, sg], FRIEZE,
        [[a, 0], [b, 0], [b, 1], [a, 1]]);
    }
    K.quad([a, yi(a), zq - hz], [b, yi(b), zq - hz], [b, yi(b), zq + hz], [a, yi(a), zq + hz], [0, -1, 0], FRIEZE, [[a, 0], [b, 0], [b, 1], [a, 1]]);
  }
  K.box(gx, crown + 8, zq, half * 2 + 8, 2, hz * 2 + 4, MARBLE);
  hall(K, gx, crown + 10, zq, half * 0.86, hz * 0.72, 12, 0, { roof: YELLOW, double: true, H: 10, col: 0.9 });
  hall(K, gx, crown + 10 + 12 * 1.9 + 10, zq, half * 0.5, hz * 0.45, 7, 0, { roof: JADE, H: 8 });
  // name board in gold over the passage
  for (const sg of [-1, 1]) {
    K.box(gx, crown + 0.5, zq + sg * (hz + 1.1), 15, 6, 0.8, DARK);
    K.box(gx, crown + 0.2, zq + sg * (hz + 1.0), 16.4, 6.6, 0.4, GOLD);
    for (let k = -1; k <= 1; k++) {
      K.box(gx + k * 4.2, crown + 2, zq + sg * (hz + 1.65), 2.8, 0.55, 0.2, GOLD);
      K.box(gx + k * 4.2, crown + 3.6, zq + sg * (hz + 1.65), 2.2, 0.55, 0.2, GOLD);
      K.box(gx + k * 4.2, crown + 1.4, zq + sg * (hz + 1.65), 0.55, 4, 0.2, GOLD);
    }
    // swags of lanterns hanging from the arch, clear of the flight path
    for (let k = 0; k <= 12; k++) {
      const x = gx - half + 2.5 + (2 * half - 5) * k / 12, edge = Math.abs(x - gx) / half;
      const drop = 2 + 5 * Math.pow(edge, 3);
      const y = yi(x) - drop;
      K.box(x, y, zq + sg * (hz - 1.2), 0.14, drop, 0.14, GOLD);
      lantern(K, x, y - 0.8, zq + sg * (hz - 1.2), 1.15, 8, 6);
    }
  }
  KEEPOUT.push({ x: gx, z: zq, r: half + tw + 6 });
  return { gx, half, tw };
}

function harbourWall(group, mat, gate) {
  const zq = WORLD.quayZ, { gx, half, tw } = gate, skip = half + tw + 4;
  const r = rng(5);
  const chunks = [[-2300, -1150], [-1150, 0], [0, 1150], [1150, 2300]];
  for (const [c0, c1] of chunks) {
    const K = new Kit();
    for (let x = c0; x < c1 - 1; x += 40) {
      const a = x, b = Math.min(c1, x + 40);
      let segs = [[a, b]];
      if (b > gx - skip && a < gx + skip) segs = [[a, gx - skip], [gx + skip, b]].filter(s => s[1] - s[0] > 0.5);
      for (const [s0, s1] of segs) {
        const m = (s0 + s1) / 2, w = s1 - s0;
        K.box(m, -6, zq - 1.1, w, 29.6, 3.4, STONE);
        K.box(m, 23.4, zq - 1.4, w, 1.7, 5, MARBLE);
        K.box(m, 18.6, zq - 3.0, w, 1.6, 0.6, FRIEZE);
        balustrade(K, [[s0, zq - 3.4], [s1, zq - 3.4]], 25.1, 5, { h: 1.9 });
      }
      const mx = a + 2;
      if (Math.abs(mx - gx) < skip + 6) continue;
      K.box(mx, -6, zq - 4, 4.5, 30, 3.4, STONE, 0, 0.85);
      K.box(mx, 25, zq - 3.6, 0.8, 7, 0.8, RED);
      lantern(K, mx, 33, zq - 3.6, 1.35);
      const idx = Math.round((x + 2300) / 40);
      if (idx % 3 === 1) {      // arched water inlet with a warm glow inside
        for (let k = 0; k <= 8; k++) {
          const ang = k / 8 * Math.PI;
          K.box(a + 20 - Math.cos(ang) * 7, 4 + Math.sin(ang) * 7 - 0.9, zq - 3.1, 3.2, 1.8, 0.7, MARBLE);
        }
        K.box(a + 20, -1, zq - 2.95, 11.5, 9, 0.5, DARK);
        for (const s of [-4, 0, 4]) lantern(K, a + 20 + s, 8.3, zq - 3.8, 0.9, 6, 4);
      }
      if (idx % 5 === 2) {      // watch pavilion
        hall(K, a + 20, 25, zq + 3, 7, 4.5, 6, 0, { roof: r() < 0.35 ? YELLOW : JADE, nu: 6, nv: 4 });
      }
      if (idx % 4 === 0) {      // timber pier and water stairs
        const px = a + 20;
        let clear = true;
        for (let z = zq - 62; z < zq; z += 10) if (choreo.pathDistance(px, null, z, 60) < 34) clear = false;
        if (clear) {
          K.box(px, 2.2, zq - 33, 8, 0.8, 60, WOOD);
          for (let z = zq - 62; z < zq - 4; z += 9) for (const s of [-3.4, 3.4]) {
            K.cyl(px + s, -3, z, 0.55, 0.55, 6.6, 6, WOOD, true);
            if (s > 0 && ((z | 0) % 2 === 0)) lantern(K, px + s, 5.2, z, 0.85, 6, 4);
          }
          lantern(K, px, 6.5, zq - 63, 1.6);
          K.box(px, -3, zq - 63, 0.6, 8, 0.6, RED);
        }
        for (let k = 0; k < 12; k++) K.box(px + 8 + k * 1.7, -1, zq - 5.5, 1.75, 3 + k * 1.9, 5, MARBLE);
      }
    }
    addMesh(group, K, mat, 'harbour-wall');
  }
}

// ------------------------------------------------------------------ 5. harbour life
function junkGeometry(sailMat, seed) {
  const K = new Kit(), r = rng(seed);
  K.seed = r();
  const L = 30, B = 8.6, S = 18, C = 7;
  const half = s => B / 2 * (s < 0.35 ? lerp(0.62, 1, s / 0.35) : s < 0.62 ? 1 : lerp(1, 0.36, Math.pow((s - 0.62) / 0.38, 1.6)));
  const sheer = s => 2.4 + 3.0 * Math.pow(1 - s, 3.2) + 1.5 * Math.pow(s, 4);
  const hull = (s, c, side) => {
    const a = c * Math.PI / 2, y0 = -1.1 + 1.4 * Math.pow(Math.abs(s - 0.45) * 1.8, 4);
    return [(s - 0.5) * L, lerp(y0, sheer(s), 1 - Math.cos(a)), side * half(s) * Math.pow(Math.sin(a), 0.65)];
  };
  for (const side of [-1, 1]) {
    for (let i = 0; i < S; i++) for (let j = 0; j < C; j++) {
      const s0 = i / S, s1 = (i + 1) / S, c0 = j / C, c1 = (j + 1) / C;
      K.quad(hull(s0, c0, side), hull(s1, c0, side), hull(s1, c1, side), hull(s0, c1, side), [0, -0.5, side], j === C - 1 ? RED : WOOD,
        [[s0 * L, j * 0.7], [s1 * L, j * 0.7], [s1 * L, (j + 1) * 0.7], [s0 * L, (j + 1) * 0.7]]);
    }
    const rail = [], wale = [];
    for (let i = 0; i <= S; i++) {
      const p = hull(i / S, 1, side); rail.push([p[0], p[1] + 0.15, p[2]]);
      const q = hull(i / S, 0.78, side); wale.push([q[0], q[1], q[2] * 1.03]);
    }
    K.tube(rail, 0.28, GOLD, 4);
    K.tube(wale, 0.2, GOLD, 4);
  }
  for (let i = 0; i < S; i++) {    // deck
    const s0 = i / S, s1 = (i + 1) / S, y0 = sheer(s0) - 0.55, y1 = sheer(s1) - 0.55;
    K.quad([(s0 - 0.5) * L, y0, -half(s0)], [(s1 - 0.5) * L, y1, -half(s1)], [(s1 - 0.5) * L, y1, half(s1)], [(s0 - 0.5) * L, y0, half(s0)], [0, 1, 0], WOOD,
      [[0, s0 * L], [0, s1 * L], [B, s1 * L], [B, s0 * L]]);
  }
  for (const s of [0, 1]) {        // transom and blunt bow
    for (let j = 0; j < C; j++) {
      K.quad(hull(s, j / C, -1), hull(s, j / C, 1), hull(s, (j + 1) / C, 1), hull(s, (j + 1) / C, -1), [s ? 1 : -1, 0, 0], s ? WOOD : RED,
        [[0, j * 0.7], [B, j * 0.7], [B, (j + 1) * 0.7], [0, (j + 1) * 0.7]]);
    }
  }
  // stern cabin and a little deckhouse
  const sy = sheer(0.14) - 0.6;
  K.box(-L * 0.36, sy, 0, 6.5, 2.6, 5.2, WINDOW);
  hipRoof(K, -L * 0.36, 0, sy + 2.6, 1.7, 4.4, 3.5, 0, 0.9, JADE, { nu: 5, nv: 3, ridge: 0.2 });
  K.box(L * 0.04, sheer(0.5) - 0.6, 0, 4, 1.8, 3.6, WINDOW);
  hipRoof(K, L * 0.04, 0, sheer(0.5) + 1.2, 1.0, 2.7, 2.4, 0, 0.5, YELLOW, { nu: 4, nv: 3, ridge: 0.14 });
  for (const side of [-1, 1]) {
    for (let k = 0; k < 7; k++) {
      const s = 0.1 + k * 0.13;
      lantern(K, (s - 0.5) * L, sheer(s) + 0.9, side * half(s) * 1.02, 0.42, 6, 4);
    }
    lantern(K, -L * 0.5 - 0.6, sheer(0) + 1.8, side * half(0) * 0.8, 0.95, 8, 6);
  }
  // masts and battened lug sails
  const masts = [{ x: -L * 0.2, h: 20, w: 11 }, { x: L * 0.17, h: 25, w: 13 }, { x: L * 0.40, h: 13, w: 6 }];
  for (const [mi, m] of masts.entries()) {
    const yb = 1.6;
    K.cyl(m.x, yb, 0, 0.36, 0.18, m.h, 7, WOOD, true);
    lantern(K, m.x, yb + m.h + 0.7, 0, 0.55, 6, 4);
    const ang = 0.5 + r() * 0.35;
    const y0 = sheer(0.5) + 1.8, y1 = yb + m.h - 0.8, NU = 8, NV = 9;
    const P = (u, v) => {
      const w = m.w * (v < 0.72 ? 1 : lerp(1, 0.45, (v - 0.72) / 0.28));
      const x = (u - 0.28) * w, bulge = Math.sin(u * Math.PI) * (0.7 + 0.25 * Math.sin(v * 26));
      const y = lerp(y0, y1, v) + (u - 0.4) * m.w * 0.28 * v * v;
      return [m.x + x * Math.cos(ang) - bulge * Math.sin(ang), y, x * Math.sin(ang) + bulge * Math.cos(ang) + 0.35];
    };
    const side = [Math.sin(ang), 0, -Math.cos(ang)];
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
      const q = [P(i / NU, j / NV), P((i + 1) / NU, j / NV), P((i + 1) / NU, (j + 1) / NV), P(i / NU, (j + 1) / NV)];
      const uv = [[i / NU * m.w, q[0][1]], [(i + 1) / NU * m.w, q[1][1]], [(i + 1) / NU * m.w, q[2][1]], [i / NU * m.w, q[3][1]]];
      K.quad(q[0], q[1], q[2], q[3], side, sailMat, uv);
      K.quad(q[0], q[1], q[2], q[3], [-side[0], 0, -side[2]], sailMat, uv);
    }
    for (let j = 0; j <= 6; j++) {
      const pts = [];
      for (let i = 0; i <= 5; i++) pts.push(P(i / 5, j / 6));
      K.tube(pts, 0.24, WOOD, 4);
    }
    // pennant
    const t = yb + m.h + 1.4;
    for (const s of [1, -1]) K.quad([m.x, t, 0], [m.x - 4.5, t + 0.2, 0.9], [m.x - 4.5, t + 0.25, 0.9], [m.x, t + 1.3, 0], [0, 0, s], mi === 1 ? YELLOW : SAIL_RED);
  }
  return K.geometry();
}

function cameraSamples() {
  const out = [];
  for (let t = 22; t <= 37; t += 0.08) out.push(choreo.stateAt(t).camPos);
  return out;
}
const camClear = (cams, x, y, z, r) => {
  for (const c of cams) if (Math.hypot(c[0] - x, c[2] - z) < r && c[1] < y) return false;
  return true;
};

const ISLANDS = [
  { x: -190, z: 190, r: 30, h: 13, kind: 0 }, { x: 178, z: -150, r: 26, h: 9, kind: 1 },
  { x: -240, z: -760, r: 40, h: 22, kind: 0 }, { x: 170, z: -930, r: 24, h: 12, kind: 1 },
  { x: -330, z: -1340, r: 36, h: 16, kind: 1 }, { x: 330, z: 270, r: 34, h: 15, kind: 0 },
  { x: -450, z: 450, r: 28, h: 10, kind: 1 }, { x: 640, z: -620, r: 55, h: 26, kind: 0 },
  { x: -800, z: -120, r: 48, h: 20, kind: 0 }, { x: 560, z: -1360, r: 36, h: 14, kind: 1 },
  { x: 1150, z: 80, r: 60, h: 30, kind: 0 }, { x: -1100, z: -820, r: 52, h: 24, kind: 0 },
];

function islands(group, mat) {
  const r = rng(23);
  const chunks = new Map();
  for (const [i, I] of ISLANDS.entries()) {
    if (choreo.pathDistance(I.x, null, I.z, 120) < I.r + 45) continue;
    const key = I.x < 0 ? 'w' : 'e';
    if (!chunks.has(key)) chunks.set(key, new Kit());
    const K = chunks.get(key);
    K.seed = r();
    // faceted rock
    const SEG = 22, LV = [[-5, 1.12], [0.8, 1.0], [I.h * 0.35, 0.86], [I.h * 0.7, 0.83], [I.h, 0.66]];
    const jit = LV.map(() => Array.from({ length: SEG }, () => 0.78 + r() * 0.42));
    const P = (j, k) => {
      const a = k / SEG * TAU, rr = I.r * LV[j][1] * jit[j][k % SEG];
      return [I.x + Math.cos(a) * rr, LV[j][0] + (j > 0 && j < 4 ? (jit[j][(k + 5) % SEG] - 1) * I.h * 0.3 : 0), I.z + Math.sin(a) * rr];
    };
    for (let j = 0; j < LV.length - 1; j++) for (let k = 0; k < SEG; k++) {
      const out = [Math.cos((k + 0.5) / SEG * TAU), 0.2, Math.sin((k + 0.5) / SEG * TAU)];
      K.quad(P(j, k), P(j, k + 1), P(j + 1, k + 1), P(j + 1, k), out, ROCK);
    }
    for (let k = 0; k < SEG; k++) {
      const c = [I.x, I.h + 0.8, I.z];
      K.quad(P(4, k), P(4, k + 1), c, c, [0, 1, 0], ROCK);
    }
    const y = I.h - 0.2, R = I.r * 0.5;
    K.prism(I.x, y, I.z, R, 2.2, 8, 0.39, MARBLE, true);
    balustrade(K, ngon(I.x, I.z, R - 0.5, 8, 0.39), y + 2.2, 3.5, { h: 1.6, post: RED, rail: GOLD, panel: RED, lanternEvery: 2 });
    if (I.kind === 0) {
      pagoda(K, I.x, y + 2.2, I.z, taperTiers(I.r > 40 ? 7 : 5, I.r * 0.3, I.r * 0.23, I.r * 0.24, I.r * 0.13), { sides: 8, roof: i % 2 ? YELLOW : JADE, detail: 0 });
    } else {
      // open hexagonal pavilion
      const pr = R * 0.66, h = pr * 0.75;
      for (let k = 0; k < 6; k++) {
        const a = k / 6 * TAU;
        K.cyl(I.x + Math.cos(a) * pr, y + 2.2, I.z + Math.sin(a) * pr, pr * 0.06, pr * 0.06, h, 8, RED);
        lantern(K, I.x + Math.cos(a + 0.52) * pr * 0.93, y + 2.2 + h * 0.72, I.z + Math.sin(a + 0.52) * pr * 0.93, pr * 0.09, 8, 6);
      }
      K.prism(I.x, y + 2.2 + h, I.z, pr * 1.06, pr * 0.14, 6, 0, FRIEZE, false);
      polyRoof(K, I.x, I.z, y + 2.2 + h + pr * 0.14, pr * 0.55, pr * 0.55, pr * 1.6, 6, 0, pr * 0.24, JADE, { nu: 7, nv: 5 });
      polyRoof(K, I.x, I.z, y + 2.2 + h + pr * 0.6, pr * 0.65, pr * 0.05, pr * 0.85, 6, 0, pr * 0.2, YELLOW, { nu: 6, nv: 4 });
      K.sphere(I.x, y + 2.2 + h + pr * 1.42, I.z, pr * 0.1, GOLD, 8, 6);
    }
    for (let k = 0; k < 7; k++) {
      const a = r() * TAU, d = I.r * (0.52 + r() * 0.14);
      if (k % 3 === 2) blossomTree(K, I.x + Math.cos(a) * d, y - 0.4, I.z + Math.sin(a) * d, I.r * (0.2 + r() * 0.12), r);
      else pine(K, I.x + Math.cos(a) * d, y - 1.2, I.z + Math.sin(a) * d, I.r * (0.24 + r() * 0.2), r);
    }
    for (let k = 0; k < 10; k++) {   // stepping stair down to the water
      K.box(I.x, I.h - (k + 1) * I.h / 10, I.z + R + 1 + k * (I.r * 0.62 - 1) / 9, 5, 1.2, 2.4, MARBLE);
    }
    lantern(K, I.x - 4, 3, I.z + I.r * 1.1 + 2, 1.5);
    lantern(K, I.x + 4, 3, I.z + I.r * 1.1 + 2, 1.5);
    KEEPOUT.push({ x: I.x, z: I.z, r: I.r * 1.3 });
  }
  for (const [k, K] of chunks) addMesh(group, K, mat, 'islands-' + k);
}

function pylonGeometry() {
  const K = new Kit();
  K.prism(0, -4, 0, 3.6, 6.2, 8, 0.39, STONE, true);
  K.prism(0, 2.2, 0, 2.7, 0.8, 8, 0.39, MARBLE, true);
  K.cyl(0, 3.0, 0, 1.2, 0.85, 3.4, 8, MARBLE);
  K.prism(0, 6.4, 0, 2.2, 0.6, 8, 0.39, MARBLE, true);
  K.sphere(0, 8.9, 0, 2.15, MARBLE, 12, 9, 1.05);
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * TAU;
    K.sphere(Math.cos(a) * 1.75, 8.9, Math.sin(a) * 1.75, 0.78, LANTERN, 8, 6, 1.1);
    K.tube(ngon(0, 0, 0.9, 10, 0).map(p => [Math.cos(a) * 2.14 - Math.sin(a) * p[0], 8.9 + p[1], Math.sin(a) * 2.14 + Math.cos(a) * p[0]]), 0.13, GOLD, 4);
  }
  polyRoof(K, 0, 0, 10.9, 1.7, 0.5, 3.2, 8, 0.39, 0.55, JADE, { nu: 4, nv: 4, ridge: 0.14 });
  K.cyl(0, 12.4, 0, 0.45, 0.2, 1.5, 6, GOLD);
  K.sphere(0, 14.1, 0, 0.55, GOLD, 8, 6);
  return K.geometry();
}

function pylons(group, mat, cams) {
  const spots = [];
  const sA = choreo.sAt(25.4), sB = choreo.sAt(34.0);
  let side = 1;
  for (let s = sA; s < sB; s += 52, side = -side) {
    const f = choreo.pathAt(s);
    const x = f.p[0] + f.r[0] * side * 44, z = f.p[2] + f.r[2] * side * 44;
    if (z > WORLD.quayZ - 70) continue;
    if (Math.abs(z - WORLD.bridges[2].z) < 34) continue;
    if (choreo.pathDistance(x, null, z, 60) < 34) continue;
    if (!camClear(cams, x, 22, z, 15)) continue;
    spots.push([x, z]);
  }
  const m = new THREE.InstancedMesh(pylonGeometry(), mat, spots.length);
  const o = new THREE.Object3D();
  spots.forEach(([x, z], i) => { o.position.set(x, 0, z); o.rotation.y = i * 1.3; o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
  m.castShadow = true; m.receiveShadow = true; m.name = 'pylons';
  m.computeBoundingSphere();
  group.add(m);
  return spots;
}

function junks(group, mat, cams, pylonSpots) {
  const r = rng(77);
  const list = [];
  const bridgeZ = WORLD.bridges[2].z;
  const ok = (x, z, scale, minPath) => {
    const reach = 19 * scale;
    if (z > WORLD.quayZ - 75 || z < -1500) return false;
    if (Math.abs(z - bridgeZ) < 22 + reach) return false;
    if (choreo.pathDistance(x, null, z, 200) < minPath) return false;
    if (!camClear(cams, x, 36 * scale, z, reach + 7)) return false;
    for (const p of WORLD.pillars) if (Math.hypot(x - p.x, z - p.z) < p.r + reach + 12) return false;
    for (const I of ISLANDS) if (Math.hypot(x - I.x, z - I.z) < I.r * 1.25 + reach) return false;
    for (const q of pylonSpots) if (Math.hypot(x - q[0], z - q[1]) < reach + 5) return false;
    for (const j of list) if (Math.hypot(x - j.x, z - j.z) < (scale + j.s) * 17) return false;
    return true;
  };
  const place = (x, z, s, yaw) => list.push({ x, z, s, yaw, ph: r() * TAU, v: r() * 3 | 0 });
  // parallax line either side of the flight: 38..80 m off the path
  const sA = choreo.sAt(25.0), sB = choreo.sAt(34.6);
  let side = -1;
  for (let s = sA; s < sB; s += 78 + r() * 30, side = -side) {
    for (let tries = 0; tries < 12; tries++) {
      const f = choreo.pathAt(s + (r() - 0.5) * 40), off = 38 + r() * 42 + tries * 3, sd = tries < 6 ? side : -side;
      const x = f.p[0] + f.r[0] * sd * off, z = f.p[2] + f.r[2] * sd * off, sc = 0.85 + r() * 0.35;
      const yaw = Math.atan2(-f.t[2], f.t[0]) + (r() - 0.5) * 0.45 + (r() < 0.3 ? Math.PI : 0);
      if (ok(x, z, sc, 33)) { place(x, z, sc, yaw); break; }
    }
  }
  // fleet further out, clustered round the harbour
  for (let c = 0; c < 18; c++) {
    const cx = (r() < 0.5 ? -1 : 1) * (150 + r() * r() * 1200), cz = -1420 + r() * 1950, yaw = r() * TAU;
    for (let k = 0; k < 5; k++) {
      const x = cx + (r() - 0.5) * 190, z = cz + (r() - 0.5) * 190, sc = 0.75 + r() * 0.8;
      if (ok(x, z, sc, 100)) place(x, z, sc, yaw + (r() - 0.5) * 0.8);
    }
  }
  const sails = [SAIL_RED, SAIL_OCHRE, SAIL_CREAM];
  const meshes = sails.map((sm, v) => {
    const mine = list.filter(j => j.v === v);
    const m = new THREE.InstancedMesh(junkGeometry(sm, 301 + v), mat, Math.max(1, mine.length));
    m.count = mine.length;
    m.castShadow = true; m.receiveShadow = true; m.name = 'junks-' + v;
    group.add(m);
    return { m, mine };
  });
  const o = new THREE.Object3D();
  o.rotation.order = 'YXZ';
  const update = t => {
    for (const { m, mine } of meshes) {
      mine.forEach((j, i) => {
        o.position.set(j.x, Math.sin(t * 1.15 + j.ph) * 0.28 - 0.1, j.z);
        o.rotation.set(Math.sin(t * 0.9 + j.ph * 1.7) * 0.035, j.yaw, Math.sin(t * 1.3 + j.ph * 0.6) * 0.018);
        o.scale.setScalar(j.s);
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
      });
      m.instanceMatrix.needsUpdate = true;
    }
  };
  update(0);
  for (const { m } of meshes) m.computeBoundingSphere();
  return { update, list };
}

function waterLanterns(group, mat, cams) {
  const K = new Kit();
  K.cyl(0, -0.1, 0, 0.85, 1.05, 0.28, 8, WOOD, true);
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * TAU, c = Math.cos(a), s = Math.sin(a);
    for (const o of [[0, 1, 0], [0, -1, 0]])
      K.quad([c * 0.5 - s * 0.36, 0.2, s * 0.5 + c * 0.36], [c * 1.35, 0.75, s * 1.35], [c * 0.5 + s * 0.36, 0.2, s * 0.5 - c * 0.36], [c * 0.45, 0.25, s * 0.45], o, BLOSSOM);
  }
  K.sphere(0, 0.75, 0, 0.46, LANTERN, 8, 6, 1.25);
  const geo = K.geometry();
  const r = rng(404), spots = [];
  const ok = (x, z) => z < WORLD.quayZ - 12 && z > -1550 && choreo.pathDistance(x, null, z, 40) > 19 && camClear(cams, x, 4, z, 6)
    && !ISLANDS.some(I => Math.hypot(x - I.x, z - I.z) < I.r * 1.2);
  const sA = choreo.sAt(24.8), sB = choreo.sAt(34.6);
  for (let c = 0; c < 70; c++) {        // drifts of lanterns bordering the flight line
    const f = choreo.pathAt(lerp(sA, sB, r())), off = (r() < 0.5 ? -1 : 1) * (22 + r() * 36);
    const cx = f.p[0] + f.r[0] * off, cz = f.p[2] + f.r[2] * off;
    for (let k = 0; k < 7; k++) { const x = cx + (r() - 0.5) * 20, z = cz + (r() - 0.5) * 34; if (ok(x, z)) spots.push([x, z, 0.7 + r() * 0.5]); }
  }
  for (let c = 0; c < 450; c++) { const x = (r() - 0.5) * 1700, z = -1450 + r() * 2080; if (ok(x, z)) spots.push([x, z, 0.8 + r() * 0.9]); }
  const m = new THREE.InstancedMesh(geo, mat, spots.length);
  const o = new THREE.Object3D();
  spots.forEach(([x, z, s], i) => { o.position.set(x, 0, z); o.rotation.y = i * 2.1; o.scale.setScalar(s); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
  m.name = 'water-lanterns'; m.computeBoundingSphere();
  group.add(m);
}

function addMesh(group, K, mat, name) {
  if (!K.n) return null;
  const m = new THREE.Mesh(K.geometry(), mat);
  m.castShadow = true; m.receiveShadow = true; m.name = name;
  group.add(m);
  return m;
}

export async function create(ctx) {
  const group = new THREE.Group();
  group.name = 'landmarks';
  ctx.scene.add(group);
  const mat = makeMaterial();
  KEEPOUT.length = 0;

  let K = new Kit(); grandPagoda(K); addMesh(group, K, mat, 'grand-pagoda');
  K = new Kit(); bridgeDive(K); addMesh(group, K, mat, 'bridge-dive');
  K = new Kit(); bridgeCity(K); addMesh(group, K, mat, 'bridge-city');
  K = new Kit(); bridgeMoon(K); addMesh(group, K, mat, 'bridge-moon');

  const regions = new Map();
  WORLD.pillars.forEach((p, i) => {
    const key = (p.x < 0 ? 'w' : 'e') + (p.z < WORLD.quayZ ? 's' : 'n');
    if (!regions.has(key)) regions.set(key, new Kit());
    pillarTemple(regions.get(key), p, i);
  });
  for (const [k, kit] of regions) addMesh(group, kit, mat, 'pillar-temples-' + k);

  K = new Kit(); const gate = waterGate(K); addMesh(group, K, mat, 'water-gate');
  harbourWall(group, mat, gate);
  islands(group, mat);
  const cams = cameraSamples();
  const spots = pylons(group, mat, cams);
  const fleet = junks(group, mat, cams, spots);
  waterLanterns(group, mat, cams);

  return {
    update(frame) { fleet.update(frame.t); },
  };
}
