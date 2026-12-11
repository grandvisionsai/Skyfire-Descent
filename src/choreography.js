// Flight path, timing, camera, world layout and event cues for "Skyfire Descent".
// Pure JS (no three.js) so the picture (browser) and the soundtrack (node) share one truth.
// Units: metres, seconds. +Y up. The flight heads mostly towards -Z, into the sunset.

export const DURATION = 54;
export const FPS = 60;
export const DRAGON_LENGTH = 100;      // nose to tail tip
export const DRAGON_RADIUS = 3.2;      // thickest body radius (legs/fins/antlers reach ~6.5 m)

// ---------------------------------------------------------------- small vector kit
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, k) => a + (b - a) * k;
const lerp3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export { add as vadd, sub as vsub, mul as vmul, dot as vdot, cross as vcross, len as vlen, norm as vnorm, lerp, lerp3, clamp, smooth };

export const SUN_DIR = norm([0.16, 0.2, -1]);   // low golden sun, slightly right of the flight line

// ---------------------------------------------------------------- world layout (all modules obey this)
export const WORLD = {
  cliffHeight: 1600,           // plateau top ("mile-high cliffs")
  nearCliffZ: 3300,            // face of the near (start) cliff; plateau lies at z > 3300
  farCliffZ: -1600,            // face of the far cliff; plateau lies at z < -1600
  sideCliffX: 2300,            // basin side walls at |x| ~ this, plateau beyond
  sunGap: { x0: 60, x1: 620 }, // gorge cut through the far cliff (floor = water, y=0) so the sunset shines through
  // karst rock pillars standing in the basin (base y = 0 in the harbour, 24 in the lower city), temples on top
  pillars: [
    { x: -900, z: 380, r: 95, h: 620 }, { x: -1420, z: -340, r: 150, h: 900 }, { x: -640, z: -1060, r: 80, h: 420 },
    { x: 880, z: -240, r: 110, h: 520 }, { x: 1480, z: 420, r: 160, h: 1050 }, { x: 900, z: -1180, r: 70, h: 330 },
    { x: -1650, z: 980, r: 130, h: 780 }, { x: 1560, z: 1500, r: 140, h: 880 }, { x: -1180, z: 1780, r: 100, h: 560 },
    { x: 1080, z: 2480, r: 120, h: 700 }, { x: -820, z: 2860, r: 90, h: 940 }, { x: 640, z: 2960, r: 75, h: 1180 },
    { x: -480, z: 120, r: 38, h: 130 }, { x: 430, z: -820, r: 45, h: 190 },
  ],
  cityGroundY: 24,             // lower city terrace, z in [quayZ, nearCliffZ]
  quayZ: 660,                  // harbour wall: z < quayZ is water at y = 0
  waterY: 0,
  cloudBase: 1780,
  cloudTop: 2520,
  grandPagoda: { x: 90, z: 1710, base: 24, height: 430, radius: 70 },
  // Giant stone bridges the flight passes UNDER: deck centre height y, along X, at z.
  bridges: [
    { z: 2640, y: 810, halfSpan: 900, width: 40 },   // soaring bridge crossed during the dive
    { z: 2060, y: 215, halfSpan: 600, width: 28 },   // over the lower city
    { z: -470, y: 72, halfSpan: 420, width: 26 },    // great moon bridge across the harbour
  ],
  // Giant waterfalls (x = centre, z = plane of the fall, w = width), falling from the plateau.
  waterfalls: [
    { x: -230, z: 3285, w: 130, top: 1600, bottom: 24 },
    { x: 430, z: 3290, w: 90, top: 1600, bottom: 24 },
    { x: -95, z: -1588, w: 100, top: 1600, bottom: 0 },   // the one the dragon rockets up beside
    { x: -760, z: -1590, w: 150, top: 1600, bottom: 0 },
    { x: 1050, z: -1590, w: 120, top: 1600, bottom: 0 },
    { x: -2285, z: 200, w: 140, top: 1600, bottom: 0, axis: 'x' },
    { x: 2285, z: 900, w: 120, top: 1600, bottom: 0, axis: 'x' },
    { x: -2285, z: 2100, w: 100, top: 1600, bottom: 24, axis: 'x' },
  ],
};

/** The gorge beyond the far cliff (z < farCliffZ): water floor, plateau on both sides, winding to the horizon. */
export function gorgeAt(z) {
  const d = Math.max(0, WORLD.farCliffZ - z);
  const k = smooth(0, 1500, d);
  return {
    cx: (WORLD.sunGap.x0 + WORLD.sunGap.x1) / 2 + k * 420 * Math.sin(d / 2300) + 0.045 * d,
    half: (WORLD.sunGap.x1 - WORLD.sunGap.x0) / 2 + 160 * k,
  };
}

// ---------------------------------------------------------------- the path: [time, x, y, z]
const KEYS = [
  [0.0, 0, 1900, 3900],      // high over the upper city, nearing the rim
  [1.8, -40, 1835, 3500],
  [3.8, -110, 1520, 3050],   // tipping over: the dive
  [5.9, -60, 900, 2750],
  [8.0, 70, 340, 2400],
  [9.2, 28, 180, 2085],      // pull out above the lower city, under the footbridge
  [10.3, -5, 172, 1710],     // meet the grand pagoda on its west side: one full descending coil round it
  [10.6, 23, 162, 1643],
  [10.9, 90, 152, 1615],
  [11.2, 157, 142, 1643],
  [11.5, 185, 132, 1710],
  [11.8, 157, 122, 1777],
  [12.1, 90, 112, 1805],
  [12.4, 23, 102, 1777],
  [12.7, -5, 92, 1710],
  [13.15, -15, 63, 1632],
  [13.6, -20, 46, 1560],     // into the lantern streets
  [15.1, 85, 41, 1425],
  [16.4, 95, 40, 1285],
  [17.9, -20, 42, 1165],
  [19.3, -125, 40, 1040],
  [20.6, -95, 39, 900],
  [22.1, 25, 40, 785],
  [23.4, 40, 38, 650],       // out through the water gate
  [24.6, 10, 9.0, 500],      // drop to the water
  [26.0, 0, 4.6, 300],
  [28.0, -34, 4.4, 0],
  [30.3, 22, 4.4, -350],
  [32.6, 12, 4.6, -700],
  [34.4, 0, 9, -1000],
  [35.7, 0, 62, -1220],      // pull up
  [36.8, 0, 290, -1425],
  [38.2, -18, 800, -1492],   // vertical rocket beside the waterfall
  [40.0, 8, 1500, -1500],
  [41.7, 0, 2100, -1515],    // through the cloud sea
  [43.4, 0, 2680, -1580],
  [45.0, 20, 3040, -1760],   // arcing over
  [46.8, 60, 3170, -2050],
  [49.5, 150, 3170, -2440],
  [54.0, 290, 3120, -2980],
];
const PRE = [[60, 1950, 4520], [28, 1928, 4200]];   // run-up so the body has somewhere to be at t=0
const POST = [[380, 3090, -3330], [470, 3060, -3700]];

const pts = [...PRE, ...KEYS.map(k => [k[1], k[2], k[3]]), ...POST];

// centripetal Catmull-Rom
function crSegment(p0, p1, p2, p3, u) {
  const d = (a, b) => Math.max(1e-4, Math.sqrt(len(sub(b, a))));
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const t = lerp(t1, t2, u);
  const mix = (a, b, ta, tb) => lerp3(a, b, (t - ta) / (tb - ta));
  const a1 = mix(p0, p1, t0, t1), a2 = mix(p1, p2, t1, t2), a3 = mix(p2, p3, t2, t3);
  const b1 = mix(a1, a2, t0, t2), b2 = mix(a2, a3, t1, t3);
  return mix(b1, b2, t1, t2);
}

// dense polyline -> arc length table, resampled every STEP metres
const STEP = 1.0;
const dense = [];
const ptDenseIndex = [];
for (let i = 1; i < pts.length - 2; i++) {
  ptDenseIndex[i] = dense.length;
  const n = Math.max(40, Math.ceil(len(sub(pts[i + 1], pts[i])) * 2));
  for (let j = 0; j < n; j++) dense.push(crSegment(pts[i - 1], pts[i], pts[i + 1], pts[i + 2], j / n));
}
ptDenseIndex[pts.length - 2] = dense.length;
dense.push(pts[pts.length - 2]);
const denseS = [0];
for (let i = 1; i < dense.length; i++) denseS.push(denseS[i - 1] + len(sub(dense[i], dense[i - 1])));
export const PATH_LENGTH = denseS[denseS.length - 1];

const N = Math.floor(PATH_LENGTH / STEP) + 1;
const PX = new Float64Array(N * 3), TX = new Float64Array(N * 3), UX = new Float64Array(N * 3);
{
  let k = 0;
  for (let i = 0; i < N; i++) {
    const s = i * STEP;
    while (k < dense.length - 2 && denseS[k + 1] < s) k++;
    const p = lerp3(dense[k], dense[k + 1], clamp((s - denseS[k]) / (denseS[k + 1] - denseS[k] || 1), 0, 1));
    PX.set(p, i * 3);
  }
  const P = i => [PX[i * 3], PX[i * 3 + 1], PX[i * 3 + 2]];
  for (let i = 0; i < N; i++) TX.set(norm(sub(P(Math.min(N - 1, i + 3)), P(Math.max(0, i - 3)))), i * 3);
  // parallel-transported "up", gently pulled back to world up whenever the flight is not steep
  let U = [0, 1, 0];
  for (let i = 0; i < N; i++) {
    const T = [TX[i * 3], TX[i * 3 + 1], TX[i * 3 + 2]];
    U = norm(sub(U, mul(T, dot(U, T))));
    const horiz = Math.hypot(T[0], T[2]);
    const W = sub([0, 1, 0], mul(T, T[1]));
    if (len(W) > 0.2) {
      const k = smooth(0.35, 0.85, horiz) * STEP / 70;
      U = norm(lerp3(U, norm(W), clamp(k, 0, 1)));
    }
    UX.set(U, i * 3);
  }
}

/** Path frame at arc length s: { p, t (tangent), r (right), u (up) } as plain arrays. */
export function pathAt(s) {
  const x = clamp(s / STEP, 0, N - 1.001);
  const i = Math.floor(x), f = x - i;
  const g = (A, j) => [lerp(A[j * 3], A[j * 3 + 3], f), lerp(A[j * 3 + 1], A[j * 3 + 4], f), lerp(A[j * 3 + 2], A[j * 3 + 5], f)];
  const p = g(PX, i), t = norm(g(TX, i));
  let u = g(UX, i);
  u = norm(sub(u, mul(t, dot(u, t))));
  const r = norm(cross(t, u));
  // extrapolate straight beyond the ends
  const over = s - (N - 1.001) * STEP;
  if (over > 0) return { p: add(p, mul(t, over)), t, r, u };
  if (s < 0) return { p: add(p, mul(t, s)), t, r, u };
  return { p, t, r, u };
}

// ---------------------------------------------------------------- time <-> arc length (monotone cubic)
const KT = KEYS.map(k => k[0]);
const KS = KEYS.map((_, i) => denseS[ptDenseIndex[i + PRE.length]]);
function pchipSlopes(x, y) {
  const n = x.length, d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((y[i + 1] - y[i]) / (x[i + 1] - x[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * (x[i + 1] - x[i]) + (x[i] - x[i - 1]), w2 = (x[i + 1] - x[i]) + 2 * (x[i] - x[i - 1]);
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
  }
  return m;
}
const KM = pchipSlopes(KT, KS);
/** Head arc length at time t. */
export function sAt(t) {
  const n = KT.length;
  if (t <= KT[0]) return KS[0] + KM[0] * (t - KT[0]);
  if (t >= KT[n - 1]) return KS[n - 1] + KM[n - 1] * (t - KT[n - 1]);
  let i = 0;
  while (t > KT[i + 1]) i++;
  const h = KT[i + 1] - KT[i], u = (t - KT[i]) / h, u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * KS[i] + (u3 - 2 * u2 + u) * h * KM[i]
       + (-2 * u3 + 3 * u2) * KS[i + 1] + (u3 - u2) * h * KM[i + 1];
}
/** Inverse of sAt: the time at which the head reaches arc length s. */
export function timeAtS(s) {
  let lo = -20, hi = DURATION + 20;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (sAt(m) < s) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
export const speedAt = t => (sAt(t + 0.05) - sAt(t - 0.05)) / 0.1;
const keyS = i => KS[i];

// ---------------------------------------------------------------- sections
export const SECTIONS = {
  dive:   { t0: 0.0,  t1: 12.2 },
  street: { t0: 13.6, t1: 23.4 },
  harbor: { t0: 24.6, t1: 34.4 },
  ascent: { t0: 35.0, t1: 43.4 },
  reveal: { t0: 43.4, t1: DURATION },
};

/** The lantern street canyon, in arc length. Buildings line it; the path runs down its middle. */
const keyAt = time => keyS(KEYS.findIndex(k => k[0] === time));
export const STREET = {
  s0: keyAt(13.6) - 40,      // entrance
  s1: keyAt(23.4) - 15,      // water gate exit
  halfWidth: 15,             // centreline to facade
  ground: WORLD.cityGroundY, // street floor
};
/** Ceremonial gate arches (paifang) spanning the street; opening >= 22 m wide, top beam >= 18 m above path. */
export const STREET_GATES = [0.04, 0.27, 0.52, 0.76].map(f => lerp(STREET.s0, STREET.s1, f));
/** Strings of lanterns slung across the street just around flight height; the dragon bursts through them. */
export const LANTERN_STRINGS = (() => {
  const out = [];
  for (let s = STREET.s0 + 18; s < STREET.s1 - 10; s += 27) out.push(s);
  return out;
})();

// ---------------------------------------------------------------- keyframed curves
function curve(keys, t) {          // smooth (Catmull-Rom style) interpolation of [t, v] pairs
  const n = keys.length;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let i = 0;
  while (t > keys[i + 1][0]) i++;
  const h = keys[i + 1][0] - keys[i][0], u = (t - keys[i][0]) / h, u2 = u * u, u3 = u2 * u;
  const slope = j => (j <= 0 || j >= n - 1) ? 0 : (keys[j + 1][1] - keys[j - 1][1]) / (keys[j + 1][0] - keys[j - 1][0]);
  return (2 * u3 - 3 * u2 + 1) * keys[i][1] + (u3 - 2 * u2 + u) * h * slope(i)
       + (-2 * u3 + 3 * u2) * keys[i + 1][1] + (u3 - u2) * h * slope(i + 1);
}
const track = (i, rows) => rows.map(r => [r[0], r[i]]);

// camera rig: [t, behind(m), right(m), up(m), lookAhead(m past the head), lookUp(m), vfov(deg)]
const CAM = [
  [0.0, 128, 30, 34, -20, -8, 58],
  [2.2, 88, 17, 22, 4, -6, 62],
  [3.9, 60, -9, 13, 16, 11, 72],
  [5.9, 48, 8, 10.5, 24, 14, 82],
  [8.2, 48, -12, 10.5, 28, 9, 80],
  [10.6, 50, 14, 11.5, 20, 2, 74],
  [12.4, 34, -6, 9.4, 26, 1, 80],
  [14.0, 31, 0.5, 9.6, 30, -0.5, 84],
  [17.0, 29, 2.5, 9.4, 28, -0.5, 86],
  [19.6, 26, -3.0, 9.2, 30, 0, 86],
  [22.4, 35, 2.0, 9.4, 28, 0, 82],
  [24.4, 44, -10, 8.5, 18, -1, 78],
  [26.4, 40, -13, 4.2, 22, 2.0, 80],
  [28.8, 36, 13, 3.4, 26, 2.2, 82],
  [31.4, 56, -23, 6.0, 4, 3.5, 68],
  [33.8, 40, 10, 7.0, 26, 4, 78],
  [35.8, 42, 1, 13, 24, 0, 82],
  [38.2, 34, 11, 10, 26, 0, 88],
  [40.4, 38, -9, 11, 30, 0, 86],
  [42.6, 52, -8, 17, 26, -2, 76],
  [44.6, 74, 22, 20, 40, -10, 70],
  [47.0, 86, -27, 30, 120, -40, 66],
  [50.0, 94, -34, 36, 260, -20, 62],
  [54.0, 108, -24, 40, 420, -28, 58],
];
const SHAKE = [[0, 0.04], [2.5, 0.10], [5.5, 0.42], [9, 0.22], [13.6, 0.16], [19, 0.2], [23.6, 0.35], [26, 0.26], [30, 0.2],
  [34.6, 0.18], [36.5, 0.45], [40.5, 0.5], [43.4, 0.2], [45, 0.05], [DURATION, 0.02]];

function bankRaw(s) {              // signed horizontal curvature -> bank angle (right turn positive)
  const a = pathAt(s - 14).t, b = pathAt(s + 14).t;
  const h = Math.min(Math.hypot(a[0], a[2]), Math.hypot(b[0], b[2]));
  let d = Math.atan2(b[0], -b[2]) - Math.atan2(a[0], -a[2]);
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const v = clamp(speedAt(timeAtS(s)), 40, 220);
  return clamp(Math.atan(v * v * (d / 28) / 9.81 * 0.09), -0.75, 0.75) * smooth(0.25, 0.8, h);
}
const BANK_STEP = 8;
let bankTable = null;
/** Smoothed bank angle (radians) of the flight at arc length s. Positive = rolled into a right turn. */
export function bankAt(s) {
  if (!bankTable) {
    const n = Math.ceil(PATH_LENGTH / BANK_STEP) + 1;
    const raw = Array.from({ length: n }, (_, i) => bankRaw(i * BANK_STEP));
    bankTable = raw.map((_, i) => {
      let sum = 0, w = 0;
      for (let k = -6; k <= 6; k++) { const wk = 7 - Math.abs(k); sum += wk * raw[clamp(i + k, 0, n - 1)]; w += wk; }
      return sum / w;
    });
  }
  const x = clamp(s / BANK_STEP, 0, bankTable.length - 1.001), i = Math.floor(x);
  return lerp(bankTable[i], bankTable[i + 1], x - i);
}

/** How widely the dragon's body may undulate (metres) at arc length s: wide in open sky, tight in streets. */
export function undulationAt(s) {
  const t = timeAtS(s);
  return curve([[0, 4.2], [8, 3.8], [10.3, 3.6], [12.4, 3.0], [13.6, 1.3], [23.4, 1.3], [25, 1.7], [34, 1.8], [37, 3.0], [43, 3.6], [DURATION, 4.5]], t);
}

/** Soft constraint: keep the lens at least ~8 m from the dragon's spine so it never clips the body. */
function pushOffBody(cam, headS) {
  let best = 1e9, bp = null;
  for (let d = 0; d <= DRAGON_LENGTH; d += 0.5) {
    const p = pathAt(headS - d).p;
    const q = (cam[0] - p[0]) ** 2 + (cam[1] - p[1]) ** 2 + (cam[2] - p[2]) ** 2;
    if (q < best) { best = q; bp = p; }
  }
  const d = Math.sqrt(best), R = 8;
  const nd = Math.sqrt(d * d + R * R * Math.exp(-d * d / (R * R)));
  return add(bp, mul(sub(cam, bp), nd / Math.max(d, 1e-3)));
}

// The raw push can flip between coils from one frame to the next, so it is tabulated and smoothed over ~0.1 s.
const PUSH_HZ = 120;
let pushTable = null;
function camBase(t, headS) {
  const behind = curve(track(1, CAM), t), c = pathAt(headS - behind);
  return add(c.p, add(mul(c.r, curve(track(2, CAM), t)), mul(c.u, curve(track(3, CAM), t))));
}
function pushAt(t) {
  if (!pushTable) {
    const n = Math.ceil((DURATION + 2) * PUSH_HZ) + 1;
    const raw = Array.from({ length: n }, (_, i) => {
      const ti = i / PUSH_HZ - 1, h = sAt(ti), base = camBase(ti, h);
      return sub(pushOffBody(base, h), base);
    });
    const R = 36, kernel = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-((k - R) ** 2) / (2 * 13 * 13)));
    const total = kernel.reduce((x, y) => x + y, 0);
    pushTable = raw.map((_, i) => {
      let v = [0, 0, 0];
      for (let k = -R; k <= R; k++) v = add(v, mul(raw[clamp(i + k, 0, n - 1)], kernel[k + R] / total));
      return v;
    });
  }
  const x = clamp((t + 1) * PUSH_HZ, 0, pushTable.length - 1.001), i = Math.floor(x);
  return lerp3(pushTable[i], pushTable[i + 1], x - i);
}

const wobble = (t, a) => Math.sin(t * 17.3 + a) * 0.5 + Math.sin(t * 29.7 + a * 2.1) * 0.32 + Math.sin(t * 8.1 + a * 3.7) * 0.4;

/**
 * Everything about the flight at time t. Pure function of t.
 * { t, headS, speed, head:{p,t,r,u}, camS, camPos, camTarget, camUp, fov, bank, shake, exposure, fade }
 */
export function stateAt(t) {
  const headS = sAt(t);
  const head = pathAt(headS);
  const behind = curve(track(1, CAM), t);
  const ox = curve(track(2, CAM), t), oy = curve(track(3, CAM), t);
  const ahead = curve(track(4, CAM), t), lookUp = curve(track(5, CAM), t);
  const fov = curve(track(6, CAM), t);
  const camS = headS - behind;
  const c = pathAt(camS);
  let camPos = add(c.p, add(mul(c.r, ox), mul(c.u, oy)));
  // look past the head along the path, but stay anchored to the head so the dragon never leaves frame
  const aheadP = pathAt(headS + Math.min(ahead, 60)).p;
  let camTarget = lerp3(head.p, aheadP, 0.75);
  if (ahead > 60) camTarget = add(camTarget, mul(head.t, (ahead - 60) * 0.75));
  if (ahead < 0) camTarget = pathAt(headS + ahead).p;
  camTarget = add(camTarget, mul(head.u, lookUp));
  const bank = bankAt(camS + behind * 0.6);
  const camUp = norm(add(mul(c.u, Math.cos(bank * 0.8)), mul(c.r, Math.sin(bank * 0.8))));
  const shake = curve(SHAKE, t);
  const sh = [wobble(t, 1.3), wobble(t, 4.1), wobble(t, 2.7)];
  camPos = add(camPos, pushAt(t));
  camPos = add(camPos, mul(sh, shake * 0.22));
  camTarget = add(camTarget, mul([wobble(t * 0.83, 5.2), wobble(t * 0.91, 0.4), 0], shake * 0.7));
  // never let the lens dip into the harbour
  if (camPos[2] < WORLD.quayZ && camPos[1] < 1.7) camPos[1] = 1.7;
  return {
    t, headS, speed: speedAt(t), head, camS, camPos, camTarget, camUp, fov, bank, shake,
    exposure: curve([[0, 0.9], [4, 0.98], [11, 1.0], [14, 0.86], [23, 0.86], [26, 0.94], [36, 0.96], [41.5, 0.74], [45, 0.68], [49, 0.64], [DURATION, 0.66]], t),
    fade: smooth(0, 1.1, t) * (1 - smooth(DURATION - 1.6, DURATION - 0.05, t)),
    bloom: curve([[0, 0.1], [36, 0.1], [41, 0.06], [DURATION, 0.055]], t),
    finale: smooth(43.2, 46.5, t),
  };
}

// ---------------------------------------------------------------- the dragon's pose (mirrors dragon.js)
/** The spine d metres behind the head at time t: { p, up }, with undulation and the harbour clamp. */
export function spineAt(t, d, hs = sAt(t), amp = undulationAt(hs)) {
  // the finale unfurls into a slow, deep S; the dive coils a little wider; on the harbour it humps like a sea serpent
  const grace = smooth(43.6, 46.8, t);
  const dive = 1 - smooth(8.4, 10.4, t);
  const sea = smooth(25.5, 27.2, t) * (1 - smooth(31.4, 32.6, t));
  const duck = smooth(13.0, 13.5, t) * (1 - smooth(14.6, 15.15, t));   // swooping into the street, the body hangs below the head
  // a deeper S is longer than the path it follows, so the body is drawn up to keep its true length
  const f = pathAt(hs - d + grace * 0.16 * Math.max(0, d - 14));
  const env = (0.06 + 0.94 * smooth(1, 30, d)) * (1 + 0.45 * smooth(62, 104, d));
  const ph = d * 0.138 - t * 4.1;
  let lat = amp * (1 + 0.3 * dive) * env * (Math.sin(ph) + 0.16 * Math.sin(ph * 2.1 + 0.7));
  let ver = amp * (0.62 + 0.5 * dive) * env * Math.sin(ph * 0.86 + 1.9);
  if (grace > 0) {
    const phF = d * 0.1 - t * 1.9, envF = smooth(3, 34, d) * (1 + 0.15 * smooth(70, 105, d));
    const latF = 7.6 * envF * Math.sin(phF + 0.4);
    // the neck dips below the raised head, the mid body humps over, the tail sweeps through
    const verF = 6.2 * envF * Math.sin(phF + 2.1) - 4.2 * Math.exp(-(((d - 15) / 10) ** 2)) + 2.0 * Math.exp(-(((d - 44) / 14) ** 2));
    lat = lerp(lat, latF, grace);
    ver = lerp(ver, verF, grace);
  }
  if (duck > 0) ver -= duck * 7.5 * smooth(6, 24, d) * (1 - smooth(62, 96, d));
  if (sea > 0) lat += sea * 2.8 * smooth(8, 30, d) * (1 - 0.3 * smooth(70, 100, d)) * Math.sin(d * 0.105 - t * 3.0 + 2.0);
  if (sea > 0) ver += sea * 5.4 * smooth(7, 22, d) * (1 - 0.4 * smooth(70, 100, d)) * (0.5 + 0.5 * Math.sin(d * 0.15 - t * 3.4 + 0.8)) ** 2;
  const p = add(f.p, add(mul(f.r, lat), mul(f.u, ver)));
  // over the harbour the (thick) body rides on the water instead of sinking through it
  const floor = 3.7 + 1.1 * smooth(3, 16, d) * (1 - smooth(62, 88, d));
  if (p[2] < WORLD.quayZ + 10 && p[1] < 14) p[1] = floor + Math.log1p(Math.exp((p[1] - floor) * 3)) / 3;
  const bank = bankAt(hs - d) * 0.95 + 0.13 * Math.sin(ph * 0.5) * env;
  return { p, up: add(mul(f.u, Math.cos(bank)), mul(f.r, Math.sin(bank))) };
}
// ---------------------------------------------------------------- the neck rig (head turns independently of the flight)
export const NECK_REACH = 17;          // metres of neck over which a head turn is spread
const rotAbout = (v, k, a) => {        // Rodrigues: rotate v about the unit axis k
  const c = Math.cos(a), s = Math.sin(a);
  return add(add(mul(v, c), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - c)));
};
/**
 * Bend the neck at time t by pose = { yaw, pitch, roll } (radians; +yaw turns to the dragon's right,
 * +pitch lifts the nose, +roll drops the right ear), measured against the unturned head.
 * Returns { step, pts[i], ups[i] (spine at d = i*step, 0..NECK_REACH), head: {p,f,u,r} }.
 */
export function bentNeck(t, pose = {}, hs = sAt(t), amp = undulationAt(hs)) {
  const yaw = pose.yaw || 0, pitch = pose.pitch || 0, roll = pose.roll || 0;
  const step = 0.5, n = Math.round(NECK_REACH / step) + 1;
  const base = Array.from({ length: n }, (_, i) => spineAt(t, i * step, hs, amp));
  const a = base[0], b = spineAt(t, 3, hs, amp);
  const f = norm(sub(a.p, b.p)), u = norm(sub(a.up, mul(f, dot(a.up, f)))), r = cross(f, u);
  const turn = (v, d) => {
    const x = clamp(d / NECK_REACH, 0, 1), w = 1 - x * x * (3 - 2 * x);
    return rotAbout(rotAbout(rotAbout(v, f, roll * w), r, pitch * w), u, -yaw * w);
  };
  const pts = new Array(n), ups = new Array(n);
  pts[n - 1] = base[n - 1].p;
  ups[n - 1] = base[n - 1].up;
  for (let i = n - 2; i >= 0; i--) {
    const d = (i + 0.5) * step;
    pts[i] = add(pts[i + 1], turn(sub(base[i].p, base[i + 1].p), d));
    ups[i] = turn(base[i].up, i * step);
  }
  const hf = norm(turn(f, 0)), hu0 = turn(u, 0), hu = norm(sub(hu0, mul(hf, dot(hu0, hf))));
  return { step, pts, ups, head: { p: pts[0], f: hf, u: hu, r: cross(hf, hu) } };
}

/** Head pose at time t: { p (head origin), f (forward), u, r }. The nose tip is ~9 m ahead of p. */
export function headPose(t) {
  const a = spineAt(t, 0), b = spineAt(t, 3);
  const f = norm(sub(a.p, b.p));
  const u = norm(sub(a.up, mul(f, dot(a.up, f))));
  return { p: a.p, f, u, r: cross(f, u) };
}

// ---------------------------------------------------------------- clearance for world builders
const CELL = 40, hash = new Map();
for (let s = 0; s < PATH_LENGTH; s += 4) {
  const p = pathAt(s).p;
  const key = `${Math.floor(p[0] / CELL)},${Math.floor(p[2] / CELL)}`;
  if (!hash.has(key)) hash.set(key, []);
  hash.get(key).push(p);
}
/** Horizontal distance (m) from (x,z) to the flight path, capped at `max`. If y is given: 3D distance. */
export function pathDistance(x, y, z, max = 80) {
  let best = max;
  const r = Math.ceil(max / CELL);
  const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
  for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
    const list = hash.get(`${cx + i},${cz + j}`);
    if (!list) continue;
    for (const p of list) {
      const d = y == null ? Math.hypot(p[0] - x, p[2] - z) : Math.hypot(p[0] - x, p[1] - y, p[2] - z);
      if (d < best) best = d;
    }
  }
  return best;
}

// ---------------------------------------------------------------- cues shared with the soundtrack
function firstTime(pred, from = 0, to = DURATION) {
  for (let t = from; t <= to; t += 1 / 240) if (pred(stateAt(t))) return t;
  return null;
}
let cuesCache = null;
export function cues() {
  if (cuesCache) return cuesCache;
  const camPassS = s => firstTime(st => st.camS >= s);
  const camPassZ = (z, from, to) => firstTime(st => st.camPos[2] <= z, from, to);
  cuesCache = {
    roars: [2.3, 23.7, 44.2],                                  // dragon roars (mouth opens)
    gatePasses: STREET_GATES.map(camPassS),                    // camera whooshes through a gate
    lanternBursts: LANTERN_STRINGS.map(s => timeAtS(s)),       // dragon head rips through a string
    bridgePasses: [camPassZ(WORLD.bridges[0].z, 4, 12), camPassZ(WORLD.bridges[1].z, 8, 14), camPassZ(WORLD.bridges[2].z, 25, 34)],
    pagodaPass: camPassZ(WORLD.grandPagoda.z, 8, 14),
    streetEnter: camPassS(STREET.s0),
    streetExit: camPassS(STREET.s1),
    waterStart: firstTime(st => st.head.p[1] < 9 && st.head.p[2] < WORLD.quayZ, 20, 30),
    waterEnd: firstTime(st => st.head.p[1] > 20, 33, 40),
    cloudEnter: firstTime(st => st.camPos[1] > WORLD.cloudBase, 36, 46),
    cloudExit: firstTime(st => st.camPos[1] > WORLD.cloudTop, 38, 48),
  };
  return cuesCache;
}
