// Takes 6-8: the ascent, the roar and the reveal.
// ascent is ONE take: a chase on the water, the pull-up through its own column of spray, the rocket climb beside the
// waterfall, a swing far out (a bright thread against the cliff), and back in as it punches into the cloud.
// Its last key IS the roar take's first camera, so that join cannot be seen either.
// roar -> pullback -> reveal is ONE unbroken lens move: the face surfaces from the dim golden cloud, its eyes open on
// the lens, it draws a breath and roars; the blast hurls the lens back, it wheels round the unfurled body, the bars
// open on the endless city; the dragon looks back over it, looks at us, and flies on into the sun.
// Everything is a pure function of the shot context.
import { key, aim, smooth, add, sub, mul, mix, mix3, norm, clamp, rolled } from './camkit.js';

const D2R = Math.PI / 180;
const BAR_VISIBLE = (16 / 9) / 2.39;          // mirrors director.js
// A pin-hole-sized aperture: no visible depth of field, but main.js doubles the sub-frames when aperture > 0,
// which keeps motion blur smooth on the shots where the lens moves fastest.
const SMOOTH_BLUR = 0.002;
/** A slow living sway so a directed head is never frozen. */
const sway = (T, a) => Math.sin(T * 0.83 + a) * 0.6 + Math.sin(T * 1.91 + a * 2.3) * 0.4;

// ================================================================================== the ascent
const AL = 13;
// world time at film second t: speed on the water, the climb slowed to be admired, then into the cloud
const AW = [[0, 32.0], [2.8, 34.4], [5.2, 36.6], [8.4, 38.25], [11.0, 39.65], [13, 40.8]].map(([t, w]) => [t / AL, w]);

// The lens as seen from the body: [film s, [metres behind the head it circles, azimuth (0 = +Z, 90 = +X) deg,
// elevation deg, ln distance, metres behind the head it looks at, fov, roll, shake, dragon sx, dragon sy]]
const AK = [
  [0.0, 50, 36, 13.0, 84, 36, 52, -0.03, 0.25, 0, -0.04],     // just past the moon bridge, above its wake
  [1.4, 36, 40, 9.5, 52, 25, 55, -0.08, 0.35, 0, 0],         // sweeping up the right flank
  [2.8, 22, 58, 5.0, 34, 14, 59, 0.05, 0.55, 0, 0],          // alongside the neck as it gathers itself
  [4.0, 20, 56, -1.0, 70, 14, 60, 0.14, 1.2, 0, 0],          // it tears off the sea: we are left in the spray
  [5.2, 28, 40, -44, 104, 18, 61, 0.34, 0.8, 0, 0],          // sucked up the cliff after it
  [6.5, 34, 52, -22, 62, 28, 66, 0.72, 0.55, 0, 0],          // the falls pouring past behind it
  [7.7, 34, 40, -8, 48, 30, 71, 0.86, 0.8, 0, 0],            // nearest and fastest
  [8.6, 40, 58, 3, 98, 38, 66, 0.6, 0.45, 0.05, 0],
  [10.1, 50, 76, 7, 192, 46, 47, 0.42, 0.07, 0.12, 0.02],     // standing off: its whole length against the colossal wall
  [11.0, 50, 74, 1, 188, 46, 46, 0.26, 0.08, 0.1, 0.05],
  [12.1, 32, 60, -26, 140, 28, 58, -0.55, 0.5, 0.03, 0.02],  // and in again, hard, as it hits the cloud
  [13.0, 24, 57.7, -9.7, 47.4, 21, 50, -1.22, 0.3, 0, 0],
];
const ATRACK = AK.map(([t, back, az, el, d, lb, fov, roll, shake, sx, sy]) => [t / AL, [back, az, el, Math.log(d), lb, fov, roll, shake, sx, sy]]);

function ascentCam(c) {
  const t = c.u * AL;
  const [back, az, el, lnd, lb, fov, roll, shake, sx, sy] = key(c.u, ATRACK);
  // measured from the flight line while far off, from the body itself at the end (to meet the next camera)
  const meet = smooth(11.2, 13, t);
  const centre = mix3(c.path(-back), c.local(0, 0, back), meet);
  const subject = mix3(c.path(-lb), c.local(0, 0, lb), meet);
  const a = az * D2R, e = el * D2R, d = Math.exp(lnd);
  const pos = add(centre, [Math.sin(a) * Math.cos(e) * d, Math.sin(e) * d, Math.cos(a) * Math.cos(e) * d]);
  pos[1] = Math.max(pos[1], 3.2);
  return {
    pos, look: aim(pos, subject, sx, sy, fov), fov, roll, shake,
    aperture: SMOOTH_BLUR,
    exposure: key(c.u, [[0, 0.9], [2.8, 0.96], [6.5, 1.04], [10, 0.96], [11, 0.92], [13, 0.86]].map(([s, v]) => [s / AL, v])),
    bloom: mix(key(c.u, [[0, 0.09], [0.5, 0.075], [1, 0.062]]), 0.08, meet),
  };
}

function ascentPerf(c) {
  const t = c.u * AL, T = 84 + t;
  const k = list => key(t, list);
  return {
    yaw: k([[0, 0], [1.4, 0.1], [2.8, 0.2], [4.2, 0], [6, 0.05], [7.2, 0.55], [8.2, 0.45], [9.4, 0], [13, 0]]) + 0.04 * sway(T, 1),
    // eyes on the cliff top before it pulls up
    pitch: k([[0, 0], [1.8, 0.16], [2.9, 0.3], [4.4, 0.12], [6, 0], [7.2, -0.08], [9, 0.14], [11, 0.1], [13, 0.08]]) + 0.025 * sway(T, 3),
    roll: k([[0, 0], [2.8, -0.08], [5, 0], [7.2, 0.16], [9, 0], [13, 0]]) + 0.03 * sway(T, 5),
    gaze: [0.6, k([[0, 0], [1.4, 0.5], [3.4, 0.6], [5, 0.3], [13, 0.3]])],
    lookLens: smooth(6.5, 7.0, t) * (1 - smooth(8.2, 8.8, t)),
    jaw: k([[0, 0.05], [2.6, 0.1], [3.4, 0.5], [4.6, 0.3], [6, 0.08], [13, 0.08]]),
    snarl: k([[0, 0.1], [2.6, 0.3], [3.4, 0.85], [5, 0.5], [7, 0.25], [13, 0.3]]),
  };
}

// ================================================================================== cloud and roar
const ROAR_CUT = 0.43;

function cloud(c) {
  const u = c.u;
  // The lens climbs with it, close under the great body, wheeling a third of a turn: the rim city and the falls
  // drop away behind, we punch through the cloud base with it, then it outruns us into the gold and is gone.
  const body = c.local(0, 0, 24);
  const radius = key(u, [[0, 47], [0.45, 33], [0.75, 38], [1, 52]]);
  const phi = key(u, [[0, 1.0], [0.5, 0.3], [1, -0.55]]);
  const lag = smooth(0.6, 1.1, u);
  const dy = key(u, [[0, -8], [0.5, -23], [1, -36]]) - 105 * lag * lag;
  const pos = add(body, [radius * Math.sin(phi), dy, radius * Math.cos(phi)]);
  const look = c.local(0, 0, key(u, [[0, 21], [0.5, 17], [1, 13]]));
  return {
    pos, look,
    // rolled so the body slashes diagonally across the wide frame, and the roll unwinds as we spiral
    up: rolled(look, pos, [0, 1, 0], key(u, [[0, -1.22], [0.5, -1.1], [1, -0.92]])),
    fov: key(u, [[0, 50], [0.5, 55], [1, 50]]),
    shake: key(u, [[0, 0.3], [0.45, 0.85], [1, 0.25]]),
    exposure: key(u, [[0, 0.86], [0.62, 0.74], [0.86, 0.34], [1, 0.07]]),
    finale: smooth(0.6, 1, u),
    bloom: key(u, [[0, 0.08], [0.7, 0.1], [1, 0.17]]),
    aperture: SMOOTH_BLUR,
  };
}

/** The head-locked roar camera at position u of the face-to-face half; h is the helper set (c, or c.at(w)). */
function roarPose(h, u) {
  // Dead ahead, straight down the throat. It surfaces from far off; the lens creeps in and lifts a little above
  // the muzzle, so the torrent of the roar pours past underneath and nothing hides the face.
  const x = key(u, [[0, 0.5], [0.34, 0.8], [0.57, 0.3], [1, 0.2]]);
  const y = key(u, [[0, -1.0], [0.34, 0.1], [0.5, 3.4], [0.62, 6.2], [1, 5.6]]);
  // distance ahead of the head: it comes on, the blast jolts the lens, then we are drawn towards the maw
  const ahead = key(u, [[0, 68], [0.2, 47], [0.35, 29.5], [0.465, 20.5], [0.525, 19.6], [0.6, 22.2], [0.8, 18.6], [1, 15.8]]);
  const pos = h.local(x, y, -ahead);
  const look = h.local(0, key(u, [[0, 0.5], [0.46, 0.25], [0.58, 0.5], [1, 0.9]]), key(u, [[0, -4.5], [1, -5.0]]));
  return { pos, look, up: rolled(look, pos, h.head.u, key(u, [[0, 0], [0.47, 0.02], [0.57, -0.12], [1, -0.19]])) };
}

function roarFace(c) {
  const u = c.u;
  const pose = roarPose(c, u);
  // the lens follows most of the head's draw-back, so the breath is seen without the face leaving the frame
  const follow = 0.75 * (1 - smooth(0.62, 0.9, u));
  pose.look = add(pose.look, mul(sub(c.face, c.local(0, 0.6, -4.5)), follow));
  return {
    ...pose,
    fov: key(u, [[0, 28], [0.2, 24], [0.32, 20], [0.45, 25], [0.57, 39], [1, 40]]),
    // dim silence, a shape in the cloud; the eyes snap open; light floods in as it surfaces; then the ROAR
    eyeOpen: smooth(0.23, 0.29, u),
    roar: smooth(0.465, 0.56, u),
    exposure: key(u, [[0, 0.07], [0.09, 0.3], [0.22, 0.62], [0.44, 0.76], [0.55, 0.94], [0.68, 0.77], [1, 0.73]]),
    bloom: key(u, [[0, 0.17], [0.25, 0.14], [0.45, 0.08], [0.55, 0.15], [0.7, 0.07], [1, 0.07]]),
    finale: key(u, [[0, 1], [0.45, 0.9], [1, 0.75]]),
    aperture: key(u, [[0, 0.03], [0.5, 0.035], [0.7, 0.05], [1, 0.05]]), focus: c.eye,
    shake: key(u, [[0, 0.015], [0.46, 0.04], [0.545, 1.25], [0.78, 0.7], [1, 0.85]]),
  };
}

const roarCam = c => c.u < ROAR_CUT ? cloud({ ...c, u: c.u / ROAR_CUT }) : roarFace({ ...c, u: (c.u - ROAR_CUT) / (1 - ROAR_CUT) });

function roarPerf(c) {
  const T = c.T;
  if (c.u < ROAR_CUT) {
    return {
      yaw: 0.1 * sway(T, 2), pitch: 0.1 + 0.03 * sway(T, 4), roll: 0.08 * sway(T, 6),
      gaze: [0.6, 0.35], lookLens: 0, jaw: 0.1, snarl: 0.2,
    };
  }
  const s = (c.u - ROAR_CUT) / (1 - ROAR_CUT), k = list => key(s, list);
  const calm = 1 - smooth(0.36, 0.47, s);
  return {
    // surfacing head bowed; the eyes open and find us; the head draws back with the breath; then it is thrust at us
    yaw: k([[0, 0.16], [0.22, 0.12], [0.34, 0.02], [0.47, 0], [1, 0]]) + 0.03 * sway(T, 1) * calm,
    pitch: k([[0, -0.18], [0.22, -0.14], [0.3, -0.05], [0.435, 0.23], [0.465, 0.24], [0.54, 0.0], [0.7, 0.05], [1, 0.04]]),
    roll: k([[0, 0.12], [0.3, 0.02], [0.43, -0.06], [0.55, 0], [1, 0]]),
    gaze: [0, 0],
    lookLens: smooth(0.2, 0.3, s),
    jaw: k([[0, 0], [0.31, 0], [0.43, 0.26], [0.47, 0.18], [0.56, 0], [1, 0]]),
    snarl: k([[0, 0], [0.28, 0.08], [0.43, 0.6], [0.52, 1], [1, 0.95]]),
  };
}

// ================================================================================== pullback + reveal
const ROAR_END_W = 43.4, T_PULL = 4.2, T_REVEAL = 14;
// [tau, right, up, width]: gentle camera-space nudges so no sky lantern (particles.js) ever swallows the lens
const DODGE = [[5.07, -9, -3, 0.8], [10.37, 0, -15, 0.8], [12.4, 3, -3, 0.8]];

/** One continuous move; tau = film seconds since the start of 'pullback'. */
function crane(c, tau) {
  // where the roar left the lens, expressed as view yaw / pitch / distance so we can wheel round from it
  const end = roarPose(c.at(ROAR_END_W), 1);
  const e = sub(end.look, end.pos), d0 = Math.hypot(...e), f0 = mul(e, 1 / d0);
  const yaw0 = Math.atan2(f0[0], -f0[2]) / D2R, pitch0 = Math.asin(f0[1]) / D2R;

  // (at 11.2 it has swung out to the dragon's flank, a little ahead of the head, to be looked at)
  const yaw = key(tau, [[0, yaw0], [1.3, -92], [2.7, -62], [4.2, -44], [6.6, -34], [8.8, -52], [11.3, -90], [13.5, -40], [15.8, -18], [18.2, -7]]);
  const pitch = key(tau, [[0, pitch0], [1.3, -25], [2.8, -5], [4.5, 8], [5.7, 7], [8.7, -9], [11.4, -5], [14, -11.5], [18.2, -6]]);
  const dist = key(tau, [[0, d0], [0.5, d0 + 9], [1.2, 66], [2.1, 122], [3.0, 124], [4.2, 94], [6.0, 62], [8.6, 54], [10.9, 33], [12.2, 32], [14.4, 54], [16, 68], [18.2, 80]]);
  const back = key(tau, [[0, 42], [7.4, 42], [10.7, 9], [12.2, 9], [15.2, 40], [18.2, 40]]);
  const sx = key(tau, [[0, 0], [2.6, 0], [4.2, -0.04], [6.0, -0.05], [8.6, -0.08], [11.4, 0.0], [14, -0.1], [18.2, -0.12]]);
  const sy = key(tau, [[0, 0], [1.1, -0.05], [2.1, -0.12], [3.0, -0.09], [4.2, -0.02], [6.0, 0], [8.6, -0.08], [10.5, -0.34], [11.8, -0.14], [14, -0.05], [18.2, -0.08]]);
  const full = key(tau, [[0, 2 * Math.atan(Math.tan(20 * D2R) / BAR_VISIBLE) / D2R], [2.8, 57], [4.2, 58], [8.6, 62], [11.4, 52], [14.4, 60], [18.2, 58]]);

  const end1 = roarPose(c, 1);
  const target = mix3(end1.look, c.path(-back), smooth(0, 2.6, tau));
  const y = yaw * D2R, p = pitch * D2R, t = Math.tan(full * D2R / 2);
  const F = [Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
  const up = norm(mix3(end1.up, [0, 1, 0], smooth(0, 2.9, tau)));
  const R = norm([F[1] * up[2] - F[2] * up[1], F[2] * up[0] - F[0] * up[2], F[0] * up[1] - F[1] * up[0]]);
  const U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  // place the lens so that the dragon sits exactly at (sx, sy) of the full frame
  const ray = norm(add(F, add(mul(R, sx * t * 16 / 9), mul(U, sy * t))));
  let pos = add(target, mul(ray, -dist));
  for (const [at, right, upward, width] of DODGE) {
    const g = Math.exp(-(((tau - at) / width) ** 2));
    pos = add(pos, add(mul(R, right * g), mul(U, upward * g)));
  }
  const bars = 1 - smooth(T_PULL + 0.12 * T_REVEAL, T_PULL + 0.43 * T_REVEAL, tau);
  const vis = 1 + (BAR_VISIBLE - 1) * bars;
  return {
    // (the look point starts as near as the roar's, so the shake does not change size at the join)
    pos, look: add(pos, mul(F, mix(d0, 100, smooth(0, 1.6, tau)))), up, bars,
    fov: 2 * Math.atan(t * vis) / D2R,          // the bars open onto MORE picture, never a zoom
    exposure: key(tau, [[0, 0.72], [4.2, 0.68], [9, 0.66], [11.2, 0.82], [12.6, 0.8], [15, 0.65], [18.2, 0.66]]),
    finale: key(tau, [[0, 0.75], [4.2, 1], [18.2, 1]]),
  };
}

function pullback(c) {
  const tau = c.u * T_PULL;
  return {
    ...crane(c, tau),
    roar: 1 - smooth(0.15, 1.5, tau),
    aperture: Math.max(SMOOTH_BLUR, 0.19 * (1 - smooth(0, 1.2, tau))), focus: c.eye,
    bloom: key(tau, [[0, 0.07], [4.2, 0.058]]),
    shake: key(tau, [[0, 0.85], [0.7, 0.5], [2, 0.08], [4.2, 0.03]]),
  };
}

function reveal(c) {
  return { ...crane(c, T_PULL + c.u * T_REVEAL), bloom: 0.057, shake: 0.015 };
}

function pullbackPerf(c) {
  const tau = c.u * T_PULL, T = c.T;
  const free = smooth(1.7, 3.4, tau);          // calm while the fire still pours, then it stretches itself
  return {
    yaw: 0.12 * sway(T, 1) * free,
    pitch: mix(0.04, 0.14, free), roll: 0.09 * sway(T, 3) * free,
    gaze: [0.5 * free, 0.2 * free], lookLens: 1 - smooth(1.4, 2.4, tau),
    jaw: 0, snarl: 0.95 * (1 - smooth(0.8, 2.6, tau)),
  };
}

function revealPerf(c) {
  const r = c.u * T_REVEAL, T = c.T;
  const to = c.turnTo(crane(c, T_PULL + r).pos);
  // one long, curious sweep of the head over the city (out to its left, round to its right, looking down) ...
  const swing = key(r, [[0, 0], [0.8, -0.1], [2.4, -0.55], [5.0, 0.6], [6.0, 0.75], [7.2, 0.65], [9, 0.45], [10.8, 0], [14, 0]]);
  const dip = key(r, [[0, 0.12], [1, 0.1], [2.5, -0.3], [4.5, -0.42], [5.6, -0.3], [7, 0], [10.6, 0.14], [14, 0.1]]);
  const city = smooth(1.2, 2.6, r) * (1 - smooth(5.0, 6.2, r));
  const us = smooth(5.4, 7.0, r) * (1 - smooth(8.4, 11.6, r));      // ... then, once, at us
  return {
    yaw: mix(swing + 0.1 * sway(T, 1) * (1 - city), clamp(to.yaw * 1.15, -1.15, 1.15), us),
    pitch: mix(dip + 0.045 * sway(T, 3), clamp(to.pitch, -0.3, 0.4), us),
    roll: 0.07 * sway(T, 5) + 0.14 * city * Math.tanh(swing * 2.5) + 0.2 * us,      // head cocked: curious
    gaze: [mix(0.5, -0.5, city), mix(0.2, -0.65, city)],
    lookLens: smooth(5.6, 6.3, r) * (1 - smooth(9.0, 9.8, r)),
    jaw: 0.16 * smooth(6.8, 7.5, r) * (1 - smooth(8.3, 9.3, r)),
    snarl: 0.1 * us,
  };
}

export default [
  { id: 'ascent', len: AL, world: AW,
    note: 'Under the moon bridge, off the sea in a column of spray, straight up the cliff beside the waterfall at rocket speed, and into the cloud.',
    perf: ascentPerf, cam: ascentCam },
  { id: 'roar', len: 8.4, world: [[0, 40.8], [ROAR_CUT, 42.3], [1, 43.4]],
    note: 'CLIMAX: through golden cloud; dim silence; the face surfaces, eyes snap open, and it ROARS down the lens.',
    perf: roarPerf,
    cam: c => {            // a breath of true darkness where the climbing lens becomes the waiting one
      const gap = Math.abs(c.u - ROAR_CUT) * 8.4;
      // the impact of the great roar: the lens is shoved, rattled and flooded with light
      const o = roarCam(c), punch = c.ease(102.92, 103.12, c.T) * (1 - c.ease(103.25, 104.7, c.T));
      return { ...o, dim: 0.015 + 0.985 * c.ease(0, 0.42, gap),
        fov: o.fov * (1 + 0.13 * punch), shake: (o.shake ?? 0.04) * (1 + 0.7 * punch) + 0.45 * punch,
        exposure: (o.exposure ?? 0.8) * (1 + 0.1 * punch), bloom: (o.bloom ?? 0.08) + 0.05 * punch };
    } },
  // world time and its rate run unbroken from roar through reveal, so the joins cannot be seen
  { id: 'pullback', len: T_PULL, world: [[0, 43.4], [0.15, 43.544], [0.85, 45.534], [1, 46.0]],
    note: 'Continuous from the roar: the blast hurls the lens back, it wheels round the unfurling dragon, first glimpse of the city.',
    perf: pullbackPerf, cam: pullback },
  { id: 'reveal', len: T_REVEAL, world: [[0, 46.0], [1, 54.0]],
    note: 'THE REVEAL: the bars open on the endless golden city; the dragon looks back over it, looks at us, and flies on into the sun.',
    perf: revealPerf, cam: reveal },
];
