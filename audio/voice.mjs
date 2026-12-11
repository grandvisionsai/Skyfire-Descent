// The dragon's voice (round 3): synthesised throats with moving mouth formants, subharmonic chaos, a rolling
// larynx, breath, sub-bass and canyon echoes. One entry of src/vocals.js -> one sound.
import { SR, TAU, clamp, smooth, curve, rng, mix, mixStereo, polyblep, Biquad, SVF, pink, wander } from './dsp.mjs';

/** One throat. Keys are [u, value] with u in 0..1 of the sound. */
function throat(dur, o) {
  const n = Math.floor(dur * SR), out = new Float32Array(n);
  const r = rng(o.seed), pk = pink(rng(o.seed + 1));
  const j1 = wander(rng(o.seed + 2), 11), j2 = wander(rng(o.seed + 3), 47), ch = wander(rng(o.seed + 4), 3.2), am = wander(rng(o.seed + 5), 19);
  const f1 = new SVF(), f2 = new SVF(), f3 = new SVF(), n1 = new SVF(), n2 = new SVF();
  const chest = new Biquad().lp(o.chestHz ?? 250, 1.1), hp = new Biquad().hp(o.hp ?? 30);
  const mult = o.mult ?? 1, form = o.form ?? 1;
  let ph = r(), ps = r(), rp = r(), f = 60, a = 0;
  for (let i = 0; i < n; i++) {
    const J1 = j1(), J2 = j2(), CH = ch(), AM = am();
    if ((i & 31) === 0) {
      const u = i / n, t = i / SR;
      const vib = (o.vib ?? 0) * Math.sin(TAU * 5.1 * t) * smooth(0.18, 0.45, u);
      f = curve(o.f0, u) * mult * Math.pow(2, ((o.jit ?? 0.8) * (J1 + 0.7 * J2) + vib) / 12);
      a = curve(o.env, u);
      const a1 = curve(o.F1, u) * form, a2 = curve(o.F2, u) * form;
      f1.set(a1, o.q ?? 3.8); f2.set(a2, 4.8); f3.set(2650 * form, 4); n1.set(a1 * 1.5, 1.5); n2.set(a2 * 1.4, 1.9);
    }
    const inc = f / SR;
    ph += inc; if (ph >= 1) ph -= 1;
    ps += inc * 0.5; if (ps >= 1) ps -= 1;
    rp += (o.rollHz ?? 26) * (1 + 0.22 * AM) / SR; if (rp >= 1) rp -= 1;
    const saw = 2 * ph - 1 - polyblep(ph, inc), half = 2 * ps - 1 - polyblep(ps, inc * 0.5);
    const chaos = clamp(0.3 + CH * (o.chaos ?? 0.6), 0, 1);
    const src = saw * (1 - 0.4 * chaos * (ps < 0.5 ? 1 : 0)) + half * (o.sub ?? 0.6) * (0.35 + chaos);
    const roll = 1 - (o.roll ?? 0.4) * (0.5 - 0.5 * Math.cos(TAU * rp));
    f1.p(src); f2.p(src); f3.p(src);
    const noise = (r() * 2 - 1) * 0.4 + pk() * 2;
    n1.p(noise); n2.p(noise);
    const voiced = Math.tanh((f1.band * 1.5 + f2.band * 1.1 + f3.band * (o.edge ?? 0.45) + chest.p(src) * (o.chest ?? 0.8)) * (o.drive ?? 2.5) * roll) * 0.7;
    const breath = (n1.band * 0.9 + n2.band * 0.65) * (o.breath ?? 0.2) * roll;
    out[i] = hp.p(voiced + breath) * a;
  }
  return out;
}

/** A sine that falls, saturated so that small speakers still hear it. */
function subDrop(dur, f0, f1, env, drive = 2) {
  const n = Math.floor(dur * SR), out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    ph += (f1 + (f0 - f1) * Math.exp(-u * 3)) / SR;
    out[i] = Math.tanh(Math.sin(TAU * ph) * drive) * curve(env, u);
  }
  return out;
}

/** A burst of torn air at the front of a roar. */
function blast(dur, seed, { from = 7000, to = 500, decay = 0.14 } = {}) {
  const n = Math.floor(dur * SR), out = new Float32Array(n), pk = pink(rng(seed)), lp = new SVF(), am = wander(rng(seed + 1), 31);
  for (let i = 0; i < n; i++) {
    const u = i / n, A = am();
    if ((i & 63) === 0) lp.set(to + (from - to) * Math.exp(-u / decay), 0.8);
    out[i] = lp.p(pk() * 3) * (Math.exp(-u / decay) * 0.85 + 0.25 * (1 - u)) * smooth(0, 0.006, u) * (1 - smooth(0.85, 1, u)) * (1 + 0.45 * A);
  }
  return out;
}

const E_ROAR = [[0, 0], [0.025, 0.85], [0.1, 1], [0.34, 0.9], [0.5, 0.97], [0.72, 0.62], [1, 0]];

const KINDS = {
  roar: v => ({
    layers: [
      { gain: 1.0, pan: 0, f0: [[0, 66], [0.09, 132], [0.34, 108], [0.55, 118], [1, 50]], env: E_ROAR, F1: [[0, 300], [0.14, 820], [0.6, 660], [1, 250]], F2: [[0, 740], [0.14, 1480], [0.6, 1150], [1, 520]], roll: 0.55, rollHz: 27, drive: 3.4, sub: 0.9, chaos: 0.9, breath: 0.34, jit: 1.2 },
      { gain: 0.75, pan: -0.25, mult: 0.5, form: 0.8, f0: [[0, 66], [0.09, 132], [0.34, 108], [0.55, 118], [1, 50]], env: E_ROAR, F1: [[0, 280], [0.14, 700], [1, 240]], F2: [[0, 600], [0.14, 1100], [1, 480]], roll: 0.7, rollHz: 23, drive: 2.8, sub: 0.7, breath: 0.1 },
      { gain: 0.34, pan: -0.75, mult: 1.98, form: 1.3, f0: [[0, 70], [0.1, 135], [0.55, 116], [1, 52]], env: E_ROAR, F1: [[0, 420], [0.14, 900], [1, 330]], F2: [[0, 900], [0.14, 1600], [1, 700]], roll: 0.5, rollHz: 33, drive: 3.5, breath: 0.7, jit: 1.8 },
      { gain: 0.32, pan: 0.75, mult: 2.04, form: 1.4, f0: [[0, 70], [0.1, 135], [0.55, 116], [1, 52]], env: E_ROAR, F1: [[0, 440], [0.14, 960], [1, 340]], F2: [[0, 940], [0.14, 1700], [1, 720]], roll: 0.5, rollHz: 31, drive: 3.5, breath: 0.7, jit: 1.8 },
    ],
    extra: [[subDrop(v.dur, 78, 32, [[0, 0], [0.02, 1], [0.5, 0.7], [1, 0]]), 0.5, 0], [blast(v.dur, v.seed + 9), 0.55, 0]],
    echo: [[0.34, 0.24, -0.6, 2600], [0.67, 0.15, 0.65, 1700], [1.08, 0.08, -0.3, 1100]], level: 0.8,
  }),
  colossal: v => ({
    layers: [
      { gain: 1.0, pan: 0, f0: [[0, 58], [0.05, 140], [0.22, 112], [0.4, 124], [0.65, 98], [1, 38]], env: [[0, 0], [0.012, 0.95], [0.06, 1], [0.45, 0.94], [0.62, 0.8], [1, 0]], F1: [[0, 320], [0.08, 880], [0.4, 700], [0.55, 780], [1, 230]], F2: [[0, 800], [0.08, 1550], [0.4, 1180], [0.55, 1320], [1, 480]], roll: 0.55, rollHz: 26, drive: 3.8, sub: 1.0, chaos: 1, breath: 0.38, jit: 1.3 },
      { gain: 0.85, pan: -0.2, mult: 0.5, form: 0.78, f0: [[0, 58], [0.05, 140], [0.4, 124], [1, 38]], env: [[0, 0], [0.02, 1], [0.6, 0.85], [1, 0]], F1: [[0, 280], [0.1, 700], [1, 220]], F2: [[0, 600], [0.1, 1100], [1, 450]], roll: 0.75, rollHz: 21, drive: 3.0, sub: 0.8, breath: 0.1 },
      { gain: 0.46, pan: -0.8, mult: 1.99, form: 1.3, f0: [[0, 62], [0.05, 142], [0.4, 122], [1, 44]], env: E_ROAR, F1: [[0, 450], [0.1, 950], [1, 320]], F2: [[0, 900], [0.1, 1750], [1, 700]], roll: 0.5, rollHz: 34, drive: 4, breath: 0.8, jit: 1.9 },
      { gain: 0.44, pan: 0.8, mult: 2.03, form: 1.42, f0: [[0, 62], [0.05, 142], [0.4, 122], [1, 44]], env: E_ROAR, F1: [[0, 470], [0.1, 990], [1, 330]], F2: [[0, 950], [0.1, 1850], [1, 720]], roll: 0.5, rollHz: 31, drive: 4, breath: 0.8, jit: 1.9 },
      // the scream riding on top of the first second: what makes the hair stand up
      { gain: 0.3, pan: 0.15, form: 1.5, f0: [[0, 420], [0.04, 900], [0.18, 760], [0.4, 460], [1, 190]], env: [[0, 0], [0.015, 1], [0.25, 0.6], [0.55, 0.12], [1, 0]], F1: [[0, 900], [0.1, 1300], [1, 600]], F2: [[0, 1900], [0.1, 2400], [1, 1300]], roll: 0.4, rollHz: 43, drive: 4.5, sub: 0.5, breath: 0.5, chaos: 1, jit: 1.6, hp: 200 },
    ],
    extra: [
      [subDrop(v.dur, 92, 27, [[0, 0], [0.008, 1], [0.4, 0.85], [1, 0]], 2.4), 0.72, 0],
      [blast(v.dur, v.seed + 9, { from: 10000, decay: 0.12 }), 0.8, 0],
      [blast(v.dur, v.seed + 12, { from: 3000, to: 300, decay: 0.45 }), 0.4, -0.5],
      [blast(v.dur, v.seed + 15, { from: 3200, to: 320, decay: 0.45 }), 0.4, 0.5],
    ],
    echo: [[0.46, 0.34, -0.8, 2800], [0.93, 0.25, 0.85, 1900], [1.55, 0.16, -0.55, 1300], [2.3, 0.09, 0.4, 900]], level: 1.0,
  }),
  call: v => {
    const f0 = [[0, 88], [0.16, 164], [0.42, 198], [0.58, 152], [0.8, 132], [1, 84]], env = [[0, 0], [0.1, 0.72], [0.28, 1], [0.62, 0.82], [1, 0]];
    const F1 = [[0, 360], [0.3, 640], [0.7, 480], [1, 320]], F2 = [[0, 780], [0.3, 1080], [0.7, 900], [1, 660]];
    return {
      layers: [
        { gain: 1.0, pan: 0, f0, env, F1, F2, vib: 0.4, roll: 0.2, rollHz: 21, drive: 1.9, sub: 0.45, chaos: 0.35, breath: 0.12, jit: 0.45 },
        { gain: 0.5, pan: -0.45, mult: 0.5, form: 0.85, f0, env, F1, F2, roll: 0.45, rollHz: 19, drive: 2.2, sub: 0.6, breath: 0.08 },
        { gain: 0.26, pan: 0.55, mult: 1.5, form: 1.25, f0, env, F1, F2, vib: 0.55, roll: 0.1, drive: 1.4, sub: 0.15, breath: 0.2, jit: 0.4 },
        { gain: 0.12, pan: -0.55, mult: 3.0, form: 1.6, f0, env: [[0, 0], [0.3, 1], [0.6, 0.6], [1, 0]], F1, F2, vib: 0.7, roll: 0.05, drive: 1.1, sub: 0, breath: 0.1, jit: 0.25, hp: 250 },
      ],
      extra: [[subDrop(v.dur, 52, 38, [[0, 0], [0.2, 0.8], [0.7, 0.4], [1, 0]], 1.8), 0.22, 0]],
      echo: [[0.43, 0.36, -0.7, 2600], [0.88, 0.24, 0.7, 1800], [1.42, 0.15, -0.4, 1250], [2.05, 0.08, 0.3, 900]], level: 0.62,
    };
  },
  screech: v => ({
    layers: [
      { gain: 1.0, pan: -0.15, f0: [[0, 175], [0.1, 430], [0.3, 520], [0.6, 370], [1, 150]], env: [[0, 0], [0.04, 0.9], [0.2, 1], [0.65, 0.65], [1, 0]], F1: [[0, 560], [0.2, 1100], [1, 520]], F2: [[0, 1600], [0.2, 2300], [1, 1250]], roll: 0.45, rollHz: 39, drive: 3.8, sub: 0.6, chaos: 0.9, breath: 0.4, jit: 1.4, hp: 90 },
      { gain: 0.55, pan: 0.35, mult: 0.5, form: 0.85, f0: [[0, 175], [0.1, 430], [0.3, 520], [1, 150]], env: E_ROAR, F1: [[0, 400], [0.2, 800], [1, 380]], F2: [[0, 1100], [0.2, 1500], [1, 900]], roll: 0.55, rollHz: 29, drive: 3, sub: 0.7, breath: 0.2 },
    ],
    extra: [[blast(v.dur, v.seed + 9, { from: 8000, decay: 0.1 }), 0.28, 0]],
    echo: [[0.37, 0.3, 0.65, 3200], [0.74, 0.17, -0.65, 2100], [1.2, 0.08, 0.3, 1400]], level: 0.55,
  }),
  growl: v => ({
    layers: [
      { gain: 1.0, pan: -0.2, f0: [[0, 46], [0.3, 68], [0.7, 60], [1, 42]], env: [[0, 0], [0.14, 0.9], [0.4, 1], [0.8, 0.7], [1, 0]], F1: [[0, 250], [0.4, 540], [1, 260]], F2: [[0, 600], [0.4, 1150], [1, 620]], roll: 0.88, rollHz: 24, drive: 2.8, sub: 0.85, breath: 0.22 },
      { gain: 0.6, pan: 0.35, mult: 2.01, form: 1.2, f0: [[0, 46], [0.3, 68], [1, 42]], env: [[0, 0], [0.2, 1], [1, 0]], F1: [[0, 350], [0.4, 700], [1, 340]], F2: [[0, 900], [0.4, 1400], [1, 900]], roll: 0.9, rollHz: 25.5, drive: 3, sub: 0.4, breath: 0.45 },
    ],
    extra: [], echo: [[0.3, 0.16, 0.5, 1800]], level: 0.55,
  }),
  snarl: v => ({
    layers: [
      { gain: 1.0, pan: -0.1, f0: [[0, 85], [0.14, 156], [1, 68]], env: [[0, 0], [0.05, 1], [0.35, 0.7], [0.55, 0.85], [1, 0]], F1: [[0, 480], [0.2, 760], [1, 380]], F2: [[0, 1450], [0.2, 1300], [1, 900]], roll: 0.72, rollHz: 35, drive: 4.6, sub: 0.7, breath: 0.95, chaos: 1, jit: 1.6 },
    ],
    extra: [], echo: [[0.26, 0.17, -0.55, 2400]], level: 0.5,
  }),
  chuff: v => ({
    layers: [
      { gain: 1.0, pan: 0, f0: [[0, 84], [0.3, 56], [0.5, 76], [1, 46]], env: [[0, 0], [0.05, 1], [0.24, 0.14], [0.42, 0.85], [0.68, 0.1], [1, 0]], F1: [[0, 520], [1, 300]], F2: [[0, 1200], [1, 760]], roll: 0.5, rollHz: 31, drive: 2.2, sub: 0.7, breath: 1.5 },
    ],
    extra: [], echo: [[0.22, 0.14, 0.45, 2200]], level: 0.5,
  }),
  purr: v => {
    const f0 = [[0, 36], [0.45, 43], [0.68, 36], [0.86, 60], [1, 52]], env = [[0, 0], [0.18, 0.85], [0.55, 1], [0.7, 0.35], [0.84, 0.8], [1, 0]];   // ... "hm?"
    return {
      layers: [
        { gain: 1.0, pan: -0.15, f0, env, F1: [[0, 240], [0.8, 300], [1, 480]], F2: [[0, 600], [0.8, 720], [1, 1000]], roll: 0.92, rollHz: 25, drive: 2.0, sub: 0.7, breath: 0.18, jit: 0.4 },
        { gain: 0.4, pan: 0.3, mult: 2.0, form: 1.25, f0, env, F1: [[0, 340], [1, 560]], F2: [[0, 900], [1, 1300]], roll: 0.9, rollHz: 25, drive: 1.8, sub: 0.3, breath: 0.3, jit: 0.4 },
      ],
      extra: [], echo: [], level: 0.36,
    };
  },
  rumble: v => ({
    layers: [
      { gain: 1.0, pan: 0, f0: [[0, 29], [0.5, 39], [1, 27]], env: [[0, 0], [0.3, 0.9], [0.55, 1], [1, 0]], F1: [[0, 170], [0.5, 320], [1, 180]], F2: [[0, 400], [0.5, 560], [1, 420]], roll: 0.55, rollHz: 11, drive: 3.0, sub: 0.7, breath: 0.1, jit: 0.5, hp: 26 },
    ],
    extra: [[subDrop(v.dur, 46, 36, [[0, 0], [0.35, 1], [0.65, 0.7], [1, 0]], 1.6), 0.55, 0]],
    echo: [], level: 0.46,
  }),
  slow: v => ({
    layers: [
      { gain: 1.0, pan: -0.2, f0: [[0, 34], [0.4, 47], [1, 25]], env: [[0, 0], [0.2, 0.9], [0.55, 1], [1, 0]], F1: [[0, 220], [0.45, 440], [1, 200]], F2: [[0, 540], [0.45, 920], [1, 480]], roll: 0.8, rollHz: 9, drive: 2.6, sub: 0.9, breath: 0.28, jit: 0.5, hp: 26 },
      { gain: 0.5, pan: 0.35, mult: 1.5, form: 1.15, f0: [[0, 34], [0.4, 47], [1, 25]], env: [[0, 0], [0.35, 1], [1, 0]], F1: [[0, 300], [0.45, 560], [1, 280]], F2: [[0, 800], [0.45, 1200], [1, 700]], roll: 0.7, rollHz: 7.5, drive: 2.2, sub: 0.5, breath: 0.4, jit: 0.4 },
    ],
    extra: [], echo: [[0.55, 0.3, 0.7, 1500], [1.1, 0.18, -0.7, 1000]], level: 0.5,
  }),
};

/** Render one vocal entry into the stereo bus. pan -0.65..0.65 and near (gain) come from the picture. */
export function vocalise(bus, entry, { pan = 0, near = 1, seed = 1 } = {}) {
  const v = { ...entry, seed };
  const spec = KINDS[v.kind](v);
  const parts = spec.layers.map((o, i) => [throat(v.dur, { ...o, seed: seed + i * 13 }), o.gain, o.pan, i * 0.006]).concat(spec.extra.map(([data, gain, p]) => [data, gain, p, 0]));
  // set the loudness from the whole sound, so that every kind sits where it is meant to whatever its synthesis does
  const L = new Float32Array(Math.floor(v.dur * SR) + 400), R = new Float32Array(L.length);
  for (const [data, gain, p, delay] of parts) {
    const a = (clamp(p + pan, -1, 1) + 1) * Math.PI / 4, gl = Math.cos(a) * gain, gr = Math.sin(a) * gain, off = Math.round(delay * SR);
    for (let i = 0; i < data.length && i + off < L.length; i++) { L[i + off] += data[i] * gl; R[i + off] += data[i] * gr; }
  }
  let peak = 1e-6;
  for (let i = 0; i < L.length; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const k = spec.level * (v.vol ?? 1) * near / peak;
  const mono = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) { L[i] *= k; R[i] *= k; mono[i] = (L[i] + R[i]) * 0.5; }
  mixStereo(bus, L, R, v.t, 1);
  // the sound comes back off the cliffs
  for (const [delay, gain, p, cut] of spec.echo) {
    const lp = new Biquad().lp(cut, 0.7), e = new Float32Array(mono.length);
    for (let i = 0; i < mono.length; i++) e[i] = lp.p(mono[i]);
    mix(bus, e, v.t + delay, gain * 1.4, p);
  }
}
