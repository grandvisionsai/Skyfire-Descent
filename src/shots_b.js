// Takes 4-5: the lantern canyon (with bullet time) and the mirror harbour. Each is ONE continuous move.
// Camera positions are written in the flight corridor's own coordinates (arc length along the path, metres right,
// metres up), so the lens follows the bends of the street and the harbour and cannot wander into the buildings.
import { key, aim, smooth, add, sub, mul, mix, mix3, norm, clamp } from './camkit.js';
import * as C from './choreography.js';

/** A point of the corridor: arc length s, metres right of the path, metres above it. */
const rig = (s, lat, up) => { const q = C.pathAt(s); return add(q.p, add(mul(q.r, lat), mul(q.u, up))); };
// averaging weights over +-12 m of corridor: the path's curvature steps at its control points, and a lens or a
// view hung off the raw frame would feel each step as a hitch
const TAPS = [[-12, 1], [-6, 2], [0, 3], [6, 2], [12, 1]];
/** Direction at arc length s: yaw from the way ahead (+ right), pitch (+ up). */
const heading = (s, yaw, pitch) => {
  const t = TAPS.reduce((p, [d, w]) => add(p, mul(C.pathAt(s + d).t, w / 9)), [0, 0, 0]);
  const h = norm([t[0], 0, t[2]]), r = [-h[2], 0, h[0]], k = Math.cos(pitch);
  return [(h[0] * Math.cos(yaw) + r[0] * Math.sin(yaw)) * k, Math.sin(pitch), (h[2] * Math.cos(yaw) + r[2] * Math.sin(yaw)) * k];
};
const dirTo = (a, b) => norm(sub(b, a));
const turnDir = (a, b, k) => norm(mix3(a, b, k));
/** A slow living sway so a directed head is never frozen. */
const sway = (T, a) => Math.sin(T * 0.83 + a) * 0.6 + Math.sin(T * 1.91 + a * 2.3) * 0.4;

// ================================================================================== the lantern canyon
const CL = 21;
const cu = t => t / CL;
// world time at film second t: a fast plunge, the near-freeze round the head, the snap, then street speed
const CW = [[0, 13.2], [4.3, 15.30], [5.5, 15.73], [9.4, 15.945], [10.2, 16.28], [13.0, 18.42], [16.5, 20.50], [21, 23.2]]
  .map(([t, w]) => [cu(t), w]);
const headS = t => C.sAt(key(cu(t), CW));
// lens: [film s, metres ahead of the head origin, metres right, metres above the path]
const CCAM = [
  [0.0, -104, 8.0, 17.0],      // high behind: the whole dragon pouring down into the lantern street
  [1.2, -66, 8.6, 9.0],        // swooping after it, through the first gate
  [2.4, -33, 9.4, 5.4],
  [3.7, -12, 9.8, 3.6],       // drawing up the neck
  [4.6, -3.5, 9.1, 0.9],
  [5.5, 1.5, 10.0, 1.4],       // time stops: beside the head ...
  [6.7, 7.0, 10.0, 1.1],
  [8.2, 10.5, 10.0, 0.4],      // ... gliding round to meet its eyes
  [9.4, 12.2, 9.7, 1.1],
  [10.2, -12, 11.5, 2.2],      // snap: the head is gone past
  [11.0, -37, 11.1, 4.6],
  [12.0, -70, 11.2, 3.8],
  [13.0, -110, 9.0, 3.4],      // the tail goes by
  [13.7, -115, 7.0, 10.0],     // crane up, over the roof of the third gate
  [14.5, -113, 5.0, 35.0],     // the whole serpent weaving down the glowing canyon
  [15.2, -103, 6.5, 36.0],
  [15.9, -72, 9.0, 24.0],
  [16.5, -40, 10.2, 15.0],     // diving down past the length of it
  [17.0, -13, 9.9, 5.6],
  [17.5, 5.5, 10.0, 1.4],
  [18.1, 13.5, 10.2, 1.1],      // in front of the face: the roar
  [18.7, 12.5, 10.6, 0.5],
  [19.4, 11.5, 10.5, 0.8],
  [20.2, -2, 9.0, 3.6],        // it surges past us once more ...
  [21.0, -24, 6.0, 6.0],       // ... and charges the water gate
];
const CTRACK = CCAM.map(([t, rel, lat, up]) => [cu(t), [headS(t) + rel, lat, up]]);
const smoothRig = (s, lat, up) => TAPS.reduce((p, [d, w]) => add(p, mul(rig(s + d, lat, up), w / 9)), [0, 0, 0]);
// the track is also averaged over +-0.2 s so that no key lands as a jolt (the crest of the crane above all)
const canyonLens = u => {
  const [s, lat, up] = [[-0.2, 1], [-0.1, 2], [0, 3], [0.1, 2], [0.2, 1]].reduce((p, [d, w]) => add(p, mul(key(u + cu(d), CTRACK), w / 9)), [0, 0, 0]);
  return { s, pos: smoothRig(s, lat, up) };
};

/** The roar down the street (the shockwaves fire as it passes 0.3). */
const canyonRoar = t => smooth(17.15, 17.75, t) * (1 - smooth(19.1, 19.9, t));

function canyonPerf(c) {
  const t = c.u * CL, T = c.u * CL + 44;
  const to = c.turnTo(canyonLens(c.u).pos);
  // meet the lens in bullet time, watch it as the head goes by, then again for the roar
  const meet = smooth(6.0, 8.0, t) * (1 - smooth(9.5, 10.5, t));
  const front = smooth(17.3, 18.3, t) * (1 - smooth(19.2, 20.2, t));
  const k = meet + front;
  const roar = canyonRoar(t);
  return {
    yaw: mix(0.12 * sway(T, 1.0), clamp(to.yaw, -0.2, 0.2), k * 0.92),
    pitch: mix(0.05 * sway(T, 3.0), clamp(to.pitch, -0.22, 0.2), k * 0.85) + 0.10 * roar,
    roll: mix(0.05 * sway(T, 5.0), -0.12, meet) + 0.06 * roar * Math.sin(t * 5.0),
    // the eyes flick at the lanterns, then lock on the lens before the head has finished turning
    gaze: [0.75 * smooth(4.6, 5.3, t) * (1 - smooth(6.3, 6.7, t)), 0.35 * smooth(4.6, 5.3, t) * (1 - smooth(6.3, 6.7, t))],
    lookLens: Math.max(smooth(6.35, 6.75, t) * (1 - smooth(10.2, 10.8, t)), smooth(17.0, 17.5, t) * (1 - smooth(19.7, 20.3, t))),
    jaw: 0.25 * smooth(9.4, 10.0, t) * (1 - smooth(11.5, 12.5, t)),
    snarl: Math.max(0.55 * meet * smooth(7.6, 9.2, t), roar),
  };
}

/** [film s, value] keys of a take of length L, read at film second t. */
const track = (t, keys) => key(t, keys);

function canyonCam(c) {
  const t = c.u * CL;
  const { s, pos } = canyonLens(c.u);
  const fov = track(t, [[0, 60], [1.4, 58], [4.0, 52], [6.0, 43], [9.0, 40], [9.5, 43], [10.4, 63], [12.6, 64], [14.5, 62], [15.4, 60], [16.5, 56], [17.5, 48], [18.2, 47], [18.8, 52], [19.5, 50], [21, 52]]);

  // on the dragon: the street ahead first, then more and more the face itself
  const subject = mix3(rig(c.s + 14 - 30 * (1 - smooth(0.3, 2.6, t)), 0, 0.5), c.face, smooth(2.2, 5.4, t));
  const sx = track(t, [[0, 0.03], [4.5, -0.04], [6.5, -0.11], [9.4, -0.1], [11, 0], [17.4, 0], [18.7, -0.08], [19.4, -0.06], [21, 0]]);
  const sy = track(t, [[0, -0.12], [3.0, -0.08], [6.0, -0.04], [9.4, 0.0], [11, -0.05], [16, -0.05], [18, 0.02], [19.4, 0.0], [21, -0.05]]);
  const onDragon = dirTo(pos, aim(pos, subject, sx, sy, fov));
  // free of the face: broadside as the body streams past, after the tail, up over the weave, down its length, and
  // at the end round again to the way ahead
  const yaw = track(t, [[8.6, -2.52], [9.4, -2.52], [10.0, -1.72], [10.8, -1.40], [11.8, -1.45], [12.6, -1.00], [13.6, -0.22], [14.5, -0.06], [15.2, -0.12], [15.9, -0.28], [16.5, -0.52], [17.0, -0.99], [17.5, -1.72], [18.1, -2.45], [18.7, -2.60], [19.4, -2.38], [20.2, -1.34], [21, -0.22]]);
  const keyed = track(t, [[8.6, 0.0], [9.4, 0.0], [10.4, -0.12], [12.4, -0.14], [13.2, -0.08], [13.8, -0.16], [14.5, -0.47], [15.2, -0.47], [15.9, -0.38], [17.0, -0.2], [20.0, -0.08], [21, -0.04]]);
  // keep the face in frame on the way down
  const pitch = mix(keyed, Math.asin(onDragon[1]), smooth(15.5, 16.4, t) * (1 - smooth(19.5, 20.5, t)));
  const free = smooth(8.9, 9.7, t) * (1 - smooth(17.9, 18.5, t) * (1 - smooth(19.0, 19.9, t)));
  const dir = free > 0 ? turnDir(onDragon, heading(s, yaw, pitch), free) : onDragon;

  const roar = canyonRoar(t);
  const still = smooth(5.0, 6.2, t) * (1 - smooth(9.3, 9.8, t));
  const snapKick = smooth(9.35, 9.9, t) * (1 - smooth(11.2, 12.8, t));
  return {
    pos, look: add(pos, mul(dir, 30)), fov,
    roll: track(t, [[0, -0.07], [1.5, 0.05], [3.5, -0.04], [5.5, -0.03], [8.5, -0.09], [9.4, -0.08], [10.6, 0.10], [12.5, 0.02], [14.8, -0.06], [16.6, 0.11], [18.2, 0.05], [19.4, -0.05], [21, 0]]),
    aperture: 0.09 * still, focus: still > 0 ? c.eye : undefined,
    shake: mix(0.14, 0.012, still) + 0.5 * snapKick + 0.55 * roar,
    roar,
    exposure: 0.86 - 0.03 * still, bloom: 0.1 + 0.03 * still,
  };
}

// ================================================================================== the mirror harbour
const HL = 19;
const hu = t => t / HL;
const HW = [[0, 23.2], [3.2, 24.9], [5.6, 25.85], [12.0, 28.2], [14.8, 29.2], [19, 32.0]].map(([t, w]) => [hu(t), w]);
const hS = t => C.sAt(key(hu(t), HW));
const PLANT = 5406;            // arc length abeam of the planted lens (z about 486)
// lens: [film s, arc length, metres right, height above the sea]
const HCAM = [
  [0.0, PLANT, 23, 2.1],
  [1.5, PLANT + 0.5, 23, 2.1],
  [2.5, PLANT + 2, 23.2, 2.2],               // planted: it plunges, hits the sea ...
  [3.8, PLANT + 20, 27.0, 7.8],              // ... and we are dragged after it
  [5.2, hS(5.2) - 62, 29.0, 12.5],
  [6.7, hS(6.7) - 98, 27.0, 14.0],            // at the tail, standing well off: body, reflection and wake
  [8.4, hS(8.4) - 77, 25.0, 12.0],
  [10.0, hS(10.0) - 47, 23.0, 9.0],
  [11.2, hS(11.2) - 21, 21.0, 5.8],
  [12.2, hS(12.2) - 2, 18.0, 4.1],
  [13.2, hS(13.2) + 13, 14.5, 4.5],          // arriving at the face
  [14.2, hS(14.2) + 16, 13.2, 4.8],
  [15.0, hS(15.0) + 9, 15.5, 6.5],
  [16.0, hS(16.0) - 22, 20.0, 15.0],         // lift and let it go: the moon bridge ahead
  [17.0, hS(17.0) - 60, 21.0, 27.0],
  [18.0, hS(18.0) - 92, 22.0, 31.0],
  [19.0, hS(19.0) - 122, 20.0, 27.0],        // and under the arch after it
];
const HTRACK = HCAM.map(([t, s, lat, h]) => [hu(t), [s, lat, h]]);
function harbourLens(u) {
  const [s, lat, h] = key(u, HTRACK);
  const p = rig(s, lat, 0);
  return { s, pos: [p[0], h, p[2]] };
}

function harbourPerf(c) {
  const t = c.u * HL, T = c.u * HL + 65;
  const to = c.turnTo(harbourLens(c.u).pos);
  const meet = smooth(11.7, 13.3, t) * (1 - smooth(14.7, 15.8, t));
  const burst = 1 - smooth(2.6, 4.0, t);
  const lookAway = smooth(8.0, 9.2, t) * (1 - smooth(10.6, 11.8, t));
  return {
    yaw: mix(0.14 * sway(T, 2.0) - 0.30 * lookAway, clamp(to.yaw, -0.26, 0.26), meet * 0.95),
    pitch: mix(0.05 * sway(T, 4.0) + 0.06 * lookAway, clamp(to.pitch, -0.15, 0.2), meet * 0.8) + 0.09 * smooth(15.6, 17.4, t),
    roll: mix(0.06 * sway(T, 6.0), -0.13, meet),
    gaze: [-0.6 * lookAway, 0.2 * lookAway],
    lookLens: smooth(11.9, 12.5, t) * (1 - smooth(15.4, 16.2, t)),
    jaw: 0.45 * burst + 0.12 * meet * smooth(13.6, 14.4, t),
    snarl: 0.7 * burst,
  };
}

function harbourCam(c) {
  const t = c.u * HL;
  const { s, pos } = harbourLens(c.u);
  const fov = track(t, [[0, 22], [1.4, 27], [2.6, 45], [3.6, 56], [5.2, 52], [7.0, 49], [10.0, 45], [12.2, 39], [13.4, 35], [14.8, 35], [16.2, 50], [17.2, 56], [19, 56]]);

  // 1. the great gate, then the dragon bursting out of it
  const mouth = [39, 41, 660];
  const burst = mix3(mouth, c.face, smooth(0.4, 2.0, t));
  const gateDir = dirTo(pos, aim(pos, [burst[0], Math.max(burst[1], 3.5), burst[2]], track(t, [[0, 0], [2.4, 0.05], [3.4, 0.12]]), track(t, [[0, 0.34], [1.4, 0.3], [3, 0.0]]), fov));
  // 2. the run: the lens looks across and ahead along the body, then turns back to meet the face, then ahead again
  const yaw = track(t, [[1.6, -2.78], [2.6, -2.30], [3.4, -1.62], [4.2, -1.08], [5.2, -0.76], [6.7, -0.60], [8.4, -0.60], [10.0, -0.70], [11.2, -0.90], [12.2, -1.32], [13.2, -2.00], [14.2, -2.32], [15.0, -2.18], [16.0, -1.10], [17.0, -0.44], [18.0, -0.30], [19, -0.20]]);
  const pitch = track(t, [[1.6, 0.02], [3.4, 0.01], [5.2, -0.16], [6.7, -0.17], [8.4, -0.15], [10.0, -0.10], [12.2, 0.0], [14.2, 0.005], [15.0, -0.02], [16.0, -0.13], [17.0, -0.15], [18.0, -0.19], [19, -0.17]]);
  const run = smooth(1.9, 3.3, t);
  let dir = turnDir(gateDir, heading(s, yaw, pitch), run);
  // 3. hold the face exactly while it holds us
  const hold = smooth(12.7, 13.7, t) * (1 - smooth(14.6, 15.6, t));
  if (hold > 0) dir = turnDir(dir, dirTo(pos, aim(pos, c.face, -0.12, -0.04, fov)), hold);

  const splash = smooth(2.0, 2.7, t) * (1 - smooth(3.4, 5.0, t));
  const atFace = smooth(12.2, 13.4, t) * (1 - smooth(14.8, 15.6, t));
  return {
    pos, look: add(pos, mul(dir, 40)), fov,
    roll: track(t, [[0, 0], [2.6, 0.02], [4.2, -0.06], [7, 0.02], [11, -0.01], [13.4, 0.05], [14.8, 0.04], [16.4, -0.08], [19, -0.02]]),
    aperture: 0.07 * atFace, focus: atFace > 0 ? c.eye : undefined,
    shake: 0.07 + 0.75 * splash,
    exposure: track(t, [[0, 0.62], [2, 0.66], [3.6, 0.86], [7, 0.92], [13, 0.98], [19, 0.94]]),
    bloom: 0.07,
  };
}

export default [
  { id: 'canyon', len: CL, world: CW,
    note: 'Through the gate into the lantern canyon; bullet time round the head; the whole body streams past; up over the weave; down in front for the roar.',
    perf: canyonPerf, cam: canyonCam },
  { id: 'harbour', len: HL, world: HW,
    note: 'Out of the water gate and into the sea; one run along the body from tail to head on the mirror; the face; then up to the moon bridge and the sun.',
    perf: harbourPerf, cam: harbourCam },
];
