// Sounds for the visual effects of the director's cut (src/effects.js, timed by src/fxcues.js): glints, sparks,
// torn paper, shockwaves, the breath torrent, the hole torn in the cloud sea and the fireworks.
// Everything writes into a stereo bus (see dsp.mjs). Every transient has a short attack ramp (no clicks).
import { SR, TAU, clamp, smooth, lerp, rng, mix, mixStereo, Biquad, SVF, pink, brown, wander } from './dsp.mjs';

const buf = s => new Float32Array(Math.max(1, Math.floor(s * SR)));

// ------------------------------------------------------------------ grains
/** one tiny bright event: a resonant tick of noise, or a glassy ping */
function grain(bus, t, f, vel, pan, { decay = 0.006, ping = 0, r }) {
  const out = buf(decay * 6), a = Math.max(24, Math.min(out.length / 8, decay * SR * 0.2));
  if (ping) {
    const w = TAU * f / SR, w2 = w * 2.76;
    for (let i = 0; i < out.length; i++) out[i] = (Math.sin(w * i) + 0.35 * Math.sin(w2 * i) * Math.exp(-i / (decay * 0.4 * SR))) * Math.exp(-i / (decay * SR)) * Math.min(1, i / a);
  } else {
    const bp = new SVF().set(f, 3.5);
    for (let i = 0; i < out.length; i++) { bp.p(r() * 2 - 1); out[i] = bp.band * Math.exp(-i / (decay * SR)) * Math.min(1, i / a) * 1.6; }
  }
  for (let i = 0; i < Math.min(96, out.length); i++) out[out.length - 1 - i] *= i / 96;
  mix(bus, out, t, vel, pan);
}

/**
 * A cloud of sparks. density(t): grains per second; rate(t): world seconds per film second, so that slow motion
 * lowers and lengthens every grain. pan(t) is the centre, spread the half width.
 */
export function sparkSpray(bus, t0, t1, { density, rate = () => 1, pan = () => 0, spread = 0.7, f0 = 2200, f1 = 9000, gain = 0.2, decay = 0.005, ping = 0.25, seed = 1 }) {
  const r = rng(seed);
  let t = t0;
  while (t < t1) {
    const d = density(t);
    if (d < 1) { t += 0.01; continue; }
    t += -Math.log(1 - r() * 0.999) / d;
    if (t >= t1) break;
    const k = clamp(0.38 + 0.62 * Math.sqrt(Math.max(0, rate(t))), 0.38, 1.1);
    const isPing = r() < ping;
    grain(bus, t, f0 * Math.pow(f1 / f0, r()) * k, gain * (0.25 + 0.75 * r() * r()), clamp(pan(t) + (r() * 2 - 1) * spread, -1, 1),
      { decay: (isPing ? decay * 4 : decay) * (0.5 + r()) / k, ping: isPing, r });
  }
}

/** a facet of gold turning in the light */
export function glassPing(bus, t, f, vel, pan, decay = 0.16) {
  const out = buf(decay * 6), w = TAU * f / SR;
  for (let i = 0; i < out.length; i++) {
    const u = i / SR;
    out[i] = (Math.sin(w * i) + 0.42 * Math.sin(w * 2.756 * i) * Math.exp(-u / (decay * 0.45)) + 0.2 * Math.sin(w * 1.0041 * i + 1.7))
      * Math.exp(-u / decay) * Math.min(1, u / 0.0025) * smooth(0, 0.02, decay * 6 - u);
  }
  mix(bus, out, t, vel, pan);
}

/** the star that flashes on the cornea: a rising whisper, a blade-bright ting at the peak, a ring that dims with it */
export function eyeGlint(bus, t, { vel = 1, pan = 0 } = {}) {
  const pre = 0.28, post = 1.5, partials = [[2349.3, 1, 0.55], [3520, 0.7, 0.42], [4698.6, 0.45, 0.3], [7040, 0.3, 0.2], [9397, 0.16, 0.14]];
  const n = Math.floor((pre + post) * SR), L = new Float32Array(n), R = new Float32Array(n), r = rng(4141), hp = new Biquad().hp(6500, 0.8);
  partials.forEach(([f, g, T], k) => {
    const wl = TAU * f * 0.9985 / SR, wr = TAU * f * 1.0015 / SR;
    for (let i = 0; i < n; i++) {
      const u = i / SR - pre;
      const e = u < 0 ? 0.3 * Math.pow(1 + u / pre, 2.5) : (u < 0.004 ? 0.3 + 0.7 * u / 0.004 : 0.72 * Math.exp(-(u - 0.004) / (T * 0.35)) + 0.28 * Math.exp(-(u - 0.004) / (T * 1.1)));
      const tw = 1 + 0.18 * Math.sin(23 * u + k);
      L[i] += Math.sin(wl * i + k) * e * g * tw; R[i] += Math.sin(wr * i + 2 * k) * e * g * tw;
    }
  });
  for (let i = 0; i < n; i++) {
    const u = i / SR - pre, e = u < 0 ? 0.25 * Math.pow(1 + u / pre, 3) : Math.exp(-u / 0.05) * Math.min(1, 0.25 + u / 0.003);
    const s = hp.p(r() * 2 - 1) * e * 0.9, tail = smooth(0, 0.2, (n - i) / SR);
    const [gl, gr] = [1 - Math.max(0, pan) * 0.6, 1 + Math.min(0, pan) * 0.6];
    L[i] = (L[i] + s) * gl * tail; R[i] = (R[i] + s) * gr * tail;
  }
  mixStereo(bus, L, R, t - pre, vel * 0.11);
}

/** lantern paper ripping: a dense irregular tear, then scraps flapping and tumbling away (rate(t) slows them) */
export function paperTear(bus, t, { vel = 1, pan = 0, rate = () => 1, dur = 1.6, seed = 7 } = {}) {
  const r = rng(seed);
  for (let k = 0; k < 150; k++) {
    const u = Math.pow(r(), 1.8) * 0.3;
    grain(bus, t + u * (1 + 0.8 * (1 - clamp(rate(t + u), 0, 1))), 1100 * Math.pow(5.5, r()), vel * 0.5 * (1 - u * 2.2) * (0.3 + 0.7 * r()), clamp(pan + (r() * 2 - 1) * 0.8, -1, 1), { decay: 0.0025 + 0.004 * r(), r });
  }
  for (let ch = 0; ch < 2; ch++) {
    const out = buf(dur), bp = new SVF(), q = rng(seed + 5 + ch), w = wander(rng(seed + 9 + ch), 11);
    let ph = ch * 0.37, sp = 1;
    for (let i = 0; i < out.length; i++) {
      const u = i / SR;
      if ((i & 63) === 0) { sp = clamp(rate(t + u), 0.06, 1); bp.set((1400 + 2200 * Math.exp(-u * 1.4)) * (0.55 + 0.45 * sp), 1.2); }
      ph += (9 + 22 * sp) * (1 + 0.5 * w()) / SR;
      bp.p(q() * 2 - 1);
      out[i] = bp.band * Math.pow(Math.abs(Math.sin(Math.PI * ph)), 4) * smooth(0, 0.03, u) * Math.exp(-u / (dur * 0.38)) * smooth(0, 0.15, dur - u);
    }
    mix(bus, out, t + 0.02, vel * 0.55, clamp(pan + (ch ? 0.6 : -0.6), -1, 1));
  }
}

// ------------------------------------------------------------------ pressure
/** the pressure wave being born: a pitch-dropping sub with enough harmonics to be felt on small speakers */
export function subDrop(bus, t, { vel = 1, f0 = 110, f1 = 26, T = 0.9, drive = 1.8, click = 0.5 } = {}) {
  const out = buf(T * 2.4), r = rng(Math.round(t * 211)), lp = new Biquad().lp(900, 0.7);
  let ph = 0;
  for (let i = 0; i < out.length; i++) {
    const u = i / SR; ph += (f1 + (f0 - f1) * Math.exp(-u / (T * 0.2))) / SR;
    const s = Math.sin(TAU * ph);
    out[i] = (Math.tanh(s * drive) * Math.exp(-u / (T * 0.55)) + lp.p(r() * 2 - 1) * Math.exp(-u / 0.03) * click * 2) * Math.min(1, u / 0.005) * smooth(0, 0.15, out.length / SR - u);
  }
  mix(bus, out, t, vel, 0);
}

/**
 * The shell of compressed air: a fluttering wash that grows from the mouth, hits the lens at tPass (when the
 * visible shell crosses it) and opens out to the sides behind it.
 */
export function airRipple(bus, tBirth, tPass, { vel = 1, seed = 3, tail = 0.9, hi = 2600, lo = 220 } = {}) {
  const lead = Math.max(0.03, tPass - tBirth), dur = lead + tail;
  for (let ch = 0; ch < 2; ch++) {
    const out = buf(dur), r = rng(seed * 53 + ch), pk = pink(rng(seed * 7 + ch)), bp = new SVF(), low = new SVF(), w = wander(rng(seed + ch), 9);
    let ph = ch * 0.5;
    for (let i = 0; i < out.length; i++) {
      const u = i / SR, a = u - lead;                    // a: time relative to the lens crossing
      if ((i & 31) === 0) { const f = a < 0 ? lerp(hi * 0.35, hi, Math.pow(u / lead, 2)) : lo + (hi - lo) * Math.exp(-a / (tail * 0.22)); bp.set(f * (1 + 0.15 * w()) * (ch ? 1.08 : 0.93), 1.4); low.set(f * 0.3, 0.9); }
      const e = a < 0 ? 0.22 + 0.78 * Math.pow(clamp(u / lead, 0, 1), 3) : Math.exp(-a / (tail * 0.3));
      ph += lerp(34, 8, clamp(u / dur, 0, 1)) / SR;
      const fl = 0.55 + 0.45 * Math.sin(TAU * ph);       // the ripple itself
      const x = r() * 2 - 1;
      bp.p(x); low.p(pk() * 3);
      out[i] = (bp.band * 1.2 + low.lo * 0.9) * e * fl * smooth(0, 0.008, u) * smooth(0, 0.18, dur - u);
    }
    mix(bus, out, tBirth, vel * 0.5, ch ? 0.75 : -0.75);
  }
}

// ------------------------------------------------------------------ the breath
/**
 * A torrent of golden fire. env(t) is the visible strength of the beam, rate(t) the world's speed: in slow motion
 * the flames roll slowly and deep. The middle band is kept thin so that the roar's voice stays in front.
 */
export function torrent(bus, t0, t1, { env, rate = () => 1, vel = 1, seed = 17 }) {
  const dur = t1 - t0;
  for (let ch = 0; ch < 2; ch++) {
    const out = buf(dur), r = rng(seed + ch * 31), pk = pink(rng(seed + 3 + ch)), pk2 = pink(rng(seed + 5 + ch)), br = brown(rng(seed + 7 + ch));
    const body = new SVF(), lick = new SVF(), jet = new SVF(), jet2 = new SVF(), mid = new SVF();
    const w1 = wander(rng(seed + 11 + ch), 2.7), w2 = wander(rng(seed + 13 + ch), 8), w3 = wander(rng(seed + 15 + ch), 21), w4 = wander(rng(seed + 19 + ch), 5.5);
    let e = 0, k = 0.5, A = 0, B = 0, C = 0, D = 0;
    for (let i = 0; i < out.length; i++) {
      const t = t0 + i / SR;
      if ((i & 31) === 0) {
        const sp = clamp(rate(t), 0, 1.2);
        k = 0.45 + 0.55 * Math.sqrt(sp);
        e = env(t);
        A = w1(); B = w2(); C = w3(); D = w4();
        body.set((260 + 190 * A + 90 * B) * (0.7 + 0.3 * k), 0.9);
        lick.set(150 + 90 * D, 2.2);
        jet.set((3300 + 1500 * B) * k, 1.3); jet2.set((6800 + 2200 * D) * k, 1.1);
        mid.set(760 + 260 * A, 1.6);
      }
      const x = r() * 2 - 1, p = pk(), p2 = pk2();
      body.p(br() * 1.4 + p * 1.8); lick.p(p2 * 3); jet.p(x); jet2.p(x); mid.p(p * 2);
      const fire = Math.tanh((body.lo * 1.5 + lick.band * 1.7 * (1 + 0.9 * C)) * 1.5);
      const hiss = (jet.band * 0.5 + jet2.band * 0.34) * (0.75 + 0.55 * B + 0.35 * C);
      out[i] = (fire * (0.85 + 0.35 * D) + hiss * 0.62 + mid.band * 0.2) * e * smooth(0, 0.012, i / SR) * smooth(0, 0.12, dur - i / SR);
    }
    mix(bus, out, t0, vel * 0.55, ch ? 0.62 : -0.62);
  }
}

/** the cloud sea punched open far ahead: a wide soft detonation that opens outwards */
export function cloudPunch(bus, t, { vel = 1, seed = 23 } = {}) {
  const dur = 2.8, L = buf(dur), R = buf(dur);
  const pl = pink(rng(seed)), pr = pink(rng(seed + 1)), fl = new SVF(), fr = new SVF();
  let ph = 0;
  for (let i = 0; i < L.length; i++) {
    const u = i / SR;
    if ((i & 31) === 0) { const f = u < 0.14 ? lerp(200, 2600, u / 0.14) : 140 + 2460 * Math.exp(-(u - 0.14) / 0.45); fl.set(f, 0.7); fr.set(f * 1.07, 0.7); }
    const e = smooth(0, 0.05, u) * Math.exp(-u / 0.75) * smooth(0, 0.4, dur - u);
    const a = fl.p(pl() * 3), b = fr.p(pr() * 3), width = smooth(0, 0.7, u);
    ph += (30 + 22 * Math.exp(-u / 0.3)) / SR;
    const sub = Math.sin(TAU * ph) * Math.exp(-u / 0.55) * smooth(0, 0.02, u) * 0.8;
    const mid = (a + b) * 0.5;
    L[i] = (lerp(mid, a, width) * 1.1 + sub) * e; R[i] = (lerp(mid, b, width) * 1.1 + sub) * e;
  }
  mixStereo(bus, L, R, t, vel);
}

// ------------------------------------------------------------------ fireworks
/** the mortar's cough, the climbing tail and (for some) a rising whistle that ends exactly at the burst */
export function fwLaunch(bus, tUp, tBurst, { pan0 = 0, pan1 = 0, vel = 1, whistle = 0, delay = 0.05, seed = 1 } = {}) {
  const r = rng(seed * 61 + 7);
  const th = buf(0.4), lp = new Biquad().lp(650, 0.7);
  let ph = 0;
  for (let i = 0; i < th.length; i++) {
    const u = i / SR; ph += (62 + 80 * Math.exp(-u / 0.03)) / SR;
    th[i] = (Math.sin(TAU * ph) * Math.exp(-u / 0.07) + lp.p(r() * 2 - 1) * Math.exp(-u / 0.035) * 1.4) * Math.min(1, u / 0.004) * smooth(0, 0.08, 0.4 - u);
  }
  mix(bus, th, tUp + delay * 0.6, vel * 0.3, pan0);
  const dur = tBurst - tUp;
  if (dur < 0.2) return;
  const L = buf(dur), R = buf(dur), bp = new SVF(), am = wander(rng(seed + 3), 34), wob = wander(rng(seed + 4), 6);
  const f0 = 820 + 380 * r(), f1 = f0 * (2.0 + 0.5 * r()), vib = 21 + 12 * r();
  let w = 0;
  for (let i = 0; i < L.length; i++) {
    const u = i / SR, x = u / dur, A = am();
    if ((i & 63) === 0) bp.set(5200 - 2200 * x, 1.1);
    bp.p(r() * 2 - 1);
    const tail = bp.band * Math.max(0, 0.45 + 1.1 * A) * (1 - 0.55 * x) * smooth(0, 0.06, u) * smooth(0, 0.07, dur - u) * 0.55;
    let s = tail;
    if (whistle) {
      w += TAU * lerp(f0, f1, 1 - (1 - x) * (1 - x)) * (1 + 0.012 * Math.sin(TAU * vib * u) + 0.01 * wob()) / SR;
      s += (Math.sin(w) + 0.16 * Math.sin(2.01 * w)) * whistle * 0.5 * smooth(0, 0.35, x) * smooth(0, 0.09, dur - u) * (1 - 0.35 * x) * (0.85 + 0.3 * A);
    }
    const pan = lerp(pan0, pan1, 1 - (1 - x) * (1 - x)), a = (clamp(pan, -1, 1) + 1) * Math.PI / 4;
    L[i] = s * Math.cos(a) * Math.SQRT2; R[i] = s * Math.sin(a) * Math.SQRT2;
  }
  mixStereo(bus, L, R, tUp, vel * 0.16);
}

/** the detonation as it reaches the lens: thump, body, crack, rumble and the cliffs answering */
export function fwBoom(bus, t, { vel = 1, size = 0.5, dist = 2500, pan = 0, seed = 1, tail = 1 } = {}) {
  const T = 1.1 + size * 1.5, m = buf(T), r = rng(seed * 977 + 13), pk = pink(rng(seed + 11)), br = brown(rng(seed + 12));
  const near = clamp((4200 - dist) / 2500, 0, 1);
  const body = new Biquad().lp(clamp(5600 - dist * 0.9, 520, 4200), 0.7), air = new Biquad().hp(1600, 0.7), roll = new Biquad().lp(240, 0.7), am = wander(rng(seed + 13), 14);
  const f1 = 52 - 20 * size + 8 * (r() - 0.5);
  let ph = r() * 0.02;
  for (let i = 0; i < m.length; i++) {
    const u = i / SR, A = am();
    ph += f1 * (1 + 1.7 * Math.exp(-u / 0.028)) / SR;
    const thump = Math.tanh(Math.sin(TAU * ph) * 2.1) * Math.exp(-u / (0.13 + 0.22 * size));
    const w = r() * 2 - 1;
    const bodyS = body.p(w * 0.6 + pk() * 2) * Math.exp(-u / (0.075 + 0.09 * size)) * 1.5;
    const crack = air.p(w) * Math.exp(-u / 0.012) * (0.3 + 0.9 * near);
    const rumble = roll.p(br() * 2.4) * Math.exp(-u / (0.2 + (0.2 + 0.55 * size) * tail)) * (1 + 0.7 * A) * (0.35 + 0.75 * tail);
    m[i] = Math.tanh((thump + bodyS + crack + rumble) * 1.1) * Math.min(1, u / 0.0025) * smooth(0, 0.35, T - u);
  }
  mix(bus, m, t, vel * 0.5, pan);
  const lp = new Biquad().lp(1100, 0.6), e = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) e[i] = lp.p(m[i]);
  [[0.19, 0.3, -pan * 0.8 - 0.25], [0.41, 0.2, 0.85], [0.68, 0.12, -0.85]].forEach(([d, g, p]) => mix(bus, e, t + d + (r() - 0.5) * 0.06, vel * 0.5 * g * (0.25 + 0.75 * tail), clamp(p, -1, 1)));
}

/** the instant the shell opens: a breath of igniting stars (seen at once, so heard at once, but faint) */
export function fwBloom(bus, t, { vel = 1, pan = 0, size = 0.5, seed = 1 } = {}) {
  const dur = 0.5 + 0.5 * size;
  for (let ch = 0; ch < 2; ch++) {
    const out = buf(dur), r = rng(seed * 313 + ch), hp = new Biquad().hp(2600, 0.7), lp = new SVF(), am = wander(rng(seed + 31 + ch), 55);
    for (let i = 0; i < out.length; i++) {
      const u = i / SR;
      if ((i & 63) === 0) lp.set(3500 + 8000 * Math.exp(-u / 0.12), 0.7);
      out[i] = lp.p(hp.p(r() * 2 - 1)) * Math.min(1, u / 0.005) * (Math.exp(-u / 0.07) + 0.3 * Math.exp(-u / (0.22 + 0.2 * size)) * Math.max(0, 1 + 1.6 * am())) * smooth(0, 0.12, dur - u);
    }
    mix(bus, out, t, vel * 0.16, clamp(pan + (ch ? 0.35 : -0.35), -1, 1));
  }
}

/** crackling stars: hundreds of tiny reports scattered around the shell */
export function fwCrackle(bus, t0, t1, { vel = 1, pan = 0, spread = 0.35, count = 120, seed = 1 } = {}) {
  const r = rng(seed * 131 + 3);
  for (let k = 0; k < count; k++) {
    const u = Math.min(1, Math.pow(r(), 1.35) + 0.02 * r()), t = t0 + u * (t1 - t0);
    const e = smooth(0, 0.06, u) * (1 - 0.8 * smooth(0.5, 1, u));
    grain(bus, t, 1700 * Math.pow(4.2, r()), vel * e * (0.12 + 0.88 * Math.pow(r(), 2.4)), clamp(pan + (r() * 2 - 1) * spread, -1, 1), { decay: 0.0014 + 0.0035 * r() * r(), r });
  }
}

/** golden willows: a long soft sizzle that hangs and fades with the drooping trails */
export function fwWillow(bus, t0, t1, { vel = 1, pan = 0, spread = 0.45, seed = 1 } = {}) {
  const dur = t1 - t0;
  for (let ch = 0; ch < 2; ch++) {
    const out = buf(dur), r = rng(seed * 211 + ch), bp = new SVF(), am = wander(rng(seed + 41 + ch), 47), sw = wander(rng(seed + 43 + ch), 2.2);
    for (let i = 0; i < out.length; i++) {
      const u = i / SR, x = u / dur;
      if ((i & 63) === 0) bp.set(6400 - 2600 * x + 900 * sw(), 0.8);
      bp.p(r() * 2 - 1);
      const g = Math.max(0, am() * 2.2 - 0.15);
      out[i] = bp.band * (0.16 + g * g * 1.3) * smooth(0.02, 0.2, x) * (1 - smooth(0.5, 1, x));
    }
    mix(bus, out, t0, vel * 0.11, clamp(pan + (ch ? spread : -spread), -1, 1));
  }
  fwCrackle(bus, t0 + 0.4, t1, { vel: vel * 0.2, pan, spread, count: Math.round(26 * dur), seed: seed + 900 });
}
