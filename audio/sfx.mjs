// Sound design: wind, Doppler passes, dragon voice, lanterns, waterfalls, water skim, booms, cranes.
import { SR, TAU, clamp, smooth, lerp, curve, rng, mix, mixStereo, polyblep, Biquad, SVF, pink, brown, wander } from './dsp.mjs';

/** camera data sampled at 100 Hz from the shared choreography */
export function cameraTrack(choreo) {
  const HZ = 100, n = Math.ceil(choreo.DURATION * HZ) + 2, rows = [];
  for (let i = 0; i < n; i++) {
    const s = choreo.stateAt(i / HZ);
    const f = choreo.vnorm(choreo.vsub(s.camTarget, s.camPos));
    const r = choreo.vnorm(choreo.vcross(f, s.camUp));
    rows.push({ pos: s.camPos, right: r, fwd: f, speed: s.speed, shake: s.shake });
  }
  return { at: t => rows[clamp(Math.round(t * HZ), 0, n - 1)] };
}

/** pan (-1..1) and distance of a world point heard from the camera at time t */
export function spatial(track, t, p) {
  const c = track.at(t), d = [p[0] - c.pos[0], p[1] - c.pos[1], p[2] - c.pos[2]];
  const dist = Math.hypot(d[0], d[1], d[2]);
  return { dist, pan: (d[0] * c.right[0] + d[1] * c.right[1] + d[2] * c.right[2]) / (dist || 1) };
}

// ------------------------------------------------------------------ wind
export function wind(bus, track, level) {
  const ch = [0, 1].map(k => ({ pk: pink(rng(500 + k)), wh: rng(600 + k), br: brown(rng(700 + k)), lp: new SVF(), air: new SVF(), wsl: new SVF(), rum: new Biquad().lp(85, 0.8),
    gust: wander(rng(800 + k), 1.7), flut: wander(rng(820 + k), 7), wf: wander(rng(840 + k), 0.9) }));
  let spd = 227, shk = 0, g = 0;
  for (let i = 0; i < bus.n; i++) {
    const t = i / SR;
    if ((i & 255) === 0) { const c = track.at(t); spd += (c.speed - spd) * 0.2; shk += (c.shake - shk) * 0.2; g = curve(level, t); }
    for (let k = 0; k < 2; k++) {
      const c = ch[k], gust = c.gust(), flut = c.flut(), wf = c.wf();
      if ((i & 31) === 0) {
        c.lp.set(170 + spd * 2.6 + gust * 140, 0.8);
        c.air.set(700 + spd * 3.6 + gust * 300 + flut * 120, 0.9);
        c.wsl.set(820 + wf * 330 + spd * 1.1, 11);
      }
      const v = spd / 350, w = c.wh() * 2 - 1;
      const body = c.lp.p(c.pk()) * Math.pow(v, 1.2) * 1.5;
      c.air.p(w); const air = c.air.band * v * v * 0.2;
      c.wsl.p(w); const wst = c.wsl.band * Math.pow(v, 3) * 0.045 * (0.5 + 0.5 * flut);
      const rum = c.rum.p(c.br()) * shk * 0.85;
      const s = (body * (1 + 0.28 * flut * v) + air + wst + rum) * g;
      if (k === 0) bus.L[i] += s; else bus.R[i] += s;
    }
  }
}

// ------------------------------------------------------------------ pass-bys
/** Doppler whoosh centred on tPass: band-pass sweeping down, panning from pan0 to pan1 */
export function whoosh(bus, tPass, o = {}) {
  const { dur = 1.2, f0 = 2400, f1 = 320, gain = 0.5, pan0 = -0.2, pan1 = 0.8, q = 1.3, low = 0.8, seed = 1 } = o;
  const t0 = tPass - dur * 0.55, n = Math.floor(dur * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(seed * 97 + Math.round(tPass * 100)), pk = pink(rng(seed + 31));
  const bp = new SVF(), lp = new SVF();
  for (let i = 0; i < n; i++) {
    const tr = i / SR - dur * 0.55;                      // relative to the pass
    const dop = 0.5 - 0.5 * Math.tanh(tr / (dur * 0.09));
    if ((i & 15) === 0) { const f = f1 * Math.pow(f0 / f1, dop); bp.set(f, q); lp.set(f * 0.28, 0.8); }
    const e = tr < 0 ? Math.exp(tr / (dur * 0.14)) : Math.exp(-tr / (dur * 0.12));
    const w = r() * 2 - 1;
    bp.p(w);
    const s = (bp.band * 1.5 + lp.p(pk()) * low * 4) * e * smooth(0, 0.05 * dur, i / SR) * smooth(0, 0.08 * dur, dur - i / SR);
    const pan = lerp(pan0, pan1, smooth(-dur * 0.18, dur * 0.18, tr));
    const a = (pan + 1) * Math.PI / 4;
    L[i] = s * Math.cos(a); R[i] = s * Math.sin(a);
  }
  mixStereo(bus, L, R, t0, gain);
}

/** the wooden "thoom" of a gate arch swallowing the air */
export function thoom(bus, t, gain = 0.5, f = 82) {
  const n = Math.floor(0.7 * SR), out = new Float32Array(n), r = rng(Math.round(t * 333)), lp = new Biquad().lp(380, 0.8);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const s = i / SR; ph += f * (1 + 0.5 * Math.exp(-s / 0.05)) / SR;
    out[i] = (Math.sin(TAU * ph) * Math.exp(-s / 0.14) + lp.p(r() * 2 - 1) * Math.exp(-s / 0.07) * 1.6) * Math.min(1, s / 0.006);
  }
  mix(bus, out, t - 0.02, gain, 0);
}

// ------------------------------------------------------------------ the dragon
export function roar(bus, t0, o = {}) {
  const { dur = 2.4, gain = 0.8, base = 88, seed = 7 } = o;
  const n = Math.floor(dur * SR);
  const semi = [[0, -8], [0.07, 3], [0.18, 8], [0.3, 5.5], [0.45, 7], [0.6, 3], [0.78, -2], [1, -13]];
  const F1 = [[0, 300], [0.16, 760], [0.4, 640], [0.6, 700], [1, 280]], F2 = [[0, 780], [0.16, 1550], [0.4, 1180], [0.6, 1350], [1, 620]];
  const scr = [[0, 430], [0.13, 920], [0.24, 1210], [0.36, 1020], [0.46, 1130], [0.7, 640], [1, 330]];
  const env = [[0, 0], [0.04, 0.7], [0.12, 1], [0.34, 0.86], [0.5, 0.95], [0.66, 0.6], [0.82, 0.25], [1, 0]];
  for (let side = 0; side < 2; side++) {
    const out = new Float32Array(n), r = rng(seed * 11 + side), spread = side ? 1.045 : 0.955;
    const j1 = wander(rng(seed + 1), 17), j2 = wander(rng(seed + 2), 61), am1 = wander(rng(seed + 3), 43), am2 = wander(rng(seed + 4), 4);
    const nzam = wander(rng(seed + 20 + side), 70);
    const v1 = new SVF(), v2 = new SVF(), v3 = new SVF(), n1 = new SVF(), n2 = new SVF(), chest = new Biquad().lp(330, 0.9), hp = new Biquad().hp(38);
    const sp = new Biquad().hp(500), pk = pink(rng(seed + 50 + side));
    let ph = 0, phs = 0.21, phd = 0.63, gp = 0, cph = 0, mph = 0, sub = 0;
    let f = base, a = 0, fs = 500, f1 = 300, f2 = 800;
    for (let i = 0; i < n; i++) {
      const J1 = j1(), J2 = j2(), A1 = am1(), A2 = am2(), NA = nzam();
      if ((i & 31) === 0) {
        const u = i / n;
        f = base * Math.pow(2, (curve(semi, u) + J1 * 0.9 + J2 * 0.55) / 12);
        a = curve(env, u); fs = curve(scr, u) * (1 + 0.025 * J1) * (side ? 1.006 : 0.994);
        f1 = curve(F1, u) * spread; f2 = curve(F2, u) * spread;
        v1.set(f1, 4.2); v2.set(f2, 5.5); v3.set(2650 * spread, 5); n1.set(f1 * 1.5, 2.2); n2.set(f2 * 1.25, 2.6);
      }
      const inc = f / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      phs += inc * 0.5; if (phs >= 1) phs -= 1;
      phd += inc * 1.013; if (phd >= 1) phd -= 1;
      const src = (2 * ph - 1 - polyblep(ph, inc)) * 0.7 + (2 * phs - 1 - polyblep(phs, inc * 0.5)) * 0.55 + (2 * phd - 1 - polyblep(phd, inc * 1.013)) * 0.35;
      gp += (31 + 9 * A2) / SR;
      const growl = (0.62 + 0.38 * Math.sin(TAU * gp)) * (1 + 0.55 * A1);
      v1.p(src); v2.p(src); v3.p(src);
      const w = (r() * 2 - 1) * 0.6 + pk() * 1.8;
      n1.p(w); n2.p(w);
      let voiced = (v1.band * 1.4 + v2.band * 1.0 + v3.band * 0.5 + chest.p(src) * 0.55) * growl;
      voiced = Math.tanh(voiced * 2.3) * 0.75;
      const noise = (n1.band * 0.9 + n2.band * 0.7) * (0.55 + 0.45 * NA) * growl;
      // keening upper voice
      mph += fs * 1.414 / SR; cph += fs / SR;
      const idx = 1.4 + 1.3 * J2;
      const u = i / n;
      const se = smooth(0.04, 0.16, u) * (1 - smooth(0.45, 0.85, u));
      const scream = sp.p(Math.sin(TAU * cph + idx * Math.sin(TAU * mph)) * (0.75 + 0.25 * growl)) * se;
      sub += inc * 0.5;
      const s = voiced + noise * 0.55 + scream * 0.2 + Math.sin(TAU * sub) * 0.5 * (0.8 + 0.2 * growl);
      out[i] = hp.p(s) * a;
    }
    mix(bus, out, t0, gain * 0.5, side ? 0.55 : -0.55);
  }
  // the breath drawn in just before
  const m = Math.floor(0.4 * SR), inh = new Float32Array(m), r = rng(seed + 90), bp = new SVF();
  for (let i = 0; i < m; i++) { const u = i / m; if ((i & 31) === 0) bp.set(380 + 1100 * u, 1.6); bp.p(r() * 2 - 1); inh[i] = bp.band * u * u * (1 - smooth(0.92, 1, u)); }
  mix(bus, inh, t0 - 0.38, gain * 0.35, 0);
}

/** the great body: slow breathing rumble that never quite stops */
export function rumble(bus, level) {
  const br = brown(rng(911)), lp = new Biquad().lp(150, 0.8), jit = wander(rng(912), 9), br2 = brown(rng(913)), bp = new Biquad().bp(310, 1.4);
  let ph = 0, g = 0;
  for (let i = 0; i < bus.n; i++) {
    const t = i / SR;
    if ((i & 255) === 0) g = curve(level, t);
    const breath = 0.45 + 0.55 * Math.pow(0.5 + 0.5 * Math.sin(TAU * 0.42 * t - 1), 2);
    const j = jit();
    ph += (43 + 4 * j) / SR;
    const purr = Math.sin(TAU * ph) * (0.55 + 0.45 * Math.sin(TAU * 23 * t + j * 3));
    const s = (lp.p(br()) * 0.5 + purr * 0.22 + bp.p(br2()) * 0.1 * (0.5 + 0.5 * j)) * breath * g;
    bus.L[i] += s; bus.R[i] += s;
  }
}

// ------------------------------------------------------------------ lantern strings bursting
export function lanternBurst(bus, t, idx, pan) {
  const r = rng(idx * 131 + 5);
  // snapping cord
  const s = new Float32Array(Math.floor(0.05 * SR)), hp = new Biquad().hp(2200);
  for (let i = 0; i < s.length; i++) s[i] = hp.p(r() * 2 - 1) * Math.exp(-i / (0.004 * SR));
  mix(bus, s, t, 0.3, pan * 0.6);
  // paper lanterns and silk fluttering away
  const n = Math.floor(0.55 * SR), f = new Float32Array(n), bp = new SVF(), rate = 24 + r() * 18;
  for (let i = 0; i < n; i++) {
    const u = i / SR; if ((i & 63) === 0) bp.set(3600 * Math.exp(-u * 1.6) + 700, 1.1);
    bp.p(r() * 2 - 1);
    const flap = Math.pow(Math.abs(Math.sin(Math.PI * rate * u * (1 - 0.35 * u))), 3);
    f[i] = bp.band * flap * Math.exp(-u / 0.16) * Math.min(1, u / 0.012);
  }
  mix(bus, f, t + 0.01, 0.42, -pan * 0.8);
  // a puff of flame
  const m = Math.floor(0.3 * SR), p = new Float32Array(m), lp = new SVF();
  for (let i = 0; i < m; i++) { const u = i / SR; if ((i & 63) === 0) lp.set(1400 * Math.exp(-u * 9) + 150, 0.9); p[i] = lp.p(r() * 2 - 1) * Math.exp(-u / 0.09) * Math.min(1, u / 0.02); }
  mix(bus, p, t, 0.38, pan);
}

// ------------------------------------------------------------------ waterfalls, placed in the world
export function waterfalls(bus, track, falls) {
  falls.forEach((w, wi) => {
    const pk = pink(rng(2000 + wi)), br = brown(rng(2100 + wi)), sw = wander(rng(2200 + wi), 6), wh = rng(2300 + wi);
    let g = 0, gT = 0, a = 0, aT = 0, pan = 0, panT = 0, lp1 = 0, lp2 = 0;
    for (let i = 0; i < bus.n; i++) {
      if ((i & 479) === 0) {
        const t = i / SR, c = track.at(t).pos;
        const hw = w.w / 2;
        const p = w.axis === 'x'
          ? [w.x, clamp(c[1], w.bottom, w.top), clamp(c[2], w.z - hw, w.z + hw)]
          : [clamp(c[0], w.x - hw, w.x + hw), clamp(c[1], w.bottom, w.top), w.z];
        const sp = spatial(track, t, p);
        gT = Math.sqrt(w.w / 100) / (1 + Math.pow(sp.dist / 75, 1.7));
        panT = sp.pan * 0.9;
        aT = 1 - Math.exp(-TAU * (600 + 9000 * Math.exp(-sp.dist / 260)) / SR);
        if (i === 0) { g = gT; a = aT; pan = panT; }
      }
      g += (gT - g) * 0.003; a += (aT - a) * 0.003; pan += (panT - pan) * 0.003;
      if (g < 0.004) continue;
      const x = pk() * 2.2 + br() * 0.7 + (wh() - 0.5) * 0.5;
      lp1 += a * (x - lp1); lp2 += a * (lp1 - lp2);
      const s = lp2 * (1 + 0.25 * sw()) * g;
      const an = (pan + 1) * Math.PI / 4;
      bus.L[i] += s * Math.cos(an); bus.R[i] += s * Math.sin(an);
    }
  });
}

// ------------------------------------------------------------------ the harbour skim
export function waterSkim(bus, track, t0, t1) {
  const sides = [0, 1].map(k => ({ w: rng(3000 + k), br: brown(rng(3010 + k)), pk: pink(rng(3020 + k)), hp: new Biquad().hp(1900), lp: new Biquad().lp(9500), ch: new Biquad().bp(170, 1.1), bd: new Biquad().bp(720, 0.8), am: wander(rng(3030 + k), 11), am2: wander(rng(3040 + k), 3) }));
  const i0 = Math.floor((t0 - 0.1) * SR), i1 = Math.min(bus.n, Math.floor((t1 + 0.5) * SR));
  let hf = 1;
  for (let i = i0; i < i1; i++) {
    const t = i / SR;
    if ((i & 511) === 0) { const h = track.at(t).pos[1]; hf = 1 / (1 + Math.max(0, h - 3) / 9); }
    const env = smooth(t0 - 0.08, t0 + 0.12, t) * (1 - smooth(t1 - 0.25, t1 + 0.4, t));
    for (let k = 0; k < 2; k++) {
      const c = sides[k], am = c.am(), am2 = c.am2();
      const hiss = c.lp.p(c.hp.p(c.w() * 2 - 1)) * 0.22 * (1 + 0.45 * am);
      const churn = c.ch.p(c.br()) * 1.3 * (1 + 0.5 * am2);
      const body = c.bd.p(c.pk()) * 1.0 * (1 + 0.3 * am);
      const s = (hiss * (0.5 + 0.5 * hf) + (churn + body) * hf) * env * 0.5;
      if (k === 0) bus.L[i] += s; else bus.R[i] += s;
    }
  }
  const r = rng(3100);
  for (let t = t0; t < t1; t += 0.012 + r() * 0.03) {          // droplets rattling past
    const n = Math.floor(0.018 * SR), d = new Float32Array(n), f = 1600 + r() * r() * 6500;
    for (let i = 0; i < n; i++) d[i] = Math.sin(TAU * f * (1 + i / n * 0.6) * i / SR) * Math.exp(-i / (0.0035 * SR)) * Math.min(1, i / 20);
    mix(bus, d, t, 0.03 + r() * 0.05, r() * 2 - 1);
  }
}

export function splash(bus, t, size = 1, pan = 0, seed = 1) {
  const n = Math.floor((0.7 + size * 0.9) * SR);
  for (let k = 0; k < 2; k++) {
    const out = new Float32Array(n), r = rng(seed * 71 + k + Math.round(t * 10)), lp = new SVF(), hp = new Biquad().hp(140);
    const am = wander(rng(seed + k), 38);
    for (let i = 0; i < n; i++) {
      const u = i / SR; if ((i & 63) === 0) lp.set(600 + 8500 * Math.exp(-u / (0.28 * size)), 0.7);
      out[i] = hp.p(lp.p(r() * 2 - 1)) * Math.min(1, u / 0.012) * (Math.exp(-u / (0.16 * size)) + 0.28 * Math.exp(-u / (0.6 * size))) * (1 + 0.4 * am()) * smooth(0, 0.1, n / SR - u);
    }
    mix(bus, out, t, 0.42 * size, clamp(pan + (k ? 0.5 : -0.5), -1, 1));
  }
}

// ------------------------------------------------------------------ impacts, risers, clouds
export function boom(bus, t, gain = 0.8, o = {}) {
  const { f0 = 105, f1 = 31, T = 1.6 } = o;
  const n = Math.floor(T * 1.8 * SR), out = new Float32Array(n), r = rng(Math.round(t * 41)), lp = new Biquad().lp(520, 0.7), lp2 = new Biquad().lp(2800, 0.7);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const u = i / SR; ph += (f1 + (f0 - f1) * Math.exp(-u / 0.2)) / SR;
    const w = r() * 2 - 1;
    out[i] = (Math.tanh(Math.sin(TAU * ph) * 1.7) * Math.exp(-u / (T * 0.42)) + lp.p(w) * Math.exp(-u / 0.22) * 1.3 + lp2.p(w) * Math.exp(-u / 0.035) * 0.7) * Math.min(1, u / 0.004) * smooth(0, 0.3, n / SR - u);
  }
  mix(bus, out, t, gain, 0);
}

export function riser(bus, t0, t1, gain = 0.4, o = {}) {
  const { f0 = 250, f1 = 5200, pow = 2.6, q = 1.8, tone = 0 } = o;
  const n = Math.floor((t1 - t0) * SR);
  for (let k = 0; k < 2; k++) {
    const out = new Float32Array(n), r = rng(Math.round(t0 * 53) + k), bp = new SVF();
    let ph = k * 0.3;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const f = f0 * Math.pow(f1 / f0, u);
      if ((i & 31) === 0) bp.set(f * (k ? 1.07 : 0.94), q);
      bp.p(r() * 2 - 1);
      ph += f * 0.25 / SR;
      out[i] = (bp.band + Math.sin(TAU * ph) * tone) * Math.pow(u, pow) * (1 - smooth(0.985, 1, u));
    }
    mix(bus, out, t0, gain, k ? 0.7 : -0.7);
  }
}

export function cloudRush(bus, t0, t1, gain = 0.6) {
  const n = Math.floor((t1 - t0 + 0.5) * SR);
  for (let k = 0; k < 2; k++) {
    const out = new Float32Array(n), pk = pink(rng(4000 + k)), br = brown(rng(4010 + k)), lp = new SVF(), am = wander(rng(4020 + k), 5);
    for (let i = 0; i < n; i++) {
      const u = i / SR, A = am();
      if ((i & 63) === 0) lp.set(520 + 260 * A + 200 * Math.sin(u * 5 + k), 1.1);
      const e = smooth(0, 0.35, u) * (1 - smooth(t1 - t0 - 0.35, t1 - t0 + 0.25, u));
      out[i] = lp.p(pk() * 3 + br()) * e * (1 + 0.35 * A);
    }
    mix(bus, out, t0, gain, k ? 0.65 : -0.65);
  }
}

// ------------------------------------------------------------------ distant cranes
export function crane(bus, t, pan = 0, gain = 0.3, seed = 1) {
  const r = rng(seed * 313);
  let at = t;
  for (let c = 0; c < 2 + (seed % 2); c++) {
    const d = 0.2 + r() * 0.16, n = Math.floor(d * SR), out = new Float32Array(n);
    const f1 = new Biquad().bp(1150, 3), f2 = new Biquad().bp(2500, 4), lp = new Biquad().lp(3800);
    let ph = 0;
    const f = 610 + r() * 90;
    for (let i = 0; i < n; i++) {
      const u = i / n, inc = f * (1 + 0.22 * Math.sin(Math.PI * Math.min(1, u * 1.4)) - 0.08 * u) / SR;
      ph += inc; if (ph >= 1) ph -= 1;
      const saw = 2 * ph - 1 - polyblep(ph, inc);
      const rattle = 0.65 + 0.35 * Math.sin(TAU * 34 * i / SR);
      out[i] = lp.p(f1.p(saw) * 1.5 + f2.p(saw)) * rattle * smooth(0, 0.12, u) * (1 - smooth(0.65, 1, u));
    }
    mix(bus, out, at, gain, clamp(pan + (r() - 0.5) * 0.25, -1, 1));
    at += d + 0.06 + r() * 0.2;
  }
}
