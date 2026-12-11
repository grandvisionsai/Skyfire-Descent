// VFX for the director's cut: bullet-time sparks and torn paper, the eye's glint, the two roars (shockwaves,
// breath torrent, light thrown back on the face), the hole blown in the cloud sea and the finale fireworks.
// Timing and positions live in fxcues.js. Everything is a pure function of frame.t, and none of it exists in the
// one-take film (version 1): without ?edit=director the module adds and draws nothing.
import * as THREE from 'three';
import * as C from './choreography.js';
import { uniforms, rng, NOISE_GLSL } from './shared.js';
import { fullscreen, VIEW_GLSL, viewUniforms } from './pipeline.js';

const { vadd: add, vsub: sub, vmul: mul, vdot: dot, vcross: cross, vnorm: norm, vlen: len, lerp, lerp3, clamp, smooth } = C;
const TAU = Math.PI * 2;

export async function create(ctx) {
  const q = new URLSearchParams(globalThis.location ? location.search : '');
  if (q.get('edit') !== 'director') return {};
  const FX = await import('./fxcues.js');
  const D = await import('./director.js');
  const sky = await import('./sky.js').catch(() => ({}));
  const { scene, camera, size } = ctx;

  const sprites = createSprites(size);
  const world = createWorldPass(size);
  // the shells are drawn a little lower than their sound cues place them, so the bursts open inside the frame
  const FIREWORKS = FX.FIREWORKS.map(f => ({ ...f, pos: [f.pos[0], Math.max(f.pos[1] - 0.075 * f.dist, C.WORLD.cliffHeight + f.radius * 0.8 + 40), f.pos[2]] }));
  const fireworks = createFireworks({ ...FX, FIREWORKS }, size);
  const paper = createPaper();
  scene.add(fireworks.mesh, paper.mesh);
  const wake = createWake(size);

  // ---------------------------------------------------------------- lens state of the current sub-frame
  const lens = { p: [0, 0, 0], f: [0, 0, -1], off: [0, 0, 0], aperture: 0, focus: 10, clear: null };
  const tmp = new THREE.Vector3();
  function readLens(frame) {
    lens.p = [camera.position.x, camera.position.y, camera.position.z];
    camera.getWorldDirection(tmp);
    lens.f = [tmp.x, tmp.y, tmp.z];
    lens.aperture = frame.aperture || 0;
    lens.focus = frame.focus || 10;
    // where this sub-frame's sample sits on the aperture (zero when the frame has a single sample)
    const off = [lens.p[0] - frame.camPos[0], lens.p[1] - frame.camPos[1], lens.p[2] - frame.camPos[2]];
    lens.off = Math.hypot(...off) < lens.aperture * 1.01 ? off : [0, 0, 0];
    lens.clear = null;
  }
  /** Keep a cone in front of `target` free of bright junk: nothing is allowed to hide the face. */
  function keepClear(target, inner, outer, strength = 0.92) {
    const v = sub(target, lens.p), d = len(v);
    lens.clear = { dir: mul(v, 1 / d), d, a0: Math.atan(inner / d), a1: Math.atan(outer / d), strength };
  }
  /** How much of something at p (radius r) may show, 0..1, given the clear cone. */
  function clearance(p, r) {
    const c = lens.clear;
    if (!c) return 1;
    const x = p[0] - lens.p[0], y = p[1] - lens.p[1], z = p[2] - lens.p[2], d = Math.hypot(x, y, z);
    if (d > c.d + 0.6) return 1;
    const a = Math.acos(clamp((x * c.dir[0] + y * c.dir[1] + z * c.dir[2]) / d, -1, 1)) - r / d;
    return 1 - c.strength * (1 - smooth(c.a0, c.a1, a));
  }
  /** One sprite: head p, tail t (streak), world radius r, linear HDR colour, alpha, type. Handles defocus. */
  function emit(p, t, r, rgb, a, type, seed = 0) {
    if (a <= 0.002) return;
    const z = (p[0] - lens.p[0]) * lens.f[0] + (p[1] - lens.p[1]) * lens.f[1] + (p[2] - lens.p[2]) * lens.f[2];
    if (z < 0.5) return;
    a *= clearance(p, r) * smooth(0.5, 1.2, z);
    if (lens.aperture > 0.005 && type !== 4) {
      // Defocus is drawn analytically: the sprite is moved with the lens sample so that every sub-frame puts it in
      // the same place on screen, and then widened to the circle of confusion. One clean disc, no ghost copies.
      const k = 1 - z / lens.focus, o = lens.off;
      if (o[0] || o[1] || o[2]) {
        p = [p[0] + o[0] * k, p[1] + o[1] * k, p[2] + o[2] * k];
        t = [t[0] + o[0] * k, t[1] + o[1] * k, t[2] + o[2] * k];
      }
      const coc = lens.aperture * Math.abs(k) * 0.85;
      if (coc > r * 0.35) {
        const R = Math.hypot(r, coc);
        a *= Math.pow(r / R, 1.3);
        if (type !== 2 && type !== 5 && coc > 1.6 * r) {
          // a point becomes a lens disc; a streak that far out of focus melts into a soft smear, not a hard bar
          const streak = (p[0] - t[0]) ** 2 + (p[1] - t[1]) ** 2 + (p[2] - t[2]) ** 2 > r * r;
          type = streak ? 5 : 1;
          if (streak) a *= 1.7;
          const keep = clamp(1.6 * r / coc - 0.2, 0, 1);
          t = [p[0] + (t[0] - p[0]) * keep, p[1] + (t[1] - p[1]) * keep, p[2] + (t[2] - p[2]) * keep];
        }
        r = R;
      }
    }
    if ((type === 0 || type === 1 || type === 6 || type === 3) && r > 0.016 * z && lens.aperture > 0.005) a *= Math.pow(0.016 * z / r, 1.6);
    sprites.push(p, t, r, rgb, a, type, seed);
  }

  // ---------------------------------------------------------------- the eye
  const eyeShot = FX.SHOT.awaken;
  const eye = (() => {
    const r = rng(311), out = [];
    const T = eyeShot.t0 + 1.8, L = FX.lensAt(T, eyeShot.i), w = L.state.t;
    for (let n = 0; n < 190; n++) {
      const ember = n >= 168;
      const z = ember ? 1.4 + 5 * r() ** 1.1 : 1.1 + 7 * r() ** 1.3;
      const at = FX.framePoint(L, (r() - 0.5) * 2.4, (r() - 0.5) * 2.6 - (ember ? 0.25 : 0), z);
      const cyan = !ember && r() < 0.16;
      out.push({
        ember, loc: FX.headLocalOf(w, at),
        vel: ember ? [-0.05 - 0.12 * r(), 0.10 + 0.22 * r(), 0.12 + 0.3 * r()] : [-0.04 + 0.08 * r(), -0.02 + 0.07 * r(), 0.05 + 0.18 * r()],
        ph: r() * TAU, f: 0.5 + 1.6 * r(),
        r: ember ? 0.008 + 0.014 * r() ** 2 : 0.0030 + 0.0070 * r() ** 2,
        col: ember ? mul([1.0, 0.36, 0.035], 5 + 9 * r()) : cyan ? mul([0.12, 0.85, 1.0], 1.8 + 3.0 * r()) : mul([1.0, 0.66, 0.24], 1.4 + 4.0 * r() ** 2),
      });
    }
    return out;
  })();
  function drawEye(frame) {
    const w = frame.t, s = (frame.filmT ?? eyeShot.t0) - eyeShot.t0;
    if (s > 9) return;
    const h = frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w);
    const eyeC = FX.headPoint(w, FX.EYE_LOCAL, h);
    keepClear(eyeC, 0.42, 0.85, 0.8);
    const toWorld = (x, y, d) => [h.p[0] + h.r[0] * x + h.u[0] * y - h.f[0] * d, h.p[1] + h.r[1] * x + h.u[1] * y - h.f[1] * d, h.p[2] + h.r[2] * x + h.u[2] * y - h.f[2] * d];
    const at = (m, t) => toWorld(
      m.loc[0] + m.vel[0] * (t - 1.8) + 0.05 * Math.sin(m.ph + t * m.f),
      m.loc[1] + m.vel[1] * (t - 1.8) + 0.04 * Math.sin(m.ph * 2.3 + t * m.f * 1.3),
      m.loc[2] + m.vel[2] * (t - 1.8));
    for (const m of eye) {
      const p = at(m, s), tail = m.ember ? at(m, s - 0.07) : p;
      const flick = m.ember ? 0.65 + 0.35 * Math.sin(m.ph + s * 7 * m.f) : 0.7 + 0.3 * Math.sin(m.ph * 5 + s * 2.2 * m.f);
      emit(p, tail, m.r, m.col, flick * smooth(0, 0.9, s) * (1 - smooth(5.5, 8.5, s)), m.ember ? 6 : 0);
    }
    // the glint: a cyan-gold star on the cornea as the eye comes fully open
    const g0 = FX.EYE_GLINT.filmT - eyeShot.t0;
    const g = smooth(g0 - 0.28, g0 + 0.06, s) * (1 - 0.82 * smooth(g0 + 0.18, g0 + 0.95, s));
    if (g > 0.002) {
      const toCam = norm(sub(lens.p, eyeC)), side = norm(cross(toCam, h.u));
      const p = add(eyeC, mul(norm(add(add(toCam, mul(h.u, 0.66)), mul(side, 0.55))), 0.64));
      const grow = 0.55 + 0.45 * g, twinkle = 1 + 0.12 * Math.sin(s * 23);
      lens.clear = null;
      sprites.push(p, p, 0.66 * grow, [1.0, 0.36, 0.01], 0.42 * g * twinkle, 2);
      sprites.push(p, p, 0.36 * grow, [0.0, 0.48, 1.0], 0.62 * g * twinkle, 2);
      sprites.push(p, p, 0.27 * grow, [0.0, 0.50, 1.0], 0.55 * g, 5);
      sprites.push(p, p, 0.52 * grow, [0.0, 0.45, 1.0], 0.13 * g, 5);
      world.light(p, 0.42, mul([0.45, 0.75, 0.7], 0.9 * g));
    }
  }

  // ---------------------------------------------------------------- bullet time
  const bulletShot = FX.SHOT.canyon, B = FX.BULLET;
  const bullet = (() => {
    const r = rng(5151), F = B.burstFrame;
    const sparks = [], motes = [], glints = [], scraps = [];
    const sphere = () => { const z = r() * 2 - 1, a = r() * TAU, s = Math.sqrt(1 - z * z); return [s * Math.cos(a), z, s * Math.sin(a)]; };
    // thrown from the lantern string as the head rips through it
    const origin = () => add(F.p, add(mul(F.r, (r() - 0.5) * (r() < 0.6 ? 7 : 17)), add(mul(F.u, r() * 2.6 - 0.6), mul(F.t, (r() - 0.5) * 2.5))));
    const velocity = (lo, hi) => add(mul(add(sphere(), [0, 0.15, 0]), lo + (hi - lo) * r() ** 1.5), mul(F.t, 4 + 30 * r() ** 2));
    for (let i = 0; i < 1300; i++) sparks.push({
      o: origin(), v: velocity(10, 95), born: B.burstW - 0.01 + 0.02 * r(), r: 0.018 + 0.040 * r() ** 3,
      col: mul(r() < 0.76 ? [1.0, 0.45, 0.045] : r() < 0.55 ? [1.0, 0.72, 0.28] : [1.0, 0.22, 0.02], 3.5 + 8 * r() ** 2), ph: r() * TAU,
    });
    for (let i = 0; i < 260; i++) scraps.push({ o: origin(), v: velocity(8, 55), born: B.burstW - 0.012 + 0.02 * r() });
    // hanging everywhere the lens looks while time stands still
    const anchor = (zlo, zhi) => {
      const T = lerp(B.filmT0, B.filmT1, r());
      const L = FX.lensAt(T, bulletShot.i);
      return FX.framePoint(L, (r() - 0.5) * 2.5, (r() - 0.5) * 2.8, zlo * Math.pow(zhi / zlo, r()));
    };
    for (let i = 0; i < 950; i++) {
      const warm = r();
      motes.push({
        p: anchor(3.2, 42), d: mul(add(sphere(), [0, 0.25, 0]), 0.6 + 2.4 * r()), r: 0.013 + 0.036 * r() ** 3,
        col: mul(warm < 0.74 ? [1.0, 0.50, 0.07] : warm < 0.9 ? [1.0, 0.74, 0.32] : [0.12, 0.8, 1.0], 2.2 + 9 * r() ** 2.5), ph: r() * TAU,
      });
    }
    for (let i = 0; i < 150; i++) glints.push({
      p: anchor(4, 30), d: mul(sphere(), 0.5 + r()), n: norm(sphere()), r: 0.11 + 0.26 * r() ** 2,
      col: mul(r() < 0.82 ? [1.0, 0.62, 0.16] : [0.25, 0.9, 1.0], 1.7), ph: r() * TAU,
    });
    for (let i = 0; i < 380; i++) scraps.push({ p: anchor(5, 34), d: mul(add(sphere(), [0, -0.3, 0]), 0.5 + 2 * r()) });
    for (const s of scraps) {
      const c = r();
      s.col = c < 0.34 ? [0.80, 0.03, 0.01] : c < 0.52 ? [1.0, 0.22, 0.015] : c < 0.88 ? [1.0, 0.60, 0.09] : [1.0, 0.86, 0.60];
      s.glow = c >= 0.52 && c < 0.88 ? 0.9 + 1.8 * r() ** 2 : 0.35 + 0.5 * r() ** 2;
      s.size = 0.11 + 0.27 * r() ** 2;
      s.axis = norm(sphere()); s.a0 = r() * TAU; s.rate = (r() < 0.5 ? -1 : 1) * (5 + 14 * r()); s.seed = r();
    }
    return { sparks, motes, glints, scraps };
  })();
  const thrown = (o, v, tau, k = 11) => {
    const e = (1 - Math.exp(-k * tau)) / k;
    return [o[0] + v[0] * e, o[1] + v[1] * e - 2.2 * tau * tau, o[2] + v[2] * e];
  };
  function drawBullet(frame) {
    const w = frame.t;
    const face = FX.headPoint(w, [0.6, 0.4, -5.0], frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w));
    keepClear(face, 3.0, 5.6, 0.96);
    for (const s of bullet.sparks) {
      const tau = w - s.born;
      if (tau <= 0) continue;
      const p = thrown(s.o, s.v, tau), tail = thrown(s.o, s.v, Math.max(0, tau - 0.015));
      const heat = 1 + 1.6 * Math.exp(-tau * 16), flick = 0.75 + 0.25 * Math.sin(s.ph + w * 40);
      emit(p, tail, s.r, s.col, heat * flick * (1 - smooth(0.45, 1.1, tau)), 6);
    }
    const come = smooth(B.burstW - 0.62, B.burstW - 0.12, w), go = 1 - smooth(B.w1 + 0.25, B.w1 + 0.7, w);
    const k = come * go;
    world.hush(0.55 * smooth(B.w0 - 0.2, B.w0 + 0.02, w) * (1 - smooth(B.w1, B.w1 + 0.4, w)), 19, 38);
    if (k > 0) {
      const dt = w - B.w0;
      for (const m of bullet.motes) {
        const p = [m.p[0] + m.d[0] * dt, m.p[1] + m.d[1] * dt, m.p[2] + m.d[2] * dt];
        emit(p, p, m.r, m.col, k * (0.62 + 0.38 * Math.sin(m.ph + w * 26)), 0);
      }
      const sun = uniforms.uSunDir.value;
      for (const g of bullet.glints) {
        const p = [g.p[0] + g.d[0] * dt, g.p[1] + g.d[1] * dt, g.p[2] + g.d[2] * dt];
        const v = norm(sub(lens.p, p));
        // a facet turning in the light: it flashes as the lens glides round
        const half = norm(add(v, [sun.x, sun.y, sun.z]));
        const a = g.ph + dot(half, g.n) * 21 + dot(v, g.n) * 13 + w * 9;
        const flash = Math.pow(0.5 + 0.5 * Math.sin(a), 7);
        emit(p, p, g.r * (0.55 + 0.7 * flash), g.col, k * (0.35 + 4.2 * flash), 2);
      }
    }
    const tau = w - B.burstW;
    if (tau > -0.01) {
      const heat = smooth(-0.01, 0.012, tau) * Math.exp(-Math.max(0, tau) * 5);
      world.light(B.pos, 7, mul([1.0, 0.55, 0.18], 1.7 * heat));
      lens.clear = null;
    }
    paper.draw(bullet.scraps, w, B, come, go, thrown, clearance, () => keepClear(face, 2.2, 4.4, 1));
  }

  // ---------------------------------------------------------------- the canyon roar
  const canyonSparks = (() => {
    const r = rng(777), out = [], glows = [];
    for (let i = 0; i < 1500; i++) {
      const wide = r();
      out.push({
        b: 0.62 * r() ** 1.6, life: 0.2 + 0.36 * r(), mix: r(), th: 0.10 + 0.85 * wide * wide, phi: r() * TAU,
        v: 14 + 46 * r(), petal: r() < 0.46, ph: r() * TAU, size: r(), hue: r(),
      });
    }
    for (let i = 0; i < 54; i++) glows.push({
      b: 0.02 + 0.5 * r(), life: 0.3 + 0.35 * r(), phi: r() * TAU, rad: 1.2 + 4.5 * r(), out: 9 + 24 * r(), fwd: 8 + 52 * r(), size: 0.12 + 0.3 * r() ** 2, hue: r(),
    });
    return { sparks: out, glows };
  })();
  function drawCanyon(frame) {
    const w = frame.t, t0 = FX.CANYON.w;
    if (w < t0 - 0.01) return;
    const env = FX.canyonEnv(w);
    const m = FX.mouthAt(w, env);
    const h = frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w);
    const toWorld = l => [h.p[0] + h.r[0] * l[0] + h.u[0] * l[1] - h.f[0] * l[2], h.p[1] + h.r[1] * l[0] + h.u[1] * l[1] - h.f[1] * l[2], h.p[2] + h.r[2] * l[0] + h.u[2] * l[1] - h.f[2] * l[2]];
    const axis = norm(sub(m.front, m.throat)), side = norm(cross(axis, [0, 1, 0])), up = cross(side, axis);
    keepClear(toWorld([0.9, 0.5, -4.4]), 2.0, 3.9, 0.94);
    const since = w - t0;
    for (const s of canyonSparks.sparks) {
      const age = since - s.b;
      if (age <= 0 || age >= s.life) continue;
      const o = lerp3(m.throat, m.front, 0.45 + 0.55 * s.mix);
      const dir = add(mul(axis, Math.cos(s.th)), mul(add(mul(side, Math.cos(s.phi)), mul(up, Math.sin(s.phi))), Math.sin(s.th)));
      const at = a => {
        const e = (1 - Math.exp(-3.0 * a)) / 3.0, swirl = a * a * 5;
        return toWorld([o[0] + dir[0] * s.v * e + Math.sin(s.ph + a * 17) * swirl, o[1] + dir[1] * s.v * e + Math.cos(s.ph * 1.7 + a * 13) * swirl, o[2] + dir[2] * s.v * e + 30 * a * a]);
      };
      const fade = smooth(0, 0.02, age) * (1 - smooth(0.55, 1, age / s.life));
      if (s.petal) {
        const col = s.hue < 0.55 ? [1.35, 0.50, 0.62] : s.hue < 0.85 ? [2.6, 1.35, 0.35] : [1.8, 1.25, 1.05];
        const tumble = 0.55 + 0.45 * Math.abs(Math.sin(s.ph + age * 24));
        emit(at(age), at(Math.max(0, age - 0.010)), (0.035 + 0.075 * s.size) * tumble, col, fade * 0.9, 3);
      } else {
        const col = s.hue < 0.7 ? [4.2, 1.7, 0.16] : s.hue < 0.86 ? [4.6, 3.0, 1.0] : [0.15, 2.4, 4.6];
        emit(at(age), at(Math.max(0, age - 0.016)), 0.018 + 0.032 * s.size * s.size, col, fade, 6);
      }
    }
    // the lanterns' glow torn away with the blast
    const mouth = lerp3(m.throat, m.front, 0.8);
    for (const g of canyonSparks.glows) {
      const age = since - g.b;
      if (age <= 0 || age >= g.life) continue;
      const at = a => {
        const e = (1 - Math.exp(-2.0 * a)) / 2.0, rr = g.rad + g.out * e;
        return toWorld([mouth[0] + Math.cos(g.phi) * rr, mouth[1] + Math.sin(g.phi) * rr * 0.8, mouth[2] - g.fwd * e + 42 * a * a]);
      };
      const fade = smooth(0, 0.07, age) * (1 - smooth(0.6, 1, age / g.life));
      const col = g.hue < 0.7 ? [3.0, 1.15, 0.24] : g.hue < 0.88 ? [3.2, 0.55, 0.20] : [2.6, 1.9, 0.8];
      emit(at(age), at(Math.max(0, age - 0.025)), g.size, col, fade * 0.75, 5);
    }
    // light in the maw
    lens.clear = null;
    const burst = Math.exp(-since * 9);
    emit(toWorld(lerp3(m.throat, m.front, 0.42)), toWorld(lerp3(m.throat, m.front, 0.42)), 0.9, [1.0, 0.62, 0.18], 0.55 * env, 5);
    world.light(toWorld(lerp3(m.throat, m.front, 0.65)), 3.4, mul([1.0, 0.66, 0.24], env * (0.9 + 1.6 * burst)));
  }

  // ---------------------------------------------------------------- the great roar
  const roarBits = (() => {
    const r = rng(9090), sparks = [], embers = [], mist = [];
    for (let i = 0; i < 2200; i++) sparks.push({ u: r(), life: 0.11 + 0.2 * r(), seed: r() * 1000, size: r() });
    for (let i = 0; i < 1100; i++) embers.push({ u: r(), life: 0.32 + 0.55 * r(), seed: r() * 1000, size: r() });
    for (let i = 0; i < 60; i++) mist.push({ b: 0.16 * r() ** 1.5, phi: r() * TAU, v: 38 + 75 * r(), start: 1.5 + 3 * r(), fwd: (r() - 0.7) * 26, size: r(), life: 0.28 + 0.34 * r(), seed: r() });
    return { sparks, embers, mist };
  })();
  const hash = x => { const s = Math.sin(x * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  function drawRoar(frame) {
    const w = frame.t, t0 = FX.BREATH.w;
    if (frame.filmT < FX.SHOT.pullback.t0) {      // warm fill so the face reads as it surfaces
      const hh = frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w);
      world.light(add(add(hh.p, mul(hh.f, 14)), add(mul(hh.u, 5), mul(hh.r, -4))), 9,
        mul([1, 0.58, 0.28], 2.2 * smooth(FX.SHOT.roar.t0 + 0.4, FX.SHOT.roar.t0 + 1.6, frame.filmT)));
    }
    if (w < t0) return;
    const env = FX.roarEnv(w);
    const m = FX.mouthAt(w, env);
    const h = frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w);
    const toWorld = l => [h.p[0] + h.r[0] * l[0] + h.u[0] * l[1] - h.f[0] * l[2], h.p[1] + h.r[1] * l[0] + h.u[1] * l[1] - h.f[1] * l[2], h.p[2] + h.r[2] * l[0] + h.u[2] * l[1] - h.f[2] * l[2]];
    const axis = norm(sub(m.front, m.throat)), side = norm(cross(axis, [0, 1, 0])), up = cross(side, axis);
    const k = smooth(0, 0.045, w - t0) * (1 - smooth(FX.BREATH.wStop, FX.BREATH.wEnd, w)) * (0.35 + 0.65 * env);
    const since = w - t0;
    keepClear(toWorld([1.8, 1.25, -3.6]), 1.3, 3.1, 0.9);
    // how nearly the lens looks straight down the torrent: then it all stacks up, so it is drawn sheerer and slimmer
    const throatNow = toWorld(m.throat), axisW = norm(sub(toWorld(m.front), throatNow));
    const headOn = smooth(0.70, 0.93, dot(norm(sub(lens.p, throatNow)), axisW));

    world.hush(smooth(0.0, 0.07, since) * (1 - smooth(FX.BREATH.wStop - 0.1, FX.BREATH.wEnd + 0.5, w)));

    // mist and torn cloud thrown outwards from the mouth by the pressure wave
    const mouth = lerp3(m.throat, m.front, 0.8);
    for (const p of roarBits.mist) {
      const age = since - p.b;
      if (age <= 0 || age >= p.life) continue;
      const e = (1 - Math.exp(-5 * age)) / 5, rr = p.start + p.v * e;
      const at = toWorld([mouth[0] + Math.cos(p.phi) * rr, mouth[1] + Math.sin(p.phi) * rr, mouth[2] + p.fwd * e + 18 * age]);
      const fade = smooth(0, 0.05, age) * (1 - smooth(0.35, 1, age / p.life));
      emit(at, at, 1.0 + (2.7 + 2.6 * p.size) * smooth(0, p.life, age), p.seed < 0.3 ? [0.42, 0.30, 0.50] : [1.05, 0.58, 0.36], 0.17 * fade, 4, p.seed);
    }

    // sparks and light flecks riding the torrent
    const stream = (list, ember) => {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const phase = since - s.u * s.life;
        if (phase < 0) continue;
        const cycle = Math.floor(phase / s.life), age = phase - cycle * s.life, born = w - age;
        if (born > FX.BREATH.wStop) continue;
        const seed = s.seed + cycle * 17.31;
        const h1 = hash(seed), h2 = hash(seed + 1.7), h3 = hash(seed + 4.2), h4 = hash(seed + 9.9);
        const th = ember ? 0.06 + 0.62 * h1 * h1 : 0.015 + 0.2 * h1 * h1 + (h4 < 0.07 ? 0.3 : 0);
        const phi = h2 * TAU, v = ember ? 22 + 48 * h3 : 62 + 80 * h3, drag = ember ? 3.2 : 2.4;
        const dir = add(mul(axis, Math.cos(th)), mul(add(mul(side, Math.cos(phi)), mul(up, Math.sin(phi))), Math.sin(th)));
        const o = lerp3(m.throat, m.front, ember ? 0.5 + 0.5 * h4 : 0.12 + 0.3 * h4);
        const at = a => {
          const e = (1 - Math.exp(-drag * a)) / drag, d = v * e;
          const turb = ember ? 0.10 * d + 2.5 * a * a : 0.035 * d;
          return toWorld([
            o[0] + dir[0] * d + Math.sin(seed + a * 19 + d * 0.35) * turb,
            o[1] + dir[1] * d + Math.cos(seed * 2.3 + a * 15 + d * 0.31) * turb + (ember ? 4 * a * a : 0),
            o[2] + dir[2] * d + (ember ? 22 * a * a : 0)]);
        };
        const t = age / s.life, fade = smooth(0, 0.012, age) * (1 - smooth(ember ? 0.5 : 0.6, 1, t));
        const alive = ember ? Math.min(1, env * 1.4) * (born < FX.BREATH.wStop - 0.05 ? 1 : 0.5) : k * (1 - 0.55 * headOn);
        if (ember) {
          const col = h4 < 0.72 ? [6.0, 2.4, 0.30] : h4 < 0.9 ? [6.5, 4.4, 1.5] : [0.8, 3.8, 5.5];
          emit(at(age), at(Math.max(0, age - 0.016)), 0.025 + 0.060 * s.size ** 3, mul(col, 0.75), fade * alive * (0.65 + 0.35 * Math.sin(seed + w * 45)), 6);
        } else {
          const gold = [3.8, 1.45, 0.08], cyan = [0.02, 1.9, 4.2], white = [3.8, 2.7, 1.1];
          const col = lerp3(lerp3(white, h4 < 0.55 ? gold : cyan, smooth(0.0, 0.22, t)), h4 < 0.55 ? [3.0, 0.8, 0.05] : [0.05, 1.2, 2.8], smooth(0.5, 1, t));
          emit(at(age), at(Math.max(0, age - 0.011)), 0.016 + 0.042 * s.size ** 2, col, fade * alive * 0.75, 6);
        }
      }
    };
    stream(roarBits.sparks, false);
    stream(roarBits.embers, true);

    // the volume of light, the glow in the maw and the light it throws back onto the face
    lens.clear = null;
    const throat = toWorld(lerp3(m.throat, m.front, 0.16)), tip = toWorld(m.front);
    const o = toWorld(m.throat), a = norm(sub(tip, o));
    const burst = Math.exp(-Math.max(0, since - 0.02) * 12);
    world.breath(o, a, FX.BREATH.length * (1 - Math.exp(-since / 0.075)), Math.max(0, (w - FX.BREATH.wStop) * 75),
      k * (0.95 + 0.6 * burst + 0.08 * Math.sin(w * 133)) * (1 - 0.42 * headOn), w * 95, 0.92 - 0.50 * headOn, 1 - 0.24 * headOn);
    emit(throat, throat, 1.0, [1.0, 0.70, 0.30], 0.75 * k, 5);
    const lip = toWorld(lerp3(m.throat, m.front, 1.05));
    emit(lip, lip, 2.4, [0.10, 0.70, 1.0], (0.10 * k + 0.5 * burst * k) * (1 - 0.7 * headOn), 5);
    world.light(toWorld(lerp3(m.throat, m.front, 0.55)), 3.2, mul([1.0, 0.70, 0.28], 1.5 * k));
    world.light(toWorld(lerp3(m.throat, m.front, 1.25)), 5.0, mul([0.25, 0.78, 1.0], 1.2 * k + 1.5 * burst * k));
    // the cloud and the world around catch the same light
    const glow = uniforms.uDragonGlowPos.value[0];
    glow.set(tip[0] + a[0] * 6, tip[1] + a[1] * 6, tip[2] + a[2] * 6, glow.w + 22 * k);
  }

  // ---------------------------------------------------------------- shockwaves and the hole in the cloud
  function drawRegard(frame) {
    // the finale's look back at the lens happens against the sunset: a warm bounce so the face is not a silhouette
    const T = frame.filmT, k = smooth(110.2, 112.4, T) * (1 - smooth(119.0, 121.2, T));
    if (k <= 0) return;
    const h = C.bentNeck(frame.t, frame.perf).head;
    const face = add(h.p, mul(h.f, 4.5)), toCam = norm(sub(frame.camPos, face));
    const side = norm(cross(toCam, [0, 1, 0]));
    world.light(add(face, add(mul(toCam, 7), add(mul(side, 4), [0, 4, 0]))), 11, mul([1.0, 0.60, 0.30], 2.6 * k));
    world.light(add(face, add(mul(toCam, 4), add(mul(side, -7), [0, -2, 0]))), 8, mul([0.35, 0.65, 1.0], 1.1 * k));
  }
  function drawShocks(frame) {
    const w = frame.t;
    for (const s of FX.SHOCKS) {
      const k = FX.shockStrength(s, w);
      if (k < 0.012) continue;
      const R = FX.shockRadius(s, w);
      const env = Math.max(0.8, FX.roarEnv(w) || FX.canyonEnv(w));
      const m = FX.mouthAt(w, env);
      const centre = FX.headPoint(w, lerp3(m.throat, m.front, 0.8), frame.perf ? C.bentNeck(w, frame.perf).head : C.headPose(w));
      world.shock(centre, R, k, 0.20 + R * 0.055, s.hue);
    }
  }
  function setBlast(frame) {
    if (!sky.blast) return;
    const b = FX.blastAt(frame.t);
    sky.blast.uBlast.value.set(b.pos[0], b.pos[1], b.pos[2], b.radius);
    sky.blast.uBlastAxis.value.set(...b.axis);
    sky.blast.uBlastK.value = b.k;
    const front = Math.exp(-Math.max(0, frame.t - FX.BLAST.w) * 4);
    sky.blast.uBlastGlow.value.set(1.0, 0.62, 0.24).multiplyScalar(b.glow * (0.5 + 0.8 * front)).add(tmp.set(0.05, 0.32, 0.45).multiplyScalar(b.glow * (0.25 + front)));
  }

  // ---------------------------------------------------------------- the coil: a spiral of light left on the air
  const coilShot = FX.SHOT.coil;
  const motes = (() => { const r = rng(977), out = []; for (let n = 0; n < 1400; n++) out.push({ j: r(), x: r() - 0.5, y: r() - 0.5, rad: r(), ph: r() * TAU, f: 3 + 9 * r(), c: r() }); return out; })();
  function drawCoil(frame) {
    const s = frame.filmT - coilShot.t0;
    const k = smooth(2.2, 3.8, s) * (1 - smooth(12.8, 14.8, s));
    if (k <= 0.003) return;
    const sHead = C.sAt(frame.t), aTail = sHead - 90, aStart = C.sAt(9.25), LEN = 720;
    const a0 = Math.max(aStart, aTail - LEN);
    if (aTail - a0 < 4) return;
    // the first metres follow the tail's own swing, then settle on the flight line
    const swing = sub(C.spineAt(frame.t, 92).p, C.pathAt(sHead - 92).p);
    wake.draw(a0, aTail, a => {
      const q = C.pathAt(a), age = aTail - a, w = 1 - smooth(0, 45, age);
      return { p: add(q.p, mul(swing, w)), r: q.r, u: q.u, age: age / LEN };
    }, lens.p, k, s);
    // glitter shaken off the wake, each fleck fixed in the air where it was dropped
    const STEP = 0.42;
    for (let i = Math.ceil(a0 / STEP); i * STEP < aTail; i += 1) {
      const m = motes[((i % motes.length) + motes.length) % motes.length];
      const a = (i + m.j) * STEP, age = (aTail - a) / LEN;
      if (age < 0 || age > 1) continue;
      const q = C.pathAt(a), spread = 2.5 + 16 * age * m.rad;
      const p = add(q.p, add(mul(q.r, m.x * spread), mul(q.u, m.y * spread - 5 * age * m.rad)));
      const tw = 0.5 + 0.5 * Math.sin(m.ph + s * m.f);
      emit(p, p, 0.14 + 0.34 * m.rad * m.rad, m.c < 0.28 ? [0.25, 2.2, 3.4] : [4.2, 2.3, 0.55], k * (0.25 + 0.75 * tw * tw) * Math.pow(1 - age, 0.8) * smooth(0, 0.03, age) * smooth(0, 110, a - a0), 6);
    }
  }

  /** A warm bounce on the face as it sweeps past the lens: against the tower it would be a black shape. */
  function lightCoilFace(frame) {
    const s = frame.filmT - coilShot.t0, k = smooth(9.4, 10.5, s) * (1 - smooth(13.0, 14.4, s));
    if (k <= 0.003) return;
    const h = C.bentNeck(frame.t, frame.perf).head;
    const face = add(h.p, mul(h.f, 4.5)), toCam = norm(sub(frame.camPos, face));
    const side = norm(cross(toCam, [0, 1, 0]));
    world.light(add(face, add(mul(toCam, 7), add(mul(side, 5), [0, 4, 0]))), 11, mul([1.0, 0.58, 0.26], 1.45 * k));
    world.light(add(face, add(mul(toCam, 4), add(mul(side, -7), [0, -2, 0]))), 8, mul([0.35, 0.65, 1.0], 0.55 * k));
  }

  const shows = { coil: f => { drawCoil(f); lightCoilFace(f); }, awaken: drawEye, canyon: f => { drawBullet(f); drawCanyon(f); }, roar: drawRoar, pullback: drawRoar, reveal: drawRegard };

  return {
    update(frame) {
      sprites.begin(camera, frame);
      wake.hide();
      world.begin(camera);
      paper.mesh.visible = false;
      fireworks.mesh.visible = false;
      if (frame.filmT === undefined) return;
      readLens(frame);
      const id = D.shots[frame.shot].id;
      setBlast(frame);
      drawShocks(frame);
      shows[id]?.(frame);
      fireworks.update(frame, emit, world, () => { lens.clear = null; });
      sprites.end();
    },
    composite(pass) {
      world.render(pass);
      wake.render(pass.renderer, camera, pass.target);
      sprites.render(pass.renderer, camera, pass.target);
    },
  };

  // ================================================================ full-screen pass: refraction, breath, light
  function noiseTexture(N = 48) {
    const r = rng(4242), data = new Uint8Array(N * N * N * 4);
    for (let i = 0; i < data.length; i++) data[i] = r() * 256 | 0;
    const t = new THREE.Data3DTexture(data, N, N, N);
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  }
  function createWorldPass(size) {
    const NS = 6, NL = 20;
    const u = {
      uColor: { value: null }, uViewProj: { value: new THREE.Matrix4() }, uAspect: { value: size.w / size.h }, uSeed: { value: 0 }, uW: { value: 0 },
      uSh: { value: Array.from({ length: NS }, () => new THREE.Vector4()) }, uShP: { value: Array.from({ length: NS }, () => new THREE.Vector4()) }, uNS: { value: 0 },
      uLP: { value: Array.from({ length: NL }, () => new THREE.Vector4()) }, uLC: { value: Array.from({ length: NL }, () => new THREE.Vector3()) }, uNL: { value: 0 },
      uNoise: { value: noiseTexture() }, uBrS: { value: new THREE.Vector2(0.92, 1) }, uBrO: { value: new THREE.Vector3() }, uBrA: { value: new THREE.Vector3() }, uBr: { value: new THREE.Vector4() }, uDim: { value: 0 }, uHush: { value: 0 }, uHushR: { value: new THREE.Vector2(35, 80) },
    };
    const pass = fullscreen(/* glsl */`
      ${VIEW_GLSL}
      uniform sampler2D uColor;
      uniform highp sampler3D uNoise;
      uniform mat4 uViewProj;
      // smooth value noise from the baked lattice
      float vnoise(vec3 p) {
        vec3 i = floor(p), f = p - i;
        return textureLod(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 48.0, 0.0).r;
      }
      uniform float uAspect, uSeed, uW, uDim, uHush;
      uniform vec2 uHushR;
      uniform vec4 uSh[${NS}], uShP[${NS}];
      uniform vec4 uLP[${NL}]; uniform vec3 uLC[${NL}];
      uniform int uNS, uNL;
      uniform vec3 uBrO, uBrA; uniform vec4 uBr;     // length, tail, intensity, flow
      uniform vec2 uBrS;                             // opacity, width

      float brRadius(float s) { return (0.30 + 0.080 * s + 0.15 * max(s - 6.0, 0.0)) * uBrS.y; }

      // the torrent is a hot, partly opaque plasma (so its colours survive against bright cloud): rgb + transmittance
      vec4 breath(vec3 ro, vec3 rd, float sceneD) {
        const vec4 NONE = vec4(0.0, 0.0, 0.0, 1.0);
        vec3 q = ro - uBrO;
        float qa = dot(q, uBrA), ra = dot(rd, uBrA);
        vec3 qp = q - uBrA * qa, rp = rd - uBrA * ra;
        float Rm = brRadius(uBr.x) * 1.5;
        float A = dot(rp, rp), Bq = dot(qp, rp), Cq = dot(qp, qp) - Rm * Rm;
        float disc = Bq * Bq - A * Cq;
        if (disc <= 0.0 || A < 1e-6) return NONE;
        float t0 = (-Bq - sqrt(disc)) / A, t1 = (-Bq + sqrt(disc)) / A;
        float rs = abs(ra) < 1e-4 ? 1e-4 : ra;
        float ta = (uBr.y - qa) / rs, tb = (uBr.x - qa) / rs;
        t0 = max(max(t0, min(ta, tb)), 0.0); t1 = min(min(t1, max(ta, tb)), sceneD);
        if (t1 <= t0) return NONE;
        vec3 U = normalize(cross(uBrA, vec3(0.31, 0.12, 0.94))), V = cross(uBrA, U);
        const int N = 44;
        float dt = (t1 - t0) / float(N);
        float t = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uSeed);
        vec3 acc = vec3(0.0);
        float T = 1.0;
        float K = uBr.z;
        for (int i = 0; i < N; i++, t += dt) {
          vec3 p = q + rd * t;
          float s = dot(p, uBrA);
          vec3 pp = p - uBrA * s;
          float r = brRadius(s);
          vec2 c = vec2(dot(pp, U), dot(pp, V)) / r;
          if (dot(c, c) > 3.4) continue;
          float flow = s - uBr.w;
          vec2 warp = vec2(vnoise(vec3(c * 1.3, flow * 0.17)), vnoise(vec3(c * 1.3 + 5.2, flow * 0.17))) - 0.5;
          c += warp * (0.55 + 1.35 * s / max(uBr.x, 1.0));
          float rho = length(c);
          if (rho > 1.3) continue;
          float n = vnoise(vec3(c * 3.2, flow * 0.30)) * 0.64 + vnoise(vec3(c * 7.5 + 3.1, flow * 0.72)) * 0.36;
          float fil = pow(max(n - 0.30, 0.0) * 2.0, 3.0);
          float body = (1.0 - smoothstep(0.34, 1.18, rho)) * (fil * 3.2 + 0.035);
          float core = exp(-rho * rho * 15.0) * (0.25 + 1.5 * n * n) * clamp(uBrS.x * 1.1, 0.4, 1.0);
          vec3 bodyCol = mix(vec3(2.4, 0.74, 0.015), vec3(0.0, 0.72, 2.1), smoothstep(0.26, 0.60, rho + (n - 0.5) * 1.5));
          vec3 coreCol = mix(vec3(4.6, 2.9, 0.85), vec3(3.2, 1.25, 0.08), smoothstep(1.0, 11.0, s));
          // two braided strands of light wound round the torrent, one gold, one cyan
          float ang = atan(c.y, c.x);
          float strand = pow(0.5 + 0.5 * cos(2.0 * ang - flow * 0.62), 16.0) * exp(-(rho - 0.74) * (rho - 0.74) * 26.0) * 2.4 * smoothstep(1.5, 5.0, s);
          vec3 sCol = sin(ang - flow * 0.31) > 0.0 ? vec3(0.0, 1.35, 3.3) : vec3(3.4, 1.2, 0.03);
          float dens = body + core + strand;
          if (dens < 0.003) continue;
          float along = smoothstep(uBr.y, uBr.y + 2.5, s) * smoothstep(0.0, 1.6, s) * (1.0 - smoothstep(uBr.x * 0.52, uBr.x, s));
          along *= smoothstep(2.0, 10.0, t);          // thins away in front of the glass
          float thin = 1.0 / (1.0 + max(s - 9.0, 0.0) * 0.06);
          float al = 1.0 - exp(-dens * along * thin * dt * 1.5 / (r + 0.35));
          acc += T * al * (bodyCol * body + coreCol * core + sCol * strand) / dens;
          T *= 1.0 - al * uBrS.x;
          if (T < 0.03) break;
        }
        return vec4(acc * K, mix(1.0, T, min(K, 1.0)));
      }

      void main() {
        vec3 rd = viewRay(vUv), ro = uCamPos;
        float sceneD = sceneDistance(vUv, rd);
        // ---- shockwaves: a thin shell of compressed air bends what lies behind its limb
        vec2 bend = vec2(0.0);
        vec3 ring = vec3(0.0);
        for (int i = 0; i < uNS; i++) {
          vec3 oc = uSh[i].xyz - ro;
          float tc = dot(oc, rd);
          if (tc <= 0.0) continue;
          float R = uSh[i].w, b = length(oc - rd * tc), sg = uShP[i].y;
          float x = (b - R) / sg;
          if (x > 3.5 || x < -7.0) continue;
          float front = tc - sqrt(max(R * R - b * b, 0.0));
          float vis = smoothstep(-0.8, 0.8, (sceneD - front) / max(sg, 0.4));
          vec4 cc = uViewProj * vec4(uSh[i].xyz, 1.0);
          if (cc.w <= 0.0) continue;
          vec2 d = (vUv - (cc.xy / cc.w * 0.5 + 0.5)) * vec2(uAspect, 1.0);
          vec2 dir = d / max(length(d), 1e-4);
          float k = uShP[i].x;
          float breakup = vnoise(vec3(dir * 5.0 + float(i) * 7.3, uW * 14.0));
          float fine = vnoise(vec3(dir * 17.0 + float(i) * 3.1, uW * 23.0));
          // lens profile: pushed out ahead of the front, drawn in behind it
          float lensK = -x * exp(-x * x * 0.8);
          float inner = x < 0.0 ? exp(x * 0.55) * (vnoise(vec3(dir * 9.0, b * 1.7 - uW * 60.0)) - 0.5) : 0.0;
          bend += dir * (lensK * 0.040 + inner * 0.010) * k * vis;
          vec3 hue = mix(vec3(1.0, 0.64, 0.22), vec3(0.28, 0.82, 1.0), uShP[i].z);
          float line = exp(-x * x * 7.0) * (0.55 + 0.9 * fine) + 0.22 * exp(-x * x * 0.9) + (x < 0.0 ? 0.07 * exp(x * 0.7) : 0.0);
          ring += hue * line * k * vis * (0.35 + 1.3 * breakup * breakup);
        }
        bend.x /= uAspect;
        vec3 col = vec3(texture(uColor, vUv - bend * 1.18).r, texture(uColor, vUv - bend).g, texture(uColor, vUv - bend * 0.82).b);
        // ---- the evening deepens for the fireworks (their own light is left alone)
        if (uDim > 0.0) {
          float l = max(col.r, max(col.g, col.b));
          col *= mix(vec3(1.0), vec3(1.0 - uDim * 1.05, 1.0 - uDim * 1.1, 1.0 - uDim * 0.55), 1.0 - smoothstep(2.2, 5.0, l));
        }
        // ---- the world beyond the roar sinks back, so its light and rings read against it
        if (uHush > 0.0) {
          float far = smoothstep(uHushR.x, uHushR.y, sceneD);
          float l = dot(col, vec3(0.3, 0.55, 0.15));
          vec3 deep = col * mix(vec3(0.40, 0.36, 0.66), vec3(0.80, 0.52, 0.36), smoothstep(0.35, 1.3, l));
          col = mix(col, deep, uHush * far);
        }
        // ---- light thrown on whatever is there
        if (uNL > 0 && sceneD < 1.0e5) {
          vec3 P = ro + rd * sceneD, irr = vec3(0.0);
          for (int i = 0; i < uNL; i++) {
            float d = length(uLP[i].xyz - P) / uLP[i].w;
            if (d < 3.0) irr += uLC[i] / (1.0 + d * d * d * d) * (1.0 - smoothstep(2.0, 3.0, d));
          }
          col += irr * (col * 0.85 + 0.018);
        }
        col += ring * 0.45;
        if (uBr.z > 0.001) { vec4 br = breath(ro, rd, sceneD); col = col * br.a + br.rgb; }
        fragColor = vec4(col, 1.0);
      }`, { ...viewUniforms, ...u });
    return {
      begin(camera) {
        u.uNS.value = 0; u.uNL.value = 0; u.uBr.value.set(0, 0, 0, 0); u.uDim.value = 0; u.uHush.value = 0;
        u.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      },
      shock(c, R, strength, width, hue) {
        const i = u.uNS.value;
        if (i >= NS) return;
        u.uSh.value[i].set(c[0], c[1], c[2], R); u.uShP.value[i].set(strength, width, hue, 0); u.uNS.value++;
      },
      light(p, radius, rgb) {
        const i = u.uNL.value;
        if (i >= NL || Math.max(...rgb) < 0.01) return;
        u.uLP.value[i].set(p[0], p[1], p[2], radius); u.uLC.value[i].set(...rgb); u.uNL.value++;
      },
      breath(o, a, length, tail, intensity, flow, opacity, width) {
        u.uBrO.value.set(...o); u.uBrA.value.set(...a); u.uBr.value.set(length, tail, intensity, flow % 4096);
        u.uBrS.value.set(opacity, width);
      },
      dim(k) { u.uDim.value = k; },
      hush(k, near = 35, far = 80) { u.uHush.value = k; u.uHushR.value.set(near, far); },
      render({ renderer, color, target, frame, sampleIndex }) {
        u.uColor.value = color;
        u.uSeed.value = (sampleIndex * 0.61803398875) % 1;
        u.uW.value = frame.t;
        pass.render(renderer, target);
      },
    };
  }

  // ================================================================ sprites drawn over the clouds
  // ================================================================ the coil's wake: braided ribbons of light
  function createWake(size) {
    const N = 300;
    //             half width m, braid radius m, braid phase, colour (linear HDR)
    const STRANDS = [
      [16.0, 0.0, 0.0, [0.42, 0.19, 0.030]],     // a broad warm breath of light
      [2.4, 0.0, 0.0, [2.5, 1.20, 0.22]],        // the golden core
      [1.1, 5.8, 0.0, [4.0, 1.55, 0.14]],        // gold
      [1.0, 7.0, TAU / 3, [0.08, 2.1, 3.8]],     // cyan
      [0.55, 8.5, 2 * TAU / 3, [2.8, 2.0, 0.9]], // pale
    ];
    const S = STRANDS.length, V = S * N * 2;
    const geo = new THREE.BufferGeometry();
    const mk = n => new THREE.BufferAttribute(new Float32Array(V * n), n).setUsage(THREE.DynamicDrawUsage);
    const aPos = mk(3), aCol = mk(4), aUv = mk(2);
    geo.setAttribute('position', aPos); geo.setAttribute('aCol', aCol); geo.setAttribute('aUv', aUv);
    const idx = [];
    for (let k = 0; k < S; k++) for (let i = 0; i < N - 1; i++) { const b = (k * N + i) * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    geo.setIndex(idx);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...viewUniforms, uRes: { value: new THREE.Vector2(size.w, size.h) }, uTime: { value: 0 } },
      vertexShader: /* glsl */`
        attribute vec4 aCol; attribute vec2 aUv;
        varying vec4 vC; varying vec2 vUv; varying vec3 vView;
        void main() {
          vec4 mv = viewMatrix * vec4(position, 1.0);
          vView = mv.xyz; vC = aCol; vUv = aUv;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        ${VIEW_GLSL}
        ${NOISE_GLSL}
        uniform vec2 uRes; uniform float uTime;
        varying vec4 vC; varying vec2 vUv; varying vec3 vView;
        void main() {
          vec2 uv = gl_FragCoord.xy / uRes;
          float sd = sceneDistance(uv, viewRay(uv));
          float occ = clamp((sd - length(vView)) / 1.5 + 0.5, 0.0, 1.0);
          if (occ <= 0.0) discard;
          float x = vUv.x;
          float I = exp(-x * x * 4.5) * (1.0 - smoothstep(0.7, 1.0, abs(x)));
          float n = noise2(vec2(vUv.y * 0.09 - uTime * 0.35, x * 1.7 + vC.a * 3.0));
          float streak = 0.45 + 1.1 * n * n + 0.35 * noise2(vec2(vUv.y * 0.55, x * 4.0));
          float near = smoothstep(4.0, 30.0, length(vView));
          gl_FragColor = vec4(vC.rgb * vC.a * I * streak * occ * near, 0.0);
        }`,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    const fx = new THREE.Scene();
    fx.add(mesh);
    let on = false;
    return {
      hide() { on = false; },
      draw(a0, a1, at, eye, k, time) {
        on = true;
        mat.uniforms.uTime.value = time;
        const pts = [];
        for (let i = 0; i < N; i++) { const a = a1 - (a1 - a0) * i / (N - 1); pts.push({ ...at(a), a }); }
        for (let j = 0; j < S; j++) {
          const [hw, br, ph, col] = STRANDS[j];
          const line = pts.map(q => {
            // loose, uneven strands: a regular tight helix reads as a coiled cable when seen end-on
            const t = q.a * 0.028 + ph + 0.9 * Math.sin(q.a * 0.011 + ph * 2.0), R = br * (0.4 + 0.75 * q.age) * (0.75 + 0.25 * Math.sin(q.a * 0.023 + ph));
            return add(q.p, add(mul(q.r, R * Math.cos(t)), mul(q.u, R * Math.sin(t))));
          });
          for (let i = 0; i < N; i++) {
            const p = line[i], q = pts[i];
            const tan = sub(line[Math.max(0, i - 1)], line[Math.min(N - 1, i + 1)]);
            let side = cross(tan, sub(p, eye));
            const l = len(side) || 1;
            side = mul(side, hw * (0.75 + 1.1 * q.age) / l);
            // (the far end always dies away: no cut end where the trail is still young)
            const alpha = k * Math.pow(1 - q.age, 0.75) * smooth(0, 0.025, q.age) * smooth(0, 110, q.a - a0);
            for (let e = 0; e < 2; e++) {
              const v = (j * N + i) * 2 + e, g = e ? 1 : -1;
              aPos.array.set([p[0] + side[0] * g, p[1] + side[1] * g, p[2] + side[2] * g], v * 3);
              aCol.array.set([col[0], col[1], col[2], alpha], v * 4);
              aUv.array.set([g, q.a], v * 2);
            }
          }
        }
        aPos.needsUpdate = aCol.needsUpdate = aUv.needsUpdate = true;
      },
      render(renderer, camera, target) {
        if (!on) return;
        const auto = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(fx, camera);
        renderer.autoClear = auto;
      },
    };
  }

  function createSprites(size) {
    const MAX = 14000;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    const mkA = () => new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const iA = mkA(), iB = mkA(), iC = mkA();
    geo.setAttribute('iA', iA); geo.setAttribute('iB', iB); geo.setAttribute('iC', iC);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...viewUniforms, uRes: { value: new THREE.Vector2(size.w, size.h) }, uPx: { value: 0.001 } },
      vertexShader: /* glsl */`
        attribute vec4 iA, iB, iC;
        uniform float uPx;
        varying vec4 vC, vL;
        varying vec3 vView;
        varying float vType, vSeed;
        void main() {
          vec3 B = (viewMatrix * vec4(iA.xyz, 1.0)).xyz, A = (viewMatrix * vec4(iB.xyz, 1.0)).xyz;
          if (B.z > -0.6 || A.z > -0.3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float r = iA.w, dim = 1.0;
          float rmin = -B.z * uPx;
          if (r < rmin) { dim = 0.35 + 0.65 * r / rmin; r = rmin; }
          vec3 ax = B - A;
          float L = length(ax);
          vec3 dir = vec3(0.0, 1.0, 0.0), side = vec3(1.0, 0.0, 0.0);
          vec3 cr = L > r * 0.08 ? cross(ax / L, normalize(A + B)) : vec3(0.0);
          if (dot(cr, cr) > 1e-6) { dir = ax / L; side = normalize(cr); } else { L = 0.0; A = B; }
          float s = position.y > 0.5 ? L + r : -r;
          vec3 P = A + dir * s + side * position.x * r;
          vView = P;
          vL = vec4(position.x, s / r, L / r, r);
          vType = floor(iB.w); vSeed = fract(iB.w);
          vC = vec4(iC.rgb, iC.a * dim);
          gl_Position = projectionMatrix * vec4(P, 1.0);
        }`,
      fragmentShader: /* glsl */`
        ${VIEW_GLSL}
        ${NOISE_GLSL}
        uniform vec2 uRes;
        varying vec4 vC, vL;
        varying vec3 vView;
        varying float vType, vSeed;
        void main() {
          vec2 uv = gl_FragCoord.xy / uRes;
          float sd = sceneDistance(uv, viewRay(uv));
          float soft = vType > 3.5 ? max(vL.w * 0.5, 0.05) : 0.06;
          float occ = clamp((sd - length(vView)) / soft + 0.5, 0.0, 1.0);
          if (occ <= 0.0) discard;
          float x = vL.x, y = vL.y, L = vL.z;
          float cy = clamp(y, 0.0, L);
          float segd = length(vec2(x, y - cy)), along = L > 0.0 ? cy / L : 1.0;
          vec3 rgb = vec3(0.0);
          float a = 0.0;
          if (vType < 0.5) {                       // spark / streak
            float I = (exp(-segd * segd * 9.0) + 0.10 * exp(-segd * segd * 2.5)) * (1.0 - smoothstep(0.7, 1.0, segd));
            rgb = vC.rgb * I * mix(0.12, 1.0, along * along) * vC.a;
          } else if (vType < 1.5) {                // out-of-focus disc
            rgb = vC.rgb * (1.0 - smoothstep(0.68, 1.0, segd)) * (0.80 + 0.30 * smoothstep(0.40, 0.80, segd)) * vC.a * 0.85;
          } else if (vType < 2.5) {                // star glint
            vec2 p = vec2(x, y);
            vec2 d = vec2(p.x + p.y, p.x - p.y) * 0.7071;
            float rays = exp(-abs(p.y) * 34.0) * exp(-abs(p.x) * 3.4) + exp(-abs(p.x) * 34.0) * exp(-abs(p.y) * 3.4)
                       + 0.30 * (exp(-abs(d.y) * 46.0) * exp(-abs(d.x) * 7.0) + exp(-abs(d.x) * 46.0) * exp(-abs(d.y) * 7.0));
            float core = exp(-dot(p, p) * 60.0) * 1.8 + exp(-dot(p, p) * 9.0) * 0.16;
            rgb = vC.rgb * (rays + core) * (1.0 - smoothstep(0.75, 1.0, length(p))) * vC.a;
          } else if (vType < 3.5) {                // petal flake
            vec2 p = vec2(x, (y - L * 0.5) / (1.0 + L * 0.5));
            float e = length(p);
            rgb = vC.rgb * (1.0 - smoothstep(0.65, 1.0, e)) * (0.55 + 0.6 * (1.0 - e)) * vC.a;
          } else if (vType < 4.5) {                // torn mist (premultiplied alpha)
            vec2 p = vec2(x, y);
            float n = noise2(p * 2.1 + vSeed * 37.0) * 0.6 + noise2(p * 5.2 + vSeed * 17.0) * 0.4;
            a = vC.a * (1.0 - smoothstep(0.15, 0.95, length(p) + (n - 0.5) * 1.3)) * (1.0 - smoothstep(0.8, 1.0, length(p)));
            rgb = vC.rgb * a * (0.75 + 0.55 * n);
          } else if (vType < 5.5) {                // soft glow
            rgb = vC.rgb * exp(-segd * segd * 4.2) * (1.0 - smoothstep(0.6, 1.0, segd)) * vC.a * mix(0.25, 1.0, along);
          } else {                                 // solid spark: partly opaque, keeps its colour over bright cloud
            float I = exp(-segd * segd * 6.0) * (1.0 - smoothstep(0.7, 1.0, segd)) * mix(0.10, 1.0, along);
            rgb = vC.rgb * I * vC.a;
            a = clamp(I * vC.a * 0.9, 0.0, 0.9);
          }
          gl_FragColor = vec4(rgb * occ, a * occ);
        }`,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    const fx = new THREE.Scene();
    fx.add(mesh);
    let n = 0;
    return {
      begin(camera) {
        n = 0; geo.instanceCount = 0;
        // smallest drawn radius: about 0.7 px of a 1080p frame (never below half a pixel of the real one)
        mat.uniforms.uPx.value = 2 * Math.tan(camera.fov * Math.PI / 360) * Math.max(0.7 / 1080, 0.55 / size.h);
      },
      push(p, t, r, rgb, a, type, seed = 0) {
        if (n >= MAX) return;
        const i = n * 4;
        iA.array[i] = p[0]; iA.array[i + 1] = p[1]; iA.array[i + 2] = p[2]; iA.array[i + 3] = r;
        iB.array[i] = t[0]; iB.array[i + 1] = t[1]; iB.array[i + 2] = t[2]; iB.array[i + 3] = type + Math.min(0.999, seed);
        iC.array[i] = rgb[0]; iC.array[i + 1] = rgb[1]; iC.array[i + 2] = rgb[2]; iC.array[i + 3] = a;
        n++;
      },
      end() {
        geo.instanceCount = n;
        for (const at of [iA, iB, iC]) { at.clearUpdateRanges(); at.addUpdateRange(0, Math.max(4, n * 4)); at.needsUpdate = true; }
      },
      render(renderer, camera, target) {
        if (!n) return;
        const auto = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(fx, camera);
        renderer.autoClear = auto;
      },
    };
  }

  // ================================================================ torn lantern paper (bullet time)
  function createPaper() {
    const MAX = 640;
    const geo = new THREE.PlaneGeometry(1, 1.35, 3, 3);
    { // a curl in each scrap
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) p.setZ(i, 0.35 * p.getX(i) * p.getX(i) + 0.14 * Math.sin(p.getY(i) * 3.1));
      geo.computeVertexNormals();
    }
    const aCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const aSeed = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aCol', aCol); geo.setAttribute('aSeed', aSeed);
    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { uSunDir: uniforms.uSunDir },
      vertexShader: /* glsl */`
        attribute vec4 aCol;
        attribute float aSeed;
        varying vec4 vCol;
        varying vec3 vN, vW;
        varying vec2 vUv;
        varying float vSeed;
        void main() {
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vW = wp.xyz;
          vN = normalize(mat3(instanceMatrix) * normal);
          vCol = aCol; vUv = uv; vSeed = aSeed;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: /* glsl */`
        ${NOISE_GLSL}
        uniform vec3 uSunDir;
        varying vec4 vCol;
        varying vec3 vN, vW;
        varying vec2 vUv;
        varying float vSeed;
        void main() {
          vec2 p = vUv - 0.5;
          float edge = noise2(vUv * 4.0 + vSeed * 91.0) * 0.65 + noise2(vUv * 11.0 + vSeed * 37.0) * 0.35;
          float d = max(abs(p.x), abs(p.y)) * 1.35 + length(p) * 0.45 + (edge - 0.5) * 0.85;
          if (d > 0.68) discard;
          vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
          if (dot(N, V) < 0.0) N = -N;
          float front = max(dot(N, uSunDir), 0.0), back = max(dot(-N, uSunDir), 0.0);
          vec3 col = vCol.rgb * (0.14 + 1.5 * front * vec3(1.0, 0.72, 0.45) + 1.1 * back * vec3(1.0, 0.5, 0.2));
          col += vCol.rgb * vCol.a * (0.55 + 0.9 * edge);                  // lit through by the lanterns
          col += vec3(1.0, 0.55, 0.12) * smoothstep(0.52, 0.68, d) * (0.4 + 2.2 * vCol.a);   // smouldering torn edge
          float rib = smoothstep(0.42, 0.5, abs(fract(vUv.x * 4.0 + vSeed) - 0.5));
          col *= 1.0 - 0.3 * rib;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; mesh.visible = false; mesh.count = 0;
    const M = new THREE.Matrix4(), P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), A = new THREE.Vector3();
    return {
      mesh,
      draw(scraps, w, B, come, go, thrownAt, clearanceOf, setClear) {
        setClear();
        let n = 0;
        for (const s of scraps) {
          let p, k = go;
          if (s.v) {
            const tau = w - s.born;
            if (tau <= 0) continue;
            p = thrownAt(s.o, s.v, tau);
          } else {
            k *= come;
            const dt = w - B.w0;
            p = [s.p[0] + s.d[0] * dt, s.p[1] + s.d[1] * dt, s.p[2] + s.d[2] * dt];
          }
          const dist = Math.hypot(p[0] - camera.position.x, p[1] - camera.position.y, p[2] - camera.position.z);
          const size = s.size * k * smooth(0.55, 1.0, clearanceOf(p, s.size * 0.7)) * smooth(0.40, 0.62, dist / lens.focus);
          if (size < 0.004 || n >= MAX) continue;
          A.set(...s.axis);
          Q.setFromAxisAngle(A, s.a0 + s.rate * w);
          M.compose(P.set(...p), Q, S.setScalar(size));
          mesh.setMatrixAt(n, M);
          aCol.array.set([s.col[0], s.col[1], s.col[2], s.glow], n * 4);
          aSeed.array[n] = s.seed;
          n++;
        }
        mesh.count = n; mesh.visible = n > 0;
        mesh.instanceMatrix.needsUpdate = true; aCol.needsUpdate = true; aSeed.needsUpdate = true;
      },
    };
  }
}

// ================================================================== fireworks (closed form on the GPU)
function createFireworks(FX, size) {
  const r = rng(2024), data = { iC: [], iD: [], iP: [], iL: [], iCol: [] };
  const push = (f, dir, jit, kind, seg, seed, colour = f.color) => {
    data.iC.push(...f.pos, f.w); data.iD.push(...dir, seed); data.iP.push(f.radius * jit, f.life, kind, seg);
    data.iL.push(...f.launch, f.rise); data.iCol.push(...colour);
  };
  const glitter = [];
  for (const f of FX.FIREWORKS) {
    const stars = f.kind === 1 ? 190 : f.kind === 2 ? 240 : 270, segs = f.kind === 1 ? 9 : f.kind === 2 ? 3 : 6;
    const tilt = r() * TAU;
    const lean = 0.35 + 0.8 * r(), turn = r() * TAU;
    for (let i = 0; i < stars; i++) {
      const y = 1 - 2 * (i + 0.5) / stars, a = i * 2.39996323 + tilt, rr = Math.sqrt(1 - y * y);
      let dir = [rr * Math.cos(a) + (r() - 0.5) * 0.09, y + (r() - 0.5) * 0.09, rr * Math.sin(a) + (r() - 0.5) * 0.09];
      // a second, smaller heart inside the shell, often in another colour
      const core = i % 5 === 0 && f.kind !== 1;
      let jit = core ? 0.40 + 0.14 * r() : 0.9 + 0.2 * r();
      if (f.ring && !core) {                          // a tilted ring, facing the city's way
        const q = TAU * i / stars * 5, x = Math.cos(q), z = Math.sin(q);
        const yy = z * Math.sin(lean), zz = z * Math.cos(lean);
        dir = [x * Math.cos(turn * 0.2) - yy * Math.sin(turn * 0.2), x * Math.sin(turn * 0.2) + yy * Math.cos(turn * 0.2), zz];
        jit = 1.06 + 0.07 * r();
      }
      const seed = r();
      const n = f.ring && !core ? 2 : segs;          // short tails keep a ring reading as a ring
      for (let s = 0; s < n; s++) push(f, dir, jit, f.kind, s, core ? seed * 0.5 + 0.5 : seed * 0.5, core ? f.heart : f.color);
    }
    for (let s = 0; s < 16; s++) push(f, [0, 1, 0], 1, 3, s, r());
    const g = [];
    for (let i = 0; i < 26; i++) {
      const y = r() * 2 - 1, a = r() * TAU, rr = Math.sqrt(1 - y * y);
      g.push({ dir: [rr * Math.cos(a), y, rr * Math.sin(a)], jit: 0.5 + 0.55 * r(), ph: r() * TAU, f: 22 + 30 * r() });
    }
    glitter.push(g);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  for (const [name, n] of [['iC', 4], ['iD', 4], ['iP', 4], ['iL', 4], ['iCol', 3]])
    geo.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(data[name]), n));
  geo.instanceCount = data.iC.length / 4;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uW: { value: 0 }, uPx: { value: 0.001 }, uHaze: uniforms.uHazeDensity },
    vertexShader: /* glsl */`
      attribute vec4 iC, iD, iP, iL;
      attribute vec3 iCol;
      uniform float uW, uPx, uHaze;
      varying vec3 vCol;
      varying vec2 vQ;
      float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
      vec3 star(float tau, float kind) {
        float k = abs(kind - 1.0) < 0.5 ? 1.7 : 3.0;
        float g = abs(kind - 1.0) < 0.5 ? 105.0 : 52.0;
        float e = (1.0 - exp(-k * tau)) / k;
        return iC.xyz + iD.xyz * (iP.x * k) * e - vec3(0.0, g * (tau - e) / k, 0.0);
      }
      vec3 shell(float x) {
        vec3 p = mix(iL.xyz, iC.xyz, 1.0 - (1.0 - x) * (1.0 - x));
        p.x += sin(x * 21.0 + iD.w * 40.0) * 5.0 * x;
        p.z += cos(x * 17.0 + iD.w * 23.0) * 5.0 * x;
        return p;
      }
      void main() {
        float tb = iC.w, life = iP.y, kind = iP.z, seg = iP.w, seed = iD.w;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vec3 A, B, col;
        float I, width;
        if (kind > 2.5) {                                   // the rising shell and its glittering tail
          float x = (uW - (tb - iL.w)) / iL.w;
          float xb = x - seg * 0.030, xa = x - (seg + 1.0) * 0.030;
          if (xb <= 0.0 || xa >= 1.0) return;
          A = shell(clamp(xa, 0.0, 1.0)); B = shell(clamp(xb, 0.0, 1.0));
          float tw = h11(seed * 91.0 + seg * 7.7 + floor(uW * 30.0) * 1.37);
          I = exp(-seg * 0.16) * (seg < 0.5 ? 7.0 : 0.9 + 4.0 * step(0.60, tw)) * smoothstep(0.0, 0.10, x);
          col = vec3(1.0, 0.58, 0.16);
          width = 5.5 * (1.0 - 0.04 * seg);
        } else {
          float tau = uW - tb;
          bool willow = abs(kind - 1.0) < 0.5, crackle = abs(kind - 2.0) < 0.5;
          float span = willow ? 0.15 : crackle ? 0.055 : 0.070;
          float ta = tau - (seg + 1.0) * span, te = tau - seg * span;
          if (te <= 0.0 || tau > life) return;
          ta = max(ta, 0.0);
          A = star(ta, kind); B = star(te, kind);
          float t = tau / life;
          I = (1.0 - smoothstep(willow ? 0.55 : 0.58, 1.0, t)) * exp(-seg * (willow ? 0.22 : 0.38));
          col = mix(vec3(1.0, 0.86, 0.56), iCol, smoothstep(0.01, 0.11, tau));
          col = mix(col, iCol * vec3(1.0, 0.66, 0.50), smoothstep(0.62, 1.0, t));
          // the older part of each trail cools towards deep ember
          col *= mix(vec3(1.0), vec3(1.0, 0.70, 0.55), clamp(seg / 6.0, 0.0, 1.0));
          float tw = h11(seed * 917.0 + floor(tau * 22.0 + seed * 7.0) * 1.37 + seg * 3.1);
          if (crackle && tau > life * 0.36) { I *= tw > 0.72 ? 4.2 : 0.10; col = mix(col, vec3(1.0, 0.85, 0.55), 0.6 * step(0.72, tw)); }
          else if (seg > 0.5) I *= willow ? 0.25 + 2.0 * step(0.58, tw) : 0.55 + 0.9 * step(0.5, tw);
          else I *= 0.8 + 0.4 * tw;
          I *= (willow ? 4.2 : 5.0) * (1.0 + 2.4 * exp(-tau * 12.0)) * (seed > 0.5 ? 0.85 : 1.0);
          if (seg < 0.5) I *= 1.6;                          // a bright bead at the head of every trail
          width = iP.x * 0.0048 * (1.0 - 0.07 * seg);
        }
        vec3 va = (viewMatrix * vec4(A, 1.0)).xyz, vb = (viewMatrix * vec4(B, 1.0)).xyz;
        if (va.z > -5.0 || vb.z > -5.0) return;
        float r = max(width, -vb.z * uPx);
        vec3 ax = vb - va;
        float L = length(ax);
        vec3 cr = cross(ax, vb);
        vec3 dir = vec3(0.0, 1.0, 0.0), side = vec3(1.0, 0.0, 0.0);
        if (L > 1e-3 && dot(cr, cr) > 1e-8) { dir = ax / L; side = normalize(cr); }
        float s = position.y > 0.5 ? L + r * 0.6 : -r * 0.6;
        vec3 P = va + dir * s + side * position.x * r;
        vQ = vec2(position.x, position.y);
        // a little aerial perspective on the far ones
        float haze = exp(-length(vb) / 26000.0 * uHaze);
        vCol = col * I * haze;
        gl_Position = projectionMatrix * vec4(P, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vCol;
      varying vec2 vQ;
      void main() {
        float I = exp(-vQ.x * vQ.x * 3.2) * (0.55 + 0.45 * vQ.y);
        vec3 c = vCol * I;
        if (max(c.r, max(c.g, c.b)) < 0.22) discard;      // only bright pixels write depth (clouds sort against them)
        gl_FragColor = vec4(c, 1.0);
      }`,
    transparent: true, depthTest: true, depthWrite: true, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 8;
  const first = Math.min(...FX.FIREWORKS.map(f => f.w - f.rise)), last = Math.max(...FX.FIREWORKS.map(f => f.w + f.life));
  const reveal = FX.SHOT.reveal;
  return {
    mesh,
    update(frame, emit, world, noClear) {
      const w = frame.t;
      if (w < first || w > last) return;
      noClear();
      mesh.visible = true;
      mat.uniforms.uW.value = w;
      mat.uniforms.uPx.value = 2 * Math.tan(frame.fov * Math.PI / 360) * Math.max(0.8 / 1080, 0.55 / size.h);
      const lights = [];
      FX.FIREWORKS.forEach((f, i) => {
        const tau = w - f.w;
        if (tau < -f.rise || tau > f.life) return;
        if (tau < 0) {                              // still climbing: a bright bead and the flash of the mortar
          const x = 1 + tau / f.rise, e = 1 - (1 - x) * (1 - x);
          const p = lerp3(f.launch, f.pos, e);
          emit(p, p, f.radius * 0.11, [1.0, 0.70, 0.30], 2.6, 2);
          if (x < 0.25) emit(f.launch, f.launch, f.radius * 0.45, [1.0, 0.55, 0.16], 1.6 * (1 - x * 4), 5);
          return;
        }
        const t = tau / f.life, flash = Math.exp(-tau * 11), body = (1 - smooth(0.35, 1, t)) * smooth(0, 0.05, tau);
        const droop = [f.pos[0], f.pos[1] - (f.kind === 1 ? 34 : 14) * tau * tau, f.pos[2]];
        // the flash of the burst, then the lit smoke around it
        emit(f.pos, f.pos, f.radius * 0.75, [1.0, 0.66, 0.30], 1.3 * flash, 5);
        emit(droop, droop, f.radius * 1.30, f.color, 0.65 * flash + 0.24 * body, 5);
        emit(droop, droop, f.radius * 0.60, f.color, 0.30 * body * Math.exp(-tau * 1.6), 5);
        emit(f.pos, f.pos, f.radius * 0.55 * (1 + 0.4 * flash), [1.0, 0.70, 0.34], 1.2 * Math.exp(-tau * 16), 2);
        // glitter winking among the stars
        const k = f.kind === 1 ? 1.7 : 3.0, g = f.kind === 1 ? 105 : 52, e = (1 - Math.exp(-k * tau)) / k;
        for (const s of glitter[i]) {
          const flickr = Math.pow(0.5 + 0.5 * Math.sin(s.ph + tau * s.f), 12);
          const a = flickr * body * smooth(0.15, 0.4, tau);
          if (a < 0.03) continue;
          const R = f.radius * s.jit * k * e;
          const p = [f.pos[0] + s.dir[0] * R, f.pos[1] + s.dir[1] * R - g * (tau - e) / k, f.pos[2] + s.dir[2] * R];
          emit(p, p, f.radius * 0.085, f.color, 5.5 * a, 2);
        }
        lights.push({ p: droop, k: (2.4 * Math.exp(-tau * 2.2) + 0.7 * body) * clamp(f.radius / 260, 0.4, 1.4), r: f.radius * 1.7, c: f.color });
      });
      lights.sort((a, b) => b.k - a.k);
      for (const l of lights.slice(0, 20)) world.light(l.p, l.r, mul(l.c, l.k));
      world.dim(duskAt(frame, reveal));
    },
  };
}
// how far the evening deepens during the show (film seconds, measured through the reveal shot's linear clock)
function duskAt(frame, reveal) {
  const s = (frame.t - reveal.w0) / (reveal.w1 - reveal.w0) * (reveal.t1 - reveal.t0);
  return 0.22 * smooth(1.0, 5.5, s);
}
