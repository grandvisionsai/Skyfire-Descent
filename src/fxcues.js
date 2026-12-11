// Every timed effect of the director's cut: when (world time, and film time) and where (world metres).
// Pure JS (no three.js, no DOM), so effects.js, the sky's blast hole and the soundtrack share one truth.
// Timing is read from the edit itself (director.js), so retimed shots carry their effects with them.
//
// For the soundtrack: `EVENTS` is a flat list sorted by film time,
//   { type, w (world s), filmT (s), pos [x,y,z], strength (0..1), + per type: wEnd, filmEnd, size, color, dist }
//   types: eyeGlint, bulletBurst, canyonRoar, shockwave, roar, breath, cloudBlast,
//          fireworkLaunch, fireworkBurst, crackle
import * as C from './choreography.js';
import * as D from './director.js';
import { VOCALS } from './vocals.js';

const { vadd: add, vsub: sub, vmul: mul, vdot: dot, vcross: cross, vnorm: norm, vlen: len, lerp, lerp3, clamp, smooth } = C;
export const BAR_VISIBLE = (16 / 9) / 2.39;

export const SHOT = Object.fromEntries(D.shots.map(s => [s.id, s]));
/** Film time at which world instant w is on screen (first shot that holds it), or null. */
export function filmTimeOf(w) {
  for (const s of D.shots) { const T = D.filmTimeIn(s.i, w); if (T != null) return T; }
  return null;
}

/** World position of a head-local point [x right, y up, d metres behind the head origin]. */
export function headPoint(w, p, h = C.headPose(w)) {
  return add(h.p, add(mul(h.r, p[0]), add(mul(h.u, p[1]), mul(h.f, -p[2]))));
}
/** Inverse of headPoint. */
export function headLocalOf(w, q) {
  const h = C.headPose(w), d = sub(q, h.p);
  return [dot(d, h.r), dot(d, h.u), -dot(d, h.f)];
}

// ------------------------------------------------------------------------------------------ the mouth
// Mirrors dragon.js: head units are scaled 1.32 about the neck, the jaw hinges, the neck pitches up in a roar.
const HS = 1.32, ND = 2.6, JAW_D = ND + (0.8 - ND) * HS, JAW_Y = -0.85 * HS;
export function headUnits(x, y, d, jawK = 0, jaw = 0, pitch = 0) {
  const X = x * HS;
  let Y = y * HS, Z = ND + (d - ND) * HS;
  if (jawK) {
    const a = jaw * jawK, c = Math.cos(a), s = Math.sin(a), qd = Z - JAW_D, qy = Y - JAW_Y;
    Y = JAW_Y + qy * c + qd * s; Z = JAW_D + qd * c - qy * s;
  }
  const c = Math.cos(-pitch), s = Math.sin(-pitch), qd = Z - ND, qy = Y;
  Y = qy * c + qd * s; Z = ND + qd * c - qy * s;
  return [X, Y, Z];
}
/** Head-local mouth landmarks at world time w with the jaw opened by `roar` (0..1). */
export function mouthAt(w, roar) {
  const jaw = 0.085 + 0.025 * Math.sin(w * 2.3) + roar * (0.74 + 0.035 * Math.sin(w * 41));
  const pitch = roar * 0.2;
  const throat = headUnits(0, -0.78, -0.9, 0.5, jaw, pitch);
  const up = headUnits(0, -0.2, -6.45, 0, jaw, pitch), lo = headUnits(0, -0.75, -5.8, 1, jaw, pitch);
  return { throat, up, lo, front: lerp3(up, lo, 0.5), jaw, pitch };
}

// ------------------------------------------------------------------------------------------ roar envelopes
// The jaw's roar value comes from the cameras: tabulated against world time so every effect agrees with the jaw.
function sampleCam(ids, field) {
  const out = [];
  for (const id of ids) {
    const s = SHOT[id];
    for (let T = s.t0; T < s.t1 - 1e-6; T += 1 / 120) { const st = D.stateAt(T, s.i); out.push([st.t, st[field], T]); }
  }
  return out;
}
function lookup(tab, w) {
  if (w < tab[0][0] || w > tab[tab.length - 1][0]) return 0;
  let lo = 0, hi = tab.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tab[m][0] <= w) lo = m; else hi = m; }
  const a = tab[lo], b = tab[hi];
  return lerp(a[1], b[1], clamp((w - a[0]) / (b[0] - a[0] || 1), 0, 1));
}
const onset = (tab, th) => (tab.find(r => r[1] > th) || tab[0])[0];
const offset = (tab, th) => { for (let i = tab.length - 1; i >= 0; i--) if (tab[i][1] > th) return tab[i][0]; return tab[0][0]; };

const roarTab = sampleCam(['roar', 'pullback'], 'roar');
const canyonTab = sampleCam(['canyon'], 'roar');
export const roarEnv = w => lookup(roarTab, w);
export const canyonEnv = w => lookup(canyonTab, w);

export const ROAR = { w: onset(roarTab, 0.3), wEnd: offset(roarTab, 0.15) };
export const CANYON = { w: onset(canyonTab, 0.3), wEnd: offset(canyonTab, 0.15) };
for (const r of [ROAR, CANYON]) {
  r.filmT = filmTimeOf(r.w); r.filmEnd = filmTimeOf(r.wEnd);
  const m = mouthAt(r.w, 1);
  r.pos = headPoint(r.w, lerp3(m.throat, m.front, 0.8), D.headAt(r.w));
}

// ------------------------------------------------------------------------------------------ shockwaves
// Spheres of compressed air centred on the mouth (they ride with the head, as a film shockwave does).
// radius = 0.6 + v (1 - exp(-drag tau)) / drag ; strength fades over `life` (world seconds). hue 0 gold, 1 cyan.
const shock = (base, dw, v, drag, k, life, hue) => ({ w: base + dw, v, drag, k, life, hue });
export const SHOCKS = [
  shock(ROAR.w, 0.000, 96, 2.4, 1.0, 0.20, 0.15),
  shock(ROAR.w, 0.075, 82, 2.4, 0.55, 0.17, 0.9),
  shock(ROAR.w, 0.165, 76, 2.4, 0.38, 0.17, 0.25),
  shock(ROAR.w, 0.300, 70, 2.4, 0.30, 0.16, 0.8),
  shock(SHOT.pullback.w0, 0.015, 250, 1.2, 0.85, 0.36, 0.2),
  shock(SHOT.pullback.w0, 0.190, 210, 1.2, 0.45, 0.30, 0.85),
  shock(CANYON.w, 0.000, 30, 3.0, 0.80, 0.22, 0.1),
  shock(CANYON.w, 0.095, 26, 3.0, 0.45, 0.20, 0.7),
  shock(CANYON.w, 0.200, 24, 3.0, 0.30, 0.18, 0.1),
  // the great roar keeps hammering the air
  shock(ROAR.w, 0.440, 84, 2.4, 0.72, 0.18, 0.2),
  shock(ROAR.w, 0.600, 74, 2.4, 0.52, 0.17, 0.85),
  // a ring of sound for each of the loud calls
  ...VOCALS.filter(v => v.rings).flatMap(v => {
    const w = D.worldTimeAt(v.t + 0.2);
    return [shock(w, 0, 70, 2.6, v.rings, 0.17, 0.2), shock(w, 0.09, 56, 2.6, v.rings * 0.55, 0.15, 0.85)];
  }),
].map(s => ({ ...s, filmT: filmTimeOf(s.w) }));
export const shockRadius = (s, w) => w <= s.w ? 0 : 0.6 + s.v * (1 - Math.exp(-s.drag * (w - s.w))) / s.drag;
export const shockStrength = (s, w) => w <= s.w ? 0 : s.k * smooth(0, 0.014, w - s.w) * Math.exp(-(((w - s.w) / s.life) ** 2));

// ------------------------------------------------------------------------------------------ breath and cloud blast
export const BREATH = { w: ROAR.w - 0.012, wStop: SHOT.pullback.w0 + 0.55, wEnd: SHOT.pullback.w0 + 1.1, length: 34 };
BREATH.filmT = filmTimeOf(BREATH.w); BREATH.filmEnd = filmTimeOf(BREATH.wEnd);

const blastHead = C.headPose(ROAR.w);
export const BLAST = { w: ROAR.w + 0.004, pos: blastHead.p, axis: blastHead.f };
BLAST.filmT = filmTimeOf(BLAST.w);
/** The hole torn in the cloud sea: { pos, axis, radius (m), k (0..1), glow (0..1) }. */
export function blastAt(w) {
  const tau = w - BLAST.w;
  if (tau <= 0) return { pos: BLAST.pos, axis: BLAST.axis, radius: 0, k: 0, glow: 0 };
  return {
    pos: BLAST.pos, axis: BLAST.axis,
    radius: 40 + 330 * (1 - Math.exp(-tau / 0.16)) + 110 * Math.min(tau, 3),
    k: smooth(0, 0.045, tau),
    glow: roarEnv(w) * smooth(0, 0.05, tau),
  };
}

// ------------------------------------------------------------------------------------------ the eye
const eyeTab = sampleCam(['awaken'], 'eyeOpen');
export const EYE_LOCAL = headUnits(1.036, 0.886, -1.827);        // centre of the right eyeball, head-local
export const EYE_GLINT = (() => {
  const open = (eyeTab.find(r => r[1] > 0.93) || eyeTab[eyeTab.length - 1]);
  const filmT = open[2] + 0.04, w = D.worldTimeAt(filmT, SHOT.awaken.i);
  return { w, filmT, pos: headPoint(w, [1.83, 1.4, -3.6]) };
})();

// ------------------------------------------------------------------------------------------ bullet time
export const BULLET = (() => {
  const s = SHOT.canyon;
  let T0 = null, T1 = null;
  for (let T = s.t0 + 0.05; T < s.t1 - 0.05; T += 1 / 60) {           // the near-freeze: world creeping below 0.14x
    const rate = (D.worldTimeAt(T + 0.01, s.i) - D.worldTimeAt(T - 0.01, s.i)) / 0.02;
    if (rate < 0.14) { if (T0 == null) T0 = T; T1 = T; }
  }
  T0 ??= s.t0 + 0.2 * (s.t1 - s.t0); T1 ??= s.t0 + 0.75 * (s.t1 - s.t0);
  const w0 = D.worldTimeAt(T0, s.i), w1 = D.worldTimeAt(T1, s.i);
  // the lantern string the head is ripping through as time stops
  let best = C.LANTERN_STRINGS[0];
  for (const q of C.LANTERN_STRINGS) if (Math.abs(C.timeAtS(q) - w0) < Math.abs(C.timeAtS(best) - w0)) best = q;
  const frame = C.pathAt(best), burstW = C.timeAtS(best);
  return { w0, w1, filmT0: T0, filmT1: T1, burstW, burstS: best, burstFrame: frame, pos: frame.p, filmT: filmTimeOf(burstW) };
})();

// ------------------------------------------------------------------------------------------ screen <-> world
/** The lens at film time T, as main.js builds it. */
export function lensAt(T, i) {
  const s = D.stateAt(T, i);
  const f = norm(sub(s.camTarget, s.camPos)), r = norm(cross(f, s.camUp)), u = cross(r, f);
  const tanV = Math.tan(s.fov * Math.PI / 360);
  return { state: s, pos: s.camPos, f, r, u, tx: tanV * 16 / 9, ty: tanV * lerp(1, BAR_VISIBLE, s.bars) };
}
/** World point seen at (sx, sy) of the VISIBLE frame (-1..1, +y up), `dist` metres from the lens. */
export function framePoint(L, sx, sy, dist) {
  const d = norm(add(L.f, add(mul(L.r, sx * L.tx), mul(L.u, sy * L.ty))));
  return add(L.pos, mul(d, dist));
}
export function project(L, p) {
  const v = sub(p, L.pos), z = dot(v, L.f);
  return { sx: dot(v, L.r) / (z * L.tx), sy: dot(v, L.u) / (z * L.ty), z };
}

// ------------------------------------------------------------------------------------------ fireworks
// Composed through the reveal lens: [seconds before the end of the film, screen x, screen y, distance m,
// shell size, colour, kind, heart colour]. kind: 0 peony, 1 willow (long drooping gold), 2 crackle, 4 ring.
// It opens one shell at a time over the near roofs, answers further out, floods the sky about 4 s before the end,
// and leaves golden willows drooping through the fade. The sun and the dragon are kept clear.
export const FIRE_COLOURS = {
  gold: [1.0, 0.46, 0.055], amber: [1.0, 0.27, 0.02], white: [1.0, 0.74, 0.34], cyan: [0.07, 0.72, 1.0], rose: [1.0, 0.13, 0.15],
};
const SHOW = [
  // opening notes
  // distant first answers on the horizon as the bars open
  [9.70, 0.62, 0.06, 7600, 330, 'gold', 0],
  [9.05, -0.80, 0.14, 6800, 320, 'amber', 0, 'white'],
  [8.35, 0.80, 0.22, 5600, 290, 'gold', 0, 'rose'],
  // the answer: further out
  [7.35, 0.24, -0.28, 3300, 235, 'gold', 0, 'white'],
  [6.45, -0.46, 0.62, 2500, 250, 'amber', 1],
  [5.95, 0.34, -0.03, 6200, 330, 'gold', 0],
  [5.40, 0.12, 0.00, 8200, 390, 'amber', 0],
  // crescendo: the whole city answers
  [5.25, -0.20, 0.68, 2300, 300, 'gold', 1],
  [5.05, 0.58, 0.04, 7000, 360, 'cyan', 0],
  [4.85, 0.20, -0.20, 4800, 300, 'amber', 2],
  [4.65, -0.76, 0.66, 2500, 240, 'cyan', 0, 'white'],
  [4.28, 0.50, 0.12, 9000, 430, 'gold', 0],
  [4.20, -0.38, 0.56, 2400, 310, 'gold', 1],
  [4.14, 0.80, -0.14, 3600, 270, 'white', 0],
  [4.02, 0.00, 0.04, 7600, 400, 'gold', 0],
  [3.92, -0.90, 0.28, 2400, 240, 'rose', 0, 'gold'],
  [3.88, 0.90, 0.72, 2600, 270, 'amber', 0],
  [3.84, -0.08, 0.74, 2800, 320, 'gold', 0, 'white'],
  [4.90, -0.62, 0.52, 3400, 290, 'gold', 0, 'white'],
  [4.60, -0.30, 0.34, 5200, 330, 'amber', 2],
  [4.45, -0.86, 0.50, 2900, 250, 'cyan', 0],
  [4.18, -0.10, 0.44, 6400, 380, 'gold', 0],
  [3.98, -0.74, 0.16, 4100, 300, 'rose', 0, 'gold'],
  [3.74, -0.40, 0.78, 3000, 330, 'gold', 1],
  // the last word: golden willows that hang and droop as the picture fades
  [3.46, -0.30, 0.62, 2400, 370, 'gold', 1],
  [3.34, 0.72, 0.08, 3800, 340, 'amber', 1],
];
const PEONY_LIFE = 1.7, WILLOW_LIFE = 2.9, CRACKLE_LIFE = 1.55, RISE = 1.0;     // world seconds
const SCALE = 1.3;                                                              // burst radius per shell size
export const FIREWORKS = (() => {
  const reveal = SHOT.reveal;
  const rnd = mul32(97);
  return SHOW.map(([before, sx, sy, dist, size, colour, kind, heart], n) => {
    const radius = size * SCALE;
    const filmT = clamp(D.DURATION - before, reveal.t0 + 0.1, D.DURATION - 0.1);
    const w = D.worldTimeAt(filmT, reveal.i);
    const L = lensAt(filmT, reveal.i);
    let d = dist, pos = framePoint(L, sx, sy, d);
    while (pos[1] < C.WORLD.cliffHeight + radius * 0.9 + 60 && d > 700) { d *= 0.94; pos = framePoint(L, sx, sy, d); }
    const launch = [pos[0] + (rnd() - 0.5) * radius, C.WORLD.cliffHeight + 8, pos[2] + (rnd() - 0.5) * radius];
    const rise = RISE * (0.85 + rnd() * 0.3);
    return {
      id: n, w, filmT, pos, launch, rise, radius: radius * d / dist, color: FIRE_COLOURS[colour], colorName: colour,
      heart: FIRE_COLOURS[heart ?? colour], kind: kind === 4 ? 0 : kind, ring: kind === 4,
      life: kind === 1 ? WILLOW_LIFE : kind === 2 ? CRACKLE_LIFE : PEONY_LIFE, dist: d, screen: [sx, sy],
    };
  });
})();

function mul32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------------------ the sound list
export const EVENTS = (() => {
  const out = [];
  const ev = (type, w, pos, strength = 1, extra = {}) => out.push({ type, w, filmT: filmTimeOf(w), pos, strength, ...extra });
  ev('eyeGlint', EYE_GLINT.w, EYE_GLINT.pos, 0.5);
  ev('bulletBurst', BULLET.burstW, BULLET.pos, 0.8, { wEnd: BULLET.w1, filmEnd: BULLET.filmT1 });
  ev('canyonRoar', CANYON.w, CANYON.pos, 0.7, { wEnd: CANYON.wEnd, filmEnd: CANYON.filmEnd });
  ev('roar', ROAR.w, ROAR.pos, 1, { wEnd: ROAR.wEnd, filmEnd: ROAR.filmEnd });
  ev('breath', BREATH.w, ROAR.pos, 1, { wEnd: BREATH.wEnd, filmEnd: BREATH.filmEnd });
  ev('cloudBlast', BLAST.w, BLAST.pos, 0.9);
  for (const s of SHOCKS) {
    const m = mouthAt(s.w, 1);
    ev('shockwave', s.w, headPoint(s.w, lerp3(m.throat, m.front, 0.8)), s.k);
  }
  for (const f of FIREWORKS) {
    const size = clamp(f.radius / 400, 0, 1), strength = clamp(f.radius / f.dist * 7, 0.15, 1);
    const extra = { size, color: f.colorName, dist: f.dist, kind: f.ring ? 'ring' : ['peony', 'willow', 'crackle'][f.kind] };
    ev('fireworkLaunch', f.w - f.rise, f.launch, strength * 0.5, extra);
    ev('fireworkBurst', f.w, f.pos, strength, extra);
    if (f.kind === 2) ev('crackle', f.w + f.life * 0.45, f.pos, strength * 0.8, extra);
  }
  return out.filter(e => e.filmT != null).sort((a, b) => a.filmT - b.filmT);
})();
