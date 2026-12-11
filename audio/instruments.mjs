// Synthesized orchestra: guzheng / pipa (extended Karplus-Strong), dizi, erhu, string section, horns,
// choir (formant synthesis), taiko and friends, gongs, cymbals, bells. Every voice writes into a stereo bus.
import { SR, TAU, mtof, clamp, smooth, rng, mix, mixStereo, polyblep, Biquad, SVF, pink, wander } from './dsp.mjs';

// ------------------------------------------------------------------ plucked strings
/** Extended Karplus-Strong. o: pan, t60, bright, pick, slide (semitones, decays to 0), slideT, vib, dur */
export function pluck(bus, t0, midi, vel, o = {}) {
  const { pan = 0, t60 = 2.4, bright = 0.55, pick = 0.17, slide = 0, slideT = 0.07, vib = 0.006, dur = t60, S = 0.22, stiff = 0.12, click = 0.1 } = o;
  const f = mtof(midi), len = Math.floor(Math.min(dur, t60 * 1.15) * SR);
  const M = 8192, mask = M - 1, dl = new Float32Array(M), out = new Float32Array(len);
  const r = rng(midi * 977 + Math.round(t0 * 997));
  const P = SR / f, eLen = Math.floor(P) + 1, pd = Math.max(1, Math.round(P * pick));
  const exc = new Float32Array(eLen + pd + 2);
  const a = 1 - clamp(bright * 0.8 + vel * 0.2, 0.08, 0.97);
  let lp = 0, dc = 0;
  const raw = new Float32Array(eLen);
  for (let i = 0; i < eLen; i++) { lp = lp * a + (r() * 2 - 1) * (1 - a); raw[i] = lp; dc += lp; }
  dc /= eLen;
  let pk = 1e-6; for (let i = 0; i < eLen; i++) { raw[i] -= dc; pk = Math.max(pk, Math.abs(raw[i])); }
  for (let i = 0; i < eLen; i++) { exc[i] += raw[i] / pk; exc[i + pd] -= raw[i] / pk; }
  const g = Math.pow(10, -3 / (f * t60));
  const apDelay = (1 - stiff) / (1 + stiff);
  let wp = M, z1 = 0, apx = 0, apy = 0, fm = f, x1 = 0, y1 = 0;
  const att = Math.round(0.0015 * SR);
  for (let n = 0; n < len; n++) {
    if ((n & 15) === 0) {
      const t = n / SR;
      fm = f;
      if (slide) fm *= Math.pow(2, slide * Math.exp(-t / slideT) / 12);
      if (vib && t > 0.18) fm *= 1 + vib * smooth(0.18, 0.5, t) * Math.sin(TAU * 5.2 * t);
    }
    const D = SR / fm - S - apDelay;
    const rp = wp - D, i0 = Math.floor(rp), fr = rp - i0;
    const x = dl[i0 & mask] * (1 - fr) + dl[(i0 + 1) & mask] * fr;
    const y = (1 - S) * x + S * z1; z1 = x;
    const ya = stiff * y + apx - stiff * apy; apx = y; apy = ya;
    const v = (n < exc.length ? exc[n] : 0) + g * ya;
    dl[wp & mask] = v; wp++;
    const hp = v - x1 + 0.995 * y1; x1 = v; y1 = hp;
    let s = hp;
    if (n < att) s *= n / att;
    if (n < 300) s += (r() * 2 - 1) * click * (1 - n / 300);
    out[n] = s;
  }
  const fade = Math.min(len, Math.round(0.06 * SR));
  for (let i = 0; i < fade; i++) out[len - 1 - i] *= i / fade;
  mix(bus, out, t0, vel * 0.5, pan);
}

/** pipa "lunzhi" tremolo: rapid re-plucks with a swelling envelope */
export function tremolo(bus, t0, dur, midi, vel, o = {}) {
  const rate = o.rate || 15, n = Math.floor(dur * rate), r = rng(Math.round(t0 * 311) + midi);
  for (let i = 0; i < n; i++) {
    const k = i / Math.max(1, n - 1);
    const sw = o.crescendo ? 0.45 + 0.55 * k : 0.75 + 0.25 * Math.sin(Math.PI * k);
    pluck(bus, t0 + i / rate + (r() - 0.5) * 0.006, midi, vel * sw * (0.85 + r() * 0.3), { ...o, t60: 0.5, dur: 0.22, vib: 0, bright: 0.7, pick: 0.1 });
  }
}

// ------------------------------------------------------------------ bowed string section
/** o: attack, release, voices, width, pan, cutoff, vib, tremolo, decay (spiccato if > 0) */
export function strings(bus, t0, dur, midi, vel, o = {}) {
  const { attack = 0.28, release = 0.4, voices = 6, width = 0.8, pan = 0, vib = 0.0042, decay = 0 } = o;
  const f = mtof(midi), cutoff = o.cutoff || Math.min(9500, 650 + f * 2.6 + vel * 2800);
  const total = dur + release, n = Math.floor(total * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(midi * 131 + Math.round(t0 * 719) + voices);
  for (let v = 0; v < voices; v++) {
    const det = Math.pow(2, ((voices > 1 ? v / (voices - 1) - 0.5 : 0) * 16 + (r() - 0.5) * 6) / 1200);
    let phase = r(), inc = f * det / SR;
    const vph = r() * TAU, vr = 4.6 + r() * 1.5;
    const p = clamp(pan + ((v % 2 ? 1 : -1) * (0.25 + 0.75 * r())) * width, -1, 1);
    const a = (p + 1) * Math.PI / 4, gl = Math.cos(a), gr = Math.sin(a);
    const onset = Math.floor(r() * 0.012 * SR);
    for (let i = onset; i < n; i++) {
      if ((i & 31) === 0) { const t = i / SR; inc = f * det * (1 + vib * smooth(0.12, 0.7, t) * Math.sin(TAU * vr * t + vph)) / SR; }
      phase += inc; if (phase >= 1) phase -= 1;
      const s = 2 * phase - 1 - polyblep(phase, inc);
      L[i] += s * gl; R[i] += s * gr;
    }
  }
  const lpL = new Biquad().lp(cutoff, 0.6), lpR = new Biquad().lp(cutoff, 0.6);
  const hpL = new Biquad().hp(Math.max(35, f * 0.6)), hpR = new Biquad().hp(Math.max(35, f * 0.6));
  const bdL = new Biquad().peak(Math.max(220, Math.min(900, f * 2)), 1.2, 3), bdR = new Biquad().peak(Math.max(260, Math.min(1100, f * 2.3)), 1.2, 3);
  const norm = vel * 0.34 / Math.sqrt(voices);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let e;
    if (decay > 0) e = smooth(0, attack, t) * (0.12 + 0.88 * Math.exp(-t / decay));
    else e = smooth(0, attack, t);
    if (t > dur) e *= Math.pow(1 - (t - dur) / release, 2);
    if (o.tremolo) e *= 1 - o.tremolo * (0.5 + 0.5 * Math.sin(TAU * 12.5 * t));
    if (o.swell) e *= 0.35 + 0.65 * Math.pow(clamp(t / dur, 0, 1), 1.5);
    const k = e * norm;
    L[i] = bdL.p(hpL.p(lpL.p(L[i]))) * k; R[i] = bdR.p(hpR.p(lpR.p(R[i]))) * k;
  }
  mixStereo(bus, L, R, t0);
}

// ------------------------------------------------------------------ brass (french horns / trombones)
export function horn(bus, t0, dur, midi, vel, o = {}) {
  const { players = 3, pan = 0, attack = 0.07, release = 0.22, bright = 1, width = 0.35 } = o;
  const f = mtof(midi), K = Math.max(3, Math.min(30, Math.floor(9500 / f)));
  const n = Math.floor((dur + release) * SR);
  const r = rng(midi * 53 + Math.round(t0 * 887));
  for (let p = 0; p < players; p++) {
    const out = new Float32Array(n), amps = new Float64Array(K + 1);
    const det = Math.pow(2, ((p - (players - 1) / 2) * 5 + (r() - 0.5) * 4) / 1200);
    let ph = r(), inc = f * det / SR, env = 0;
    const vph = r() * TAU;
    for (let i = 0; i < n; i++) {
      if ((i & 63) === 0) {
        const t = i / SR;
        const blat = smooth(0, attack * 1.8, t) * (1 - 0.3 * smooth(0.12, 0.9, t));
        let B = bright * (0.9 + (1.6 + 5.5 * vel * vel) * blat);
        if (o.swell) B *= 0.6 + 0.9 * clamp(t / dur, 0, 1);
        let sum = 0;
        for (let k = 1; k <= K; k++) { amps[k] = Math.pow(k, -0.7) * Math.exp(-(k - 1) / B); sum += amps[k] * amps[k]; }
        const nz = 1 / Math.sqrt(sum);
        for (let k = 1; k <= K; k++) amps[k] *= nz;
        env = smooth(0, attack, t) * (t > dur ? Math.pow(Math.max(0, 1 - (t - dur) / release), 2) : 1);
        env *= 1 - 0.18 * smooth(0.1, 0.6, t);
        if (o.swell) env *= 0.4 + 0.6 * Math.pow(clamp(t / dur, 0, 1), 1.4);
        inc = f * det * (1 + 0.003 * smooth(0.35, 0.9, t) * Math.sin(TAU * 5 * t + vph) - 0.012 * Math.exp(-t / 0.035)) / SR;
      }
      ph += inc; if (ph >= 1) ph -= 1;
      const th = TAU * ph, s1 = Math.sin(th), c2 = 2 * Math.cos(th);
      let prev = 0, cur = s1, sum = amps[1] * s1;
      for (let k = 2; k <= K; k++) { const nx = c2 * cur - prev; sum += amps[k] * nx; prev = cur; cur = nx; }
      out[i] = sum * env;
    }
    const pk = new Biquad().peak(480, 1.1, 4), lp = new Biquad().lp(Math.min(8000, 1500 + vel * 5500), 0.6);
    for (let i = 0; i < n; i++) out[i] = lp.p(pk.p(out[i]));
    mix(bus, out, t0 + r() * 0.012, vel * 0.2 / Math.sqrt(players), clamp(pan + (players > 1 ? (p / (players - 1) - 0.5) * 2 * width : 0), -1, 1));
  }
}

// ------------------------------------------------------------------ choir
const VOWELS = {
  ah: [[760, 90, 1], [1160, 100, 0.55], [2850, 140, 0.2], [3700, 170, 0.12], [4900, 220, 0.04]],
  oh: [[480, 80, 1], [850, 90, 0.4], [2750, 130, 0.08], [3500, 160, 0.05]],
  oo: [[350, 70, 1], [640, 80, 0.28], [2600, 130, 0.05], [3300, 150, 0.025]],
};
export function choir(bus, t0, dur, midis, vel, o = {}) {
  const { vowel = 'ah', singers = 5, attack = 0.7, release = 1.1, pan = 0, width = 0.95 } = o;
  const n = Math.floor((dur + release) * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(Math.round(t0 * 541) + midis[0]);
  for (const midi of midis) for (let v = 0; v < singers; v++) {
    const f = mtof(midi) * Math.pow(2, (r() - 0.5) * 20 / 1200);
    let phase = r(), inc = f / SR, tri = 0;
    const vph = r() * TAU, vr = 4.9 + r() * 1.2, p = clamp(pan + (r() * 2 - 1) * width, -1, 1);
    const a = (p + 1) * Math.PI / 4, gl = Math.cos(a), gr = Math.sin(a);
    const drift = wander(rng(v * 91 + midi), 3);
    let dv = 0;
    for (let i = 0; i < n; i++) {
      const d = drift();
      if ((i & 31) === 0) { const t = i / SR; dv = d; inc = f * (1 + 0.008 * smooth(0.2, 0.9, t) * Math.sin(TAU * vr * t + vph) + 0.003 * dv) / SR; }
      phase += inc; if (phase >= 1) phase -= 1;
      const saw = 2 * phase - 1 - polyblep(phase, inc);
      tri = tri * 0.55 + saw * 0.45;                   // soften the glottal source
      L[i] += tri * gl; R[i] += tri * gr;
    }
  }
  const breath = rng(Math.round(t0 * 77) + 5);
  for (let i = 0; i < n; i++) { L[i] += (breath() - 0.5) * 0.35; R[i] += (breath() - 0.5) * 0.35; }
  const form = VOWELS[vowel];
  const fl = form.map(([f, bw]) => new Biquad().bp(f, f / bw)), fr = form.map(([f, bw]) => new Biquad().bp(f * 1.015, f / bw));
  const norm = vel * 0.55 / Math.sqrt(singers * midis.length);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let e = smooth(0, attack, t) * (t > dur ? Math.pow(Math.max(0, 1 - (t - dur) / release), 2) : 1);
    if (o.swell) e *= 0.3 + 0.7 * Math.pow(clamp(t / dur, 0, 1), 1.5);
    let l = 0, rr = 0;
    const xl = L[i], xr = R[i];
    for (let k = 0; k < form.length; k++) { l += fl[k].p(xl) * form[k][2]; rr += fr[k].p(xr) * form[k][2]; }
    L[i] = (l * 3.2 + xl * 0.015) * e * norm; R[i] = (rr * 3.2 + xr * 0.015) * e * norm;
  }
  mixStereo(bus, L, R, t0);
}

// ------------------------------------------------------------------ monophonic leads with portamento
/** notes: [{t, d, m, v}] in seconds, sorted. Returns control signals sampled per sample. */
function phraseSignals(notes, { glide, attack, release, vib, vibDelay, vibRate }) {
  const start = notes[0].t, end = Math.max(...notes.map(x => x.t + x.d)) + release * 3;
  const n = Math.ceil((end - start) * SR);
  const freq = new Float32Array(n), amp = new Float32Array(n);
  let k = 0, pitch = notes[0].m - 0.4, vph = 0, env = 0;
  const gk = 1 - Math.exp(-1 / (glide * SR));
  const up = 1 - Math.exp(-1 / (attack * SR)), down = 1 - Math.exp(-1 / (release * SR));
  for (let i = 0; i < n; i++) {
    const t = start + i / SR;
    while (k < notes.length - 1 && t >= notes[k + 1].t) k++;
    const N = notes[k], since = t - N.t, on = since >= 0 && since < N.d;
    pitch += (N.m - pitch) * gk;
    const depth = vib * smooth(vibDelay, vibDelay + 0.3, since) * (N.d > 0.3 ? 1 : 0.2);
    vph += TAU * vibRate * (1 + 0.06 * Math.sin(t * 2.3)) / SR;
    let target = 0;
    if (on) {
      target = N.v * (1 - 0.35 * Math.exp(-since / 0.025));
      target *= 0.86 + 0.14 * Math.sin(Math.PI * clamp(since / N.d, 0, 1));   // gentle messa di voce
    }
    env += (target - env) * (target > env ? up : down);
    freq[i] = mtof(pitch + depth * Math.sin(vph));
    amp[i] = env;
  }
  return { start, n, freq, amp };
}

/** bamboo flute with its buzzing membrane */
export function dizi(bus, notes, o = {}) {
  const { pan = -0.15, gain = 1 } = o;
  const s = phraseSignals(notes, { glide: 0.012, attack: 0.025, release: 0.06, vib: 0.22, vibDelay: 0.16, vibRate: 5.6 });
  const out = new Float32Array(s.n);
  const r = rng(Math.round(notes[0].t * 1000) + 3);
  const br = new SVF(), hp = new Biquad().hp(1700), air = new Biquad().hp(5000);
  const amps = [1, 0.52, 0.42, 0.2, 0.17, 0.09, 0.07, 0.03];
  const bias = Math.tanh(0.45);
  let ph = 0;
  for (let i = 0; i < s.n; i++) {
    const f = s.freq[i], a = s.amp[i];
    ph += f / SR; if (ph >= 1) ph -= 1;
    const th = TAU * ph, s1 = Math.sin(th), c2 = 2 * Math.cos(th);
    let prev = 0, cur = s1, tone = amps[0] * s1;
    for (let k = 1; k < amps.length; k++) { const nx = c2 * cur - prev; prev = cur; cur = nx; if (f * (k + 1) < 14000) tone += amps[k] * nx; }
    tone *= 0.55;
    const buzz = hp.p(Math.tanh((tone * (1.2 + 2.2 * a) + 0.45) * 1.6) - bias);
    if ((i & 31) === 0) br.set(Math.min(11000, f * 3.02), 3);
    const w = r() * 2 - 1;
    br.p(w);
    out[i] = (tone + buzz * 0.3 + br.band * 0.16 + air.p(w) * 0.018) * a;
  }
  mix(bus, out, s.start, 0.3 * gain, pan);
}

/** two-string fiddle: nasal, vocal, sliding */
export function erhu(bus, notes, o = {}) {
  const { pan = 0.12, gain = 1, octaveUp = false } = o;
  const s = phraseSignals(notes, { glide: 0.045, attack: 0.07, release: 0.09, vib: 0.3, vibDelay: 0.2, vibRate: 5.9 });
  for (const [det, p, g] of [[1, pan, 1], ...(octaveUp ? [[2.003, -pan, 0.4]] : [])]) {
    const out = new Float32Array(s.n);
    const r = rng(Math.round(notes[0].t * 1000) + 11);
    const f1 = new Biquad().peak(520, 2.2, 7), f2 = new Biquad().peak(1120, 3.5, 11), f3 = new Biquad().peak(2650, 3, 6);
    const lp = new Biquad().lp(5200, 0.7), hp = new Biquad().hp(230), bow = new Biquad().bp(3200, 0.8);
    let ph = 0, ph2 = 0.33;
    const flutter = wander(rng(41), 14);
    for (let i = 0; i < s.n; i++) {
      const a = s.amp[i], f = s.freq[i] * det * (1 + 0.0022 * flutter());
      const inc = f / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      ph2 += inc * 1.0031; if (ph2 >= 1) ph2 -= 1;
      const saw = 2 * ph - 1 - polyblep(ph, inc), saw2 = 2 * ph2 - 1 - polyblep(ph2, inc);
      const src = saw * 0.75 + saw2 * 0.25 + bow.p(r() * 2 - 1) * 0.12;
      out[i] = hp.p(lp.p(f3.p(f2.p(f1.p(src))))) * a * (0.9 + 0.1 * a);
    }
    mix(bus, out, s.start, 0.14 * gain * g, p);
  }
}

// ------------------------------------------------------------------ percussion
const TAIKO = { big: [49, 1.0], med: [74, 0.62], small: [118, 0.36], tim: [73.4, 1.3] };
export function taiko(bus, t0, vel, o = {}) {
  const { size = 'big', pan = 0 } = o;
  let [f0, dec] = TAIKO[size];
  if (o.midi) f0 = mtof(o.midi);
  const n = Math.floor(dec * 2.6 * SR), out = new Float32Array(n);
  const r = rng(Math.round(t0 * 1913) + size.length);
  const modes = [[1, 1, 1], [1.59, 0.5, 0.5], [2.14, 0.3, 0.33], [2.65, 0.18, 0.22], [3.5, 0.1, 0.14]];
  const ph = modes.map(() => 0);
  const slap = new Biquad().bp(size === 'big' ? 1100 : size === 'med' ? 1900 : 2700, 0.8), body = new Biquad().lp(260, 0.8);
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
    out[i] = Math.tanh(s * 1.25) * Math.min(1, t / 0.0015);
  }
  mix(bus, out, t0, vel * 0.5, pan);
}

export function frameDrum(bus, t0, vel, o = {}) {
  const { pan = 0.25, f = 420 } = o;
  const n = Math.floor(0.22 * SR), out = new Float32Array(n), r = rng(Math.round(t0 * 4001) + 7);
  const bp = new Biquad().bp(f * 4.6, 0.9);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR; ph += f * (1 + 0.4 * Math.exp(-t / 0.01)) / SR;
    out[i] = Math.sin(TAU * ph) * Math.exp(-t / 0.035) * 0.5 + bp.p(r() * 2 - 1) * Math.exp(-t / 0.03) * 1.4;
  }
  mix(bus, out, t0, vel * 0.35, pan);
}
export function shaker(bus, t0, vel, o = {}) {
  const { pan = -0.35 } = o;
  const n = Math.floor(0.12 * SR), out = new Float32Array(n), r = rng(Math.round(t0 * 5003) + 13);
  const bp = new Biquad().bp(7200, 1.4);
  for (let i = 0; i < n; i++) { const t = i / SR; out[i] = bp.p(r() * 2 - 1) * smooth(0, 0.012, t) * Math.exp(-t / 0.028); }
  mix(bus, out, t0, vel * 0.5, pan);
}
export function woodblock(bus, t0, vel, o = {}) {
  const { pan = 0.4, f = 920 } = o;
  const n = Math.floor(0.14 * SR), out = new Float32Array(n), r = rng(Math.round(t0 * 6007));
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    out[i] = (Math.sin(TAU * f * t) * Math.exp(-t / 0.022) + 0.5 * Math.sin(TAU * f * 1.47 * t) * Math.exp(-t / 0.012) + (r() * 2 - 1) * Math.exp(-t / 0.002) * 0.4) * Math.min(1, t / 0.0008);
  }
  mix(bus, out, t0, vel * 0.28, pan);
}

// ------------------------------------------------------------------ gongs, cymbals, bells
/** inharmonic metal: tam-tam (bloom) or opera gong (glide up) */
export function gong(bus, t0, f0, vel, o = {}) {
  const { pan = 0, T = 5, bloom = 0.5, partials = 38, glide = 0, spread = 0.7, dur = T * 1.3 } = o;
  const n = Math.floor(dur * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(Math.round(f0 * 100) + Math.round(t0 * 10));
  for (let p = 0; p < partials; p++) {
    const ratio = p === 0 ? 1 : p === 1 ? 1.013 : p === 2 ? 1.48 : 1 + Math.pow(r(), 1.15) * 11;
    const amp = (p < 3 ? 1 : 0.35 + r() * 0.85) / Math.pow(ratio, 0.75);
    const dec = T * 0.5 / Math.pow(ratio, 0.4) * (0.7 + 0.6 * r());
    const ta = 0.004 + bloom * r() * clamp((ratio - 1) / 3, 0, 1);
    const pp = clamp(pan + (r() * 2 - 1) * spread, -1, 1), a = (pp + 1) * Math.PI / 4, gl = Math.cos(a) * amp, gr = Math.sin(a) * amp;
    let c = Math.cos(r() * TAU), s = Math.sin(r() * TAU), cw = 1, sw = 0, rise = 1, fall = 1;
    const kr = Math.exp(-1 / (ta * SR)), kf = Math.exp(-1 / (dec * SR));
    for (let i = 0; i < n; i++) {
      if ((i & 127) === 0) {
        const t = i / SR, bend = glide ? Math.pow(2, glide * (1 - Math.exp(-t / 0.22)) / 12) : 1 - 0.006 * (1 - Math.exp(-t / 1.5));
        const w = TAU * Math.min(15000, f0 * ratio * bend) / SR; cw = Math.cos(w); sw = Math.sin(w);
        const m = 1.5 - 0.5 * (c * c + s * s); c *= m; s *= m;
      }
      const nc = c * cw - s * sw; s = c * sw + s * cw; c = nc;
      rise *= kr; fall *= kf;
      const v = s * (1 - rise) * fall;
      L[i] += v * gl; R[i] += v * gr;
    }
  }
  const hit = rng(Math.round(t0 * 17) + 2), lp = new Biquad().lp(f0 * 14, 0.7);
  for (let i = 0; i < n; i++) {
    const t = i / SR, strike = lp.p(hit() * 2 - 1) * Math.exp(-t / 0.03) * 2.5;
    const fo = Math.min(1, (dur - t) / (dur * 0.25));
    L[i] = (L[i] * 0.17 + strike * 0.2) * vel * fo; R[i] = (R[i] * 0.17 + strike * 0.2) * vel * fo;
  }
  mixStereo(bus, L, R, t0);
}

/** type 'swell' rises for `len` seconds then chokes quickly; 'crash' rings out */
export function cymbal(bus, t0, vel, o = {}) {
  const { type = 'crash', len = 1.6, decay = 1.5 } = o;
  const n = Math.floor((type === 'swell' ? len + 0.25 : decay * 2.6) * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (const [buf, seed] of [[L, 1], [R, 2]]) {
    const r = rng(Math.round(t0 * 211) + seed);
    const hp = new Biquad().hp(type === 'swell' ? 2600 : 3400, 0.6), pk = new Biquad().peak(7800, 1.0, 5);
    const parts = Array.from({ length: 12 }, () => ({ f: 2300 + r() * 8200, ph: r() }));
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let e;
      if (type === 'swell') e = t < len ? Math.pow(t / len, 3.2) : Math.exp(-(t - len) / 0.05);
      else e = Math.min(1, t / 0.003) * (0.55 * Math.exp(-t / (decay * 0.25)) + 0.45 * Math.exp(-t / decay));
      let m = 0;
      if ((i & 1) === 0 || type === 'swell') for (const p of parts) m += Math.sin(TAU * p.f * t + p.ph * 7);
      buf[i] = pk.p(hp.p(r() * 2 - 1 + m * 0.09)) * e;
    }
    const fo = Math.round(0.05 * SR); for (let i = 0; i < fo; i++) buf[n - 1 - i] *= i / fo;
  }
  mixStereo(bus, L, R, t0, vel * 0.16);
}

export function bell(bus, t0, midi, vel, o = {}) {
  const { pan = 0, T = 1.8 } = o;
  const f = mtof(midi), n = Math.floor(T * 2.4 * SR), out = new Float32Array(n);
  const parts = [[1, 1, 1], [1.0025, 0.6, 0.9], [2.0, 0.22, 0.55], [2.756, 0.45, 0.4], [5.404, 0.22, 0.2], [8.933, 0.1, 0.1]];
  for (const [ratio, amp, d] of parts) {
    if (f * ratio > 17000) continue;
    const w = TAU * f * ratio / SR, k = Math.exp(-1 / (T * 0.5 * d * SR));
    let e = amp;
    for (let i = 0; i < n; i++) { out[i] += Math.sin(w * i) * e; e *= k; }
  }
  for (let i = 0; i < n; i++) out[i] *= Math.min(1, i / 60) * Math.min(1, (n - i) / (0.2 * SR));
  mix(bus, out, t0, vel * 0.16, pan);
}
export { pink };
