// Takes 1-3: the awakening, the dive, the pagoda coil. Long, continuous, directed camera moves.
import { flow, aim, smooth, ease5, add, sub, mul, norm, cross, mix, mix3, clamp, UP } from './camkit.js';

// ------------------------------------------------------------------------------------------ helpers
/** The head's heading flattened to the horizon, as an offset frame: x right, y up, d metres behind the head. */
function flat(c) {
  const f = norm([c.head.f[0], 0, c.head.f[2]]), r = cross(f, UP);
  return (x, y, d) => add(c.head.p, add(mul(r, x), add(mul(UP, y), mul(f, -d))));
}
/** From a point, in the head frame: az 0 = dead ahead, +PI/2 = off the right cheek; el up. */
function aroundHead(c, centre, az, el, dist) {
  const h = c.head;
  return add(centre, mul(add(add(mul(h.f, Math.cos(az) * Math.cos(el)), mul(h.r, Math.sin(az) * Math.cos(el))), mul(h.u, Math.sin(el))), dist));
}
/** A look target that swings the view part-way (k) from `look` towards the direction of `other`. */
function turnTowards(pos, look, other, k) {
  return add(pos, mul(norm(mix3(norm(sub(look, pos)), norm(sub(other, pos)), k)), 100));
}
const blink = (s, at) => 1 - smooth(at - 0.13, at, s) * (1 - smooth(at + 0.04, at + 0.26, s));
/** A quick jump of the eye (a saccade) at time t. */
const jump = (s, t) => smooth(t, t + 0.12, s);

// ------------------------------------------------------------------------------------------ take 1: awaken
const A_LEN = 15;
const eyeRest = c => c.local(1.77, 1.21, -3.54);
function awakenPos(c, s, eye = eyeRest(c)) {
  const az = flow(s, [[0, 1.60], [3, 1.50], [5, 1.34], [7, 1.02], [9.2, 0.74]]);
  const el = flow(s, [[0, 0.03], [3, 0.04], [5, 0.0], [7, -0.08], [9.2, -0.11]]);
  const dist = Math.exp(flow(s, [[0, 1.13], [1.4, 1.17], [3, 1.27], [4.4, 1.50], [5.6, 1.95], [7.2, 2.58], [9.2, 2.98]]));
  const near = aroundHead(c, eye, az, el, dist);
  if (s < 6.8) return near;
  const o = flow(s, [
    [6.8, [11.0, -0.4, -13.0]], [8.8, [13.6, -1.2, -18.6]], [10.0, [8.0, 10.0, -20.0]], [11.0, [-9.0, 18.0, -14.0]],
    [12.0, [-27.0, 19.0, 9.0]], [13.0, [-46.0, 29.0, 40.0]], [14.0, [-56.0, 39.0, 60.0]], [15.0, [-60.0, 42.0, 72.0]],
  ]);
  return mix3(near, flat(c)(...o), ease5(6.8, 9.4, s));
}
const awaken = {
  id: 'awaken', len: A_LEN, world: [[0, 0.9], [0.27, 1.07], [0.55, 1.42], [0.8, 2.05], [1, 3.4]],
  note: 'The closed eye opens, looks about and finds the lens; one move back to the face, up over the antlers, down the mane to the whole dragon above the rim city.',
  perf: c => {
    const s = c.u * A_LEN;
    // the head turns to regard the lens, then looks ahead again as the lens leaves it
    const look = ease5(5.4, 8.2, s) * (1 - ease5(9.4, 11.6, s));
    const t = c.turnTo(awakenPos(c, Math.min(s, 9.0)));
    const breath = smooth(8.0, 8.7, s) * (1 - smooth(8.9, 10.2, s));
    const wake = 0.012 * Math.sin(s * 2.1 - 1.2);
    return {
      yaw: look * t.yaw * 0.55 + 0.05 * smooth(2.5, 5, s) * Math.sin(s * 0.9) * (1 - look) * (1 - smooth(12, 14, s)),
      pitch: look * t.pitch * 0.6 + wake + 0.09 * breath - 0.08 * smooth(13.0, 15.0, s),
      roll: look * -0.07,
      gaze: [0.8 * jump(s, 3.05) - 1.55 * jump(s, 3.95) + 0.75 * jump(s, 4.7), 0.3 * jump(s, 3.05) - 0.25 * jump(s, 3.95) - 0.05 * jump(s, 4.7)],
      lookLens: smooth(4.65, 4.95, s) * (1 - smooth(9.6, 10.6, s)),
      snarl: 0.65 * breath + 0.3 * smooth(13.2, 14.6, s),
      jaw: 0.15 * breath,
    };
  },
  cam: c => {
    const s = c.u * A_LEN;
    const pos = awakenPos(c, s, c.eye);
    const fov = flow(s, [[0, 20.5], [3, 22], [5, 25], [7, 29], [9, 31], [10.8, 48], [12.2, 49], [13.8, 40], [15, 45]]);
    // what the lens holds: the eye, the face, then a point sliding down the body
    const d = flow(s, [[9, 0], [10, -1.5], [11, -1], [12, 9], [13, 31], [14, 42], [15, 42]]);
    const body = c.local(0, flow(s, [[9, 2], [11, 3], [13, 0], [15, -6]]), Math.max(0.01, d));
    const subject = mix3(mix3(c.eye, c.face, ease5(4.8, 7.8, s)), body, ease5(8.8, 10.6, s));
    const sx = flow(s, [[0, -0.14], [3, -0.12], [5.5, 0.02], [8, 0.14], [9.5, 0.1], [11, 0], [13, -0.04], [15, 0.08]]);
    const sy = flow(s, [[0, -0.02], [5, 0.0], [8, 0.03], [9.3, 0.12], [10.2, 0.2], [11.2, 0.16], [12.5, 0.06], [14, -0.06], [15, -0.1]]);
    const open = flow(s, [[0, 0], [1.15, 0], [1.55, 0.22], [1.9, 0.17], [2.4, 0.72], [2.75, 0.96], [3.1, 1], [15, 1]]);
    const near = 1 - smooth(9.5, 11.0, s);
    return {
      pos, look: aim(pos, subject, sx, sy, fov), fov,
      eyeOpen: clamp(open, 0, 1) * blink(s, 3.98) * blink(s, 7.9),
      aperture: mix(0.035, 0.09, smooth(4, 7, s)) * near, focus: c.eye,
      shake: 0.006 + 0.03 * smooth(8, 11, s) + 0.14 * smooth(13.2, 15, s),
      exposure: mix(mix(1.08, 0.96, smooth(2.5, 8, s)), 0.77, smooth(12, 14, s)),
      shadowHalf: mix(190, 420, smooth(9, 12, s)),
    };
  },
};

// ------------------------------------------------------------------------------------------ take 2: dive
const D_LEN = 14;
/** Camera station about the dragon: az 0 = dead ahead of its heading, +PI/2 = off its right, PI = behind. */
function station(c, anchor, az, el, dist) {
  const f = norm([c.head.f[0], 0, c.head.f[2]]), r = cross(f, UP), h = Math.cos(el) * dist;
  return add(anchor, add(add(mul(f, Math.cos(az) * h), mul(r, Math.sin(az) * h)), mul(UP, Math.sin(el) * dist)));
}
function divePos(c, s) {
  // while we stand off for the scale, the lens trails the dragon in time so that it sweeps down through the frame
  const lag = 0.2 * smooth(1.6, 4.2, s) * (1 - smooth(5.8, 8.2, s));
  const anchor = c.at(c.w - lag).head.p;
  const az = flow(s, [[-1.5, 2.7], [0, 2.62], [1.8, 2.36], [3.2, 1.55], [4.6, 0.80], [6.2, 0.66], [7.7, 1.2], [9.0, 0.82], [10.7, 0.42], [11.8, 1.05], [12.8, 2.05], [14, 2.42]]);
  const el = flow(s, [[-1.5, 0.36], [0, 0.36], [1.8, 0.42], [3.2, 0.18], [4.6, 0.03], [6.2, 0.0], [7.7, 0.12], [9.0, 0.0], [10.7, -0.14], [11.8, 0.1], [12.8, 0.27], [14, 0.14]]);
  const dist = Math.exp(flow(s, [[-1.5, 5.05], [0, 4.93], [1.8, 4.84], [3.2, 5.06], [4.6, 5.28], [6.2, 4.92], [7.7, 3.9], [9.0, 3.06], [10.7, 3.05], [11.8, 3.3], [12.8, 3.85], [14, 4.08]]));
  return station(c, anchor, az, el, dist);
}
const dive = {
  id: 'dive', len: D_LEN, world: [[0, 3.4], [0.25, 4.25], [0.45, 4.95], [0.65, 6.05], [0.78, 6.82], [1, 9.2]],
  note: 'Over the rim after it; a mile of cliff, the dragon a ribbon beside the falls; the rush back in to ride by its head under the soaring bridge, then down at the pagoda.',
  perf: c => {
    const s = c.u * D_LEN;
    const look = ease5(7.0, 9.0, s) * (1 - ease5(10.9, 12.4, s));
    const t = c.turnTo(divePos(c, clamp(s, 8.4, 11.0)));
    const down = 1 - smooth(5.5, 8, s);
    const rush = smooth(10.0, 10.7, s) * (1 - smooth(11.4, 12.4, s));
    return {
      yaw: look * t.yaw * 0.45 + 0.06 * Math.sin(s * 0.8) * (1 - look),
      pitch: look * t.pitch * 0.6 - 0.16 * down,
      roll: 0.12 * look,
      gaze: [0.2, -0.6 * down],
      lookLens: smooth(7.6, 8.2, s) * (1 - smooth(11.2, 11.8, s)),
      snarl: 0.75 * rush + 0.2 * look,
      jaw: 0.3 * rush,
    };
  },
  cam: c => {
    const s = c.u * D_LEN;
    const pos = divePos(c, s);
    const fov = flow(s, [[0, 44], [1.8, 50], [3.2, 40], [4.6, 31], [6.2, 33], [7.7, 50], [9.0, 48], [10.7, 62], [11.8, 68], [14, 54]]);
    // what the lens holds: a point on the body, or ahead on the path at the very end
    const d = flow(s, [[0, 18], [1.8, 25], [3.2, 35], [4.6, 45], [6.2, 38], [7.7, 8], [9.0, 1], [10.7, 0], [11.8, 3], [12.8, 4], [14, 0]]);
    const body = c.local(0, 0, Math.max(0.01, d));
    let subject = mix3(body, c.face, ease5(7.6, 9.0, s) * (1 - ease5(11.0, 12.2, s)));
    subject = mix3(subject, c.local(0, 0, 2), ease5(11.8, 13.6, s));
    const sx = flow(s, [[0, 0.0], [3.2, 0.05], [4.6, -0.05], [6.2, 0.05], [7.7, 0.0], [9.0, -0.12], [10.7, -0.08], [12, 0.05], [14, 0.0]]);
    const sy = flow(s, [[0, -0.12], [1.8, 0.1], [3.2, 0.17], [4.6, 0.3], [6.2, 0.26], [7.7, 0.03], [9.0, -0.08], [10.7, -0.34], [11.8, -0.2], [14, -0.1]]);
    return {
      // at the end the lens lifts from the dragon to what it is heading for
      pos, look: turnTowards(pos, aim(pos, subject, sx, sy, fov), [90, 190, 1710], 0.46 * ease5(11.7, 14, s)), fov,
      roll: flow(s, [[0, 0], [1.8, -0.08], [3.4, 0.1], [5, 0], [6.4, 0], [7.8, -0.2], [9.2, -0.05], [10.7, 0.12], [11.8, 0.2], [12.9, -0.12], [14, 0]]),
      shake: flow(s, [[0, 0.05], [2, 0.18], [4.5, 0.06], [6.3, 0.08], [7.8, 0.4], [9.2, 0.18], [10.4, 0.3], [10.9, 0.9], [11.8, 0.5], [14, 0.25]]),
      exposure: flow(s, [[0, 0.8], [1.8, 0.86], [4, 0.98], [14, 1.0]]),
      shadowHalf: 520,
    };
  },
};

// ------------------------------------------------------------------------------------------ take 3: coil
const C_LEN = 15;
/** Station about the grand pagoda: phi 0 = on its +Z side (where the dragon came from), positive = east. */
const tower = (phi, R, y) => [90 + Math.sin(phi) * R, y, 1710 + Math.cos(phi) * R];
const DEG = Math.PI / 180;
function coilPos(c, s) {
  // orbit the tower the same way the dragon winds, a little ahead of its head and close outside the coil, so the
  // head is huge in the near field and the body curves away round the tower; mid-turn the lens climbs and stands
  // off to show the whole ring of its wake about the pagoda, then swoops in again
  const phi = flow(s, [[0, -34], [2.0, -40], [3.7, -98], [5.2, -140], [6.7, -170], [8.2, -240], [9.6, -304], [11.4, -368]]) * DEG;
  const R = flow(s, [[0, 285], [2.0, 244], [3.7, 172], [5.2, 174], [6.7, 224], [8.2, 180], [9.6, 164], [11.4, 150]]);
  const y = flow(s, [[0, 102], [2.0, 104], [3.7, 196], [5.2, 212], [6.7, 282], [8.2, 204], [9.6, 158], [11.4, 125]]);
  // then wait on its line: ahead of the face, let it sweep by close outside, and fall in behind it
  const rig = c.path(
    flow(s, [[8.6, 80], [10.2, 52], [11.2, 25], [12.1, 8], [13.2, -12], [15, -10], [16.5, -8]]),
    flow(s, [[8.6, -26], [10.2, -22], [11.2, -18], [12.1, -19], [13.2, -25], [15, -23], [16.5, -21]]),
    flow(s, [[8.6, 16], [10.2, 8], [11.2, 3], [12.1, 3], [13.2, 11], [15, 8], [16.5, 7]]));
  return mix3(tower(phi, R, y), rig, ease5(9.2, 11.7, s));
}
const coil = {
  id: 'coil', len: C_LEN, world: [[0, 9.2], [0.2, 10.18], [0.4, 10.84], [0.62, 11.55], [0.75, 12.03], [0.87, 12.33], [1, 13.2]],
  note: 'It bursts through the arch and overhead, winds once round the 430 m pagoda while we orbit with it, sweeps past the lens looking into it, and we chase it down to the lantern streets.',
  perf: c => {
    const s = c.u * C_LEN;
    const look = ease5(9.4, 11.0, s) * (1 - ease5(12.6, 13.8, s));
    const t = c.turnTo(coilPos(c, 11.35 + 0.75 * Math.tanh((s - 11.35) / 0.75)));   // eased, never a hard stop
    const roarish = smooth(1.8, 2.5, s) * (1 - smooth(3.6, 4.6, s));
    return {
      yaw: look * t.yaw * 0.85 + 0.07 * Math.sin(s * 0.7 + 1.0) * (1 - look),
      pitch: look * t.pitch * 0.7 - 0.1 * smooth(13.0, 14.0, s),
      roll: -0.14 * look,
      gaze: [0.3, -0.3 * (1 - smooth(12.5, 13.5, s))],
      lookLens: Math.max(smooth(0.4, 0.8, s) * (1 - smooth(2.4, 3.0, s)), smooth(9.6, 10.2, s) * (1 - smooth(12.7, 13.2, s))),
      snarl: 0.6 * roarish + 0.35 * look,
      jaw: 0.32 * roarish + 0.18 * look,
    };
  },
  cam: c => {
    const s = c.u * C_LEN;
    const pos = coilPos(c, s);
    const mid = c.local(0, 0, flow(s, [[0, 14], [3, 28], [5, 40], [8.5, 38], [10.2, 14], [11.5, 3], [15, 3]]));
    // through the arch and overhead: the dragon; round the tower: the dragon and the tower share the frame
    const axis = [90, mid[1] + flow(s, [[4, 6], [6.7, -14], [8, 4]]), 1710];
    // the face while it comes at us; then the steadier neck, so that the head sweeps by and the lens does not whip
    let subject = mix3(mid, mix3(c.face, c.local(0, 0.5, 2), ease5(11.0, 12.2, s)), ease5(9.6, 11.0, s));
    subject = mix3(subject, axis, flow(s, [[0, 0], [2.6, 0], [3.7, 0.3], [5.2, 0.34], [6.7, 0.7], [8.2, 0.34], [9.4, 0.15], [10.4, 0], [15, 0]]));
    // at the end run alongside the neck, the pagoda wheeling away behind it
    subject = mix3(subject, c.local(0, 0, 8), ease5(11.9, 14.2, s));
    const fov = flow(s, [[0, 22], [1.4, 33], [2.6, 48], [3.7, 43], [5.2, 40], [6.7, 45], [8.2, 39], [9.6, 40], [11.6, 48], [13, 60], [15, 66]]);
    const sx = flow(s, [[0, 0.0], [2.5, -0.05], [5, 0.0], [8, 0.0], [10, 0.08], [11.4, 0.06], [12.4, -0.04], [13.5, -0.1], [15, -0.14]]);
    const sy = flow(s, [[0, -0.1], [2.5, 0.05], [3.7, 0.1], [5.2, 0.13], [6.7, 0.04], [8, 0.07], [10, 0.0], [11.6, -0.04], [13, -0.04], [15, 0.0]]);
    return {
      pos, look: aim(pos, subject, sx, sy, fov), fov,
      roll: flow(s, [[0, 0], [2.4, 0.16], [4.5, -0.06], [7, -0.1], [10, -0.02], [11.8, -0.12], [13.2, 0.12], [15, 0]]),
      shake: flow(s, [[0, 0.06], [2, 0.3], [3.2, 0.12], [6, 0.03], [9.5, 0.06], [11.8, 0.42], [13.2, 0.22], [15, 0.3]]),
      shadowHalf: 420,
    };
  },
};

export default [
  awaken,
  dive,
  coil,
];
