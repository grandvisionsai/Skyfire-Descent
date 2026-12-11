// All the rock and falling water: mile-high cliffs, the sun gorge, karst pillars, the lower-city ground,
// the quay, every waterfall and the hazy ranges on the horizon. Everything is built from code.
import * as THREE from 'three';
import { WORLD, gorgeAt, pathDistance, clamp, smooth, lerp } from './choreography.js';
import { standard, commonUniforms, COMMON_GLSL, rng } from './shared.js';

const TOP = WORLD.cliffHeight, Y0 = -12, DY = 4, JMAX = Math.round((TOP - Y0) / DY);
const rowY = j => (j >= JMAX ? TOP : Y0 + j * DY);
const fract = x => x - Math.floor(x);

// ---------------------------------------------------------------- noise (JS side)
function hash2(x, y) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul((y | 0) + 0x5bd1e995, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
const noise3 = (x, y, z) => {
  const iz = Math.floor(z); let f = z - iz; f = f * f * (3 - 2 * f);
  return lerp(noise2(x + iz * 17.31, y + iz * 5.77), noise2(x + (iz + 1) * 17.31, y + (iz + 1) * 5.77), f);
};

// ---------------------------------------------------------------- noise textures (GPU side)
function makeNoise3D() {
  const S = 64, data = new Uint8Array(S * S * S * 4), r = rng(911);
  for (let i = 0; i < data.length; i++) data[i] = (r() * 256) | 0;
  const t = new THREE.Data3DTexture(data, S, S, S);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}
/** Tileable fbm in R and G, contrast-stretched to the full range. */
function makeFbm2D() {
  const S = 256, data = new Uint8Array(S * S * 4);
  const tile = (x, y, p, off) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const h = (i, j) => hash2((i % p) + off, (j % p) + off * 3);
    const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  for (let ch = 0; ch < 2; ch++) {
    const v = new Float32Array(S * S);
    let mn = 1e9, mx = -1e9;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      let s = 0, a = 0.5, p = 8;
      for (let o = 0; o < 5; o++) { s += a * tile(x / S * p, y / S * p, p, 101 + ch * 977 + o * 31); p *= 2; a *= 0.55; }
      v[y * S + x] = s; mn = Math.min(mn, s); mx = Math.max(mx, s);
    }
    for (let i = 0; i < S * S; i++) data[i * 4 + ch] = Math.round(255 * (v[i] - mn) / (mx - mn));
  }
  for (let i = 0; i < S * S; i++) data[i * 4 + 3] = 255;
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- the continuous wall around the basin
// One polyline: up the gorge's right side, round the basin, and back down the gorge's left side, so there
// are no cracks. Interior (open air) is on the side n = (-t.z, t.x).
function buildWallLine() {
  const pts = [];
  const push = (x, z, convexR = 0) => pts.push({ x, z, convexR });
  const line = (x0, z0, x1, z1, step = 3) => {
    const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step);
    for (let i = 0; i < n; i++) push(lerp(x0, x1, i / n), lerp(z0, z1, i / n));
  };
  const arc = (cx, cz, R, a0, a1, convex) => {
    const n = Math.ceil(Math.abs(a1 - a0) * R / 3);
    for (let i = 0; i < n; i++) { const a = lerp(a0, a1, i / n); push(cx + R * Math.cos(a), cz + R * Math.sin(a), convex ? R : 0); }
  };
  const FAR = -42000, g0 = WORLD.sunGap.x0, g1 = WORLD.sunGap.x1, fz = WORLD.farCliffZ, nz = WORLD.nearCliffZ, sx = WORLD.sideCliffX;
  const PI = Math.PI, r = 180, rm = 42;
  const gorgeZs = [];
  for (let z = fz - rm; z > FAR; z -= z > -7000 ? 3 : z > -15000 ? 14 : 70) gorgeZs.push(z);
  gorgeZs.push(FAR);
  for (let i = gorgeZs.length - 1; i > 0; i--) { const g = gorgeAt(gorgeZs[i]); push(g.cx + g.half, gorgeZs[i]); }
  arc(g1 + rm, fz - rm, rm, PI, PI / 2, true);
  line(g1 + rm, fz, sx - r, fz);
  arc(sx - r, fz + r, r, -PI / 2, 0);
  line(sx, fz + r, sx, nz - r);
  arc(sx - r, nz - r, r, 0, PI / 2);
  line(sx - r, nz, -sx + r, nz);
  arc(-sx + r, nz - r, r, PI / 2, PI);
  line(-sx, nz - r, -sx, fz + r);
  arc(-sx + r, fz + r, r, PI, 1.5 * PI);
  line(-sx + r, fz, g0 - rm, fz);
  arc(g0 - rm, fz - rm, rm, PI / 2, 0, true);
  for (const z of gorgeZs) { const g = gorgeAt(z); push(g.cx - g.half, z); }
  const S = [0];
  for (let i = 1; i < pts.length; i++) S.push(S[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const L = S[S.length - 1];
  let k = 0;
  /** point and inward normal at arc length u (calls must not need to be monotonic) */
  function at(u) {
    u = clamp(u, 0, L);
    if (S[k] > u) k = 0;
    while (k < pts.length - 2 && S[k + 1] < u) k++;
    const a = pts[k], b = pts[k + 1], f = (u - S[k]) / (S[k + 1] - S[k] || 1);
    const p0 = pts[Math.max(0, k - 2)], p1 = pts[Math.min(pts.length - 1, k + 3)];
    const tx = p1.x - p0.x, tz = p1.z - p0.z, l = Math.hypot(tx, tz) || 1;
    return { x: lerp(a.x, b.x, f), z: lerp(a.z, b.z, f), nx: -tz / l, nz: tx / l, convexR: a.convexR };
  }
  return { at, L };
}

/** [column spacing, row step in units of 4 m, vegetation density per m2] */
function lod(x, z) {
  const fz = WORLD.farCliffZ;
  if (z < fz + 20 && z > fz - 140 && x > -430 && x < 75) return [3.2, 1, 1 / 1100];     // hero far face
  if (x > -90 && x < 230 && z <= fz - 40 && z > fz - 700) return [5, 1, 1 / 1600];        // left gorge mouth
  if (z > 3150 && x > -760 && x < 620) return [4.8, 1, 1 / 1000];                         // near centre
  if (z >= fz - 140 && z <= fz + 200 && Math.abs(x) < 2150) return [8, 2, 1 / 1500];      // far faces
  if (z > 3150) return [8, 2, 1 / 1400];
  if (z >= fz - 200) return [12, 2, 1 / 4200];                                           // side walls
  if (z > -5400) return [12, 2, 1 / 4000];
  if (z > -13000) return [34, 4, 1 / 40000];
  return [120, 16, 0];
}

function waterfallPlane(f) {
  const sx = WORLD.sideCliffX;
  if (f.axis === 'x') {
    const s = Math.sign(f.x);
    return { fx: s * sx, fz: f.z, ox: -s, oz: 0, ax: 0, az: 1, face: s * sx };
  }
  const face = f.z > 0 ? WORLD.nearCliffZ : WORLD.farCliffZ, s = f.z > 0 ? -1 : 1;
  return { fx: f.x, fz: face, ox: 0, oz: s, ax: 1, az: 0, face };
}

// ---------------------------------------------------------------- cliff surface
function buildCliffs(ctx, rockMat, foliage) {
  const wall = buildWallLine();
  const falls = WORLD.waterfalls.map(f => ({ ...f, plane: waterfallPlane(f) }));

  // columns
  const cols = [];
  for (let u = 0; u <= wall.L;) {
    const w = wall.at(u), [du, step, rho] = lod(w.x, w.z);
    cols.push({ u, du, step, rho, ...w });
    if (u >= wall.L) break;
    u = Math.min(wall.L, u + du);
  }

  const gz = z => z < WORLD.farCliffZ - 30;
  for (const c of cols) {
    // waterfall channel (recess + wet rock)
    let wet = 0;
    for (const f of falls) {
      const p = f.plane;
      const off = p.ax ? Math.abs(c.z - p.face) : Math.abs(c.x - p.face);
      if (off > 90) continue;
      const across = p.ax ? Math.abs(c.x - p.fx) : Math.abs(c.z - p.fz);
      wet = Math.max(wet, 1 - smooth(f.w * 0.62, f.w * 1.15 + 20, across));
    }
    c.wet = wet;
    c.gorge = gz(c.z) && c.z > -9000 ? 1 : 0;
    c.minD = c.convexR ? -(c.convexR - 6) : -58;
    const nearGapCorner = Math.hypot(c.x - 60, c.z - WORLD.farCliffZ) < 90 || Math.hypot(c.x - 620, c.z - WORLD.farCliffZ) < 90;
    c.maxD = nearGapCorner ? 24 : 118;
    c.cache = new Float32Array(JMAX + 1).fill(NaN);
    c.low = new Float32Array(JMAX + 1);
    c.clampT = null;
  }
  // keep the flight path clear
  for (let i = 0; i < cols.length; i += 1) {
    const c = cols[i];
    if (!(c.x > -330 && c.x < 330 && c.z > -1900 && c.z < 3600)) continue;
    const T = new Float32Array(Math.ceil((TOP - Y0) / 32) + 1);
    let limited = false;
    for (let k = 0; k < T.length; k++) {
      const y = Y0 + k * 32;
      let d = 118;
      while (d > -58 && pathDistance(c.x + c.nx * d, y, c.z + c.nz * d, 56) < 40) d -= 8;
      T[k] = d; if (d < 118) limited = true;
    }
    if (limited) c.clampT = T;
  }

  function depth(c, y, j) {
    const u = c.u;
    const big = (noise2(u / 270 + 3.1, y / 1300) - 0.47) * 92 + (noise2(u / 96 + 7.7, y / 420) - 0.5) * 40;
    let d = big + 8;
    // great buttresses standing proud of the wall, split by narrow shadowed clefts
    const rimFade = 1 - 0.75 * smooth(TOP - 260, TOP - 20, y);
    const bt = noise2(u / 175 + (noise2(u / 420, y / 600) - 0.5) * 1.6 + 17.3, y / 1500);
    d += (smooth(0.40, 0.62, bt) * 40 - 17) * rimFade;
    const cleft = 1 - Math.abs(noise2(u / 205 + (noise2(u / 90, y / 330) - 0.5) * 0.7 + 61, y / 2400 + 4) * 2 - 1);
    d -= Math.pow(cleft, 14) * 62 * rimFade;
    // a few great shelves, broken along their length, where forest and temples cling
    const ys = y + (noise2(u / 210 + 5, y / 900) - 0.5) * 130;
    for (let k = 0; k < 3; k++) {
      const hs = [380, 760, 1170][k];
      if (ys < hs - 90 || ys > hs + 8) continue;
      d += smooth(hs - 90, hs - 6, ys) * (1 - smooth(hs - 6, hs + 6, ys)) * 34 * smooth(0.40, 0.62, noise2(u / 230 + k * 13.1, k * 7.7));
    }
    const warp = (noise2(u / 70, y / 240) - 0.5) * 2.2;
    const f1 = 1 - Math.abs(noise2(u / 58 + warp, y / 760 + 11) * 2 - 1);
    const f2 = 1 - Math.abs(noise2(u / 21 + warp * 1.7 + 40, y / 250) * 2 - 1);
    d -= Math.pow(f1, 9) * 30 + Math.pow(f2, 8) * 8;
    const yw = y + (noise2(u / 175, y / 330) - 0.5) * 80;
    const band = fract(yw / 137), bi = Math.floor(yw / 137);
    d += (1 - smooth(0.82, 0.97, band)) * 24 * noise2(u / 140 + bi * 7.3, bi * 3.1) - 6;
    const band2 = fract(yw / 43);
    d += (1 - smooth(0.68, 0.94, band2)) * 7.5 * noise2(u / 55 + 9, Math.floor(yw / 43) * 5.7);
    d += (noise2(u / 26, y / 19) - 0.5) * 9 + (noise2(u / 9.5 + 5, y / 7.5) - 0.5) * 3.8;
    if (y < 190) { const k = 1 - Math.max(0, y - 20) / 170; d += k * k * 38 * (0.4 + noise2(u / 60, 2.2)); }   // talus
    d -= smooth(TOP - 70, TOP, y) * 14;                                                  // rounded rim
    if (c.gorge) d *= 0.42;
    let low = big + 12;
    if (c.wet > 0) {
      const chan = -23 + (noise2(u / 14, y / 22) - 0.5) * 9 + (noise2(u / 37 + 3, y / 55) - 0.5) * 9;
      d = lerp(d, chan, c.wet); low = lerp(low, -4, c.wet);
    }
    d = clamp(d, c.minD, c.maxD);
    if (c.clampT) {
      const k = clamp((y - Y0) / 32, 0, c.clampT.length - 1.001), i = Math.floor(k);
      d = Math.min(d, lerp(c.clampT[i], c.clampT[i + 1], k - i));
    }
    c.low[j] = low;
    return d;
  }
  const dAt = (ci, j) => {
    const c = cols[ci];
    let d = c.cache[j];
    if (d !== d) { d = depth(c, rowY(j), j); c.cache[j] = d; }
    return d;
  };
  const posInto = (ci, j, out) => {
    const c = cols[ci], d = dAt(ci, j);
    out[0] = c.x + c.nx * d; out[1] = rowY(j); out[2] = c.z + c.nz * d;
    return out;
  };

  // Baked light. The real shadow map only reaches a few hundred metres, so the wall's own ledges and
  // buttresses throw their shadows here, from a key light cheated high and to one side of the true sun.
  const shade = (ci, j, d, step) => {
    const c = cols[ci], n = cols[Math.min(cols.length - 1, ci + 1)], o = cols[Math.max(0, ci - 1)];
    const dx = n.x - o.x, dz = n.z - o.z;
    const sdir = (Math.abs(dx) > Math.abs(dz) ? Math.sign(dx) : -Math.sign(dz)) || 1;
    const col = du => Math.max(0, Math.min(cols.length - 1, ci + Math.round(du / c.du)));
    const row = dy => Math.max(0, Math.min(JMAX, Math.round((j + dy / DY) / step) * step));
    let sh = 0;
    for (const k of [9, 18, 32, 55, 90]) {
      const over = dAt(col(sdir * k * 0.55), row(k * 0.66)) - (d + k * 0.50 + 1.5);
      if (over > 0) sh = Math.max(sh, Math.min(1, over / (3 + k * 0.10)) * (k > 60 ? 0.7 : 1));
    }
    const R = Math.max(c.du, 22), S = Math.max(step * DY, 22);
    const near = (dAt(col(-R), j) + dAt(col(R), j) + dAt(ci, row(-S)) + dAt(ci, row(S))) / 4;
    const wide = (dAt(col(-R * 3), j) + dAt(col(R * 3), j) + dAt(ci, row(S * 3))) / 3;
    const cav = clamp((near - d) / 11, 0, 1) * 0.55 + clamp((wide - d) / 42, 0, 1) * 0.55;
    return [Math.min(1, sh), Math.min(1, cav)];
  };

  // chunks: consecutive columns with the same row step
  const chunks = [];
  for (let i = 0; i < cols.length - 1;) {
    const step = cols[i].step, maxLen = step >= 16 ? 5200 : step >= 4 ? 1500 : step === 1 ? 260 : 420;
    let e = i + 1;
    while (e < cols.length - 1 && cols[e].step === step && cols[e].u - cols[i].u < maxLen) e++;
    chunks.push({ a: i, b: e, step });
    i = e;
  }

  const boulderGeo = new THREE.IcosahedronGeometry(1, 1);
  {
    const p = boulderGeo.getAttribute('position'), jit = rng(63), seen = new Map();
    for (let i = 0; i < p.count; i++) {
      const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
      if (!seen.has(key)) seen.set(key, 0.6 + jit() * 0.75);
      const k = seen.get(key);
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.75, p.getZ(i) * k);
    }
    boulderGeo.computeVertexNormals();
    const rk = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) rk[i * 2] = 0.9;
    boulderGeo.setAttribute('aRock', new THREE.BufferAttribute(rk, 2));
  }
  const boulders = [];
  const rb = rng(88);
  for (const c of cols) {
    if (c.rho <= 1 / 3000 || c.wet > 0.05) continue;
    const top = depth(c, TOP, JMAX);
    const n = rb() < c.du / 7 ? 1 : 0;
    for (let k = 0; k < n; k++) {
      const d = top - 2 - rb() * rb() * 42, s = 2.2 + rb() * rb() * rb() * 13;
      const x = c.x + c.nx * d + (rb() - 0.5) * 8, z = c.z + c.nz * d + (rb() - 0.5) * 8, y = TOP - s * 0.3;
      if (Math.abs(x) < 400 && z > -2100 && z < 3700 && pathDistance(x, y, z, 60) < 32 + s) continue;
      boulders.push([x, y, z, s, rb() * 6.28, rb() - 0.5]);
    }
  }
  {
    const m = new THREE.InstancedMesh(boulderGeo, rockMat, boulders.length), o = new THREE.Object3D();
    boulders.forEach((b, i) => {
      o.position.set(b[0], b[1], b[2]); o.rotation.set(b[5] * 0.6, b[4], b[5] * 0.4); o.scale.set(b[3], b[3], b[3] * (0.8 + Math.abs(b[5])));
      o.updateMatrix(); m.setMatrixAt(i, o.matrix);
    });
    m.computeBoundingSphere(); m.receiveShadow = true;
    ctx.scene.add(m);
  }

  const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0], D = [0, 0, 0], P = [0, 0, 0];
  let tris = 0;
  const veg = rng(77);
  for (let k = 0; k < chunks.length; k++) {
    const { a, b, step } = chunks[k];
    const rows = [];
    for (let j = 0; j < JMAX; j += step) rows.push(j);
    rows.push(JMAX);
    const W = b - a + 1, H = rows.length, CAP = 4;
    const nv = W * H + W * CAP;
    const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), rk = new Float32Array(nv * 3);
    const prevStep = k > 0 ? chunks[k - 1].step : step, nextStep = k < chunks.length - 1 ? chunks[k + 1].step : step;
    const pines = [];
    for (let i = 0; i < W; i++) {
      const ci = a + i, c = cols[ci];
      const coarse = i === 0 && prevStep > step ? prevStep : i === W - 1 && nextStep > step ? nextStep : 0;
      for (let r = 0; r < H; r++) {
        const j = rows[r], v = r * W + i;
        posInto(ci, j, P);
        if (coarse && j % coarse !== 0 && j !== JMAX) {      // snap to the coarser neighbour: no cracks
          const j0 = j - (j % coarse), j1 = Math.min(JMAX, j0 + coarse);
          posInto(ci, j0, A); posInto(ci, j1, B);
          const f = (rowY(j) - rowY(j0)) / (rowY(j1) - rowY(j0));
          P[0] = lerp(A[0], B[0], f); P[2] = lerp(A[2], B[2], f);
        }
        pos[v * 3] = P[0]; pos[v * 3 + 1] = P[1]; pos[v * 3 + 2] = P[2];
        posInto(Math.max(0, ci - 1), j, A); posInto(Math.min(cols.length - 1, ci + 1), j, B);
        posInto(ci, Math.max(0, j - step), C); posInto(ci, Math.min(JMAX, j + step), D);
        const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - C[0], vy = D[1] - C[1], vz = D[2] - C[2];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        nrm[v * 3] = nx; nrm[v * 3 + 1] = ny; nrm[v * 3 + 2] = nz;
        const d = dAt(ci, j);
        const [sh, cav] = c.z > -9000 ? shade(ci, j, d, step) : [0, 0];
        rk[v * 3] = (1 - clamp((c.low[j] + 2 - d) / 46, 0, 0.55)) * (1 - cav * 0.55);
        rk[v * 3 + 1] = c.wet;
        rk[v * 3 + 2] = sh;

        // vegetation: thick on ledges, sparse clinging pines on the faces
        if (c.rho > 0 && i < W - 1 && rowY(j) > 30 && rowY(j) < TOP - 12 && c.wet < 0.35) {
          const area = c.du * step * DY;
          const cluster = Math.max(0, noise2(c.u / 120 + 31, rowY(j) / 90) - 0.34) * 3.4;
          const w = ny > 0.42 ? 5.0 : ny > 0.2 ? 1.7 : 0.28;
          if (veg() < area * c.rho * cluster * w) pines.push({ p: [P[0], P[1], P[2]], n: [c.nx, 0, c.nz], s: 5 + 11 * veg() * veg() + (ny > 0.4 ? 2 : 0) });
        }
      }
      // cap: rock from the face back to 100 m behind the nominal line
      const top = dAt(ci, JMAX), back = c.convexR ? Math.max(-100, -(c.convexR - 4)) : -100;
      for (let q = 0; q < CAP; q++) {
        const f = [0, 0.18, 0.52, 1][q], d = lerp(top, back, f), v = W * H + q * W + i;
        const bump = q === 0 ? 0 : q === CAP - 1 ? 0.6 : 0.4 + noise2(c.u / 17, q * 9.1) * 3.2;
        const x = c.x + c.nx * d, z = c.z + c.nz * d;
        pos[v * 3] = x; pos[v * 3 + 1] = TOP - bump; pos[v * 3 + 2] = z;
        const tilt = (noise2(c.u / 23 + q, q * 4.7) - 0.5) * 0.5;
        nrm[v * 3] = c.nx * tilt; nrm[v * 3 + 1] = Math.sqrt(1 - tilt * tilt); nrm[v * 3 + 2] = c.nz * tilt;
        rk[v * 3] = 1; rk[v * 3 + 1] = c.wet * 0.7;
        if (c.rho > 0 && i < W - 1 && q < 3 && c.wet < 0.2 && d > -50) {
          if (veg() < c.du * 40 * c.rho * 2.6 * noise2(c.u / 60, q)) pines.push({ p: [x + (veg() - 0.5) * 8, TOP - bump, z + (veg() - 0.5) * 8], n: [c.nx * 0.2, 0, c.nz * 0.2], s: 5 + 9 * veg() });
        }
      }
    }
    const idx = [];
    for (let r = 0; r < H - 1; r++) for (let i = 0; i < W - 1; i++) {
      const p = r * W + i;
      idx.push(p, p + 1, p + W + 1, p, p + W + 1, p + W);
    }
    for (let q = 0; q < CAP - 1; q++) for (let i = 0; i < W - 1; i++) {
      const p = (q === 0 ? (H - 1) * W : W * H + q * W) + i;
      const n = W * H + (q + 1) * W + i;
      idx.push(p, p + 1, n + 1, p, n + 1, n);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('aRock', new THREE.BufferAttribute(rk, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, rockMat);
    mesh.receiveShadow = true;
    ctx.scene.add(mesh);
    tris += idx.length / 3;

    const safe = pines.filter(p => !(Math.abs(p.p[0]) < 400 && p.p[2] > -2100 && p.p[2] < 3700) || pathDistance(p.p[0], p.p[1] + p.s * 0.5, p.p[2], 40) > 30);
    if (safe.length) foliage(safe, k);
  }
  return { tris, falls, chunks: chunks.length, columns: cols.length, cols, dAt, rowY };
}

// ---------------------------------------------------------------- life on the wall: groves, creepers, shrines
// Scale cues for the mile-high faces: forest on the shelves, long hanging creepers, monasteries on stilts,
// lantern-lit plank roads and the stairs between them.
function buildCliffLife(ctx, wall) {
  const { cols, dAt, rowY } = wall;
  const r = rng(1207);
  const free = (p, rad) => !(Math.abs(p[0]) < 460 && p[2] > -2150 && p[2] < 3750) || pathDistance(p[0], p[1], p[2], 90) > rad;
  const rowOf = y => Math.max(0, Math.min(JMAX, Math.round((y - Y0) / DY)));
  const outermost = (ci, span, y0, y1) => {           // furthest the rock reaches inside a box on the face
    const n = Math.ceil(span / cols[ci].du);
    let d = -1e9;
    for (let i = Math.max(0, ci - n); i <= Math.min(cols.length - 1, ci + n); i++)
      for (let y = y0; y <= y1; y += 8) d = Math.max(d, dAt(i, rowOf(y)));
    return d;
  };
  const at = (ci, d, y) => { const c = cols[ci]; return [c.x + c.nx * d, y, c.z + c.nz * d]; };
  const yawOf = ci => Math.atan2(cols[ci].nx, cols[ci].nz);     // local +z points away from the rock
  const findCol = (face, a) => {
    let best = 0, bd = 1e9;
    cols.forEach((c, i) => {
      const on = face === 'near' ? Math.abs(c.z - WORLD.nearCliffZ) < 2 : face === 'far' ? Math.abs(c.z - WORLD.farCliffZ) < 2 : Math.abs(c.x - face * WORLD.sideCliffX) < 2;
      if (!on) return;
      const d = Math.abs((typeof face === 'string' ? c.x : c.z) - a);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };

  // ---- instanced geometry
  const build = fn => {
    const pos = [], nor = [], col = [], glow = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), n3 = new THREE.Matrix3(), v = new THREE.Vector3();
    const add = (geo, x, y, z, sx, sy, sz, c, g = 0, rx = 0, ry = 0, rz = 0) => {
      const gg = geo.index ? geo.toNonIndexed() : geo;
      m.compose(new THREE.Vector3(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
      n3.getNormalMatrix(m);
      const p = gg.getAttribute('position'), nn = gg.getAttribute('normal');
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m); pos.push(v.x, v.y, v.z);
        v.fromBufferAttribute(nn, i).applyMatrix3(n3).normalize(); nor.push(v.x, v.y, v.z);
        col.push(...c); glow.push(g);
      }
    };
    fn(add);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
    return g;
  };
  const box = new THREE.BoxGeometry(1, 1, 1);
  // a hip roof with upturned corners, unit footprint, unit height
  const roofGeo = (() => {
    const pos = [], N = 8;
    const pt = (side, u, t) => {                       // t: 0 ridge, 1 eave
      const hx = 0.18 + 0.32 * Math.pow(t, 1.25), hz = 0.50 * Math.pow(t, 1.25);
      const y = Math.pow(1 - t, 1.9) + 0.30 * Math.pow(Math.abs(u), 5) * t * t;
      return side === 0 ? [u * hx, y, hz] : side === 1 ? [-u * hx, y, -hz] : side === 2 ? [hx, y, -u * hz] : [-hx, y, u * hz];
    };
    for (let s = 0; s < 4; s++) for (let i = 0; i < N; i++) for (let j = 0; j < 4; j++) {
      const u0 = i / N * 2 - 1, u1 = (i + 1) / N * 2 - 1, t0 = j / 4, t1 = (j + 1) / 4;
      const a = pt(s, u0, t0), b = pt(s, u0, t1), c = pt(s, u1, t1), d = pt(s, u1, t0);
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  })();
  const VERM = [0.36, 0.035, 0.016], STONE = [0.46, 0.37, 0.27], DARK = [0.08, 0.04, 0.022], GOLD = [0.62, 0.31, 0.035];
  const WARM = [1.0, 0.50, 0.16];
  // pavilion: 1 unit = 1 m; back of the deck at z = 0, deck top at y = 0, 18 m wide
  const pavilion = roofC => build(add => {
    add(box, 0, -0.6, 5.5, 20, 1.2, 11, STONE);
    for (const x of [-8.5, -3, 3, 8.5]) {                         // stilts and the braces back into the rock
      add(box, x, -9, 8.5, 0.7, 16, 0.7, DARK);
      add(box, x, -9.5, 3.4, 0.55, 20, 0.55, DARK, 0, 0.55, 0, 0);
      add(box, x, -9, 4.0, 0.4, 0.5, 9, DARK);
    }
    add(box, 0, 4.0, 4.6, 15, 8, 7.4, VERM);
    for (let k = 0; k < 5; k++) add(box, -5.6 + k * 2.8, 3.5, 8.36, 1.7, 4.4, 0.1, WARM, 1);
    for (const e of [-1, 1]) add(box, e * 7.56, 3.5, 4.6, 0.1, 3.6, 4.2, WARM, 1);
    for (let k = 0; k <= 6; k++) add(box, -9 + k * 3, 3.9, 9.9, 0.45, 7.8, 0.45, VERM);
    add(box, 0, 1.5, 10.7, 19.6, 0.25, 0.25, GOLD);
    for (let k = 0; k <= 14; k++) add(box, -9.8 + k * 1.4, 0.75, 10.7, 0.18, 1.5, 0.18, VERM);
    add(box, 0, 8.2, 4.9, 19, 0.7, 11, [0.02, 0.10, 0.09]);
    add(roofGeo, 0, 8.5, 4.9, 25, 6.4, 16, roofC);
    add(box, 0, 14.9, 4.9, 9.4, 0.7, 0.7, GOLD);
    for (const e of [-1, 1]) add(box, e * 4.9, 15.5, 4.9, 0.6, 1.9, 0.8, GOLD);
    for (const x of [-10.4, -5.2, 0, 5.2, 10.4]) add(box, x, 6.7, 10.9, 0.9, 1.2, 0.9, [1.0, 0.24, 0.05], 2);
  });
  const tower = roofC => build(add => {
    add(box, 0, -3.5, 6, 15, 7, 12, STONE);
    add(box, 0, -11, 3.5, 10, 9, 7, STONE);
    let y = 0;
    for (let k = 0; k < 4; k++) {
      const w = 11 - k * 1.6;
      add(box, 0, y + 3, 6, w, 6, w * 0.8, VERM);
      for (let i = -1; i <= 1; i++) add(box, i * w * 0.3, y + 2.8, 6 + w * 0.4 + 0.06, w * 0.18, 3.2, 0.1, WARM, 1);
      for (const e of [-1, 1]) add(box, e * (w * 0.5 + 0.06), y + 2.8, 6, 0.1, 3.0, w * 0.36, WARM, 1);
      add(roofGeo, 0, y + 5.6, 6, w * 1.75, 3.4, w * 1.45, roofC);
      y += 7.6;
    }
    add(box, 0, y + 2.4, 6, 0.5, 5.4, 0.5, GOLD);
  });

  const mat = standard({ vertexColors: true, roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide }, {
    key: 'terrainShrine',
    vertexPars: 'attribute float aGlow; varying float vGlow;',
    vertexTransform: 'vGlow = aGlow;',
    fragmentPars: 'varying float vGlow;',
    color: /* glsl */`
      diffuseColor.rgb *= 0.78 + 0.44 * noise3(vWorldPos * 0.7);
      if (vGlow > 0.5 && vGlow < 1.5) {                 // lattice windows
        vec2 w = vec2(vWorldPos.x + vWorldPos.z, vWorldPos.y) * 1.9;
        float aa = max(fwidth(w.x), fwidth(w.y));
        vec2 f = abs(fract(w) - 0.5);
        diffuseColor.rgb *= mix(1.0 - 0.6 * step(0.40, max(f.x, f.y)), 0.82, smoothstep(0.15, 0.5, aa));
      }`,
    emissive: /* glsl */`
      totalEmissiveRadiance += vGlow > 1.5 ? diffuseColor.rgb * 5.0 : vGlow > 0.5 ? diffuseColor.rgb * 1.9
        : diffuseColor.rgb * vec3(1.0, 0.55, 0.28) * 0.16;`,
  });

  const sets = {};
  const put = (key, p, yaw, sx, sy, sz) => (sets[key] ||= []).push({ p, yaw, s: [sx, sy, sz] });
  const roofCols = [[0.03, 0.17, 0.14], [0.66, 0.33, 0.035], [0.05, 0.075, 0.11]];
  const geos = {
    pav0: pavilion(roofCols[0]), pav1: pavilion(roofCols[1]), pav2: pavilion(roofCols[2]),
    tow0: tower(roofCols[0]), tow1: tower(roofCols[1]),
    deck: build(add => { add(box, 0, -0.35, 0, 1, 0.7, 3.8, [0.30, 0.18, 0.09]); add(box, 0, 1.35, 1.75, 1, 0.22, 0.22, VERM); add(box, 0, 0.6, 1.75, 0.07, 1.3, 0.16, VERM); add(box, -0.46, 0.6, 1.75, 0.07, 1.3, 0.16, VERM); }),
    post: build(add => { add(box, 0, -4, 0, 0.45, 8, 0.45, DARK); add(box, 0, -4.2, -2.4, 0.35, 8.6, 0.35, DARK, 0, 0.55, 0, 0); }),
    lamp: build(add => add(box, 0, 0, 0, 1.25, 1.5, 1.25, [1.0, 0.36, 0.07], 2)),
  };

  // ---- plank roads: follow the face at a gentle grade, bridging the clefts
  const road = (ci0, length, y, grade) => {
    const pts = [];
    let s = 0;
    for (let ci = ci0; ci < cols.length - 1 && s < length; ci++) {
      const c = cols[ci];
      if (ci > ci0) s += Math.hypot(c.x - cols[ci - 1].x, c.z - cols[ci - 1].z);
      if (c.wet > 0.02) { if (pts.length > 4) break; pts.length = 0; continue; }
      const yy = y + grade * s;
      pts.push({ ci, d: outermost(ci, 11, yy - 2, yy + 6) + 2.2, y: yy });
    }
    for (let i = 1; i < pts.length; i++) {
      const a = at(pts[i - 1].ci, pts[i - 1].d, pts[i - 1].y), b = at(pts[i].ci, pts[i].d, pts[i].y);
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dz);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      if (!free(mid, 34) || L < 0.5) continue;
      let yaw = Math.atan2(-dz, dx);
      if (Math.sin(yaw) * cols[pts[i].ci].nx + Math.cos(yaw) * cols[pts[i].ci].nz < 0) yaw += Math.PI;
      put('deck', mid, yaw, Math.hypot(L, dy) + 0.4, 1, 1);
      put('post', mid, yaw, 1, 0.7 + r(), 1);
      if (i % 3 === 0) put('lamp', [mid[0] + cols[pts[i].ci].nx * 2, mid[1] + 3.0, mid[2] + cols[pts[i].ci].nz * 2], yaw, 1, 1, 1);
    }
    return pts;
  };

  // ---- a monastery: a knot of pavilions and a tower stacked along one shelf
  const monastery = (face, along, hint) => {
    const ci = findCol(face, along);
    if (cols[ci].wet > 0.05) return;
    const lipShift = (noise2(cols[ci].u / 210 + 5, hint / 900) - 0.5) * 130;
    const y = hint - lipShift - 3;
    const n = 3 + Math.floor(r() * 4);
    const set = Math.floor(r() * 3);
    let span = 0;
    for (let k = 0; k < n; k++) {
      const sc = (k === 0 ? 1.35 : 0.7 + 0.45 * r()) * 1.15;
      const off = k === 0 ? 0 : (k % 2 ? 1 : -1) * (22 + span);
      if (k && k % 2 === 0) span += 24;
      const j = Math.max(0, Math.min(cols.length - 1, ci + Math.round(off / cols[ci].du)));
      if (cols[j].wet > 0.05) continue;
      const yy = y + (k === 0 ? 0 : (r() - 0.5) * 34);
      const d = outermost(j, 11 * sc, yy - 4, yy + 16 * sc) - 2.5;
      const p = at(j, d, yy);
      if (!free(p, 48)) continue;
      const kind = k === 1 && r() < 0.75 ? 'tow' + (set % 2) : 'pav' + ((set + (r() < 0.2 ? 1 : 0)) % 3);
      put(kind, p, yawOf(j), sc, sc, sc);
      if (r() < 0.6) put('pav' + set, at(j, d - 3, yy + 20 * sc), yawOf(j), sc * 0.55, sc * 0.55, sc * 0.55);
    }
    road(Math.max(0, ci - Math.round((60 + 120 * r()) / cols[ci].du)), 220 + 260 * r(), y - 4, (r() - 0.5) * 0.08);
    // stairs climbing away from it, in switchbacks
    let sx = (r() - 0.5) * 60, sy = y - 4, dir = r() < 0.5 ? 1 : -1;
    for (let f = 0; f < 5; f++) {
      let prev = null;
      for (let i = 0; i <= 14; i++) {
        const j = Math.max(0, Math.min(cols.length - 1, ci + Math.round((sx + dir * i * 4) / cols[ci].du)));
        const yy = sy - i * 2.6;
        if (yy < 30 || cols[j].wet > 0.05) break;
        const p = at(j, outermost(j, 5, yy - 2, yy + 3) + 1.4, yy);
        if (prev && free(p, 34)) {
          const dx = p[0] - prev[0], dz = p[2] - prev[2], L = Math.hypot(dx, dz);
          let yaw = Math.atan2(-dz, dx), pitch = Math.atan2(p[1] - prev[1], L);
          if (Math.sin(yaw) * cols[j].nx + Math.cos(yaw) * cols[j].nz < 0) { yaw += Math.PI; pitch = -pitch; }
          put('deck', [(p[0] + prev[0]) / 2, (p[1] + prev[1]) / 2, (p[2] + prev[2]) / 2], yaw, Math.hypot(L, p[1] - prev[1]) + 0.5, 1, 0.7);
          sets.deck.at(-1).pitch = pitch;
          if (i % 5 === 0) put('lamp', [p[0] + cols[j].nx * 1.5, p[1] + 2.6, p[2] + cols[j].nz * 1.5], yaw, 0.8, 0.8, 0.8);
        }
        prev = p;
      }
      sx += dir * 56; sy -= 36.4; dir = -dir;
    }
  };
  // near cliff (behind the dive), far cliff (ahead of the harbour), side walls
  for (const [x, y] of [[-660, 760], [-470, 1170], [-30, 380], [150, 1170], [230, 760], [640, 1170], [760, 380], [-830, 380], [1000, 760], [-1250, 1170], [1450, 1170], [-1600, 760], [60, 760]]) monastery('near', x, y);
  for (const [x, y] of [[-390, 760], [-1050, 380], [-520, 1170], [-1300, 760], [760, 760], [820, 380], [1350, 1170], [1500, 380], [-1700, 1170], [740, 1170]]) monastery('far', x, y);
  for (const [s, z, y] of [[-1, -500, 760], [-1, 700, 1170], [-1, 1500, 380], [-1, 2600, 760], [1, -300, 1170], [1, 500, 380], [1, 1900, 760], [1, 2700, 1170], [-1, -1100, 380], [1, -900, 760]]) monastery(s, z, y);
  // long roads of their own
  for (const [face, a, y, L, g] of [['near', 1100, 560, 520, -0.04], ['near', -300, 960, 380, 0.07], ['far', -1500, 560, 600, 0.05], ['far', 640, 980, 520, -0.03], [-1, 200, 540, 700, 0.03], [1, 1200, 960, 700, -0.04]])
    road(findCol(face, a), L, y, g);

  const tmp = new THREE.Object3D();
  for (const [key, list] of Object.entries(sets)) {
    const m = new THREE.InstancedMesh(geos[key], mat, list.length);
    list.forEach((it, i) => {
      tmp.position.set(...it.p); tmp.rotation.set(0, it.yaw, it.pitch || 0, 'YXZ'); tmp.scale.set(...it.s);
      tmp.updateMatrix(); m.setMatrixAt(i, tmp.matrix);
    });
    m.computeBoundingSphere(); m.receiveShadow = true;
    ctx.scene.add(m);
  }

  // ---- groves on the shelves and creepers trailing from their lips
  const crown = new THREE.IcosahedronGeometry(1, 1);
  {
    const p = crown.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 0.55 + 0.9 * noise3(x * 2.3 + 5, y * 2.3, z * 2.3);
      p.setXYZ(i, x * k, y * k * 0.82, z * k);
    }
    crown.computeVertexNormals();
  }
  const vine = (() => {                                  // ragged curtain, unit width, hanging one unit
    const pos = [], nor = [];
    const rv = rng(9);
    for (let k = 0; k < 5; k++) {
      let x = (k / 4 - 0.5) * 0.9 + (rv() - 0.5) * 0.1;
      const len = 0.35 + 0.65 * rv(), z = rv() * 0.12;
      for (let s = 0; s < 6; s++) {
        const y0 = -len * s / 6, y1 = -len * (s + 1) / 6, w0 = 0.16 * (1 - s / 7) * (0.6 + 0.8 * rv()), w1 = 0.16 * (1 - (s + 1) / 7) * (0.6 + 0.8 * rv());
        const x1 = x + (rv() - 0.5) * 0.12;
        pos.push(x - w0, y0, z, x1 - w1, y1, z, x1 + w1, y1, z, x - w0, y0, z, x1 + w1, y1, z, x + w0, y0, z);
        for (let i = 0; i < 6; i++) nor.push(0, 0.35, 0.94);
        x = x1;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return g;
  })();
  const leafMat = standard({ roughness: 0.92, flatShading: true, side: THREE.DoubleSide }, {
    key: 'terrainCrown',
    color: 'diffuseColor.rgb *= 0.45 + 1.1 * noise3(vWorldPos * 0.55);',
    emissive: `{
      vec3 V = normalize(vWorldPos - cameraPosition);
      float back = pow(max(dot(V, uSunDir), 0.0), 3.0);
      totalEmissiveRadiance += diffuseColor.rgb * (uSunColor * back * 0.30 + vec3(0.05, 0.05, 0.055));
    }`,
  });
  const palette = [[0.014, 0.045, 0.030], [0.030, 0.075, 0.030], [0.095, 0.115, 0.028], [0.300, 0.165, 0.022], [0.260, 0.045, 0.015], [0.560, 0.200, 0.270]];
  const groves = [], vines = [];
  for (let ci = 1; ci < cols.length - 1; ci++) {
    const c = cols[ci];
    if (c.z < -6000 || c.wet > 0.05 || c.rho <= 0) continue;
    for (let j = rowOf(60); j < rowOf(TOP - 6); j += c.step) {
      const d = dAt(ci, j), above = dAt(ci, Math.min(JMAX, j + c.step)), below = dAt(ci, Math.max(0, j - c.step));
      const ledge = d - above > c.step * DY * 0.55;        // the rock above steps back: somewhere to stand
      const lip = ledge && d - below > -c.step * DY * 0.2;
      if (!ledge) continue;
      const wood = noise2(c.u / 150 + 71, rowY(j) / 170);
      const area = c.du * (d - above);
      if (wood > 0.40 && r() < area / 120) {
        const kind = noise2(c.u / 90 + 3, rowY(j) / 120);
        const tone = kind < 0.50 ? (r() < 0.6 ? 0 : 1) : kind < 0.62 ? (r() < 0.6 ? 2 : 1) : kind < 0.72 ? 3 : kind < 0.80 ? 4 : r() < 0.35 ? 5 : 1;
        const n = 1 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const s = 3.2 + 5.5 * r() * r() + (wood > 0.62 ? 1.5 : 0);
          const p = at(ci, d - r() * (d - above) * 0.8 - 0.5, rowY(j) + s * 0.55);
          p[0] += (r() - 0.5) * c.du * 1.4; p[2] += (r() - 0.5) * c.du * 1.4;
          if (free(p, 30 + s)) groves.push({ p, s, c: palette[tone] });
        }
      }
      if (lip && r() < c.du * 0.016 && noise2(c.u / 60 + 5, rowY(j) / 300) > 0.45) {
        const p = at(ci, d + 1.6, rowY(j) + 1);
        if (free(p, 40)) vines.push({ p, yaw: yawOf(ci) + (r() - 0.5) * 0.5, w: 6 + 12 * r(), h: 14 + 46 * r() * r(), c: palette[r() < 0.8 ? (r() < 0.5 ? 0 : 1) : 2] });
      }
    }
  }
  const color = new THREE.Color();
  const instance = (geo, list, chunk, set) => {
    for (let a = 0; a < list.length; a += chunk) {
      const part = list.slice(a, a + chunk), m = new THREE.InstancedMesh(geo, leafMat, part.length);
      part.forEach((it, i) => {
        set(it); tmp.updateMatrix(); m.setMatrixAt(i, tmp.matrix);
        const k = 0.75 + r() * 0.55;
        m.setColorAt(i, color.setRGB(it.c[0] * k, it.c[1] * k, it.c[2] * k));
      });
      m.computeBoundingSphere(); m.receiveShadow = true;
      ctx.scene.add(m);
    }
  };
  instance(crown, groves, 1500, it => { tmp.position.set(...it.p); tmp.rotation.set(0, r() * 6.28, 0); tmp.scale.setScalar(it.s); });
  instance(vine, vines, 700, it => { tmp.position.set(...it.p); tmp.rotation.set(0, it.yaw, 0); tmp.scale.set(it.w, it.h, it.w); });
  return { groves: groves.length, vines: vines.length, structures: Object.entries(sets).map(([k, v]) => k + ':' + v.length).join(' ') };
}

// ---------------------------------------------------------------- pines and shrubs
function makeFoliage(ctx) {
  const pos = [], nrm = [], col = [];
  const r = rng(5);
  const tri = (a, b, c, na, nb, nc, ca, cb, cc) => {
    pos.push(...a, ...b, ...c); nrm.push(...na, ...nb, ...nc); col.push(...ca, ...cb, ...cc);
  };
  // trunk
  for (let i = 0; i < 3; i++) {
    const a0 = i / 3 * Math.PI * 2, a1 = (i + 1) / 3 * Math.PI * 2;
    const p = (a, y, rad) => [Math.cos(a) * rad, y, Math.sin(a) * rad], n = a => [Math.cos(a), 0, Math.sin(a)];
    const bark = [0.07, 0.045, 0.03];
    tri(p(a0, -0.15, 0.07), p(a0, 0.75, 0.035), p(a1, 0.75, 0.035), n(a0), n(a0), n(a1), bark, bark, bark);
    tri(p(a0, -0.15, 0.07), p(a1, 0.75, 0.035), p(a1, -0.15, 0.07), n(a0), n(a1), n(a1), bark, bark, bark);
  }
  // layered, flattened clumps in the manner of a painted mountain pine
  const ico = new THREE.IcosahedronGeometry(1, 0).getAttribute('position');
  const clumps = [[0.1, 0.42, -0.04, 0.55], [-0.17, 0.68, 0.09, 0.42], [0.08, 0.92, 0.0, 0.28]];
  clumps.forEach(([cx, cy, cz, rad], k) => {
    const jit = new Map();
    const v = i => {
      let x = ico.getX(i), y = ico.getY(i), z = ico.getZ(i);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      if (!jit.has(key)) jit.set(key, 0.72 + r() * 0.6);
      const j = jit.get(key);
      return [cx + x * rad * 1.12 * j, cy + y * rad * 0.34 * j, cz + z * rad * 1.12 * j];
    };
    for (let i = 0; i < ico.count; i += 3) {
      const t = [v(i), v(i + 1), v(i + 2)];
      const n = t.map(p => { const x = p[0] - cx, y = (p[1] - cy) * 2.2 + rad * 0.2, z = p[2] - cz, l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; });
      const c = t.map(p => { const h = clamp((p[1] - cy) / (rad * 0.5) * 0.5 + 0.5, 0, 1); return [lerp(0.007, 0.050, h) + k * 0.002, lerp(0.020, 0.082, h) + k * 0.003, lerp(0.020, 0.036, h)]; });
      tri(t[0], t[1], t[2], n[0], n[1], n[2], c[0], c[1], c[2]);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mat = standard({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide }, {
    key: 'terrainLeaf',
    emissive: /* glsl */`
      {
        vec3 V = normalize(vWorldPos - cameraPosition);
        float back = pow(max(dot(V, uSunDir), 0.0), 4.0);
        totalEmissiveRadiance += diffuseColor.rgb * (uSunColor * back * 0.45 + vec3(0.07, 0.06, 0.05));
      }`,
  });
  const tmp = new THREE.Object3D(), color = new THREE.Color(), up = new THREE.Vector3(), q = new THREE.Quaternion(), yUp = new THREE.Vector3(0, 1, 0);
  const rv = rng(23);
  let count = 0;
  const add = list => {
    const m = new THREE.InstancedMesh(g, mat, list.length);
    list.forEach((it, i) => {
      up.set(it.n[0] * 0.55 + (rv() - 0.5) * 0.25, 1, it.n[2] * 0.55 + (rv() - 0.5) * 0.25).normalize();
      q.setFromUnitVectors(yUp, up);
      tmp.quaternion.copy(q); tmp.rotateY(rv() * Math.PI * 2);
      tmp.position.set(it.p[0] + it.n[0] * it.s * 0.12, it.p[1] - it.s * 0.1, it.p[2] + it.n[2] * it.s * 0.12);
      const wide = it.s * (0.8 + rv() * 0.5);
      tmp.scale.set(wide, it.s * (0.75 + rv() * 0.45), wide);
      tmp.updateMatrix();
      m.setMatrixAt(i, tmp.matrix);
      const k = 0.65 + rv() * 0.6;
      color.setRGB(k * (0.8 + rv() * 0.6), k * (0.9 + rv() * 0.2), k * (0.8 + rv() * 0.35));
      m.setColorAt(i, color);
    });
    m.computeBoundingSphere();
    m.receiveShadow = true;
    ctx.scene.add(m);
    count += list.length;
  };
  add.count = () => count;
  add.tris = pos.length / 9;
  return add;
}

// ---------------------------------------------------------------- rock material
function makeRockMaterial(noise3Tex) {
  return standard({ color: 0xffffff, roughness: 0.95, metalness: 0 }, {
    key: 'terrainRock',
    uniforms: { uN3: { value: noise3Tex } },
    vertexPars: 'attribute vec3 aRock; varying vec3 vRock; varying vec3 vWN;',
    vertexTransform: /* glsl */`
      vRock = aRock;
      #ifdef USE_INSTANCING
        vWN = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * objectNormal));
      #else
        vWN = normalize(mat3(modelMatrix) * objectNormal);
      #endif`,
    fragmentPars: /* glsl */`
      precision highp sampler3D;
      uniform sampler3D uN3;
      varying vec3 vRock; varying vec3 vWN;
      float gRockH;
      // jointed stone: nearest and second nearest cell distance, and a random value per cell
      vec3 rockCells(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        float d1 = 8.0, d2 = 8.0, h = 0.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(x, y), c = i + g;
          vec2 r = g + vec2(hash12(c), hash12(c + 19.7)) - f;
          float d = dot(r, r);
          if (d < d1) { d2 = d1; d1 = d; h = hash12(c + 7.3); } else if (d < d2) d2 = d;
        }
        return vec3(sqrt(d1), sqrt(d2), h);
      }`,
    color: /* glsl */`
      {
        vec3 wp = vWorldPos, wn = normalize(vWN);
        float n0 = texture(uN3, wp / 5200.0).r;                       // ~80 m
        float n1 = texture(uN3, wp.yzx / 1100.0 + 0.31).g;            // ~17 m
        float n2 = texture(uN3, wp.zxy / 260.0 + 0.57).b;             // ~4 m
        float n3 = texture(uN3, wp / 64.0 + 0.77).a;                  // ~1 m
        float along = abs(wn.z) > abs(wn.x) ? wp.x + wp.z * 0.35 : wp.z + wp.x * 0.35;
        float px = length(fwidth(wp));                                // metres per pixel
        // geological provinces: great irregular masses of different stone
        float p1 = texture(uN3, wp / 21000.0 + 0.19).r + (n0 - 0.5) * 0.40;
        float p2 = texture(uN3, wp.zyx / 14000.0 + 0.63).g + (n1 - 0.5) * 0.30 + (n0 - 0.5) * 0.30;
        vec3 rock = mix(vec3(0.370, 0.250, 0.150), vec3(0.600, 0.500, 0.370), smoothstep(0.42, 0.62, p1));
        rock = mix(rock, vec3(0.205, 0.195, 0.220), smoothstep(0.50, 0.66, p2));
        rock = mix(rock, vec3(0.420, 0.175, 0.075), smoothstep(0.52, 0.70, 1.0 - p2) * smoothstep(0.40, 0.66, n0) * 0.85);
        // strata: gently tilted, broken, never ruled lines
        float tilt = wp.y + along * 0.09 + (n0 - 0.5) * 190.0 + (n1 - 0.5) * 30.0;
        float s1 = texture(uN3, vec3(0.13, tilt / 1700.0, 0.71)).r;
        float s3 = texture(uN3, vec3(0.81, tilt / 330.0, 0.43)).b;
        float sMask = smoothstep(0.32, 0.66, texture(uN3, wp / 3300.0 + 0.9).g);
        rock *= 0.80 + 0.40 * s1;
        rock *= 1.0 - 0.34 * smoothstep(0.34, 0.20, s3) * sMask;
        rock = mix(rock, vec3(0.560, 0.470, 0.350), smoothstep(0.68, 0.84, s3) * 0.42 * sMask);
        // columns and blocks split by dark joints
        float fadeB = 1.0 - smoothstep(5.0, 18.0, px);
        vec3 vb = rockCells(vec2(along / 21.0 + (n1 - 0.5) * 1.8, wp.y / 58.0 + (n2 - 0.5) * 0.8 + (n0 - 0.5) * 1.5));
        vec3 vs = rockCells(vec2(along / 6.5 + (n2 - 0.5) * 1.5, wp.y / 9.0 + (n3 - 0.5) * 0.7 + 31.0));
        float fadeS = 1.0 - smoothstep(1.2, 4.5, px);
        float joint = (1.0 - smoothstep(0.0, 0.09 + px / 55.0, vb.y - vb.x)) * fadeB * smoothstep(0.32, 0.62, n0 + (n2 - 0.5) * 0.6);
        float jointS = (1.0 - smoothstep(0.0, 0.10 + px / 16.0, vs.y - vs.x)) * fadeS * smoothstep(0.40, 0.65, n1);
        rock *= mix(1.0, 0.82 + 0.36 * vb.z, fadeB * 0.8) * mix(1.0, 0.88 + 0.24 * vs.z, fadeS);
        rock *= 1.0 - 0.45 * joint - 0.26 * jointS;
        // black water stains and pale fresh scars running down the face
        float st = texture(uN3, vec3(along / 1500.0 + n1 * 0.02, wp.y / 11000.0, 0.37)).b * 0.6 + texture(uN3, vec3(along / 330.0, wp.y / 2900.0, 0.91)).a * 0.4;
        float stMask = smoothstep(0.40, 0.62, texture(uN3, wp / 2600.0 + 0.27).r);
        rock = mix(rock, vec3(0.050, 0.042, 0.048), smoothstep(0.55, 0.72, st) * 0.70 * stMask);
        rock = mix(rock, vec3(0.600, 0.480, 0.330), smoothstep(0.37, 0.27, st) * 0.40 * (1.0 - stMask));
        rock *= 0.66 + 0.48 * n2 + 0.26 * n3;
        // forest, moss, hanging creepers and dry grass wherever rock lies back
        float flatness = smoothstep(0.16, 0.55, wn.y + (n1 - 0.5) * 0.70 + (n2 - 0.5) * 0.35);
        flatness *= 0.45 + 0.55 * smoothstep(0.36, 0.60, texture(uN3, wp / 640.0 + 0.45).r + (n2 - 0.5) * 0.3);
        float patches = smoothstep(0.55, 0.68, texture(uN3, wp / 2300.0 + 0.11).a + (n2 - 0.5) * 0.32 + (n1 - 0.5) * 0.2) * 0.75;
        float creep = smoothstep(0.58, 0.74, texture(uN3, vec3(along / 480.0, wp.y / 3600.0, 0.66)).g + (n2 - 0.5) * 0.45) * 0.85;
        float green = clamp(max(flatness, max(patches, creep * smoothstep(0.36, 0.60, n0))), 0.0, 1.0);
        green = max(green, vRock.y * smoothstep(0.45, 0.75, n1) * 0.8);
        float kind = texture(uN3, wp / 7000.0 + 0.71).b + (n1 - 0.5) * 0.5;
        vec3 leaf = mix(vec3(0.016, 0.042, 0.030), vec3(0.100, 0.118, 0.030), smoothstep(0.32, 0.68, n2 * 0.55 + n0 * 0.45));
        leaf = mix(leaf, vec3(0.250, 0.160, 0.035), smoothstep(0.58, 0.72, kind) * 0.85);
        leaf = mix(leaf, vec3(0.200, 0.050, 0.016), smoothstep(0.42, 0.28, kind) * smoothstep(0.50, 0.70, n1) * 0.9);
        // clumped crowns, each a little dome catching the light
        vec3 cl = rockCells(vec2(along / 8.0 + (n2 - 0.5), (wp.y + wp.x * wn.y) / 8.0 + 11.0));
        float crown = mix(0.72, clamp(1.15 - cl.x * 0.85, 0.0, 1.0) * (0.6 + 0.8 * cl.z), 1.0 - smoothstep(2.0, 6.0, px));
        rock = mix(rock, leaf * (0.35 + 1.05 * crown) * (0.75 + 0.5 * n3), green);
        // soaked black-green stone behind and beside the falls
        rock = mix(rock, rock * vec3(0.20, 0.27, 0.30) + vec3(0.004, 0.014, 0.010), vRock.y * (1.0 - green * 0.4));
        float ao = vRock.x * (1.0 - 0.45 * smoothstep(-0.05, -0.55, wn.y));
        // baked shadow: cool and deep, but never black
        diffuseColor.rgb = rock * ao * mix(vec3(1.0), vec3(0.36, 0.38, 0.55), vRock.z);
        gRockH = (n1 * 4.5 + n2 * 1.7 + n3 * 0.45 + st * 1.2) * (1.0 - green * 0.5)
          + (smoothstep(0.0, 0.35, vb.y - vb.x) * (1.0 + 3.0 * vb.z) * fadeB + smoothstep(0.0, 0.4, vs.y - vs.x) * 1.3 * vs.z * fadeS) * (1.0 - green)
          + (1.0 - cl.x) * 2.4 * green * (1.0 - smoothstep(2.0, 6.0, px));
      }`,
    emissive: /* glsl */`
      {
        vec3 dpx = dFdx(-vViewPosition), dpy = dFdy(-vViewPosition);
        float hx = dFdx(gRockH), hy = dFdy(gRockH);
        vec3 r1 = cross(dpy, normal), r2 = cross(normal, dpx);
        float det = dot(dpx, r1);
        vec3 grad = sign(det) * (hx * r1 + hy * r2);
        normal = normalize(abs(det) * normal - grad * 0.85);
        vec3 wn2 = inverseTransformDirection(normal, viewMatrix);
        // warm light bounced off the sunlit city and cliffs behind us, cool sky fill from the side
        float bounce = max(dot(wn2, vec3(-0.46, 0.02, 0.888)), 0.0);
        float fill = max(dot(wn2, vec3(0.93, 0.30, 0.21)), 0.0);
        totalEmissiveRadiance += diffuseColor.rgb * (vec3(0.95, 0.52, 0.28) * bounce * bounce * 0.62 + vec3(0.30, 0.36, 0.62) * fill * 0.16
          + vec3(0.05, 0.07, 0.16) * vRock.z);
      }`,
  });
}

// ---------------------------------------------------------------- karst pillars
function buildPillars(ctx, rockMat, foliage) {
  let tris = 0;
  const r = rng(41);
  WORLD.pillars.forEach((p, pi) => {
    const base = p.z < WORLD.quayZ ? 0 : WORLD.cityGroundY, top = base + p.h, y0 = base - 12;
    const S = Math.round(clamp(2 * Math.PI * p.r / 5.5, 48, 140)), R = Math.round(clamp(p.h / 5, 40, 190));
    const seed = pi * 13.7;
    const radius = (th, y) => {
      const v = clamp((y - y0) / (top - y0), 0, 1);
      let k = 1.2 - 0.30 * smooth(0, 0.28, v) - 0.08 * v + 0.14 * smooth(0.76, 0.94, v) - 0.04 * smooth(0.95, 1, v);
      const cx = Math.cos(th), sz = Math.sin(th), sc = Math.max(1.1, p.r / 58);
      k += (noise3(cx * sc * 0.9 + seed, y / 230, sz * sc * 0.9) - 0.5) * 0.52;
      k += (noise3(cx * sc * 2.3, y / 80 + seed, sz * sc * 2.3) - 0.5) * 0.22;
      const fis = Math.pow(1 - Math.abs(noise3(cx * sc * 3.0 + 5, y / 340, sz * sc * 3.0 + seed) * 2 - 1), 8);
      k -= fis * 0.20;
      const yw = y + (noise3(cx * 2, y / 200, sz * 2) - 0.5) * 60;
      const band = fract(yw / 91);
      k += (1 - smooth(0.80, 0.97, band)) * 0.12 * noise2(Math.floor(yw / 91) * 3.3, seed) - 0.03;
      let rr = p.r * k + (noise3(cx * p.r / 11, y / 10, sz * p.r / 11) - 0.5) * 6;
      if (v > 0.9) rr = Math.max(rr, p.r * lerp(0.45, 0.66, smooth(0.9, 0.95, v)));
      return clamp(rr, p.r * 0.46, p.r * 1.42);
    };
    const W = S + 1, H = R + 1, INNER = 3;
    const nv = W * H + W * INNER + 1;
    const pos = new Float32Array(nv * 3), rk = new Float32Array(nv * 2);
    for (let j = 0; j <= R; j++) {
      const y = lerp(y0, top, j / R);
      for (let i = 0; i <= S; i++) {
        const th = -(i % S) / S * Math.PI * 2, rr = radius(th, y), v = j * W + i;
        pos[v * 3] = p.x + Math.cos(th) * rr; pos[v * 3 + 1] = y; pos[v * 3 + 2] = p.z + Math.sin(th) * rr;
        const mean = p.r * (0.95 + (noise3(Math.cos(th) * 2 + seed, y / 230, Math.sin(th) * 2) - 0.5) * 0.4);
        rk[v * 2] = 1 - clamp((mean - rr) / (p.r * 0.7), 0, 0.55);
      }
    }
    // flat summit
    for (let q = 0; q < INNER; q++) {
      const f = [1.0, 0.8, 0.55][q];
      for (let i = 0; i <= S; i++) {
        const v = W * H + q * W + i, s = ((H - 1) * W + i) * 3;
        const dx = pos[s] - p.x, dz = pos[s + 2] - p.z, l = Math.hypot(dx, dz);
        const rr = q === 0 ? l : Math.min(l, p.r * [1, 0.64, 0.55][q]);
        pos[v * 3] = p.x + dx / l * rr; pos[v * 3 + 1] = top; pos[v * 3 + 2] = p.z + dz / l * rr;
        rk[v * 2] = 1;
      }
    }
    pos.set([p.x, top, p.z], (nv - 1) * 3); rk[(nv - 1) * 2] = 1;
    const idx = [];
    for (let j = 0; j < R; j++) for (let i = 0; i < S; i++) {
      const a = j * W + i;
      idx.push(a, a + 1, a + W + 1, a, a + W + 1, a + W);
    }
    for (let q = 0; q < INNER - 1; q++) for (let i = 0; i < S; i++) {
      const a = W * H + q * W + i;
      idx.push(a, a + 1, a + W + 1, a, a + W + 1, a + W);
    }
    for (let i = 0; i < S; i++) idx.push(W * H + (INNER - 1) * W + i, W * H + (INNER - 1) * W + i + 1, nv - 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aRock', new THREE.BufferAttribute(rk, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nrm = g.getAttribute('normal');
    for (let j = 0; j < H; j++) {                       // weld the seam normals
      const a = j * W, b = j * W + S;
      const x = nrm.getX(a) + nrm.getX(b), y = nrm.getY(a) + nrm.getY(b), z = nrm.getZ(a) + nrm.getZ(b), l = Math.hypot(x, y, z) || 1;
      nrm.setXYZ(a, x / l, y / l, z / l); nrm.setXYZ(b, x / l, y / l, z / l);
    }
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, rockMat);
    mesh.receiveShadow = true;
    ctx.scene.add(mesh);
    tris += idx.length / 3;

    const pines = [];
    const area = 2 * Math.PI * p.r * p.h;
    const want = Math.round(clamp(area / 1100, 90, 640));
    let guard = 0;
    while (pines.length < want && guard++ < 20000) {
      const i = Math.floor(r() * S), j = 1 + Math.floor(r() * (R - 2)), v = j * W + i;
      const ny = nrm.getY(v);
      if (r() > (ny > 0.3 ? 1 : 0.1)) continue;
      const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
      if (y < base + 8 || noise3(x / 50, y / 60, z / 50) < 0.4) continue;
      const n = [nrm.getX(v), 0, nrm.getZ(v)];
      const reps = ny > 0.3 ? 2 : 1;
      for (let k = 0; k < reps; k++) pines.push({ p: [x + (r() - 0.5) * 7, y, z + (r() - 0.5) * 7], n, s: 5 + 9 * r() });
    }
    // a green crown around the summit, leaving the middle for the temple
    const crown = Math.round(p.r * 0.75);
    for (let k = 0; k < crown; k++) {
      const i = Math.floor(r() * S), s = ((H - 1) * W + i) * 3;
      const dx = pos[s] - p.x, dz = pos[s + 2] - p.z, l = Math.hypot(dx, dz);
      const rr = lerp(Math.max(p.r * 0.57, l * 0.74), Math.max(p.r * 0.6, l * 1.02), r());
      pines.push({ p: [p.x + dx / l * rr, top - (rr > l ? 4 : 0), p.z + dz / l * rr], n: [dx / l * (rr / l - 0.6), 0, dz / l * (rr / l - 0.6)], s: 5 + 8 * r() * (rr > p.r * 0.66 ? 1.3 : 0.7) });
    }
    foliage(pines);
  });
  return tris;
}

// ---------------------------------------------------------------- lower city ground and quay
function buildGroundAndQuay(ctx, noise3Tex) {
  const sx = WORLD.sideCliffX + 70, z0 = WORLD.quayZ, z1 = WORLD.nearCliffZ + 70, gy = WORLD.cityGroundY;
  const ground = new THREE.PlaneGeometry(sx * 2, z1 - z0, 48, 28).rotateX(-Math.PI / 2).translate(0, gy, (z0 + z1) / 2);
  const groundMat = standard({ color: 0xffffff, roughness: 1.0 }, {
    key: 'terrainGround',
    uniforms: { uN3: { value: noise3Tex } },
    fragmentPars: 'precision highp sampler3D; uniform sampler3D uN3; vec3 gGlow;',
    color: /* glsl */`
      {
        vec2 p0 = vWorldPos.xz;
        float dist = length(vWorldPos - cameraPosition);
        // warp the plan so streets curve and districts differ
        vec2 p = p0 + (vec2(texture(uN3, vec3(p0 / 2300.0, 0.15)).r, texture(uN3, vec3(p0 / 2300.0, 0.65)).g) - 0.5) * 62.0
                    + (vec2(texture(uN3, vec3(p0 / 520.0, 0.35)).b, texture(uN3, vec3(p0 / 520.0, 0.85)).a) - 0.5) * 7.0;
        float fine = texture(uN3, vec3(p0 / 130.0, 0.3)).r;
        float mid = texture(uN3, vec3(p0 / 900.0, 0.7)).g;
        float big = texture(uN3, vec3(p0 / 5200.0, 0.1)).b;
        float green = smoothstep(0.64, 0.74, texture(uN3, vec3(p0 / 3100.0, 0.52)).a + (mid - 0.5) * 0.3);
        vec2 cell = vec2(54.0, 66.0);
        vec2 q = (p + vec2(0.0, hash12(vec2(floor(p.x / cell.x), 3.0)) * 60.0)) / cell;
        vec2 id = floor(q), f = fract(q);
        float aa = max(dist * 0.0022, 0.8);
        vec2 e = min(f, 1.0 - f) * cell;
        float street = 1.0 - smoothstep(3.2 - aa * 0.5, 3.2 + aa, min(e.x, e.y));
        float h = hash12(id);
        vec3 block = h < 0.34 ? vec3(0.036, 0.050, 0.032) : h < 0.64 ? vec3(0.074, 0.060, 0.052) : h < 0.86 ? vec3(0.052, 0.045, 0.054) : vec3(0.086, 0.050, 0.037);
        // finer courtyards and roofs inside each block
        vec2 sub = floor(f * vec2(3.0, 4.0));
        block *= 0.72 + 0.55 * hash12(sub + id * 7.0) * (1.0 - smoothstep(500.0, 1800.0, dist)) + 0.28 * smoothstep(500.0, 1800.0, dist);
        block *= 0.75 + 0.5 * mid;
        vec2 stone = fract(p0 / vec2(2.6, 1.7) + vec2(floor(p0.y / 1.7) * 0.5, 0.0));
        float joint = smoothstep(0.0, 0.05, min(stone.x, stone.y));
        vec3 paving = vec3(0.115, 0.095, 0.080) * (0.75 + 0.5 * fine) * mix(1.0, 0.72 + 0.28 * joint, 1.0 - smoothstep(60.0, 200.0, dist));
        vec3 c = mix(block * (0.8 + 0.4 * fine), paving, street);
        vec3 garden = mix(vec3(0.020, 0.036, 0.022), vec3(0.062, 0.070, 0.030), smoothstep(0.3, 0.7, texture(uN3, vec3(p0 / 260.0, 0.9)).r));
        c = mix(c, garden, green);
        diffuseColor.rgb = c;
        // scattered warm lamps, a living glow from above
        vec2 lq = p / 19.0;
        vec2 lid = floor(lq);
        float district = smoothstep(0.38, 0.72, big + (mid - 0.5) * 0.7);
        float lamp = step(0.84 - 0.16 * district, hash12(lid + 11.0)) * (0.25 + 0.75 * street) * (1.0 - green);
        vec2 o = fract(lq) - 0.5 - (vec2(hash12(lid), hash12(lid + 5.0)) - 0.5) * 0.6;
        float spot = exp(-dot(o, o) * 38.0);
        gGlow = vec3(1.0, 0.50, 0.17) * lamp * mix(spot * 2.4, 0.05, smoothstep(1300.0, 3200.0, dist)) * smoothstep(220.0, 620.0, dist);
      }`,
    emissive: 'totalEmissiveRadiance += gGlow;',
  });
  const gm = new THREE.Mesh(ground, groundMat);
  gm.receiveShadow = true;
  ctx.scene.add(gm);

  // stone quay: coursed wall, buttresses and a coping
  const wallMat = standard({ color: 0xffffff, roughness: 0.88 }, {
    key: 'terrainQuay',
    uniforms: { uN3: { value: noise3Tex } },
    fragmentPars: 'precision highp sampler3D; uniform sampler3D uN3;',
    color: /* glsl */`
      {
        vec3 wp = vWorldPos;
        float course = floor(wp.y / 2.4);
        vec2 b = vec2((wp.x + wp.z) / 5.2 + course * 0.47, wp.y / 2.4);
        vec2 f = fract(b);
        float joint = smoothstep(0.0, 0.03, min(f.x, 1.0 - f.x)) * smoothstep(0.0, 0.07, min(f.y, 1.0 - f.y));
        float h = hash12(floor(b));
        float n = texture(uN3, wp / 90.0).r, m = texture(uN3, wp / 620.0).g;
        vec3 c = mix(vec3(0.20, 0.165, 0.13), vec3(0.40, 0.33, 0.25), h) * (0.65 + 0.7 * n) * (0.45 + 0.55 * joint);
        float wet = 1.0 - smoothstep(0.6, 4.5, wp.y + (m - 0.5) * 4.0);
        c = mix(c, vec3(0.028, 0.045, 0.030), wet * 0.85);
        c = mix(c, vec3(0.045, 0.080, 0.035), smoothstep(0.60, 0.75, m) * 0.7);
        diffuseColor.rgb = c;
      }`,
  });
  const wallGeo = new THREE.PlaneGeometry(sx * 2, gy + 10, 64, 2).rotateY(Math.PI).translate(0, (gy - 10) / 2, z0);
  const wm = new THREE.Mesh(wallGeo, wallMat);
  wm.receiveShadow = true;
  ctx.scene.add(wm);

  const parts = [];
  const box = new THREE.BoxGeometry(1, 1, 1);
  const tmp = new THREE.Object3D();
  const addBox = (x, y, z, w, h, d, rz = 0) => { tmp.position.set(x, y, z); tmp.scale.set(w, h, d); tmp.rotation.set(rz, 0, 0); tmp.updateMatrix(); parts.push(tmp.matrix.clone()); };
  for (let x = -sx + 18; x < sx; x += 34) {
    if (Math.abs(x - 40) < 48) continue;
    addBox(x, 8, z0 - 1.6, 4.6, 30, 3.6);                      // buttress
    addBox(x, 23.4, z0 - 2.4, 6.4, 1.6, 5.2);                  // capital
    addBox(x, 26.4, z0 - 2.0, 1.5, 3.0, 1.5);                  // post
    addBox(x, 28.4, z0 - 2.0, 2.4, 0.9, 2.4);
  }
  for (let x = -sx; x < sx; x += 40) {                           // coping and balustrade, open at the water gate
    const mid = x + 20;
    if (Math.abs(mid - 40) < 40) continue;
    addBox(mid, 24.35, z0 - 0.6, 40.2, 0.9, 3.0);
    addBox(mid, 26.1, z0 - 0.8, 40.2, 0.45, 0.8);
    for (let k = -18; k < 20; k += 4) addBox(mid + k, 25.3, z0 - 0.8, 0.6, 1.3, 0.6);
  }
  const bm = new THREE.InstancedMesh(box, wallMat, parts.length);
  parts.forEach((m, i) => bm.setMatrixAt(i, m));
  bm.computeBoundingSphere();
  bm.receiveShadow = true;
  ctx.scene.add(bm);
}

// ---------------------------------------------------------------- distant ranges
function buildRanges(ctx) {
  const mat = standard({ vertexColors: true, roughness: 1, metalness: 0 }, {
    key: 'terrainRange',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.20, 0.22, 0.42);',
  });
  const rings = [
    { R: 33000, W: 4200, lo: 1750, hi: 3500, seed: 1 },
    { R: 52000, W: 6500, lo: 2000, hi: 4900, seed: 2 },
    { R: 78000, W: 9000, lo: 2600, hi: 6800, seed: 3 },
  ];
  for (const g of rings) {
    const A = 1100, off = [-1, -0.62, -0.28, 0, 0.3, 0.9], prof = [0, 0.22, 0.58, 1, 0.55, 0];
    const pos = [], col = [], idx = [];
    for (let i = 0; i <= A; i++) {
      const th = (i % A) / A * Math.PI * 2, cx = Math.cos(th), sz = Math.sin(th);
      const ridge = (f, s) => 1 - Math.abs(noise2(cx * f + g.seed * 19 + s, sz * f + g.seed * 7) * 2 - 1);
      const peak = Math.pow(ridge(9, 0), 2.2) * 0.62 + Math.pow(ridge(26, 5), 2) * 0.27 + ridge(70, 9) * 0.11;
      const h = g.lo + (g.hi - g.lo) * peak;
      off.forEach((o, k) => {
        const j = noise2(cx * 40 + k * 7, sz * 40 + g.seed * 3) - 0.5;
        const rr = g.R + o * g.W + j * g.W * 0.45;
        const y = 1570 + (h - 1570) * clamp(prof[k] * (1 + j * 0.5 * (k !== 3)), 0, 1);
        pos.push(cx * rr, y, sz * rr);
        const t = smooth(0, 1, prof[k]);
        col.push(lerp(0.035, 0.13, t), lerp(0.055, 0.12, t), lerp(0.060, 0.14, t));
      });
    }
    const n = off.length;
    for (let i = 0; i < A; i++) for (let k = 0; k < n - 1; k++) {
      const a = i * n + k, b = a + n;
      idx.push(a, b, b + 1, a, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const nr = geo.getAttribute('normal');
    if (nr.getY(3) < 0) { const ia = geo.getIndex().array; for (let i = 0; i < ia.length; i += 3) { const t = ia[i + 1]; ia[i + 1] = ia[i + 2]; ia[i + 2] = t; } geo.computeVertexNormals(); }
    ctx.scene.add(new THREE.Mesh(geo, mat));
  }
}

// ---------------------------------------------------------------- waterfalls
// Each fall is braided: a thin torn veil at the back, and in front of it many half-round strands that wander,
// pinch, split at rock ledges and burst into spray. All of it is shaded from the scene's own light.

/** Tileable "falling water" texture. v runs DOWN the fall. R: big aerated rockets, G: small ones, B: fine
 *  threads, A: turbulent breakup noise. A rocket has a blunt bright head (below) and a long tail (above). */
function makeFoam() {
  const W = 512, H = 1024, data = new Uint8Array(W * H * 4), r = rng(4021);
  const layer = (ch, count, wMin, wMax, lMin, lMax, gain) => {
    const acc = new Float32Array(W * H);
    for (let n = 0; n < count; n++) {
      const cu = r() * W, cv = r() * H, w = wMin + (wMax - wMin) * r() * r(), L = lMin + (lMax - lMin) * r();
      const st = gain * (0.35 + 0.65 * r()), p1 = r() * 6.28, p2 = r() * 6.28, f1 = 2.2 / (w + 3), f2 = 5.5 / (w + 3);
      for (let v = Math.floor(cv - L); v <= cv + w * 1.6; v++) {
        const dv = v - cv;
        let prof, ww = w;
        if (dv > 0) { prof = Math.exp(-dv * dv / (w * w * 0.55)); }
        else { const t = -dv / L; prof = Math.pow(1 - t, 1.5); ww = w * (1 - 0.5 * t); }
        if (prof < 0.01) continue;
        const cx = cu + (Math.sin(v * f1 + p1) + 0.6 * Math.sin(v * f2 + p2)) * w * 0.28;
        const row = (((v % H) + H) % H) * W;
        for (let u = Math.floor(cx - ww * 1.7); u <= cx + ww * 1.7; u++) {
          const du = (u - cx) / ww, val = Math.exp(-du * du * 1.8) * prof * st, i = row + (((u % W) + W) % W);
          acc[i] += val - acc[i] * val;
        }
      }
    }
    for (let i = 0; i < W * H; i++) data[i * 4 + ch] = Math.round(255 * Math.min(1, acc[i]));
  };
  layer(0, 330, 9, 34, 90, 330, 0.85);
  layer(1, 1500, 4, 13, 30, 150, 0.9);
  layer(2, 1400, 1.6, 4.5, 90, 380, 0.75);
  const per = (x, y, px, py, off) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const h = (i, j) => hash2((i % px) + off, (j % py) + off * 7);
    const a = h(ix, iy), b = h(ix + 1, iy), c = h(ix, iy + 1), d = h(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  const nz = new Float32Array(W * H);
  let mn = 1e9, mx = -1e9;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0, a = 0.5, px = 8, py = 10;
    for (let o = 0; o < 5; o++) { s += a * per(x / W * px, y / H * py, px, py, 53 + o * 19); px *= 2; py *= 2; a *= 0.58; }
    nz[y * W + x] = s; mn = Math.min(mn, s); mx = Math.max(mx, s);
  }
  for (let i = 0; i < W * H; i++) data[i * 4 + 3] = Math.round(255 * (nz[i] - mn) / (mx - mn));
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}

const FALL_COMMON = /* glsl */`
uniform float uTime;
uniform vec3 uOut;
${COMMON_GLSL}
// light on aerated water / mist with normal n. "sunVis" is 1 where the low sun reaches this face.
vec3 fallLight(vec3 P, vec3 n, vec3 albedo, float crest, float occ) {
  float facing = dot(uOut, uSunDir);
  float sunVis = max(smoothstep(-0.05, 0.55, facing), crest);
  float wrap = clamp((dot(n, uSunDir) + 0.30) / 1.30, 0.0, 1.0);
  // cool sky from above, warm bounce from the sunlit city behind, deep blue where the water shades itself
  vec3 amb = mix(vec3(0.115, 0.150, 0.285), vec3(0.40, 0.52, 0.82), clamp(0.5 + 0.55 * n.y + 0.30 * dot(n, uOut), 0.0, 1.0));
  vec3 bounce = vec3(0.62, 0.33, 0.17) * max(dot(n, vec3(-0.50, -0.10, 0.86)), 0.0) * (1.0 - 0.6 * sunVis);
  vec3 col = albedo * ((amb + bounce) * occ + uSunColor * wrap * wrap * sunVis * (0.34 + 0.12 * crest) * mix(0.55, 1.0, occ));
  vec3 V = normalize(P - cameraPosition);
  float back = pow(max(dot(V, uSunDir), 0.0), 5.0);
  col += uSunColor * back * 0.16 * albedo;
  col += dragonLight(P, n, vec3(0.8));
  return col;
}
`;

function buildWaterfalls(ctx, falls, noise2Tex, rockMat) {
  const foamTex = makeFoam();
  const rockGeo = new THREE.IcosahedronGeometry(1, 4);
  {
    const p = rockGeo.getAttribute('position'), n = p.count;
    for (let i = 0; i < n; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const k = 0.62 + 0.55 * noise3(x * 1.4 + 3, y * 1.4, z * 1.4) + 0.30 * noise3(x * 3.3, y * 3.3 + 7, z * 3.3)
        + 0.10 * noise3(x * 8, y * 8, z * 8) - 0.10 * Math.floor(noise3(x * 2, y * 4.5, z * 2) * 3) / 3;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    rockGeo.computeVertexNormals();
    const rk = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { rk[i * 2] = 0.82; rk[i * 2 + 1] = 0.55; }
    rockGeo.setAttribute('aRock', new THREE.BufferAttribute(rk, 2));
  }
  const rocks = [];

  falls.forEach((f, fi) => {
    const hero = fi === 2;
    const pl = f.plane;
    const H = f.top - f.bottom;
    const r = rng(300 + fi * 17);
    // distance out from the nominal cliff face as the water leaves the lip and falls
    const outAt = v => -17 + 30 * (1 - Math.exp(-v * 16)) + 17 * v;
    const place = (across, y, out) => [pl.fx + pl.ax * across + pl.ox * out, y, pl.fz + pl.az * across + pl.oz * out];
    const clear = (p, rad) => !(Math.abs(p[0]) < 420 && p[2] > -2100 && p[2] < 3700) || pathDistance(p[0], p[1], p[2], 60) > rad;

    // rock shelves that break the fall
    const ledges = [0.17 + r() * 0.07, 0.40 + r() * 0.08, 0.63 + r() * 0.1].map((v, i) => ({
      v, across: (r() - 0.5) * f.w * 0.55, size: f.w * (0.11 + 0.07 * r()), kick: (i % 2 ? 1 : -1) * (0.05 + 0.1 * r()) * f.w,
    }));

    // ---- strands
    const strands = [];
    const nMain = hero ? 7 : f.w > 110 ? 6 : 5;
    for (let k = 0; k < nMain; k++) {
      const thick = k === 1 || k === nMain - 2;
      strands.push({ s0: ((k + 0.5) / nMain - 0.5) * f.w * 0.92 + (r() - 0.5) * f.w * 0.13, v0: 0, v1: 1,
        hw: f.w * (thick ? 0.095 + 0.03 * r() : 0.026 + 0.036 * r()), off: -2 + 13 * r() + (thick ? 4 : 0), seed: r(), main: true });
    }
    for (const lg of ledges) {                    // water bursting off each shelf starts new tongues
      for (let k = 0; k < 3; k++) {
        const side = k === 0 ? -1 : k === 1 ? 1 : (r() < 0.5 ? -1 : 1);
        strands.push({ s0: lg.across + side * lg.size * (0.6 + 0.8 * r()), v0: lg.v - 0.004, v1: Math.min(1, lg.v + 0.16 + 0.3 * r()),
          hw: f.w * (0.035 + 0.05 * r()), off: 3 + 12 * r(), seed: r(), drift: side * f.w * (0.08 + 0.22 * r()) });
      }
    }
    for (let k = 0; k < (hero ? 10 : 7); k++) {   // thin horsetails peeling off the flanks
      const side = k % 2 ? 1 : -1, v0 = r() * 0.55;
      strands.push({ s0: side * f.w * (0.38 + 0.22 * r()), v0, v1: Math.min(1, v0 + 0.2 + 0.35 * r()),
        hw: 1.4 + 3.2 * r(), off: -4 + 10 * r(), seed: r(), drift: side * f.w * 0.2 * r() });
    }
    strands.sort((a, b) => a.off - b.off);

    const pos = [], uv = [], am = [], nor = [], info = [], idx = [];
    const RIVER = 5;
    const sheet = (st, CU, RV, veil) => {
      const start = pos.length / 3, river = st.v0 <= 0 ? RIVER : 0, rows = river + RV + 1;
      for (let row = 0; row < rows; row++) {
        const isRiver = row < river;
        const t = isRiver ? 0 : (row - river) / RV;
        const t0 = Math.pow(st.v0, 1 / 1.35), t1 = Math.pow(st.v1, 1 / 1.35);
        const v = Math.pow(lerp(t0, t1, t), 1.35);
        const s = st.seed * 53 + fi * 7;
        let centre, hw, out;
        if (veil) {
          centre = (noise2(v * 4.5 + fi * 2.9, 3.3) - 0.5) * 0.36 * f.w * Math.min(1, v * 4);
          hw = f.w * (0.50 + 0.30 * Math.sqrt(v)) * (1 + (noise2(v * 11 + fi, 8.8) - 0.5) * 0.6 * Math.min(1, v * 6));
          out = outAt(v) - 4.5;
        } else {
          centre = st.s0 * (0.78 + 0.45 * Math.sqrt(v))
            + (noise2(v * 4.5 + fi * 2.9, 3.3) - 0.5) * 0.36 * f.w * Math.min(1, v * 4)
            + (noise2(v * 7 + s, 1.7) - 0.5) * 0.26 * f.w * Math.min(1, v * 5)
            + (noise2(v * 23 + s, 9.1) - 0.5) * 0.07 * f.w * Math.min(1, v * 9);
          hw = st.hw * (0.80 + 0.55 * Math.sqrt(v)) * (0.35 + 1.3 * noise2(v * 14 + s, 4.4));
          out = outAt(v) + st.off * Math.min(1, v * 7) + (noise2(v * 19 + s, 6.6) - 0.5) * 8 * Math.min(1, v * 8);
          if (st.drift !== undefined) {
            const q = clamp((v - st.v0) / (st.v1 - st.v0), 0, 1);
            centre += st.drift * Math.sqrt(q);
            hw *= smooth(0, 0.07, q) * (1 + 0.9 * q) * (1 - 0.35 * smooth(0.7, 1, q)) + 0.12;
            out += 7 * Math.sin(Math.min(1, q * 3) * Math.PI * 0.5);
          }
          for (const lg of ledges) {
            const past = smooth(lg.v - 0.006, lg.v + 0.05, v);
            if (st.drift === undefined) {
              const near = Math.exp(-(((st.s0 - lg.across) / (lg.size * 1.5)) ** 2));
              centre += Math.sign(st.s0 - lg.across || 1) * lg.size * 0.9 * near * Math.exp(-(((v - lg.v - 0.012) / 0.035) ** 2));
              centre += lg.kick * 0.5 * past * (0.4 + st.seed);
              const burst = Math.exp(-(((v - lg.v - 0.008) / 0.016) ** 2));
              out += 8 * burst * (0.4 + near);
              hw *= 1 + 0.55 * burst;
            }
          }
        }
        const down0 = v * H;
        for (let i = 0; i <= CU; i++) {
          const e = i / CU * 2 - 1, phi = e * Math.PI * 0.5;
          const across = veil ? centre + e * hw : centre + Math.sin(phi) * hw;
          let y = f.top + 0.7 - v * (H + 0.7), o = out, down = down0, ny = 0.12;
          if (isRiver) {
            const k = row / river;
            o = lerp(-60, -17 + (veil ? -2 : st.off * 0.15), k); y = f.top + 0.5 + (veil ? 0 : 0.5); down = -(1 - k) * 43; ny = 1;
          }
          const bulge = veil ? Math.cos(e * Math.PI * 0.5) * 6 * Math.min(1, v * 5) + (noise2(i * 0.7 + fi, v * 17) - 0.5) * 7 * Math.min(1, v * 8)
            : Math.cos(phi) * hw * 0.62;
          pos.push(...place(across, y, o + (isRiver ? Math.cos(phi) * 0.6 : bulge)));
          uv.push(e, v); am.push(veil ? across : Math.sin(phi) * st.hw * 1.7, down);
          const na = veil ? e * 0.35 : Math.sin(phi), no = veil ? 1 : Math.cos(phi) / 0.62;
          let nx = pl.ax * na + pl.ox * no, nz = pl.az * na + pl.oz * no;
          if (isRiver) { nx *= 0.2; nz *= 0.2; }
          const l = Math.hypot(nx, ny, nz);
          nor.push(nx / l, ny / l, nz / l);
          info.push(veil ? 0 : st.main ? 1 : 2, st.seed, veil ? f.w : st.hw);
        }
      }
      for (let row = 0; row < rows - 1; row++) for (let i = 0; i < CU; i++) {
        const a = start + row * (CU + 1) + i, b = a + CU + 1;
        idx.push(a, a + 1, b + 1, a, b + 1, b);
      }
    };
    sheet({ v0: 0, v1: 1, seed: 0.5 }, 30, hero ? 150 : 90, true);
    for (const st of strands) {
      const span = st.v1 - st.v0;
      sheet(st, st.main ? 8 : 4, Math.max(14, Math.round((hero ? 230 : 130) * Math.min(1, span * (st.main ? 1 : 1.4)))), false);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aM', new THREE.Float32BufferAttribute(am, 2));
    g.setAttribute('aN', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(info, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    const common = {
      uOut: { value: new THREE.Vector3(pl.ox, 0, pl.oz) }, uAxis: { value: new THREE.Vector3(pl.ax, 0, pl.az) },
      uBottom: { value: f.bottom }, uTop: { value: f.top },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: commonUniforms({ ...common, uFoam: { value: foamTex } }),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */`
        attribute vec2 aM; attribute vec3 aN, aInfo;
        uniform float uTime; uniform vec3 uOut, uAxis;
        varying vec2 vUv; varying vec2 vM; varying vec3 vN; varying vec3 vInfo; varying vec3 vW;
        void main() {
          vec3 p = position;
          float down = max(aM.y, 0.0), s = aInfo.y * 37.0;
          // the strands whip and writhe, more the further they have fallen
          float amp = min(down * 0.012, 2.6);
          p += uOut * (sin(uTime * 2.1 + s - down * 0.045) + 0.6 * sin(uTime * 3.7 + s * 1.7 - down * 0.11)) * amp;
          p += uAxis * (sin(uTime * 1.6 + s * 2.3 - down * 0.031) + 0.5 * sin(uTime * 3.1 + s - down * 0.083)) * amp * 0.8;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vW = wp.xyz; vUv = uv; vM = aM; vN = aN; vInfo = aInfo;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */`
        ${FALL_COMMON}
        uniform float uBottom, uTop; uniform vec3 uAxis;
        uniform sampler2D uFoam;
        varying vec2 vUv; varying vec2 vM; varying vec3 vN; varying vec3 vInfo; varying vec3 vW;
        void main() {
          float down = vM.y, d = max(down, 0.0);
          float tau = down > 0.0 ? sqrt(2.0 * d / 9.8 + (d / 62.0) * (d / 62.0)) : down / 15.0;
          float fl = tau - uTime;
          float veil = step(vInfo.x, 0.5), seed = vInfo.y, e = vUv.x;
          float x = vM.x + seed * 91.0;
          // foam sampled in water-fixed coordinates, so every clump accelerates down the fall
          float turb = texture2D(uFoam, vec2(x / 61.0, fl * 0.21 + seed)).a;
          float xw = x + (turb - 0.5) * 9.0;
          vec2 pa = vec2(xw / 84.0 + seed, fl / 3.7 + seed * 0.37);
          vec2 pb = vec2(xw / 37.0 + seed * 1.7, fl / 2.1 + seed * 0.71);
          vec2 pc = vec2(xw / 29.0 + seed * 2.3, fl / 2.9);
          vec2 pm = vec2(xw / 230.0 + 0.3, fl / 9.5);                  // great slugs of water, seen from far away
          float A = texture2D(uFoam, pa).r, B = texture2D(uFoam, pb).g, C = texture2D(uFoam, pc).b;
          float M = texture2D(uFoam, pm).r;
          // relief: the same water sampled a little way towards the light (up and sunwards)
          float side = dot(uSunDir, uAxis) < 0.0 ? -1.0 : 1.0;
          float A2 = texture2D(uFoam, pa + vec2(side * 3.5 / 84.0, -0.10 / 3.7)).r;
          float B2 = texture2D(uFoam, pb + vec2(side * 1.6 / 37.0, -0.055 / 2.1)).g;
          float M2 = texture2D(uFoam, pm + vec2(side * 9.0 / 230.0, -0.28 / 9.5)).r;
          float relief = clamp((A - A2) * 1.5 + (B - B2) * 0.8 + (M - M2) * 1.1, -1.0, 1.0);
          float foam = 1.0 - (1.0 - A * 0.85) * (1.0 - B * 0.62) * (1.0 - C * 0.40) * (1.0 - M * 0.45);
          float aer = smoothstep(2.0, 150.0, d);                       // clear green water at the lip, white below
          float ae = abs(e);
          float erode = (turb - 0.5) * 0.85 + (B - 0.35) * 0.55 + (A - 0.4) * 0.35;
          float edge = smoothstep(0.0, mix(0.20, 0.62, aer), (1.0 - ae) + erode * mix(0.25, 1.0, aer));
          float a;
          if (veil > 0.5) {
            float fray = texture2D(uFoam, vec2(vM.x / 150.0 + 0.7, fl / 7.0)).a;
            edge = smoothstep(0.0, 0.5, (1.0 - ae) + (fray - 0.55) * 0.9 + (B - 0.35) * 0.4);
            float thread = smoothstep(0.16, 0.80, C * 0.75 + B * 0.45 + A * 0.25 + (fray - 0.5) * 0.7);
            a = edge * mix(0.55 + 0.25 * thread, thread * thread * 0.34, smoothstep(0.0, 0.8, aer + d / 400.0));
          } else {
            float body = smoothstep(mix(-0.2, 0.17, aer), mix(0.5, 0.62, aer), foam + (turb - 0.5) * 0.28);
            a = edge * mix(0.93, body, aer * 0.93);
            if (vInfo.x > 1.5) a *= 0.86;
          }
          // dark slits where the sheet has parted and the wet rock shows through
          float gap = texture2D(uFoam, vec2((vM.x + seed * 31.0) / 47.0, fl / 8.5 + seed * 0.2)).b;
          a *= 1.0 - (1.0 - smoothstep(0.03, 0.38, gap + M * 0.5)) * 0.55 * smoothstep(40.0, 260.0, d) * (1.0 - 0.5 * veil);
          // far down the water has atomised: thinner, softer, ready to become mist
          a *= 1.0 - 0.28 * smoothstep(0.55, 0.95, vUv.y) * (1.0 - A);
          if (down < 0.0) a = clamp(a + (1.0 - ae) * 0.4, 0.0, 1.0) * smoothstep(-43.0, -24.0, down);
          a *= smoothstep(uBottom - 2.0, uBottom + 20.0, vW.y);
          if (a < 0.006) discard;
          vec3 n = normalize(vN);
          n = normalize(n + (uAxis * side * -relief * 0.0) + vec3(0.0, relief * 0.75, 0.0) + uAxis * side * relief * 0.55);
          float white = clamp(max(smoothstep(0.30, 0.85, foam), aer * 0.45), 0.0, 1.0);
          vec3 glass = vec3(0.035, 0.150, 0.150) + vec3(0.04, 0.12, 0.10) * C;
          vec3 albedo = mix(vec3(0.30, 0.47, 0.60), vec3(0.97, 0.98, 1.0), white);
          albedo = mix(glass, albedo, clamp(max(aer, smoothstep(0.45, 0.9, foam)), 0.0, 1.0));
          float occ = clamp(0.38 + 0.62 * smoothstep(0.10, 0.75, foam) + 0.45 * relief, 0.22, 1.15);
          if (veil > 0.5) occ *= 0.72;
          float crest = smoothstep(uTop - 230.0, uTop - 20.0, vW.y);
          vec3 col = fallLight(vW, n, albedo, crest * 0.9, occ);
          // lit heads of the rockets, and the sunset catching the crest and the torn edges
          col *= 0.62 + 0.62 * clamp(foam * 0.7 + M * 0.4 + relief * 0.7, 0.0, 1.0);
          // each strand is a round body of water: its flanks turn away into cool shadow
          col *= mix(vec3(1.0), vec3(0.38, 0.48, 0.66), smoothstep(0.25, 0.95, e * -side * 0.6 + ae * 0.55) * (1.0 - veil) * aer);
          float rim = smoothstep(0.35, 1.0, ae) * (1.0 - veil);
          col += vec3(1.35, 0.66, 0.22) * (rim * 0.22 + crest * 0.42) * foam * (0.4 + 0.6 * crest);
          float glint = smoothstep(0.55, 0.9, B) * smoothstep(0.2, 0.7, relief);
          col += vec3(1.4, 1.15, 0.85) * glint * 0.55;
          // the lip of the glassy water glows where the low sun shines through it
          col += vec3(0.20, 0.55, 0.36) * (1.0 - aer) * (1.0 - foam) * smoothstep(-6.0, 6.0, down) * 0.5;
          col = applyAtmosphere(col, vW);
          gl_FragColor = vec4(col, a);
        }`,
    });
    const water = new THREE.Mesh(g, mat);
    water.renderOrder = 2;
    ctx.scene.add(water);

    // ---- shelves and flanking crags that the water breaks over
    for (const lg of ledges) {
      const y = f.top - lg.v * H;
      for (let k = 0; k < 4; k++) {
        const s = lg.size * (k === 0 ? 1 : 0.35 + 0.4 * r());
        const ac = lg.across + (k === 0 ? 0 : (r() - 0.5) * f.w * 0.9);
        const p = place(ac, y - s * 0.55 - r() * 6, outAt(lg.v) - s * 0.10 + (k === 0 ? 4 : -4 * r()));
        if (clear(p, 20 + s * 1.3)) rocks.push({ p, s: [s * 1.25, s * (0.55 + 0.3 * r()), s * 0.95], r: [r() * 0.4 - 0.2, r() * 6.28, r() * 0.4 - 0.2] });
      }
    }
    for (const side of [-1, 1]) {
      for (let v = 0.015 + r() * 0.04; v < 0.93; v += 0.028 + r() * 0.055) {
        const s = f.w * (0.07 + 0.13 * r() * r());
        const ac = side * f.w * (0.50 + 0.30 * Math.sqrt(v) + 0.16 * r());
        const p = place(ac, f.top - v * H, outAt(v) - s * 0.5 - 4 - 9 * r());
        if (clear(p, 20 + s * 2.2)) rocks.push({ p, s: [s * (0.8 + 0.4 * r()), s * (1.2 + 1.4 * r()), s * (0.8 + 0.3 * r())], r: [r() * 0.24 - 0.12, r() * 6.28, r() * 0.24 - 0.12] });
      }
    }

    // ---- spray falling with the water, bursts off the shelves, and the rolling mist plume at the foot
    const nSpray = hero ? 1100 : Math.round(150 + f.w), nBurst = ledges.length * (hero ? 80 : 46), nMist = hero ? 300 : 200;
    const n = nSpray + nBurst + nMist;
    const seed = new Float32Array(n * 4), base = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      seed.set([r(), r(), r(), r()], i * 4);
      if (i < nSpray) base.set([0, 0, 0, 0], i * 4);
      else if (i < nSpray + nBurst) {
        const lg = ledges[i % ledges.length];
        base.set([...place(lg.across, f.top - lg.v * H - 4, outAt(lg.v) + 6), 1], i * 4);
      } else base.set([...place(0, f.bottom, 12), 2], i * 4);
    }
    const ig = new THREE.InstancedBufferGeometry();
    ig.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    ig.setIndex([0, 1, 2, 0, 2, 3]);
    ig.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    ig.setAttribute('aBase', new THREE.InstancedBufferAttribute(base, 4));
    ig.instanceCount = n;
    ig.boundingSphere = new THREE.Sphere(new THREE.Vector3(...place(0, f.bottom + H / 2, 30)), H / 2 + f.w + 200);
    const puffMat = new THREE.ShaderMaterial({
      uniforms: commonUniforms({
        ...common, uN2: { value: noise2Tex }, uOrigin: { value: new THREE.Vector3(pl.fx, f.bottom, pl.fz) },
        uDims: { value: new THREE.Vector2(f.w, H) }, uHero: { value: hero ? 1 : 0 },
      }),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */`
        attribute vec4 aSeed; attribute vec4 aBase;
        uniform float uTime, uHero; uniform vec3 uOut, uAxis, uOrigin; uniform vec2 uDims;
        varying vec2 vQ; varying vec4 vS; varying vec3 vW; varying float vA; varying float vKind; varying float vRot; varying float vH;
        void main() {
          float W = uDims.x, H = uDims.y;
          vec3 c; float size, alpha; vec2 stretch; float rot = aSeed.w * 6.283 + uTime * (aSeed.z - 0.5) * 0.7;
          if (aBase.w < 0.5) {
            float ph = fract(aSeed.x + uTime * (0.034 + 0.016 * aSeed.w));
            float v = pow(ph, 1.4);
            float side = (aSeed.y - 0.5) * 2.0;
            side = sign(side) * pow(abs(side), 0.6);
            float across = side * W * (0.46 + 0.34 * sqrt(v));
            float outw = -17.0 + 30.0 * (1.0 - exp(-v * 16.0)) + 17.0 * v + (aSeed.z - 0.2) * 22.0 * min(1.0, v * 6.0);
            c = uOrigin + uAxis * across + uOut * outw + vec3(0.0, (1.0 - v) * H, 0.0);
            size = (2.0 + 7.0 * ph * aSeed.w + 2.8 * aSeed.z) * (uHero > 0.5 ? 1.0 : 1.5);
            alpha = smoothstep(0.0, 0.03, ph) * (1.0 - smoothstep(0.93, 1.0, ph)) * (0.22 + 0.24 * aSeed.z);
            stretch = vec2(0.55, 2.4); rot = side * 0.04;
            if (aSeed.z > 0.80) {                 // slow billows torn off the flanks
              c += uOut * (6.0 + 24.0 * aSeed.w * ph) + uAxis * sign(side) * 22.0 * ph;
              size = 14.0 + 46.0 * ph * (0.5 + aSeed.w);
              alpha *= 0.58;
              stretch = vec2(1.0, 1.35); rot = aSeed.w * 6.283;
            }
          } else if (aBase.w < 1.5) {              // water exploding off a shelf
            float ph = fract(aSeed.x + uTime * (0.20 + 0.12 * aSeed.w));
            float side = (aSeed.y - 0.5) * 2.0;
            float rise = 70.0 * ph * (0.2 + aSeed.z) - 105.0 * ph * ph;
            c = aBase.xyz + uAxis * side * (W * 0.12 + W * 0.55 * ph) + uOut * (2.0 + 44.0 * ph * (0.4 + aSeed.w)) + vec3(0.0, rise, 0.0);
            size = (7.0 + 36.0 * ph) * (0.6 + 0.8 * aSeed.z) * (0.45 + W / 200.0);
            alpha = smoothstep(0.0, 0.12, ph) * pow(1.0 - ph, 1.25) * 0.66;
            stretch = vec2(1.1, 0.95);
          } else {                                 // the foot: a great boiling plume rolling out over the water
            float ph = fract(aSeed.x + uTime * (0.028 + 0.022 * aSeed.w));
            float side = (aSeed.y - 0.5) * 2.0;
            bool roll = aSeed.z < 0.45;
            float across = side * W * (0.55 + (roll ? 1.5 : 0.65) * ph);
            float rise = roll ? 8.0 + 36.0 * ph * aSeed.w : 6.0 + pow(ph, 0.8) * (60.0 + 220.0 * aSeed.w * aSeed.w) * (1.0 - 0.5 * abs(side));
            float outw = roll ? 14.0 + 150.0 * ph * (0.3 + aSeed.w) : 4.0 + 48.0 * ph * aSeed.w;
            c = aBase.xyz + uAxis * across + uOut * outw + vec3(0.0, rise, 0.0);
            size = (13.0 + (roll ? 30.0 : 46.0) * ph) * (0.6 + 0.8 * fract(aSeed.w * 7.3)) * (0.55 + W / 220.0);
            alpha = smoothstep(0.0, 0.14, ph) * pow(1.0 - ph, 0.9) * (roll ? 0.36 : 0.52);
            stretch = roll ? vec2(1.4, 0.75) : vec2(1.1, 1.0);
          }
          vec4 mv = viewMatrix * vec4(c, 1.0);
          float dist = max(-mv.z, 0.1);
          alpha *= smoothstep(size * 0.8, size * 3.5, dist);
          vec2 corner = mat2(cos(rot), sin(rot), -sin(rot), cos(rot)) * (position.xy * stretch);
          if (aBase.w < 0.5 && aSeed.z <= 0.80) corner = position.xy * stretch;
          mv.xy += corner * size;
          // draw it slightly nearer the lens (same size on screen) so it does not slice into the rock
          mv.xyz *= max(0.6, 1.0 - size * 0.9 / dist);
          vQ = position.xy; vS = aSeed; vW = c; vA = alpha; vKind = aBase.w; vRot = rot;
          vH = c.y;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        ${FALL_COMMON}
        uniform sampler2D uN2; uniform float uTop;
        varying vec2 vQ; varying vec4 vS; varying vec3 vW; varying float vA; varying float vKind; varying float vRot; varying float vH;
        void main() {
          float r = length(vQ);
          if (r > 1.0) discard;
          float n1 = texture2D(uN2, vQ * 0.30 + vS.xy + uTime * 0.008).r;
          float n2 = texture2D(uN2, vQ * 0.78 + vS.zw - uTime * 0.013).g;
          float puff = vKind > 0.5 ? 1.0 : 0.6;
          float a = vA * smoothstep(1.0, 0.12, r + (0.5 - n1) * 1.05 * puff + (0.5 - n2) * 0.7 * puff);
          if (a < 0.003) discard;
          // light the puff as a lumpy ball of vapour
          vec3 nv = vec3(vQ * 0.9 + (vec2(n1, n2) - 0.5) * 1.1, sqrt(max(0.0, 1.0 - r * r)) + 0.15);
          vec3 n = normalize(transpose(mat3(viewMatrix)) * nv);
          float crest = smoothstep(uTop - 260.0, uTop - 40.0, vH);
          vec3 albedo = vKind > 1.5 ? vec3(0.72, 0.77, 0.87) : vec3(0.84, 0.89, 0.98);
          vec3 col = fallLight(vW, n, albedo, crest * 0.8, 0.55 + 0.45 * n2);
          col += vec3(1.2, 0.66, 0.28) * crest * 0.30;
          col = applyAtmosphere(col, vW);
          gl_FragColor = vec4(col, a);
        }`,
    });
    const puffs = new THREE.Mesh(ig, puffMat);
    puffs.renderOrder = 3;
    ctx.scene.add(puffs);
  });

  const m = new THREE.InstancedMesh(rockGeo, rockMat, rocks.length), o = new THREE.Object3D();
  rocks.forEach((b, i) => {
    o.position.set(...b.p); o.rotation.set(...b.r); o.scale.set(...b.s); o.updateMatrix(); m.setMatrixAt(i, o.matrix);
  });
  m.computeBoundingSphere(); m.receiveShadow = true;
  ctx.scene.add(m);
  return rocks.length;
}

// ---------------------------------------------------------------- module
export async function create(ctx) {
  const t0 = performance.now();
  const noise3Tex = makeNoise3D(), noise2Tex = makeFbm2D();
  const rockMat = makeRockMaterial(noise3Tex);
  const foliage = makeFoliage(ctx);
  const cliffs = buildCliffs(ctx, rockMat, foliage);
  const life = buildCliffLife(ctx, cliffs);
  const pillarTris = buildPillars(ctx, rockMat, foliage);
  buildGroundAndQuay(ctx, noise3Tex);
  buildRanges(ctx);
  buildWaterfalls(ctx, cliffs.falls, noise2Tex, rockMat);
  console.warn(`terrain: ${(cliffs.tris / 1e6).toFixed(2)}M cliff tris (${cliffs.chunks} chunks), ${(pillarTris / 1e6).toFixed(2)}M pillar tris, ${foliage.count()} pines x ${foliage.tris} tris, ${life.groves} crowns, ${life.vines} vines, ${life.structures}, built in ${((performance.now() - t0) / 1000).toFixed(2)} s`);
  return {};
}
