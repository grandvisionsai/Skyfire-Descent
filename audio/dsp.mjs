// Small DSP toolkit for the score: buffers, filters, noise, reverb, loudness, true-peak limiter, WAV.
import fs from 'node:fs';

export const SR = 48000;
export const TAU = Math.PI * 2;
export const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
export const db = d => Math.pow(10, d / 20);
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const lerp = (a, b, k) => a + (b - a) * k;

export function rng(seed = 1) {
  let s = (seed | 0) + 0x9e3779b9;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** piecewise-linear automation curve [[t, v], ...] */
export function curve(keys, t) {
  const n = keys.length;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[n - 1][0]) return keys[n - 1][1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m][0] <= t) lo = m; else hi = m; }
  return lerp(keys[lo][1], keys[hi][1], (t - keys[lo][0]) / (keys[hi][0] - keys[lo][0] || 1));
}

export const stereo = n => ({ L: new Float32Array(n), R: new Float32Array(n), n });

/** add a mono signal into a stereo bus at time `at` (s), equal-power pan -1..1 */
export function mix(bus, mono, at, gain = 1, pan = 0) {
  const a = (clamp(pan, -1, 1) + 1) * Math.PI / 4, gl = Math.cos(a) * gain * Math.SQRT2, gr = Math.sin(a) * gain * Math.SQRT2;
  const start = Math.round(at * SR);
  const i0 = Math.max(0, -start), i1 = Math.min(mono.length, bus.n - start);
  for (let i = i0; i < i1; i++) { bus.L[start + i] += mono[i] * gl; bus.R[start + i] += mono[i] * gr; }
}
export function mixStereo(bus, l, r, at, gain = 1) {
  const start = Math.round(at * SR);
  const i0 = Math.max(0, -start), i1 = Math.min(l.length, bus.n - start);
  for (let i = i0; i < i1; i++) { bus.L[start + i] += l[i] * gain; bus.R[start + i] += r[i] * gain; }
}

export function polyblep(t, dt) {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** RBJ biquad, transposed direct form II */
export class Biquad {
  constructor() { this.b0 = 1; this.b1 = this.b2 = this.a1 = this.a2 = 0; this.z1 = this.z2 = 0; }
  set(b0, b1, b2, a0, a1, a2) { this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0; return this; }
  lp(f, q = 0.707) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this.set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al); }
  hp(f, q = 0.707) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this.set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al); }
  bp(f, q = 1) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this.set(al, 0, -al, 1 + al, -2 * c, 1 - al); }
  peak(f, q, gdb) { const A = Math.pow(10, gdb / 40), w = TAU * f / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this.set(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A); }
  loshelf(f, gdb) { const A = Math.pow(10, gdb / 40), w = TAU * f / SR, c = Math.cos(w), al = Math.sin(w) / 2 * Math.SQRT2, k = 2 * Math.sqrt(A) * al;
    return this.set(A * ((A + 1) - (A - 1) * c + k), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - k), (A + 1) + (A - 1) * c + k, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - k); }
  hishelf(f, gdb) { const A = Math.pow(10, gdb / 40), w = TAU * f / SR, c = Math.cos(w), al = Math.sin(w) / 2 * Math.SQRT2, k = 2 * Math.sqrt(A) * al;
    return this.set(A * ((A + 1) + (A - 1) * c + k), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - k), (A + 1) - (A - 1) * c + k, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - k); }
  p(x) { const y = this.b0 * x + this.z1; this.z1 = this.b1 * x - this.a1 * y + this.z2; this.z2 = this.b2 * x - this.a2 * y; return y; }
  run(buf) { for (let i = 0; i < buf.length; i++) buf[i] = this.p(buf[i]); return buf; }
}

/** TPT state-variable filter; safe to modulate every few samples */
export class SVF {
  constructor() { this.a1 = this.a2 = this.a3 = 0; this.k = 1; this.s1 = this.s2 = 0; this.lo = this.band = this.hi = 0; }
  set(f, q) { const g = Math.tan(Math.PI * clamp(f, 10, SR * 0.45) / SR); this.k = 1 / q; this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2; return this; }
  p(x) {
    const v3 = x - this.s2, v1 = this.a1 * this.s1 + this.a2 * v3, v2 = this.s2 + this.a2 * this.s1 + this.a3 * v3;
    this.s1 = 2 * v1 - this.s1; this.s2 = 2 * v2 - this.s2;
    this.lo = v2; this.band = v1 * this.k; this.hi = x - this.k * v1 - v2;
    return this.lo;
  }
}

export const white = r => () => r() * 2 - 1;
export function pink(r) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    return out * 0.11;
  };
}
export function brown(r) { let v = 0; return () => { v = (v + 0.02 * (r() * 2 - 1)) / 1.02; return v * 3.5; }; }
/** smooth random control signal in [-1,1] with roughly `hz` changes per second */
export function wander(r, hz) {
  const step = SR / hz; let a = r() * 2 - 1, b = r() * 2 - 1, k = 0;
  return () => { k += 1; if (k >= step) { k -= step; a = b; b = r() * 2 - 1; } const u = k / step; return a + (b - a) * u * u * (3 - 2 * u); };
}

/** 8-line FDN reverb with input diffusion and slight modulation. Returns the wet signal only. */
export function reverb(inp, { rt60 = 3, damp = 5500, predelay = 0.02, size = 1, lowcut = 140, mod = 7 }) {
  const out = stereo(inp.n);
  const lens = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797].map(b => Math.round(b * size));
  const M = 16384, mask = M - 1;
  const bufs = lens.map(() => new Float32Array(M));
  const gains = lens.map(l => Math.pow(10, -3 * l / (rt60 * SR)));
  const a = Math.exp(-TAU * damp / SR);
  const lp = new Float64Array(8), d = new Float64Array(8), s = new Float64Array(8);
  const mkAP = lensAp => lensAp.map(l => ({ b: new Float32Array(l), i: 0 }));
  const apL = mkAP([142, 107, 379, 277]), apR = mkAP([151, 113, 389, 293]);
  const allpass = (ap, x, g) => {
    for (const p of ap) { const dl = p.b[p.i], y = dl - g * x; p.b[p.i] = x + g * y; if (++p.i === p.b.length) p.i = 0; x = y; }
    return x;
  };
  const pre = Math.max(1, Math.round(predelay * SR));
  const preL = new Float32Array(pre), preR = new Float32Array(pre);
  const hpL = new Biquad().hp(lowcut), hpR = new Biquad().hp(lowcut);
  let pi = 0;
  for (let n = 0; n < inp.n; n++) {
    const xl = preL[pi], xr = preR[pi];
    preL[pi] = hpL.p(inp.L[n]); preR[pi] = hpR.p(inp.R[n]); if (++pi === pre) pi = 0;
    const inL = allpass(apL, xl, 0.62), inR = allpass(apR, xr, 0.62);
    const m1 = mod * Math.sin(TAU * 0.53 * n / SR), m2 = mod * Math.sin(TAU * 0.81 * n / SR + 1.7);
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      let rp = n - lens[k];
      if (k === 0 || k === 5) rp += m1; else if (k === 3 || k === 6) rp += m2;
      const i0 = Math.floor(rp), fr = rp - i0, b = bufs[k];
      const v = b[i0 & mask] * (1 - fr) + b[(i0 + 1) & mask] * fr;
      d[k] = v;
      lp[k] = v * (1 - a) + lp[k] * a;
      s[k] = lp[k] * gains[k];
      sum += s[k];
    }
    sum *= 0.25;
    for (let k = 0; k < 8; k++) bufs[k][n & mask] = (k & 1 ? inR : inL) + s[k] - sum + 1e-20;
    out.L[n] = (d[0] - d[2] + d[4] - d[6]) * 0.5;
    out.R[n] = (d[1] - d[3] + d[5] - d[7]) * 0.5;
  }
  return out;
}

/** ITU-R BS.1770-4 integrated loudness (LUFS) */
export function lufs(bus, t0 = 0, t1 = bus.n / SR) {
  const kw = x => {
    const y = new Float32Array(x.length);
    const s1 = new Biquad().set(1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585);
    const s2 = new Biquad().set(1.0, -2.0, 1.0, 1, -1.99004745483398, 0.99007225036621);
    for (let i = 0; i < x.length; i++) y[i] = s2.p(s1.p(x[i]));
    return y;
  };
  const L = kw(bus.L), R = kw(bus.R);
  const block = 0.4 * SR, hop = 0.1 * SR, z = [];
  for (let s = Math.round(t0 * SR); s + block <= Math.min(bus.n, Math.round(t1 * SR)); s += hop) {
    let e = 0; for (let i = s; i < s + block; i++) e += L[i] * L[i] + R[i] * R[i];
    z.push(e / block);
  }
  const lk = e => -0.691 + 10 * Math.log10(e + 1e-20);
  let g = z.filter(e => lk(e) > -70);
  if (!g.length) return -70;
  const rel = lk(g.reduce((a, b) => a + b, 0) / g.length) - 10;
  g = g.filter(e => lk(e) > rel);
  return lk(g.reduce((a, b) => a + b, 0) / g.length);
}

/** per-sample true peak (4x windowed-sinc interpolation) of both channels */
export function truePeaks(bus) {
  const taps = 12, phases = [0.25, 0.5, 0.75].map(p => {
    const h = [];
    for (let k = 0; k < taps; k++) {
      const x = (k - 5) - p, sinc = Math.sin(Math.PI * x) / (Math.PI * x), w = 0.5 + 0.5 * Math.cos(Math.PI * x / 6.5);
      h.push(sinc * w);
    }
    return h;
  });
  const tp = new Float32Array(bus.n);
  for (const ch of [bus.L, bus.R]) {
    for (let n = 0; n < bus.n; n++) {
      let m = Math.abs(ch[n]);
      for (let p = 0; p < 3; p++) {
        const h = phases[p]; let v = 0;
        for (let k = 0; k < taps; k++) { const j = n + k - 5; if (j >= 0 && j < bus.n) v += ch[j] * h[k]; }
        if (v < 0) v = -v; if (v > m) m = v;
      }
      if (m > tp[n]) tp[n] = m;
      if (n > 0 && m > tp[n - 1]) tp[n - 1] = m;
    }
  }
  return tp;
}

/** offline look-ahead limiter; returns the gain curve applied */
export function limit(bus, ceilingDb = -1.5, lookMs = 5, releaseMs = 90) {
  const c = db(ceilingDb), tp = truePeaks(bus), n = bus.n, LA = Math.round(lookMs * SR / 1000);
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = tp[i] > c ? c / tp[i] : 1;
  const mn = new Float32Array(n), q = new Int32Array(n);   // sliding minimum over [i, i+LA]
  let head = 0, tail = 0, next = 0;
  for (let i = 0; i < n; i++) {
    while (next < n && next <= i + LA) { while (tail > head && g[q[tail - 1]] >= g[next]) tail--; q[tail++] = next++; }
    while (q[head] < i) head++;
    mn[i] = g[q[head]];
  }
  const rel = 1 - Math.exp(-1 / (releaseMs * SR / 1000));
  let r = 1;
  for (let i = 0; i < n; i++) { r = Math.min(mn[i], r + (1 - r) * rel); mn[i] = r; }
  let acc = 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    acc += mn[i]; if (i > LA) acc -= mn[i - LA - 1];
    out[i] = Math.min(acc / Math.min(i + 1, LA + 1), g[i]);
  }
  for (let i = 0; i < n; i++) { bus.L[i] *= out[i]; bus.R[i] *= out[i]; }
  return out;
}

export function writeWav24(path, bus) {
  const n = bus.n, data = Buffer.alloc(n * 6);
  const r = rng(99);
  let o = 0;
  for (let i = 0; i < n; i++) {
    for (const ch of [bus.L, bus.R]) {
      let v = Math.round(clamp(ch[i], -1, 1) * 8388607 + (r() - r()));   // TPDF dither
      v = clamp(v, -8388608, 8388607);
      data[o++] = v & 255; data[o++] = (v >> 8) & 255; data[o++] = (v >> 16) & 255;
    }
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 6, 28); h.writeUInt16LE(6, 32); h.writeUInt16LE(24, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path, Buffer.concat([h, data]));
}
