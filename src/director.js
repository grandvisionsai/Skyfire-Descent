// The director's cut: an edited film over the same world. Each shot maps film time to world time (so it can
// run in slow motion) and has its own camera. Pure JS, shared by picture and sound.
//
// A shot:  { id, len (film s), world: [[u, worldTime], ...] with u in 0..1, note, perf?(c), cam(c) }
//
// PERFORMANCE (how the dragon acts), separate from the flight. perf(c) returns any of the fields below; the
// rest keep their idle values (the head is never quite still). perf must NOT depend on the camera.
//   yaw, pitch, roll   head turn through the neck, radians: +yaw to its right, +pitch nose up, +roll right ear down
//   gaze [x, y]        where the eyes point, -1..1 (+x towards the snout/forward, +y up); the shader adds saccades
//   lookLens 0..1      eyes lock onto the camera lens
//   jaw 0..1           extra jaw opening (panting, a snarl, a bite), separate from roar
//   snarl 0..1         brows lower, nostrils flare, lips draw back
// c.turnTo(worldPoint) gives { yaw, pitch } that would point the face at a world point (clamped to the neck).
// In cam(c): c.head / c.local / c.orbit are the UNTURNED head frame (so the camera does not swing with the
// head), while c.face, c.eye, c.nose and c.posed are where the turned head really is. c.perf holds the values.
// cam(c) returns { pos, look, fov (vertical degrees of the visible 2.39 frame),
//   up?, roll? (rad), aperture? (lens radius, m; 0 = all sharp), focus? (distance m or world point),
//   shake? (m), eyeOpen? (0..1), roar? (0..1), exposure?, bloom?, finale?, bars? (1 = 2.39 bars, 0 = full frame),
//   shadowHalf?, shadowCenter? }
// c = { u, w (world time), T (film time), s, head:{p,f,u,r}, local(x,y,d), path(ahead,x,y), orbit(centre,az,el,dist),
//       face, eye, nose, at(worldTime) -> same helpers at another instant, ease, lerp, V (vector kit) }
//   local(x, y, d): x right, y up, d metres BEHIND the head origin (negative = ahead; the nose is d = -9).
//   path(ahead, x, y): a point on the flight path `ahead` metres past the head (negative = behind), which is
//   a corridor guaranteed clear of buildings and rock.  Antlers reach y = +8, body radius is ~3.2 m.
import * as C from './choreography.js';
import shotsA from './shots_a.js';
import shotsB from './shots_b.js';
import shotsC from './shots_c.js';
import { actVoice } from './vocals.js';

export const FPS = C.FPS;
const SHOTS = [...shotsA, ...shotsB, ...shotsC];
const START = [];
export const DURATION = SHOTS.reduce((acc, s) => { START.push(acc); return acc + s.len; }, 0);

const { vadd: add, vsub: sub, vmul: mul, vdot: dot, vcross: cross, vlen: len, vnorm: norm, lerp, lerp3, clamp, smooth } = C;
const V = { add, sub, mul, dot, cross, len, norm, lerp3, clamp };
const BAR_VISIBLE = (16 / 9) / 2.39;          // fraction of the height left between the cinema bars

export const shotIndexAt = T => { let i = 0; while (i < SHOTS.length - 1 && T >= START[i + 1]) i++; return i; };

// monotone cubic through the world-time keys, extended linearly just beyond the shot (for the shutter)
function worldAt(i, u) {
  const k = SHOTS[i].world, n = k.length;
  const d = [];
  for (let j = 0; j < n - 1; j++) d.push((k[j + 1][1] - k[j][1]) / (k[j + 1][0] - k[j][0]));
  const m = k.map((_, j) => j === 0 ? d[0] : j === n - 1 ? d[n - 2] : d[j - 1] * d[j] <= 0 ? 0 : 2 / (1 / d[j - 1] + 1 / d[j]));
  if (u <= k[0][0]) return k[0][1] + m[0] * (u - k[0][0]);
  if (u >= k[n - 1][0]) return k[n - 1][1] + m[n - 1] * (u - k[n - 1][0]);
  let j = 0;
  while (u > k[j + 1][0]) j++;
  const h = k[j + 1][0] - k[j][0], t = (u - k[j][0]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * k[j][1] + (t3 - 2 * t2 + t) * h * m[j] + (-2 * t3 + 3 * t2) * k[j + 1][1] + (t3 - t2) * h * m[j + 1];
}

/** The idle performance: slow, never-repeating head sway. Continuous across cuts. */
const idle = T => ({
  yaw: 0.085 * Math.sin(T * 0.53 + 0.4) + 0.04 * Math.sin(T * 1.31 + 2.1),
  pitch: 0.045 * Math.sin(T * 0.71 + 1.7) + 0.02 * Math.sin(T * 1.9),
  roll: 0.055 * Math.sin(T * 0.37 + 4.0),
  gaze: [0, 0], lookLens: 0, jaw: 0, snarl: 0,
});

function helpers(w, perf = null) {
  const head = C.headPose(w), s = C.sAt(w);
  const posed = perf ? C.bentNeck(w, perf).head : head;
  const onHead = (x, y, d) => add(posed.p, add(mul(posed.r, x), add(mul(posed.u, y), mul(posed.f, -d))));
  /** yaw / pitch that point the face at a world point. */
  const turnTo = q => {
    const v = norm(sub(q, head.p));
    const soft = (x, lim) => Math.abs(x) < 0.6 * lim ? x : Math.sign(x) * lim * (0.6 + 0.4 * Math.tanh((Math.abs(x) / lim - 0.6) / 0.4));
    return { yaw: soft(Math.atan2(dot(v, head.r), dot(v, head.f)), 1.0), pitch: soft(Math.asin(clamp(dot(v, head.u), -1, 1)), 0.7) };
  };
  const local = (x, y, d = 0) => {
    if (d <= 0) return add(head.p, add(mul(head.r, x), add(mul(head.u, y), mul(head.f, -d))));
    const a = C.spineAt(w, d), b = C.spineAt(w, d + 3), f = norm(sub(a.p, b.p));
    const u = norm(sub(a.up, mul(f, dot(a.up, f))));
    return add(a.p, add(mul(cross(f, u), x), mul(u, y)));
  };
  const path = (ahead, x = 0, y = 0) => { const q = C.pathAt(s + ahead); return add(q.p, add(mul(q.r, x), mul(q.u, y))); };
  /** around a point in the head's frame: az 0 = dead ahead of the face, PI/2 = its right, PI = behind. */
  const orbit = (centre, az, el, dist) => add(centre, mul(add(add(
    mul(head.f, Math.cos(az) * Math.cos(el)), mul(head.r, Math.sin(az) * Math.cos(el))), mul(head.u, Math.sin(el))), dist));
  return { w, s, head, posed, local, path, orbit, turnTo, face: onHead(0, 0.6, -4.5), eye: onHead(1.77, 1.21, -3.54), nose: onHead(0, 0, -9) };
}

function ctx(i, u, perf) {
  const shot = SHOTS[i], w = worldAt(i, u);
  return { ...helpers(w, perf), perf, u, T: START[i] + u * shot.len, at: helpers, ease: smooth, lerp, V };
}
function shotPerf(i, u) {
  const base = idle(START[i] + u * SHOTS[i].len);
  return SHOTS[i].perf ? { ...base, ...SHOTS[i].perf(ctx(i, u, null)) } : base;
}
// takes that join without a visible cut: the performance is cross-faded over the join, or the head would snap
const SEAMLESS = ['roar', 'pullback', 'reveal'], BLEND = 0.5;
const blend = (a, b, k) => Object.fromEntries(Object.keys({ ...a, ...b }).map(n => {
  const x = a[n] ?? 0, y = b[n] ?? 0;
  return [n, Array.isArray(x) || Array.isArray(y) ? [0, 1].map(j => lerp(x[j] ?? 0, y[j] ?? 0, k)) : lerp(x, y, k)];
}));
export function perfAt(i, u) {
  const T = START[i] + u * SHOTS[i].len;
  for (const [j, other] of [[i, i - 1], [i + 1, i + 1]]) {        // j = the take that begins at the join
    if (!SHOTS[j] || !SEAMLESS.includes(SHOTS[j].id) || Math.abs(T - START[j]) >= BLEND) continue;
    const at = n => shotPerf(n, (T - START[n]) / SHOTS[n].len);
    return blend(at(j - 1), at(j), smooth(START[j] - BLEND, START[j] + BLEND, T));
  }
  return shotPerf(i, u);
}
const camAt = (i, u, perf = perfAt(i, u)) => SHOTS[i].cam(ctx(i, u, perf));

const wob = (t, a) => Math.sin(t * 11.3 + a) * 0.5 + Math.sin(t * 19.7 + a * 2.1) * 0.3 + Math.sin(t * 5.1 + a * 3.7) * 0.45;

/** Everything about film time T. `i` pins the shot so that motion-blur sub-frames never straddle a cut. */
export function stateAt(T, i = shotIndexAt(T)) {
  const shot = SHOTS[i], u = (T - START[i]) / shot.len;
  const w = worldAt(i, u);
  const perf = perfAt(i, u);
  const cam = camAt(i, u, perf);
  const base = C.stateAt(w);

  const h = 0.004 / shot.len;
  const dw = worldAt(i, u + h) - worldAt(i, u - h);
  let camVel = mul(sub(camAt(i, u + h).pos, camAt(i, u - h).pos), 1 / Math.max(dw, 2e-4));
  if (len(camVel) > 500) camVel = mul(norm(camVel), 500);

  const shake = cam.shake ?? 0.04;
  const jolt = [wob(T, 1.3), wob(T, 4.1), wob(T, 2.7)];
  const camPos = add(cam.pos, mul(jolt, shake * 0.2));
  const camTarget = add(cam.look, mul([wob(T * 0.83, 5.2), wob(T * 0.91, 0.4), wob(T * 0.77, 2.2)], shake * 0.5));
  const fwd = norm(sub(camTarget, camPos));
  let camUp = cam.up ?? [0, 1, 0];
  if (Math.abs(dot(norm(camUp), fwd)) > 0.985) camUp = base.head.u;
  if (cam.roll) {
    const right = norm(cross(fwd, camUp)), upT = cross(right, fwd);
    camUp = add(mul(upT, Math.cos(cam.roll)), mul(right, Math.sin(cam.roll)));
  }
  const bars = cam.bars ?? 1;
  const vis = lerp(1, BAR_VISIBLE, bars);
  const fov = 2 * Math.atan(Math.tan(cam.fov * Math.PI / 360) / vis) * 180 / Math.PI;
  const focus = Array.isArray(cam.focus) ? len(sub(cam.focus, camPos)) : cam.focus ?? len(sub(camTarget, camPos));

  return {
    ...base, t: w, filmT: T, shot: i, camPos, camTarget, camUp, fov, camVel, shake,
    // perfLag: the performance a quarter second ago, for whiskers and mane that trail the head's movements
    noPush: true, perf: actVoice(perf, T), perfLag: actVoice(perfAt(i, u - 0.25 / shot.len), T - 0.25), aperture: cam.aperture ?? 0, focus, eyeOpen: cam.eyeOpen ?? 1, roar: cam.roar ?? 0, bars,
    exposure: cam.exposure ?? base.exposure, bloom: cam.bloom ?? base.bloom, finale: cam.finale ?? base.finale,
    shadowHalf: cam.shadowHalf ?? clamp(len(sub(base.head.p, camPos)) * 1.3 + 90, 190, 520),
    shadowCenter: cam.shadowCenter ?? base.head.p,
    // cam.dim dips the picture towards black (used to hide the one join inside the roar take)
    fade: smooth(0, 1.2, T) * (1 - smooth(DURATION - 2.2, DURATION - 0.1, T)) * (cam.dim ?? 1),
  };
}

/** The edit, for tools and the soundtrack. */
export const shots = SHOTS.map((s, i) => ({ id: s.id, i, t0: START[i], t1: START[i] + s.len, w0: s.world[0][1], w1: s.world[s.world.length - 1][1], note: s.note }));

/** Film time at which world instant w is on screen in shot i, or null. */
export function filmTimeIn(i, w) {
  if (w < shots[i].w0 || w > shots[i].w1) return null;
  let lo = 0, hi = 1;
  for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (worldAt(i, m) < w) lo = m; else hi = m; }
  return START[i] + (lo + hi) / 2 * SHOTS[i].len;
}
export const worldTimeAt = (T, i = shotIndexAt(T)) => worldAt(i, (T - START[i]) / SHOTS[i].len);

/** The turned head at world time w, as the edit performs it (for effects that ride on the head). */
export function headAt(w) {
  for (const s of shots) {
    const T = filmTimeIn(s.i, w);
    if (T != null) return C.bentNeck(w, actVoice(perfAt(s.i, (T - START[s.i]) / SHOTS[s.i].len), T)).head;
  }
  return C.headPose(w);
}

/** World events mapped into the edit. Each list holds film times. */
export function cues() {
  const W = C.cues();
  const map = list => [].concat(list).flatMap(w => shots.map(s => filmTimeIn(s.i, w)).filter(t => t != null)).sort((a, b) => a - b);
  const passHeadZ = z => { let t = 0; while (t < C.DURATION && C.spineAt(t, 0).p[2] > z) t += 1 / 120; return t; };
  const roars = [];
  let on = false;
  for (let T = 0; T < DURATION; T += 1 / 60) {
    const r = camAt(shotIndexAt(T), (T - START[shotIndexAt(T)]) / SHOTS[shotIndexAt(T)].len).roar ?? 0;
    if (r > 0.25 && !on) roars.push(T);
    on = r > 0.25;
  }
  return {
    cuts: shots.map(s => s.t0),
    roars,
    gatePasses: map(C.STREET_GATES.map(C.timeAtS)),
    lanternBursts: map(W.lanternBursts),
    bridgePasses: map(C.WORLD.bridges.map(b => passHeadZ(b.z))),
    waterStart: map(W.waterStart)[0] ?? null,
    pagodaPass: map(passHeadZ(C.WORLD.grandPagoda.z))[0] ?? null,
    cloudEnter: map(W.cloudEnter)[0] ?? null,
  };
}
