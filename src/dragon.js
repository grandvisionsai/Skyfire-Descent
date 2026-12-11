// The dragon. Everything is modelled once in "spine space" (x = right, y = up, d = metres behind the head,
// negative d = ahead of it) and bent along the flight path in the vertex shader, which reads a small
// float texture of spine frames rewritten for every sub-frame. Pure function of the frame: t (world seconds,
// body), filmT (film seconds: eyes, blinks, breath) and perf / perfLag (what director.js asks it to act).
import * as THREE from 'three';
import * as choreo from './choreography.js';
import { uniforms, commonUniforms, COMMON_GLSL, rng } from './shared.js';

const L = choreo.DRAGON_LENGTH;
const SN = 768, D0 = -14, D1 = 134, DS = (D1 - D0) / (SN - 1);
const HS = 1.32, NECK_D = 2.6;                      // head is enlarged about the neck
const headScale = p => [p[0] * HS, p[1] * HS, NECK_D + (p[2] - NECK_D) * HS];
const JAW_D = NECK_D + (0.8 - NECK_D) * HS, JAW_Y = -0.85 * HS;

const smooth = choreo.smooth, clamp = choreo.clamp, lerp = choreo.lerp;
function spline(keys, x) {                       // Catmull-Rom through [x, y] pairs
  const n = keys.length;
  if (x <= keys[0][0]) return keys[0][1];
  if (x >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0;
  while (x > keys[i + 1][0]) i++;
  const h = keys[i + 1][0] - keys[i][0], u = (x - keys[i][0]) / h, u2 = u * u, u3 = u2 * u;
  const m = j => { const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1); return (keys[b][1] - keys[a][1]) / (keys[b][0] - keys[a][0]); };
  return (2 * u3 - 3 * u2 + 1) * keys[i][1] + (u3 - 2 * u2 + u) * h * m(i) + (-2 * u3 + 3 * u2) * keys[i + 1][1] + (u3 - u2) * h * m(i + 1);
}

const R_KEYS = [[-1, 2.1], [1.5, 2.28], [4.5, 2.4], [8.5, 3.0], [13, 3.95], [20, 4.62], [28, 4.55], [37, 4.0], [45, 3.9], [53, 4.32], [61, 4.0], [71, 3.1], [81, 2.1], [89, 1.3], [95, 0.7], [99, 0.18]];
const radius = d => Math.max(0.05, spline(R_KEYS, d));

// ------------------------------------------------------------------------------------------ geometry builder
class Builder {
  constructor() { this.pos = []; this.nor = []; this.info = []; this.coord = []; this.phase = []; this.piv = []; this.root = []; this.idx = []; this.n = 0; }
  vert(p, n, mid, coord, o = {}) {
    if (o.head === 1) p = headScale(p);
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    const jaw = typeof o.jaw === 'function' ? o.jaw(p) : o.jaw || 0;
    const head = typeof o.head === 'function' ? o.head(p) : o.head || 0;
    const leg = typeof o.leg === 'function' ? o.leg(p) : o.leg || 0;
    this.info.push(mid, jaw, head, leg);
    this.coord.push(coord[0] || 0, coord[1] || 0, coord[2] || 0, coord[3] || 0);
    this.phase.push(o.phase || 0);
    const piv = o.pivot || [0, 0], root = o.root || [0, 0, 0];
    this.piv.push(piv[0], piv[1], o.anchor || 0, o.amp || 0);
    this.root.push(root[0], root[1], root[2]);
    return this.n++;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, c, b, d); }
  /** (nu+1) x (nv+1) grid; f(u, v) -> { p, n?, mid, coord }. Normals computed from the grid when omitted. */
  grid(nu, nv, f, o = {}, wrapV = false) {
    const base = this.n, pts = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) pts.push(f(i / nu, j / nv, i, j));
    const at = (i, j) => pts[i * (nv + 1) + j];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const q = at(i, j);
      let n = q.n;
      if (!n) {
        const a = at(Math.min(nu, i + 1), j).p, b = at(Math.max(0, i - 1), j).p;
        const jp = wrapV && j === nv ? 1 : Math.min(nv, j + 1), jm = wrapV && j === 0 ? nv - 1 : Math.max(0, j - 1);
        const c = at(i, jp).p, e = at(i, jm).p;
        const du = [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dv = [c[0] - e[0], c[1] - e[1], c[2] - e[2]];
        n = choreo.vnorm(choreo.vcross(dv, du));       // v (around) x u (along d) points outward
      }
      this.vert(q.p, n, q.mid, q.coord, q.leg === undefined ? o : { ...o, leg: q.leg });
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = base + i * (nv + 1) + j, b = a + 1, c = a + nv + 1, d = c + 1;
      this.quad(a, b, c, d);
    }
  }
  /** Tube along a Catmull-Rom curve given in spine space. radii: array spread evenly along the curve. */
  tube(points, radii, mid, o = {}, radial = 9, segs = 24, coordFn = null) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(p[0], p[1], p[2])), false, 'centripetal');
    const fr = curve.computeFrenetFrames(segs, false);
    const len = curve.getLength();
    const rkeys = radii.map((r, i) => [i / (radii.length - 1), r]);
    this.grid(segs, radial, (u, v, i) => {
      const c = curve.getPointAt(u), r = spline(rkeys, u), a = v * Math.PI * 2;
      const N = fr.normals[i], B = fr.binormals[i];
      const n = [N.x * Math.cos(a) + B.x * Math.sin(a), N.y * Math.cos(a) + B.y * Math.sin(a), N.z * Math.cos(a) + B.z * Math.sin(a)];
      return { p: [c.x + n[0] * r, c.y + n[1] * r, c.z + n[2] * r], n, mid, coord: coordFn ? coordFn(u, v, len) : [u, u, a, 0] };
    }, o);
    return curve;
  }
  /** A flame-shaped blade: rooted at O, rising along U, its chord along D, leaning over and licking in tongues. */
  flame(O, U, D, H, C, { lean = 0.8, tongues = 2, phase = 0, hue = 0, at = O[2], amp = 0.3, nu = 18, nv = 7, wave = 0.09, o = {} } = {}) {
    const up = choreo.vnorm(U), along = choreo.vnorm(D), side = choreo.vnorm(choreo.vcross(up, along));
    this.grid(nu, nv, (u, w) => {
      const g = Math.pow(Math.max(0, Math.sin(u * Math.PI * (tongues + 0.4) + 0.35 + 0.35 * Math.sin(phase))), 2) * (1 - 0.45 * u);
      const h = H * (1.1 * u - 0.12 * u * u) + H * 0.2 * g * w * w * (1 - u);      // the tongue tips curl upward
      const chord = C * (Math.pow(1 - u, 0.72) + 0.95 * g * (1 - 0.5 * u)) + 0.02;
      const k = H * lean * u * u + w * chord;
      const z = wave * H * Math.sin(u * 5.2 + phase + w * 1.3) * u;
      return { p: [0, 1, 2].map(i => O[i] + up[i] * h + along[i] * k + side[i] * z), mid: 11, coord: [at, u, w, hue] };
    }, { ...o, amp, root: O });
  }
  /** A thick flattened lock of mane through the given points, lying flat on the body. */
  lock(points, width, thick, { kind = 0, phase = 0, amp = 0.3, segs = 20, radial = 8, o = {} } = {}) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, 'centripetal');
    this.grid(segs, radial, (u, v) => {
      const c = curve.getPointAt(u), tv = curve.getTangentAt(u), t = [tv.x, tv.y, tv.z];
      const side = choreo.vnorm(choreo.vcross(t, choreo.vnorm([c.x, c.y, 0.001]))), out = choreo.vcross(side, t);
      const w = width * Math.pow(Math.sin(Math.PI * (0.14 + 0.86 * u)), 0.9) + 0.004, th = thick * (1 - 0.8 * u) + 0.004;
      const ph = v * Math.PI * 2, cs = Math.cos(ph), sn = Math.sin(ph), q = [c.x, c.y, c.z];
      return {
        p: [0, 1, 2].map(i => q[i] + side[i] * w * cs + out[i] * th * sn),
        n: choreo.vnorm([0, 1, 2].map(i => side[i] * th * cs + out[i] * w * sn)), mid: 10, coord: [u, ph, phase, kind],
      };
    }, { ...o, amp });
  }
  /** A muscled limb: a scaled tube whose leg weight (how far it swings) grows from shoulder to wrist. */
  limb(points, radii, o, weight, radial, segs) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, 'centripetal');
    const fr = curve.computeFrenetFrames(segs, false), len = curve.getLength();
    const rkeys = radii.map((r, i) => [i / (radii.length - 1), r]);
    this.grid(segs, radial, (u, v, i) => {
      const c = curve.getPointAt(u), a = v * Math.PI * 2, N = fr.normals[i], B = fr.binormals[i];
      const r = spline(rkeys, u) * (1 + 0.07 * Math.sin(a * 3 + u * 5) * Math.sin(u * Math.PI * 3));     // cords of muscle
      const n = [N.x * Math.cos(a) + B.x * Math.sin(a), N.y * Math.cos(a) + B.y * Math.sin(a), N.z * Math.cos(a) + B.z * Math.sin(a)];
      return { p: [c.x + n[0] * r, c.y + n[1] * r, c.z + n[2] * r], n, mid: 0, coord: [v * 15, u * len / 0.6, Math.asin(clamp(n[1] * 0.8, -0.35, 1)), c.z], leg: weight(u) };
    }, o);
  }
  /** Any THREE geometry, transformed into spine space. */
  mesh(geometry, matrix, mid, o = {}, coordFn = null) {
    const g = geometry.clone().applyMatrix4(matrix);
    const p = g.attributes.position, n = g.attributes.normal, base = this.n;
    for (let i = 0; i < p.count; i++) {
      const pp = [p.getX(i), p.getY(i), p.getZ(i)], nn = [n.getX(i), n.getY(i), n.getZ(i)];
      this.vert(pp, nn, mid, coordFn ? coordFn(pp, nn) : [0, 0, 0, 0], o);
    }
    const ix = g.index ? g.index.array : Array.from({ length: p.count }, (_, i) => i);
    for (let i = 0; i < ix.length; i += 3) this.tri(base + ix[i], base + ix[i + 1], base + ix[i + 2]);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    g.setAttribute('aCoord', new THREE.Float32BufferAttribute(this.coord, 4));
    g.setAttribute('aPhase', new THREE.Float32BufferAttribute(this.phase, 1));
    g.setAttribute('aPivot', new THREE.Float32BufferAttribute(this.piv, 4));
    g.setAttribute('aRoot', new THREE.Float32BufferAttribute(this.root, 3));
    g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1));
    return g;
  }
}

// ------------------------------------------------------------------------------------------ body
const KS = 34;                                    // scales around the body
const mod = (a, b) => ((a % b) + b) % b;
function scaleAt(a, b) {                          // overlapping shingles; same function lives in GLSL
  const j = Math.floor(b), f = b - j;
  const test = (row, db) => {
    const off = 0.5 * mod(row, 2), ci = Math.floor(a - off) + 0.5 + off;
    return { r: Math.hypot((a - ci) / 0.62, db / 1.5), db: db / 1.5 };
  };
  const front = test(j - 1, f + 1);
  return front.r <= 1 ? front : test(j, f);
}

const gauss = (x, w) => Math.exp(-(x * x) / (w * w));
/** The body's cross-section: [x, y] of the skin d metres back, at angle th (0 = right, 90 deg = up). */
function section(d, th) {
  const c = Math.cos(th), s = Math.sin(th), r = radius(d);
  // muscle: the masses of the shoulders and haunches swell the lower flanks, where the legs leave the body
  const limb = Math.pow(Math.max(0, Math.abs(c) * 0.94 - s * 0.34), 5);
  const m = 1 + limb * (0.2 * gauss(d - 18.8, 4.6) + 0.17 * gauss(d - 53.5, 4.4));
  return [r * m * 0.97 * c, r * m * (s > 0 ? 1.05 : 0.95) * s];
}
const surfTop = d => section(d, Math.PI / 2)[1];
/** A point at angle a and distance rad from the spine, d metres back. */
const polar = (a, rad, d) => [Math.cos(a) * rad, Math.sin(a) * rad, d];

function buildBody(B) {
  const rows = [], scaleB = [];
  let d = 0.4, b = 0;
  while (d < 99) {
    rows.push(d); scaleB.push(b);
    const h = clamp(0.68 * radius(d) / 3.2, 0.28, 0.92);   // scale length shrinks toward the tail
    const step = h / 5.2;
    d += step; b += step / h;
  }
  rows.push(99); scaleB.push(b + 0.1);
  const nv = KS * 6;
  const base = B.n;
  B.grid(rows.length - 1, nv, (u, v, i) => {
    const dd = rows[i], bb = scaleB[i];
    const th = v * Math.PI * 2;                    // 0 = right, 90 deg = up
    const c = Math.cos(th), s = Math.sin(th);
    const r = radius(dd);
    const [x, y] = section(dd, th);
    const belly = smooth(-0.45, -0.68, s) ;
    const a = v * KS;
    const sc = scaleAt(a, bb);
    const amp = 0.11 * r / 3.2 + 0.012;
    const hs = amp * (sc.db * 0.9 + 0.45 * Math.sqrt(Math.max(0, 1 - sc.r * sc.r)));
    const h = lerp(hs, -0.03, belly);              // smooth under the belly plates
    const nx = c / r, ny = s / r, nl = Math.hypot(nx, ny);
    return { p: [x + h * nx / nl, y + h * ny / nl, dd], mid: 0, coord: [a, bb, th, dd] };
  }, {}, true);
  // weld the normals across the 0/360 seam
  for (let i = 0; i < rows.length; i++) {
    const a = (base + i * (nv + 1)) * 3, z = (base + i * (nv + 1) + nv) * 3;
    for (let k = 0; k < 3; k++) { const m = (B.nor[a + k] + B.nor[z + k]) / 2; B.nor[a + k] = m; B.nor[z + k] = m; }
  }
}

// ---- layered belly plates: broad overlapping bands, rear edges lifted, with a row of shields along each side
function buildPlates(B) {
  const r = rng(31);
  const A = [0, 0.16, 0.4, 0.66, 0.87, 1, 0.9];    // the last row folds back under the rear edge: a crisp lip
  let d = 2.2, k = 0;
  while (d < 93) {
    const rad = radius(d), sp = 0.42 + 0.72 * rad / 4.6, len = sp * 1.55, id = r();
    B.grid(A.length - 1, 16, (u, v, i) => {
      const a = A[i], x = v * 2 - 1, lip = i === A.length - 1;
      const dd = d + len * a * (1 - 0.2 * x * x);
      const th = -Math.PI / 2 + x * 0.98;
      const [px, py] = section(dd, th), R = radius(dd);
      const lift = (lip ? 0.012 : 0.008 + 0.105 * a * a) * R * (1 - 0.7 * x * x * x * x) + 0.02 - (i === 0 ? 0.05 * R : 0);
      return { p: [px + Math.cos(th) * lift, py + Math.sin(th) * lift, dd], mid: 8, coord: [d, lip ? 1.2 : a, x, id] };
    });
    for (const s of [-1, 1]) {
      const th0 = -Math.PI / 2 + s * 1.13, idS = r();
      B.grid(4, 4, (u, v, i) => {
        const a = [0, 0.3, 0.62, 0.88, 1][i], w = v * 2 - 1;
        const hw = 0.2 * (a < 0.4 ? 0.75 + 0.6 * a : Math.sqrt(Math.max(0.03, 1 - ((a - 0.4) / 0.62) ** 2)));
        const dd = d + sp * 0.5 + len * 0.95 * a, th = th0 + s * w * hw;
        const [px, py] = section(dd, th), R = radius(dd);
        const lift = (0.02 + 0.1 * a * a) * R * (1 - 0.45 * w * w) + 0.04 - (i === 0 ? 0.05 * R : 0);
        return { p: [px + Math.cos(th) * lift, py + Math.sin(th) * lift, dd], mid: 8, coord: [d, a, w * 0.9, idS] };
      });
    }
    d += sp; k++;
  }
}

// ------------------------------------------------------------------------------------------ head
// "Head units" are spine space before headScale (x right, y up, d behind the head origin). The skull and
// the lower jaw are signed distance fields polygonised with surface nets, then dressed with raised scales,
// eyes and lids, teeth, tongue, antlers, whiskers and flame locks. All of it is static: the GPU does the
// motion (jaw, pitch, lids, whiskers), so nothing here costs CPU per frame.
const { vnorm, vcross, vadd, vsub, vmul, vdot } = choreo;
const MAT = { SKIN: 0, SCALE: 1, GOLD: 2, IVORY: 3, EYE: 4, LID: 5, TONGUE: 6, SOFT: 7, WHISK: 8, LOCK: 9, WEB: 10 };
const sat = x => x < 0 ? 0 : x > 1 ? 1 : x;
const sm = (a, b, x) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// eye frame, in head units: l = gaze, e1 = toward the snout, e2 = up
const EYE_R = 0.40;
const eyeFrame = s => {
  const l = vnorm([s * 0.803, 0.09, -0.589]);
  return { c: [s * 1.036, 0.886, -1.827], l, e1: vmul(vnorm([l[2], 0, -l[0]]), s), e2: vnorm([-l[0] * l[1], 1 - l[1] * l[1], -l[2] * l[1]]) };
};
const EYE = eyeFrame(1);
const eyePoint = (f, a, b, c) => [0, 1, 2].map(i => f.c[i] + f.e1[i] * a + f.e2[i] * b + f.l[i] * c);

// -------------------------------------------------------------------------------------------- distance fields
const sdEll = (x, y, z, rx, ry, rz) => {
  const a = x / rx, b = y / ry, c = z / rz, k0 = Math.sqrt(a * a + b * b + c * c);
  const e = a / rx, f = b / ry, g = c / rz, k1 = Math.sqrt(e * e + f * f + g * g);
  return k1 > 1e-6 ? k0 * (k0 - 1) / k1 : -Math.min(rx, ry, rz);
};
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a, b, k) => -smin(-a, -b, k);
function lut(keys) {
  const d0 = keys[0][0], d1 = keys[keys.length - 1][0], N = 800, a = new Float64Array(N + 1);
  for (let i = 0; i <= N; i++) a[i] = spline(keys, d0 + (d1 - d0) * i / N);
  return d => {
    const x = (d - d0) / (d1 - d0) * N;
    if (x <= 0) return a[0];
    if (x >= N) return a[N];
    const i = x | 0;
    return a[i] + (a[i + 1] - a[i]) * (x - i);
  };
}
/** Smooth tube SDF through [x, y, d, radius] control points. */
function chain(ctrl, sub = 5, [wAmp, wFreq] = [0, 0]) {
  const pts = [];
  for (let i = 0; i < ctrl.length - 1; i++) for (let k = 0; k < sub; k++) {
    const t = k / sub, p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];
    pts.push([0, 1, 2, 3].map(j => 0.5 * (2 * p1[j] + (p2[j] - p0[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t * t + (3 * p1[j] - p0[j] - 3 * p2[j] + p3[j]) * t * t * t)));
  }
  pts.push(ctrl[ctrl.length - 1]);
  if (wAmp) for (const p of pts) p[3] *= 1 + wAmp * Math.sin(p[2] * wFreq);
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9], seg = [];
  for (const p of pts) for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], p[j] - p[3]); hi[j] = Math.max(hi[j], p[j] + p[3]); }
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
    seg.push(a[0], a[1], a[2], x, y, z, 1 / (x * x + y * y + z * z || 1), a[3], b[3] - a[3]);
  }
  return (x, y, z) => {
    const qx = Math.max(lo[0] - x, 0, x - hi[0]), qy = Math.max(lo[1] - y, 0, y - hi[1]), qz = Math.max(lo[2] - z, 0, z - hi[2]);
    const q = qx * qx + qy * qy + qz * qz;
    if (q > 0.2) return Math.sqrt(q);
    let best = 1e9;
    for (let i = 0; i < seg.length; i += 9) {
      const px = x - seg[i], py = y - seg[i + 1], pz = z - seg[i + 2], bx = seg[i + 3], by = seg[i + 4], bz = seg[i + 5];
      const t = sat((px * bx + py * by + pz * bz) * seg[i + 6]);
      const dx = px - bx * t, dy = py - by * t, dz = pz - bz * t;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - seg[i + 7] - seg[i + 8] * t;
      if (d < best) best = d;
    }
    return best;
  };
}

// ---- skull and upper snout
const kd = [-6.6, -6.35, -5.9, -5.3, -4.5, -3.7, -3.0, -2.2, -1.4, -0.4, 0.8, 2.0, 3.2];
const keysOf = v => kd.map((d, i) => [d, v[i]]);
const SW = lut(keysOf([0.30, 0.60, 0.80, 0.74, 0.68, 0.76, 0.98, 1.34, 1.56, 1.72, 1.70, 1.58, 1.36]));
const ST = lut(keysOf([0.35, 0.55, 0.64, 0.52, 0.50, 0.66, 0.92, 1.28, 1.55, 1.70, 1.78, 1.68, 1.45]));
const SL = lut(keysOf([-0.10, -0.28, -0.42, -0.45, -0.43, -0.47, -0.54, -0.62, -0.70, -0.84, -1.20, -1.45, -1.35]));
// all features are authored on the +x side and sampled with |x|
const BROW = chain([[0.50, 1.02, -3.02, 0.09], [0.96, 1.40, -2.62, 0.23], [1.38, 1.50, -2.02, 0.25], [1.57, 1.43, -1.36, 0.18], [1.66, 1.58, -0.66, 0.07]], 8, [0.13, 12.5]);
const BROW2 = chain([[0.44, 1.36, -2.70, 0.06], [0.84, 1.68, -2.20, 0.14], [1.22, 1.78, -1.55, 0.12], [1.44, 1.86, -0.80, 0.04]], 8, [0.2, 16]);
const ZYGO = chain([[0.74, 0.12, -3.5, 0.10], [1.20, 0.20, -2.5, 0.20], [1.53, 0.26, -1.55, 0.23], [1.70, 0.50, -0.45, 0.15], [1.72, 0.85, 0.35, 0.05]]);
const RIDGE = chain([[0, 0.60, -5.75, 0.09], [0, 0.52, -4.7, 0.10], [0, 0.66, -3.7, 0.11], [0, 1.02, -2.7, 0.13], [0, 1.45, -1.8, 0.16], [0, 1.74, -0.8, 0.10]]);
const FURROW = chain([[0.50, 0.40, -5.65, 0.09], [0.58, 0.30, -4.5, 0.12], [0.76, 0.38, -3.5, 0.13], [0.98, 0.62, -2.9, 0.07]]);
const WRINKLES = [-5.2, -4.72, -4.24, -3.76, -3.28].map((d, i) => {
  const t = ST(d), w = SW(d);
  return chain([[w * 0.86, t - 0.34, d + 0.34, 0.025], [w * 0.55, t - 0.07, d + 0.10, 0.062 + i * 0.004], [0.0, t + 0.02, d - 0.07, 0.075 + i * 0.004]], 4);
});
const ALAR = chain([[0.22, 0.60, -6.52, 0.075], [0.62, 0.70, -6.28, 0.10], [0.94, 0.48, -5.90, 0.11], [0.90, 0.14, -5.72, 0.085], [0.66, 0.06, -5.95, 0.055], [0.62, 0.20, -6.18, 0.035]]);
const LIP_U = chain([[0.0, -0.06, -6.58, 0.095], [0.34, -0.18, -6.50, 0.10], [0.68, -0.38, -6.05, 0.115], [0.70, -0.50, -5.45, 0.095], [0.66, -0.36, -4.85, 0.09], [0.62, -0.48, -4.2, 0.10], [0.68, -0.40, -3.55, 0.095], [0.96, -0.60, -2.75, 0.115], [1.24, -0.57, -2.05, 0.105], [1.46, -0.76, -1.15, 0.12], [1.54, -0.90, -0.2, 0.105], [1.44, -1.12, 0.7, 0.08]]);
const RIM_U = chain([[0.30, 0.02, -6.55, 0.035], [0.74, -0.16, -6.02, 0.062], [0.80, -0.27, -5.35, 0.055], [0.74, -0.15, -4.7, 0.058], [0.72, -0.24, -4.05, 0.062], [0.82, -0.17, -3.4, 0.058], [1.12, -0.35, -2.6, 0.062], [1.45, -0.40, -1.8, 0.058], [1.66, -0.62, -0.95, 0.062], [1.70, -0.78, -0.2, 0.03]]);
const NOSE_GILT = chain([[0.0, 1.02, -6.56, 0.09], [0.0, 1.18, -6.24, 0.12], [0.0, 0.92, -5.76, 0.07], [0.0, 0.68, -5.2, 0.04]]);

function cavUpper(ax, y, z) {                    // the roof of the mouth, hollowed out under the lips
  const wc = Math.max(0.04, SW(z) - 0.22), u = ax / wc;
  const ceil = SL(z) + 0.31 * Math.sqrt(Math.max(0, 1 - u * u)) + 0.018 * Math.max(0, Math.sin(z * 11 + u * u * 2.2)) - 0.012 * Math.exp(-ax * ax * 60);
  return Math.max(ax - wc, y - ceil, -6.3 - z, z - 0.9);
}

const nostrilSDF = (ax, y, z) => {                // slanted slits, wide end high and outward
  const dx = ax - 0.55, dy = y - 0.43, u = dx * 0.80 + dy * 0.60, v = -dx * 0.60 + dy * 0.80;
  return sdEll(u, v - 0.9 * u * u, z + 6.50, 0.25, 0.105, 0.46);
};
function skullBase(ax, y, z) {
  const w = SW(z), top = ST(z), lip = SL(z), yc = lip + (top - lip) * 0.36;
  const up = y > yc, hy = up ? top - yc : yc - lip, n = up ? 2.25 : 3.4;
  const rho = Math.pow(Math.pow(ax / w, n) + Math.pow(Math.abs(y - yc) / hy, n), 1 / n);
  return Math.max((rho - 1) * Math.min(w, hy), -6.6 - z, z - 3.15);
}

function skullSDF(x, y, z) {
  const ax = Math.abs(x);
  let sd = skullBase(ax, y, z);
  if (z < -4.6) {
    sd = smin(sd, sdEll(ax, y - 0.55, z + 6.12, 0.64, 0.52, 0.60), 0.20);           // nose pad
    sd = smin(sd, sdEll(ax, y - 0.98, z + 6.28, 0.28, 0.26, 0.32), 0.17);           // upturned tip
    sd = smin(sd, sdEll(ax - 0.52, y - 0.29, z + 5.94, 0.48, 0.42, 0.54), 0.09);    // nostril wings
    sd = smin(sd, NOSE_GILT(ax, y, z) + 0.03, 0.05);
    sd = smin(sd, ALAR(ax, y, z), 0.06);
    sd = smin(sd, sdEll(ax - 0.62, y + 0.08, z + 5.55, 0.34, 0.32, 0.52), 0.14);    // whisker pads
  }
  if (z > -2.9) {
    sd = smin(sd, sdEll(ax, y - 0.55, z - 0.75, 1.52, 1.27, 1.9), 0.34);            // cranium
    sd = smin(sd, sdEll(ax, y - 1.44, z + 1.30, 0.46, 0.44, 0.72), 0.2);            // forehead boss
    sd = smin(sd, sdEll(ax - 1.16, y + 0.28, z + 0.35, 0.54, 0.52, 1.05), 0.28);    // jowls
  }
  sd = smin(sd, RIDGE(ax, y, z), 0.17);
  sd = smin(sd, FURROW(ax, y, z), 0.10);
  if (z < -2.5 && z > -6) for (const wr of WRINKLES) sd = smin(sd, wr(ax, y, z), 0.055);
  sd = smin(sd, ZYGO(ax, y, z), 0.15);
  const px = ax - EYE.c[0], py = y - EYE.c[1], pz = z - EYE.c[2];
  if (px * px + py * py + pz * pz < 2.6) {
    const a = px * EYE.e1[0] + py * EYE.e1[1] + pz * EYE.e1[2], b = px * EYE.e2[0] + py * EYE.e2[1] + pz * EYE.e2[2], c = px * EYE.l[0] + py * EYE.l[1] + pz * EYE.l[2];
    sd = smax(sd, -sdEll(a, b, c - 0.55 * EYE_R, 1.30 * EYE_R, 1.14 * EYE_R, 1.70 * EYE_R), 0.06);   // socket
    const qa = Math.hypot(a / 1.17, b) - 1.30 * EYE_R, qc = c - 0.36 * EYE_R + 0.12 * a * a;
    sd = smin(sd, Math.hypot(qa, qc) - 0.072, 0.085);                                // orbital rim
  }
  sd = smin(sd, BROW(ax, y, z), 0.12);
  sd = smin(sd, BROW2(ax, y, z), 0.09);
  if (z < -5.4) sd = smax(sd, -nostrilSDF(ax, y, z), 0.04);
  sd = smin(sd, LIP_U(ax, y, z), 0.06);
  sd = smin(sd, RIM_U(ax, y, z), 0.05);
  sd = smax(sd, -cavUpper(ax, y, z), 0.045);
  return sd;
}

// ---- lower jaw
const jd = [-5.9, -5.6, -4.9, -3.9, -2.8, -1.6, -0.4, 0.8, 1.9];
const jkeys = v => jd.map((d, i) => [d, v[i]]);
const JW = lut(jkeys([0.22, 0.50, 0.58, 0.58, 0.78, 1.08, 1.34, 1.42, 1.28]));
const JT = lut(jkeys([-0.72, -0.68, -0.66, -0.68, -0.72, -0.80, -0.94, -1.10, -1.20]));
const JB = lut(jkeys([-0.96, -1.10, -1.14, -1.16, -1.30, -1.52, -1.76, -1.82, -1.68]));
const LIP_L = chain([[0.0, -0.70, -5.86, 0.10], [0.32, -0.69, -5.72, 0.10], [0.54, -0.68, -5.15, 0.095], [0.54, -0.69, -4.0, 0.095], [0.74, -0.73, -2.9, 0.10], [1.07, -0.82, -1.7, 0.11], [1.31, -0.96, -0.5, 0.11], [1.36, -1.12, 0.7, 0.09]]);
const JSIDE = chain([[0.40, -0.98, -5.4, 0.05], [0.66, -1.00, -3.9, 0.11], [1.02, -1.18, -2.2, 0.12], [1.40, -1.36, -0.4, 0.11], [1.45, -1.30, 0.9, 0.06]]);
const JSIDE2 = chain([[0.30, -1.16, -5.2, 0.04], [0.52, -1.22, -3.6, 0.09], [0.82, -1.46, -1.9, 0.09], [1.06, -1.70, 0.0, 0.07]]);

function cavLower(ax, y, z) {                    // the floor of the mouth
  const wc = Math.max(0.04, JW(z) - 0.20), u = ax / wc;
  const floor = JT(z) - 0.30 * Math.sqrt(Math.max(0, 1 - u * u * u * u));
  return Math.max(ax - wc, floor - y, -5.72 - z, z - 1.3);
}
function jawSDF(x, y, z) {
  const ax = Math.abs(x);
  const w = JW(z), top = JT(z), bot = JB(z), yc = top - 0.1;
  const up = y > yc, hy = up ? 0.1 : yc - bot, n = up ? 3.0 : 2.3;
  const rho = Math.pow(Math.pow(ax / w, n) + Math.pow(Math.abs(y - yc) / hy, n), 1 / n);
  let sd = Math.max((rho - 1) * Math.min(w, up ? 0.14 : hy), -5.86 - z, z - 1.85);
  sd = smin(sd, sdEll(ax, y + 0.98, z + 5.46, 0.34, 0.22, 0.40), 0.12);             // chin
  if (z > -1.8) sd = smin(sd, sdEll(ax - 1.02, y + 1.22, z - 0.45, 0.50, 0.56, 0.95), 0.22);   // jaw muscle
  sd = smin(sd, LIP_L(ax, y, z), 0.065);
  sd = smin(sd, JSIDE(ax, y, z), 0.10);
  sd = smin(sd, JSIDE2(ax, y, z), 0.09);
  sd = smax(sd, -cavLower(ax, y, z), 0.045);
  return sd;
}

// -------------------------------------------------------------------------------------------- surface nets
function polygonise(sdf, X, y0, y1, z0, z1, h) {
  const nhx = Math.ceil(X / h) + 1, nx = nhx * 2 - 1;             // symmetric about x = 0
  const ny = Math.ceil((y1 - y0) / h) + 1, nz = Math.ceil((z1 - z0) / h) + 1;
  const V = new Float32Array(nx * ny * nz), at = (i, j, k) => (i * ny + j) * nz + k, x0 = -(nhx - 1) * h;
  const BL = 4, skip = BL * h * 1.7;
  for (let bi = 0; bi < nhx; bi += BL) for (let bj = 0; bj < ny; bj += BL) for (let bk = 0; bk < nz; bk += BL) {
    const c = sdf((bi + 1.5) * h, y0 + (bj + 1.5) * h, z0 + (bk + 1.5) * h), far = Math.abs(c) > skip;
    for (let i = bi; i < Math.min(bi + BL, nhx); i++) for (let j = bj; j < Math.min(bj + BL, ny); j++) for (let k = bk; k < Math.min(bk + BL, nz); k++) {
      const v = far ? c : sdf(i * h, y0 + j * h, z0 + k * h);
      V[at(nhx - 1 + i, j, k)] = v; V[at(nhx - 1 - i, j, k)] = v;
    }
  }
  const cell = new Int32Array(nx * ny * nz).fill(-1), pos = [], tris = [];
  const corner = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const off = corner.map(c => (c[0] * ny + c[1]) * nz + c[2]), val = new Float64Array(8);
  for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) for (let k = 0; k < nz - 1; k++) {
    const a = at(i, j, k);
    let mask = 0;
    for (let c = 0; c < 8; c++) { val[c] = V[a + off[c]]; if (val[c] < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [p, q] of edges) if ((val[p] < 0) !== (val[q] < 0)) {
      const t = val[p] / (val[p] - val[q]);
      sx += corner[p][0] + (corner[q][0] - corner[p][0]) * t; sy += corner[p][1] + (corner[q][1] - corner[p][1]) * t; sz += corner[p][2] + (corner[q][2] - corner[p][2]) * t; n++;
    }
    cell[a] = pos.length / 3;
    pos.push(x0 + (i + sx / n) * h, y0 + (j + sy / n) * h, z0 + (k + sz / n) * h);
  }
  const stride = [ny * nz, nz, 1], dims = [nx, ny, nz];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
    const p = at(i, j, k), c = [i, j, k];
    for (let ax = 0; ax < 3; ax++) {
      const b = (ax + 1) % 3, d = (ax + 2) % 3;
      if (c[ax] >= dims[ax] - 1 || c[b] < 1 || c[d] < 1 || c[b] >= dims[b] - 1 || c[d] >= dims[d] - 1) continue;
      const inside = V[p] < 0;
      if (inside === (V[p + stride[ax]] < 0)) continue;
      let q0 = cell[p - stride[b] - stride[d]], q1 = cell[p - stride[d]], q2 = cell[p], q3 = cell[p - stride[b]];
      if (q0 < 0 || q1 < 0 || q2 < 0 || q3 < 0) continue;
      if (!inside) { const t = q1; q1 = q3; q3 = t; }
      tris.push(q0, q1, q2, q0, q2, q3);
    }
  }
  const sample = (x, y, z) => {                    // trilinear lookup, used for conforming the scales
    let fx = (x - x0) / h, fy = (y - y0) / h, fz = (z - z0) / h;
    fx = clamp(fx, 0, nx - 1.001); fy = clamp(fy, 0, ny - 1.001); fz = clamp(fz, 0, nz - 1.001);
    const i = fx | 0, j = fy | 0, k = fz | 0, u = fx - i, v = fy - j, w = fz - k, a = at(i, j, k), sx = ny * nz;
    const l = (o) => V[a + o] + (V[a + o + 1] - V[a + o]) * w;
    const m = l(0) + (l(nz) - l(0)) * v, n = l(sx) + (l(sx + nz) - l(sx)) * v;
    return m + (n - m) * u;
  };
  return { pos, tris, sample };
}
const gradient = (f, x, y, z, e) => {
  const a = f(x + e, y - e, z - e), b = f(x - e, y - e, z + e), c = f(x - e, y + e, z - e), d = f(x + e, y + e, z + e);
  return [(a - b - c + d) / (4 * e), (-a - b + c + d) / (4 * e), (-a + b - c + d) / (4 * e)];
};

// -------------------------------------------------------------------------------------------- head builder
class HeadBuilder {
  constructor() { this.pos = []; this.nor = []; this.info = []; this.coord = []; this.rest = []; this.aux = []; this.face = []; this.earW = []; this.idx = []; this.n = 0; this.ear = null; this.brow = 0; }
  /** p, n in head units */
  v(p, n, mat, coord = [0, 0, 0, 0], { jaw = 0, ao = 1, head = 1, aux = null, rest = null } = {}) {
    const q = headScale(p);
    this.pos.push(q[0], q[1], q[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.info.push(mat, jaw, head, 0);
    this.coord.push(coord[0] || 0, coord[1] || 0, coord[2] || 0, coord[3] || 0);
    const r = rest || p;
    this.rest.push(r[0], r[1], r[2], ao);
    if (aux) this.aux.push(aux[0], aux[1], aux[2], aux[3] || 0); else this.aux.push(0, 0, 0, 0);
    // what the acting face moves here: upper lip, lower lip, brow; and how far out along an ear (signed by side)
    let lipU = 0, lipL = 0, brow = this.brow;
    if ((mat === MAT.SKIN || mat === MAT.SCALE || mat === MAT.WEB) && !this.ear) {
      const ax = Math.abs(r[0]);
      if (jaw < 1) lipU = (1 - jaw) * gauss(Math.max(0, LIP_U(ax, r[1], r[2])), 0.24);
      if (jaw > 0) lipL = jaw * gauss(Math.max(0, LIP_L(ax, r[1], r[2])), 0.2);
      brow = sm(1.12, 1.45, r[1]) * (1 - sm(2.2, 2.8, r[1])) * sm(0.22, 0.6, ax) * (1 - sm(2.0, 2.5, ax)) * sm(-3.4, -2.9, r[2]) * (1 - sm(-1.0, -0.45, r[2]));
    }
    this.face.push(lipU, lipL, brow);
    const e = this.ear;
    this.earW.push(e ? e.s * sat(Math.hypot(r[0] - e.root[0], r[1] - e.root[1], r[2] - e.root[2]) / 2.4) : 0);
    return this.n++;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  /** (nu+1) x (nv+1) grid; f(u, v, i, j) -> [p, mat, coord, opts]. Normals from the grid, oriented by `out`. */
  grid(nu, nv, f, { out = null, wrap = false } = {}) {
    const base = this.n, pts = [], W = nv + 1;
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) pts.push(f(i / nu, j / nv, i, j));
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const q = pts[i * W + j];
      let n = q.n;
      if (!n) {
        const a = pts[Math.min(nu, i + 1) * W + j].p, b = pts[Math.max(0, i - 1) * W + j].p;
        const jp = wrap && j === nv ? 1 : Math.min(nv, j + 1), jm = wrap && j === 0 ? nv - 1 : Math.max(0, j - 1);
        const c = pts[i * W + jp].p, e = pts[i * W + jm].p;
        n = vnorm(vcross(vsub(c, e), vsub(a, b)));
        const o = typeof out === 'function' ? out(q.p) : out;
        if (o && vdot(n, o) < 0) n = vmul(n, -1);
      }
      this.v(q.p, n, q.mat, q.coord, q);
    }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const a = base + i * W + j;
      this.idx.push(a, a + 1, a + W, a + W, a + 1, a + W + 1);
    }
  }
  /** Swept elliptical tube. rad(u) -> [ra, rb]; `flat` is the direction of the ra axis (kept stable along it). */
  sweep(points, segs, radial, rad, mat, coord, { jaw = 0, flat = null, ridge = null } = {}) {
    const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)), false, 'centripetal');
    const fr = flat ? null : curve.computeFrenetFrames(segs, false);
    const len = curve.getLength(), base = this.n, W = radial + 1;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs, c = curve.getPointAt(u), tv = curve.getTangentAt(u), t = [tv.x, tv.y, tv.z];
      let A, B;
      if (flat) { A = vnorm(vsub(flat, vmul(t, vdot(flat, t)))); B = vcross(t, A); }
      else { A = [fr.normals[i].x, fr.normals[i].y, fr.normals[i].z]; B = [fr.binormals[i].x, fr.binormals[i].y, fr.binormals[i].z]; }
      const [ra, rb] = rad(u);
      for (let j = 0; j <= radial; j++) {
        const ph = j / radial * Math.PI * 2, cs = Math.cos(ph), sn = Math.sin(ph);
        const g = ridge ? ridge(u, ph, len) : 1;
        const p = [c.x + (A[0] * ra * cs + B[0] * rb * sn) * g, c.y + (A[1] * ra * cs + B[1] * rb * sn) * g, c.z + (A[2] * ra * cs + B[2] * rb * sn) * g];
        let n = [A[0] * cs * rb + B[0] * sn * ra, A[1] * cs * rb + B[1] * sn * ra, A[2] * cs * rb + B[2] * sn * ra];
        if (ridge) {                               // tilt the normal into the grooves
          const dg = (ridge(u, ph + 0.05, len) - ridge(u, ph - 0.05, len)) / 0.1;
          const tg = vnorm([-A[0] * ra * sn + B[0] * rb * cs, -A[1] * ra * sn + B[1] * rb * cs, -A[2] * ra * sn + B[2] * rb * cs]);
          n = vsub(vnorm(n), vmul(tg, dg * 1.6));
        }
        const k = coord(u, ph, g, len);
        this.v(p, vnorm(n), mat, k.c, { jaw, ao: k.ao ?? 1 });
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
      const a = base + i * W + j;
      this.idx.push(a, a + 1, a + W, a + W, a + 1, a + W + 1);
    }
    return curve;
  }
  build() {
    const g = new THREE.BufferGeometry();
    for (const [name, arr, size] of [['position', this.pos, 3], ['normal', this.nor, 3], ['aInfo', this.info, 4], ['aCoord', this.coord, 4], ['aRest', this.rest, 4], ['aAux', this.aux, 4], ['aFace', this.face, 3], ['aEar', this.earW, 1]])
      g.setAttribute(name, new THREE.Float32BufferAttribute(arr, size));
    g.setIndex(new THREE.Uint32BufferAttribute(this.idx, 1));
    return g;
  }
}

// ---- the two sculpted shells
function addShell(H, sdf, mesh, masks, jaw) {
  const base = H.n, P = mesh.pos;
  for (let i = 0; i < P.length; i += 3) {
    let x = P[i], y = P[i + 1], z = P[i + 2];
    let g = gradient(sdf, x, y, z, 0.012);
    const s = sdf(x, y, z), g2 = vdot(g, g) || 1;
    let k = s / g2;
    const step = Math.abs(k) * Math.sqrt(g2);
    if (step > 0.035) k *= 0.035 / step;
    x -= g[0] * k; y -= g[1] * k; z -= g[2] * k;
    g = gradient(sdf, x, y, z, 0.011);
    const n = vnorm(g);
    let occ = 0;
    for (const [r, w] of [[0.07, 0.4], [0.2, 0.35], [0.46, 0.25]]) occ += w * sat(1 - sdf(x + n[0] * r, y + n[1] * r, z + n[2] * r) / r);
    H.v([x, y, z], n, MAT.SKIN, masks(x, y, z), { jaw, ao: sat(1 - occ * 0.95) });
  }
  for (let i = 0; i < mesh.tris.length; i++) H.idx.push(base + mesh.tris[i]);
}
const skullMasks = (x, y, z) => {                  // mouth, lip, gilding, 0 = upper
  const ax = Math.abs(x);
  const mouth = 1 - sm(0.012, 0.06, cavUpper(ax, y, z));
  const lip = (1 - sm(0.0, 0.045, LIP_U(ax, y, z))) * (1 - mouth);
  let gold = Math.max(0.95 * (1 - sm(0.0, 0.07, BROW(ax, y, z))), 0.8 * (1 - sm(0.0, 0.05, BROW2(ax, y, z))), 0.75 * (1 - sm(0.0, 0.04, ALAR(ax, y, z))),
    0.55 * (1 - sm(0.0, 0.05, ZYGO(ax, y, z))), 0.7 * (1 - sm(0.0, 0.04, RIDGE(ax, y, z))));
  for (const wr of WRINKLES) gold = Math.max(gold, 0.6 * (1 - sm(0.0, 0.03, wr(ax, y, z))));
  const a = [ax - EYE.c[0], y - EYE.c[1], z - EYE.c[2]];
  if (Math.hypot(...a) < 1.2) {
    const rim = Math.hypot(Math.hypot(vdot(a, EYE.e1) / 1.17, vdot(a, EYE.e2)) - 1.3 * EYE_R, vdot(a, EYE.l) - 0.36 * EYE_R) - 0.072;
    gold = Math.max(gold, 0.45 * (1 - sm(0.0, 0.04, rim)));
  }
  gold = Math.max(gold, 1 - sm(0.0, 0.035, RIM_U(ax, y, z)), 0.9 * (1 - sm(0.0, 0.05, NOSE_GILT(ax, y, z))));
  const nostril = 1 - sm(0.0, 0.04, nostrilSDF(ax, y, z));
  return [mouth, Math.max(lip, nostril), gold * (1 - mouth) * (1 - lip) * (1 - nostril), -nostril];
};
const jawMasks = (x, y, z) => {
  const ax = Math.abs(x);
  const mouth = 1 - sm(0.012, 0.06, cavLower(ax, y, z));
  const lip = (1 - sm(0.0, 0.045, LIP_L(ax, y, z))) * (1 - mouth);
  const gold = Math.max(0.6 * (1 - sm(0.0, 0.04, JSIDE(ax, y, z))), 0.5 * (1 - sm(0.0, 0.04, JSIDE2(ax, y, z)))) * (1 - lip) * (1 - mouth);
  return [mouth, lip, gold, 1];
};

// ---- raised, overlapping scales laid in rows over a shell
function addShield(H, mesh, P, flow, len, wid, id, gilt, jaw) {
  const f = mesh.sample, e = 0.02;
  const normalAt = p => vnorm(gradient(f, p[0], p[1], p[2], e));
  const N0 = normalAt(P);
  const T = vnorm(vsub(flow, vmul(N0, vdot(flow, N0)))), B = vcross(N0, T);
  const NU = 4, NV = 4, pts = [], base = H.n;
  for (let i = 0; i <= NV; i++) {
    const v = i / NV;
    const hw = v <= 0.45 ? 0.5 : 0.5 * Math.sqrt(Math.max(0.04, 1 - Math.pow((v - 0.45) / 0.57, 2)));
    for (let j = 0; j <= NU; j++) {
      const u = j / NU * 2 - 1;
      const along = (v - 0.42) * len - (i === NV ? 0 : 0) + (i >= NV - 1 ? -0.10 * len * u * u : 0);
      const across = u * hw * wid;
      let q = [P[0] + T[0] * along + B[0] * across, P[1] + T[1] * along + B[1] * across, P[2] + T[2] * along + B[2] * across];
      let n = N0;
      for (let k = 0; k < 2; k++) {
        n = normalAt(q);
        const s = clamp(f(q[0], q[1], q[2]), -0.06, 0.06);
        q = [q[0] - n[0] * s, q[1] - n[1] * s, q[2] - n[2] * s];
      }
      const keel = Math.max(0, 1 - Math.abs(u) * 2.2) * Math.sin(Math.PI * Math.min(1, v * 1.05));
      const lift = len * (-0.04 + 0.17 * v * v + 0.07 * v + 0.045 * keel) + wid * 0.09 * (1 - u * u) * sat(v * 3);
      pts.push({ p: [q[0] + n[0] * lift, q[1] + n[1] * lift, q[2] + n[2] * lift], n, u, v });
    }
  }
  const W = NU + 1;
  for (let i = 0; i <= NV; i++) for (let j = 0; j <= NU; j++) {
    const a = pts[Math.min(NV, i + 1) * W + j].p, b = pts[Math.max(0, i - 1) * W + j].p;
    const c = pts[i * W + Math.min(NU, j + 1)].p, d = pts[i * W + Math.max(0, j - 1)].p;
    const q = pts[i * W + j];
    let n = vnorm(vcross(vsub(c, d), vsub(a, b)));
    if (vdot(n, q.n) < 0) n = vmul(n, -1);
    n = vnorm(vadd(vmul(n, 0.75), vmul(q.n, 0.25)));
    H.v(q.p, n, MAT.SCALE, [q.u, q.v, id, gilt], { jaw, ao: 0.5 + 0.5 * sm(0.0, 0.55, q.v) });
  }
  for (let i = 0; i < NV; i++) for (let j = 0; j < NU; j++) { const a = base + i * W + j; H.idx.push(a, a + 1, a + W, a + W, a + 1, a + W + 1); }
}

function trace(f, ox, oy, oz, dx, dy, dz, from) {       // march inward from outside along -dir
  let r = from;
  for (let k = 0; k < 90 && r > 0; k++) {
    const s = f(ox + dx * r, oy + dy * r, oz + dz * r);
    if (s < 0.004) return [ox + dx * r, oy + dy * r, oz + dz * r, r];
    r -= clamp(s * 0.6, 0.006, 0.1);
  }
  return null;
}

function addScaleRows(H, mesh, { axisY, from, to, size, theta, skip, gilt, jaw, seed }) {
  const r = rng(seed);
  let d = from;
  for (let row = 0; d < to; row++) {
    const len = size(d), wid = len * 0.86, y = axisY(d);
    let th = row % 2 ? 0 : -1;
    let guess = 0.9;
    for (let k = 0; th < theta[1] && k < 120; k++) {
      if (th < 0) th = row % 2 ? 0 : wid * 0.5 / Math.max(0.3, guess);
      const hit = trace(mesh.sample, 0, y, d, Math.sin(th), Math.cos(th), 0, 2.9);
      if (!hit) { th += 0.12; continue; }
      guess = hit[3];
      if (th >= theta[0]) for (const side of th < 0.01 ? [1] : [1, -1]) {
        const P = [hit[0] * side + (r() - 0.5) * len * 0.08, hit[1] + (r() - 0.5) * len * 0.08, d + (r() - 0.5) * len * 0.12];
        const l = len * (0.9 + 0.22 * r()), id = r();
        if (skip(P)) continue;
        // flow runs back from the nose, but sweeps away from the eyes
        const ex = P[0] - side * EYE.c[0], ey = P[1] - EYE.c[1], ez = P[2] - EYE.c[2], ed = Math.hypot(ex, ey, ez);
        const w = 1 - sm(0.65, 1.25, ed);
        const flow = vnorm([ex / ed * w, ey / ed * w + 0.12 * (1 - w) * (hit[1] < y ? -1 : 0), (1 - w) + ez / ed * w]);
        addShield(H, mesh, P, flow, l, wid * (l / len), id, gilt(P), jaw);
      }
      th += wid * 0.94 / Math.max(0.3, hit[3]);
    }
    d += len * 0.56;
  }
}

function skinAndScales(H) {
  const skull = polygonise(skullSDF, 2.15, -1.75, 2.35, -6.95, 3.35, 0.052);
  const jaw = polygonise(jawSDF, 1.75, -2.1, -0.3, -6.2, 2.1, 0.050);
  addShell(H, skullSDF, skull, skullMasks, 0);
  addShell(H, jawSDF, jaw, jawMasks, 1);
  H.skull = skull;

  const eyeDist = (p) => {
    const a = [Math.abs(p[0]) - EYE.c[0], p[1] - EYE.c[1], p[2] - EYE.c[2]];
    return [Math.hypot(vdot(a, EYE.e1) / 1.17, vdot(a, EYE.e2)), vdot(a, EYE.l), Math.hypot(...a)];
  };
  addScaleRows(H, skull, {
    axisY: d => SL(d) + (ST(d) - SL(d)) * 0.36, from: -5.45, to: 2.7, seed: 301, jaw: 0, theta: [0, 2.35],
    size: d => spline([[-5.5, 0.15], [-4, 0.18], [-2.8, 0.17], [-1.6, 0.20], [-0.4, 0.27], [1, 0.38], [2.7, 0.44]], d),
    skip: p => {
      const ax = Math.abs(p[0]), e = eyeDist(p);
      if (e[2] < 1.3 && e[1] > 0.0 && e[0] < 2.30 * EYE_R) return true;
      return cavUpper(ax, p[1], p[2]) < 0.14 || LIP_U(ax, p[1], p[2]) < 0.07 || RIM_U(ax, p[1], p[2]) < 0.045 || NOSE_GILT(ax, p[1], p[2]) < 0.05 || ALAR(ax, p[1], p[2]) < 0.09;
    },
    gilt: p => {
      const ax = Math.abs(p[0]);
      return Math.max(1 - sm(0, 0.16, BROW(ax, p[1], p[2])), 0.7 * (1 - sm(0, 0.12, ZYGO(ax, p[1], p[2]))), 0.8 * (1 - sm(0, 0.12, RIDGE(ax, p[1], p[2]))));
    },
  });
  addScaleRows(H, jaw, {
    axisY: d => (JT(d) + JB(d)) * 0.5, from: -5.1, to: 1.6, seed: 302, jaw: 1, theta: [0.7, 3.15],
    size: d => spline([[-5.1, 0.13], [-3, 0.17], [-1, 0.25], [1.6, 0.34]], d),
    skip: p => { const ax = Math.abs(p[0]); return cavLower(ax, p[1], p[2]) < 0.12 || LIP_L(ax, p[1], p[2]) < 0.06; },
    gilt: p => Math.max(sm(-1.25, -1.75, p[1]), 0.7 * (1 - sm(0, 0.1, JSIDE(Math.abs(p[0]), p[1], p[2])))),
  });

  // concentric rings of small scales around each eye, flowing outward
  const r = rng(303);
  for (const side of [-1, 1]) {
    const f = eyeFrame(side);
    for (let ring = 0; ring < 3; ring++) {
      const rr = (1.62 + ring * 0.27) * EYE_R, len = 0.082 + ring * 0.022, count = Math.floor(rr * 6.9 / (len * 0.8));
      for (let k = 0; k < count; k++) {
        const ph = (k + 0.5 * (ring % 2) + (r() - 0.5) * 0.2) / count * Math.PI * 2;
        const a = Math.cos(ph) * rr * 1.17, b = Math.sin(ph) * rr;
        const o = eyePoint(f, a, b, 0.1);
        const hit = trace(skull.sample, o[0], o[1], o[2], f.l[0], f.l[1], f.l[2], 1.1);
        if (!hit) continue;
        if (LIP_U(Math.abs(hit[0]), hit[1], hit[2]) < 0.06) continue;
        const out = vnorm(vsub(eyePoint(f, a * 2, b * 2, 0.1), o));
        addShield(H, skull, [hit[0], hit[1], hit[2]], out, len * (0.9 + 0.25 * r()), len * 0.82, r(), ring === 0 ? 0.55 : 0.2, 0);
      }
    }
  }
}

// ---- eyeballs and lids
const LID_KEYS = [                       // t, radius (eye radii), offset from the margin (rad), blend to the socket
  [0.00, 1.065, 0.045, 0], [0.07, 1.11, 0.0, 0], [0.16, 1.20, 0.055, 0], [0.30, 1.145, 0.19, 0],
  [0.46, 1.235, 0.33, 0.0], [0.62, 1.17, 0.52, 0.12], [0.80, 1.19, 0.72, 0.55], [1.00, 1.34, 0.9, 1.0]];
const lidProfile = t => [1, 2, 3].map(c => spline(LID_KEYS.map(k => [k[0], k[c]]), t));
function addEyes(H) {
  for (const side of [-1, 1]) {
    const f = eyeFrame(side);
    H.grid(40, 56, (u, v) => {                        // u: angle from the gaze, v: around it
      const th = Math.pow(u, 1.2) * Math.PI * 0.82, ph = v * Math.PI * 2;
      const rr = EYE_R * (1 + 0.06 * (1 - sm(0.35, 0.95, th)));
      const dir = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
      const abc = [dir[0] * rr, dir[1] * rr, dir[2] * rr];
      // normal of the bulged sphere: tilt a little more over the cornea's shoulder
      const tilt = th + 0.16 * Math.exp(-Math.pow((th - 0.65) / 0.22, 2));
      const nd = [Math.sin(tilt) * Math.cos(ph), Math.sin(tilt) * Math.sin(ph), Math.cos(tilt)];
      const n = vnorm([0, 1, 2].map(i => f.e1[i] * nd[0] + f.e2[i] * nd[1] + f.l[i] * nd[2]));
      return { p: eyePoint(f, ...abc), n, mat: MAT.EYE, coord: [abc[0] / EYE_R, abc[1] / EYE_R, abc[2] / EYE_R, side] };
    });
    for (const upper of [1, 0]) {
      const NA = 64, NT = 24;
      H.grid(NA, NT, (u, v) => {
        const az = (u * 2 - 1) * 1.75, t = Math.pow(v, 1.25);
        const a = lidProfile(t), b = lidProfile(Math.min(1, t + 0.012)), z = lidProfile(Math.max(0, t - 0.012));
        // the shader rebuilds position and normal from these; position here only seeds the buffers
        return {
          p: eyePoint(f, 0, 0, EYE_R), n: f.l, mat: MAT.LID, coord: [az, t, side, upper],
          rest: [a[0], a[1], a[2]], aux: [b[0] - z[0], b[1] - z[1], b[2] - z[2], 0],
        };
      });
    }
  }
}

// ---- teeth, gums, tongue, throat, the webbing at the corners of the mouth
const toothCoord = (u, ph) => ({ c: [u, ph, 0, 0], ao: 0.5 + 0.5 * sm(0, 0.35, u) });
function tooth(H, base, mid, tip, r, jaw) {
  H.sweep([base, mid, tip], 10, 9, u => { const k = r * Math.pow(1 - u * 0.985, 0.72) * (1 + 0.12 * Math.exp(-u * u * 60)); return [k, k * 0.82]; }, MAT.IVORY, toothCoord, { jaw });
  H.sweep([[base[0], base[1], base[2] - r * 1.2], [base[0], base[1] + (jaw ? -0.012 : 0.012), base[2]], [base[0], base[1], base[2] + r * 1.2]], 6, 8,
    u => { const k = r * 0.95 * Math.sin(Math.PI * (0.12 + 0.76 * u)) + 0.02; return [k * 1.1, k * 0.8]; }, MAT.SOFT, (u, ph) => ({ c: [0, ph, 1, 0] }), { jaw });
}
function addMouth(H) {
  const rand = rng(404);
  for (const s of [-1, 1]) {
    // upper row: x just inside the lip, hanging from the roof
    const upper = d => [s * (Math.max(0.12, LIP_UX(d) - 0.13)), SL(d) + 0.10, d];
    const up = (d, len, r, curl = 0.16, out = 0.06) => { const b = upper(d); tooth(H, b, [b[0] + s * out * len, b[1] - len * 0.6, d - 0.05 * len], [b[0] + s * out * 0.8 * len, b[1] - len, d + curl * len], r, 0); };
    up(-5.52, 1.00, 0.140, 0.40, 0.32); up(-5.12, 0.50, 0.082); up(-4.74, 0.34, 0.066); up(-4.40, 0.38, 0.070);
    up(-4.02, 0.72, 0.112, 0.3, 0.2); up(-3.66, 0.30, 0.062); up(-3.34, 0.36, 0.068); up(-3.00, 0.30, 0.066); up(-2.68, 0.42, 0.080);
    up(-2.36, 0.28, 0.066); up(-2.05, 0.34, 0.070); up(-1.74, 0.26, 0.062); up(-1.44, 0.22, 0.056);
    for (let k = 0; k < 3; k++) {                    // incisors across the front
      const x = s * (0.075 + k * 0.15), d = -6.30 + k * k * 0.065;
      tooth(H, [x, -0.20 - k * 0.04, d], [x * 1.04, -0.36 - k * 0.05, d - 0.03], [x * 1.05, -0.48 - k * 0.05, d + 0.04], 0.052, 0);
      tooth(H, [x * 0.82, -0.82, d + 0.55], [x * 0.84, -0.66, d + 0.52], [x * 0.84, -0.54, d + 0.58], 0.044, 1);
    }
    const lower = d => [s * (Math.max(0.1, LIP_LX(d) - 0.10)), JT(d) - 0.04, d];
    const lo = (d, len, r, curl = 0.14, out = 0.05) => { const b = lower(d); tooth(H, b, [b[0] + s * out * len, b[1] + len * 0.6, d - 0.04 * len], [b[0] + s * out * len, b[1] + len, d + curl * len], r, 1); };
    lo(-5.18, 0.86, 0.128, 0.34, 0.30); lo(-4.76, 0.32, 0.062); lo(-4.45, 0.26, 0.056);
    for (let d = -3.85, k = 0; d < -1.2; d += 0.33, k++) lo(d, (k % 3 === 1 ? 0.36 : 0.24) + 0.04 * rand(), 0.058 + (k % 3 === 1 ? 0.012 : 0));

    // gum ridges
    const gu = [], gl = [];
    for (let d = -5.9; d <= -0.9; d += 0.42) gu.push([upper(d)[0], SL(d) + 0.15, d]);
    for (let d = -5.5; d <= -0.9; d += 0.42) gl.push([lower(d)[0], JT(d) - 0.09, d]);
    H.sweep(gu, 60, 10, u => [0.082 - 0.02 * u, 0.082 - 0.02 * u], MAT.SOFT, (u, ph) => ({ c: [0, ph, 1, 0] }));
    H.sweep(gl, 60, 10, u => [0.075, 0.075], MAT.SOFT, (u, ph) => ({ c: [0, ph, 1, 0] }), { jaw: 1 });

    // webbing between the lips behind the teeth: its jaw weight runs 0 to 1 so it stretches when the mouth opens
    const web = (u, v) => {
      const d = -1.8 + 2.7 * u;
      const top = [s * (LIP_UX(d) - 0.07), SL(d) + 0.0, d], bot = [s * (LIP_LX(d) - 0.07), JT(d) - 0.06, d];
      const open = sm(0, 0.3, u);
      const p = [0, 1, 2].map(i => lerp(top[i], bot[i], v));
      p[0] += s * 0.10 * Math.sin(Math.PI * v) * open - s * 0.05 * (1 - open);
      p[2] += (0.14 + 0.42 * (1 - u)) * Math.sin(Math.PI * v);
      return p;
    };
    H.grid(24, 12, (u, v) => ({ p: web(u, v), mat: MAT.WEB, coord: [-1.8 + 2.7 * u, v, s, 0], jaw: v }), { out: [s, 0, 0] });
    for (let row = 0; row < 7; row++) for (let col = 0; col < 17; col++) {   // small scales riding on it
      const v0 = (row + 0.5) / 7, u0 = 0.06 + (col + (row % 2) * 0.5) / 17, id = rand();
      H.grid(4, 4, (a, b) => {
        const hw = a <= 0.45 ? 0.5 : 0.5 * Math.sqrt(Math.max(0.04, 1 - Math.pow((a - 0.45) / 0.57, 2)));
        const v = clamp(v0 + (b * 2 - 1) * hw * 0.17, 0.02, 0.98), u = clamp(u0 + (a - 0.42) * 0.095, 0, 1);
        const q = web(u, v), lift = 0.012 + 0.026 * a * a + 0.012 * (1 - (b * 2 - 1) ** 2);
        return { p: [q[0] + s * lift, q[1], q[2]], mat: MAT.SCALE, coord: [b * 2 - 1, a, id, 0.1], jaw: v, ao: 0.4 + 0.5 * sm(0, 0.55, a) };
      }, { out: [s, 0, 0] });
    }
  }
  // tongue: broad, grooved, curling up at the tip
  const spineT = new THREE.CatmullRomCurve3([[0, -1.22, 0.9], [0, -1.02, -0.6], [0, -0.94, -2.2], [0, -0.96, -3.6], [0, -0.86, -4.45], [0, -0.64, -4.98], [0, -0.38, -5.16]].map(p => new THREE.Vector3(...p)), false, 'centripetal');
  H.grid(56, 24, (u, v) => {
    const c = spineT.getPointAt(u), t = spineT.getTangentAt(u), ph = v * Math.PI * 2;
    const w = spline([[0, 0.55], [0.25, 0.50], [0.55, 0.34], [0.8, 0.27], [0.93, 0.16], [1, 0.015]], u);
    const hh = spline([[0, 0.22], [0.5, 0.13], [0.85, 0.08], [1, 0.012]], u);
    const nu = vnorm([0, -t.z, t.y]);                 // up, perpendicular to the centre line
    const up = nu[1] < 0 ? vmul(nu, -1) : nu;
    const cs = Math.cos(ph), sn = Math.sin(ph);
    const x = w * Math.sign(cs) * Math.pow(Math.abs(cs), 0.8);
    let yy = hh * sn;
    if (sn > 0) yy -= 0.055 * Math.exp(-Math.pow(x / (w * 0.22 + 1e-3), 2)) * sat(w * 4);
    return { p: [x, c.y + up[1] * yy, c.z + up[2] * yy], mat: MAT.TONGUE, coord: [u, cs, sn, 0], jaw: 1 - 0.45 * sm(0.12, 0, u), ao: sn > 0 ? 0.55 + 0.45 * sm(0.0, 0.4, u) : 0.45 };
  }, { wrap: true, out: p => [p[0], p[1] + 0.95, 0] });
  // throat: a folded funnel closing the back of the mouth, top fixed to the skull, bottom to the jaw
  H.grid(28, 64, (u, v) => {
    const ph = v * Math.PI * 2, d = -1.15 + 2.75 * u, k = 1 - Math.pow(u, 1.7);
    const top = SL(-1.15) + 0.34, bot = JT(-1.15) - 0.34;
    const cy = lerp((top + bot) / 2, -0.82, sm(0, 1, u)), hy = (top - bot) / 2 * (0.12 + 0.88 * k), w = 1.22 * (0.14 + 0.86 * k);
    const sn = Math.sin(ph), cs = Math.cos(ph);
    const fold = 1 + 0.075 * Math.sin(ph * 11 + Math.sin(u * 7 + ph * 3) * 2) * sm(0.05, 0.4, u) + 0.035 * Math.sin(u * 17 + Math.sin(ph * 5) * 2.5);
    return { p: [w * cs * fold, cy + hy * sn * fold, d], mat: MAT.SOFT, coord: [u, ph, 0, 0], jaw: sat(0.5 - 0.75 * sn), ao: 1 - 0.45 * u };
  }, { wrap: true, out: p => [-p[0], -0.8 - p[1], -1] });
  // the arches either side of the gullet
  for (const s of [-1, 1]) {
    const base = H.n;
    H.sweep([[s * 0.18, -0.34, -0.55], [s * 0.74, -0.50, -0.68], [s * 0.96, -0.86, -0.78], [s * 0.82, -1.18, -0.88], [s * 0.48, -1.28, -1.0]], 36, 10,
      u => { const r = 0.045 + 0.075 * Math.sin(Math.PI * u) + 0.012 * Math.sin(u * 31); return [r, r * 0.7]; }, MAT.SOFT, (u, ph) => ({ c: [0.28, u * 3 + ph * 0.2, 0, 0], ao: 0.6 }));
    for (let i = base; i < H.n; i++) H.info[i * 4 + 1] = sat((-0.45 - (H.rest[i * 4 + 1])) / 0.8);
  }
}
// outer half-width of each lip at depth d (used to seat teeth and webbing)
const widthTable = pts => lut(pts);
const LIP_UX = widthTable([[-6.56, 0.1], [-6.48, 0.36], [-6.05, 0.66], [-5.25, 0.68], [-4.45, 0.62], [-3.55, 0.68], [-2.75, 0.96], [-2.05, 1.24], [-1.15, 1.46], [-0.2, 1.54], [0.7, 1.44], [1.2, 1.35]]);
const LIP_LX = widthTable([[-5.86, 0.1], [-5.72, 0.32], [-5.15, 0.54], [-4.0, 0.54], [-2.9, 0.74], [-1.7, 1.07], [-0.5, 1.31], [0.7, 1.36], [1.2, 1.30]]);

// ---- antlers, crest, ears, brows, whiskers, flame locks
const goldCoord = (ringFreq, tipFrom) => (u, ph, g, len) => ({ c: [u * len, sm(tipFrom, 1, u), g, ph], ao: 0.55 + 0.45 * sm(0.9, 1.06, g) });
const antlerRidge = (knob) => (u, ph, len) => {
  const flute = 0.075 * (Math.pow(Math.abs(Math.sin(ph * 4.5 + u * len * 0.9 + Math.sin(u * len * 3.1))), 0.35) - 0.7);
  const rings = knob * Math.pow(Math.max(0, Math.sin(u * len * 11 + Math.sin(ph * 3) * 0.7)), 10) * (1 - u) * (1 - u);
  return 1 + flute + rings + 0.035 * Math.sin(ph * 2 + u * len * 7.3) * Math.sin(u * len * 4.1);
};
function addHorns(H, skull) {
  const rr = (keys) => u => { const r = spline(keys.map((k, i) => [i / (keys.length - 1), k]), u); return [r, r]; };
  for (const s of [-1, 1]) {
    const beam = [[s * 0.78, 1.38, -0.35], [s * 1.35, 3.0, 0.55], [s * 2.25, 4.35, 1.9], [s * 2.95, 5.2, 3.9], [s * 2.9, 6.3, 6.1]];
    const c = H.sweep(beam, 120, 24, rr([0.47, 0.34, 0.26, 0.16, 0.02]), MAT.GOLD, goldCoord(1, 0.72), { ridge: antlerRidge(0.2) });
    const tine = (t, o1, o2, r) => {
      const a = c.getPointAt(t);
      H.sweep([[a.x, a.y, a.z], [a.x + s * o1[0], a.y + o1[1], a.z + o1[2]], [a.x + s * o2[0], a.y + o2[1], a.z + o2[2]]], 36, 16, rr([r, r * 0.64, 0.012]), MAT.GOLD, goldCoord(1, 0.55), { ridge: antlerRidge(0.12) });
    };
    tine(0.22, [0.0, 0.85, -0.75], [0.25, 1.85, -0.65], 0.23);
    tine(0.5, [0.8, 0.65, 0.05], [1.35, 1.65, 0.8], 0.19);
    tine(0.72, [-0.3, 0.9, 0.05], [-0.7, 1.7, 0.85], 0.15);
    tine(0.36, [0.45, 0.35, -0.05], [0.8, 0.95, -0.15], 0.12);
    if (s > 0) H.sweep([[0, 1.02, -6.24], [0, 1.40, -6.46], [0, 1.66, -6.30], [0, 1.66, -6.04], [0, 1.50, -5.97], [0, 1.43, -6.10]], 48, 12,
      u => { const r = Math.pow(1 - u, 0.9) + 0.04; return [0.075 * r, 0.14 * r]; }, MAT.GOLD, goldCoord(1, 0.7), { flat: [1, 0, 0] });
    // burr: a knotted collar where each antler leaves the skull
    for (let k = 0; k < 9; k++) {
      const a = k / 9 * Math.PI * 2, b = [s * 0.82 + Math.cos(a) * 0.38, 1.50 - Math.cos(a) * 0.12, -0.2 + Math.sin(a) * 0.42];
      H.sweep([b, [b[0] + Math.cos(a) * 0.08 + s * 0.06, b[1] + 0.24, b[2] + Math.sin(a) * 0.08 + 0.14], [b[0] + s * 0.14, b[1] + 0.34 + 0.07 * (k % 3), b[2] + Math.sin(a) * 0.1 + 0.50]], 10, 8, rr([0.095, 0.058, 0.006]), MAT.GOLD, goldCoord(1, 0.6));
    }
    // cheek horns
    for (let k = 0; k < 4; k++) {
      H.sweep([[s * 1.62, -0.55 + k * 0.42, 0.1 + k * 0.25], [s * 2.35, -0.72 + k * 0.62, 1.15 + k * 0.28], [s * 2.62, -0.52 + k * 0.80, 2.2 + k * 0.15], [s * 2.55, -0.18 + k * 0.9, 2.95]], 28, 12,
        u => [0.19 * Math.pow(1 - u, 0.85) + 0.008, 0.12 * Math.pow(1 - u, 0.85) + 0.008], MAT.GOLD, goldCoord(1, 0.55), { ridge: antlerRidge(0.06) });
    }
    // chin and jowl barbs
    for (let k = 0; k < 4; k++) {
      const d = -2.6 + k * 0.8, x = s * (JW(d) * 0.82), y = JB(d) * 0.93;
      H.sweep([[x, y, d], [x * 1.12, y - 0.28, d + 0.42], [x * 1.18, y - 0.30, d + 0.95]], 14, 8, u => { const r = (0.085 + 0.012 * k) * (1 - u) + 0.006; return [r, r * 0.7]; }, MAT.GOLD, goldCoord(1, 0.5), { jaw: 1 });
    }
    // a flame swoosh from each nostril wing back along the snout, ending in a curl
    const flame = [[0.22, -6.22], [0.50, -5.86], [0.54, -5.36], [0.42, -4.86], [0.30, -4.46], [0.34, -4.14], [0.50, -4.06], [0.56, -4.24], [0.46, -4.32]]
      .map(([y, d]) => { const hit = trace(skull.sample, 0, y, d, s, 0, 0, 2.6); return [hit ? hit[0] + s * 0.035 : s * 0.8, y, d]; });
    H.sweep(flame, 72, 10, u => { const r = 0.095 * Math.pow(1 - u, 0.8) + 0.006; return [r, r]; }, MAT.GOLD, goldCoord(1, 0.7), { ridge: antlerRidge(0.05) });
    // a lick of carved flame leaving the corner of the mouth, curling once at its tip
    const lick = [[-0.80, -1.25], [-0.74, -0.78], [-0.56, -0.36], [-0.26, -0.06], [0.06, 0.10], [0.28, 0.02], [0.26, -0.18], [0.12, -0.16]]
      .map(([y, d]) => { const hit = trace(skull.sample, 0, y, d, s, 0, 0, 2.9); return [hit ? hit[0] + s * 0.02 : s * 1.7, y, d]; });
    H.sweep(lick, 64, 10, u => { const r = 0.12 * Math.pow(1 - u, 0.9) + 0.008; return [r, r]; }, MAT.GOLD, goldCoord(1, 0.8), { ridge: antlerRidge(0.04) });
    // ear fan
    const root = [s * 1.62, 0.6, 0.55];
    H.ear = { s, root };
    const tips = [[s * 2.85, 2.75, 2.2], [s * 3.65, 2.15, 3.0], [s * 4.05, 1.25, 3.35], [s * 4.05, 0.35, 3.3], [s * 3.4, -0.5, 2.85]];
    const rib = (tip, u) => [0, 1, 2].map(i => lerp(root[i], tip[i], u) + (i === 1 ? 0.28 : i === 2 ? -0.38 : 0) * Math.sin(Math.PI * u) * (1 - 0.3 * u));
    for (const tip of tips) H.sweep([0, 0.25, 0.5, 0.75, 1].map(u => rib(tip, u)), 28, 8, u => { const r = 0.12 * (1 - u) + 0.008; return [r, r]; }, MAT.GOLD, goldCoord(1, 0.55));
    for (let k = 0; k < tips.length - 1; k++) {
      H.grid(18, 10, (u, w) => {
        const a = rib(tips[k], u), b = rib(tips[k + 1], u), sag = Math.sin(Math.PI * w);
        const p = [0, 1, 2].map(i => lerp(a[i], b[i], w) - (lerp(a[i], b[i], w) - root[i]) * 0.16 * sag * u * u);
        p[0] -= s * 0.12 * sag * u;
        return { p, mat: MAT.WEB, coord: [(k + w) * 2.4, u, s, 1] };
      }, { out: [s, 0.25, -0.6] });
    }
    H.ear = null;
  }
  // crest blades along the skull's midline
  for (let k = 0; k < 8; k++) {
    const d = -1.5 + k * 0.56, y = ST(Math.min(d, 3)) + (d < -0.8 ? 0.05 : 0), h = 0.55 + 0.09 * k - (k > 5 ? 0.15 : 0);
    H.sweep([[0, y - 0.2, d], [0, y + h * 0.7, d + 0.34], [0, y + h, d + 0.9], [0, y + h * 1.05, d + 1.45]], 22, 10,
      u => [0.03 + 0.05 * (1 - u), 0.20 * Math.pow(1 - u, 0.9) + 0.006], MAT.GOLD, goldCoord(1, 0.55), { flat: [1, 0, 0] });
  }
}

// Flowing flame-shaped locks: flattened, tapering, with the tip curling back on itself
function lock(H, pts, width, thick, flat, kind, phase, { jaw = 0, segs = 30 } = {}) {
  H.sweep(pts, segs, 10, u => {
    const w = width * Math.pow(Math.sin(Math.PI * (0.16 + 0.84 * u)), 0.9) + 0.004;
    return [thick * (1 - u * 0.8) + 0.003, w];
  }, MAT.LOCK, (u, ph) => ({ c: [u, ph, phase, kind], ao: 0.55 + 0.45 * sm(0.0, 0.3, u) }), { jaw, flat });
}
function addLocks(H) {
  const r = rng(505);
  for (const s of [-1, 1]) {
    // brows: licks of gilt flame rising off the brow ridge
    const brow = [[0.78, 1.38, -2.72, 0.34, 0.07], [1.05, 1.56, -2.40, 0.55, 0.11], [1.30, 1.66, -2.00, 0.80, 0.14], [1.48, 1.64, -1.58, 1.0, 0.15], [1.60, 1.58, -1.15, 1.1, 0.14]];
    brow.forEach(([x, y, d, L, w], k) => {
      H.brow = 1;
      lock(H,[[s * (x - 0.06), y - 0.08, d], [s * (x + 0.2 * L), y + 0.38 * L, d + 0.45 * L], [s * (x + 0.40 * L), y + 0.45 * L, d + 1.2 * L], [s * (x + 0.58 * L), y + 0.78 * L, d + 1.7 * L], [s * (x + 0.55 * L), y + 1.05 * L, d + 1.6 * L]],
        w * 0.85, 0.040, [s * 0.8, -0.1, -0.6], 0, k * 1.3 + s);
      H.brow = 0;
    });
    // cheek and jowl flames sweeping back behind the face
    for (let k = 0; k < 10; k++) {
      const q = k / 9, y = lerp(-1.45, 0.75, q), d = -0.35 + 0.75 * Math.sin(q * 2.6) + 0.25 * r(), x = 1.62 - 0.25 * Math.abs(q - 0.5);
      const L = 2.0 + 1.5 * r(), rise = lerp(-0.45, 0.85, q);
      lock(H, [[s * (x - 0.22), y, d - 0.25], [s * (x + 0.34), y + rise * 0.1, d + L * 0.3], [s * (x + 0.6 + 0.3 * r()), y + rise * 0.45, d + L * 0.65], [s * (x + 0.72), y + rise, d + L], [s * (x + 0.6), y + rise + 0.34, d + L * 0.94]],
        0.14 + 0.08 * r(), 0.04, [s, 0.1, -0.2], k % 3 === 1 ? 2 : 1, r() * 6.28);
    }
    // beard locks under the chin and jaw
    for (let k = 0; k < 6; k++) {
      const d = -5.0 + k * 0.78, x = s * JW(d) * (0.35 + 0.35 * r()), y = JB(d) * 0.9, L = 1.4 + 1.3 * r() + k * 0.2;
      lock(H, [[x, y + 0.15, d], [x * 1.15, y - 0.35, d + L * 0.35], [x * 1.35, y - 0.55, d + L * 0.75], [x * 1.5, y - 0.45, d + L * 1.1], [x * 1.5, y - 0.2, d + L * 1.1]],
        0.10 + 0.06 * r(), 0.035, [s, -0.2, 0], 1, r() * 6.28, { jaw: 1 });
    }
  }
}
/** Whiskers and barbels: true tubes, waved in the vertex shader. */
function addWhiskers(H) {
  const make = (pts, r0, amp, freq, phase, segs, jaw = 0) => {
    const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)), false, 'centripetal');
    const fr = curve.computeFrenetFrames(segs, false), base = H.n, radial = 10;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs, c = curve.getPointAt(u);
      const rad = r0 * (Math.pow(1 - u, 1.15) + 0.03 + 0.5 * Math.exp(-u * u * 500));
      for (let j = 0; j <= radial; j++) {
        const a = j / radial * Math.PI * 2, N = fr.normals[i], B = fr.binormals[i];
        const n = [N.x * Math.cos(a) + B.x * Math.sin(a), N.y * Math.cos(a) + B.y * Math.sin(a), N.z * Math.cos(a) + B.z * Math.sin(a)];
        const rg = 1 + 0.05 * Math.sin(u * 340) * (1 - u);
        H.v([c.x + n[0] * rad * rg, c.y + n[1] * rad * rg, c.z + n[2] * rad * rg], n, MAT.WHISK, [u, phase, amp, freq], { jaw: jaw * (1 - u), head: 1 - sm(0.1, 0.8, u), aux: [a, 0, 0] });
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) { const a = base + i * (radial + 1) + j; H.idx.push(a, a + 1, a + radial + 1, a + radial + 1, a + 1, a + radial + 2); }
  };
  for (const s of [-1, 1]) {
    // the long pair: rising out ahead of the face, then streaming back low past the jaw
    make([[s * 0.80, 0.08, -5.95], [s * 1.40, 0.30, -6.5], [s * 2.35, 0.12, -6.2], [s * 3.1, -0.85, -4.9], [s * 3.45, -1.95, -2.7], [s * 3.9, -2.05, 0.3], [s * 4.4, -1.15, 4], [s * 4.2, -0.15, 8.5], [s * 4.5, -0.55, 13.5], [s * 4.9, 0.2, 20]], 0.044, 0.9, 17, s > 0 ? 0.4 : 2.9, 150);
    // short pair, curling under the nose
    make([[s * 0.66, -0.28, -6.15], [s * 1.35, -0.70, -6.35], [s * 2.1, -1.55, -5.4], [s * 2.55, -2.0, -3.6], [s * 2.9, -1.85, -1.4], [s * 3.2, -2.3, 1.2]], 0.021, 0.42, 14, s * 1.3, 70);
    // chin barbels
    make([[s * 0.28, -1.12, -5.4], [s * 0.55, -1.75, -5.25], [s * 0.85, -2.35, -4.4], [s * 1.0, -2.45, -3.0], [s * 1.25, -2.85, -1.4]], 0.022, 0.30, 12, s * 2.1 + 1, 40, 1);
  }
}

function buildHead() {
  const H = new HeadBuilder();
  skinAndScales(H);
  addEyes(H);
  addMouth(H);
  addHorns(H, H.skull);
  addLocks(H);
  addWhiskers(H);
  return H.build();
}

// ------------------------------------------------------------------------------------------ fins, mane, legs, pearl
const FIN_H = [[4, 1.5], [8, 2.6], [14, 3.7], [22, 4.4], [32, 3.9], [43, 3.2], [54, 3.8], [66, 3.1], [78, 2.5], [88, 2.1], [95, 1.7]];

function buildFins(B) {
  const rand = rng(11);
  // dorsal flames: tall and short in turn, licking backward
  for (let d = 4.6, k = 0; d < 93; k++) {
    const r = radius(d), big = k % 2 === 0;
    const H = spline(FIN_H, d) * (big ? 0.84 : 0.5) * (0.84 + 0.32 * rand());
    const C = 0.6 + 0.85 * r / 4.6;
    B.flame([0, surfTop(d) - 0.4, d - C * 0.35], [0, 1, 0], [0, 0, 1], H, C,
      { lean: 0.95, tongues: big ? 2 : 1, phase: k * 1.7, hue: 0, at: d, amp: 0.1 * H });
    d += 0.65 + 1.05 * r / 4.6;
  }
  // two lower rows of small cyan flames either side of the ridge
  for (const side of [-1, 1]) {
    for (let d = 9, k = 0; d < 86; d += 2.5, k++) {
      const th = Math.PI / 2 - side * 0.66;
      const [x, y] = section(d, th);
      const H = spline(FIN_H, d) * 0.28 * (0.8 + 0.4 * rand());
      B.flame([x * 0.9, y * 0.9, d], [Math.cos(th) * 0.85, Math.sin(th) * 0.85, 0.5], [0, 0, 1], H + 0.4, 0.7 + 0.7 * radius(d) / 4.6,
        { lean: 0.7, tongues: 1, phase: k * 2.3 + side, hue: 1, at: d, amp: 0.1 * H, nu: 12, nv: 5 });
    }
  }
  // low ragged flame sail joining them
  B.grid(1100, 3, (u, v) => {
    const d = 3.6 + 90 * u;
    const H = 0.3 + 0.26 * spline(FIN_H, d);
    const saw = (d * 0.66) % 1;
    return { p: [0.06 * Math.sin(d * 2.1) * v, surfTop(d) - 0.12 + v * H * (0.35 + 0.65 * (1 - saw) * (1 - saw)), d + v * v * 0.9], n: [1, 0.2, 0], mid: 11, coord: [d, v * 0.62, saw, 0] };
  });
  // flank frills between the limbs and down the tail
  for (const d of [29, 36, 43, 66.5, 73.5, 80]) {
    for (const s of [-1, 1]) {
      const th = s > 0 ? -0.16 : Math.PI + 0.16;
      const [x, y] = section(d, th), k = radius(d) / 4.5;
      for (const [rise, scale, hue] of [[0.12, 1, 10], [-0.28, 0.68, 11]]) {
        B.flame([x * 0.92, y * 0.92 + rise * 2.4 * k, d + (1 - scale) * 2], [Math.cos(th) * 0.55, rise, 0.83], [0, -0.45, 0.9], 3.8 * k * scale, 0.9 * k,
          { lean: -0.12, tongues: 2, phase: d + s + hue * 2, hue, at: d, amp: 0.45 * k });
      }
    }
  }
  // the grand tail plume: long curling blades of fire fanning out behind
  for (let k = 0; k < 40; k++) {
    const inner = k >= 24;
    const a = inner ? (k - 24) / 16 * Math.PI * 2 + 0.55 : k / 24 * Math.PI * 2 + Math.PI / 2 + 0.2 * rand();
    const up = Math.sin(a);
    const d0 = inner ? 92 + 5 * rand() : 86 + 10 * rand();
    const H = inner ? 5 + 4 * rand() : 0.36 * (k % 3 === 0 ? 22 : k % 3 === 1 ? 16 : 11) * (0.85 + 0.3 * rand()) * (1 + 0.2 * Math.max(0, up));
    const spread = (inner ? 0.12 : 0.22) + 0.14 * rand();
    const rr = radius(d0) * 0.45;
    B.flame(polar(a, rr, d0), [Math.cos(a) * spread * 0.62, up * spread * 1.1, 1], [Math.cos(a), up, -0.25], H, inner ? 0.9 + 0.5 * rand() : 1.3 + 1.1 * rand(),
      { lean: (inner ? 0.03 : 0.1) + 0.08 * rand(), tongues: 3, phase: k * 2.1, hue: inner && k % 2 ? 11 : 12, at: d0 + k * 3.7, amp: 0.11 * H, nu: 30, nv: 6, wave: 0.1 });
  }
}

// ---- the mane: thick locks of flame running from the nape down the neck and over the shoulders
function buildMane(B) {
  const r = rng(52);
  for (let i = 0; i < 140; i++) {
    const d0 = 1.0 + 23 * Math.pow(r(), 1.45);
    const a = Math.PI / 2 + (r() - 0.5) * (d0 < 6 ? 3.7 : d0 < 12 ? 2.7 : 1.7);       // crest and upper flanks
    const L = (3.4 + 5.6 * r()) * (1 - 0.3 * smooth(12, 26, d0));
    const [x0, y0] = section(d0, a);
    const rr = Math.hypot(x0, y0), rise = (0.2 + 0.8 * r()) * (d0 < 7 ? 1.15 : 1);
    const a2 = a + (r() - 0.5) * 0.5 + (Math.PI / 2 - a) * 0.18;
    const pick = r();
    B.lock([polar(a, rr * 0.9, d0), polar(a, rr + 0.25 + rise * 0.35, d0 + L * 0.32), polar(a2, rr + 0.15 + rise * 0.6, d0 + L * 0.68),
      polar(a2, rr + 0.3 + rise, d0 + L), polar(a2, rr + 0.8 + rise * 1.15, d0 + L * 0.93)],
    (0.2 + 0.28 * r()) * (d0 < 3 ? 0.7 : 1), 0.07, { kind: pick < 0.55 ? 0 : pick < 0.74 ? 1 : 2, phase: r() * 6.28, amp: 0.3 + 0.35 * r() });
  }
}

// ---- legs: heavy shoulders and haunches, five hooked talons on every paw; the right fore paw clutches the pearl
const LEGS = [                                     // joints in spine space for the +x side: shoulder .. paw
  { s: 1, pearl: true, phase: 1.9, pts: [[2.0, -1.0, 17.4], [4.9, -2.4, 19.6], [6.5, -4.7, 22.0], [7.0, -6.0, 19.6], [7.2, -7.0, 16.6], [7.3, -7.6, 14.8]] },
  { s: -1, phase: 3.8, pts: [[2.0, -1.0, 19.0], [5.1, -2.2, 21.4], [6.8, -4.1, 24.4], [7.3, -6.0, 23.0], [7.8, -7.8, 21.0], [8.0, -8.9, 19.6]] },
  { s: 1, hind: true, phase: 5.7, pts: [[2.0, -1.2, 52.8], [4.3, -3.3, 51.4], [6.4, -5.1, 50.2], [6.6, -6.3, 54.8], [7.0, -7.9, 57.6], [7.2, -8.9, 58.8]] },
  { s: -1, hind: true, phase: 7.6, pts: [[2.0, -1.2, 54.4], [4.4, -3.0, 53.8], [6.3, -4.5, 53.8], [6.6, -5.4, 58.4], [7.1, -6.4, 62.0], [7.3, -7.0, 63.8]] },
];
const legSide = (L, i) => [L.s * L.pts[i][0], L.pts[i][1], L.pts[i][2]];
const PEARL_R = 1.85;
const PEARL_C = (() => { const p = legSide(LEGS[0], 5); return [p[0] + 0.25, p[1] - PEARL_R - 0.35, p[2] - 0.5]; })();

function buildLegs(B) {
  for (const L of LEGS) {
    const s = L.s, pts = L.pts.map((_, i) => legSide(L, i)), pivot = [pts[0][1], pts[0][2]];
    const o = { phase: L.phase, pivot, anchor: L.pearl ? PEARL_C[2] : pts[5][2] };    // paws ride one rigid frame
    const radii = L.hind ? [2.4, 2.15, 1.12, 0.96, 0.66, 0.84] : [2.2, 2.1, 1.08, 1.2, 0.66, 0.86];
    B.limb(pts, radii, o, u => smooth(0.04, 0.78, u), 24, 64);
    // paw
    const paw = pts[5];
    B.mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.Matrix4().makeScale(1.15, 0.8, 1.25).setPosition(paw[0], paw[1], paw[2]), 0, { ...o, leg: 1, root: L.pearl ? undefined : paw },
      (p, n) => [p[0] * 1.6, p[2] * 1.8, Math.asin(clamp(n[1] * 0.8, -0.35, 1)), paw[2]]);
    const held = { ...o, leg: 1, root: L.pearl ? undefined : paw };      // free paws flex about their own centre
    const claw = (q, r0) => B.tube(q, [r0, r0 * 0.76, r0 * 0.46, 0.015], 2, held, 10, 18, u => [u * 3, smooth(0.35, 1, u) * 0.8, 1, u * 3]);
    const skin = (u, v) => [v * 8, u * 4, 0.5, paw[2]];
    if (L.pearl) {
      // five digits curled over the pearl, claws biting into it
      for (const az of [0.05, 1.15, -1.1, 2.15, -2.55]) {
        const on = (th, lift) => [PEARL_C[0] + s * Math.sin(th) * Math.sin(az) * (PEARL_R + lift), PEARL_C[1] + Math.cos(th) * (PEARL_R + lift), PEARL_C[2] - Math.sin(th) * Math.cos(az) * (PEARL_R + lift)];
        B.tube([paw, on(0.42, 0.55), on(0.85, 0.5), on(1.28, 0.3)], [0.66, 0.46, 0.5, 0.3], 0, held, 10, 20, skin);
        claw([on(1.28, 0.3), on(1.7, 0.44), on(2.1, 0.3), on(2.38, -0.05)], 0.3);
      }
    } else {
      const toes = [[0.02, -0.22, -1.0], [0.74, -0.12, -0.66], [-0.7, -0.2, -0.7], [1.0, -0.3, 0.18], [-0.5, -0.05, 0.9]];
      for (let t = 0; t < toes.length; t++) {
        const raw = toes[t], dir = choreo.vnorm([s * raw[0], raw[1] - (L.hind ? 0.25 : 0), raw[2] + (L.hind ? 0.4 : 0)]);
        const len = t === 4 ? 0.74 : 1;
        const at = (k, up) => [paw[0] + dir[0] * k * len, paw[1] + dir[1] * k * len + up, paw[2] + dir[2] * k * len];
        B.tube([paw, at(1.1, 0.34), at(1.85, 0.38), at(2.6, 0.02)], [0.66, 0.42, 0.5, 0.3], 0, held, 10, 20, skin);
        claw([at(2.55, 0.03), at(3.45, 0.0), at(4.05, -0.62), at(4.15, -1.55)], 0.31);
      }
    }
    // flames streaming off the elbow (or hock) and the wrist
    const el = pts[L.hind ? 3 : 2], wr = pts[4];
    const flames = [[0.2, 0.14, 9.0, 1.25, 10, -0.12], [0.42, 0.45, 6.8, 0.85, 11, 0.1], [0.14, -0.26, 6.6, 0.8, 10, 0.14], [0.55, 0.1, 5.2, 0.7, 10, -0.08], [0.1, 0.5, 5.8, 0.75, 10, 0.06]];
    for (const [out, up, H, C, hue, lean] of flames) {
      B.flame([el[0] - s * 0.3, el[1] + 0.5, el[2] - 1.2], [s * out, up, 1], [0, -1, 0.35], H, C,
        { lean, tongues: 2, phase: L.phase + H, hue, at: el[2] + H, amp: 0.1 * H, o: { ...o, leg: 0.45 }, wave: 0.13 });
    }
    for (const [up, H, hue] of [[0.32, 5.0, 11], [0.05, 3.8, 10], [0.55, 3.2, 10]]) {
      B.flame([wr[0] - s * 0.1, wr[1] + 0.4, wr[2]], [s * 0.25, up, 1], [0, -1, 0.5], H, 0.7,
        { lean: -0.1, tongues: 2, phase: L.phase * 2 + H, hue, at: wr[2] + H, amp: 0.1 * H, o: { ...o, leg: 0.92 }, wave: 0.13 });
    }
  }
}

// ---- the flaming pearl
function buildPearl(B) {
  const L = LEGS[0], o = { leg: 1, phase: L.phase, pivot: [legSide(L, 0)[1], legSide(L, 0)[2]], anchor: PEARL_C[2] };
  B.mesh(new THREE.SphereGeometry(PEARL_R, 48, 32), new THREE.Matrix4().makeTranslation(...PEARL_C), 9, o,
    (p, n) => [n[0], n[1], n[2], 0]);
  const r = rng(88);
  for (let k = 0; k < 11; k++) {
    const a = k / 11 * Math.PI * 2 + 0.3;
    const root = [PEARL_C[0] + Math.cos(a) * PEARL_R * 0.78, PEARL_C[1] + Math.sin(a) * PEARL_R * 0.78 - 0.1, PEARL_C[2] + 0.55];
    B.flame(root, [Math.cos(a) * 0.55, Math.sin(a) * 0.55 - 0.12, 1], [-Math.sin(a), Math.cos(a), 0], 3.0 + 3.4 * r(), 0.9 + 0.5 * r(),
      { lean: 0.1, tongues: 2, phase: k * 2.7, hue: 13, at: PEARL_C[2] + k, amp: 0.55, o, nu: 16, nv: 5 });
  }
}

// ------------------------------------------------------------------------------------------ shaders
const SPINE_GLSL = /* glsl */`
uniform sampler2D uSpine;
uniform float uT, uJaw, uPitch, uHT, uGait, uWind, uWhip;
uniform vec3 uTrail;                                   // how far (radians) the head's last pose is from this one
// follow-through for whatever hangs loose off the head: where it would be if it still lagged behind the turn
vec3 trail(vec3 p, float w) {
  vec3 r = p - vec3(0.0, 0.0, 6.0);                    // about a pivot in the neck
  r.z = clamp(r.z, -13.0, 8.0);
  return w * vec3(-r.z * uTrail.x + r.y * uTrail.z, -r.z * uTrail.y - r.x * uTrail.z, r.x * uTrail.x + r.y * uTrail.y);
}
void spineAt(float d, out vec3 P, out vec3 R, out vec3 U) {
  float x = clamp((d - (${D0.toFixed(4)})) / ${DS.toFixed(8)}, 0.0, ${(SN - 1.001).toFixed(3)});
  int i = int(x); float f = x - float(i);
  P = mix(texelFetch(uSpine, ivec2(i, 0), 0).xyz, texelFetch(uSpine, ivec2(i + 1, 0), 0).xyz, f);
  R = normalize(mix(texelFetch(uSpine, ivec2(i, 1), 0).xyz, texelFetch(uSpine, ivec2(i + 1, 1), 0).xyz, f));
  U = normalize(mix(texelFetch(uSpine, ivec2(i, 2), 0).xyz, texelFetch(uSpine, ivec2(i + 1, 2), 0).xyz, f));
  float over = d - (${D1.toFixed(2)});
  if (over > 0.0) P -= cross(U, R) * over;
  // the tail whips: a wave that grows towards the tip (a function of d alone, so everything stays attached),
  // reined in between the street fronts and just over the water
  float whip = smoothstep(66.0, 112.0, d);
  whip *= whip * uWhip;
  P += R * (whip * 3.4 * sin(uHT * 2.5 - d * 0.145)) + U * (whip * smoothstep(5.0, 18.0, P.y) * 2.1 * sin(uHT * 1.9 - d * 0.12 + 1.7));
}
// rotate a spine-space point (x, y, d) about an x-axis hinge; positive angle lowers whatever lies ahead of it
vec3 hinge(vec3 q, float dh, float yh, float a) {
  float c = cos(a), s = sin(a), qd = q.z - dh, qy = q.y - yh;
  return vec3(q.x, yh + qy * c + qd * s, dh + qd * c - qy * s);
}
vec3 hingeN(vec3 n, float a) { float c = cos(a), s = sin(a); return vec3(n.x, n.y * c + n.z * s, n.z * c - n.y * s); }
// the limbs paddle, and fold back against the flanks where there is no room (water, narrow streets)
uniform vec2 uTuck;
float tuckOf(float w, vec2 piv) { return (piv.y < 35.0 ? uTuck.x : uTuck.y) * smoothstep(0.0, 0.5, w); }
vec3 legAnim(vec3 q, float w, vec2 piv, float phase) {
  float tk = tuckOf(w, piv), hang = piv.x - q.y;        // folding: what hangs below the shoulder is swept back and up
  q.y += hang * 0.7 * tk;
  q.z += max(hang, 0.0) * 0.8 * tk;
  q.x -= sign(q.x) * 1.2 * tk;
  // a swimming gait: the limb strokes from the shoulder and the paw rolls round a beat behind it
  // (legPose() on the CPU moves the pearl by the same rule)
  float w2 = w * w, free = max(0.0, 1.0 - 1.8 * tk), ph = uGait + phase;
  float sw = (0.15 * sin(ph) + 0.045 * sin(ph * 2.0 + 0.9)) * w * free, c = cos(sw), s = sin(sw);
  vec2 r = vec2(q.y - piv.x, q.z - piv.y);
  q.y = piv.x + r.x * c + r.y * s;
  q.z = piv.y - r.x * s + r.y * c;
  q.y += cos(ph - 1.1) * 0.8 * w2 * w * free;
  q.z += sin(ph - 1.1) * 1.0 * w2 * w * free;
  q.x += sign(q.x) * sin(ph * 0.5 + phase) * 0.5 * w2 * free;
  return q;
}
`;

const SKIN_VERT = /* glsl */`
${SPINE_GLSL}
attribute vec4 aInfo, aCoord, aPivot;
attribute vec3 aRoot;
attribute float aPhase;
uniform float uBreath, uFT;
varying vec3 vW, vN;
varying vec4 vCoord;
varying float vMat;
void main() {
  vec3 q = position, n = normal;
  int m = int(aInfo.x + 0.5);
  vec3 root = aRoot;
  if (m == 11) {                                // flame fins flicker, harder toward their tips
    float u = aCoord.y, w = aCoord.z;
    float a = aPivot.w * u * u * (0.5 + 0.7 * w);
    q += n * a * sin(uT * 7.5 - aCoord.x * 0.45 + u * 4.0 + w * 1.7 + aCoord.w);
    q.y += a * 0.5 * sin(uT * 9.3 - aCoord.x * 0.7 + u * 5.0);
    q.z += a * 0.35 * sin(uT * 6.1 + u * 3.0 + w * 3.0);
    // long slow swells run back through the crest and the tail plume
    q.x += u * u * min(aPivot.w * 1.4, 0.9) * sin(uHT * 2.3 - aCoord.x * 0.23 - u * 2.2);
    if (aCoord.w > 12.5) {                      // the pearl's own fire wheels slowly round it
      float a1 = uFT * 0.75, c = cos(a1), s = sin(a1);
      mat2 turn = mat2(c, s, -s, c);
      vec2 axis = vec2(${PEARL_C[0].toFixed(4)}, ${PEARL_C[1].toFixed(4)});
      q.xy = axis + turn * (q.xy - axis);
      root.xy = axis + turn * (root.xy - axis);
    }
  } else if (m == 10) {                         // locks of the mane: travelling waves, dragged by the head's turns
    float u = aCoord.x, a = aPivot.w * u * u * (1.4 - 0.35 * uWind);
    q.x += a * (sin(u * 5.0 - uHT * 4.8 + aCoord.z) + 0.35 * sin(u * 10.0 - uHT * 8.2 + aCoord.z * 2.1));
    q.y += a * cos(u * 4.2 - uHT * 4.2 + aCoord.z);
    q.x += u * u * 0.8 * sin(uHT * 2.1 - q.z * 0.35 - u * 2.6);
    q.y += u * u * 1.1 * sin(uHT * 1.7 - q.z * 0.28 - u * 3.1 + 1.3);
    q.z += u * u * uWind * 0.8;
    q += trail(q, (1.0 - smoothstep(2.0, 18.0, q.z)) * u * u * 1.8);
  }
  // paws roll at the wrist and the talons clench and spread
  if (m != 11 && aInfo.w > 0.99 && dot(aRoot, aRoot) > 0.0) {
    vec3 r = q - aRoot;
    float a = 0.3 * sin(uGait + aPhase - 2.1), c = cos(a), s = sin(a);
    r.yz = vec2(r.y * c + r.z * s, r.z * c - r.y * s);
    n.yz = vec2(n.y * c + n.z * s, n.z * c - n.y * s);
    float grip = sin(uGait * 1.35 + aPhase * 2.3), far = smoothstep(0.8, 4.0, length(r.xz));
    r.y -= grip * 0.55 * far * far;
    r.xz *= 1.0 - 0.13 * grip * far;
    q = aRoot + r;
  }
  float jaw = uJaw * aInfo.y, pitch = -uPitch * aInfo.z;
  if (aInfo.y > 0.0) { q = hinge(q, ${JAW_D.toFixed(2)}, ${JAW_Y.toFixed(2)}, jaw); n = hingeN(n, jaw); }
  if (aInfo.z > 0.0) { q = hinge(q, ${NECK_D.toFixed(2)}, 0.0, pitch); n = hingeN(n, pitch); }
  if (aInfo.w > 0.0) {
    if (m == 11) {                              // flames follow their root, still streaming back, shorter when the limb folds
      float tk = aPivot.y < 35.0 ? uTuck.x : uTuck.y;
      q = legAnim(root, aInfo.w, aPivot.xy, aPhase) + (q - root) * (aInfo.w < 0.99 ? 1.0 - 0.5 * tk : 1.0);
    }
    else {
      float tk = tuckOf(aInfo.w, aPivot.xy);
      n = normalize(vec3(n.x, (n.y + 0.8 * tk * n.z) / (1.0 - 0.7 * tk), n.z));
      q = legAnim(q, aInfo.w, aPivot.xy, aPhase);
    }
  }
  // the great chest fills and empties
  float chest = (q.z - 21.0) / 9.0;
  q.xy *= 1.0 + (1.0 - aInfo.w) * exp(-chest * chest) * (uBreath - 0.35) * 0.085;
  // a paw (and the pearl) far out from the spine rides a single frame, so the spine's bends cannot shear it
  float fd = aPivot.z > 0.5 ? mix(q.z, aPivot.z, smoothstep(0.65, 1.0, aInfo.w)) : q.z;
  vec3 P, R, U; spineAt(fd, P, R, U);
  vec3 T = cross(U, R);
  vW = P + R * q.x + U * q.y - T * (q.z - fd);
  vN = R * n.x + U * n.y - T * n.z;
  vCoord = aCoord;
  vMat = aInfo.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
}`;

// fire and silk cast no shadow
const depthFrag = a => `varying float vMat; void main() { int m = int(vMat + 0.5); if (${a.map(m => 'm == ' + m).join(' || ')}) discard; gl_FragColor = vec4(1.0); }`;

// ---- living fire and silk. Translucency is stochastic: over the sub-frames a fragment survives in proportion
// to its alpha and writes true depth, so veils layer in any order and the cloud composite respects them.
const VEIL_GLSL = /* glsl */`
uniform float uPhase;                              // stratified in 0..1 over the sub-frames of one frame
bool veiled(float alpha, float seed) {
  vec2 q = gl_FragCoord.xy + floor(vec2(hash11(seed), hash11(seed + 19.1)) * 251.0);   // each veil its own tile
  return fract(52.9829189 * fract(dot(q, vec2(0.06711056, 0.00583715))) + uPhase) >= alpha;   // gradient noise: fine grain
}
// heat 0 = the cooling ragged edge, 1 = the white-hot heart
vec3 fireRamp(float heat, vec3 cool, vec3 mid, vec3 hot) {
  return mix(mix(cool, mid, smoothstep(0.08, 0.52, heat)), hot, smoothstep(0.56, 1.0, heat));
}
`;

// a lock of silken fire on a tube: s root to tip, ph round it, id its own phase, kind 0 gold, 1 ember, 2 azure
const SILK_GLSL = /* glsl */`
vec4 silkLock(float s, float ph, float id, float kind, vec3 N, vec3 V, float dist) {
  float facing = abs(dot(N, V));
  vec2 ring = vec2(cos(ph), sin(ph));
  float fine = 1.0 - smoothstep(0.10, 0.34, fwidth(ph));
  float flow = noise3(vec3(ring * 1.9 + id * 3.1, s * 3.2 - uT * 2.3));
  float bend = sin(s * 7.0 + id) * 1.8 + (flow - 0.5) * 3.0;
  float t1 = 0.5 + 0.5 * sin(ph * 11.0 + bend + s * 4.0);
  float t2 = 0.5 + 0.5 * sin(ph * 27.0 - bend * 1.6 - s * 7.0 + id * 5.0);
  float threads = mix(0.42, t1 * t1 * 0.75 + t2 * t2 * t2 * 0.5, fine);
  float lick = noise3(vec3(ring * 3.5 + id * 7.0, s * 7.0 - uT * 4.6));
  // the tip tears into separate threads
  float body = smoothstep(0.0, 0.28, flow * 0.55 + lick * 0.35 + threads * 0.45 - s * s * s * 1.05);
  float farK = smoothstep(60.0, 260.0, dist);
  float a = smoothstep(0.0, 0.75, facing) * body * mix(0.28, 1.0, threads) * (1.0 - 0.32 * s) * smoothstep(0.0, 0.05, s);
  a = mix(a, min(1.0, a * 2.0 + 0.1 * body), farK);
  vec3 hot = vec3(2.3, 1.25, 0.24), mid = vec3(1.10, 0.42, 0.018), tip = vec3(0.80, 0.085, 0.003);
  if (kind > 0.5) tip = vec3(0.70, 0.045, 0.003);
  if (kind > 1.5) tip = vec3(0.012, 0.42, 1.05);
  float turn = smoothstep(0.12, 0.62 + 0.2 * (flow - 0.5), s);
  if (kind > 1.5) { mid = mix(mid, vec3(0.05, 0.78, 1.25), smoothstep(0.22, 0.55, s)); }
  vec3 c = mix(mix(vec3(0.75, 0.36, 0.045), mid, smoothstep(0.0, 0.2, s)), tip, turn);
  float heart = pow(facing, 3.0) * (1.0 - smoothstep(0.1, 0.75, s)) * smoothstep(0.35, 0.85, flow * 0.6 + t1 * 0.4);
  c = mix(c, kind > 1.5 && s > 0.35 ? vec3(0.55, 1.9, 2.6) : hot, heart);
  c *= 0.42 + 0.9 * threads + 0.3 * flow;
  float glint = pow(0.5 + 0.5 * sin(s * 12.0 - uT * 7.0 + id * 3.0), 10.0);
  vec3 H = normalize(uSunDir + V);
  float sheen = pow(abs(dot(N, H)), 26.0) * mix(0.3, 1.0, t2);       // the satin line along each lock
  c *= 0.9 + glint * 0.9 + uRoar * 0.35;
  c += (c * 0.9 + 0.012) * uSunColor * (sheen * 0.26 + pow(max(dot(-V, uSunDir), 0.0), 4.0) * 0.22);
  c *= mix(0.78, 1.0, smoothstep(10.0, 70.0, dist)) * (1.0 + 0.55 * farK);
  return vec4(c, a);
}
`;

const SKIN_FRAG = /* glsl */`
${COMMON_GLSL}
uniform float uT, uJaw, uRoar, uFT, uSurge;
varying vec3 vW, vN;
varying vec4 vCoord;
varying float vMat;
${VEIL_GLSL}
${SILK_GLSL}

// A tongue of celestial fire on one blade: u root to tip, w leading to trailing edge. Soft-edged and
// translucent, made of streaming filaments, hot at the heart, cooling and tearing into threads at the tip.
vec4 flameFin(float d, float u, float w, float code, float dist) {
  float wispy = step(5.0, code), hue = code - 10.0 * wispy;
  float warp = noise2(vec2(w * 2.2 + d * 0.7, u * 3.4 - uT * 2.7)) - 0.5;
  float x = w + warp * (0.12 + 0.42 * u);
  float lick = noise2(vec2(x * 3.3 + d * 1.9, u * 3.0 - uT * 3.4));
  float fine = 1.0 - smoothstep(0.018, 0.07, fwidth(w));
  float broad = noise2(vec2(x * 8.0 + d * 5.3, u * 1.6 - uT * 1.9));
  float hair = noise2(vec2(x * 27.0 + d * 11.0, u * 2.6 - uT * 3.1));
  float strand = smoothstep(0.30, 0.78, mix(broad, broad * 0.5 + hair * 0.5, fine));
  float edge = smoothstep(0.0, 0.22, w + warp * 0.12) * (1.0 - smoothstep(0.55, 1.0, x + (lick - 0.5) * 0.7 * u));
  float er = lick * 0.62 + strand * 0.55 - pow(u, 1.7) * 1.02 + 0.14 - 0.12 * wispy * u;
  float body = smoothstep(0.0, 0.34, er);
  float farK = smoothstep(60.0, 260.0, dist);
  float tailK = step(1.5, hue) * (1.0 - step(2.5, hue));
  float a = edge * body * mix(mix(mix(0.40, 0.14, wispy), 0.45, tailK), 0.94, strand) * (1.0 - 0.30 * u);
  a = mix(a, min(1.0, a * 1.7 + 0.12 * edge * body), farK);
  a *= mix(1.0, smoothstep(0.03, 0.46, u + (lick - 0.5) * 0.3), tailK);
  float heat = clamp(1.18 - u * 1.12 - abs(x - 0.38) * 1.15 + (strand - 0.55) * 0.55 + (lick - 0.5) * 0.45, 0.0, 1.0);
  // gold dorsal flames burn azure at the root, as the hottest part of a flame does
  vec3 cool = vec3(0.60, 0.045, 0.004), mid = vec3(1.30, 0.43, 0.022), hot = vec3(2.5, 1.65, 0.55);
  vec3 root = vec3(0.025, 0.50, 0.85);
  float rootK = 1.0 - smoothstep(0.06, 0.34, u + (lick - 0.5) * 0.25);
  if (hue > 0.5) { cool = vec3(0.006, 0.09, 0.52); mid = vec3(0.020, 0.62, 1.20); hot = vec3(1.25, 2.3, 2.7); root = vec3(1.35, 0.62, 0.06); }
  if (hue > 1.5) { cool = vec3(0.66, 0.055, 0.004); mid = vec3(1.55, 0.52, 0.026); hot = vec3(2.8, 1.9, 0.62); root = vec3(0.03, 0.70, 1.10); rootK *= 0.55; }
  if (hue > 2.5) { cool = vec3(0.60, 0.030, 0.003); mid = vec3(1.45, 0.34, 0.012); hot = vec3(2.7, 1.45, 0.34); rootK = 0.0; }
  vec3 c = fireRamp(heat, cool, mid, hot);
  c = mix(c, root * (0.7 + 0.8 * strand), rootK * (hue > 1.5 ? 0.75 : 0.85));
  float wave = pow(0.5 + 0.5 * sin(d * 0.21 - uT * 5.2 - u * 2.0), 6.0);
  c *= (0.55 + 0.75 * strand + 0.25 * lick) * (0.88 + 0.42 * wave + uRoar * 0.4);
  return vec4(c, a);
}

// overlapping shingle pattern: x = radius inside the winning scale (1 = its edge), y = 0 root .. 1 tip, z = id
vec3 scaleAt(vec2 ab, float K) {
  float j = floor(ab.y), f = ab.y - j;
  float row = j - 1.0, db = (f + 1.0) / 1.5;
  float off = 0.5 * mod(row, 2.0), ci = floor(ab.x - off) + 0.5 + off;
  float r = length(vec2((ab.x - ci) / 0.62, db));
  if (r > 1.0) {
    row = j; db = f / 1.5;
    off = 0.5 * mod(row, 2.0); ci = floor(ab.x - off) + 0.5 + off;
    r = length(vec2((ab.x - ci) / 0.62, db));
  }
  return vec3(r, db, hash12(vec2(mod(ci, K), row)));
}

void main() {
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(vN);
  int m = int(vMat + 0.5);
  float dist = length(cameraPosition - vW);
  float d = vCoord.w;
  vec3 alb = vec3(0.1), emis = vec3(0.0), rimTint = vec3(0.10, 0.70, 1.0);
  float metal = 0.5, rough = 0.35, ao = 1.0, rimAmt = 1.0, thin = 0.0;
  float wave = pow(0.5 + 0.5 * sin(d * 0.21 - uT * 5.2), 6.0);        // light running down the body
  float pulse = 0.55 + 0.9 * wave + uRoar * 0.5;

  if (m == 0 || m == 1) {
    float th = vCoord.z, top = (m == 0) ? sin(th) : sin(th) * 0.8;
    vec3 sc = scaleAt(vCoord.xy, m == 0 ? ${KS.toFixed(1)} : 30.0);
    float r = sc.x, db = sc.y, id = sc.z;
    float fw = fwidth(vCoord.x) + fwidth(vCoord.y);
    float far = smoothstep(0.45, 1.3, fw);
    vec3 deep = vec3(0.002, 0.055, 0.14), turq = vec3(0.004, 0.27, 0.36), gold = vec3(0.90, 0.48, 0.055);
    vec3 base = mix(turq, deep, smoothstep(0.30, 0.93, top));
    base = mix(base, vec3(0.62, 0.40, 0.07), smoothstep(0.02, -0.42, top));
    base *= 0.72 + 0.55 * id;
    float edge = smoothstep(0.70, 0.90, r) * smoothstep(0.15, 0.50, db);
    edge = mix(edge, 0.22, far);
    alb = mix(base, gold, edge * 0.8);
    metal = 0.82; rough = mix(0.36, 0.20, edge);
    float seam = smoothstep(0.90, 0.995, r) * smoothstep(0.22, 0.55, db);
    seam = mix(seam, 0.09, far);
    vec3 glow = mix(vec3(0.03, 0.85, 1.0), vec3(1.0, 0.52, 0.06), smoothstep(0.08, -0.42, top));
    emis = glow * seam * pulse * 1.9;
    emis += glow * smoothstep(0.55, 0.0, r) * step(0.86, id) * 0.55 * pulse * (1.0 - far);     // a few lit scales
    ao = mix(0.5 + 0.5 * smoothstep(0.02, 0.55, db), 0.85, far);
    // dorsal stripe of gold along the spine
    float stripe = smoothstep(0.965, 0.995, top);
    alb = mix(alb, gold, stripe); emis += vec3(1.0, 0.55, 0.06) * stripe * 0.22 * pulse;
    // belly plates
    float belly = smoothstep(-0.44, -0.66, top) * (m == 0 ? 1.0 : 0.0);
    if (belly > 0.0) {
      float p = fract(vCoord.y * 0.8);
      float groove = smoothstep(0.86, 0.98, p) + smoothstep(0.12, 0.0, p);
      alb = mix(alb, vec3(0.95, 0.58, 0.15) * (0.72 + 0.4 * p), belly);
      metal = mix(metal, 0.65, belly); rough = mix(rough, 0.32, belly);
      emis = mix(emis, vec3(1.0, 0.40, 0.04) * groove * 1.8 * pulse, belly);
      ao = mix(ao, 0.65 + 0.35 * p, belly);
    }
    rimTint = mix(rimTint, vec3(1.0, 0.62, 0.16), smoothstep(0.1, -0.5, top));
    if (m == 1) {
      float nose = smoothstep(-5.2, -6.2, d);
      alb = mix(alb, vec3(0.80, 0.42, 0.05), nose); emis *= 1.0 - nose; ao = mix(ao, 1.0, nose); rough = mix(rough, 0.3, nose);
    }
  } else if (m == 2) {                                     // gilded horn, antler, claw
    alb = vec3(0.95, 0.63, 0.19) * (0.84 + 0.16 * sin(vCoord.x * 26.0));
    metal = 0.9; rough = 0.26;
    emis = vec3(1.0, 0.55, 0.10) * (0.07 + 1.9 * vCoord.y * vCoord.y * (0.7 + uRoar));
    rimTint = vec3(1.0, 0.72, 0.28);
  } else if (m == 3) {                                     // ivory
    alb = vec3(0.82, 0.74, 0.55); metal = 0.0; rough = 0.25; emis = alb * 0.12; rimTint = vec3(1.0, 0.8, 0.5);
  } else if (m == 4) {                                     // eye
    float u = vCoord.x, v = vCoord.y, w = vCoord.z;
    float ang = acos(clamp(w, -1.0, 1.0));
    float iris = smoothstep(1.02, 0.86, ang);
    float slit = smoothstep(0.13, 0.07, abs(u)) * smoothstep(0.68, 0.45, abs(v));
    vec3 ic = mix(vec3(7.5, 5.2, 1.1), vec3(5.0, 1.5, 0.10), smoothstep(0.15, 0.85, ang));
    ic *= 0.8 + 0.35 * noise2(vec2(atan(v, u) * 7.0, ang * 3.0));
    emis = ic * iris * (1.0 - slit * 0.97) * (1.0 + uRoar * 0.6);
    emis += vec3(8.0) * smoothstep(0.13, 0.08, length(vec2(u - 0.25, v - 0.28))) * step(0.0, w);
    alb = vec3(0.03, 0.01, 0.0); metal = 0.0; rough = 0.08; rimAmt = 0.3;
  } else if (m == 5) {                                     // mouth and tongue
    alb = vec3(0.28, 0.018, 0.012); metal = 0.0; rough = 0.35;
    emis = vec3(1.0, 0.16, 0.02) * (0.12 + uRoar * 2.2) * smoothstep(-5.0, 0.8, d) + vec3(0.35, 0.02, 0.01) * 0.25;
    rimAmt = 0.25;
  } else if (m == 8) {                                     // layered belly plates
    float a = vCoord.y, x = vCoord.z, id = vCoord.w; d = vCoord.x;
    float lip = smoothstep(1.01, 1.12, a);
    float warp = noise2(vec2(x * 3.0 + id * 13.0, a * 4.0));
    float fine = 1.0 - smoothstep(0.02, 0.09, fwidth(x) + fwidth(a) * 0.3);
    alb = mix(vec3(0.93, 0.58, 0.13), vec3(0.55, 0.22, 0.025), smoothstep(0.3, 1.0, abs(x))) * (0.78 + 0.34 * id);
    alb = mix(alb, vec3(1.0, 0.80, 0.40), smoothstep(0.7, 0.97, a) * (1.0 - lip) * 0.55);
    alb *= 1.0 + (0.11 * sin(x * 31.0 + warp * 3.0 + id * 20.0) + 0.18 * (warp - 0.5)) * fine;
    metal = 0.78; rough = 0.25 + 0.14 * warp;
    ao = mix(0.28, 1.0, smoothstep(0.02, 0.45, a));
    float groove = 1.0 - smoothstep(0.03, 0.24, a);
    float w8 = pow(0.5 + 0.5 * sin(d * 0.21 - uT * 5.2), 6.0);
    emis = vec3(1.0, 0.36, 0.015) * (groove * 0.55 + lip * 2.1 + 0.05) * (0.55 + 0.9 * w8 + uRoar * 0.5);
    rimTint = vec3(1.0, 0.66, 0.2);
  } else if (m == 9) {                                     // the flaming pearl: a vortex of fire inside nacre
    vec3 Nf = dot(N, V) < 0.0 ? -N : N;
    float nv0 = max(dot(Nf, V), 0.0);
    // three shells at different depths slide over one another as the view moves: a volume, not a painted ball
    float fire = 0.0, veins = 0.0, hotv = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec3 p = Nf - V * (0.12 + 0.42 * fi) * (0.5 + nv0);
      float ang = uT * (1.7 + 0.5 * fi) + length(p) * 3.4 + p.y * 1.8;
      float ca = cos(ang), sa = sin(ang);
      p.xz = vec2(ca * p.x - sa * p.z, sa * p.x + ca * p.z);
      float f1 = noise3(p * 2.2 + vec3(fi * 7.0, -uT * 1.5, 0.0));
      float f2 = noise3(p * (4.6 + fi) + f1 * 2.6 + vec3(0.0, -uT * 2.2, uT * 0.8));
      float vk = pow(1.0 - abs(f2 * 2.0 - 1.0), 7.0);
      float wt = 1.0 - 0.24 * fi;
      fire += smoothstep(0.36, 0.78, f1) * wt * 0.45;
      veins += vk * wt * (0.35 + f1);
      hotv += smoothstep(0.60, 0.85, f2) * wt;
    }
    vec3 c = mix(vec3(0.11, 0.010, 0.006), vec3(0.78, 0.17, 0.006), clamp(fire, 0.0, 1.0));
    c += vec3(1.75, 0.55, 0.022) * veins * 0.70;
    c += vec3(2.2, 1.5, 0.55) * hotv * hotv * 0.20 * nv0;
    c += vec3(4.2, 2.6, 0.85) * pow(nv0, 16.0) * (0.45 + 0.55 * noise3(Nf * 5.0 + vec3(0.0, -uT * 4.0, 0.0)));  // the compact heart
    // nacre: a thin iridescent skin, azure at the limb with a breath of rose and jade inside it
    float rimk = 1.0 - nv0;
    vec3 irid = 0.5 + 0.5 * cos(6.2832 * (rimk * 1.25 + vec3(0.55, 0.25, 0.05)) + uT * 0.9);
    c = mix(c, c * 0.45, rimk * rimk);
    c += irid * vec3(0.45, 0.7, 1.0) * rimk * rimk * 0.45 + vec3(0.05, 0.75, 1.8) * pow(rimk, 3.5) * 1.15;
    vec3 R = reflect(-V, Nf);
    c += vec3(3.0) * pow(max(dot(R, uSunDir), 0.0), 90.0);
    vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    c += vec3(2.6, 2.7, 3.0) * pow(max(dot(Nf, normalize(V + camU * 0.62 - camR * 0.55)), 0.0), 220.0);   // glassy catch-light
    c *= mix(1.0, 1.9, smoothstep(60.0, 300.0, dist));
    c *= 0.92 + 0.16 * sin(uT * 7.0) * sin(uT * 4.3) + uRoar * 0.3;
    gl_FragColor = vec4(applyAtmosphere(c, vW), 1.0);
    return;
  } else if (m == 10) {                                    // locks of the mane
    vec4 f = silkLock(vCoord.x, vCoord.y, vCoord.z, vCoord.w, N, V, dist);
    if (veiled(f.a, vCoord.z * 5.0 + (gl_FrontFacing ? 0.0 : 3.3))) discard;
    gl_FragColor = vec4(applyAtmosphere(f.rgb, vW), 1.0);
    return;
  } else if (m == 11) {                                    // flame fins
    vec4 f = flameFin(vCoord.x, vCoord.y, vCoord.z, vCoord.w, dist);
    if (veiled(f.a, floor(vCoord.x) * 0.61 + vCoord.w)) discard;
    vec3 c = f.rgb * (1.0 + uSunColor * pow(max(dot(-V, uSunDir), 0.0), 4.0) * 0.18);
    c *= mix(0.74, 1.0, smoothstep(10.0, 70.0, dist)) * (1.0 + 0.55 * smoothstep(55.0, 280.0, dist));
    c *= 1.0 + 0.55 * exp(-pow((vCoord.x - uSurge) / 7.0, 2.0));
    gl_FragColor = vec4(applyAtmosphere(c, vW), 1.0);
    return;
  }

  if (m >= 6 && dot(N, V) < 0.0) N = -N;
  float nv = max(dot(N, V), 0.001);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 sunC = uSunColor * 0.80;
  vec3 amb = mix(vec3(0.17, 0.10, 0.085), vec3(0.24, 0.33, 0.66), N.y * 0.5 + 0.5);
  vec3 F0 = mix(vec3(0.04), alb, metal);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - nv, 5.0);
  vec3 H = normalize(uSunDir + V);
  float e = exp2(10.0 * (1.0 - rough) + 1.0);
  vec3 spec = F * sunC * pow(max(dot(N, H), 0.0), e) * (e + 8.0) / 30.0 * smoothstep(0.0, 0.1, ndl);
  vec3 env = mix(skyColor(reflect(-V, N)), amb * 1.4, rough);
  vec3 col = alb * (1.0 - metal) * (sunC * ndl + amb * 1.25) + alb * metal * (amb * 0.75 + sunC * ndl * 0.28);
  col += spec * 0.8 + F * env * 0.5;
  col *= ao;
  if (m == 0 || m == 1 || m == 8) {
    // a pulse of its own light travels from the nape to the tail, and the scales catch the sun in slow rolling bands
    float surge = exp(-pow((d - uSurge) / 7.0, 2.0));
    emis *= 1.0 + 4.0 * surge;
    emis += mix(vec3(0.03, 0.46, 0.60), vec3(0.62, 0.33, 0.04), smoothstep(0.15, -0.4, N.y)) * surge * (0.18 + 0.6 * pow(1.0 - nv, 1.2));
    float band = pow(0.5 + 0.5 * sin(d * 0.115 - uFT * 1.7 + (m == 8 ? 0.0 : sin(vCoord.z) * 1.6)), 22.0);
    col += F * (uSunColor * 0.30 + vec3(0.10, 0.22, 0.30)) * band * ao * (0.35 + 0.65 * pow(1.0 - nv, 1.5));
  }
  // rim: the glow that keeps the silhouette readable against the sunset
  float rim = pow(1.0 - nv, 3.0);
  float back = pow(max(dot(-V, uSunDir), 0.0), 3.0);
  col += (rimTint * 0.42 + uSunColor * back * 0.6) * rim * rimAmt;
  col += thin * alb * uSunColor * back * 1.3;
  // far off, the dragon's own light and a bright edge keep it a glowing serpent against the sky;
  // close to the lens its fires are banked so that their structure shows
  float farG = smoothstep(55.0, 280.0, dist);
  if (m >= 8) { float nearK = mix(0.42, 1.0, smoothstep(10.0, 70.0, dist)); emis *= nearK; thin *= nearK; }
  col += emis * (1.0 + 1.7 * farG) + rimTint * (farG * (0.35 * pow(1.0 - nv, 1.5) + 0.02));
  col = applyAtmosphere(col, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

// the luminous body of the fire: soft additive light on the same blades and locks as the filaments, so that
// they read as flames with a hot heart and not as threads. lockMat: the material that is a lock in this mesh.
const flameGlowFrag = lockMat => /* glsl */`
${COMMON_GLSL}
uniform float uT, uRoar;
varying vec3 vW, vN;
varying vec4 vCoord;
varying float vMat;
void main() {
  int m = int(vMat + 0.5);
  float dist = length(cameraPosition - vW);
  vec3 col;
  if (m == ${lockMat}) {                              // a hot core down the middle of each lock
    float u = vCoord.x, id = vCoord.z, kind = vCoord.w;
    float facing = abs(dot(normalize(vN), normalize(cameraPosition - vW)));
    float lick = noise2(vec2(u * 6.0 - uT * 4.2 + id * 7.0, vCoord.y * 0.8 + id));
    float a = facing * facing * facing * pow(max(1.0 - u, 0.0), 1.3) * smoothstep(0.0, 0.07, u) * smoothstep(0.15, 0.75, lick + (1.0 - u) * 0.3);
    vec3 c = mix(vec3(1.45, 0.72, 0.13), vec3(0.95, 0.20, 0.008), smoothstep(0.1, 0.6, u));
    if (kind > 1.5) c = mix(c, vec3(0.04, 0.62, 1.45), smoothstep(0.15, 0.45, u));
    col = c * a * 0.42;
  } else {                                            // a tongue of flame
    float d = vCoord.x, u = vCoord.y, w = vCoord.z;
    float wispy = step(5.0, vCoord.w), hue = vCoord.w - 10.0 * wispy;
    float warp = noise2(vec2(w * 2.2 + d * 0.7, u * 3.4 - uT * 2.7)) - 0.5;
    float x = w + warp * (0.12 + 0.42 * u);
    float lick = noise2(vec2(x * 2.6 + d * 1.9, u * 3.6 - uT * 3.8));
    float across = max(0.0, 1.0 - abs(x - 0.40) * 2.1);
    across *= across * smoothstep(0.0, 0.12, w) * (1.0 - smoothstep(0.75, 1.0, w));
    float tongue = smoothstep(0.0, 0.45, lick * 0.9 + 0.42 - u * 1.05);
    float a = across * tongue * smoothstep(0.0, hue > 1.5 && hue < 2.5 ? 0.36 : 0.10, u);
    float heart = a * (1.0 - smoothstep(0.1, 0.6, u));
    vec3 outer = vec3(1.0, 0.21, 0.006), inner = vec3(2.1, 1.15, 0.24);
    float k = 0.55;
    if (hue > 0.5) { outer = vec3(0.004, 0.24, 0.90); inner = vec3(0.45, 1.55, 2.1); k = 0.40; }
    if (hue > 1.5) { outer = vec3(1.0, 0.20, 0.004); inner = vec3(2.2, 1.20, 0.24); k = 0.46; }          // the tail is a torch
    if (hue > 2.5) { outer = vec3(1.2, 0.30, 0.008); inner = vec3(2.6, 1.45, 0.35); k = 0.55; }          // round the pearl
    col = mix(outer, inner, heart) * a * k;
    if (hue < 0.5) col += vec3(0.02, 0.42, 0.85) * across * (1.0 - smoothstep(0.08, 0.34, u + warp * 0.2)) * smoothstep(0.0, 0.06, u) * 0.55;   // azure base
  }
  col *= mix(0.55, 1.0, smoothstep(9.0, 60.0, dist)) * (1.0 + 0.5 * smoothstep(60.0, 280.0, dist)) * (1.0 + 0.5 * uRoar);
  col *= 1.0 - hazeAmount(cameraPosition, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

// the triangles of a mesh whose material is one of mats, sharing its vertices
function onlyMaterials(g, mats) {
  const info = g.getAttribute('aInfo'), ix = g.index.array, out = [];
  for (let i = 0; i < ix.length; i += 3) if (mats.includes(Math.round(info.getX(ix[i])))) out.push(ix[i], ix[i + 1], ix[i + 2]);
  const r = new THREE.BufferGeometry();
  for (const name in g.attributes) r.setAttribute(name, g.attributes[name]);
  r.setIndex(new THREE.Uint32BufferAttribute(out, 1));
  return r;
}

// ------------------------------------------------------------------------------------------ head shaders
const glf = x => x.toFixed(5);
const gl3 = v => `vec3(${v.map(glf).join(', ')})`;
const eyeGLSL = (() => {
  const a = eyeFrame(1), b = eyeFrame(-1);
  return `
const float EYE_R = ${glf(EYE_R)};
uniform vec2 uLidAdj;                                  // the lids follow the gaze, widen with interest, squint in anger
void eyeBasis(float side, out vec3 C, out vec3 E1, out vec3 E2, out vec3 L) {
  if (side > 0.0) { C = ${gl3(a.c)}; E1 = ${gl3(a.e1)}; E2 = ${gl3(a.e2)}; L = ${gl3(a.l)}; }
  else { C = ${gl3(b.c)}; E1 = ${gl3(b.e1)}; E2 = ${gl3(b.e2)}; L = ${gl3(b.l)}; }
}
// elevation of a lid margin at azimuth az (positive toward the snout): an almond with a raised outer corner
float lidMargin(float az, float upper, float open) {
  float f = pow(max(0.0, 1.0 - az * az / 1.2544), 0.72);
  float tilt = -0.17 * az;
  float op = upper > 0.5 ? tilt + (0.55 * (1.0 - 0.28 * smoothstep(-0.2, 0.9, az)) + uLidAdj.x) * f : tilt - (0.47 - uLidAdj.y) * f;
  float cl = upper > 0.5 ? tilt - 0.20 * f : tilt - 0.17 * f;
  return mix(cl, op, open);
}`;
})();

const HEAD_VERT = /* glsl */`
${SPINE_GLSL}
${eyeGLSL}
uniform float uLid, uRoar, uFT, uSnarl, uFlare, uBreath;
uniform vec2 uBrow, uEar;                              // brow: raised, drawn down; ears: right, left
attribute vec4 aInfo, aCoord, aRest, aAux;
attribute vec3 aFace;                                  // how much of: upper lip, lower lip, brow
attribute float aEar;
varying vec3 vW, vN, vRestN, vEyeV, vLens, vE1, vE2, vL;
varying vec4 vCoord, vRest;
varying float vMat, vTwist;

vec3 lidPoint(float az, vec3 prof, vec3 C, vec3 E1, vec3 E2, vec3 L, float upper) {
  float s = upper > 0.5 ? 1.0 : -1.0;
  float el = mix(lidMargin(az, upper, uLid) + s * prof.y, s * (upper > 0.5 ? 1.55 : 1.35), prof.z);
  // the corners of the eye draw in a little so that the two lids close into a crease
  float r = (prof.x - 0.035 * smoothstep(0.85, 1.25, abs(az)) * (1.0 - prof.z) + (upper > 0.5 ? 0.012 : 0.0)) * EYE_R;
  return C + (E1 * (cos(el) * sin(az)) + E2 * sin(el) + L * (cos(el) * cos(az))) * r;
}

// the face acting, in head units: brows, lips, nostrils, whisker pads, cheeks
vec3 faceMove(vec3 r, vec3 f) {
  float side = clamp(r.x * 3.0, -1.0, 1.0);
  float inner = 1.0 - smoothstep(0.55, 1.7, abs(r.x));
  vec3 d = vec3(0.0);
  // brows lift when it is curious and knot down over the eyes when it snarls
  d.y += f.z * (uBrow.x * (0.17 + 0.09 * inner) - uBrow.y * (0.04 + 0.25 * inner));
  d.x += f.z * side * (uBrow.y * (-0.06) + uBrow.x * 0.03);
  d.z -= f.z * uBrow.y * 0.1;
  // lips drawn back off the fangs
  float front = 1.0 - smoothstep(-5.0, -1.2, r.z);
  d.y += uSnarl * (f.x * (0.05 + 0.095 * front) - f.y * (0.04 + 0.06 * front));
  d.z += uSnarl * f.x * 0.12;
  for (int i = 0; i < 2; i++) {
    float s = i == 0 ? 1.0 : -1.0;
    // nostrils flare and draw
    vec3 rel = r - vec3(s * 0.55, 0.43, -6.45), e = rel / vec3(0.40, 0.38, 0.52);
    d += (rel * vec3(1.15, 0.9, 0.2) + vec3(s * 0.06, 0.07, 0.0)) * exp(-dot(e, e)) * uFlare * 1.15;
    // the whisker pads bunch up with it
    vec3 w = (r - vec3(s * 0.66, -0.05, -5.55)) / vec3(0.36, 0.34, 0.5);
    d += vec3(s * 0.12, 0.22, 0.05) * exp(-dot(w, w)) * uFlare;
  }
  // cheeks swell with the breath
  vec3 k = (vec3(abs(r.x), r.y, r.z) - vec3(1.35, -0.4, -0.35)) / vec3(0.7, 0.7, 1.2);
  d.x += side * exp(-dot(k, k)) * (uBreath - 0.35) * 0.075;
  return d;
}

void main() {
  vec3 q = position, n = normal;
  vec3 rest = aRest.xyz, move = vec3(0.0);
  int m = int(aInfo.x + 0.5);
  vec3 C, E1, E2, L;
  if (m == ${MAT.LID}) {
    float az = aCoord.x, side = aCoord.z, upper = aCoord.w;
    eyeBasis(side, C, E1, E2, L);
    vec3 p = lidPoint(az, aRest.xyz, C, E1, E2, L, upper);
    vec3 pa = lidPoint(az + 0.012, aRest.xyz, C, E1, E2, L, upper);
    vec3 pt = lidPoint(az, aRest.xyz + aAux.xyz, C, E1, E2, L, upper);
    n = normalize(cross(pa - p, pt - p) + vec3(1e-7));
    if (dot(n, p - C) < 0.0) n = -n;
    rest = p;
    q = vec3(p.x * ${glf(HS)}, p.y * ${glf(HS)}, ${glf(NECK_D)} + (p.z - ${glf(NECK_D)}) * ${glf(HS)});
    // the outer fold of the lid rides with the brow
    float bw = smoothstep(1.12, 1.45, p.y) * smoothstep(0.22, 0.6, abs(p.x));
    move = faceMove(p, vec3(0.0, 0.0, bw));
  } else {
    if (m != ${MAT.EYE}) move = faceMove(rest, aFace);
    if (m == ${MAT.TONGUE}) {                  // the tongue stirs behind the teeth
      float tip = smoothstep(0.25, 1.0, aCoord.x);
      move.x += tip * tip * 0.11 * sin(uFT * 1.35 + aCoord.x * 3.0);
      move.y += tip * (0.05 + 0.06 * sin(uFT * 2.2 - aCoord.x * 5.0) + uSnarl * 0.12);
    }
  }
  if (aEar != 0.0) {                           // ears: flick, pin back in anger, ripple in the wind
    float s = sign(aEar), w = abs(aEar);
    float a = (s > 0.0 ? uEar.x : uEar.y) * smoothstep(0.0, 0.45, w);
    float ox = (rest.x - s * 1.62) * s, dz = rest.z - 0.55, ca = cos(a), sa = sin(a);
    move.x += s * (ox * ca - dz * sa - ox);
    move.z += ox * sa + dz * ca - dz;
    move.x += s * w * w * 0.2 * sin(uHT * 8.0 - w * 4.0 + s) * (0.35 + uWind);
    move.y += w * w * 0.09 * sin(uHT * 6.3 - w * 3.0 + s * 2.0) - a * 0.3 * w;
  }
  rest += move;
  q += move * ${glf(HS)};
  if (m == ${MAT.WHISK}) {
    // whiskers and barbels: two travelling waves and a long lazy sway, trailing the head's turns
    float s = aCoord.x, env = pow(s, 1.25), amp = aCoord.z * env;
    float ph = s * aCoord.w * 0.66 - uHT * 4.3 + aCoord.y;
    float ph2 = s * aCoord.w * 1.4 - uHT * 7.3 + aCoord.y * 2.3;
    q.x += amp * (0.85 * sin(ph) + 0.2 * sin(ph2)) * (1.15 - 0.35 * uWind);
    q.y += amp * (0.8 * cos(ph * 0.83 + aCoord.y * 1.7) + 0.18 * cos(ph2 * 1.13)) * (1.15 - 0.35 * uWind);
    float big = env * s * min(1.0, aCoord.z * 2.0);
    q.x += big * 0.75 * sin(uHT * 1.5 - s * 3.2 + aCoord.y * 2.0) + sign(q.x) * uRoar * 1.6 * s * (1.0 - s);
    q.y += big * 0.65 * sin(uHT * 1.15 - s * 2.6 + aCoord.y * 3.0) + uRoar * 0.6 * s * (1.0 - s);
    q.z += s * s * uWind * 0.8;
    if (aCoord.z > 0.6) {                      // the long pair sweep wide of the mane in a slow, broad S
      q.x += sign(q.x) * (s * s * 3.4 + sin(s * 3.14159) * 1.1);
      q.y += s * (1.0 - 0.3 * s) * (0.8 + 1.7 * sin(uHT * 1.05 - s * 4.2 + aCoord.y * 2.4));
    }
    q += trail(q, pow(s, 1.35) * 1.5);
  } else if (m == ${MAT.LOCK}) {
    float s = aCoord.x, amp = 0.36 * s * s * (1.15 - 0.35 * uWind);
    float ph = s * 5.0 - uHT * 5.0 + aCoord.z;
    q.x += amp * (0.55 * sin(ph) + 0.25 * sin(s * 10.0 - uHT * 8.4 + aCoord.z * 2.0));
    q.y += amp * cos(ph * 0.8 + 1.3) + s * s * 0.28 * sin(uHT * 1.7 - s * 3.0 + aCoord.z);
    q.z += s * s * uWind * 0.35;
    q += trail(q, pow(s, 1.5) * 1.5);
  } else if (m == ${MAT.TONGUE}) {
    float tip = smoothstep(0.35, 1.0, aCoord.x);
    q.y += uRoar * tip * (0.75 * tip + 0.07 * sin(uT * 34.0 + aCoord.x * 12.0));
    q.z += uRoar * tip * tip * 0.35;
  }
  float jaw = uJaw * aInfo.y, pitch = -uPitch * aInfo.z;
  if (aInfo.y > 0.0) { q = hinge(q, ${JAW_D.toFixed(2)}, ${JAW_Y.toFixed(2)}, jaw); n = hingeN(n, jaw); }
  if (aInfo.z > 0.0) { q = hinge(q, ${NECK_D.toFixed(2)}, 0.0, pitch); n = hingeN(n, pitch); }
  vec3 P, R, U; spineAt(q.z, P, R, U);
  vec3 T = cross(U, R);
  vW = P + R * q.x + U * q.y;
  vN = R * n.x + U * n.y - T * n.z;
  // far off, the whiskers swell just enough to stay drawn as unbroken golden lines
  if (m == ${MAT.WHISK}) vW += normalize(vN) * max(0.0, length(cameraPosition - vW) - 12.0) * 0.0011 * (1.0 - 0.45 * aCoord.x);
  vCoord = aCoord;
  vRest = vec4(rest, m == ${MAT.LID} ? 1.0 : aRest.w);
  vRestN = m == ${MAT.LID} ? vec3(0.0, 0.0, -1.0) : normal;
  vEyeV = vLens = vE1 = vE2 = vL = vec3(0.0);
  if (m == ${MAT.EYE}) {                       // view direction in the eye's own frame, for the iris parallax
    vec3 wv = cameraPosition - vW;
    vec3 sv = hingeN(vec3(dot(wv, R), dot(wv, U), -dot(wv, T)), -pitch);
    eyeBasis(aCoord.w, C, E1, E2, L);
    vEyeV = vec3(dot(sv, E1), dot(sv, E2), dot(sv, L));
    // where the lens is from the middle of this eye (one direction for the whole globe: what it looks at)
    vec3 c = vec3(C.x * ${glf(HS)}, C.y * ${glf(HS)}, ${glf(NECK_D)} + (C.z - ${glf(NECK_D)}) * ${glf(HS)});
    c = hinge(c, ${NECK_D.toFixed(2)}, 0.0, pitch);
    vec3 cP, cR, cU; spineAt(c.z, cP, cR, cU);
    vec3 cT = cross(cU, cR), cv = cameraPosition - (cP + cR * c.x + cU * c.y);
    vec3 lv = hingeN(vec3(dot(cv, cR), dot(cv, cU), -dot(cv, cT)), -pitch);
    vLens = vec3(dot(lv, E1), dot(lv, E2), dot(lv, L));
    // the eye's axes in the world, for the light on the cornea
    vec3 a1 = hingeN(E1, pitch), a2 = hingeN(E2, pitch), a3 = hingeN(L, pitch);
    vE1 = R * a1.x + U * a1.y - T * a1.z;
    vE2 = R * a2.x + U * a2.y - T * a2.z;
    vL = R * a3.x + U * a3.y - T * a3.z;
  }
  vMat = aInfo.x;
  vTwist = aAux.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
}`;

const HEAD_FRAG = /* glsl */`
${COMMON_GLSL}
${eyeGLSL}
uniform float uT, uRoar, uLid, uLook, uPupil, uNict, uFT, uSurge;
uniform vec2 uGaze, uLead, uMicro;
varying vec3 vW, vN, vRestN, vEyeV, vLens, vE1, vE2, vL;
varying vec4 vCoord, vRest;
varying float vMat, vTwist;
${VEIL_GLSL}
${SILK_GLSL}

vec3 hash33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
// cellular pattern from the 8 nearest sites: x = nearest distance, y = border distance, z = cell id
vec3 cells(vec3 p) {
  p = mat3(0.80, 0.36, -0.48, -0.60, 0.48, -0.64, 0.0, 0.80, 0.60) * p;
  vec3 i = floor(p - 0.5);
  float f1 = 9.0, f2 = 9.0, id = 0.0;
  for (int k = 0; k < 8; k++) {
    vec3 o = vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
    vec3 h = hash33(i + o);
    float d = length(i + o + 0.5 + (h - 0.5) * 0.95 - p);
    if (d < f1) { f2 = f1; f1 = d; id = h.x; } else if (d < f2) f2 = d;
  }
  return vec3(f1, f2 - f1, id);
}
// relief from a height field (metres) using screen-space derivatives
vec3 bump(vec3 N, vec3 P, float h) {
  vec3 px = dFdx(P), py = dFdy(P);
  vec3 r1 = cross(py, N), r2 = cross(N, px);
  float det = dot(px, r1);
  vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * N - g * clamp(abs(det) / (length(g) + 1e-9) * 1.2, 0.0, 1.0));
}

const vec3 DEEP = vec3(0.004, 0.030, 0.085), TEAL = vec3(0.004, 0.125, 0.165), JADE = vec3(0.020, 0.235, 0.205);
const vec3 GOLD = vec3(0.80, 0.46, 0.085), BRONZE = vec3(0.21, 0.095, 0.022), IVORY = vec3(0.74, 0.64, 0.44);

void main() {
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(vN);
  vec3 Ng = N;
  int m = int(vMat + 0.5);
  float dist = length(cameraPosition - vW);
  vec3 p = vRest.xyz;
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float pxw = max(length(fwidth(p)), 1e-5);       // head units per pixel, to fade fine detail away

  vec3 alb = vec3(0.1), emis = vec3(0.0), rimTint = vec3(0.10, 0.55, 0.85);
  float metal = 0.25, rough = 0.4, ao = vRest.w, rimAmt = 1.0, wet = 0.0, throat = 0.0, sss = 0.0;
  float h = 0.0;                                  // relief height, metres
  float pulse = 0.5 + 0.9 * pow(0.5 + 0.5 * sin(-uT * 5.2), 6.0) + uRoar * 0.4;

  if (m == ${MAT.SKIN}) {
    float mouth = vCoord.x, lip = vCoord.y, gilt = vCoord.z, isJaw = max(vCoord.w, 0.0), nostril = max(-vCoord.w, 0.0);
    ao *= 1.0 - 0.8 * nostril;
    float fine = 1.0 - smoothstep(0.012, 0.04, pxw);
    vec3 wp = p * mix(14.0, 10.0, smoothstep(-5.0, -5.8, p.z)) + noise3(p * 5.0) * 0.8;
    vec3 c = fine > 0.0 ? cells(wp) : vec3(0.5, 0.3, 0.5);
    float pore = noise3(p * 55.0), mott = noise3(p * 2.1), mott2 = noise3(p * 6.5);
    float seam = (1.0 - smoothstep(0.0, 0.22, c.y)) * fine;
    float up = smoothstep(-0.2, 1.7, p.y + 0.5 * (mott - 0.5));
    alb = mix(TEAL, DEEP, up);
    alb = mix(alb, JADE, smoothstep(0.55, 0.85, mott2) * 0.55);
    alb *= 0.65 + 0.7 * c.z;
    alb = mix(alb, BRONZE * 0.8, seam * 0.55);
    alb = mix(alb, vec3(0.42, 0.25, 0.07) * (0.7 + 0.6 * c.z), smoothstep(-1.25, -1.75, p.y) * isJaw);
    metal = 0.35; rough = 0.34 + 0.18 * mott2;
    ao *= 1.0 - 0.35 * seam * (1.0 - 0.6 * smoothstep(0.2, 0.7, gilt));
    h = (smoothstep(0.0, 0.35, c.y) * 0.019 - c.x * 0.007) * fine + (mott2 - 0.5) * 0.018 + (pore - 0.5) * 0.004 * fine;
    // aged gilding on the bony ridges
    float g = smoothstep(0.12, 0.75, gilt + (noise3(p * 9.0) - 0.5) * 0.7);
    vec3 gc = mix(BRONZE, GOLD, smoothstep(0.3, 0.8, noise3(p * 3.7 + 5.0)));
    gc = mix(gc, vec3(0.02, 0.12, 0.10), smoothstep(0.55, 0.9, noise3(p * 12.0)) * 0.5);   // patina
    alb = mix(alb, gc * (0.8 + 0.4 * c.z), g);
    metal = mix(metal, 0.8, g); rough = mix(rough, 0.30 + 0.2 * mott2, g);
    h += g * (noise3(p * 24.0) - 0.5) * 0.006;
    // dark kohl around the eyes so that the irises burn out of it
    float ed = length(vec3(abs(p.x), p.yz) - ${gl3(EYE.c)});
    float kohl = 1.0 - smoothstep(0.52, 1.0, ed);
    alb = mix(alb, vec3(0.002, 0.010, 0.026), kohl * 0.78);
    // lips: dark, glossy, creased
    float crease = abs(sin(p.z * 46.0 + noise3(p * 8.0) * 5.0));
    float red = isJaw > 0.5 ? smoothstep(-0.2, 0.6, vRestN.y) : smoothstep(0.35, -0.45, vRestN.y);   // crimson only on the inner edge
    vec3 lipDark = mix(vec3(0.006, 0.020, 0.032), BRONZE * 0.55, smoothstep(0.35, 0.75, noise3(p * 6.0))) * (0.7 + 0.7 * c.z);
    alb = mix(alb, mix(lipDark, mix(vec3(0.055, 0.005, 0.012), vec3(0.17, 0.030, 0.024), noise3(p * 4.0)), red), lip);
    h = mix(h, h * 0.6 + (mott2 - 0.5) * 0.006, lip);
    rough = mix(rough, 0.24, lip); metal = mix(metal, 0.15, lip); wet = lip * red * 0.5; h += lip * crease * 0.004;
    // inside the mouth
    if (mouth > 0.01) {
      float vein = pow(1.0 - abs(noise3(p * vec3(7.0, 7.0, 3.0)) * 2.0 - 1.0), 8.0);
      vec3 mc = mix(vec3(0.075, 0.004, 0.010), vec3(0.23, 0.032, 0.030), mott2);
      mc = mix(mc, vec3(0.09, 0.0, 0.02), vein * 0.6);
      mc *= 1.0 - 0.7 * smoothstep(-4.5, -0.6, p.z);
      alb = mix(alb, mc, mouth);
      metal = mix(metal, 0.0, mouth); rough = mix(rough, 0.26, mouth); wet = max(wet, mouth * 0.8);
      float rug = sin((p.z - abs(p.x) * 0.9) * 17.0 + noise3(p * 5.0) * 2.5);       // chevron ridges on the palate
      float raphe = exp(-p.x * p.x * 90.0);
      alb *= 1.0 + mouth * (0.28 * rug - 0.35 * raphe);
      h = mix(h, (mott2 - 0.5) * 0.024 + rug * 0.010 - raphe * 0.012 + (noise3(p * 23.0) - 0.5) * 0.006, mouth);
      rimAmt *= 1.0 - mouth;
      throat = mouth; sss = mouth * 0.4;
    }
    emis = vec3(0.03, 0.8, 1.0) * seam * (1.0 - g) * (1.0 - lip) * (1.0 - mouth) * (1.0 - kohl) * step(0.80, c.z) * 0.35 * pulse;
  } else if (m == ${MAT.SCALE}) {
    float u = vCoord.x, v = vCoord.y, id = vCoord.z, gilt = vCoord.w;
    float fine = 1.0 - smoothstep(0.010, 0.035, pxw);
    float edge = smoothstep(0.62, 0.92, max(abs(u) * (0.8 + 0.3 * smoothstep(0.2, 0.9, v)), (v - 0.52) * 2.15));
    float mott = noise3(p * 2.1);
    float up = smoothstep(-0.2, 1.8, p.y + 0.5 * (mott - 0.5));
    alb = mix(TEAL, DEEP, up) * (0.55 + 1.0 * id);
    alb = mix(alb, JADE, step(0.72, fract(id * 7.3)) * 0.65);
    alb *= 0.6 + 0.55 * smoothstep(0.05, 0.75, v);
    float warp = noise2(vec2(u * 3.0 + id * 17.0, v * 4.0));
    float striae = sin(u * 11.0 + id * 40.0 + warp * 4.0) * smoothstep(0.9, 0.15, v) * fine;
    float ring = noise2(vec2(length(vec2(u * 0.55, v - 0.1)) * 16.0 + warp, id * 30.0)) - 0.5;
    ring *= fine;
    alb *= 1.0 + 0.09 * striae + 0.28 * ring;
    alb = mix(alb, mix(BRONZE, GOLD, smoothstep(0.35, 0.95, v) * (0.5 + 0.5 * fract(id * 3.1))), edge);
    alb = mix(alb, vec3(0.62, 0.37, 0.07) * (0.55 + 0.6 * id), gilt * 0.82);
    alb = mix(alb, vec3(0.50, 0.30, 0.08) * (0.6 + 0.6 * id), smoothstep(-1.3, -1.8, p.y));
    float ed = length(vec3(abs(p.x), p.yz) - ${gl3(EYE.c)});
    alb *= mix(0.30, 1.0, smoothstep(0.55, 1.15, ed));
    metal = mix(0.55, 0.85, max(edge, gilt)); rough = mix(0.34, 0.24, edge) + 0.12 * noise3(p * 17.0);
    h = striae * 0.0022 + ring * 0.004 + (noise3(p * 30.0) - 0.5) * 0.004 * fine;
    emis = mix(vec3(0.02, 0.7, 1.0), vec3(1.0, 0.5, 0.06), smoothstep(-1.0, -1.7, p.y)) * (1.0 - smoothstep(0.0, 0.16, v)) * step(0.83, fract(id * 5.7)) * 0.45 * pulse;
    rimTint = mix(rimTint, vec3(1.0, 0.60, 0.18), max(gilt, edge * 0.5));
  } else if (m == ${MAT.GOLD}) {
    float s = vCoord.x, tip = vCoord.y, g = vCoord.z, ph = vCoord.w;
    float n1 = noise2(vec2(ph * 2.5, s * 1.7)) * 0.65 + 0.35 * noise3(p * 4.0), n2 = noise3(p * 19.0);
    float groove = 1.0 - smoothstep(0.90, 1.02, g);
    float grain = sin(ph * 26.0 + noise3(p * 4.0) * 9.0 + s * 2.0) * (1.0 - smoothstep(0.008, 0.03, pxw));
    alb = mix(vec3(0.34, 0.17, 0.040), vec3(0.88, 0.57, 0.15), smoothstep(0.25, 0.75, n1));
    alb = mix(alb, vec3(0.055, 0.030, 0.014), groove * 0.85);
    alb = mix(alb, vec3(0.015, 0.14, 0.12), smoothstep(0.52, 0.86, n2) * (0.04 + 0.75 * groove));
    alb *= 0.86 + 0.14 * grain + 0.14 * sin(s * 21.0 + n1 * 4.0);
    alb = mix(alb, vec3(1.0, 0.78, 0.36), tip * 0.7);
    metal = 0.82; rough = 0.30 + 0.22 * n2;
    h = grain * 0.004 + (n2 - 0.5) * 0.012 + (n1 - 0.5) * 0.015;
    emis = vec3(1.0, 0.55, 0.10) * (0.015 + tip * tip * (0.35 + 1.1 * uRoar));
    rimTint = vec3(1.0, 0.66, 0.22); rimAmt = 0.9;
  } else if (m == ${MAT.IVORY}) {
    float s = vCoord.x, ph = vCoord.y;
    float lines = mix(0.5, noise2(vec2(ph * 5.0, s * 1.5 + p.z * 3.0)), 0.5);
    alb = mix(vec3(0.36, 0.19, 0.065), IVORY, smoothstep(0.02, 0.5, s + (lines - 0.5) * 0.25));
    alb = mix(alb, vec3(0.86, 0.82, 0.70), smoothstep(0.55, 1.0, s));
    alb *= 0.86 + 0.2 * lines;
    metal = 0.0; rough = 0.16; wet = 0.5; sss = 0.35;
    h = (lines - 0.5) * 0.004;
    emis = alb * 0.015;
    throat = 0.5; rimAmt = 0.45; rimTint = vec3(1.0, 0.8, 0.5);
  } else if (m == ${MAT.TONGUE}) {
    float s = vCoord.x, across = vCoord.y, upf = step(0.0, vCoord.z);
    vec3 c = cells(p * 26.0);
    float pap = smoothstep(0.55, 0.1, c.x) * upf * (1.0 - smoothstep(0.008, 0.025, pxw));
    float groove = exp(-across * across * 28.0) * upf;
    alb = mix(vec3(0.11, 0.004, 0.012), vec3(0.38, 0.048, 0.052), smoothstep(0.15, 0.95, s) * 0.75 + 0.25 * noise3(p * 6.0));
    alb *= (1.0 - 0.55 * groove) * (0.75 + 0.5 * pap) * (0.7 + 0.6 * noise3(p * 12.0));
    metal = 0.0; rough = 0.30; wet = 0.8; sss = 0.5;
    h = pap * 0.015 - groove * 0.016 + (noise3(p * 9.0) - 0.5) * 0.022 + (noise3(p * 27.0) - 0.5) * 0.006;
    throat = 1.0; rimAmt = 0.2; rimTint = vec3(1.0, 0.3, 0.2);
  } else if (m == ${MAT.SOFT}) {                    // gums (kind 1) and the ribbed throat (kind 0)
    float depth = vCoord.x, kind = vCoord.z;
    float n1 = noise3(p * 6.0), n2 = noise3(p * 21.0);
    metal = 0.0; wet = 0.8; sss = 0.4; throat = 1.0; rimAmt = 0.1; rimTint = vec3(1.0, 0.3, 0.2);
    if (kind > 0.5) {
      alb = mix(vec3(0.17, 0.016, 0.024), vec3(0.40, 0.085, 0.075), n1); rough = 0.24;
      h = (n2 - 0.5) * 0.008;
    } else {
      float streak = noise2(vec2(vCoord.y * 14.0, depth * 3.0));
      float fold = sin(vCoord.y * 11.0 + sin(depth * 7.0 + vCoord.y * 3.0) * 2.0);
      alb = mix(vec3(0.19, 0.012, 0.012), vec3(0.016, 0.0, 0.004), smoothstep(0.1, 0.7, depth)) * (0.65 + 0.7 * streak);
      rough = 0.3; h = fold * 0.016 + (n2 - 0.5) * 0.014 + (n1 - 0.5) * 0.03;
      float flick = 0.45 + 0.95 * noise3(vec3(p.x * 3.5 + n1, p.y * 3.5 - uT * 7.0, depth * 5.0 - uT * 11.0));
      float core = smoothstep(0.35, 1.0, depth + (noise2(vec2(vCoord.y * 5.0, uT * 9.0)) - 0.5) * 0.3);
      emis = mix(vec3(0.55, 0.035, 0.008), vec3(7.5, 3.0, 0.45), core * core) * core * (0.12 + 1.7 * uRoar) * flick;
    }
  } else if (m == ${MAT.WEB}) {
    float ear = vCoord.w;
    if (ear > 0.5) {                                // ear membrane
      float a = vCoord.x, y = vCoord.y;
      float rays = pow(abs(sin(a * 3.9 + sin(y * 5.0) * 0.4)), 14.0);
      if (veiled(1.0 - smoothstep(0.48, 1.02, y + (noise2(vec2(a * 7.0, y * 3.0 - uT * 3.0)) - 0.5) * 0.35) * (0.95 - 0.5 * rays), 7.7)) discard;
      float vein = pow(1.0 - abs(noise2(vec2(a * 5.0, y * 4.0)) * 2.0 - 1.0), 7.0);
      alb = mix(vec3(0.003, 0.07, 0.12), vec3(0.55, 0.22, 0.02), smoothstep(0.45, 1.0, y));
      alb *= 1.0 + vein * 0.9;
      metal = 0.2; rough = 0.42; sss = 1.2;
      emis = mix(vec3(0.02, 0.45, 0.65), vec3(1.0, 0.45, 0.06), smoothstep(0.5, 1.0, y)) * (0.025 + 0.35 * smoothstep(0.82, 1.0, y) + rays * 0.16 * y);
      h = rays * 0.012 + vein * 0.004;
    } else {                                        // the skin stretched between the lips
      float outside = step(0.0, dot(Ng, V));
      float fold = sin(vCoord.x * 15.0 + vCoord.y * 4.0 + noise3(p * 5.0) * 3.0);
      vec3 c = cells(p * 12.0);
      vec3 skin = mix(TEAL * 0.8, vec3(0.16, 0.07, 0.04), smoothstep(0.2, 0.5, vCoord.y) * smoothstep(0.85, 0.5, vCoord.y)) * (0.7 + 0.6 * c.z);
      vec3 inner = vec3(0.14, 0.010, 0.014) * (0.8 + 0.3 * fold);
      alb = mix(inner, skin, outside);
      metal = 0.15 * outside; rough = 0.3; wet = 0.6 * (1.0 - outside); sss = 0.3;
      h = fold * 0.012 + smoothstep(0.0, 0.3, c.y) * 0.008 * outside;
      throat = 1.0 - outside; rimAmt = 0.2 * outside;
    }
  } else if (m == ${MAT.LID}) {
    float az = vCoord.x, t = vCoord.y, upper = vCoord.w;
    float fine = 1.0 - smoothstep(0.008, 0.028, pxw);
    float n1 = noise2(vec2(az * 6.0, t * 9.0 + upper * 7.0)), n2 = noise2(vec2(az * 23.0, t * 31.0));
    vec3 c = cells(vec3(az * 9.0, t * 15.0, upper * 3.0 + vCoord.z * 5.0));
    float seam = (1.0 - smoothstep(0.0, 0.2, c.y)) * fine * smoothstep(0.14, 0.3, t);
    float wr = sin(t * 52.0 + n1 * 3.5 + az * az * 2.0);
    float crease = exp(-pow((t - 0.31) / 0.05, 2.0)) + 0.6 * exp(-pow((t - 0.64) / 0.05, 2.0));
    float ridge = exp(-pow((t - 0.47) / 0.065, 2.0));
    alb = mix(DEEP * 0.55, TEAL * 0.75, ridge + 0.5 * n1) * (0.7 + 0.6 * c.z);
    alb = mix(alb, vec3(0.002, 0.008, 0.020), (1.0 - smoothstep(0.2, 0.42, t)) * 0.7);
    float gilt = exp(-pow((t - 0.175) / 0.030, 2.0)) * (upper > 0.5 ? 1.0 : 0.55);
    gilt = max(gilt, ridge * smoothstep(0.45, 0.75, n2 + 0.25 * c.z) * (upper > 0.5 ? 0.9 : 0.5));
    gilt = max(gilt, smoothstep(0.55, 0.85, t) * smoothstep(0.55, 0.8, c.z) * 0.8);
    alb = mix(alb, mix(BRONZE, GOLD, n2), gilt);
    alb = mix(alb, BRONZE * 0.5, seam * 0.4);
    alb = mix(alb, vec3(0.070, 0.012, 0.014), 1.0 - smoothstep(0.045, 0.085, t));      // moist inner rim
    metal = mix(0.25, 0.85, gilt); rough = mix(0.34, 0.26, gilt);
    wet = 1.0 - smoothstep(0.04, 0.10, t); rough = mix(rough, 0.08, wet);
    ao = (1.0 - 0.55 * min(crease, 1.0)) * (1.0 - 0.3 * seam) * mix(1.0, 0.5, smoothstep(0.8, 1.0, t));
    h = (smoothstep(0.0, 0.3, c.y) * 0.011 * smoothstep(0.14, 0.3, t) + wr * 0.0035 + (n2 - 0.5) * 0.004) * fine + gilt * 0.006 - crease * 0.012 + ridge * 0.006;
    rimTint = mix(rimTint, vec3(1.0, 0.6, 0.2), gilt); rimAmt = 0.7;
  } else if (m == ${MAT.WHISK}) {
    float s = vCoord.x;
    float near = 1.0 - smoothstep(0.004, 0.022, pxw);
    float seg = pow(abs(sin(s * 190.0)), 14.0) * near;
    float twist = sin(vTwist * 2.0 + s * 75.0) * near;                // a braided, two-tone grain
    alb = mix(vec3(0.42, 0.20, 0.035), vec3(0.66, 0.50, 0.28), smoothstep(0.03, 0.22, s));
    alb = mix(alb, vec3(0.03, 0.36, 0.55), smoothstep(0.30, 0.75, s));
    alb = mix(alb, mix(vec3(0.62, 0.30, 0.04), vec3(0.01, 0.10, 0.28), smoothstep(0.1, 0.6, s)), smoothstep(0.1, 0.8, twist) * 0.75);
    // silk, not tubing: fine strands run its length and the light slides along them
    float strand = (0.5 + 0.5 * sin(vTwist * 7.0 + s * 23.0)) * (0.5 + 0.5 * sin(vTwist * 13.0 - s * 41.0));
    strand = mix(0.5, smoothstep(0.05, 0.55, strand), near);
    alb *= (1.0 - 0.45 * seg) * (0.55 + 0.85 * strand);
    metal = 0.45; rough = 0.30; sss = 0.9; h = twist * 0.004 - seg * 0.004 + strand * 0.003;
    float glint = pow(0.5 + 0.5 * sin(s * 26.0 - uT * 6.0 + vCoord.y), 8.0);
    float thinEdge = 1.0 - max(dot(N, V), 0.0);
    emis = mix(vec3(0.9, 0.45, 0.06), vec3(0.04, 0.6, 1.0), smoothstep(0.1, 0.75, s)) * (0.05 + 0.7 * glint * s + 0.6 * s * s + uRoar * 0.2 + thinEdge * thinEdge * 0.75) * (0.7 + 0.6 * strand);
    rimTint = vec3(1.0, 0.75, 0.4); rimAmt = 1.1;
  } else if (m == ${MAT.LOCK}) {
    // the same silken fire as the mane; brows and cheeks (kind 1, 2) keep their own colours
    vec4 f = silkLock(vCoord.x, vCoord.y, vCoord.z, vCoord.w, N, V, dist);
    if (veiled(min(1.0, f.a * 1.12), vCoord.z * 5.0 + (gl_FrontFacing ? 0.0 : 3.3))) discard;
    gl_FragColor = vec4(applyAtmosphere(f.rgb * 0.88, vW), 1.0);
    return;
  }

  // ---------------------------------------------------------------- the eye
  if (m == ${MAT.EYE}) {
    vec3 P = vCoord.xyz;                            // eye radii; z = the socket's axis, x towards the snout
    float side = vCoord.w, open = uLid;
    // where the iris points: darts and holds, a head turn led by the eyes, then the hunt for the lens
    vec2 ang2 = uGaze - vec2(side * uLead.x, -uLead.y);
    vec3 ld = normalize(vLens);
    vec2 lens = vec2(clamp(atan(ld.x, max(ld.z, 0.15)), -0.55, 0.55), clamp(asin(clamp(ld.y, -1.0, 1.0)), -0.33, 0.36)) + uMicro;
    ang2 = mix(ang2, lens, uLook * smoothstep(-0.3, 0.25, ld.z));
    ang2 = clamp(ang2, vec2(-0.55, -0.35), vec2(0.55, 0.38));
    vec3 g = vec3(sin(ang2.x) * cos(ang2.y), sin(ang2.y), cos(ang2.x) * cos(ang2.y));
    vec3 gx = normalize(vec3(g.z, 0.0, -g.x)), gy = cross(g, gx);
    // the whole globe turns: iris, veins and all
    vec3 Pr = vec3(dot(P, gx), dot(P, gy), dot(P, g));
    vec3 Ve = normalize(vEyeV), Vr = vec3(dot(Ve, gx), dot(Ve, gy), dot(Ve, g));
    vec3 ne = normalize(Pr);
    // refract at the cornea and follow the ray down to the iris, which lies below the surface
    vec3 T = refract(-Vr, ne, 0.74);
    float s = clamp((0.80 - Pr.z) / min(T.z, -0.25), 0.0, 0.7);
    vec3 Q = Pr + T * s;
    vec2 uv = Q.xy;
    float IR = 0.665;
    float r = length(uv) / IR;
    float a = atan(uv.y, uv.x);
    // slit pupil: it breathes with the light and its mood
    float pw = uPupil * (1.0 + 0.06 * sin(uFT * 5.3));
    float taper = max(0.0, 1.0 - pow(abs(uv.y) / (IR * 0.90), 2.0));
    float pd = abs(uv.x) - pw * IR * 1.5 * pow(taper, 0.8) - 0.004;
    float edgeN = noise2(vec2(a * 14.0, r * 9.0));
    pd += (edgeN - 0.5) * 0.016;
    float px = max(fwidth(Q.x) + fwidth(Q.y), 0.004);
    float pupil = 1.0 - smoothstep(-px, px * 1.5 + 0.008, pd);
    // fibres of the iris on two depths, so they slide over each other as the view moves
    vec3 Q2 = Pr + T * clamp((0.62 - Pr.z) / min(T.z, -0.25), 0.0, 0.9);
    vec2 uv2 = Q2.xy;
    float a2 = atan(uv2.y, uv2.x), r2 = length(uv2) / IR;
    vec2 dir = vec2(cos(a), sin(a)), dir2 = vec2(cos(a2), sin(a2));
    // the fibres draw out and crowd up as the pupil dilates and contracts
    float rf = (r - pw * 1.6) / (1.0 - pw * 1.6);
    float f1 = noise3(vec3(dir * 17.0, rf * 3.2 + side * 3.0));
    float f2 = noise3(vec3(dir * 39.0, rf * 6.5 + 4.0));
    float f3 = noise3(vec3(dir2 * 9.0, r2 * 5.0 - uT * 0.9 - uFT * 0.5));
    float crypt = smoothstep(0.55, 0.85, noise3(vec3(uv * 17.0, side)));
    float fib = pow(clamp(f1 * 0.62 + f2 * 0.55, 0.0, 1.0), 2.2);
    vec3 c0 = vec3(2.6, 0.55, 0.012), c1 = vec3(2.3, 1.15, 0.10), c2 = vec3(0.80, 0.19, 0.004), c3 = vec3(0.12, 0.014, 0.002);
    vec3 iris = mix(c0, c1, smoothstep(0.20, 0.44, r + (f1 - 0.5) * 0.22));
    iris = mix(iris, c2, smoothstep(0.52, 0.82, r + (f2 - 0.5) * 0.18));
    iris = mix(iris, c3, smoothstep(0.84, 0.99, r));
    iris *= 0.30 + 1.95 * fib;
    iris *= 1.0 - 0.55 * crypt * smoothstep(0.25, 0.5, r);
    // collarette: a bright jagged ring around the pupil
    float coll = exp(-pow((r - 0.27 - pw * 1.1 - (f1 - 0.5) * 0.17) / 0.045, 2.0));
    iris += vec3(2.4, 1.35, 0.22) * coll * (0.35 + f2);
    iris += vec3(1.6, 0.42, 0.01) * pow(f3, 3.0) * smoothstep(0.95, 0.3, r2);          // inner fire
    iris += vec3(2.6, 0.9, 0.06) * exp(-max(pd, 0.0) * 42.0) * (1.0 - pupil) * (0.35 + 0.8 * edgeN);
    // light entering the cornea gathers on the far side of the iris
    iris *= 0.78 + 0.55 * smoothstep(0.5, -0.6, uv.y);
    iris = mix(iris, vec3(0.0008, 0.0002, 0.0001), pupil);
    float limb = smoothstep(1.00, 0.91, r) * smoothstep(0.05, 0.3, Pr.z);
    // sclera: smoky amber, veined, paling beside the iris so that every glance can be read
    float vein = pow(1.0 - abs(noise3(Pr * 6.0 + noise3(Pr * 13.0) * 1.3) * 2.0 - 1.0), 9.0);
    vec3 sclera = mix(vec3(0.36, 0.17, 0.045), vec3(0.040, 0.008, 0.005), smoothstep(0.66, 1.0, length(Pr.xy)));
    sclera = mix(sclera, vec3(0.19, 0.008, 0.004), vein * 0.8) * (0.8 + 0.4 * noise3(Pr * 9.0));
    vec3 col = mix(sclera * (0.55 + 0.7 * max(dot(N, uSunDir), 0.0)), iris, limb);
    col *= mix(1.0, 0.08, exp(-pow((r - 1.0) / 0.075, 2.0)) * smoothstep(0.05, 0.3, Pr.z));     // limbal ring
    col *= (0.88 + 0.5 * uRoar + 0.14 * uLook) * (0.72 + 0.28 * open);
    // the lids shade the eyeball
    float az = atan(P.x, P.z), el = asin(clamp(P.y / length(P), -1.0, 1.0));
    float below = lidMargin(az, 1.0, open) - el, above = el - lidMargin(az, 0.0, open);
    float shade = (0.16 + 0.84 * smoothstep(-0.03, 0.34, below)) * (0.45 + 0.55 * smoothstep(-0.02, 0.14, above));
    col *= shade;
    // wet cornea, bulging wherever the eye now points: sky mirrored in it, the sun, a window of light and a pin catchlight
    vec3 nE = normalize(P);
    float th = acos(clamp(dot(nE, g), -1.0, 1.0)), th2 = th + 0.17 * exp(-pow((th - 0.64) / 0.22, 2.0));
    vec3 nb = g * cos(th2) + normalize(nE - g * dot(nE, g) + vec3(1e-5)) * sin(th2);
    vec3 Nc = normalize(vE1 * nb.x + vE2 * nb.y + vL * nb.z);
    vec3 R = reflect(-V, Nc);
    float nv = max(dot(Nc, V), 0.001);
    float fres = 0.035 + 0.965 * pow(1.0 - nv, 5.0);
    float horizon = smoothstep(-0.22, 0.10, R.y + 0.02 * noise2(R.xz * 14.0));
    vec3 env = mix(vec3(0.10, 0.055, 0.035), skyColor(R), horizon);
    float shadeR = 0.35 + 0.65 * smoothstep(-0.02, 0.30, below);
    col += env * (fres + 0.07) * 0.9 * shadeR;
    vec3 L1 = normalize(V + camU * 0.52 - camR * 0.46), L2 = normalize(V - camU * 0.30 + camR * 0.42);
    vec3 d1 = R - L1 * dot(R, L1);
    float w1 = dot(d1, camR) / 0.135, h1 = dot(d1, camU) / 0.095;
    h1 += 0.35 * w1 * w1;                                                             // bent round the cornea
    float box = (1.0 - smoothstep(0.45, 1.25, pow(w1 * w1 * w1 * w1 + h1 * h1 * h1 * h1, 0.25))) * step(0.0, dot(R, L1));
    col += vec3(4.2, 3.7, 3.0) * box * (0.65 + 0.35 * smoothstep(-0.8, 0.8, h1)) * smoothstep(0.0, 0.09, below);
    col += vec3(3.0, 2.4, 1.8) * pow(max(dot(R, L2), 0.0), 900.0) * smoothstep(0.0, 0.1, below);
    col += uSunColor * pow(max(dot(R, uSunDir), 0.0), 600.0) * 3.0 * shadeR;
    // the nictitating membrane: a milky veil that sweeps back from the inner corner
    if (uNict > 0.001) {
      float edge = mix(1.45, -1.3, uNict) + 0.45 * el * el;
      float cover = smoothstep(edge - 0.025, edge + 0.025, az);
      float veins = pow(1.0 - abs(noise2(vec2(az * 5.0 - el * 3.0, el * 11.0)) * 2.0 - 1.0), 6.0);
      vec3 memb = mix(vec3(0.34, 0.40, 0.42), vec3(0.30, 0.10, 0.07), veins) * (0.55 + 0.8 * max(dot(Nc, uSunDir), 0.0)) + env * 0.12;
      col = mix(col, memb * shade, cover * (0.5 + 0.25 * smoothstep(edge + 0.5, edge, az)));
      col = mix(col, vec3(0.045, 0.012, 0.008), exp(-pow((az - edge) / 0.045, 2.0)) * 0.85 * smoothstep(0.0, 0.08, uNict));
    }
    // the bead of tears along the lower lid
    col += (vec3(0.55, 0.45, 0.35) + env * 0.6) * exp(-pow((above - 0.035) / 0.016, 2.0)) * (0.25 + 0.75 * noise2(vec2(az * 17.0, 3.0))) * 0.55 * open;
    col = applyAtmosphere(col, vW);
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  // ---------------------------------------------------------------- lighting
  if (!gl_FrontFacing && (m == ${MAT.WEB})) { Ng = -Ng; N = -N; }
  if (dot(N, V) < 0.0 && m == ${MAT.WEB}) N = -N;
  N = bump(N, vW, h);
  float nvS = dot(N, V);
  if (nvS < 0.06) N = normalize(N + V * (0.06 - nvS));
  float nv = max(dot(N, V), 0.001);
  float ndl = max(dot(N, uSunDir), 0.0);
  float aoS = mix(0.35, 1.0, ao);
  vec3 sunC = uSunColor * 0.80;
  vec3 amb = mix(vec3(0.15, 0.085, 0.070), vec3(0.22, 0.31, 0.62), N.y * 0.5 + 0.5);
  vec3 F0 = mix(vec3(0.04), alb, metal);
  vec3 F = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
  float a2 = max(rough * rough, 0.015); a2 *= a2;
  vec3 diffC = alb * (1.0 - metal);
  float cavity = 1.0 - 0.86 * throat * smoothstep(-5.8, -1.4, p.z);          // light does not reach down the gullet
  aoS *= cavity; ao *= cavity;
  vec3 col = diffC * (sunC * ndl * aoS + amb * 1.2 * ao) + alb * metal * (amb * 0.65 * ao + sunC * ndl * aoS * 0.26);
  // beauty light travelling with the lens: keeps the modelling of the face readable at every angle
  vec3 Lf = normalize(V * 0.55 + camU * 0.62 - camR * 0.55);
  float fl = max(dot(N, Lf), 0.0);
  col += (diffC + alb * metal * 0.35) * vec3(0.62, 0.55, 0.52) * fl * aoS * 0.75;
  vec3 Hs = normalize(uSunDir + V), Hf = normalize(Lf + V);
  float dS = a2 / (pow(max(dot(N, Hs), 0.0), 2.0) * (a2 - 1.0) + 1.0); dS *= dS / a2;
  float dF = a2 / (pow(max(dot(N, Hf), 0.0), 2.0) * (a2 - 1.0) + 1.0); dF *= dF / a2;
  vec3 spec = F * sunC * min(dS * 0.11, 3.0) * ndl + F * vec3(0.9, 0.82, 0.74) * min(dF * 0.075, 1.6) * fl;
  col += spec * aoS;
  vec3 R = reflect(-V, N);
  vec3 env = mix(mix(vec3(0.10, 0.060, 0.045), skyColor(R), smoothstep(-0.3, 0.15, R.y)), amb * 1.35, rough);
  col += F * env * (0.62 - 0.3 * rough) * ao;
  col += (skyColor(R) * 0.5 + 0.2) * pow(1.0 - nv, 4.0) * wet * 0.35 * ao + vec3(1.0, 0.9, 0.8) * pow(max(dot(N, Hf), 0.0), 380.0) * wet * 0.9 * aoS;
  // rim: warm against the sunset, a cool edge from above, never a solid outline
  float rim = pow(1.0 - nv, 3.2) * aoS * rimAmt;
  float back = pow(max(dot(-V, uSunDir), 0.0), 3.0);
  col += (rimTint * 0.20 * (0.5 + alb * 1.5) + uSunColor * back * 0.34) * rim;
  col += vec3(0.07, 0.20, 0.42) * smoothstep(0.1, 0.9, dot(N, camR * 0.75 + camU * 0.45)) * pow(1.0 - nv, 2.0) * rimAmt * aoS;
  col += sss * alb * uSunColor * (back * 0.8 + 0.06 * pow(1.0 - nv, 2.0));
  // the fire in the throat, lighting the mouth from within
  if (throat > 0.0) {
    vec3 tv = vec3(0.0, -0.80, -0.30) - p;
    float td = length(tv);
    float lt = (0.12 + 0.88 * max(dot(vRestN, tv / max(td, 1e-3)), 0.0)) / (1.0 + td * td * 0.9);
    float flick = 0.85 + 0.15 * sin(uT * 47.0) * sin(uT * 29.0);
    col += (alb * 4.0 + 0.012 + 0.03 * uRoar) * vec3(1.0, 0.36, 0.065) * lt * throat * (0.12 + 4.2 * uRoar) * flick;
    vec3 gv = p - vec3(0.0, -0.80, -0.35);
    float breath = noise3(vec3(p.x * 2.6, p.y * 2.6, p.z * 2.0 + uT * 9.0));
    col += vec3(1.9, 0.46, 0.04) * uRoar * throat * exp(-dot(gv, gv) * 1.05) * (0.08 + 1.8 * breath * breath * breath) * (m == ${MAT.TONGUE} ? 0.22 : 1.0);
  }
  float eyeNear = length(vec3(abs(p.x), p.yz) - ${gl3(eyeFrame(1).c)}) - EYE_R;
  if (m == ${MAT.SKIN} || m == ${MAT.LID} || m == ${MAT.SCALE}) col += vec3(1.0, 0.46, 0.06) * exp(-max(eyeNear, 0.0) * 9.0) * 0.030 * uLid;
  col += emis;
  col = applyAtmosphere(col, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

const RIBBON_VERT = /* glsl */`
${SPINE_GLSL}
attribute vec4 aP0, aP1, aP2, aK;
attribute vec4 aSeg;                       // s, side, headWeight, jawWeight
attribute vec4 aLeg;                       // pivotY, pivotD, phase, weight (strands rooted on a limb)
varying vec3 vW, vT;
varying float vS, vSide, vKind, vSeed, vFade, vBody, vClump;
varying vec3 vQ;
uniform vec2 uBrow;
vec3 local(float s) {
  float u = 1.0 - s;
  vec3 q = aP0.xyz * u * u + aP1.xyz * 2.0 * u * s + aP2.xyz * s * s;
  float amp = aP2.w * pow(max(s, 0.0), 0.9) * (1.3 - 0.3 * uWind);
  float ph = s * aK.y - uHT * aK.z * 0.62 + aK.x;
  q.x += amp * sin(ph);
  q.y += amp * cos(ph * 0.77 + aK.x * 1.7);
  q.x += amp * 0.35 * sin(ph * 2.3 + 1.0);
  if (aP1.w == 0.0) {
    // long slow billows rolling back through the whole mane, neighbouring strands in step
    float billow = max(s, 0.0) * s * min(1.0, aP2.w * 1.3 + 0.12);
    q.x += billow * 1.05 * sin(uHT * 2.1 - aP0.z * 0.34 - s * 2.6 + aP0.y * 0.45);
    q.y += billow * 1.35 * sin(uHT * 1.7 - aP0.z * 0.27 - s * 3.1 + aP0.x * 0.5 + 1.3);
    q.z += billow * uWind * 1.5;                                       // streaming harder at speed
    q += trail(q, (1.0 - smoothstep(1.0, 17.0, aP0.z)) * max(s, 0.0) * s * 2.0);   // and trailing the head's turns
  }
  if (aK.w > 3.5 && aK.w < 4.5) q.y += ${HS.toFixed(2)} * (uBrow.x * 0.14 - uBrow.y * 0.1);      // the brow flames ride the brows
  if (aP1.w > 0.0) {                         // helical wisp
    float ang = aK.x + s * 5.0 - uT * 1.9;
    q.x += aP1.w * cos(ang); q.y += aP1.w * sin(ang);
  }
  if (aSeg.w > 0.0) q = hinge(q, ${JAW_D.toFixed(2)}, ${JAW_Y.toFixed(2)}, uJaw * aSeg.w * u);
  if (aSeg.z > 0.0) q = hinge(q, ${NECK_D.toFixed(2)}, 0.0, -uPitch * aSeg.z * u);
  if (aLeg.w > 0.0) q += legAnim(aP0.xyz, aLeg.w, aLeg.xy, aLeg.z) - aP0.xyz;
  return q;
}
vec3 world(vec3 q) { vec3 P, R, U; spineAt(q.z, P, R, U); return P + R * q.x + U * q.y; }
void main() {
  float s = aSeg.x;
  vQ = local(s);
  float around = atan(aP0.y, aP0.x);
  vClump = clamp(0.5 + 0.42 * sin(around * 3.0 + aP0.z * 0.37 + 1.9 * sin(aP0.z * 0.21)) + 0.2 * (fract(aK.x * 7.13) - 0.5), 0.0, 1.0);
  vec3 w = world(vQ);
  vec3 w2 = world(local(s + 0.03));
  vec3 tang = normalize(w2 - w + vec3(1e-5));
  vec3 view = cameraPosition - w;
  float dist = length(view);
  vec3 side = normalize(cross(tang, view) + vec3(1e-5));
  vKind = aK.w;
  vFade = smoothstep(3.0, 9.0, dist);
  // body strands bank their light when the lens is close, so that the anatomy under them reads
  vBody = aSeg.z > 0.0 ? 1.0 : mix(0.3, 1.0, smoothstep(14.0, 75.0, dist));
  float width = aP0.w;
  if (vKind > 4.5 && vKind < 5.5) width *= sin(3.14159 * s);               // wisps: pointed at both ends
  else if (vKind > 1.5 && vKind < 2.5) width *= (1.0 - 0.82 * s);          // whiskers
  else width *= (0.35 + 0.65 * smoothstep(0.0, 0.18, s)) * (1.0 - 0.9 * s * s) * (aSeg.z == 0.0 ? 1.45 : 1.3);   // soft edges eat width
  width = max(width * vFade, 0.0);
  // far off, the body's flames thicken so that they still read
  if (aSeg.z == 0.0) width *= 1.0 + 1.4 * smoothstep(80.0, 300.0, dist);
  // keep hairs at least about a pixel wide when far away
  width = max(width, dist * 0.00045 * vFade * (1.0 - s));
  w += side * width * aSeg.y;
  vW = w; vS = s; vSide = aSeg.y; vSeed = aK.x; vT = tang;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const RIBBON_COLOR = /* glsl */`
vec3 strandColor(float k, float s, float seed, float clump) {
  float h = fract(seed * 7.13);
  vec3 gold = vec3(1.0, 0.40, 0.012), cyan = vec3(0.0, 0.46, 0.85), deep = vec3(0.0, 0.10, 0.42), pale = vec3(0.35, 0.85, 1.0), ember = vec3(1.0, 0.09, 0.004);
  if (k < 0.5) {                                   // mane: tongues of gold fire and tongues of azure fire
    vec3 warm = mix(gold * 1.1, mix(gold, ember, 0.75), smoothstep(0.35, 0.95, s));
    vec3 cool = mix(mix(gold * 0.8, cyan * 1.1, smoothstep(0.04, 0.34, s)), deep * 1.3, smoothstep(0.66, 1.0, s));
    return mix(warm, cool, smoothstep(0.60, 0.72, clump)) * (0.6 + 0.55 * fract(seed * 3.7));
  }
  if (k < 1.5) return mix(vec3(0.95, 0.48, 0.05), mix(gold, ember, h), s) * (0.55 + 0.5 * h);   // beard
  if (k < 2.5) return mix(vec3(1.45, 0.82, 0.16), vec3(0.08, 0.95, 1.6), smoothstep(0.1, 0.85, s)); // whiskers
  if (k < 3.5) return mix(mix(gold * 1.5, ember * 1.4, s), cyan * 1.5, step(0.62, h)); // flames
  if (k < 4.5) return mix(pale, cyan, s) * (0.7 + 0.5 * h);                           // brows
  if (k < 5.5) return mix(vec3(0.02, 0.65, 1.0), vec3(1.0, 0.55, 0.12), step(0.7, h)); // wisps
  vec3 root = mix(gold * 1.5, cyan * 1.3, smoothstep(0.62, 0.74, clump));            // tail
  return mix(mix(root, gold * 1.3, smoothstep(0.18, 0.5, s)), ember * 1.4, smoothstep(0.55, 1.0, s)) * (0.6 + 0.7 * h);
}`;

const RIBBON_FRAG_CORE = /* glsl */`
${COMMON_GLSL}
uniform float uT, uRoar;
varying vec3 vW, vT;
varying float vS, vSide, vKind, vSeed, vFade, vClump;
varying vec3 vQ;
${RIBBON_COLOR}
${VEIL_GLSL}
void main() {
  float dist = length(cameraPosition - vW);
  float side2 = vSide * vSide;
  // close to the lens each ribbon parts into a few fine threads round one hot filament
  float near = 1.0 - smoothstep(18.0, 70.0, dist);
  float bend = sin(vS * 5.0 - uT * 2.1 + vSeed) * 0.55 + sin(vS * 11.0 - uT * 3.7 + vSeed * 2.3) * 0.2;
  float x = vSide * 1.9 + bend + vSeed;
  float fine = 1.0 - smoothstep(0.22, 0.65, fwidth(x));
  float thread = 0.5 + 0.5 * cos(x * 6.2832);
  thread *= thread;
  float core = exp(-pow(vSide - bend * 0.35, 2.0) * 16.0);
  float prof = (1.0 - side2) * (1.0 - side2 * 0.5);
  float flick = noise2(vec2(vS * 9.0 - uT * 5.0 + vSeed * 7.0, vSide * 1.3 + vSeed));
  float body = 1.0 - smoothstep(0.30, 1.0, vS + (flick - 0.5) * 0.65);
  float farK = smoothstep(60.0, 260.0, dist);
  float a = prof * body * mix(0.86, 0.16 + 0.84 * thread + 0.5 * core, near * fine);
  a = min(1.0, a * mix(1.0, 1.65, farK)) * smoothstep(0.0, 0.07, vS) * vFade * (1.0 - 0.3 * vS);
  // one turbulent field runs back through all the strands: they gather into licking tongues of flame
  float turb = noise3(vec3(vQ.xy * 0.85, vQ.z * 0.40 - uT * 3.4));
  float tongue = smoothstep(0.30, 0.68, turb + 0.16 * (1.0 - vS) - 0.06);
  float fiery = smoothstep(0.06, 0.40, vS) * (vKind > 1.5 && vKind < 2.5 ? 0.0 : 1.0);
  a *= mix(1.0, 0.16 + 1.0 * tongue, fiery);
  if (veiled(a, vSeed)) discard;
  vec3 V = normalize(cameraPosition - vW);
  vec3 c = strandColor(vKind, vS, vSeed, vClump);
  float lum = max(c.r, max(c.g, c.b));
  float lockId = hash11(floor(x) + vSeed * 7.0);
  c *= mix(1.0, 0.55 + 0.9 * lockId, near);
  // temperature: a hot heart near the root, saturated body, ruddier and dimmer toward the frayed tip
  float heat = core * (1.0 - smoothstep(0.15, 0.8, vS));
  vec3 tipTint = c.b > c.r ? vec3(0.45, 0.7, 1.0) : vec3(1.0, 0.45, 0.35);
  float warmth = 1.0 - smoothstep(0.05, 0.8, vS);
  vec3 col = c * mix(vec3(1.0), tipTint, smoothstep(0.4, 1.0, vS)) * (0.52 + 0.95 * warmth * warmth) * (0.66 + 0.46 * thread);
  col += (c * 0.9 + lum * (c.b > c.r ? vec3(0.02, 0.30, 0.45) : vec3(0.50, 0.30, 0.07))) * heat * mix(0.65, 1.15, near);
  float th = dot(normalize(vT), normalize(uSunDir + V));
  float silk = pow(max(1.0 - th * th, 0.0), 30.0);
  float back = pow(max(dot(-V, uSunDir), 0.0), 4.0);
  float glint = pow(0.5 + 0.5 * sin(vS * 9.0 - uT * 6.0 + vSeed * 3.0), 8.0);
  col += c * (glint * 0.7 * (1.0 - 0.5 * near) + uRoar * 0.25);
  col += c * uSunColor * back * 0.28;
  col += (c * 0.8 + 0.025) * uSunColor * silk * 0.17 * (0.4 + thread);
  col *= mix(1.0, 0.55 + 1.05 * tongue, fiery);
  col += (c.b > c.r ? vec3(0.30, 0.85, 1.10) : vec3(1.30, 0.70, 0.13)) * smoothstep(0.56, 0.80, turb) * (1.0 - smoothstep(0.1, 0.8, vS)) * (0.35 + 0.65 * thread);
  col *= mix(0.86, 1.0, smoothstep(10.0, 60.0, dist)) * (1.0 + 0.35 * farK);
  col = applyAtmosphere(col, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

const RIBBON_FRAG_GLOW = /* glsl */`
${COMMON_GLSL}
uniform float uT, uRoar;
varying vec3 vW;
varying float vS, vSide, vKind, vSeed, vFade, vBody, vClump;
${RIBBON_COLOR}
void main() {
  float across = 1.0 - vSide * vSide;
  float a = across * across * (1.0 - smoothstep(0.45, 1.0, vS)) * smoothstep(0.0, 0.1, vS);
  bool wisp = vKind > 4.5 && vKind < 5.5;
  if (wisp) a = across * across * pow(sin(3.14159 * vS), 2.0) * (0.55 + 0.45 * sin(vS * 23.0 - uT * 9.0 + vSeed));
  if (!wisp) a *= 1.9 * smoothstep(0.24, 0.85, noise2(vec2(vS * 7.0 - uT * 4.6 + vSeed * 5.0, vSide * 1.4 + vSeed)));
  float k = wisp ? 0.13 : 0.15;
  vec3 col = strandColor(vKind, vS, vSeed, vClump) * a * k * (1.0 + uRoar * 0.8) * vFade * vBody;
  col *= 1.0 - hazeAmount(cameraPosition, vW);
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------------------------------ strands
function strands(seg) {
  const P0 = [], P1 = [], P2 = [], K = [], S = [], G = [], idx = [], pos = [];
  let n = 0;
  return {
    /** p0/p1/p2 are spine-space Bezier points [x, y, d]. */
    add(p0, p1, p2, { width = 0.2, amp = 0.5, freq = 7, speed = 8, phase = 0, kind = 0, head = 0, jaw = 0, helix = 0, segs = seg, leg = [0, 0, 0, 0] }) {
      if (head) { p0 = headScale(p0); p1 = headScale(p1); p2 = headScale(p2); width *= 1.1; }
      const base = n;
      for (let i = 0; i <= segs; i++) for (const side of [-1, 1]) {
        P0.push(...p0, width); P1.push(...p1, helix); P2.push(...p2, amp); K.push(phase, freq, speed, kind);
        S.push(i / segs, side, head, jaw); G.push(...leg); pos.push(0, 0, 0); n++;
      }
      for (let i = 0; i < segs; i++) { const a = base + i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    },
    build() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      for (const [name, arr] of [['aP0', P0], ['aP1', P1], ['aP2', P2], ['aK', K], ['aSeg', S], ['aLeg', G]]) g.setAttribute(name, new THREE.Float32BufferAttribute(arr, 4));
      g.setIndex(new THREE.Uint32BufferAttribute(idx, 1));
      return g;
    },
  };
}

function buildStrands(core, glow) {
  const r = rng(23), TAU = Math.PI * 2;
  const polar = (a, rad, d) => [Math.cos(a) * rad, Math.sin(a) * rad, d];
  const common = () => ({ phase: r() * 20, freq: 5 + r() * 5, speed: 7 + r() * 4 });
  // mane
  for (let i = 0; i < 780; i++) {
    const isGlow = i >= 660;
    const d0 = -0.2 + 9.5 * Math.pow(r(), 1.35);
    let a = -0.6 + r() * 4.34;                    // -35 .. 214 degrees: top and flanks
    if (d0 < 3 && Math.abs(a - Math.PI / 2) < 0.7) a += a < Math.PI / 2 ? -0.8 : 0.8;   // keep the crown clear
    const rr = d0 < 2.4 ? 1.72 : radius(d0) * 1.02;
    const side = Math.abs(Math.cos(a));
    const len = 4.5 + 9.5 * r() * r() + (isGlow ? 3 : 0);
    const r1 = rr + 0.35 + (0.5 + 0.9 * side) * r();
    const r2 = rr + 0.2 + (0.6 + 1.8 * side) * r();
    const a2 = a + (r() - 0.5) * 0.55;
    (isGlow ? glow : core).add(polar(a, rr * 0.93, d0), polar((a + a2) / 2, r1, d0 + len * 0.42), polar(a2, r2, d0 + len), {
      ...common(), width: isGlow ? 0.34 + 0.2 * r() : 0.09 + 0.15 * r(), amp: 0.3 + 0.65 * r(), kind: 0, head: d0 < 2.4 ? 1 : 0,
    });
  }
  for (const s of [-1, 1]) {
    // brow flames
    for (let i = 0; i < 22; i++) {
      const p0 = [s * (1.0 + r() * 0.95), 1.45 + r() * 0.25, -2.4 + r() * 1.6];
      (i < 16 ? core : glow).add(p0, [s * (2.0 + r() * 0.9), 2.2 + r() * 0.8, p0[2] + 1.8], [s * (2.4 + r() * 1.4), 2.0 + r() * 1.4, p0[2] + 4.5 + r() * 3], {
        ...common(), width: i < 16 ? 0.09 + r() * 0.08 : 0.3, amp: 0.2 + r() * 0.4, kind: 4, head: 1,
      });
    }
    // cheek flames
    for (let i = 0; i < 34; i++) {
      const p0 = [s * (1.75 + r() * 0.2), -1.0 + r() * 1.3, -0.6 + r() * 1.8];
      (i < 26 ? core : glow).add(p0, [s * (2.9 + r()), p0[1] - 0.5 + r() * 0.6, p0[2] + 2.2], [s * (2.8 + r() * 1.8), p0[1] - 0.9 + r() * 1.5, p0[2] + 4.5 + r() * 4], {
        ...common(), width: i < 26 ? 0.1 + r() * 0.1 : 0.38, amp: 0.25 + r() * 0.5, kind: i % 3 ? 1 : 3, head: 1,
      });
    }
  }
  // beard
  for (let i = 0; i < 80; i++) {
    const x = (r() - 0.5) * 2.2, d0 = -4.6 + r() * 5.4;
    const len = 2.5 + r() * 5;
    (i < 66 ? core : glow).add([x * 0.8, -1.35 - 0.3 * r(), d0], [x * 1.3, -2.5 - r(), d0 + len * 0.4], [x * 1.7 + (r() - 0.5), -2.4 - r() * 1.8, d0 + len], {
      ...common(), width: i < 66 ? 0.07 + r() * 0.1 : 0.3, amp: 0.2 + r() * 0.35, kind: 1, head: 1, jaw: 1,
    });
  }
  // flame tufts at elbows and wrists
  for (const L of LEGS) {
    const s = L.s, el = legSide(L, L.hind ? 3 : 2), wr = legSide(L, 4);
    for (let i = 0; i < 40; i++) {
      const wrist = i > 25, root = wrist ? wr : el;
      const p0 = [root[0] - s * 0.1, root[1] + 0.4 * r(), root[2] + 0.5 * r()];
      const len = (wrist ? 3.2 : 6.0) + r() * 4.5;
      (i % 4 === 3 ? glow : core).add(p0, [p0[0] + s * (0.2 + r() * 0.8), p0[1] + r() * 1.5, p0[2] + len * 0.4], [p0[0] + s * (r() - 0.4) * 1.8, p0[1] + (r() - 0.3) * 3.0, p0[2] + len], {
        ...common(), width: i % 4 === 3 ? 0.55 : 0.11 + r() * 0.18, amp: 0.25 + r() * 0.5, kind: 3, leg: [legSide(L, 0)[1], legSide(L, 0)[2], L.phase, wrist ? 0.95 : 0.45],
      });
    }
  }
  // tail plume
  for (let i = 0; i < 340; i++) {
    const d0 = 85 + r() * 13, a = r() * TAU, len = 3.5 + r() * r() * 8;
    const rr = radius(d0) * 0.8;
    const isGlow = i >= 280;
    (isGlow ? glow : core).add(polar(a, rr, d0), polar(a + (r() - 0.5) * 0.8, rr + 1.1 + r() * 1.8, d0 + len * 0.4), polar(a + (r() - 0.5) * 1.4, 0.3 + r() * 3.0, d0 + len), {
      ...common(), width: isGlow ? 0.8 : 0.14 + r() * 0.28, amp: 0.5 + r() * 1.2, kind: 6,
    });
  }
  // the mane runs on down the neck and over the shoulders
  for (let i = 0; i < 280; i++) {
    const d0 = 4 + 23 * Math.pow(r(), 1.3);
    const a = Math.PI / 2 + (r() - 0.5) * (d0 < 11 ? 2.8 : 1.8), [x0, y0] = section(d0, a), rr = Math.hypot(x0, y0);
    const len = 3.0 + 7.5 * r() * r() + 1.5, a2 = a + (r() - 0.5) * 0.5 + (Math.PI / 2 - a) * 0.15;
    const isGlow = i >= 245;
    (isGlow ? glow : core).add(polar(a, rr * 0.95, d0), polar((a + a2) / 2, rr + 0.5 + 1.1 * r(), d0 + len * 0.42), polar(a2, rr + 0.5 + 2.2 * r(), d0 + len), {
      ...common(), width: isGlow ? 0.4 + 0.25 * r() : 0.07 + 0.13 * r(), amp: 0.3 + 0.6 * r(), kind: r() < 0.72 ? 0 : 3, segs: 22,
    });
  }
  // long ribbons of light trailing off the crest, so that the silhouette burns at a distance
  for (let i = 0; i < 30; i++) {
    const d0 = 12 + i * 2.7 + r() * 2, y0 = surfTop(Math.min(d0, 95)), len = 7 + r() * 8;
    glow.add([0, y0 + 0.2, d0], [(r() - 0.5) * 1.6, y0 + 1.8 + r() * 2.0, d0 + len * 0.45], [(r() - 0.5) * 3.2, y0 + 1.5 + r() * 2.6, d0 + len], {
      ...common(), width: 0.35 + 0.35 * r(), amp: 0.4 + 0.6 * r(), kind: i % 3 === 0 ? 5 : 3,
    });
  }
  // small tufts down the whole spine line so the silhouette feathers
  for (let i = 0; i < 260; i++) {
    const d0 = 10 + r() * 78, s = r() < 0.5 ? -1 : 1, a = Math.PI / 2 + s * (0.25 + r() * 1.5);
    const rr = radius(d0);
    core.add(polar(a, rr * 0.96, d0), polar(a, rr + 0.35 + r() * 0.4, d0 + 1.2), polar(a + (r() - 0.5) * 0.3, rr + 0.1 + r() * 0.9, d0 + 2.2 + r() * 2.4), {
      ...common(), width: 0.05 + r() * 0.07, amp: 0.15 + r() * 0.25, kind: 0, segs: 14,
    });
  }
  // spirit wisps winding around the body
  for (let i = 0; i < 16; i++) {
    const d0 = 4 + i * 6.1 + r() * 4, len = 16 + r() * 14;
    glow.add([0, 0, d0], [0, 0, d0 + len * 0.5], [0, 0, d0 + len], {
      phase: r() * TAU, freq: 6, speed: 4, width: 0.5 + r() * 0.6, amp: 0.4, kind: 5, helix: 5.8 + r() * 1.6, segs: 72,
    });
  }
  faceHair(core);
}

/** Fine hair for the close-ups: jowl mane, beard and nape, drawn after everything else so older locks keep their places. */
function faceHair(core) {
  const r = rng(61);
  const common = () => ({ phase: r() * 20, freq: 6 + r() * 6, speed: 7 + r() * 4, head: 1, segs: 26 });
  for (const s of [-1, 1]) {
    for (let i = 0; i < 140; i++) {                       // jowl mane, in clumps
      const q = Math.floor(r() * 11) / 10, y = lerp(-1.5, 0.85, q) + (r() - 0.5) * 0.18, d = -0.3 + 0.8 * Math.sin(q * 2.6) + r() * 0.8;
      const len = 1.4 + 2.8 * r(), rise = lerp(-0.5, 0.8, q);
      core.add([s * 1.52, y, d], [s * (2.1 + 0.4 * r()), y + rise * 0.15, d + len * 0.45], [s * (2.15 + 0.7 * r()), y + rise + (r() - 0.5) * 0.3, d + len], {
        ...common(), width: 0.014 + 0.028 * r(), amp: 0.08 + 0.28 * r(), kind: q > 0.55 || r() < 0.4 ? 0 : r() < 0.5 ? 3 : 1,
      });
    }
    for (let i = 0; i < 24; i++) {                        // moustache, off the whisker pads
      const x = s * (0.80 + 0.12 * r()), y = 0.0 - 0.2 * r(), d = -5.95 + 0.75 * r(), len = 0.45 + 0.8 * r();
      core.add([x * 0.92, y, d], [x + s * (0.45 + 0.35 * r()), y - 0.05 - 0.2 * r(), d + len * 0.3], [x + s * (0.75 + 0.7 * r()), y - 0.02 - 0.3 * r(), d + len], {
        ...common(), width: 0.007 + 0.013 * r(), amp: 0.04 + 0.12 * r(), kind: 1,
      });
    }
    for (let i = 0; i < 40; i++) {                        // beard
      const d = -5.0 + Math.floor(r() * 9) * 0.55 + r() * 0.18, x = s * JW(d) * (0.15 + 0.6 * r()), y = JB(d) * 0.94, len = 0.9 + 2.2 * r();
      core.add([x, y, d], [x * 1.2, y - 0.55 - 0.4 * r(), d + len * 0.45], [x * 1.4 + (r() - 0.5) * 0.4, y - 0.4 - r() * 0.9, d + len], {
        ...common(), width: 0.012 + 0.024 * r(), amp: 0.06 + 0.2 * r(), kind: 1, jaw: 1,
      });
    }
    for (let i = 0; i < 70; i++) {                        // from behind the brows over the nape
      const x = s * (0.45 + 1.1 * r()), d = -0.8 + 1.8 * r(), y = 1.78 - Math.abs(x) * 0.28 + 0.1 * r(), len = 2.2 + 4.0 * r();
      core.add([x, y, d], [x * 1.25, y + 0.5 + 0.5 * r(), d + len * 0.45], [x * 1.45, y + 0.3 + r() * 0.9, d + len], {
        ...common(), width: 0.02 + 0.04 * r(), amp: 0.1 + 0.35 * r(), kind: 0,
      });
    }
  }
}

// ------------------------------------------------------------------------------------------ embers
function buildEmbers(count) {
  const r = rng(77);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const a = new Float32Array(count * 4), b = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const d0 = 1 + r() * 105;
    a.set([r(), r(), d0, r()], i * 4);
    b.set([r(), r(), radius(Math.min(d0, 97)), r()], i * 4);
  }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(b, 4));
  g.instanceCount = count;
  return g;
}

const EMBER_VERT = /* glsl */`
${SPINE_GLSL}
attribute vec4 aA, aB;
varying vec2 vQ;
varying vec3 vCol;
void main() {
  float period = mix(0.8, 2.4, aA.x);
  float age = fract(uT / period + aA.y) * period, k = age / period;
  float ang = aA.w * 6.2831 + age * (aB.x - 0.5) * 5.0;
  float rad = aB.z * 1.02 + 0.1 + age * mix(0.5, 2.6, aB.y);
  float d = aA.z + age * mix(5.0, 24.0, aB.w);
  vec3 P, R, U; spineAt(d, P, R, U);
  vec3 w = P + R * (cos(ang) * rad) + U * (sin(ang) * rad + age * 0.7);
  float big = pow(fract(aA.x * 13.7 + aB.x * 3.1), 4.0);
  float size = mix(0.035, 0.17, big) * (1.0 - 0.55 * k);
  vec4 mv = viewMatrix * vec4(w, 1.0);
  float dist = -mv.z;
  size = max(size, dist * 0.0006);
  mv.xy += position.xy * size;
  gl_Position = projectionMatrix * mv;
  vQ = position.xy;
  float tw = 0.65 + 0.35 * sin(uT * 23.0 + aA.w * 60.0);
  float alpha = smoothstep(0.0, 0.1, k) * (1.0 - k) * smoothstep(4.0, 11.0, dist) * tw;
  vCol = (fract(aB.y * 9.3) > 0.42 ? vec3(4.5, 2.2, 0.35) : vec3(0.35, 2.6, 4.2)) * alpha;
}`;
const EMBER_FRAG = /* glsl */`
varying vec2 vQ;
varying vec3 vCol;
void main() {
  float r2 = dot(vQ, vQ);
  if (r2 > 1.0) discard;
  gl_FragColor = vec4(vCol * exp(-r2 * 3.5), 1.0);
}`;

// ------------------------------------------------------------------------------------------ the pearl's halo
const HALO_VERT = /* glsl */`
${SPINE_GLSL}
uniform vec3 uPearl;
varying vec2 vQ;
varying vec3 vW;
varying float vNear;
void main() {
  float anchor = ${PEARL_C[2].toFixed(4)};
  vec3 P, R, U; spineAt(anchor, P, R, U);
  vW = P + R * uPearl.x + U * uPearl.y - cross(U, R) * (uPearl.z - anchor);
  vec4 mv = viewMatrix * vec4(vW, 1.0);
  float dist = length(mv.xyz);
  mv.xyz -= normalize(mv.xyz) * min(3.5, dist * 0.4);
  float size = max(7.0, dist * 0.018) * smoothstep(5.0, 16.0, dist);
  vNear = mix(0.55, 1.0, smoothstep(25.0, 120.0, dist));
  mv.xy += position.xy * size;
  vQ = position.xy;
  gl_Position = projectionMatrix * mv;
}`;
const HALO_FRAG = /* glsl */`
${COMMON_GLSL}
uniform float uT, uRoar, uBreath;
varying vec2 vQ;
varying vec3 vW;
varying float vNear;
void main() {
  float r = length(vQ);
  if (r > 1.0) discard;
  float a = atan(vQ.y, vQ.x);
  vec2 ring = vec2(cos(a), sin(a));
  float flick = noise3(vec3(ring * 3.0, r * 5.0 - uT * 4.0));
  float glow = exp(-r * 5.5);
  float rays = pow(noise3(vec3(ring * 5.5, r * 2.0 - uT * 2.5)), 4.0) * exp(-r * 3.2);
  vec3 col = vec3(1.0, 0.44, 0.07) * glow * (0.25 + 0.7 * flick) + vec3(1.0, 0.55, 0.1) * rays * 1.2
    + vec3(0.1, 0.65, 0.95) * exp(-pow((r - 0.3) / 0.09, 2.0)) * 0.07 * (0.4 + flick);
  // from far off the pearl is one bright, flickering star under the dragon's chin
  float farP = smoothstep(55.0, 140.0, length(cameraPosition - vW));
  col += farP * (vec3(3.2, 2.4, 1.2) * exp(-r * r * 70.0) + vec3(1.2, 0.5, 0.08) * exp(-r * r * 12.0) * (0.7 + 0.5 * flick));
  // close up the corona stays off the ball itself, so that the fire inside it keeps its depth
  col *= mix(mix(0.25, 1.0, smoothstep(0.08, 0.34, r)), 1.0, farP);
  col *= (1.0 - smoothstep(0.65, 1.0, r)) * (1.0 - hazeAmount(cameraPosition, vW)) * (1.0 + uRoar * 0.5) * vNear * (0.72 + 0.65 * uBreath);
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------------------------------ distant aura
// Soft lights just BEHIND the spine, faded in only at long range: the body hides their cores, so what shows
// is a luminous fringe that keeps the far dragon a glowing serpent against rock, city and cloud.
function buildAura() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const a = [];
  for (let d = 0, k = 0; d < 112; d += 2.6, k++) a.push(d, radius(Math.min(d, 96)), k % 3 === 2 ? 1 : 0);
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(new Float32Array(a), 3));
  g.instanceCount = a.length / 3;
  return g;
}
const AURA_VERT = /* glsl */`
${SPINE_GLSL}
attribute vec3 aA;
varying vec2 vQ;
varying vec3 vCol, vW;
uniform float uSurge;
void main() {
  vec3 P, R, U; spineAt(aA.x, P, R, U);
  vW = P;
  vec4 mv = viewMatrix * vec4(P, 1.0);
  float dist = length(mv.xyz);
  float far = smoothstep(70.0, 240.0, dist);
  mv.xyz += normalize(mv.xyz) * aA.y * 1.2;
  mv.xy += position.xy * (aA.y * 1.5 + 4.5) * step(0.001, far);
  vQ = position.xy;
  float pulse = 0.8 + 0.5 * pow(0.5 + 0.5 * sin(aA.x * 0.21 - uT * 5.2), 4.0) + 1.3 * exp(-pow((aA.x - uSurge) / 8.0, 2.0));
  vCol = (aA.z > 0.5 ? vec3(0.04, 0.40, 0.70) : vec3(0.85, 0.38, 0.05)) * far * pulse * (aA.x < 90.0 ? 1.0 : 0.6);
  gl_Position = projectionMatrix * mv;
}`;
const AURA_FRAG = /* glsl */`
${COMMON_GLSL}
varying vec2 vQ;
varying vec3 vCol, vW;
void main() {
  float r2 = dot(vQ, vQ);
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 4.5) * (1.0 - r2);
  gl_FragColor = vec4(vCol * a * 0.3 * (1.0 - hazeAmount(cameraPosition, vW)), 1.0);
}`;

// ------------------------------------------------------------------------------------------ the performance
// What the dragon does with its eyes, face and body: pure functions of the clocks and frame.perf. Two clocks:
// T = film seconds (eyes, blinks, ears, breath: slow motion must not slow a glance), t = world seconds (the
// body), and a blend of the two for hair and gait so that they stay alive through bullet time.
const timetable = (seed, from, to, gapMin, gapMax) => {
  const r = rng(seed), out = [];
  for (let t = from; t < to; t += gapMin + (gapMax - gapMin) * r()) out.push({ t, a: r(), b: r(), c: r() });
  return out;
};
const lastAt = (list, T) => {
  let lo = 0, hi = list.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (list[m].t <= T) lo = m; else hi = m - 1; }
  return lo;
};
// where the eyes rest between darts, in units of their range. The first looks are small ones, so that the
// awakening's own directed glances (perf.gaze) read cleanly.
const LOOKS = [
  ...[[-9, -0.3, -0.2], [2.65, 0.22, 0.08], [3.55, -0.12, 0.16], [4.4, 0.1, -0.08], [5.55, -0.35, 0.14]].map(([t, x, y]) => ({ t, x, y })),
  ...timetable(901, 6.0, 240, 0.55, 1.9).map(k => {
    const a = k.a * Math.PI * 2, r = k.c < 0.25 ? 0.15 : 0.5 + 0.5 * k.b;
    return { t: k.t, x: Math.cos(a) * r, y: Math.sin(a) * r * 0.8 };
  }),
];
const MICRO = timetable(902, -9, 240, 0.22, 0.75).map(k => ({ t: k.t, x: k.a * 2 - 1, y: k.b * 2 - 1 }));
const BLINKS = timetable(903, 12.4, 240, 4.0, 7.0);
const FLICKS = [{ t: 6.3 }, ...timetable(904, 15, 240, 8, 14)];       // the nictitating membrane on its own
const EARS = [timetable(905, 0.8, 240, 2.2, 5.5), timetable(906, 2.1, 240, 2.2, 5.5)];
const dart = (list, T, dur) => {                    // a saccade: fast, then dead still
  const i = lastAt(list, T), a = list[Math.max(0, i - 1)], b = list[i], k = smooth(0, dur, T - b.t);
  return [lerp(a.x, b.x, k), lerp(a.y, b.y, k)];
};
const earFlick = (list, T) => {
  const k = list[lastAt(list, T)], s = T - k.t;
  return s < 0 || s > 0.9 ? 0 : Math.exp(-s * 6) * Math.sin(s * 24) * (0.45 + 0.4 * k.a);
};

function act(frame, roar) {
  const t = frame.t, T = frame.filmT ?? t, p = frame.perf || {}, q = frame.perfLag || p;
  const v = (o, k) => o[k] || 0;
  const open = clamp(frame.eyeOpen ?? 1, 0, 1);
  const snarl = clamp(v(p, 'snarl'), 0, 1), jaw = clamp(v(p, 'jaw'), 0, 1);
  const look = clamp(v(p, 'lookLens'), 0, 1), lockOn = clamp(look - clamp(v(q, 'lookLens'), 0, 1), 0, 1);
  const wy = (v(p, 'yaw') - v(q, 'yaw')) * 4, wp = (v(p, 'pitch') - v(q, 'pitch')) * 4;     // head turn rate, rad/s

  // eyes: perf.gaze steers, saccades keep them alive around it
  const gz = p.gaze || [0, 0], sacc = dart(LOOKS, T, 0.075), micro = dart(MICRO, T, 0.045);
  const directed = smooth(0.05, 0.5, Math.hypot(gz[0], gz[1]));
  const gazeX = clamp(gz[0] * 0.46 + sacc[0] * lerp(0.35, 0.13, directed) + micro[0] * 0.02, -0.52, 0.52);
  const gazeY = clamp(gz[1] * 0.35 + sacc[1] * lerp(0.28, 0.09, directed) + micro[1] * 0.014, -0.33, 0.35);

  // blinks: quick, never while the eye is still opening or during a roar
  const bt = T - BLINKS[lastAt(BLINKS, T)].t;
  let blink = bt < 0 ? 0 : smooth(0, 0.07, bt) * (1 - smooth(0.1, 0.23, bt));
  blink *= smooth(0.97, 0.995, open) * (1 - smooth(0.15, 0.3, roar));
  const ft = T - FLICKS[lastAt(FLICKS, T)].t;
  let nict = ft < 0 ? 0 : smooth(0, 0.09, ft) * (1 - smooth(0.13, 0.3, ft));
  if (frame.filmT !== undefined) nict = Math.max(nict, 1 - smooth(1.8, 2.5, T));        // it draws back as the eye first opens

  // pupil: dilated at rest, a slit when it locks on or flares in anger
  let pupil = 0.125 + 0.016 * Math.sin(T * 1.3) + 0.01 * Math.sin(T * 3.1 + 1);
  pupil = lerp(pupil, 0.072, look);
  pupil = lerp(pupil, 0.048, clamp(Math.max(snarl, roar), 0, 1));
  pupil -= 0.04 * lockOn;
  if (frame.filmT !== undefined) pupil = lerp(0.20, pupil, smooth(1.8, 3.6, T));        // the first light after waking
  pupil = lerp(0.18, pupil, smooth(0.2, 1.0, open));                                    // wide in the dark behind the lids
  pupil = clamp(pupil, 0.042, 0.2);

  // brows: raised with interest, drawn down in anger
  const idleBrow = 0.22 * Math.max(0, Math.sin(T * 0.83 + 1.0) * Math.sin(T * 0.37 + 2.0));
  const curious = clamp(0.55 * look + 1.1 * lockOn + 1.8 * Math.abs(v(p, 'roll')) + 0.7 * Math.max(0, v(p, 'pitch')) + idleBrow, 0, 1) * (1 - Math.max(snarl, roar));
  const frown = clamp(Math.max(snarl, roar * 0.85), 0, 1);

  // breath, in film time so that it never stops
  const phase = T / 3.8 + 0.07 * Math.sin(T * 0.43);
  const breath = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
  const sniffT = (T + 2.0) % 7.3, sniff = sniffT < 0.6 ? Math.max(0, Math.sin(sniffT * Math.PI * 2 / 0.3)) * (1 - sniffT / 0.6) : 0;

  const wind = clamp(((frame.speed ?? 150) - 90) / 220, 0, 1);
  const ears = [0, 1].map(i => earFlick(EARS[i], T) + 0.55 * snarl + 0.5 * roar + 0.18 * wind - 0.16 * curious);
  return {
    T, hair: t + (frame.filmT === undefined ? t * 0.25 : T * 0.3), gait: t * 2.4 + T * 0.45,
    gazeX, gazeY, look, microX: micro[0] * 0.05, microY: micro[1] * 0.035,
    leadX: clamp(wy * 0.4, -0.2, 0.2), leadY: clamp(wp * 0.35, -0.13, 0.13),
    lid: open * (1 - blink), nict, pupil,
    lidUp: -0.2 * frown + 0.55 * gazeY + 0.07 * curious, lidLo: 0.11 * frown + 0.34 * gazeY - 0.025 * curious,
    curious, frown, snarl, jaw, breath,
    flare: 0.10 * (breath - 0.35) + 0.24 * snarl + 0.17 * roar + 0.12 * sniff,
    earR: ears[0], earL: ears[1], wind,
    // follow-through: where the head was a moment ago, relative to where it is (radians, exaggerated)
    trail: ['yaw', 'pitch', 'roll'].map(k => clamp((v(q, k) - v(p, k)) * 1.7, -0.42, 0.42)),
    surge: ((T * 34) % 205) - 25,                    // a pulse of light that runs down the spine
  };
}

// ------------------------------------------------------------------------------------------ module
export async function create(ctx) {
  const { scene } = ctx;
  const spineData = new Float32Array(SN * 3 * 4);
  const spineTex = new THREE.DataTexture(spineData, SN, 3, THREE.RGBAFormat, THREE.FloatType);
  spineTex.minFilter = spineTex.magFilter = THREE.NearestFilter;
  spineTex.generateMipmaps = false;
  spineTex.needsUpdate = true;

  const num = () => ({ value: 0 }), vec2 = () => ({ value: new THREE.Vector2() });
  const shared = { uSpine: { value: spineTex }, uT: num(), uJaw: { value: 0.1 }, uPitch: num(), uRoar: num(), uLid: { value: 1 }, uTuck: vec2(), uPearl: { value: new THREE.Vector3() }, uPhase: { value: 0.5 },
    uHT: num(), uFT: num(), uGait: num(), uGaze: vec2(), uLead: vec2(), uMicro: vec2(), uLook: num(), uPupil: { value: 0.1 }, uNict: num(), uLidAdj: vec2(), uBrow: vec2(),
    uSnarl: num(), uFlare: num(), uEar: vec2(), uBreath: num(), uTrail: { value: new THREE.Vector3() }, uWind: num(), uWhip: { value: 1 }, uSurge: num() };
  const U = () => ({ ...commonUniforms(), ...shared });
  const material = (vert, frag, extra = {}) => new THREE.ShaderMaterial({ uniforms: U(), vertexShader: vert, fragmentShader: frag, ...extra });

  const B = new Builder();
  buildBody(B);
  buildPlates(B);
  buildFins(B);
  buildMane(B);
  buildLegs(B);
  buildPearl(B);
  const skin = new THREE.Mesh(B.build(), material(SKIN_VERT, SKIN_FRAG, { side: THREE.DoubleSide }));
  skin.customDepthMaterial = material(SKIN_VERT, depthFrag([10, 11]), { side: THREE.DoubleSide });
  skin.castShadow = true;

  const face = new THREE.Mesh(buildHead(), material(HEAD_VERT, HEAD_FRAG, { side: THREE.DoubleSide }));
  face.customDepthMaterial = material(HEAD_VERT, depthFrag([MAT.LOCK]), { side: THREE.DoubleSide });
  face.castShadow = true;

  const core = strands(34), glow = strands(30);
  buildStrands(core, glow);
  const hair = new THREE.Mesh(core.build(), material(RIBBON_VERT, RIBBON_FRAG_CORE, { side: THREE.DoubleSide }));
  const additive = { side: THREE.DoubleSide, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
  const aura = new THREE.Mesh(glow.build(), material(RIBBON_VERT, RIBBON_FRAG_GLOW, additive));
  const embers = new THREE.Mesh(buildEmbers(4200), material(EMBER_VERT, EMBER_FRAG, additive));
  const haloGeo = new THREE.BufferGeometry();
  haloGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  haloGeo.setIndex([0, 1, 2, 0, 2, 3]);
  const halo = new THREE.Mesh(haloGeo, material(HALO_VERT, HALO_FRAG, additive));
  const mist = new THREE.Mesh(buildAura(), material(AURA_VERT, AURA_FRAG, additive));
  const bodyFire = new THREE.Mesh(onlyMaterials(skin.geometry, [10, 11]), material(SKIN_VERT, flameGlowFrag(10), additive));
  const headFire = new THREE.Mesh(onlyMaterials(face.geometry, [MAT.LOCK]), material(HEAD_VERT, flameGlowFrag(MAT.LOCK), additive));
  bodyFire.renderOrder = headFire.renderOrder = 4;
  for (const m of [skin, face, hair, bodyFire, headFire, aura, embers, halo, mist]) { m.frustumCulled = false; scene.add(m); }
  hair.renderOrder = 1; mist.renderOrder = 5; aura.renderOrder = 6; embers.renderOrder = 7; halo.renderOrder = 8;

  const roars = choreo.cues().roars;
  const roarAt = t => roars.reduce((v, r) => Math.max(v, smooth(r - 0.12, r + 0.28, t) * (1 - smooth(r + 0.9, r + 1.55, t))), 0);

  const P = new Float64Array(SN * 3), UP = new Float64Array(SN * 3);
  const i0 = Math.round(-D0 / DS);                     // sample nearest d = 0

  function updateSpine(frame) {
    const t = frame.t, hs = frame.headS;
    const amp = choreo.undulationAt(hs);
    const cam = frame.camPos;
    for (let i = i0; i < SN; i++) {
      const d = Math.max(0, D0 + i * DS);
      const sp = choreo.spineAt(t, d, hs, amp);     // the same pose the cameras aim with
      let [x, y, z] = sp.p;
      // never let the body crowd the lens
      const vx = x - cam[0], vy = y - cam[1], vz = z - cam[2];
      const dist = Math.hypot(vx, vy, vz), m = radius(d) + 4.4;
      if (!frame.noPush && dist < m * 3) {
        const nd = Math.sqrt(dist * dist + m * m * Math.exp(-(dist * dist) / (m * m)));
        const k = nd / Math.max(dist, 0.01);
        x = cam[0] + vx * k; y = cam[1] + vy * k; z = cam[2] + vz * k;
      }
      P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
      UP[i * 3] = sp.up[0]; UP[i * 3 + 1] = sp.up[1]; UP[i * 3 + 2] = sp.up[2];
    }
    // the performance: the neck bends so that the head can turn, nod and tilt away from the flight line
    const perf = frame.perf, bent = perf ? choreo.bentNeck(t, perf, hs, amp) : null;
    if (bent) {
      for (let i = i0; i < SN; i++) {
        const x = Math.max(0, D0 + i * DS) / bent.step, j = Math.floor(x), f = x - j;
        if (j >= bent.pts.length - 1) break;
        for (let k = 0; k < 3; k++) {
          P[i * 3 + k] = bent.pts[j][k] + (bent.pts[j + 1][k] - bent.pts[j][k]) * f;
          UP[i * 3 + k] = bent.ups[j][k] + (bent.ups[j + 1][k] - bent.ups[j][k]) * f;
        }
      }
    }
    // straight, rigid run ahead of d = 0 so that the head keeps its shape
    const a = i0 * 3, b = (i0 + Math.round(3 / DS)) * 3;
    const T0 = bent ? bent.head.f : choreo.vnorm([P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]]);
    for (let i = 0; i < i0; i++) {
      const d = D0 + i * DS - (D0 + i0 * DS);
      for (let k = 0; k < 3; k++) { P[i * 3 + k] = P[a + k] - T0[k] * d; UP[i * 3 + k] = bent ? bent.head.u[k] : UP[a + k]; }
    }
    const span = Math.round(1.2 / DS);
    for (let i = 0; i < SN; i++) {
      const p = Math.max(0, i - span) * 3, q = Math.min(SN - 1, i + span) * 3;
      let tx = P[p] - P[q], ty = P[p + 1] - P[q + 1], tz = P[p + 2] - P[q + 2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      let ux = UP[i * 3], uy = UP[i * 3 + 1], uz = UP[i * 3 + 2];
      const k = ux * tx + uy * ty + uz * tz;
      ux -= tx * k; uy -= ty * k; uz -= tz * k;
      const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
      const rx = ty * uz - tz * uy, ry = tz * ux - tx * uz, rz = tx * uy - ty * ux;
      let o = i * 4;
      spineData[o] = P[i * 3]; spineData[o + 1] = P[i * 3 + 1]; spineData[o + 2] = P[i * 3 + 2]; spineData[o + 3] = 1;
      o = (SN + i) * 4; spineData[o] = rx; spineData[o + 1] = ry; spineData[o + 2] = rz;
      o = (2 * SN + i) * 4; spineData[o] = ux; spineData[o + 1] = uy; spineData[o + 2] = uz;
    }
    spineTex.needsUpdate = true;
  }

  const GLOW_AT = [-2, 10, 22, 35, 48, 62, 76, 92];
  const spinePos = (d, row = 0) => { const i = (row * SN + Math.round((d - D0) / DS)) * 4; return [spineData[i], spineData[i + 1], spineData[i + 2]]; };
  // how far the limbs fold: well back over the water, a little between the street facades
  function updateTuck(t) {
    const street = smooth(12.9, 13.8, t) * (1 - smooth(22.8, 24.4, t));
    const at = d => {
      const p = spinePos(d);
      const water = p[2] < choreo.WORLD.quayZ + 40 ? 0.72 * (1 - smooth(9, 24, p[1])) : 0;      // claws still rake the surface
      return Math.max(water, 0.24 * street, 0.04);
    };
    // as it surges away from the bullet-time lens it gathers its fore claws, clearing the glass
    const gather = smooth(15.9, 16.35, t) * (1 - smooth(17.0, 17.5, t));
    shared.uTuck.value.set(Math.max(at(18), gather), at(54));
  }
  // the same motion legAnim() gives the paw that holds the pearl
  function updatePearl() {
    const L = LEGS[0], piv = legSide(L, 0), tk = shared.uTuck.value.x, gait = shared.uGait.value;
    const ph = gait + L.phase, free = Math.max(0, 1 - 1.8 * tk), hang = piv[1] - PEARL_C[1];
    let x = PEARL_C[0] - 1.2 * tk, y = PEARL_C[1] + hang * 0.7 * tk, z = PEARL_C[2] + Math.max(hang, 0) * 0.8 * tk;
    const sw = (0.15 * Math.sin(ph) + 0.045 * Math.sin(ph * 2 + 0.9)) * free, c = Math.cos(sw), s = Math.sin(sw);
    const ry = y - piv[1], rz = z - piv[2];
    y = piv[1] + ry * c + rz * s + Math.cos(ph - 1.1) * 0.8 * free;
    z = piv[2] - ry * s + rz * c + Math.sin(ph - 1.1) * 1.0 * free;
    x += Math.sin(ph * 0.5 + L.phase) * 0.5 * free;
    shared.uPearl.value.set(x, y, z);
  }

  return {
    update(frame) {
      const t = frame.t;
      // the camera's roar, or the dragon's own calls (src/vocals.js): jaw, tongue, whiskers and glow answer both
      const roar = Math.max(frame.roar ?? roarAt(t), (frame.perf?.voice || 0) * 0.9);
      shared.uT.value = t;
      // the pipeline jitters the lens before each sub-frame (a Halton sequence): it doubles as the veil phase
      shared.uPhase.value = (ctx.camera?.view?.offsetX ?? 0) + 0.5;
      shared.uRoar.value = roar;
      const A = act(frame, roar);
      shared.uFT.value = A.T; shared.uHT.value = A.hair; shared.uGait.value = A.gait;
      shared.uGaze.value.set(A.gazeX, A.gazeY); shared.uLead.value.set(A.leadX, A.leadY); shared.uMicro.value.set(A.microX, A.microY);
      shared.uLook.value = A.look; shared.uPupil.value = A.pupil; shared.uNict.value = A.nict; shared.uLid.value = A.lid;
      shared.uLidAdj.value.set(A.lidUp, A.lidLo); shared.uBrow.value.set(A.curious, A.frown);
      shared.uSnarl.value = Math.max(A.snarl, roar * 0.7); shared.uFlare.value = A.flare; shared.uEar.value.set(A.earR, A.earL);
      shared.uBreath.value = A.breath; shared.uTrail.value.set(...A.trail); shared.uWind.value = A.wind; shared.uSurge.value = A.surge;
      shared.uWhip.value = clamp(choreo.undulationAt(frame.headS) / 3, 0.4, 1);
      // the jaw rides the breath; perf.jaw pants or bites on top of it; the roar opens it wide
      shared.uJaw.value = 0.07 + 0.045 * A.breath + 0.36 * A.jaw + 0.05 * A.snarl + roar * (0.74 + 0.035 * Math.sin(t * 41));
      // the idle nod waits until after the cold open, so that the eye close-up stays dead on its mark
      // (the director's cut moves the whole head through frame.perf; the one-take version keeps its idle nod)
      shared.uPitch.value = (frame.perf ? 0 : 0.05 * Math.sin(t * 1.9) * smooth(1.3, 3.0, t)) + roar * 0.2;
      updateSpine(frame);
      updateTuck(t);
      updatePearl();
      const glowPos = uniforms.uDragonGlowPos.value;
      for (let k = 0; k < 8; k++) {
        const i = Math.round((GLOW_AT[k] - D0) / DS) * 4;
        const w = 2.1 + 0.5 * Math.sin(t * 4.3 + k * 1.7) + roar * (k < 2 ? 3.5 : 1.0);
        glowPos[k].set(spineData[i], spineData[i + 1], spineData[i + 2], w);
      }
      // one of the gold lights belongs to the pearl
      const pl = shared.uPearl.value, p = spinePos(PEARL_C[2]), R = spinePos(PEARL_C[2], 1), Up = spinePos(PEARL_C[2], 2);
      const Tn = choreo.vcross(Up, R), back = pl.z - PEARL_C[2];
      const g = [0, 1, 2].map(i => p[i] + R[i] * pl.x + Up[i] * pl.y - Tn[i] * back);
      glowPos[1].set(g[0], g[1], g[2], 3.1 + 1.4 * A.breath + 0.5 * Math.sin(A.T * 7.0) + roar * 2.0);       // the pearl's heartbeat
    },
  };
}
