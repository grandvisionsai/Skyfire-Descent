// The endless imperial city on the plateau (y = 1600): the upper city above the start, rim wards and towers,
// a colossal palace with a kilometre-high pagoda, concentric walls, and a procedural "city carpet" to the horizon.
// The carpet shader and the instanced buildings share one block layout (integer hash + template table),
// so 3D buildings stand exactly on their painted footprints and the level-of-detail seam stays invisible.
// Long golden-hour shadows come from a precomputed "shadow height" field (the sun never moves).
import * as THREE from 'three';
import { WORLD, SUN_DIR, gorgeAt, pathDistance } from './choreography.js';
import { COMMON_GLSL, commonUniforms, rng } from './shared.js';

const Y0 = WORLD.cliffHeight + 0.4;
const SIDE = WORLD.sideCliffX + 60, NEARZ = WORLD.nearCliffZ + 60, FARZ = WORLD.farCliffZ - 60;
const BLOCK = 64;
const PAL = { x: 2150, z: -5900, hw: 700, hd: 1000 };        // the imperial palace, right of the golden gorge
const MOUNT = { x: -1500, z: -6100, r: 430 };                // temple mount, left of the gorge
const WALLS = [[2300, 2700], [4700, 5600], [9800, 11800], [20500, 24500]];   // half extents around the palace
const WALL_H = [30, 36, 44, 52], WALL_W = [20, 26, 32, 44];
const START_TEMPLE = { x: -170, z: 3640, hw: 190, hd: 170 };  // great temple court under the opening dive

// ---------------------------------------------------------------- deterministic block layout (mirrored in GLSL)
const hh = x => { x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16; return x >>> 0; };
const ih = (a, b, s) => hh((Math.imul(a, 0x8da6b343) + hh((Math.imul(b, 0xd8163841) + s) | 0)) | 0);

// templates: 4 rectangles [cx, cz, halfW, halfD, height] inside a block whose usable range is -28..28
const NONE = [0, 0, 0, 0, 0];
const TPL = [
  [[0, -19, 19, 8, 15], [0, 20, 17, 6.5, 11], [21, 0, 6, 12, 11], [-21, 0, 6, 12, 11]],   // courtyard house
  [[0, -15, 25, 10, 16], [0, 11, 25, 9, 13], [0, 25, 8, 3, 7], NONE],                       // twin halls
  [[-14, -14, 12, 10, 13], [14, -14, 12, 9, 15], [-14, 14, 12, 9, 12], [14, 14, 12, 10, 11]], // four houses
  [[0, -8, 24, 15, 25], [-19, 20, 8, 7, 10], [19, 20, 8, 7, 10], [0, 22, 6, 4, 8]],         // great hall
  [[-19, 0, 8, 27, 12], [0, 0, 8, 27, 14], [19, 0, 8, 27, 11], NONE],                       // long rows
  [[-15, -17, 11, 9, 11], [12, -13, 15, 11, 20], [-11, 11, 13, 13, 14], [18, 19, 8, 8, 9]], // mixed
  [[9, -9, 7, 7, 13], NONE, NONE, NONE],                                                     // garden
  [[0, 13, 20, 11, 19], [-21, -12, 5, 12, 9], [21, -12, 5, 12, 9], NONE],                   // temple (+pagoda)
  [NONE, NONE, NONE, NONE],                                                                  // pond
  [NONE, NONE, NONE, NONE],                                                                  // great tower plot
];
const TSEL = [
  [0, 0, 2, 2, 5, 4, 1, 0],   // residential
  [2, 5, 4, 2, 5, 4, 5, 2],   // market
  [0, 3, 1, 0, 3, 1, 0, 6],   // noble
  [7, 6, 0, 7, 1, 6, 3, 0],   // temple
  [6, 6, 6, 6, 6, 0, 6, 6],   // park
];
const HMULT = [1.0, 0.9, 1.22, 1.25, 0.9];
const LIGHT = [0.34, 0.72, 0.46, 0.34, 0.14];
const TREEP = [0.16, 0.07, 0.24, 0.34, 0.72];
const PALCUM = [   // [cumulative %, palette index]  0 grey, 1 slate, 2 jade, 3 gold, 4 blue, 5 red
  [[52, 0], [84, 1], [91, 2], [95, 4], [100, 5]],
  [[36, 0], [60, 1], [82, 5], [91, 2], [100, 3]],
  [[34, 2], [70, 3], [85, 4], [100, 0]],
  [[40, 3], [70, 2], [85, 5], [100, 0]],
  [[50, 2], [70, 5], [100, 0]],
];
const lineW = i => (i & 15) === 0 ? 40 : (i & 3) === 0 ? 18 : 8;
const river = {
  a: z => -3900 + 650 * Math.sin(z / 1900 + 0.7),
  b: z => 5600 + 800 * Math.sin(z / 2600),
  c: x => -12500 + 1100 * Math.sin(x / 3100),
};
function excluded(x, z, pad = 34) {
  if (Math.abs(x) < SIDE + pad && z > FARZ - pad && z < NEARZ + pad) return true;           // the basin
  if (z < FARZ + pad) { const g = gorgeAt(z); if (Math.abs(x - g.cx) < g.half + 60 + pad) return true; }
  if (Math.abs(x - PAL.x) < PAL.hw + 110 + pad && Math.abs(z - PAL.z) < PAL.hd + 110 + pad) return true;
  if (Math.hypot(x - MOUNT.x, z - MOUNT.z) < MOUNT.r + pad) return true;
  if (Math.abs(x - START_TEMPLE.x) < START_TEMPLE.hw + pad && Math.abs(z - START_TEMPLE.z) < START_TEMPLE.hd + pad) return true;
  if (z < FARZ && Math.abs(x - PAL.x) < 55 + pad) return true;                             // the imperial avenue
  if (Math.abs(x - river.a(z)) < 38 + pad || Math.abs(x - river.b(z)) < 38 + pad || Math.abs(z - river.c(x)) < 45 + pad) return true;
  for (let i = 0; i < WALLS.length; i++) {
    const dx = Math.abs(x - PAL.x) - WALLS[i][0], dz = Math.abs(z - PAL.z) - WALLS[i][1];
    const d = dx > 0 && dz > 0 ? Math.hypot(dx, dz) : Math.max(dx, dz);
    if (Math.abs(d) < WALL_W[i] / 2 + pad - 8) return true;
  }
  return false;
}
function lodAt(x, z) {
  if (z > NEARZ && z < 4620 && Math.abs(x) < 1150) return 0;
  if (z < FARZ && z > -3800 && x > -1500 && x < 2300) return 0;
  const d = Math.hypot(x - 700, z + 3000);
  if (z < FARZ && d < 5400) return 1;
  if (Math.abs(x) > SIDE && Math.abs(x) < 3400 && z >= FARZ && z <= NEARZ) return 1;
  if (z > NEARZ && z < 4620 && Math.abs(x) < 2800) return 1;
  if (z < FARZ && d < 7800) return 2;
  return 3;
}
function blockInfo(bx, bz) {
  const cx = (bx + 0.5) * BLOCK, cz = (bz + 0.5) * BLOCK;
  if (excluded(cx, cz)) return null;
  const dr = ih(bx >> 3, bz >> 3, 11) % 100;
  const dist = dr < 46 ? 0 : dr < 62 ? 1 : dr < 76 ? 2 : dr < 88 ? 3 : 4;
  const v = ih(bx, bz, 3);
  let tpl = TSEL[dist][v % 8];
  if (dist === 4 && ih(bx, bz, 5) % 3 === 0) tpl = 8;
  if (ih(bx, bz, 23) % 89 === 0) tpl = 9;
  const pr = ih(bx, bz, 13) % 100;
  const roof = PALCUM[dist].find(p => pr < p[0])[1];
  const lox = -32 + lineW(bx) / 2, hix = 32 - lineW(bx + 1) / 2, loz = -32 + lineW(bz) / 2, hiz = 32 - lineW(bz + 1) / 2;
  return {
    cx, cz, dist, tpl, roof, flip: (v >>> 8) & 7, wall: ih(bx, bz, 17) % 3,
    hs: (0.8 + (ih(bx, bz, 19) % 1000) / 1000 * 0.55) * HMULT[dist],
    lox, loz, sx: (hix - lox) / 56, sz: (hiz - loz) / 56,
  };
}
function blockRect(b, t) {            // template rect -> world rect
  let x = t[0], z = t[1], hw = t[2], hd = t[3];
  if (b.flip & 2) x = -x;
  if (b.flip & 4) z = -z;
  if (b.flip & 1) { [x, z] = [z, x]; [hw, hd] = [hd, hw]; }
  return { x: b.cx + b.lox + (x + 28) * b.sx, z: b.cz + b.loz + (z + 28) * b.sz, hw: hw * b.sx, hd: hd * b.sz, h: t[4] * b.hs };
}

// ---------------------------------------------------------------- unit geometries
// parts: 0 stone, 1 wall with windows, 2 roof tile, 3 gilded trim, 4 foliage, 5 glowing orb, 6 plain rampart
function Builder() {
  const pos = [], nor = [], part = [], uv = [];
  const tri = (v, p) => {   // v = [[pos, normal, uv] x3], wound to agree with the given normals
    const [a, b, c] = v;
    const e1 = b[0].map((q, i) => q - a[0][i]), e2 = c[0].map((q, i) => q - a[0][i]);
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const want = [0, 1, 2].map(i => a[1][i] + b[1][i] + c[1][i]);
    const order = fn[0] * want[0] + fn[1] * want[1] + fn[2] * want[2] < 0 ? [a, c, b] : [a, b, c];
    for (const q of order) { pos.push(...q[0]); nor.push(...q[1]); uv.push(...q[2]); part.push(p); }
  };
  const flatN = (a, b, c, out) => {
    const e1 = b.map((q, i) => q - a[i]), e2 = c.map((q, i) => q - a[i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...n) || 1, s = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0 ? -1 : 1;
    return n.map(q => q / l * s);
  };
  const B = {
    // quad p0..p3 in loop order, uv (0,0) (1,0) (1,1) (0,1), facing roughly `out`
    quad(p0, p1, p2, p3, out, p) {
      const n = flatN(p0, p1, p2, out);
      tri([[p0, n, [0, 0]], [p1, n, [1, 0]], [p2, n, [1, 1]]], p);
      tri([[p0, n, [0, 0]], [p2, n, [1, 1]], [p3, n, [0, 1]]], p);
    },
    tri3(p0, p1, p2, out, p, v0 = 0) { const n = flatN(p0, p1, p2, out); tri([[p0, n, [0, v0]], [p1, n, [1, v0]], [p2, n, [0.5, 1]]], p); },
    sides(hx, hz, y0, y1, p) {      // the four vertical faces of a box
      B.quad([-hx, y0, hz], [hx, y0, hz], [hx, y1, hz], [-hx, y1, hz], [0, 0, 1], p);
      B.quad([hx, y0, -hz], [-hx, y0, -hz], [-hx, y1, -hz], [hx, y1, -hz], [0, 0, -1], p);
      B.quad([hx, y0, hz], [hx, y0, -hz], [hx, y1, -hz], [hx, y1, hz], [1, 0, 0], p);
      B.quad([-hx, y0, -hz], [-hx, y0, hz], [-hx, y1, hz], [-hx, y1, -hz], [-1, 0, 0], p);
    },
    box(x, y0, z, hx, y1, hz, p) {
      B.quad([x - hx, y0, z + hz], [x + hx, y0, z + hz], [x + hx, y1, z + hz], [x - hx, y1, z + hz], [0, 0, 1], p);
      B.quad([x + hx, y0, z - hz], [x - hx, y0, z - hz], [x - hx, y1, z - hz], [x + hx, y1, z - hz], [0, 0, -1], p);
      B.quad([x + hx, y0, z + hz], [x + hx, y0, z - hz], [x + hx, y1, z - hz], [x + hx, y1, z + hz], [1, 0, 0], p);
      B.quad([x - hx, y0, z - hz], [x - hx, y0, z + hz], [x - hx, y1, z + hz], [x - hx, y1, z - hz], [-1, 0, 0], p);
      B.quad([x - hx, y1, z + hz], [x + hx, y1, z + hz], [x + hx, y1, z - hz], [x - hx, y1, z - hz], [0, 1, 0], p);
    },
    // curved grid surface f(u,v) with smooth normals
    surf(f, nu, nv, p) {
      const at = (u, v) => {
        const e = 1e-3, P = f(u, v);
        const a = f(Math.min(1, u + e), v), b = f(Math.max(0, u - e), v), c = f(u, Math.min(0.999, v + e)), d = f(u, Math.max(0, v - e));
        const tu = a.map((q, i) => q - b[i]), tv = c.map((q, i) => q - d[i]);
        let n = [tu[1] * tv[2] - tu[2] * tv[1], tu[2] * tv[0] - tu[0] * tv[2], tu[0] * tv[1] - tu[1] * tv[0]];
        const l = Math.hypot(...n) || 1, s = n[1] < 0 ? -1 : 1;
        n = n.map(q => q / l * s);
        return [P, n, [u, v]];
      };
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const u0 = i / nu, u1 = (i + 1) / nu, v0 = j / nv, v1 = (j + 1) / nv;
        const a = at(u0, v0), b = at(u1, v0), c = at(u1, v1), d = at(u0, v1);
        tri([a, b, c], p);
        tri([a, c, d], p);
      }
    },
    geometry() {
      // collapsed patches (roof apexes, hip ends) yield zero or NaN normals; those shade as black: use the face normal
      for (let t = 0; t + 9 <= pos.length; t += 9) {
        const bad = [0, 3, 6].filter(k => !(Math.hypot(nor[t + k], nor[t + k + 1], nor[t + k + 2]) > 0.5));
        if (!bad.length) continue;
        const P = k => [pos[t + k], pos[t + k + 1], pos[t + k + 2]];
        const a = P(0), e1 = P(3).map((q, i) => q - a[i]), e2 = P(6).map((q, i) => q - a[i]);
        let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const l = Math.hypot(...n);
        n = l > 1e-9 ? n.map(q => q / l * (n[1] < 0 ? -1 : 1)) : [0, 1, 0];
        for (const k of bad) { nor[t + k] = n[0]; nor[t + k + 1] = n[1]; nor[t + k + 2] = n[2]; }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
      g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
      g.computeBoundingSphere();
      return g;
    },
  };
  return B;
}

/** A sweeping hip roof with upturned corners: eave half extents (ex, ez) at y0, ridge half length rl at y1. */
function hipRoof(B, ex, ez, y0, y1, rl, nu, nv, lift) {
  const H = y1 - y0;
  const yv = v => y0 + H * (0.42 * v + 0.58 * v * v);
  const k = (u, v) => Math.pow(Math.abs(2 * u - 1), 4) * (1 - v) * (1 - v);
  for (const s of [1, -1]) {
    B.surf((u, v) => {   // long faces
      const c = k(u, v), fl = 1 + 0.08 * c;
      return [s * ((u - 0.5) * 2 * ex * (1 - v) + (u - 0.5) * 2 * rl * v) * fl, yv(v) + lift * c, s * ez * (1 - v) * fl];
    }, nu, nv, 2);
    B.surf((u, v) => {   // hip ends
      const c = k(u, v), fl = 1 + 0.08 * c;
      return [s * (ex * (1 - v) + rl * v) * fl, yv(v) + lift * c, s * (0.5 - u) * 2 * ez * (1 - v) * fl];
    }, Math.max(1, nu - 1), nv, 2);
  }
}

function hallGeo(lod) {
  const B = Builder();
  if (lod === 0) { B.box(0, 0, 0, 0.455, 0.07, 0.45, 0); }
  B.sides(0.39, 0.37, lod === 0 ? 0.07 : 0, 0.575, 1);
  hipRoof(B, 0.5, 0.5, 0.55, 1.0, 0.27, lod === 0 ? 4 : 2, lod === 0 ? 3 : 1, 0.12);
  if (lod === 0) {
    B.box(0, 0.975, 0, 0.29, 1.025, 0.022, 3);
    B.box(0.29, 0.98, 0, 0.022, 1.085, 0.028, 3);
    B.box(-0.29, 0.98, 0, 0.022, 1.085, 0.028, 3);
  }
  return B.geometry();
}
function grandHallGeo() {             // double-eaved palace hall
  const B = Builder();
  B.box(0, 0, 0, 0.47, 0.05, 0.47, 0);
  B.sides(0.40, 0.37, 0.05, 0.42, 1);
  hipRoof(B, 0.5, 0.5, 0.40, 0.56, 0.40, 8, 3, 0.07);
  B.sides(0.34, 0.27, 0.46, 0.68, 1);
  hipRoof(B, 0.455, 0.41, 0.66, 0.985, 0.24, 8, 4, 0.09);
  B.box(0, 0.965, 0, 0.255, 1.0, 0.018, 3);
  B.box(0.255, 0.97, 0, 0.018, 1.055, 0.024, 3);
  B.box(-0.255, 0.97, 0, 0.018, 1.055, 0.024, 3);
  return B.geometry();
}
function pagodaGeo(N) {               // octagonal tower, radius 0.5, height 1 including the finial
  const B = Builder();
  const ring = (r, y, k, off = Math.PI / 8) => { const a = off + k * Math.PI / 4; return [Math.cos(a) * r, y, Math.sin(a) * r]; };
  const out = k => { const a = Math.PI / 4 + k * Math.PI / 4; return [Math.cos(a), 0.2, Math.sin(a)]; };
  for (let k = 0; k < 8; k++) {
    B.quad(ring(0.46, 0, k), ring(0.46, 0, k + 1), ring(0.43, 0.03, k + 1), ring(0.43, 0.03, k), out(k), 0);
    B.tri3(ring(0.43, 0.03, k), ring(0.43, 0.03, k + 1), [0, 0.03, 0], [0, 1, 0], 0);
  }
  const H = 0.84 / N;
  for (let i = 0; i < N; i++) {
    const y0 = 0.03 + i * H, f = 1 - 0.46 * i / N, rb = 0.31 * f, re = 0.50 * f, rn = 0.31 * (1 - 0.46 * (i + 1) / N);
    const ye = y0 + H * 0.6, yt = y0 + H;
    for (let k = 0; k < 8; k++) {
      B.quad(ring(rb, y0, k), ring(rb, y0, k + 1), ring(rb, ye + H * 0.08, k + 1), ring(rb, ye + H * 0.08, k), out(k), 7);
      const c0 = ring(re, ye + H * 0.14, k), c1 = ring(re, ye + H * 0.14, k + 1);
      const mid = ring(re * 0.865, ye - H * 0.04, k, Math.PI / 4);
      const t0 = ring(rn, yt, k), t1 = ring(rn, yt, k + 1);
      const up = [out(k)[0] * 0.55, 0.85, out(k)[2] * 0.55];
      B.tri3(c0, mid, t0, up, 8);
      B.tri3(mid, t1, t0, up, 8, 1);
      B.tri3(mid, c1, t1, up, 8);
    }
  }
  const top = 0.03 + 0.84;
  for (let k = 0; k < 8; k++) {
    B.tri3(ring(0.31 * 0.54, top, k), ring(0.31 * 0.54, top, k + 1), [0, top + 0.055, 0], out(k), 2);
    B.tri3(ring(0.035, top + 0.03, k), ring(0.035, top + 0.03, k + 1), [0, 1.0, 0], out(k), 3);
    for (const [y, r] of [[top + 0.07, 0.045], [top + 0.095, 0.034]]) B.tri3(ring(r, y, k), ring(r, y, k + 1), [0, y + 0.008, 0], [0, 1, 0], 3);
  }
  const o = [0, 0.975, 0], rr = 0.022;
  for (const sx of [1, -1]) for (const sy of [1, -1]) for (const sz of [1, -1]) {
    B.tri3([o[0] + sx * rr, o[1], o[2]], [o[0], o[1] + sy * rr, o[2]], [o[0], o[1], o[2] + sz * rr], [sx, sy, sz], 5);
  }
  return B.geometry();
}
function wallGeo() {                  // rampart segment with a tiled coping
  const B = Builder();
  B.sides(0.5, 0.42, 0, 1, 6);
  B.quad([-0.5, 0.96, 0.7], [0.5, 0.96, 0.7], [0.5, 1.22, 0], [-0.5, 1.22, 0], [0, 1, 0.6], 2);
  B.quad([0.5, 0.96, -0.7], [-0.5, 0.96, -0.7], [-0.5, 1.22, 0], [0.5, 1.22, 0], [0, 1, -0.6], 2);
  return B.geometry();
}
function boxGeo() { const B = Builder(); B.box(0, 0, 0, 0.5, 1, 0.5, 0); return B.geometry(); }
function treeGeo() {
  const src = new THREE.IcosahedronGeometry(0.5, 0).toNonIndexed(), p = src.attributes.position;
  const B = Builder(), r = rng(7), jig = new Map();
  const v = i => {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    if (!jig.has(key)) jig.set(key, 0.8 + r() * 0.45);
    const s = jig.get(key);
    return [p.getX(i) * s, p.getY(i) * s * 0.95 + 0.55, p.getZ(i) * s];
  };
  for (let i = 0; i < p.count; i += 3) { const a = v(i), b = v(i + 1), c = v(i + 2); B.tri3(a, b, c, [a[0] + b[0] + c[0], a[1] + b[1] + c[1] - 1.65, a[2] + b[2] + c[2]], 4); }
  return B.geometry();
}

// ---------------------------------------------------------------- shared GLSL
const glf = n => Number.isInteger(n) ? n + '.0' : String(n);
const CITY_GLSL = /* glsl */`
const float Y0 = ${glf(Y0)};
const vec2 PALC = vec2(${glf(PAL.x)}, ${glf(PAL.z)});
const vec3 ROOF[6] = vec3[6](vec3(0.125, 0.130, 0.150), vec3(0.078, 0.074, 0.086), vec3(0.030, 0.165, 0.118),
                             vec3(0.760, 0.430, 0.075), vec3(0.028, 0.105, 0.245), vec3(0.285, 0.052, 0.026));
const vec3 WARM = vec3(1.0, 0.50, 0.17);
uniform sampler2D uShA, uShB;
uniform vec4 uRectA, uRectB;          // x0, z0, 1/width, 1/depth
/* x = sunlit fraction from the height field, y = 1 where the field covers this point */
vec2 cityShadow(vec3 p) {
  vec2 uv = (p.xz - uRectA.xy) * uRectA.zw;
  float h; float inside = 1.0;
  if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) h = textureLod(uShA, uv, 0.0).r;
  else {
    uv = (p.xz - uRectB.xy) * uRectB.zw;
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) h = textureLod(uShB, uv, 0.0).r;
    else return vec2(1.0, 0.0);
  }
  float y = p.y - Y0;
  return vec2(smoothstep(h - 2.5, h + 2.0, y), 1.0);
}
vec3 sunLight() { return uSunColor * vec3(0.80, 0.76, 0.74); }
vec3 skyFill(vec3 n) { return mix(vec3(0.36, 0.215, 0.185), vec3(0.295, 0.375, 0.700), 0.5 + 0.5 * n.y); }
/* low golden mist lying in patches across the far city: depth layering */
float cityMist(vec3 p) {
  float d = distance(p.xz, cameraPosition.xz);
  float far_ = smoothstep(2600.0, 11000.0, d);
  if (far_ <= 0.0) return 0.0;
  vec2 q = p.xz * vec2(1.0, 1.9) / 3600.0 + vec2(uTime * 0.0016, 0.0);
  float n = noise2(q) * 0.62 + noise2(q * 2.7 + 11.0) * 0.26 + noise2(q * 6.1 + 5.0) * 0.12;
  return smoothstep(0.50, 0.74, n) * far_ * exp(-max(p.y - Y0, 0.0) / 85.0);
}
vec3 cityFinish(vec3 lit, vec3 glow, vec3 wp) {
  vec3 toward = hazeColor(cameraPosition, wp);
  float m = cityMist(wp);
  lit = mix(lit, toward * 0.88 + vec3(0.035, 0.022, 0.018), m * 0.78);
  float hz = hazeAmount(cameraPosition, wp);
  return applyAtmosphere(lit, wp) + glow * (1.0 - 0.72 * hz) * (1.0 - 0.45 * m);
}
`;

// ---------------------------------------------------------------- instanced buildings shader
const BUILD_VERT = /* glsl */`
attribute float aPart; attribute vec2 aUv; attribute vec4 aStyle;
varying vec3 vW, vN, vON, vScale; varying vec2 vUv; varying float vPart, vExit; varying vec4 vStyle;
void main() {
  mat4 m = modelMatrix * instanceMatrix;
  vec4 w = m * vec4(position, 1.0);
  mat3 b = mat3(m);
  vec3 s2 = vec3(dot(b[0], b[0]), dot(b[1], b[1]), dot(b[2], b[2]));
  vScale = sqrt(s2);
  vN = normalize(b * (normal / s2));
  vON = normal;
  vW = w.xyz; vUv = aUv; vPart = aPart; vStyle = aStyle;
  float halfZ = 0.5 * (abs(m[0].z) + abs(m[2].z));
  vExit = max(0.0, (w.z - (m[3].z - halfZ)) / ${glf(-SUN_DIR[2] / Math.hypot(SUN_DIR[0], SUN_DIR[2]))}) + 6.0;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const BUILD_FRAG = /* glsl */`
uniform float uTime;
varying vec3 vW, vN, vON, vScale; varying vec2 vUv; varying float vPart, vExit; varying vec4 vStyle;
${COMMON_GLSL}
${CITY_GLSL}
float boxAA(float x, float a, float b, float w) { return clamp((x - a) / w + 0.5, 0.0, 1.0) * clamp((b - x) / w + 0.5, 0.0, 1.0); }
void main() {
  int part = int(vPart + 0.5);
  vec3 N = dot(vN, vN) > 1e-6 ? normalize(vN) : vec3(0.0, 1.0, 0.0);
  vec3 V = normalize(cameraPosition - vW);
  bool under = !gl_FrontFacing;
  if (under) N = -N;
  float dist = length(cameraPosition - vW);
  vec3 L = uSunDir;
  vec2 lxz = normalize(L.xz);
  vec2 sh = cityShadow(vec3(vW.x + lxz.x * vExit, vW.y + vExit * L.y / length(L.xz), vW.z + lxz.y * vExit));
  float lit = sh.x;
  float ao = mix(0.50, 1.0, smoothstep(0.0, 14.0, vW.y - Y0));
  float seed = vStyle.z;
  vec3 alb = vec3(0.5), glow = vec3(0.0);
  float spec = 0.0, power = 20.0, metal = 0.0, sheen = 0.0;
  if (part == 1 || part == 7) {
    int wt = int(vStyle.y + 0.5);
    alb = wt == 1 ? vec3(0.56, 0.46, 0.35) : wt == 2 ? vec3(0.145, 0.068, 0.038) : vec3(0.40, 0.040, 0.022);
    float len = part == 7 ? vScale.x * 0.237 : abs(vON.x) > 0.5 ? vScale.z * 0.76 : vScale.x * 0.76;
    float n = max(2.0, floor(len / 4.6));
    float rows = max(1.0, floor(vScale.y * (part == 7 ? 0.06 : 0.5) / 5.5));
    vec2 g = vec2(vUv.x * n, vUv.y * rows);
    vec2 fw = fwidth(g) + 1e-4;
    vec2 f = fract(g), cell = floor(g);
    float far_ = smoothstep(0.35, 0.9, max(fw.x, fw.y));
    float win = boxAA(f.x, 0.24, 0.76, fw.x) * boxAA(f.y, 0.20, 0.70, fw.y);
    float on = step(hash12(cell + seed * 173.0 + vec2(vON.x * 7.0, vON.z * 13.0)), vStyle.w + 0.12);
    float pat = mix(win * on, 0.24 * (vStyle.w + 0.12), far_);
    float post = boxAA(f.x, 0.0, 0.09, fw.x);
    alb *= mix(1.0 - 0.45 * post - 0.35 * win * (1.0 - on), 0.86, far_);
    float flick = 0.9 + 0.1 * sin(uTime * 2.3 + seed * 40.0 + cell.x * 3.1);
    glow += WARM * pat * 4.2 * flick;
    glow += WARM * vec3(1.0, 0.55, 0.4) * smoothstep(0.55, 1.0, vUv.y) * vStyle.w * 0.55;   // lantern light under the eaves
  } else if (part == 2 || part == 8) {
    int pi = int(vStyle.x + 0.5);
    alb = ROOF[pi] * (0.82 + 0.36 * fract(seed * 7.13));
    float eave = abs(vON.x) > abs(vON.z) ? vScale.z : vScale.x;
    float rib = vUv.x * eave / 1.9;
    float fr = fwidth(rib) + 1e-4;
    float stripe = part == 8 ? 0.5 : mix(0.5 + 0.5 * cos(6.2831853 * rib), 0.5, smoothstep(0.2, 0.55, fr));
    alb *= 0.68 + 0.64 * stripe;
    float fv = fwidth(vUv.y) + 1e-4;
    float lip = 1.0 - smoothstep(0.045, 0.045 + fv * 1.5, vUv.y);
    float fu = fwidth(vUv.x) + 1e-4;
    float hip = part == 8 ? 0.0 : clamp(1.0 - min(vUv.x, 1.0 - vUv.x) / max(0.035, fu), 0.0, 1.0) * clamp(0.035 / fu, 0.0, 1.0);
    vec3 trim = pi == 3 ? vec3(0.95, 0.58, 0.14) : pi == 2 ? vec3(0.66, 0.44, 0.12) : vec3(0.34, 0.26, 0.19);
    alb = mix(alb, trim, clamp(lip * 0.85 + hip * 0.7, 0.0, 1.0));
    spec = pi == 3 ? 2.2 : (pi == 2 || pi == 4) ? 1.3 : 0.55;
    power = pi == 3 ? 28.0 : 18.0;
    metal = pi == 3 ? 0.85 : 0.0;
    sheen = pi == 3 ? 0.5 : (pi == 2 || pi == 4) ? 0.75 : 0.55;
    if (under) { alb = vec3(0.16, 0.035, 0.018); spec = 0.0; metal = 0.0; sheen = 0.0; glow += WARM * 0.22 * vStyle.w; }
  } else if (part == 3) {
    alb = vec3(0.95, 0.60, 0.15); spec = 3.0; power = 30.0; metal = 0.9; sheen = 0.5;
  } else if (part == 4) {
    float pink = step(0.78, fract(seed * 3.7));
    alb = mix(mix(vec3(0.028, 0.072, 0.030), vec3(0.075, 0.105, 0.028), fract(seed * 11.3)), vec3(0.56, 0.19, 0.24), pink);
    glow += alb * pink * 0.12;
  } else if (part == 5) {
    alb = vec3(0.9, 0.6, 0.2);
    glow += vec3(9.0, 4.6, 1.5) * (0.85 + 0.15 * sin(uTime * 1.7 + seed * 30.0));
  } else if (part == 6) {
    alb = vec3(0.285, 0.062, 0.038);
    float crenel = vUv.x * vScale.x / 6.0;
    float fc = fwidth(crenel) + 1e-4;
    alb *= 1.0 - 0.3 * mix(step(0.5, fract(crenel)), 0.5, smoothstep(0.2, 0.5, fc)) * smoothstep(0.78, 0.84, vUv.y);
    alb = mix(alb, vec3(0.34, 0.27, 0.21), 1.0 - smoothstep(0.16, 0.2, vUv.y));
  } else {
    alb = vec3(0.62, 0.55, 0.46) * (0.9 + 0.2 * noise2(vW.xz * 0.08));
  }
  float ndl = max(dot(N, L), 0.0);
  float wrap = part == 4 ? max(dot(N, L) * 0.5 + 0.5, 0.0) * 0.55 : ndl;
  vec3 R = reflect(-V, N);
  vec3 sky = skyColor(vec3(R.x, abs(R.y) + 0.02, R.z));
  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  vec3 col = alb * (sunLight() * wrap * lit + skyFill(N) * ao) * (1.0 - metal * 0.55);
  col += alb * sky * metal * 0.62 * ao;
  vec3 H = normalize(L + V);
  col += sunLight() * mix(vec3(0.25), alb * 2.2, metal) * spec * pow(max(dot(N, H), 0.0), power) * lit * step(0.0, dot(N, L));
  col += sky * (0.025 + 0.55 * fres) * sheen * ao;
  // warm back-light rim: the sun is ahead of the camera for most of the film
  float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0) * pow(max(dot(-V, L), 0.0), 3.0);
  col += sunLight() * rim * lit * 0.22;
  gl_FragColor = vec4(cityFinish(col, glow, vW), 1.0);
}`;

// ---------------------------------------------------------------- the city carpet shader
const CARPET_FRAG = /* glsl */`
uniform float uTime;
uniform vec4 uTpl[40];
uniform float uTplH[40];
varying vec3 vW;
${COMMON_GLSL}
${CITY_GLSL}
const float BASIN_X = ${glf(SIDE)}, NEARZ = ${glf(NEARZ)}, FARZ = ${glf(FARZ)};
const int TSEL[40] = int[40](${TSEL.flat().join(', ')});
const float HMULT[5] = float[5](${HMULT.map(glf).join(', ')});
const float LIGHT[5] = float[5](${LIGHT.map(glf).join(', ')});
const float TREEP[5] = float[5](${TREEP.map(glf).join(', ')});
const vec3 AVGROOF[5] = vec3[5](vec3(0.115, 0.108, 0.122), vec3(0.20, 0.12, 0.085), vec3(0.285, 0.205, 0.096), vec3(0.34, 0.215, 0.068), vec3(0.092, 0.105, 0.082));

uint hh(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
uint ih(int a, int b, int s) { return hh(uint(a) * 0x8da6b343u + hh(uint(b) * 0xd8163841u + uint(s))); }
float rnd(uint h) { return float(h & 0xffffu) / 65535.0; }
float lineW(int i) { return (i & 15) == 0 ? 40.0 : (i & 3) == 0 ? 18.0 : 8.0; }
int paletteOf(int d, int r) {
  if (d == 0) return r < 52 ? 0 : r < 84 ? 1 : r < 91 ? 2 : r < 95 ? 4 : 5;
  if (d == 1) return r < 36 ? 0 : r < 60 ? 1 : r < 82 ? 5 : r < 91 ? 2 : 3;
  if (d == 2) return r < 34 ? 2 : r < 70 ? 3 : r < 85 ? 4 : 0;
  if (d == 3) return r < 40 ? 3 : r < 70 ? 2 : r < 85 ? 5 : 0;
  return r < 50 ? 2 : r < 70 ? 5 : 0;
}
/* box-filtered coverage of a rectangle with half extents h, evaluated at offset d with footprint f */
float rectCov(vec2 d, vec2 h, vec2 f) {
  vec2 a = clamp((h - abs(d)) / f + 0.5, 0.0, 1.0) * min(vec2(1.0), 2.0 * h / f + 0.35);
  return a.x * a.y;
}
/* box-filtered train of lines of width w centred on multiples of P */
float pulses(float x, float P, float w, float f) {
  float a = x + 0.5 * w - 0.5 * f, b = a + f;
  float Fa = floor(a / P) * w + min(mod(a, P), w), Fb = floor(b / P) * w + min(mod(b, P), w);
  return (Fb - Fa) / f;
}
/* one soft light of radius r at offset d, energy preserving when smaller than a pixel */
float lamp(vec2 d, float r, vec2 f) {
  vec2 s = max(vec2(r), f * 0.75);
  vec2 q = d / s;
  return exp(-dot(q, q)) * r * r / (s.x * s.y);
}
float lodOf(vec2 c) {
  if (c.y > NEARZ && c.y < 4620.0 && abs(c.x) < 1150.0) return 0.0;
  if (c.y < FARZ && c.y > -3800.0 && c.x > -1500.0 && c.x < 2300.0) return 0.0;
  float d = length(c - vec2(700.0, -3000.0));
  if (c.y < FARZ && d < 5400.0) return 1.0;
  if (abs(c.x) > BASIN_X && abs(c.x) < 3400.0 && c.y >= FARZ && c.y <= NEARZ) return 1.0;
  if (c.y > NEARZ && c.y < 4620.0 && abs(c.x) < 2800.0) return 1.0;
  if (c.y < FARZ && d < 7800.0) return 2.0;
  return 3.0;
}
float sq(float x) { return x * x; }
float sdBox(vec2 p, vec2 h) { vec2 d = abs(p) - h; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
vec2 wallHalf(int i) { return i == 0 ? vec2(${WALLS[0].map(glf)}) : i == 1 ? vec2(${WALLS[1].map(glf)}) : i == 2 ? vec2(${WALLS[2].map(glf)}) : vec2(${WALLS[3].map(glf)}); }
float wallWidth(int i) { return i == 0 ? ${glf(WALL_W[0])} : i == 1 ? ${glf(WALL_W[1])} : i == 2 ? ${glf(WALL_W[2])} : ${glf(WALL_W[3])}; }
bool excludedBlock(vec2 c) {
  float x = c.x, z = c.y;
  if (z < FARZ + 34.0) {
    float d = max(0.0, ${glf(WORLD.farCliffZ)} - z), k = smoothstep(0.0, 1500.0, d);
    float cx = ${glf((WORLD.sunGap.x0 + WORLD.sunGap.x1) / 2)} + k * 420.0 * sin(d / 2300.0) + 0.045 * d;
    if (abs(x - cx) < ${glf((WORLD.sunGap.x1 - WORLD.sunGap.x0) / 2)} + 160.0 * k + 94.0) return true;
    if (abs(x - PALC.x) < 89.0) return true;
  }
  if (abs(x - PALC.x) < ${glf(PAL.hw + 144)} && abs(z - PALC.y) < ${glf(PAL.hd + 144)}) return true;
  if (length(c - vec2(${glf(MOUNT.x)}, ${glf(MOUNT.z)})) < ${glf(MOUNT.r + 34)}) return true;
  if (abs(x - ${glf(START_TEMPLE.x)}) < ${glf(START_TEMPLE.hw + 34)} && abs(z - ${glf(START_TEMPLE.z)}) < ${glf(START_TEMPLE.hd + 34)}) return true;
  if (abs(x - (-3900.0 + 650.0 * sin(z / 1900.0 + 0.7))) < 72.0 || abs(x - (5600.0 + 800.0 * sin(z / 2600.0))) < 72.0 || abs(z - (-12500.0 + 1100.0 * sin(x / 3100.0))) < 79.0) return true;
  for (int i = 0; i < 4; i++) {
    if (abs(sdBox(c - PALC, wallHalf(i))) < wallWidth(i) * 0.5 + 26.0) return true;
  }
  return false;
}

void main() {
  vec2 p = vW.xz;
  if (abs(p.x) < BASIN_X && p.y > FARZ && p.y < NEARZ) discard;
  float gd = max(0.0, ${glf(WORLD.farCliffZ)} - p.y);
  float gk = smoothstep(0.0, 1500.0, gd);
  float gcx = ${glf((WORLD.sunGap.x0 + WORLD.sunGap.x1) / 2)} + gk * 420.0 * sin(gd / 2300.0) + 0.045 * gd;
  float gh = ${glf((WORLD.sunGap.x1 - WORLD.sunGap.x0) / 2)} + 160.0 * gk;
  float gorgeD = p.y < FARZ ? abs(p.x - gcx) - gh - 60.0 : 1e6;
  if (gorgeD < 0.0) discard;
  vec2 fp = clamp(fwidth(p), vec2(0.06), vec2(4000.0));
  float fpm = max(fp.x, fp.y * 0.55);
  vec3 V = normalize(cameraPosition - vW);
  vec3 L = uSunDir;
  vec2 shT = cityShadow(vec3(p.x, Y0 + 0.6, p.y));
  vec3 sun = sunLight();
  vec3 up = vec3(0.0, 1.0, 0.0);

  // ---- block layout
  ivec2 b = ivec2(floor(p / 64.0));
  vec2 bc = (vec2(b) + 0.5) * 64.0;
  int dr = int(ih(b.x >> 3, b.y >> 3, 11) % 100u);
  int dist_ = dr < 46 ? 0 : dr < 62 ? 1 : dr < 76 ? 2 : dr < 88 ? 3 : 4;
  uint v = ih(b.x, b.y, 3);
  int tpl = TSEL[dist_ * 8 + int(v % 8u)];
  if (dist_ == 4 && ih(b.x, b.y, 5) % 3u == 0u) tpl = 8;
  if (ih(b.x, b.y, 23) % 89u == 0u) tpl = 9;
  int roofI = paletteOf(dist_, int(ih(b.x, b.y, 13) % 100u));
  int flip = int((v >> 8u) & 7u);
  float hs = (0.8 + float(ih(b.x, b.y, 19) % 1000u) / 1000.0 * 0.55) * HMULT[dist_];
  vec2 lo = vec2(-32.0 + 0.5 * lineW(b.x), -32.0 + 0.5 * lineW(b.y));
  vec2 hi = vec2(32.0 - 0.5 * lineW(b.x + 1), 32.0 - 0.5 * lineW(b.y + 1));
  vec2 span = (hi - lo) / 56.0;

  float built = excludedBlock(bc) ? 0.0 : 1.0;
  float ra = abs(p.x - (-3900.0 + 650.0 * sin(p.y / 1900.0 + 0.7)));
  float rb = abs(p.x - (5600.0 + 800.0 * sin(p.y / 2600.0)));
  float rc = abs(p.y - (-12500.0 + 1100.0 * sin(p.x / 3100.0)));
  float riverD = min(min(ra, rb) - 38.0, rc - 45.0);
  float wallD = 1e6, wallW = 20.0;
  for (int i = 0; i < 4; i++) {
    float d = abs(sdBox(p - PALC, wallHalf(i)));
    if (d < wallD) { wallD = d; wallW = wallWidth(i); }
  }

  // ---- ground: courtyard earth inside blocks, pale stone streets between them
  float lod = lodOf(bc);
  float inBlock = rectCov(p - bc - (lo + hi) * 0.5, (hi - lo) * 0.5, fp);
  float gn = noise2(p * 0.045);
  vec3 ground = mix(vec3(0.205, 0.160, 0.128), vec3(0.150, 0.112, 0.090), inBlock * built) * (0.86 + 0.28 * gn);
  vec3 gGlow = vec3(0.0);

  // ---- trees
  float treeC = 0.0; vec3 treeCol = vec3(0.0);
  {
    ivec2 tc = ivec2(floor(p / 12.0));
    uint th = ih(tc.x, tc.y, 29);
    float prob = built > 0.5 ? TREEP[dist_] : 0.22;
    if (rnd(th) < prob) {
      vec2 tp = (vec2(tc) + 0.28 + 0.44 * vec2(rnd(th >> 8u), rnd(th >> 16u))) * 12.0;
      float r = 3.0 + 2.2 * rnd(th >> 5u);
      treeC = clamp((r - length(p - tp)) / max(fpm, 0.4) + 0.5, 0.0, 1.0);
      float pink = step(0.8, rnd(th >> 11u));
      treeCol = mix(vec3(0.030, 0.070, 0.032), vec3(0.50, 0.18, 0.22), pink);
      treeCol *= 0.8 + 0.5 * clamp((p.y - tp.y) / -r, 0.0, 1.0);
    }
  }

  // ---- building footprints, ridged roofs and their shadows
  float roofC = 0.0, shadeC = 0.0; vec3 roofCol = vec3(0.0);
  float pond = (tpl == 8 && built > 0.5) ? rectCov(p - bc, vec2(22.0), fp) : 0.0;
  if (built > 0.5) {
    for (int r = 0; r < 4; r++) {
      vec4 t = uTpl[tpl * 4 + r];
      if (t.z <= 0.0) continue;
      vec2 c = t.xy, h2 = t.zw;
      if ((flip & 2) != 0) c.x = -c.x;
      if ((flip & 4) != 0) c.y = -c.y;
      if ((flip & 1) != 0) { c = c.yx; h2 = h2.yx; }
      vec2 wc = bc + lo + (c + 28.0) * span;
      vec2 wh = h2 * span;
      vec2 d = p - wc;
      float hgt = uTplH[tpl * 4 + r] * hs;
      // shadow thrown towards +z (the sun is ahead, towards -z)
      float len = hgt * 4.4;
      shadeC = max(shadeC, rectCov(vec2(d.x + d.y * 0.16, d.y - len * 0.5), vec2(wh.x, wh.y + len * 0.5), fp));
      float cov = rectCov(d, wh, fp);
      if (cov <= 0.0) continue;
      bool solid = lod < 1.5 || (lod < 2.5 && uTplH[tpl * 4 + r] >= 18.0);
      vec3 col;
      if (solid) col = vec3(0.105, 0.068, 0.058);                           // contact shade under a real building
      else {
        bool ax = wh.x >= wh.y;
        float across = ax ? d.y / wh.y : d.x / wh.x;
        float along = ax ? d.x : d.y, hl = ax ? wh.x : wh.y, hsh = ax ? wh.y : wh.x;
        vec2 nxz = ax ? vec2(0.0, sign(across)) : vec2(sign(across), 0.0);
        if (abs(along) > hl - hsh && abs(along) - (hl - hsh) > abs(across) * hsh) nxz = ax ? vec2(sign(along), 0.0) : vec2(0.0, sign(along));
        float crisp = 1.0 - smoothstep(0.35, 0.8, max(fp.x, fp.y) / (hsh * 1.4));
        vec3 N = normalize(mix(up, vec3(nxz.x * 0.62, 0.78, nxz.y * 0.62), crisp));
        vec3 alb = ROOF[roofI] * (0.8 + 0.4 * rnd(ih(b.x, b.y, 31 + r)));
        float ridge = clamp(1.0 - abs(ax ? d.y : d.x) / max(0.9, fpm * 0.7), 0.0, 1.0) * crisp * step(abs(along), hl - hsh * 0.8);
        alb = mix(alb, roofI == 3 ? vec3(1.0, 0.66, 0.2) : vec3(0.42, 0.32, 0.22), ridge * 0.7);
        float litR = mix(1.0, shT.x, shT.y);
        float ndl = max(dot(N, L), 0.0);
        vec3 H = normalize(L + V);
        vec3 R = reflect(-V, N);
        vec3 sky = skyColor(vec3(R.x, abs(R.y) + 0.02, R.z));
        col = alb * (sun * ndl * litR + skyFill(N));
        col += sun * (roofI == 3 ? alb * 3.0 : vec3(0.12)) * pow(max(dot(N, H), 0.0), 18.0) * litR * step(0.0, dot(N, L));
        col += sky * (0.03 + 0.5 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0)) * 0.6;
      }
      roofCol = mix(roofCol, col, cov / max(roofC + cov - roofC * cov, 1e-4));
      roofC = roofC + cov - roofC * cov;
    }
    if (tpl == 9 || tpl == 7) {             // octagonal plinth under a pagoda
      vec2 c = tpl == 9 ? vec2(0.0) : vec2(0.0, -14.0);
      if ((flip & 2) != 0) c.x = -c.x;
      if ((flip & 4) != 0) c.y = -c.y;
      if ((flip & 1) != 0) c = c.yx;
      vec2 d = p - (bc + lo + (c + 28.0) * span);
      float rad = tpl == 9 ? 22.0 : 12.0;
      float cov = clamp((rad - length(d)) / fpm + 0.5, 0.0, 1.0);
      roofCol = mix(roofCol, vec3(0.2, 0.15, 0.11), cov);
      roofC = max(roofC, cov);
      float len = tpl == 9 ? 520.0 : 250.0;
      shadeC = max(shadeC, rectCov(vec2(d.x + d.y * 0.16, d.y - len * 0.5), vec2(rad * 0.7, len * 0.5), fp));
    }
  }

  // ---- shadows: height field where it exists, painted block shadows beyond
  float litG = (lod < 1.5 && shT.y > 0.5) ? shT.x : min(mix(1.0, shT.x, shT.y), 1.0 - shadeC * 0.92);
  vec3 amb = skyFill(up);
  vec3 col = ground * (sun * (0.34 * litG) + amb);
  vec3 H0 = normalize(L + V);
  col += sun * 0.035 * pow(max(H0.y, 0.0), 12.0) * litG;
  col = mix(col, treeCol * (sun * 0.45 * litG + amb * 1.1), treeC * (1.0 - roofC));
  col = mix(col, roofCol, roofC);

  // ---- lights: street lanterns, window glimmers, courtyards
  float lights = built > 0.5 ? LIGHT[dist_] : 0.18;
  {
    ivec2 lc = ivec2(floor(p / 11.0));
    uint lh = ih(lc.x, lc.y, 41);
    float cellPx = 11.0 / max(fp.x, fp.y);
    float pt = 0.0;
    if (rnd(lh) < lights * 0.55) {
      vec2 lp = (vec2(lc) + 0.25 + 0.5 * vec2(rnd(lh >> 8u), rnd(lh >> 16u))) * 11.0;
      pt = lamp(p - lp, 1.15, fp) * (0.5 + rnd(lh >> 4u)) * (0.9 + 0.1 * sin(uTime * 3.0 + float(lh & 255u)));
    }
    float avg = lights * 0.55 * 3.14159 * 1.32 / 121.0;
    float far_ = 1.0 - smoothstep(0.8, 2.2, cellPx);
    gGlow += WARM * mix(pt, avg, far_) * 9.0 * (lod < 1.5 ? 0.45 : 1.0) * (1.0 - roofC * 0.5);
    // warm pools of light at the lane crossings
    vec2 gp = p - floor(p / 64.0 + 0.5) * 64.0;
    float pool = exp(-dot(gp, gp) / 90.0);
    gGlow += WARM * mix(pool, 0.069, smoothstep(10.0, 30.0, fpm)) * lights * 0.34 * (1.0 - roofC);
  }
  // clusters of night-market brilliance far out
  {
    vec2 cc = floor(p / 520.0);
    uint ch = ih(int(cc.x), int(cc.y), 53);
    if (rnd(ch) < 0.2) {
      vec2 cp = (cc + 0.25 + 0.5 * vec2(rnd(ch >> 8u), rnd(ch >> 16u))) * 520.0;
      gGlow += WARM * lamp(p - cp, 75.0, fp) * 0.5 * smoothstep(3.0, 12.0, fpm);
    }
  }

  // ---- far average, so distance reads as texture without shimmer
  float farW = smoothstep(7.0, 30.0, fpm) * built;
  if (farW > 0.0) {
    float litA = (lod < 1.5 && shT.y > 0.5) ? shT.x : 0.58 * mix(1.0, shT.x, shT.y);
    vec3 alb = AVGROOF[dist_] * (0.75 + 0.5 * rnd(ih(b.x >> 1, b.y >> 1, 61)) * (1.0 - smoothstep(60.0, 140.0, fpm)) + 0.25 * smoothstep(60.0, 140.0, fpm));
    vec3 avgC = mix(vec3(0.185, 0.145, 0.118) * (sun * 0.18 * litA + amb), alb * (sun * 0.36 * litA + skyFill(vec3(0.0, 0.8, 0.6))), 0.55);
    vec3 R = reflect(-V, up);
    avgC += skyColor(vec3(R.x, abs(R.y) + 0.05, R.z)) * 0.025;
    col = mix(col, avgC, farW);
  }
  // large-scale variation: wards brighter and darker, gardens, low hills of forest
  float big = noise2(p / 1700.0) * 0.65 + noise2(p / 520.0 + 7.0) * 0.35;
  col *= 0.70 + 0.62 * big;
  float forest = smoothstep(0.66, 0.74, noise2(p / 2300.0 + 31.0) * 0.8 + noise2(p / 410.0) * 0.2) * smoothstep(9000.0, 12000.0, length(p - PALC));
  col = mix(col, vec3(0.030, 0.060, 0.045) * (sun * 0.4 + amb) * (0.7 + 0.6 * noise2(p / 90.0)), forest);
  gGlow *= 1.0 - forest;

  // ---- great avenues: gilt paving with a double row of lanterns running to the horizon
  {
    float avx = pulses(p.x, 1024.0, 40.0, fp.x), avz = pulses(p.y, 1024.0, 40.0, fp.y);
    float av = max(avx, avz) * (1.0 - roofC);
    col = mix(col, vec3(0.34, 0.26, 0.19) * (sun * 0.30 * litG + amb), av * 0.8);
    float mx = abs(mod(p.x + 512.0, 1024.0) - 512.0), mz = abs(mod(p.y + 512.0, 1024.0) - 512.0);
    float sx = max(1.5, fp.x * 0.8), sz = max(1.5, fp.y * 0.8);
    float rowX = exp(-sq((mx - 16.0) / sx)) * 1.5 / sx, rowZ = exp(-sq((mz - 16.0) / sz)) * 1.5 / sz;
    float dx_ = exp(-sq((mod(p.y, 24.0) - 12.0) / 2.2)), dz_ = exp(-sq((mod(p.x, 24.0) - 12.0) / 2.2));
    dx_ = mix(dx_, 0.16, smoothstep(5.0, 11.0, fp.y)); dz_ = mix(dz_, 0.16, smoothstep(5.0, 11.0, fp.x));
    gGlow += WARM * (rowX * dx_ + rowZ * dz_) * 6.5 * (1.0 - forest * 0.8);
  }

  // ---- the imperial avenue from the palace gate towards the camera and on past it
  if (p.y < FARZ) {
    float ax = abs(p.x - PALC.x);
    float out_ = step(${glf(PAL.hd + 100)}, abs(p.y - PALC.y));
    float cov = clamp((55.0 - ax) / fp.x + 0.5, 0.0, 1.0) * out_;
    vec3 stone = vec3(0.46, 0.39, 0.30) * (0.85 + 0.2 * noise2(p * 0.03)) * (1.0 - 0.18 * pulses(p.y, 18.0, 1.2, fp.y));
    col = mix(col, stone * (sun * 0.36 * litG + amb), cov);
    col = mix(col, vec3(0.9, 0.55, 0.16) * (sun * 0.4 + amb), clamp((6.0 - ax) / fp.x + 0.5, 0.0, 1.0) * out_);
    float s = max(1.6, fp.x * 0.8);
    float rows = exp(-sq((ax - 46.0) / s)) * 1.6 / s;
    float dots = mix(exp(-sq((mod(p.y, 20.0) - 10.0) / 2.0)), 0.18, smoothstep(4.0, 10.0, fp.y));
    gGlow += WARM * rows * dots * 11.0 * out_;
  }

  // ---- ramparts (flat paint for the far ones, a footing for the near)
  {
    float cov = clamp((wallW * 0.5 - wallD) / max(fp.x, fp.y) + 0.5, 0.0, 1.0);
    float sig = max(2.0, fpm * 0.8);
    col = mix(col, vec3(0.26, 0.085, 0.05) * (sun * 0.35 * litG + amb), cov);
    gGlow += WARM * exp(-sq(wallD / sig)) * (2.0 / sig) * 1.4 * smoothstep(5.0, 14.0, fpm);
  }

  // ---- palace precinct: marble courts, the golden river, a moat
  float pd = sdBox(p - PALC, vec2(${glf(PAL.hw)}, ${glf(PAL.hd)}));
  float water = 0.0;
  if (pd < 100.0) {
    float inPal = clamp(-pd / max(fp.x, fp.y) + 0.5, 0.0, 1.0);
    vec2 q = p - PALC;
    float tile = max(pulses(q.x, 24.0, 1.4, fp.x), pulses(q.y, 24.0, 1.4, fp.y));
    float court = rectCov(vec2(q.x, q.y - 330.0), vec2(300.0, 400.0), fp);
    vec3 pave = mix(vec3(0.30, 0.225, 0.170), vec3(0.68, 0.60, 0.49), court) * (1.0 - 0.22 * tile) * (0.86 + 0.25 * noise2(p * 0.025));
    float axis = clamp((16.0 - abs(q.x)) / fp.x + 0.5, 0.0, 1.0);
    pave = mix(pave, vec3(0.86, 0.62, 0.30), axis);
    float garden = rectCov(vec2(abs(q.x) - 480.0, q.y + 620.0), vec2(150.0, 260.0), fp);
    pave = mix(pave, vec3(0.045, 0.095, 0.05) * (0.6 + 0.9 * noise2(p * 0.09)), garden);
    col = mix(col, pave * (sun * 0.38 * litG + amb), inPal);
    gGlow = mix(gGlow, vec3(0.0), inPal * 0.85);
    // golden-water canal bowing across the forecourt
    float cz = 680.0 - 90.0 * cos(clamp(q.x / 420.0, -1.5, 1.5));
    water = max(water, clamp((16.0 - abs(q.y - cz)) / fp.y + 0.5, 0.0, 1.0) * step(abs(q.x), 560.0));
    // the moat
    water = max(water, clamp((28.0 - abs(pd - 56.0)) / max(fp.x, fp.y) + 0.5, 0.0, 1.0) * step(14.0, abs(q.x) + (q.y > 0.0 ? 0.0 : 1000.0)));
  }
  // rivers and ponds
  water = max(water, clamp(-riverD / max(fp.x, fp.y) + 0.5, 0.0, 1.0));
  water = max(water, pond * (1.0 - roofC));
  if (water > 0.0) {
    float amp = 0.10 * (1.0 - smoothstep(1.0, 14.0, fpm));
    vec2 w = vec2(noise2(p * 0.11 + vec2(uTime * 0.35, 0.0)), noise2(p * 0.13 - vec2(0.0, uTime * 0.3))) - 0.5;
    vec3 n = normalize(vec3(w.x * amp, 1.0, w.y * amp));
    vec3 R = reflect(-V, n);
    R.y = abs(R.y) + 0.01;
    float fres = 0.14 + 0.86 * pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
    vec3 wc = vec3(0.012, 0.045, 0.060) + skyColor(R) * fres * 1.25;
    float sd = max(dot(R, L), 0.0);
    wc += sun * (pow(sd, 26.0) * 0.75 + pow(sd, 400.0) * 5.0);
    col = mix(col, wc, water);
    gGlow *= 1.0 - water;
  }

  // ---- embankment road along the rim of the gorge and of the great basin
  {
    float rimD = min(gorgeD, p.y > FARZ && p.y < NEARZ ? abs(p.x) - BASIN_X : sdBox(p - vec2(0.0, 0.5 * (FARZ + NEARZ)), vec2(BASIN_X, 0.5 * (NEARZ - FARZ))));
    float road = clamp((34.0 - rimD) / max(fp.x, fp.y) + 0.5, 0.0, 1.0);
    col = mix(col, vec3(0.40, 0.31, 0.22) * (sun * 0.34 + amb), road);
    float sig = max(2.2, fpm * 0.8);
    gGlow += WARM * exp(-sq((rimD - 12.0) / sig)) * (2.2 / sig) * 1.7;
  }

  gl_FragColor = vec4(cityFinish(col, gGlow, vW), 1.0);
}`;

// ---------------------------------------------------------------- lantern sprites
const LIGHT_VERT = /* glsl */`
attribute vec3 aColor; attribute float aSize, aPhase;
uniform float uProj, uMin, uTime;
varying vec3 vCol;
${COMMON_GLSL}
void main() {
  vec4 mv = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = aSize * uProj / max(-mv.z, 1.0);
  float cpx = max(px, uMin);
  gl_PointSize = min(cpx, 48.0);
  float flick = 0.86 + 0.14 * sin(uTime * (2.0 + fract(aPhase * 7.7) * 3.0) + aPhase * 40.0);
  float hz = hazeAmount(cameraPosition, position);
  vCol = aColor * pow(px / cpx, 1.05) * flick * (1.0 - 0.8 * hz) * smoothstep(4.0, 30.0, -mv.z);
}`;
const LIGHT_FRAG = /* glsl */`
varying vec3 vCol;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  gl_FragColor = vec4(vCol * (exp(-r2 * 5.0) * 1.1 + 0.12 * (1.0 - r2)), 1.0);
}`;

// ---------------------------------------------------------------- far mountains
const MOUNT_FRAG = /* glsl */`
uniform float uTime;
varying vec3 vW; varying float vH;
${COMMON_GLSL}
void main() {
  vec3 col = mix(vec3(0.050, 0.052, 0.095), vec3(0.17, 0.105, 0.11), pow(vH, 2.0));
  col += vec3(0.10, 0.05, 0.03) * noise2(vW.xz / 900.0 + vW.y / 400.0) * vH;
  float a = hazeAmount(cameraPosition, vW);
  a = mix(a, 1.0, 0.30 * (1.0 - vH));                   // mist pooling at their feet
  gl_FragColor = vec4(mix(col, hazeColor(cameraPosition, vW), clamp(a * 0.93, 0.0, 0.97)), 1.0);
}`;

export async function create({ scene, camera, size }) {
  const group = new THREE.Group();
  group.name = 'farcity';
  scene.add(group);
  const R = rng(1789);

  // ---------------------------------------------------------- instance collection
  const geos = {
    hall0: hallGeo(0), hall1: hallGeo(1), grand: grandHallGeo(), pagoda: pagodaGeo(7), tower: pagodaGeo(13),
    wall: wallGeo(), box: boxGeo(), tree: treeGeo(),
  };
  const bins = new Map();
  const solids = [];      // footprints for the shadow height field: [x, z, hw, hd, topHeight]
  function put(type, x, y, z, rot, sx, sy, sz, style, chunk = 2200) {
    const key = `${type}|${chunk}|${Math.floor(x / chunk)}|${Math.floor(z / chunk)}`;
    let b = bins.get(key);
    if (!b) bins.set(key, b = { type, items: [] });
    b.items.push([x, y, z, rot, sx, sy, sz, style[0], style[1], style[2], style[3]]);
  }
  const style = (roof, wall = 0, light = 0.45) => [roof, wall, R(), light];
  function hall(type, x, z, hw, hd, h, st, base = Y0, chunk) {
    const along = hw >= hd;
    put(type, x, base, z, along ? 0 : Math.PI / 2, (along ? hw : hd) * 2.04, h, (along ? hd : hw) * 2.12, st, chunk);
    solids.push([x, z, hw, hd, base - Y0 + h * 0.84]);
  }
  function pagoda(x, z, radius, height, st, base = Y0, type = 'pagoda', chunk = 6000) {
    put(type, x, base, z, 0, radius * 2, height, radius * 2, st, chunk);
    const b = base - Y0;
    solids.push([x, z, radius * 0.62, radius * 0.62, b + height * 0.55]);
    solids.push([x, z, radius * 0.34, radius * 0.34, b + height * 0.92]);
  }

  // lantern sprites
  const lamps = new Map();
  function lantern(x, y, z, r, g, b, sizeM) {
    const tile = Math.hypot(x - 700, z + 3000) < 9000 ? 3000 : 24000;
    const key = `${tile}|${Math.floor(x / tile)}|${Math.floor(z / tile)}`;
    let l = lamps.get(key);
    if (!l) lamps.set(key, l = { pos: [], col: [], size: [], ph: [] });
    l.pos.push(x, y, z); l.col.push(r, g, b); l.size.push(sizeM); l.ph.push(R());
  }
  const warmLamp = (x, y, z, s = 2.6, k = 1) => {
    const q = R();
    if (q < 0.03) lantern(x, y, z, 1.4 * k, 4.6 * k, 4.2 * k, s);         // jade festival lamps
    else if (q < 0.2) lantern(x, y, z, 7.0 * k, 1.3 * k, 0.45 * k, s);    // red
    else lantern(x, y, z, 6.4 * k, 3.0 * k, 0.95 * k, s);
  };

  // ---------------------------------------------------------- the wards
  const TREE_ST = () => [0, 0, R(), 0];
  for (let bx = Math.floor(-8200 / 64); bx <= Math.ceil(9400 / 64); bx++) {
    for (let bz = Math.floor(-10900 / 64); bz <= Math.ceil(4620 / 64); bz++) {
      const cx = (bx + 0.5) * 64, cz = (bz + 0.5) * 64;
      const lod = lodAt(cx, cz);
      if (lod === 3) continue;
      const b = blockInfo(bx, bz);
      if (!b) continue;
      const chunk = lod === 0 ? 1100 : 2200;
      const st = () => style(b.roof, b.dist >= 2 && b.dist <= 3 ? 0 : b.wall, LIGHT[b.dist]);
      const rects = [];
      for (const t of TPL[b.tpl]) {
        if (t[2] <= 0) continue;
        const r = blockRect(b, t);
        rects.push(r);
        if (lod === 2 && t[4] < 18) continue;
        hall(lod === 0 ? 'hall0' : 'hall1', r.x, r.z, r.hw, r.hd, r.h * 1.16, st(), Y0, chunk);
        if (lod === 0 && b.dist !== 4 && R() < 0.55) {      // a pair of lanterns by the door
          const along = r.hw >= r.hd, side = R() < 0.5 ? -1 : 1;
          for (const k of [-0.28, 0.28]) {
            warmLamp(r.x + (along ? r.hw * k : side * r.hw * 0.9), Y0 + r.h * 0.5, r.z + (along ? side * r.hd * 0.9 : r.hd * k), 1.7, 0.8);
          }
        }
      }
      if (b.tpl === 9 || b.tpl === 7) {
        const w = blockRect(b, b.tpl === 9 ? [0, 0, 1, 1, 0] : [0, -14, 1, 1, 0]);
        const big = b.tpl === 9;
        const h = big ? 95 + R() * R() * 110 : 52 + R() * 26;
        const rad = big ? 20 + h * 0.055 : 13;
        pagoda(w.x, w.z, rad, h, style(R() < 0.6 ? 3 : 2, 0, 0.7), Y0, 'pagoda', chunk);
        if (big) lantern(w.x, Y0 + h * 0.99, w.z, 14, 7.5, 2.4, 7);
      }
      // trees stand on the same cells the carpet paints
      if (lod === 0 || (lod === 1 && Math.hypot(cx - 600, cz + 3000) < 2700)) {
        for (let tx = Math.floor((cx - 28) / 12); tx <= Math.floor((cx + 28) / 12); tx++) {
          for (let tz = Math.floor((cz - 28) / 12); tz <= Math.floor((cz + 28) / 12); tz++) {
            const th = ih(tx, tz, 29);
            if ((th & 0xffff) / 65535 >= TREEP[b.dist]) continue;
            const x = (tx + 0.28 + 0.44 * (((th >>> 8) & 0xffff) / 65535)) * 12;
            const z = (tz + 0.28 + 0.44 * (((th >>> 16) & 0xffff) / 65535)) * 12;
            if (Math.abs(x - cx) >= 32 || Math.abs(z - cz) >= 32) continue;
            const r = 3.0 + 2.2 * (((th >>> 5) & 0xffff) / 65535);
            if (rects.some(q => Math.abs(x - q.x) < q.hw + r * 0.5 && Math.abs(z - q.z) < q.hd + r * 0.5)) continue;
            put('tree', x, Y0, z, R() * 6.28, r * 2.1, r * 2.0, r * 2.1, TREE_ST(), chunk);
          }
        }
      }
      // street lanterns at the lane crossings
      if (lod <= 1 && R() < 0.35 + LIGHT[b.dist] * 0.6) warmLamp(bx * 64, Y0 + 6, bz * 64, 3.0, 0.8);
    }
  }

  // ---------------------------------------------------------- the temple court below the opening
  {
    const { x, z } = START_TEMPLE;
    for (let i = 0; i < 3; i++) put('box', x, Y0 + i * 5, z - 40, 0, 190 - i * 34, 5, 130 - i * 26, style(3), 1100);
    hall('grand', x, z - 40, 55, 32, 62, style(3, 0, 0.9), Y0 + 15, 1100);
    hall('grand', x, z + 105, 34, 18, 32, style(3, 0, 0.8), Y0, 1100);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 5; k++) hall('hall0', x + s * 150, z - 140 + k * 66, 14, 28, 21, style(2, 0, 0.6), Y0, 1100);
      pagoda(x + s * 160, z + 132, 20, 105, style(3, 0, 0.8), Y0, 'pagoda', 1100);
    }
    for (let k = -170; k <= 170; k += 17) {
      warmLamp(x + k, Y0 + 7, z + START_TEMPLE.hd - 8, 3, 1);
      warmLamp(x + k, Y0 + 7, z - START_TEMPLE.hd + 8, 3, 1);
      warmLamp(x - START_TEMPLE.hw + 12, Y0 + 7, z + k * 0.9, 3, 1);
      warmLamp(x + START_TEMPLE.hw - 12, Y0 + 7, z + k * 0.9, 3, 1);
    }
  }

  // ---------------------------------------------------------- the imperial palace
  {
    const { x, z, hw, hd } = PAL;
    const wallLine = (x0, z0, x1, z1, h, t) => {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(len / 90), rot = Math.atan2(-(z1 - z0), x1 - x0);
      for (let i = 0; i < n; i++) {
        const k = (i + 0.5) / n, wx = x0 + (x1 - x0) * k, wz = z0 + (z1 - z0) * k;
        put('wall', wx, Y0, wz, rot, len / n + 0.6, h, t, style(3), 2200);
        const flat = Math.abs(z1 - z0) < 1;
        solids.push([wx, wz, flat ? len / n / 2 : t / 2, flat ? t / 2 : len / n / 2, h]);
        for (let j = 0; j < 4; j++) {
          const kk = (i + (j + 0.5) / 4) / n;
          warmLamp(x0 + (x1 - x0) * kk, Y0 + h * 1.32, z0 + (z1 - z0) * kk, 3.4, 1.1);
        }
      }
    };
    const rect = (cx, cz, a, b, h, t) => {
      wallLine(cx - a, cz + b, cx + a, cz + b, h, t); wallLine(cx - a, cz - b, cx + a, cz - b, h, t);
      wallLine(cx - a, cz - b, cx - a, cz + b, h, t); wallLine(cx + a, cz - b, cx + a, cz + b, h, t);
    };
    rect(x, z, hw, hd, 36, 26);
    rect(x, z - 190, 430, 640, 24, 16);
    // gatehouses and corner towers
    const gate = (gx, gz, w, d, rot = false) => {
      put('wall', gx, Y0, gz, rot ? Math.PI / 2 : 0, w * 2, 40, d * 2.2, style(0), 2200);
      hall('grand', gx, gz, rot ? d : w * 0.92, rot ? w * 0.92 : d, 72, style(3, 0, 0.95), Y0 + 46);
    };
    gate(x, z + hd, 105, 36); gate(x, z - hd, 70, 28); gate(x - hw, z, 70, 28, true); gate(x + hw, z, 70, 28, true);
    gate(x, z - 190 + 640, 66, 22);
    for (const s of [-1, 1]) {                       // the south gate's wings reach towards the visitor
      put('box', x + s * 138, Y0, z + hd + 62, 0, 48, 40, 150, style(0), 2200);
      hall('grand', x + s * 138, z + hd + 118, 32, 32, 54, style(3, 0, 0.9), Y0 + 40);
      for (const t of [-1, 1]) {
        put('box', x + s * hw, Y0, z + t * hd, 0, 76, 40, 76, style(0), 2200);
        hall('grand', x + s * hw, z + t * hd, 40, 40, 66, style(3, 0, 0.9), Y0 + 40);
      }
    }
    // three-tiered white terrace and the Hall of Supreme Radiance
    const tz = z + 60;
    for (let i = 0; i < 3; i++) {
      const a = 400 - i * 70, d = 300 - i * 55;
      put('box', x, Y0 + i * 14, tz - i * 20, 0, a, 14, d, style(0), 2200);
      solids.push([x, tz - i * 20, a / 2, d / 2, (i + 1) * 14]);
      for (let k = -a / 2; k <= a / 2; k += 13) warmLamp(x + k, Y0 + (i + 1) * 14 + 3, tz - i * 20 + d / 2, 2.8, 1.2);
      for (let k = -d / 2; k <= d / 2; k += 13) for (const s of [-1, 1]) warmLamp(x + s * a / 2, Y0 + (i + 1) * 14 + 3, tz - i * 20 + k, 2.8, 1.2);
    }
    hall('grand', x, tz - 40, 112, 58, 118, style(3, 0, 1.0), Y0 + 42);
    hall('grand', x, z - 195, 40, 40, 62, style(3, 0, 0.9), Y0);
    hall('grand', x, z - 330, 90, 42, 84, style(3, 0, 0.95), Y0);
    for (const s of [-1, 1]) {
      hall('grand', x + s * 265, tz - 30, 28, 62, 56, style(3, 0, 0.8), Y0);
      for (let k = 0; k < 11; k++) {
        const hz = z + 640 - k * 118;
        hall('hall0', x + s * 360, hz, 18, 46, 29, style(3, 0, 0.7));
        warmLamp(x + s * 322, Y0 + 8, hz, 3.2, 1.2);
      }
      for (let k = 0; k < 17; k++) for (let m = 0; m < 3; m++) {   // dense courts between the inner and outer walls
        const hx = x + s * (480 + m * 78), hz = z + 860 - k * 105;
        if (Math.abs(hz - (z - 620)) < 270 && m < 3) { if (R() < 0.8) put('tree', hx + (R() - 0.5) * 50, Y0, hz + (R() - 0.5) * 60, R() * 6, 34, 30, 34, TREE_ST(), 2200); continue; }
        if (Math.abs(hz - z) < 90 || (m === 2 && Math.abs(hx - x) > hw - 60)) continue;
        hall('hall0', hx, hz, 30, 17, 22 + R() * 10, style(R() < 0.75 ? 3 : 2, 0, 0.55));
        if (R() < 0.5) warmLamp(hx, Y0 + 9, hz + 24, 3.0, 1);
      }
      // processional rows down the forecourt
      for (let k = 0; k < 26; k++) {
        warmLamp(x + s * 44, Y0 + 7, z + 230 + k * 28, 3.6, 1.3);
        if (k % 3 === 0) hall('hall0', x + s * 255, z + 300 + k * 22, 12, 26, 20, style(3, 0, 0.8));
      }
      for (let k = -3; k <= 3; k += 1.5) put('box', x + s * 0 + k * 70 * (s > 0 ? 1 : 0), Y0 + 0.5, z + 590 + Math.abs(k) * 6, 0, 22, 5, 52, style(0), 2200);   // marble bridges
      pagoda(x + s * 560, z - 860, 56, 330, style(3, 0, 0.9));
      lantern(x + s * 560, Y0 + 328, z - 860, 16, 9, 3, 12);
    }
    // the Celestial Pagoda: a kilometre of gold and light
    const tx = x, tzz = z - 800;
    for (let i = 0; i < 3; i++) { put('box', tx, Y0 + i * 18, tzz, 0, 360 - i * 60, 18, 360 - i * 60, style(0), 2200); put('box', tx, Y0 + i * 18, tzz, Math.PI / 4, 360 - i * 60, 17.6, 360 - i * 60, style(0), 2200); }
    solids.push([tx, tzz, 170, 170, 54]);
    pagoda(tx, tzz, 150, 1080, style(3, 0, 1.0), Y0 + 54, 'tower', 12000);
    lantern(tx, Y0 + 54 + 1076, tzz, 42, 24, 8, 36);
    for (let i = 0; i < 13; i++) {                // a ring of lamps on every eave
      const f = 1 - 0.46 * i / 13, y = Y0 + 54 + (0.03 + (i + 0.72) * 0.84 / 13) * 1080, r = 150 * f * 1.02;
      for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2 + Math.PI / 8; warmLamp(tx + Math.cos(a) * r, y, tzz + Math.sin(a) * r, 5.5, 1.3); }
    }
  }

  // ---------------------------------------------------------- the temple mount
  {
    const { x, z } = MOUNT;
    const tiers = [[640, 46], [480, 46], [330, 46]];
    let y = Y0;
    for (const [w, h] of tiers) {
      put('box', x, y, z, 0, w, h, w, style(0), 2200);
      put('box', x, y, z, Math.PI / 4, w * 0.99, h - 0.5, w * 0.99, style(0), 2200);
      solids.push([x, z, w / 2, w / 2, y - Y0 + h]);
      y += h;
      for (let k = 0; k < 56; k++) { const a = k / 56 * Math.PI * 2; warmLamp(x + Math.cos(a) * w * 0.52, y + 4, z + Math.sin(a) * w * 0.52, 3.6, 1.2); }
    }
    pagoda(x, z, 66, 460, style(2, 0, 0.9), y, 'tower', 12000);
    lantern(x, y + 458, z, 22, 13, 5, 18);
    for (let k = 0; k < 8; k++) {
      const a = k / 8 * Math.PI * 2 + 0.2;
      pagoda(x + Math.cos(a) * 255, z + Math.sin(a) * 255, 20, 115, style(3, 0, 0.8), Y0 + 46);
      hall('grand', x + Math.cos(a + 0.39) * 195, z + Math.sin(a + 0.39) * 195, 34, 22, 40, style(3, 0, 0.8), Y0 + 92);
    }
  }

  // ---------------------------------------------------------- concentric ramparts and their gate towers
  for (let i = 0; i < WALLS.length; i++) {
    const [a, b] = WALLS[i], h = WALL_H[i], t = WALL_W[i];
    const sides = [[-a, b, a, b], [-a, -b, a, -b], [-a, -b, -a, b], [a, -b, a, b]];
    for (const [x0, z0, x1, z1] of sides) {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.ceil(len / 120), rot = Math.atan2(-(z1 - z0), x1 - x0);
      const flat = z0 === z1;
      for (let s = 0; s < n; s++) {
        const k = (s + 0.5) / n, x = PAL.x + x0 + (x1 - x0) * k, z = PAL.z + z0 + (z1 - z0) * k;
        if (z > FARZ - 80 && Math.abs(x) < SIDE + 80 && z < NEARZ + 80) continue;
        if (z > NEARZ) continue;
        const g = gorgeAt(z);
        if (z < FARZ && Math.abs(x - g.cx) < g.half + 60 + (flat ? len / n / 2 : t)) continue;
        if (Math.hypot(x - MOUNT.x, z - MOUNT.z) < MOUNT.r + 60) continue;
        if (Math.hypot(x - 700, z + 3000) > 21000) continue;
        put('wall', x, Y0, z, rot, len / n + 1, h, t, style(i < 2 ? 3 : 0), i < 2 ? 2200 : 9000);
        solids.push([x, z, flat ? len / n / 2 : t / 2, flat ? t / 2 : len / n / 2, h]);
        if (s % 7 === 3) {
          const major = s % 21 === 10;
          const w = t * (major ? 2.4 : 1.4);
          put('box', x, Y0, z, rot, w * 1.5, h * 1.25, w, style(0), i < 2 ? 2200 : 9000);
          hall('grand', x, z, flat ? w * 0.8 : w * 0.55, flat ? w * 0.55 : w * 0.8, h * (major ? 2.2 : 1.5), style(3, 0, 0.9), Y0 + h * 1.25, 9000);
          lantern(x, Y0 + h * (major ? 3.5 : 2.8), z, 9, 4.8, 1.5, 7);
        }
        if (i < 2) for (let j = 0; j < 3; j++) {
          const kk = (s + (j + 0.5) / 3) / n;
          warmLamp(PAL.x + x0 + (x1 - x0) * kk, Y0 + h * 1.3, PAL.z + z0 + (z1 - z0) * kk, 3.6, 1);
        }
      }
    }
  }

  // ---------------------------------------------------------- towers, to the horizon
  {
    let placed = 0;
    for (let tries = 0; tries < 4000 && placed < 620; tries++) {
      const rr = 2200 + Math.pow(R(), 1.25) * 40000, a = R() * Math.PI * 2;
      const x = 700 + Math.cos(a) * rr, z = -3000 + Math.sin(a) * rr;
      if (excluded(x, z, 60)) continue;
      const q = R();
      const h = q > 0.965 ? 380 + R() * 260 : q > 0.8 ? 200 + R() * 120 : 90 + R() * 90;
      if (rr < 4200 && h > 330) continue;
      pagoda(x, z, h * (0.085 + R() * 0.03) + 10, h, style(R() < 0.55 ? 3 : 2, 0, 0.75), Y0, 'pagoda', rr < 10000 ? 7000 : 24000);
      lantern(x, Y0 + h * 0.99, z, 12, 6.5, 2.0, 6 + h * 0.025);
      if (h > 300) {
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pagoda(x + dx * h * 0.33, z + dz * h * 0.33, 18, h * 0.3, style(3, 0, 0.7), Y0, 'pagoda', 9000);
        for (let k = 0; k < 18; k++) lantern(x + Math.cos(k / 18 * 6.283) * h * 0.2, Y0 + h * 0.3, z + Math.sin(k / 18 * 6.283) * h * 0.2, 6.4, 3, 0.95, 5);
      }
      placed++;
    }
  }

  // ---------------------------------------------------------- crowns of the cliffs: towers and lamps on every rim
  {
    const rimTower = (x, z, h, k = 0) => {
      if (pathDistance(x, Y0 + h * 0.6, z, 80) < 60) return;
      pagoda(x, z, h * 0.11 + 8, h, style(k % 3 === 0 ? 2 : 3, 0, 0.8), Y0, 'pagoda', 1800);
      lantern(x, Y0 + h * 0.99, z, 12, 6.2, 2.0, 5);
    };
    // the far cliff (seen silhouetted from the harbour) and the side cliffs
    let k = 0;
    for (let x = -SIDE - 40; x <= SIDE + 40; x += 118 + R() * 90, k++) {
      if (x > -30 && x < 720) continue;
      const z = FARZ - 55 - R() * 40;
      rimTower(x, z, (k % 5 === 2 ? 165 : 66 + R() * 50), k);
      hall('grand', x + 55, z - 25 - R() * 30, 24 + R() * 14, 15, 30 + R() * 18, style(3, 0, 0.8), Y0, 1800);
    }
    rimTower(-70, FARZ - 80, 200, 1); rimTower(735, FARZ - 80, 215, 1);      // sentinels of the sun gorge
    for (const s of [-1, 1]) {
      for (let z = FARZ - 40; z <= NEARZ; z += 150 + R() * 130, k++) {
        const x = s * (SIDE + 45 + R() * 40);
        rimTower(x, z, (k % 5 === 1 ? 160 : 62 + R() * 55), k);
        hall('grand', x + s * 40, z + 60, 15, 24 + R() * 12, 28 + R() * 16, style(R() < 0.6 ? 3 : 2, 0, 0.8), Y0, 1800);
      }
    }
    // the near rim: two great towers frame the dive
    rimTower(-390, NEARZ + 60, 210, 1); rimTower(230, NEARZ + 75, 185, 1);
    for (let x = -SIDE; x <= SIDE; x += 160 + R() * 120, k++) {
      if (x > -480 && x < 320) continue;
      rimTower(x, NEARZ + 35 + R() * 40, 55 + R() * 70, k);
    }
    // rim lamps
    for (let x = -SIDE; x <= SIDE; x += 11) {
      warmLamp(x, Y0 + 5, NEARZ + 8, 2.8, 1);
      if (x < 40 || x > 640) warmLamp(x, Y0 + 5, FARZ - 8, 3.4, 1.15);
    }
    for (let z = FARZ; z <= NEARZ; z += 12) for (const s of [-1, 1]) warmLamp(s * (SIDE + 10), Y0 + 5, z, 3.0, 1);
    // the golden gorge: lamp strings and watchtowers on both lips, all the way to the sun
    for (let z = FARZ - 20; z > -34000;) {
      const step = z > -8000 ? 17 : z > -16000 ? 34 : 80;
      const g = gorgeAt(z);
      for (const s of [-1, 1]) warmLamp(g.cx + s * (g.half + 72), Y0 + 5, z, step > 40 ? 8 : 3.6, 1.1);
      z -= step;
    }
    for (let z = FARZ - 330; z > -17000; z -= 300 + R() * 260, k++) {
      const s = k % 2 ? 1 : -1, g = gorgeAt(z), x = g.cx + s * (g.half + 125 + R() * 50);
      if (Math.abs(x - PAL.x) < PAL.hw + 190 && Math.abs(z - PAL.z) < PAL.hd + 190) continue;
      rimTower(x, z, 75 + R() * 105, k);
    }
  }

  // ---------------------------------------------------------- build instanced meshes
  const rectA = { x0: -2048, z0: 3320, t: 4, w: 1024, h: 384 };
  const rectB = { x0: -6144, z0: -10640, t: 8, w: 1536, h: 1132 };
  function shadowField(rc) {
    const { x0, z0, t, w, h } = rc;
    const H = new Float32Array(w * h), S = new Float32Array(w * h).fill(-1);
    for (const [x, z, hw, hd, top] of solids) {
      const i0 = Math.max(0, Math.ceil((x - hw - x0) / t - 0.5)), i1 = Math.min(w - 1, Math.floor((x + hw - x0) / t - 0.5));
      const j0 = Math.max(0, Math.ceil((z - hd - z0) / t - 0.5)), j1 = Math.min(h - 1, Math.floor((z + hd - z0) / t - 0.5));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (H[j * w + i] < top) H[j * w + i] = top;
    }
    // sweep from the sunward edge (small z) outwards
    const lean = SUN_DIR[0] / -SUN_DIR[2], drop = SUN_DIR[1] / Math.hypot(SUN_DIR[0], SUN_DIR[2]) * t * Math.hypot(1, lean);
    for (let j = 1; j < h; j++) {
      const p = (j - 1) * w;
      for (let i = 0; i < w; i++) {
        const q = Math.min(w - 1.001, i + lean), a = Math.floor(q), f = q - a;
        const occ = Math.max(H[p + a] * (1 - f) + H[p + a + 1] * f, S[p + a] * (1 - f) + S[p + a + 1] * f);
        S[j * w + i] = occ - drop;
      }
    }
    const half = new Uint16Array(w * h);
    for (let i = 0; i < w * h; i++) half[i] = THREE.DataUtils.toHalfFloat(S[i]);
    const tex = new THREE.DataTexture(half, w, h, THREE.RedFormat, THREE.HalfFloatType);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }
  const cityUniforms = {
    uShA: { value: shadowField(rectA) }, uShB: { value: shadowField(rectB) },
    uRectA: { value: new THREE.Vector4(rectA.x0, rectA.z0, 1 / (rectA.w * rectA.t), 1 / (rectA.h * rectA.t)) },
    uRectB: { value: new THREE.Vector4(rectB.x0, rectB.z0, 1 / (rectB.w * rectB.t), 1 / (rectB.h * rectB.t)) },
  };

  const buildMat = new THREE.ShaderMaterial({
    uniforms: commonUniforms(cityUniforms), vertexShader: BUILD_VERT, fragmentShader: BUILD_FRAG, side: THREE.DoubleSide,
  });
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), vp = new THREE.Vector3(), vs = new THREE.Vector3();
  for (const { type, items } of bins.values()) {
    const base = geos[type];
    const g = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'aPart', 'aUv']) g.setAttribute(name, base.attributes[name]);
    g.boundingSphere = base.boundingSphere.clone();
    const st = new Float32Array(items.length * 4);
    const mesh = new THREE.InstancedMesh(g, buildMat, items.length);
    items.forEach((it, i) => {
      const [x, y, z, rot, sx, sy, sz] = it;
      m.compose(vp.set(x, y, z), q.setFromAxisAngle(up, rot), vs.set(sx, sy, sz));
      mesh.setMatrixAt(i, m);
      st.set([it[7], it[8], it[9], it[10]], i * 4);
    });
    g.setAttribute('aStyle', new THREE.InstancedBufferAttribute(st, 4));
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }

  // ---------------------------------------------------------- carpet: a polar grid out to 165 km
  {
    const radii = [0, 700, 1400, 2200, 3000, 4000, 5200, 6800, 9000, 12500, 18000, 27000, 41000, 62000, 92000, 128000, 168000];
    const N = 96, pos = [], idx = [];
    for (const r of radii) for (let k = 0; k <= N; k++) {
      const a = k / N * Math.PI * 2;
      pos.push(Math.cos(a) * r, Y0, -2000 + Math.sin(a) * r);
    }
    for (let j = 0; j < radii.length - 1; j++) for (let k = 0; k < N; k++) {
      const a = j * (N + 1) + k, b = a + N + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: commonUniforms({
        ...cityUniforms,
        uTpl: { value: TPL.flat().map(t => new THREE.Vector4(t[0], t[1], t[2], t[3])) },
        uTplH: { value: TPL.flat().map(t => t[4]) },
      }),
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: CARPET_FRAG,
    });
    const carpet = new THREE.Mesh(g, mat);
    carpet.frustumCulled = false;
    carpet.renderOrder = 1;          // after the buildings, so hidden pixels are rejected early
    group.add(carpet);
  }

  // ---------------------------------------------------------- horizon ranges
  {
    const pos = [], hgt = [], idx = [];
    let base = 0;
    for (const [radius, tall, seed] of [[82000, 2300, 3], [108000, 3400, 11], [142000, 5200, 29]]) {
      const N = 540, r = rng(seed);
      const oct = [[7, 1], [19, 0.5], [47, 0.27], [113, 0.13], [271, 0.06]].map(([f, a]) => [f, a, r() * 6.28, r() * 6.28]);
      for (let k = 0; k <= N; k++) {
        const a = k / N * Math.PI * 2;
        let n = 0;
        for (const [f, am, p1, p2] of oct) n += am * (Math.sin(a * f + p1) * 0.6 + Math.sin(a * f * 1.7 + p2) * 0.4);
        const h = tall * Math.max(0.04, 0.34 + 0.46 * n);
        const x = 700 + Math.cos(a) * radius, z = -3000 + Math.sin(a) * radius;
        pos.push(x, Y0 - 100, z, x, Y0 + h, z);
        hgt.push(0, 1);
      }
      for (let k = 0; k < N; k++) {
        const a = base + k * 2;
        const g = gorgeAt(-3000 + Math.sin(k / N * Math.PI * 2) * radius);
        const x = 700 + Math.cos(k / N * Math.PI * 2) * radius;
        if (Math.sin(k / N * Math.PI * 2) < 0 && Math.abs(x - g.cx) < g.half + 1500) continue;   // the gorge runs on to the sun
        idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      }
      base += (N + 1) * 2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aH', new THREE.Float32BufferAttribute(hgt, 1));
    g.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: commonUniforms(),
      vertexShader: 'attribute float aH; varying vec3 vW; varying float vH; void main(){ vH = aH; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: MOUNT_FRAG, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  // ---------------------------------------------------------- lantern sprites
  const uProj = { value: 900 };
  const lightMat = new THREE.ShaderMaterial({
    uniforms: commonUniforms({ uProj, uMin: { value: Math.max(1.3, 2.4 * size.h / 1080) } }), vertexShader: LIGHT_VERT, fragmentShader: LIGHT_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  for (const l of lamps.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(l.pos, 3));
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(l.col, 3));
    g.setAttribute('aSize', new THREE.Float32BufferAttribute(l.size, 1));
    g.setAttribute('aPhase', new THREE.Float32BufferAttribute(l.ph, 1));
    g.computeBoundingSphere();
    const pts = new THREE.Points(g, lightMat);
    pts.renderOrder = 4;
    group.add(pts);
  }

  return {
    update() {
      uProj.value = size.h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    },
  };
}
