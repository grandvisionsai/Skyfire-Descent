// The director's cut's richer orchestra. Same signatures as instruments.mjs (which stays as it is for version 1),
// with players that behave like players: their own vibrato, drift and bow or breath attack, instrument bodies,
// drums with a stick, a shell and a room. Adds temple bronze bells and a low-brass "braam".
import { SR, TAU, mtof, clamp, smooth, rng, mix, mixStereo, polyblep, Biquad, SVF, wander } from './dsp.mjs';
export { pluck, tremolo, dizi, erhu, frameDrum, shaker, woodblock, gong, cymbal, bell } from './instruments.mjs';

// ------------------------------------------------------------------ bowed string section
/** o: attack, release, voices, width, pan, cutoff, vib, tremolo, swell, decay (spiccato if > 0) */
export function strings(bus, t0, dur, midi, vel, o = {}) {
  const { attack = 0.28, release = 0.4, voices = 6, width = 0.8, pan = 0, vib = 0.0042, decay = 0 } = o;
  const f = mtof(midi), cutoff = o.cutoff || Math.min(9500, 650 + f * 2.6 + vel * 2800);
  const total = dur + release, n = Math.floor(total * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(midi * 131 + Math.round(t0 * 719) + voices);
  const spiccato = decay > 0;
  for (let v = 0; v < voices; v++) {
    const det = Math.pow(2, ((voices > 1 ? v / (voices - 1) - 0.5 : 0) * 15 + (r() - 0.5) * 7) / 1200);
    let phase = r(), inc = f * det / SR;
    const vph = r() * TAU, vr = 4.8 + r() * 1.5, vd = vib * (0.65 + 0.8 * r()), vdel = 0.08 + 0.3 * r();
    const drift = wander(rng(v * 131 + midi * 7 + Math.round(t0 * 13)), 2.6);
    const p = clamp(pan + ((v % 2 ? 1 : -1) * (0.25 + 0.75 * r())) * width, -1, 1);
    const a = (p + 1) * Math.PI / 4, gl = Math.cos(a), gr = Math.sin(a);
    const onset = Math.floor(r() * (spiccato ? 0.006 : 0.024) * SR);
    let d = 0;
    for (let i = onset; i < n; i++) {
      if ((i & 31) === 0) {
        const t = (i - onset) / SR;
        for (let q = 0; q < 32; q++) d = drift();
        const scoop = spiccato ? 0 : -0.008 * Math.exp(-t / 0.045);
        inc = f * det * (1 + vd * smooth(vdel, vdel + 0.55, t) * Math.sin(TAU * vr * t + vph) + 0.0022 * d + scoop) / SR;
      }
      phase += inc; if (phase >= 1) phase -= 1;
      const s = 2 * phase - 1 - polyblep(phase, inc);
      L[i] += s * gl; R[i] += s * gr;
    }
  }
  // rosin: the bite of the bows as they catch, then a faint hiss that follows the stroke
  const nl = rng(midi * 17 + Math.round(t0 * 991)), nr = rng(midi * 29 + Math.round(t0 * 977));
  const bpf = clamp(f * 7, 1400, 5200);
  const bnL = new Biquad().bp(bpf, 0.9), bnR = new Biquad().bp(bpf * 1.13, 0.9);
  const bite = (spiccato ? 0.9 : 0.34 * clamp(0.1 / attack, 0.25, 1.4)) * Math.sqrt(voices);
  const hiss = 0.07 * Math.sqrt(voices);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const e = smooth(0, 0.006, t) * (bite * Math.exp(-t / (spiccato ? 0.018 : 0.06)) + hiss);
    L[i] += bnL.p(nl() * 2 - 1) * e; R[i] += bnR.p(nr() * 2 - 1) * e;
  }
  // the wooden body: air and wood resonances, a dip in the nasal band, the bridge hill, then the roll-off
  const body = () => [new Biquad().hp(Math.max(35, f * 0.6)), new Biquad().peak(285, 1.6, 3.2), new Biquad().peak(clamp(f * 2, 440, 900), 1.3, 2.2),
    new Biquad().peak(1250, 1.4, -2.6), new Biquad().peak(2500, 1.3, 2.8), new Biquad().peak(3900, 2.0, -1.5), new Biquad().lp(11000, 0.6)];
  const bL = body(), bR = body(), lpL = new SVF(), lpR = new SVF();
  const norm = vel * (0.31 + 0.05 * smooth(350, 850, f)) / Math.sqrt(voices);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let e;
    if (spiccato) e = smooth(0, attack, t) * (0.1 + 0.9 * Math.exp(-t / decay));
    else e = smooth(0, attack, t) * (1 + 0.12 * smooth(0, attack, t) * Math.exp(-Math.max(0, t - attack) / 0.16));
    if (t > dur) e *= Math.pow(1 - (t - dur) / release, 2);
    if (o.tremolo) e *= 1 - o.tremolo * (0.5 + 0.5 * Math.sin(TAU * 12.5 * t));
    let sw = 1;
    if (o.swell) { sw = 0.35 + 0.65 * Math.pow(clamp(t / dur, 0, 1), 1.5); e *= sw; }
    if ((i & 63) === 0) {                                          // louder bowing is brighter bowing
      const c = cutoff * (o.swell ? 0.5 + 0.5 * sw : spiccato ? 0.6 + 0.4 * Math.exp(-t / decay) : 0.8 + 0.2 * smooth(0, attack * 2, t));
      lpL.set(c, 0.62); lpR.set(c, 0.62);
    }
    let l = lpL.p(L[i]), rr = lpR.p(R[i]);
    for (let k = 0; k < bL.length; k++) { l = bL[k].p(l); rr = bR[k].p(rr); }
    const k = e * norm;
    L[i] = l * k; R[i] = rr * k;
  }
  mixStereo(bus, L, R, t0);
}

// ------------------------------------------------------------------ brass (french horns / trombones)
export function horn(bus, t0, dur, midi, vel, o = {}) {
  const { players = 3, pan = 0, attack = 0.07, release = 0.22, bright = 1, width = 0.35 } = o;
  const f = mtof(midi), K = Math.max(3, Math.min(34, Math.floor(10500 / f)));
  const n = Math.floor((dur + release) * SR);
  const r = rng(midi * 53 + Math.round(t0 * 887));
  const drive = 0.35 + 1.1 * vel * vel * bright;
  for (let p = 0; p < players; p++) {
    const out = new Float32Array(n), amps = new Float64Array(K + 1);
    const det = Math.pow(2, ((p - (players - 1) / 2) * 5 + (r() - 0.5) * 5) / 1200);
    let ph = r(), inc = f * det / SR, env = 0, envT = 0;
    const vph = r() * TAU, vr = 4.7 + r() * 0.9, vd = 0.0022 + 0.003 * r();
    const drift = wander(rng(p * 71 + midi * 3 + Math.round(t0 * 7)), 3);
    const br = rng(p * 613 + midi + Math.round(t0 * 431)), bn = new Biquad().bp(clamp(f * 5, 700, 3600), 1.1);
    let d = 0;
    for (let i = 0; i < n; i++) {
      if ((i & 63) === 0) {
        const t = i / SR;
        for (let q = 0; q < 64; q++) d = drift();
        const blat = smooth(0, attack * 1.8, t) * (1 - 0.3 * smooth(0.12, 0.9, t));
        let B = bright * (0.9 + (1.6 + 5.5 * vel * vel) * blat);
        if (o.swell) B *= 0.55 + 1.0 * clamp(t / dur, 0, 1);
        let sum = 0;
        for (let k = 1; k <= K; k++) { amps[k] = Math.pow(k, -0.7) * Math.exp(-(k - 1) / B); sum += amps[k] * amps[k]; }
        const nz = 1 / Math.sqrt(sum);
        for (let k = 1; k <= K; k++) amps[k] *= nz;
        envT = smooth(0, attack, t) * (t > dur ? Math.pow(Math.max(0, 1 - (t - dur) / release), 2) : 1);
        envT *= 1 + 0.16 * Math.exp(-Math.pow((t - attack) / 0.07, 2)) - 0.18 * smooth(0.1, 0.6, t);
        if (o.swell) envT *= 0.4 + 0.6 * Math.pow(clamp(t / dur, 0, 1), 1.4);
        inc = f * det * (1 + vd * smooth(0.3, 0.9, t) * Math.sin(TAU * vr * t + vph) + 0.0016 * d - 0.014 * Math.exp(-t / 0.032)) / SR;
      }
      env += (envT - env) * 0.02;                                  // no zipper steps in the envelope
      ph += inc; if (ph >= 1) ph -= 1;
      const th = TAU * ph, s1 = Math.sin(th), c2 = 2 * Math.cos(th);
      let prev = 0, cur = s1, sum = amps[1] * s1;
      for (let k = 2; k <= K; k++) { const nx = c2 * cur - prev; sum += amps[k] * nx; prev = cur; cur = nx; }
      const t = i / SR;
      // lips and breath: the edge of a loud note, a spit of air at the start
      const edge = Math.tanh(sum * drive + 0.12) - Math.tanh(0.12);
      const air = bn.p(br() * 2 - 1) * (0.55 * Math.exp(-t / 0.035) + 0.05) * smooth(0, 0.005, t);
      out[i] = (edge / Math.tanh(drive) + air) * env;
    }
    const pk = new Biquad().peak(470, 1.1, 4), pk2 = new Biquad().peak(1250, 1.2, 2), lp = new Biquad().lp(Math.min(8500, 1600 + vel * 5800), 0.6), hp = new Biquad().hp(Math.max(30, f * 0.55));
    for (let i = 0; i < n; i++) out[i] = hp.p(lp.p(pk2.p(pk.p(out[i]))));
    mix(bus, out, t0 + r() * 0.014, vel * 0.19 / Math.sqrt(players), clamp(pan + (players > 1 ? (p / (players - 1) - 0.5) * 2 * width : 0), -1, 1));
  }
}

// ------------------------------------------------------------------ choir
const VOWELS = {
  ah: [[760, 90, 1], [1160, 100, 0.55], [2850, 140, 0.22], [3700, 170, 0.14], [4900, 220, 0.05]],
  oh: [[480, 80, 1], [850, 90, 0.42], [2750, 130, 0.09], [3500, 160, 0.06]],
  oo: [[350, 70, 1], [640, 80, 0.3], [2600, 130, 0.06], [3300, 150, 0.03]],
};
export function choir(bus, t0, dur, midis, vel, o = {}) {
  const { vowel = 'ah', singers = 5, attack = 0.7, release = 1.1, pan = 0, width = 0.95 } = o;
  const n = Math.floor((dur + release) * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const form = VOWELS[vowel];
  const norm = vel * 0.4 / Math.sqrt(singers * midis.length);
  // basses and tenors have longer throats than altos and sopranos: each voice part gets its own formants
  const parts = [midis.filter(x => x < 57), midis.filter(x => x >= 57 && x < 67), midis.filter(x => x >= 67)];
  const SIZE = [0.88, 1.0, 1.1];
  parts.forEach((notes, part) => {
    if (!notes.length) return;
    const xL = new Float32Array(n), xR = new Float32Array(n);
    const r = rng(Math.round(t0 * 541) + notes[0] + part);
    for (const midi of notes) for (let v = 0; v < singers; v++) {
      const f = mtof(midi) * Math.pow(2, (r() - 0.5) * 18 / 1200);
      let phase = r(), inc = f / SR, tri = 0, g = 0;
      const vph = r() * TAU, vr = 4.7 + r() * 1.4, vd = 0.006 + 0.008 * r(), vdel = 0.15 + 0.35 * r();
      const p = clamp(pan + (r() * 2 - 1) * width, -1, 1);
      const a = (p + 1) * Math.PI / 4, gl = Math.cos(a), gr = Math.sin(a);
      const drift = wander(rng(v * 91 + midi), 3.2), onset = Math.floor(r() * Math.min(0.14, attack * 0.5) * SR);
      const level = 0.75 + 0.5 * r();
      let d = 0;
      for (let i = onset; i < n; i++) {
        if ((i & 31) === 0) {
          const t = (i - onset) / SR;
          for (let q = 0; q < 32; q++) d = drift();
          g = smooth(0, 0.08, t) * level;
          inc = f * (1 + vd * smooth(vdel, vdel + 0.7, t) * Math.sin(TAU * vr * t + vph) + 0.004 * d - 0.016 * Math.exp(-t / 0.08)) / SR;
        }
        phase += inc; if (phase >= 1) phase -= 1;
        const saw = 2 * phase - 1 - polyblep(phase, inc);
        tri = tri * 0.55 + saw * 0.45;                             // soften the glottal source
        const s = tri * g;
        xL[i] += s * gl; xR[i] += s * gr;
      }
    }
    const breath = rng(Math.round(t0 * 77) + 5 + part);
    for (let i = 0; i < n; i++) { xL[i] += (breath() - 0.5) * 0.45; xR[i] += (breath() - 0.5) * 0.45; }
    const k0 = SIZE[part];
    const fl = form.map(([f, bw]) => new Biquad().bp(f * k0, f / bw)), fr = form.map(([f, bw]) => new Biquad().bp(f * k0 * 1.015, f / bw));
    const mv = wander(rng(Math.round(t0 * 19) + part), 1.3);        // mouths are never quite still
    let m = 0;
    for (let i = 0; i < n; i++) {
      m = mv();
      if ((i & 255) === 0 && i) for (let k = 0; k < 2; k++) { const [f, bw] = form[k], ff = f * k0 * (1 + 0.045 * m * (k ? -1 : 1)); fl[k].bp(ff, f / bw); fr[k].bp(ff * 1.015, f / bw); }
      let l = 0, rr = 0;
      const a = xL[i], b = xR[i];
      for (let k = 0; k < form.length; k++) { l += fl[k].p(a) * form[k][2]; rr += fr[k].p(b) * form[k][2]; }
      L[i] += l * 3.2 + a * 0.015; R[i] += rr * 3.2 + b * 0.015;
    }
  });
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let e = smooth(0, attack, t) * (t > dur ? Math.pow(Math.max(0, 1 - (t - dur) / release), 2) : 1);
    if (o.swell) e *= 0.3 + 0.7 * Math.pow(clamp(t / dur, 0, 1), 1.5);
    L[i] *= e * norm; R[i] *= e * norm;
  }
  mixStereo(bus, L, R, t0);
}

// ------------------------------------------------------------------ taiko: skin, stick, shell and room
const TAIKO = { big: [49, 1.0], med: [74, 0.62], small: [118, 0.36], tim: [73.4, 1.3] };
export function taiko(bus, t0, vel, o = {}) {
  const { size = 'big', pan = 0 } = o;
  let [f0, dec] = TAIKO[size];
  if (o.midi) f0 = mtof(o.midi);
  const n = Math.floor(dec * 2.6 * SR), out = new Float32Array(n);
  const r = rng(Math.round(t0 * 1913) + size.length);
  const modes = [[1, 1, 1], [1.59, 0.5, 0.5], [2.14, 0.3, 0.33], [2.65, 0.18, 0.22], [3.5, 0.1, 0.14], [4.06, 0.07, 0.1]];
  const ph = modes.map(() => 0);
  const slap = new Biquad().bp(size === 'big' ? 1100 : size === 'med' ? 1900 : 2700, 0.8), body = new Biquad().lp(260, 0.8);
  const stick = new Biquad().bp(size === 'tim' ? 2200 : 4200, 0.9);
  const shell = size === 'big' ? [[212, 0.2, 0.07], [386, 0.12, 0.045]] : size === 'med' ? [[330, 0.2, 0.05], [590, 0.11, 0.03]] : size === 'small' ? [[520, 0.18, 0.03], [905, 0.1, 0.02]] : [];
  let air = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const drop = 1 + 0.55 * Math.exp(-t / 0.022) * vel;
    let s = 0;
    for (let m = 0; m < modes.length; m++) {
      ph[m] += f0 * modes[m][0] * drop / SR;
      s += Math.sin(TAU * ph[m]) * modes[m][1] * Math.exp(-t / (dec * 0.42 * modes[m][2]));
    }
    const w = r() * 2 - 1;
    s += slap.p(w) * Math.exp(-t / 0.018) * 2.4 * vel + body.p(w) * Math.exp(-t / (dec * 0.12)) * 2.0;
    s += stick.p(w) * Math.exp(-t / 0.0035) * 3.2 * vel * vel;
    for (const [sf, sa, sd] of shell) s += Math.sin(TAU * sf * t) * sa * Math.exp(-t / sd) * vel;
    if (size === 'big' || size === 'tim') { air += f0 * (0.72 + 1.3 * Math.exp(-t / 0.03)) / SR; s += Math.sin(TAU * air) * 0.5 * Math.exp(-t / (dec * 0.22)) * vel; }
    out[i] = Math.tanh(s * 1.2) * Math.min(1, t / 0.0012);
  }
  mix(bus, out, t0, vel * 0.48, pan);
  // the room it stands in
  for (const [dt, g, p] of [[0.013, 0.2, -0.75], [0.023, 0.16, 0.8], [0.039, 0.11, -0.4], [0.057, 0.08, 0.5]]) mix(bus, out, t0 + dt, vel * 0.48 * g, clamp(pan + p, -1, 1));
}

// ------------------------------------------------------------------ bronze bells of a temple (struck bian zhong)
export function bronze(bus, t0, midi, vel, o = {}) {
  const { pan = 0, T = 3.5, major = false } = o;
  const f = mtof(midi), n = Math.floor(T * 1.6 * SR), L = new Float32Array(n), R = new Float32Array(n);
  // the bell's third and tenth are tuned to the harmony it is struck in, minor or major
  const parts = [[0.5, 0.34, 1.35], [1, 1, 1], [major ? 1.26 : 1.189, 0.45, 0.75], [1.5, 0.32, 0.6], [2, 0.6, 0.55], [major ? 2.52 : 2.378, 0.28, 0.38], [3.0, 0.24, 0.3], [4.01, 0.18, 0.22], [major ? 5.04 : 4.756, 0.09, 0.14], [6.01, 0.07, 0.1]];
  const r = rng(midi * 313 + Math.round(t0 * 101));
  for (const [ratio, amp, d] of parts) {
    if (f * ratio > 15000) continue;
    for (const [beat, side] of [[-0.45 - r() * 0.5, 0], [0.45 + r() * 0.5, 1]]) {   // a beating pair, one to each side
      const w = TAU * (f * ratio + beat) / SR, k = Math.exp(-1 / (T * 0.42 * d * SR)), ph = r() * TAU;
      let e = amp;
      for (let i = 0; i < n; i++) { const s = Math.sin(w * i + ph) * e; L[i] += s * (side ? 0.45 : 1); R[i] += s * (side ? 1 : 0.45); e *= k; }
    }
  }
  const bp = new Biquad().bp(Math.min(6000, f * 7), 0.8);
  const a = (clamp(pan, -1, 1) + 1) * Math.PI / 4, gl = Math.cos(a) * Math.SQRT2, gr = Math.sin(a) * Math.SQRT2;
  for (let i = 0; i < n; i++) {
    const t = i / SR, strike = bp.p(r() * 2 - 1) * Math.exp(-t / 0.012) * 2.2;
    const env = Math.min(1, t / 0.002) * Math.min(1, (n - i) / (0.4 * SR));
    L[i] = (L[i] * 0.5 + strike) * env * gl; R[i] = (R[i] * 0.5 + strike) * env * gr;
  }
  mixStereo(bus, L, R, t0, vel * 0.13);
}

// ------------------------------------------------------------------ the low-brass wall
/** a section of trombones and tubas leaning into one note: opens like a throat, then growls */
export function braam(bus, t0, dur, midi, vel, o = {}) {
  const { release = 0.5, open = 2600, width = 0.85 } = o;
  const f = mtof(midi), n = Math.floor((dur + release) * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(midi * 71 + Math.round(t0 * 53));
  const voices = [[1, -10], [1, 9], [1, -3], [2, 5], [2, -7], [3, 3], [0.5, 0]];
  voices.forEach(([mult, cents], v) => {
    const ff = f * mult * Math.pow(2, (cents + (r() - 0.5) * 4) / 1200);
    let ph = r(), inc = ff / SR;
    const p = v === 6 ? 0 : (v % 2 ? 1 : -1) * width * (0.3 + 0.7 * r());
    const a = (p + 1) * Math.PI / 4, gl = Math.cos(a), gr = Math.sin(a), g = mult === 3 ? 0.45 : mult === 0.5 ? 0.9 : 1;
    for (let i = 0; i < n; i++) {
      if ((i & 63) === 0) inc = ff * (1 - 0.03 * Math.exp(-i / SR / 0.05)) / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      const s = (2 * ph - 1 - polyblep(ph, inc)) * g;
      L[i] += s * gl; R[i] += s * gr;
    }
  });
  const lpL = new SVF(), lpR = new SVF(), hpL = new Biquad().hp(Math.max(28, f * 0.45)), hpR = new Biquad().hp(Math.max(28, f * 0.45));
  const pkL = new Biquad().peak(430, 1.0, 4), pkR = new Biquad().peak(470, 1.0, 4);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 31) === 0) {
      const c = 180 + open * smooth(0, 0.09, t) * (0.42 + 0.58 * Math.exp(-t / (dur * 0.45)));
      lpL.set(c, 1.1); lpR.set(c, 1.1);
    }
    let e = smooth(0, 0.025, t) * (1 - 0.35 * smooth(0, dur, t));
    if (t > dur) e *= Math.pow(Math.max(0, 1 - (t - dur) / release), 2);
    const growl = 1 + 0.1 * Math.sin(TAU * 27 * t);
    L[i] = hpL.p(pkL.p(Math.tanh(lpL.p(L[i]) * 1.1 * growl))) * e; R[i] = hpR.p(pkR.p(Math.tanh(lpR.p(R[i]) * 1.1 * growl))) * e;
  }
  mixStereo(bus, L, R, t0, vel * 0.2);
}
