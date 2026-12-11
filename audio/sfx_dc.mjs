// Sound design for the director's cut: true Doppler pass-bys, a layered dragon roar, breath, heartbeat,
// shimmer, drones, time dilation. Everything writes into a stereo bus (see dsp.mjs).
import { SR, TAU, mtof, clamp, smooth, lerp, curve, rng, mix, mixStereo, polyblep, Biquad, SVF, pink, brown, wander } from './dsp.mjs';

const equalPower = p => { const a = (clamp(p, -1, 1) + 1) * Math.PI / 4; return [Math.cos(a) * Math.SQRT2, Math.sin(a) * Math.SQRT2]; };

// ------------------------------------------------------------------ Doppler pass-by
/**
 * A moving source heard by the film camera. tracks: [{ r: Float32Array, pan: Float32Array, kind }] sampled at `hz`
 * from t0. The delay line follows the real distance, so pitch bends as the picture does.
 * rate: optional Float32Array (world seconds per film second): slow motion lowers the voice of the source.
 */
export function dopplerPass(bus, { t0, tracks, hz = 200, gain = 1, ref = 26, rate = null, seed = 1, fadeIn = 0.05, fadeOut = 0.2, c = 343, tone = 1, low = 1, air = 1 }) {
  const n = Math.floor((tracks[0].r.length - 1) / hz * SR);
  const cr = (a, x) => {                          // Catmull-Rom so the pitch glides
    const i = Math.floor(x), f = x - i, m = a.length - 1;
    const p0 = a[clamp(i - 1, 0, m)], p1 = a[clamp(i, 0, m)], p2 = a[clamp(i + 1, 0, m)], p3 = a[clamp(i + 2, 0, m)];
    return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
  };
  const MARGIN = 1.2;
  tracks.forEach((tk, k) => {
    let rmin = 1e9; for (const v of tk.r) if (v < rmin) rmin = v;
    // the emitter's own voice, in its own time
    const len = Math.floor(((n / SR) * 1.25 + MARGIN * 2) * SR), src = new Float32Array(len);
    const r = rng(seed * 131 + k * 17), pk = pink(rng(seed * 7 + k)), br = brown(rng(seed * 13 + k));
    const b1 = new SVF().set(520 + 90 * k, 1.1), b2 = new SVF().set(2100 + 300 * k, 1.4), lp = new Biquad().lp(190, 0.8), hp = new Biquad().hp(4800);
    const g1 = wander(rng(seed + k * 3), 7), g2 = wander(rng(seed + k * 5 + 1), 31), wob = wander(rng(seed + k * 11), 3);
    const wf = (430 + 70 * k) * (1 + 0.04 * (r() - 0.5)), kind = tk.kind || 'body';
    // narrow resonances (wind howling through antlers and fins): these are what let the ear follow the pitch
    const h1 = new SVF().set(wf, 16), h2 = new SVF().set(wf * 1.498, 18), h3 = new SVF().set(wf * 2.52, 20);
    let ph = 0, ph2 = 0.3, w1 = 0, w2 = 0, w3 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / SR, A = g1(), B = g2(), W = wob();
      const w = r() * 2 - 1;
      b1.p(pk() * 3); b2.p(w);
      const f = 58 + 9 * k + 3 * W;
      const inc = f / SR; ph += inc; if (ph >= 1) ph -= 1; ph2 += inc * 1.503; if (ph2 >= 1) ph2 -= 1;
      const growl = lp.p((2 * ph - 1 - polyblep(ph, inc)) + (2 * ph2 - 1 - polyblep(ph2, inc * 1.503)) * 0.6 + br() * 1.6) * (0.65 + 0.35 * Math.sin(TAU * 23 * t + 3 * W));
      const fv = wf * (1 + 0.012 * Math.sin(TAU * 4.3 * t + k) + 0.01 * W);
      w1 += TAU * fv / SR; w2 += TAU * fv * 1.5 / SR; w3 += TAU * fv * 2.01 / SR;
      const wail = (Math.sin(w1) + 0.55 * Math.sin(w2 + 0.4 * A) + 0.35 * Math.sin(w3)) * (0.7 + 0.3 * B);
      const rush = b1.band * (1 + 0.5 * A) * 1.1 + b2.band * 0.5 * (1 + 0.6 * B);
      const flap = hp.p(w) * Math.max(0, B) * 0.35;
      h1.p(w); h2.p(w); h3.p(w);
      const howl = (h1.band * 15 + h2.band * 12 + h3.band * 9) * (0.8 + 0.35 * B);
      src[i] = growl * 0.46 * low + rush * 0.5 * air + (howl * 0.75 + wail * 0.34) * (kind === 'head' ? 1 : 0.45) * tone + flap * 0.3 * air;
    }
    let pos = MARGIN * SR, zl = 0, zr = 0, a = 0.5, g = 0, pan = 0, dl = 0;
    const i0 = Math.round(t0 * SR);
    for (let i = 0; i < n; i++) {
      const x = i / SR * hz;
      if ((i & 31) === 0) {
        const rr = Math.max(2, cr(tk.r, x));
        a = 1 - Math.exp(-TAU * (700 + 15000 * Math.exp(-rr / 85)) / SR);
        g = 1 / (1 + Math.pow(rr / ref, 1.55));
        pan = clamp(cr(tk.pan, x), -1, 1);
      }
      dl = (cr(tk.r, x) - rmin) / c * SR;
      pos += rate ? clamp(Math.pow(Math.max(0, rate[Math.min(rate.length - 1, Math.round(x))]), 0.55), 0.35, 1.1) : 1;
      const read = ch => { const p = clamp(pos - dl - ch, 0, len - 2), j = Math.floor(p), f = p - j; return src[j] * (1 - f) + src[j + 1] * f; };
      const sl = read(pan > 0 ? pan * 30 : 0), sr = read(pan < 0 ? -pan * 30 : 0);      // inter-aural delay
      zl += a * (sl - zl); zr += a * (sr - zr);
      const e = smooth(0, fadeIn, i / SR) * smooth(0, fadeOut, (n - i) / SR) * g * gain / Math.sqrt(tracks.length) * 1.6;
      const [gl, gr] = equalPower(pan * 0.85);
      const j = i0 + i;
      if (j >= 0 && j < bus.n) { bus.L[j] += zl * gl * e; bus.R[j] += zr * gr * e; }
    }
  });
}

// ------------------------------------------------------------------ the roar
/** Three throats an octave apart, subharmonic chaos, moving mouth formants, a sub and a blast of breath. */
export function megaRoar(bus, t0, { dur = 3, gain = 1, base = 80, seed = 3, open = 0.18 } = {}) {
  const n = Math.floor(dur * SR);
  const shape = [[0, 0], [0.02, 0.75], [open * 0.5, 1], [0.35, 0.88], [0.52, 0.97], [0.68, 0.7], [0.84, 0.36], [1, 0]];
  const bend = [[0, -9], [0.045, 1], [open * 0.7, 6], [0.3, 4], [0.48, 5.5], [0.66, 1], [0.82, -4], [1, -14]];
  const F1 = [[0, 320], [open * 0.6, 780], [0.45, 660], [0.65, 720], [1, 260]];
  const F2 = [[0, 800], [open * 0.6, 1500], [0.45, 1150], [0.65, 1300], [1, 600]];
  const voices = [{ mul: 0.58, g: 1.0, pan: 0, sub: 0.9, form: 0.82 }, { mul: 1.0, g: 0.8, pan: -0.6, sub: 0.55, form: 1.0 }, { mul: 1.015, g: 0.8, pan: 0.6, sub: 0.55, form: 1.07 },
    { mul: 1.93, g: 0.36, pan: -0.35, sub: 0.25, form: 1.3 }, { mul: 2.02, g: 0.32, pan: 0.4, sub: 0.25, form: 1.38 }];
  voices.forEach((v, vi) => {
    const out = new Float32Array(n), r = rng(seed * 29 + vi);
    const j1 = wander(rng(seed + vi), 13), j2 = wander(rng(seed + vi + 40), 53), sh = wander(rng(seed + vi + 80), 34), ch = wander(rng(seed + vi + 120), 3.4), nz = wander(rng(seed + vi + 160), 90);
    const f1 = new SVF(), f2 = new SVF(), f3 = new SVF(), n1 = new SVF(), n2 = new SVF(), n3 = new SVF();
    const chest = new Biquad().lp(260, 1.1), hp = new Biquad().hp(34), pk = pink(rng(seed + vi + 200));
    let ph = r(), ps = r(), a = 0, f = base;
    for (let i = 0; i < n; i++) {
      const J1 = j1(), J2 = j2(), SH = sh(), CH = ch(), NZ = nz();
      if ((i & 31) === 0) {
        const u = i / n;
        f = base * v.mul * Math.pow(2, (curve(bend, u) + 1.1 * J1 + 0.8 * J2) / 12);
        a = curve(shape, u);
        const a1 = curve(F1, u) * v.form, a2 = curve(F2, u) * v.form;
        f1.set(a1, 3.8); f2.set(a2, 5); f3.set(2700 * v.form, 4.5); n1.set(a1 * 1.4, 1.8); n2.set(a2 * 1.2, 2.2); n3.set(3600, 1.2);
      }
      const inc = f / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      ps += inc * 0.5; if (ps >= 1) ps -= 1;
      const saw = 2 * ph - 1 - polyblep(ph, inc), half = 2 * ps - 1 - polyblep(ps, inc * 0.5);
      const chaos = clamp(0.35 + CH, 0, 1);                      // period doubling comes and goes
      const src = saw * (1 - 0.35 * chaos * (ps < 0.5 ? 1 : 0)) + half * v.sub * (0.4 + 0.9 * chaos);
      const am = (0.72 + 0.28 * Math.sin(TAU * (ps * 2) + 4 * J1)) * (1 + 0.5 * SH);
      f1.p(src); f2.p(src); f3.p(src);
      const noise = (r() * 2 - 1) * 0.5 + pk() * 2;
      n1.p(noise); n2.p(noise); n3.p(noise);
      const voiced = Math.tanh((f1.band * 1.5 + f2.band * 1.05 + f3.band * 0.45 + chest.p(src) * 0.8) * 2.6 * am) * 0.7;
      const breathy = (n1.band * 0.9 + n2.band * 0.65 + n3.band * 0.3) * (0.6 + 0.4 * NZ) * am;
      out[i] = hp.p(voiced + breathy * 0.6) * a;
    }
    mix(bus, out, t0 + (vi ? vi * 0.007 : 0), gain * v.g * 0.3, v.pan);
  });
  // chest-shaking sub and the first blast of air
  const sub = new Float32Array(n), blastL = new Float32Array(n), blastR = new Float32Array(n);
  const lpL = new SVF(), lpR = new SVF(), pl = pink(rng(seed + 300)), pr = pink(rng(seed + 301)), am = wander(rng(seed + 302), 28);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n, A = am();
    ph += lerp(base * 0.62, base * 0.4, u) * (1 + 0.03 * A) / SR;
    sub[i] = Math.tanh(Math.sin(TAU * ph) * 1.8) * curve(shape, u) * (0.8 + 0.2 * A);
    if ((i & 63) === 0) { const f = 500 + 6500 * Math.exp(-u / 0.14) + 900 * curve(shape, u); lpL.set(f, 0.8); lpR.set(f * 1.06, 0.8); }
    const e = (Math.exp(-u / 0.16) * 0.9 + 0.2 * curve(shape, u)) * smooth(0, 0.012, u) * (1 - smooth(0.9, 1, u)) * (1 + 0.4 * A);
    blastL[i] = lpL.p(pl() * 3) * e; blastR[i] = lpR.p(pr() * 3) * e;
  }
  mix(bus, sub, t0, gain * 0.34, 0);
  mixStereo(bus, blastL, blastR, t0, gain * 0.42);
}

// ------------------------------------------------------------------ a great body breathing
export function breath(bus, t0, dur, gain, { inhale = false, f = 380, pan = 0, throat = 0.5 } = {}) {
  const n = Math.floor(dur * SR);
  for (let k = 0; k < 2; k++) {
    const out = new Float32Array(n), r = rng(Math.round(t0 * 61) + k), pk = pink(rng(Math.round(t0 * 83) + k));
    const a = new SVF(), b = new SVF(), lp = new Biquad().lp(170, 0.9), am = wander(rng(Math.round(t0 * 7) + k), 19);
    for (let i = 0; i < n; i++) {
      const u = i / n, A = am();
      if ((i & 31) === 0) { const s = inhale ? 0.65 + 1.1 * u * u : 1.5 - 0.8 * u; a.set(f * s * (k ? 1.05 : 0.95), 1.7); b.set(f * 2.9 * s, 2.4); }
      const w = (r() * 2 - 1) * 0.5 + pk() * 2.4;
      a.p(w); b.p(w);
      const purr = lp.p((r() * 2 - 1)) * 6 * Math.pow(0.5 + 0.5 * Math.sin(TAU * 27 * i / SR + 2 * A), 2);
      const e = inhale ? Math.pow(u, 1.7) * (1 - smooth(0.93, 1, u)) : Math.pow(Math.sin(Math.PI * Math.pow(u, 0.7)), 1.6);
      out[i] = (a.band + b.band * 0.45 + purr * throat) * e * (1 + 0.3 * A);
    }
    mix(bus, out, t0, gain * 0.5, clamp(pan + (k ? 0.45 : -0.45), -1, 1));
  }
}

export function heartbeat(bus, t, vel = 1) {
  for (const [dt, f0, f1, v, d] of [[0, 78, 38, 1, 0.1], [0.27, 92, 46, 0.68, 0.08]]) {
    const n = Math.floor(0.5 * SR), out = new Float32Array(n), r = rng(Math.round((t + dt) * 991)), lp = new Biquad().lp(300, 0.7), knock = new Biquad().bp(190, 1.6);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / SR; ph += (f1 + (f0 - f1) * Math.exp(-u / 0.035)) / SR;
      const w = r() * 2 - 1;                      // driven hard, with a chest knock, so small speakers hear it too
      out[i] = Math.tanh((Math.sin(TAU * ph) * Math.exp(-u / d) + lp.p(w) * Math.exp(-u / 0.022) * 1.8 + knock.p(w) * Math.exp(-u / 0.045) * 3) * 2.6) * Math.min(1, u / 0.005) * smooth(0, 0.1, 0.5 - u);
    }
    mix(bus, out, t + dt, vel * v * 0.55, 0);
  }
}

/** glassy partials rising until t1, then ringing away, with grains of light */
export function shimmer(bus, t0, t1, vel, midis, { tail = 1.6, pow = 2, sparkle = 1 } = {}) {
  const n = Math.floor((t1 - t0 + tail) * SR);
  const L = new Float32Array(n), R = new Float32Array(n), r = rng(Math.round(t0 * 97) + midis.length);
  midis.forEach((m, k) => {
    for (const det of [-0.0022, 0.0022]) {
      const f = mtof(m) * (1 + det + 0.0006 * (r() - 0.5)), [gl, gr] = equalPower((r() * 2 - 1) * 0.85), tr = 3 + r() * 5, tp = r() * TAU;
      let c = 1, s = 0; const cw = Math.cos(TAU * f / SR), sw = Math.sin(TAU * f / SR);
      for (let i = 0; i < n; i++) {
        const nc = c * cw - s * sw; s = c * sw + s * cw; c = nc;
        if ((i & 255) === 0) { const g = 1.5 - 0.5 * (c * c + s * s); c *= g; s *= g; }
        const t = i / SR, u = t / (t1 - t0);
        const e = (u < 1 ? Math.pow(u, pow) : Math.exp(-(t - (t1 - t0)) / (tail * 0.28))) * (0.65 + 0.35 * Math.sin(TAU * tr * t + tp)) * smooth(0, 0.25, (n - i) / SR) / (1 + k * 0.25);
        L[i] += s * gl * e; R[i] += s * gr * e;
      }
    }
  });
  mixStereo(bus, L, R, t0, vel * 0.04);
  for (let t = t0; t < t1 && sparkle > 0; t += 0.02 + r() * 0.07 * (1.4 - (t - t0) / (t1 - t0))) {
    const k = (t - t0) / (t1 - t0), m = Math.floor(0.09 * SR), d = new Float32Array(m), f = mtof(midis[Math.floor(r() * midis.length)] + 12);
    for (let i = 0; i < m; i++) d[i] = Math.sin(TAU * f * i / SR) * Math.exp(-i / (0.014 * SR)) * Math.min(1, i / 40);
    mix(bus, d, t, vel * 0.045 * k * k * sparkle, r() * 2 - 1);
  }
}

/** a low breathing drone: two beating sines and a bowed-metal partial */
export function drone(bus, t0, dur, f, vel, { attack = 1, release = 1, grit = 0.2 } = {}) {
  const n = Math.floor((dur + release) * SR), L = new Float32Array(n), R = new Float32Array(n);
  let a = 0, b = 0, c = 0, d = 0;
  const am = wander(rng(Math.round(t0 * 5) + Math.round(f)), 0.9);
  for (let i = 0; i < n; i++) {
    const t = i / SR, e = smooth(0, attack, t) * (t > dur ? Math.pow(Math.max(0, 1 - (t - dur) / release), 2) : 1), A = am();
    a += TAU * f / SR; b += TAU * (f * 1.006) / SR; c += TAU * (f * 2.0) / SR; d += TAU * (f * 3.003) / SR;
    const hi = (Math.sin(c) * 0.35 + Math.sin(d + 2 * Math.sin(a)) * grit) * (0.6 + 0.4 * A);
    L[i] = (Math.sin(a) + hi) * e; R[i] = (Math.sin(b) + hi) * e;
  }
  mixStereo(bus, L, R, t0, vel * 0.16);
}

/** a section of low strings or voices sliding from one pitch to another (the world falling away) */
export function slide(bus, t0, dur, midi0, midi1, vel, { cutoff = 1800, voices = 7, pow = 1 } = {}) {
  const n = Math.floor(dur * SR), r = rng(Math.round(t0 * 313) + midi0);
  for (let v = 0; v < voices; v++) {
    const out = new Float32Array(n), det = Math.pow(2, (v - (voices - 1) / 2) * 6 / 1200);
    let ph = r(), inc = 0;
    const lp = new Biquad().lp(cutoff, 0.7), vph = r() * TAU;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      if ((i & 31) === 0) inc = mtof(lerp(midi0, midi1, Math.pow(u, pow)) + 0.12 * Math.sin(TAU * 5 * i / SR + vph)) * det / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      out[i] = lp.p(2 * ph - 1 - polyblep(ph, inc)) * smooth(0, 0.12, u) * (1 - smooth(0.7, 1, u));
    }
    mix(bus, out, t0, vel * 0.18 / Math.sqrt(voices), (v / (voices - 1) - 0.5) * 1.5);
  }
}

/** air circling the lens: band noise whose pan and pitch revolve */
export function swirl(bus, t0, dur, gain, { turns = 1.5, f0 = 500, f1 = 1600, seed = 5 } = {}) {
  const n = Math.floor(dur * SR), bp = new SVF(), pk = pink(rng(seed)), r = rng(seed + 1);
  const L = new Float32Array(n), R = new Float32Array(n);
  let gl = 0.7, gr = 0.7;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    if ((i & 31) === 0) { const th = TAU * turns * u; bp.set(lerp(f0, f1, u) * (1 + 0.3 * Math.cos(th)), 2.2); [gl, gr] = equalPower(Math.sin(th) * 0.9); }
    bp.p(pk() * 2.5 + (r() - 0.5) * 0.5);
    const s = bp.band * Math.sin(Math.PI * u) * (0.5 + 0.5 * u);
    L[i] = s * gl; R[i] = s * gr;
  }
  mixStereo(bus, L, R, t0, gain);
}

/** loose window panes and tiles buzzing as something enormous goes by */
export function rattle(bus, t, gain, { dur = 0.9, seed = 9, pan = 0 } = {}) {
  const r = rng(seed);
  for (let k = 0; k < 46; k++) {
    const u = Math.pow(r(), 1.4), at = t - 0.12 + u * dur, m = Math.floor(0.05 * SR), d = new Float32Array(m);
    const f = 900 + r() * 2600, g = f * (1.4 + r());
    for (let i = 0; i < m; i++) d[i] = (Math.sin(TAU * f * i / SR) + 0.6 * Math.sin(TAU * g * i / SR) + (r() - 0.5)) * Math.exp(-i / (0.006 * SR)) * Math.min(1, i / 30);
    mix(bus, d, at, gain * 0.16 * (1 - u * 0.8), clamp(pan + (r() * 2 - 1) * 0.7, -1, 1));
  }
}

// ------------------------------------------------------------------ time dilation
/** In place: the tape slows from full speed at a to `end` at b, fading as it goes; silence follows until c. */
export function tapeStop(bus, a, b, end = 0.2, c = b) {
  const i0 = Math.round(a * SR), i1 = Math.round(b * SR), i2 = Math.round(c * SR), n = i1 - i0;
  for (const ch of [bus.L, bus.R]) {
    const src = ch.slice(i0, i1 + 2);
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n, j = Math.floor(pos), f = pos - j;
      ch[i0 + i] = (src[j] * (1 - f) + src[j + 1] * f) * (1 - smooth(0.55, 1, u));
      pos += 1 - (1 - end) * smooth(0, 0.85, u);
    }
    for (let i = i1; i < Math.min(i2, bus.n); i++) ch[i] = 0;
    for (let i = 0; i < 288 && i2 + i < bus.n; i++) ch[i2 + i] *= i / 288;          // no click when time resumes
  }
}

/** Render into a scratch buffer with fn(tmp), then play it back at `speed` (< 1: lower and longer). */
export function slowed(bus, at, speed, len, fn, gain = 1) {
  const m = Math.floor(len * SR), tmp = { L: new Float32Array(m), R: new Float32Array(m), n: m };
  fn(tmp);
  const out = Math.floor(m / speed), i0 = Math.round(at * SR);
  for (let i = 0; i < out; i++) {
    const j = i0 + i; if (j < 0 || j >= bus.n) continue;
    const p = i * speed, k = Math.floor(p), f = p - k; if (k + 1 >= m) break;
    const g = gain * Math.min(1, i / 72);                     // a snap, not a click
    bus.L[j] += (tmp.L[k] * (1 - f) + tmp.L[k + 1] * f) * g;
    bus.R[j] += (tmp.R[k] * (1 - f) + tmp.R[k + 1] * f) * g;
  }
}

// ------------------------------------------------------------------ the living creature
/**
 * The dragon's own presence, continuous: slow breathing that opens with the jaw, and a chest purr that hardens into
 * a snarl. ctl(t) -> { g (how near), jaw, snarl, pan } is read every few milliseconds and glided to.
 */
export function creature(bus, t0, t1, ctl, { period = 3.6, seed = 51 } = {}) {
  const n = Math.floor((t1 - t0) * SR), pk = pink(rng(seed)), r = rng(seed + 1), br = brown(rng(seed + 2));
  const a1 = new SVF(), a2 = new SVF(), f1 = new SVF(), f2 = new SVF(), lp = new Biquad().lp(190, 0.9), hp = new Biquad().hp(34);
  const j = wander(rng(seed + 3), 11), j2 = wander(rng(seed + 4), 2.1);
  let c = ctl(t0), g = c.g, jaw = c.jaw, sn = c.snarl, pan = c.pan, ph = 0, gl = 1, gr = 1, cyc = 0.1, env = 0, inh = false;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / SR, J = j();
    const W = j2();
    if ((i & 127) === 0) {
      c = ctl(t);
      g += (c.g - g) * 0.12; jaw += (c.jaw - jaw) * 0.14; sn += (c.snarl - sn) * 0.1; pan += (c.pan - pan) * 0.1;
      [gl, gr] = equalPower(pan);
      inh = cyc < 0.4;
      const u = inh ? cyc / 0.4 : (cyc - 0.46) / 0.5;
      env = u > 0 && u < 1 ? Math.pow(Math.sin(Math.PI * u), 2) * (inh ? 0.6 : 1) : 0;
      a1.set((inh ? 330 + 150 * u : 300 - 90 * u) + 520 * jaw, 1.5); a2.set((inh ? 1150 : 880) + 900 * jaw, 2.2);
      f1.set(240 + 200 * jaw + 60 * W, 3.2); f2.set(640 + 380 * jaw + 90 * W, 3.8);
    }
    cyc += 1 / (period * SR * (1 - 0.35 * sn)); if (cyc >= 1) cyc -= 1;
    const noise = (r() * 2 - 1) * 0.35 + pk() * 2.4;
    a1.p(noise); a2.p(noise);
    const breath = (a1.band * 0.9 + a2.band * 0.3) * env * (0.5 + 1.1 * jaw);
    const inc = (41 + 9 * sn + 2.5 * W + 1.4 * J) / SR; ph += inc; if (ph >= 1) ph -= 1;
    const src = 2 * ph - 1 - polyblep(ph, inc) + br() * 0.5;
    f1.p(src); f2.p(src);
    const roll = 0.5 + 0.5 * Math.sin(TAU * 23 * t + 3 * W);
    const purr = Math.tanh((f1.band * 1.3 + f2.band * 0.8 * (0.3 + sn) + lp.p(src) * 0.7) * (1.2 + 2.4 * sn)) * (0.25 + 0.75 * roll * roll);
    const s = hp.p(breath + purr * (0.1 + 0.18 * env + 0.55 * sn + 0.3 * jaw)) * g * smooth(0, 0.4, i / SR) * smooth(0, 0.4, (n - i) / SR);
    const k = Math.floor(t0 * SR) + i;
    if (k >= 0 && k < bus.n) { bus.L[k] += s * gl; bus.R[k] += s * gr; }
  }
}

/** a short throaty growl or call: rolling subharmonics through a half-open mouth */
export function growl(bus, t0, { dur = 1.4, base = 58, vel = 1, pan = 0, open = 0.5, seed = 5 } = {}) {
  const n = Math.floor(dur * SR);
  for (let side = 0; side < 2; side++) {
    const out = new Float32Array(n), r = rng(seed * 17 + side), pk = pink(rng(seed + 40 + side));
    const j = wander(rng(seed + 2), 14), j2 = wander(rng(seed + 3 + side), 47), am = wander(rng(seed + 5), 6);
    const f1 = new SVF(), f2 = new SVF(), f3 = new SVF(), nz = new SVF(), chest = new Biquad().lp(230, 1.1), hp = new Biquad().hp(36);
    let ph = r(), ps = r(), gp = side * 0.4, f = base, a = 0;
    for (let i = 0; i < n; i++) {
      const J = j(), J2 = j2(), A = am();
      if ((i & 31) === 0) {
        const u = i / n, m = Math.sin(Math.PI * Math.pow(u, 0.7));
        a = Math.pow(m, 1.3);
        f = base * Math.pow(2, (-3 + 6 * m + 0.9 * J + 0.7 * J2) / 12) * (side ? 1.012 : 0.988);
        f1.set(230 + 460 * open * m, 4); f2.set(620 + 800 * open * m, 5); f3.set(2300, 4); nz.set(500 + 900 * open * m, 1.6);
      }
      const inc = f / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      ps += inc * 0.5; if (ps >= 1) ps -= 1;
      gp += (22 + 8 * A) / SR;
      const src = (2 * ph - 1 - polyblep(ph, inc)) * 0.8 + (2 * ps - 1 - polyblep(ps, inc * 0.5)) * 0.7;
      f1.p(src); f2.p(src); f3.p(src); nz.p((r() * 2 - 1) * 0.4 + pk() * 2);
      const roll = 0.42 + 0.58 * Math.pow(0.5 + 0.5 * Math.sin(TAU * gp), 1.5);
      out[i] = hp.p(Math.tanh((f1.band * 1.4 + f2.band * 0.9 + f3.band * 0.25 + chest.p(src) * 0.8) * 2.4 * roll) * 0.7 + nz.band * 0.4 * roll) * a;
    }
    mix(bus, out, t0, vel * 0.34, clamp(pan + (side ? 0.35 : -0.35), -1, 1));
  }
}

/** the air torn along the great body as it passes: ctl(t) -> { g, speed (m/s past the lens), pan } */
export function bodyRush(bus, t0, t1, ctl, { seed = 71 } = {}) {
  const n = Math.floor((t1 - t0) * SR), pk = pink(rng(seed)), r = rng(seed + 1), br = brown(rng(seed + 2));
  const body = new SVF(), air = new SVF(), lp = new Biquad().lp(160, 0.8), fl = wander(rng(seed + 3), 9), fl2 = wander(rng(seed + 4), 2.6);
  let c = ctl(t0), g = 0, sp = 0, pan = 0, gl = 1, gr = 1;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / SR, F = fl(), F2 = fl2();
    if ((i & 127) === 0) {
      c = ctl(t);
      g += (c.g - g) * 0.09; sp += (c.speed - sp) * 0.08; pan += (c.pan - pan) * 0.09;
      [gl, gr] = equalPower(pan);
      body.set(150 + sp * 4 + 90 * F2, 1.1); air.set(900 + sp * 14 + 500 * F2, 1.3);
    }
    if (g < 0.003) continue;
    const w = r() * 2 - 1;
    body.p(pk() * 3); air.p(w);
    const s = (body.band * 1.3 + air.band * 0.3 * clamp(sp / 130, 0, 1.2) + lp.p(br()) * 0.8) * g * (1 + 0.3 * F);
    const k = Math.floor(t0 * SR) + i;
    if (k >= 0 && k < bus.n) { bus.L[k] += s * gl; bus.R[k] += s * gr; }
  }
}
