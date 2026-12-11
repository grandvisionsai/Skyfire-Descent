// "Skyfire Descent", the long-take cut: score and sound design synthesised to the picture.
//   node audio/score_dc.mjs            -> out/soundtrack_dc.wav (48 kHz / 24-bit stereo)
//   node audio/score_dc.mjs --report   -> also prints cue times, per-shot levels, click and NaN scan
//   node audio/score_dc.mjs --solo=creature,roar -> only those dry stems, to out/audiodc_solo.wav
// Every time comes from the edit itself (director.js: shots, cues, stateAt, worldTimeAt; fxcues.js), so retuned
// cameras carry the music and the effects with them. Re-run after any picture change.
//
// THE THEME (D pentatonic, written as scale degrees so that the same tune lives in minor and in major):
//   A D' E' | F#' E' A' | B' A' F#' E' | D'     (minor: A D' F' | G' F' A' | C'' A' G' F' | D')
// quiet on the erhu as the dragon wakes, broad in the horns at the pagoda, held in suspension in bullet time,
// lyrical in F over the harbour, and whole, in D major, as the bars open on the city.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../src/choreography.js';
import * as D from '../src/director.js';
import * as F from '../src/fxcues.js';
import { SR, TAU, mtof, clamp, smooth, lerp, curve, db, rng, stereo, mix, Biquad, pink, brown, wander, reverb, lufs, limit, writeWav24 } from './dsp.mjs';
import { pluck, tremolo, strings, horn, choir, dizi, erhu, taiko, frameDrum, shaker, woodblock, gong, cymbal, bell, bronze, braam } from './instruments_dc.mjs';
import * as fx from './sfx.mjs';             // shared with version 1, used unchanged
import * as dc from './sfx_dc.mjs';
import * as vf from './sfx_fx.mjs';
import { vocalise } from './voice.mjs';
import { VOCALS } from '../src/vocals.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = process.argv.includes('--report');
const DUR = D.DURATION, N = Math.round(DUR * SR);
const cue = D.cues();

// ================================================================== the edit, read for its moments
const sh = Object.fromEntries(D.shots.map(s => [s.id, { ...s, len: s.t1 - s.t0 }]));
const state = (t, id) => D.stateAt(t, sh[id].i);
const rateAt = (t, i = D.shotIndexAt(t)) => (D.worldTimeAt(t + 0.01, i) - D.worldTimeAt(t - 0.01, i)) / 0.02;
const firstT = (id, pred, from = sh[id].t0, to = sh[id].t1) => { for (let t = from; t < to - 1e-6; t += 1 / 60) if (pred(t)) return t; return null; };
const headDist = (t, id) => { const s = state(t, id); return C.vlen(C.vsub(C.spineAt(s.t, 0).p, s.camPos)); };
const inShot = (id, t) => t >= sh[id].t0 && t < sh[id].t1;

// take 1
const eyeStart = clamp(firstT('awaken', t => state(t, 'awaken').eyeOpen > 0.03) ?? sh.awaken.t0 + 1.2, 0.5, 4);
const eyeFull = clamp(firstT('awaken', t => state(t, 'awaken').eyeOpen > 0.9) ?? eyeStart + 1.6, eyeStart + 0.4, 5);
const wakeBreath = firstT('awaken', t => state(t, 'awaken').perf.jaw > 0.06) ?? sh.awaken.t0 + sh.awaken.len * 0.56;
const whole = clamp(firstT('awaken', t => headDist(t, 'awaken') > 36, eyeFull) ?? sh.awaken.t1 - 3, sh.awaken.t1 - 4.2, sh.awaken.t1 - 2.2);
// take 2
const rushIn = clamp(firstT('dive', t => headDist(t, 'dive') < 60, sh.dive.t0 + 3) ?? sh.dive.t0 + sh.dive.len * 0.52, sh.dive.t0 + 4, sh.dive.t1 - 5);
const bridgeDive = clamp(cue.bridgePasses.find(t => inShot('dive', t) && t > rushIn + 1) ?? rushIn + 3.2, rushIn + 1.5, sh.dive.t1 - 2.5);
// take 3
const coilCall = firstT('coil', t => state(t, 'coil').perf.jaw > 0.18) ?? sh.coil.t0 + 2.4;
let faceSweep = sh.coil.t0 + sh.coil.len * 0.8;
{ let best = 1e9; for (let t = sh.coil.t0 + sh.coil.len * 0.4; t < sh.coil.t1 - 0.8; t += 1 / 30) { const d = headDist(t, 'coil'); if (d < best) { best = d; faceSweep = t; } } }
// take 4
const BUL = F.BULLET;
const slowIn = clamp(BUL.filmT0, sh.canyon.t0 + 2, sh.canyon.t1 - 8), snap = clamp(BUL.filmT1, slowIn + 1.5, sh.canyon.t1 - 5);
const rCanyon = clamp(F.CANYON.filmT ?? sh.canyon.t1 - 3.6, snap + 3, sh.canyon.t1 - 1);
const rCanyonEnd = F.CANYON.filmEnd ?? rCanyon + 2.3;
// take 5
const splashT = clamp(cue.waterStart ?? sh.harbour.t0 + 2.6, sh.harbour.t0 + 1.2, sh.harbour.t0 + 8);
const bridgeMoon = cue.bridgePasses.find(t => inShot('harbour', t) && t > splashT + 5) ?? sh.harbour.t1 - 1.4;
const waterOut = firstT('harbour', t => C.spineAt(state(t, 'harbour').t, 0).p[1] > 10, splashT + 3) ?? sh.harbour.t1 - 2;
// take 6
const liftSeen = firstT('ascent', t => C.spineAt(state(t, 'ascent').t, 0).p[1] > 12, sh.ascent.t0 + 0.5)
  ?? firstT('ascent', t => state(t, 'ascent').camPos[1] > 45, sh.ascent.t0 + 0.5) ?? sh.ascent.t0 + 4.5;
const climb = clamp(liftSeen, sh.ascent.t0 + 1.5, sh.ascent.t1 - 6);
let wideT = null;
{ let best = 150; for (let t = climb + 1.5; t < sh.ascent.t1 - 1.5; t += 1 / 30) { const d = headDist(t, 'ascent'); if (d > best) { best = d; wideT = t; } } }
const cloudT = clamp(cue.cloudEnter ?? sh.roar.t0, climb + 4, sh.roar.t0 + 1.5);
// take 7: emptiness, eyes, breath in, ROAR
const R0 = F.ROAR.filmT ?? sh.roar.t0 + 6;
const R1 = F.ROAR.filmEnd ?? R0 + 3.5;
const camSpeed = (t, id) => C.vlen(state(t, id).camVel) * Math.max(0, rateAt(t, sh[id].i));
const darkT = firstT('roar', t => state(t, 'roar').fade < 0.1, sh.roar.t0 + 0.5, R0);
const HUSH = clamp(darkT != null ? darkT - 0.4 : firstT('roar', t => camSpeed(t, 'roar') < 45, sh.roar.t0 + 0.5, R0) ?? R0 - 3, R0 - 3.6, R0 - 2.2);
const eyesShut = firstT('roar', t => state(t, 'roar').eyeOpen < 0.3, sh.roar.t0, R0);
const eyeSnap = (eyesShut != null ? firstT('roar', t => state(t, 'roar').eyeOpen > 0.45, eyesShut, R0) : null) ?? R0 - 1.35;
// take 8 + 9
const barsOpen = firstT('reveal', t => state(t, 'reveal').bars < 0.985) ?? sh.reveal.t0 + 2;
const T0 = clamp(barsOpen - 1.0, sh.reveal.t0 + 0.4, sh.reveal.t0 + 3.5);      // the theme's downbeat
const B8 = (DUR - 4.7 - T0) / 12;                                               // its beat
const finalT = T0 + 12 * B8;
// late in the reveal he turns to look at us
const lookUs = firstT('reveal', t => state(t, 'reveal').perf.lookLens > 0.8, T0);
const greet = lookUs != null ? firstT('reveal', t => state(t, 'reveal').perf.jaw > 0.07, lookUs) : null;

// ================================================================== camera track for ambience and panning
const HZ = 100;
const rows = [];
for (let k = 0; k <= Math.ceil(DUR * HZ) + 1; k++) {
  const t = Math.min(DUR - 1e-4, k / HZ), i = D.shotIndexAt(t), s = D.stateAt(t, i);
  const f = C.vnorm(C.vsub(s.camTarget, s.camPos)), r = C.vnorm(C.vcross(f, s.camUp)), u = C.vcross(r, f);
  const filmSpeed = C.vlen(s.camVel) * Math.max(0, rateAt(t, i));
  const tanV = Math.tan(s.fov * Math.PI / 360);
  rows.push({ i, w: s.t, pos: s.camPos, f, right: r, up: u, tx: tanV * 16 / 9, filmSpeed, speed: clamp(60 + 1.5 * filmSpeed, 60, 360), shake: s.shake,
    jaw: s.perf.jaw || 0, snarl: s.perf.snarl || 0, roar: s.roar });
}
const row = t => rows[clamp(Math.round(t * HZ), 0, rows.length - 1)];
const track = { at: row };
/** where a world point sits across the picture at film time t, as a stereo position */
function screenPan(t, pos, k = 0.85) {
  const c = row(t), v = C.vsub(pos, c.pos), z = C.vdot(v, c.f), x = C.vdot(v, c.right);
  return clamp((z > 0 ? x / (z * c.tx) : x / (C.vlen(v) || 1)) * k, -0.92, 0.92);
}

// the head and the nearest part of the body, as the lens hears them (50 Hz)
const BH = 50;
const body = [];
{
  let prev = null;
  for (let k = 0; k <= Math.ceil(DUR * BH) + 1; k++) {
    const t = Math.min(DUR - 1e-4, k / BH), c = row(t), pts = [];
    for (let d = 0; d <= 100; d += 5) pts.push(C.spineAt(c.w, d).p);
    const rel = pts.map(p => C.vsub(p, c.pos));
    let best = 0, bd = 1e9;
    rel.forEach((v, j) => { const l = C.vlen(v); if (l < bd) { bd = l; best = j; } });
    const speed = prev && prev.i === c.i ? Math.min(400, C.vlen(C.vsub(rel[best], prev.rel[best])) * BH) : 0;
    const head = pts[0];
    body.push({ i: c.i, rel, near: bd, pan: screenPan(t, pts[best]), speed, headD: C.vlen(rel[0]), headPan: screenPan(t, head) });
    prev = body[k];
  }
  // the first sample of each take has no predecessor: borrow the next one
  for (let k = 0; k < body.length - 1; k++) if (k === 0 || body[k - 1].i !== body[k].i) body[k].speed = body[k + 1].speed;
}
const bodyAt = t => body[clamp(Math.round(t * BH), 0, body.length - 1)];

// ================================================================== stems
const STEMS = ['strings', 'ost', 'pluck', 'lead', 'brass', 'choir', 'taiko', 'perc', 'metal', 'bells',
  'wind', 'rush', 'pass', 'falls', 'water', 'foley', 'creature', 'roar', 'voice', 'rumble', 'hits', 'amb', 'slow', 'heart',
  'spark', 'breath', 'shock', 'braam', 'temple', 'fwboom', 'fwair'];
const FIREWORK_STEMS = new Set(['fwboom', 'fwair']);
const S = Object.fromEntries(STEMS.map(k => [k, stereo(N)]));

// ================================================================== notation and arranging helpers
const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const m = s => { const [, n, acc, o] = /^([A-G])(#|b)?(-?\d)$/.exec(s); return 12 * (+o + 1) + NAMES[n] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0); };
const ms = list => list.split(' ').map(m);
const SCALE = { min: [0, 3, 5, 7, 10], maj: [0, 2, 4, 7, 9] };
const pent = (deg, mode, rootMidi = 62) => rootMidi + 12 * Math.floor(deg / 5) + SCALE[mode][((deg % 5) + 5) % 5];
// [beat, length, degree]: the head (bars 1-2) and the answer (bars 3-4)
const HEAD = [[0, 1, 3], [1, 2, 5], [3, 1, 6], [4, 1.5, 7], [5.5, 0.5, 6], [6, 2, 8]];
const ANSWER = [[8, 1.5, 9], [9.5, 0.5, 8], [10, 1, 7], [11, 1, 6], [12, 4, 5]];
const THEME = [...HEAD, ...ANSWER];
/** theme notes as {t, d, m, v}: from t0 at `beat` seconds, in `mode`, `shift` semitones */
const tune = (list, t0, beat, mode, { shift = 0, v = 1, root = 62, legato = 0.99, first = 0 } = {}) =>
  list.map(([b, d, g]) => ({ t: t0 + (b - first) * beat, d: d * beat * legato, m: pent(g, mode, root) + shift, v: v * (d >= 1 ? 1 : 0.9) }));
const violins = (notes, vel, o = {}) => { for (const n of notes) strings(S.strings, n.t, n.d, n.m, vel * n.v, { attack: 0.08, release: 0.28, voices: 8, pan: -0.32, cutoff: 5800, vib: 0.0052, ...o }); };
const horns = (notes, vel, o = {}) => { for (const n of notes) horn(S.brass, n.t, n.d * 0.96, n.m, vel * n.v, { players: 4, bright: 1.15, release: 0.22, attack: 0.08, width: 0.6, ...o }); };
const pad = (t, dur, notes, vel, o = {}) => ms(notes).forEach((n, i, a) => strings(S.strings, t, dur, n, vel * (i === 0 ? 1.1 : 1), { attack: 0.25, release: 0.5, pan: clamp((i / Math.max(1, a.length - 1) - 0.5) * 0.9, -1, 1), ...o }));
const bass = (t, dur, note, vel, o = {}) => strings(S.strings, t, dur, m(note), vel, { attack: 0.08, release: 0.3, width: 0.3, cutoff: 850, ...o });
const voices = (t, dur, notes, vel, o = {}) => choir(S.choir, t, dur, ms(notes), vel, { attack: 0.35, release: 0.7, ...o });
const brass = (t, dur, notes, vel, o = {}) => ms(notes).forEach((n, i) => horn(S.brass, t, dur, n, vel, { pan: i % 2 ? 0.35 : -0.35, attack: 0.1, release: 0.35, players: 3, ...o }));
const spic = (t, n, vel, pan) => strings(S.ost, t, 0.09, n, vel, { attack: 0.006, release: 0.09, decay: 0.075, voices: 4, width: 0.35, pan, cutoff: 1100 + vel * 3600, vib: 0 });
const zheng = (t, note, vel, o = {}) => pluck(S.pluck, t, typeof note === 'string' ? m(note) : note, vel, { t60: 2.4, bright: 0.55, pick: 0.15, vib: 0.007, ...o });
const gliss = (t0, span, notes, vel, o = {}) => notes.forEach((n, i) => {
  const k = i / Math.max(1, notes.length - 1);
  pluck(S.pluck, t0 + span * Math.pow(k, 0.85), n, vel * (0.55 + 0.45 * k), { pan: -0.55 + 1.1 * k, t60: 2.2, bright: 0.6, vib: 0, ...o });
});
const scaleRun = (mode, from, to, root = 62) => Array.from({ length: to - from + 1 }, (_, i) => pent(from + i, mode, root));
const chimeFall = (t0, dur, count, vel = 0.12, seed = 43) => {
  const r = rng(seed), notes = ms('D6 F6 G6 A6 C7 D7');
  for (let i = 0; i < count; i++) bell(S.bells, t0 + r() * dur, notes[Math.floor(r() * notes.length)], vel * (0.5 + r()), { pan: r() * 1.6 - 0.8, T: 0.7 + r() });
};
function bigHit(t, vel = 1, o = {}) {
  taiko(S.taiko, t, vel, { size: 'big', pan: -0.28 });
  taiko(S.taiko, t + 0.012, vel * 0.85, { size: 'big', pan: 0.3 });
  taiko(S.taiko, t + 0.004, vel * 0.7, { size: 'med' });
  if (o.crash !== 0) cymbal(S.metal, t, vel * (o.crash ?? 0.5), { type: 'crash', decay: o.decay || 1.2 });
}
function roll(t0, t1, v0, v1, size = 'med') {
  let t = t0, i = 0;
  while (t < t1 - 0.02) {
    const k = (t - t0) / (t1 - t0);
    taiko(S.taiko, t, v0 + (v1 - v0) * k * k, { size, pan: i % 2 ? 0.4 : -0.4 });
    t += 0.13 - 0.06 * k; i++;
  }
}
const swell = (end, len, vel, bus = S.metal) => cymbal(bus, end - len, vel, { type: 'swell', len });

const DRUMS = { 0: [0.9, 'big', 0], 3: [0.32, 'small', 0.45], 6: [0.55, 'med', -0.45], 8: [0.72, 'big', 0.2], 11: [0.3, 'small', -0.5], 12: [0.56, 'med', 0.45], 14: [0.44, 'med', -0.3] };
/** drums and an optional string ostinato on a 16th grid from t0; n beats of `beat` seconds */
function groove(t0, beat, n, { k = 1, k1 = k, ost = null, drums = true, wood = false, until = 1e9 } = {}) {
  for (let s = 0; s < Math.round(n * 4); s++) {
    const t = t0 + s * beat / 4, i = s % 16, g = lerp(k, k1, s / (n * 4));
    if (t > until) break;
    if (drums && DRUMS[i]) { const [v, size, pan] = DRUMS[i]; taiko(S.taiko, t, v * g, { size, pan }); }
    if (drums) frameDrum(S.perc, t, (i % 4 === 0 ? 0.5 : i % 4 === 2 ? 0.4 : 0.2) * g, { pan: i % 2 ? 0.45 : 0.15 });
    if (drums) shaker(S.perc, t, (i % 4 === 2 ? 0.7 : 0.28) * g);
    if (wood && i % 4 === 2) woodblock(S.perc, t, 0.5 * g, { pan: i % 8 === 2 ? -0.55 : 0.55, f: i % 8 === 2 ? 880 : 1100 });
    if (ost) {
      const r = ost(s / 4), acc = [0, 3, 6, 8, 11, 14].includes(i);
      spic(t, acc ? r + 12 : i % 2 ? r + 7 : r, (acc ? 0.7 : 0.4) * g, -0.35);
      if (acc) spic(t, r, 0.52 * g, 0.4);
    }
  }
}

// ================================================================== TAKE 1: awaken. Hush, breath, the eye, the whole dragon
{
  const A = sh.awaken;
  dc.drone(S.rumble, A.t0, whole - A.t0, mtof(m('D1')), 0.55, { attack: 1.6, release: 1.5, grit: 0 });
  dc.drone(S.strings, A.t0 + 0.3, eyeFull + 2 - A.t0, mtof(m('D2')), 0.3, { attack: 1.8, release: 2, grit: 0.1 });
  dc.heartbeat(S.heart, A.t0 + 0.55, 0.34);
  dc.heartbeat(S.heart, A.t0 + 1.7, 0.26);
  // the eye
  dc.shimmer(S.bells, eyeStart - 0.4, eyeFull, 0.5, ms('D6 A6 D7 E7'), { tail: 2.4, pow: 2.4, sparkle: 0.6 });
  bronze(S.temple, eyeFull, m('D3'), 0.6, { T: 4.5, pan: -0.1 });          // the temple bell: it ends the film too
  taiko(S.taiko, eyeFull, 0.42, { size: 'tim', midi: m('D2') });
  gong(S.metal, eyeFull, 73.4, 0.3, { T: 5, bloom: 0.9, partials: 34 });
  fx.boom(S.hits, eyeFull, 0.28, { f0: 70, f1: 34, T: 1.7 });
  // the theme, quietly: one erhu, a zheng, strings barely there
  const beat = (whole - 0.5 - (eyeFull + 0.9)) / 8, t = eyeFull + 0.9;
  erhu(S.lead, tune(HEAD, t, beat, 'min', { v: 0.55, legato: 1 }), { gain: 1.1 });
  for (const [b, n, v] of [[-0.4, 'D4', 0.28], [0, 'A3', 0.22], [2.5, 'F4', 0.2], [3.5, 'A4', 0.17], [4, 'D4', 0.25], [5, 'F4', 0.2], [7, 'A4', 0.2], [7.5, 'D5', 0.18]]) zheng(t + b * beat, n, v, { pan: b % 2 ? 0.35 : -0.35 });
  pad(t, 4 * beat, 'D3 A3', 0.2, { attack: 2.2, cutoff: 1600 });
  pad(t + 4 * beat, 2 * beat, 'D3 Bb3 F4', 0.25, { attack: 0.9, cutoff: 2200 });
  pad(t + 6 * beat, whole - t - 6 * beat, 'C3 C4 E4 G4', 0.34, { attack: 0.7, swell: true, cutoff: 3200 });
  bass(t + 4 * beat, 2 * beat, 'Bb1', 0.26, { attack: 1.0 });
  bass(t + 6 * beat, whole - t - 6 * beat, 'C2', 0.4, { attack: 0.8, swell: true });
  voices(t + 3 * beat, 3 * beat, 'D3 A3', 0.2, { vowel: 'oo', attack: 1.8 });
  voices(t + 6 * beat, whole - t - 6 * beat, 'G3 C4 E4', 0.42, { vowel: 'oh', attack: 1.0, swell: true, release: 0.2 });
  bell(S.bells, t + beat, m('A6'), 0.16, { pan: 0.45, T: 2 });
  // the swell into the whole of him
  roll(whole - 1.5, whole - 0.03, 0.08, 0.6);
  swell(whole, 2.0, 0.6);
  fx.riser(S.hits, whole - 1.8, whole, 0.1, { f0: 180, f1: 3800 });
  gliss(whole - 0.55, 0.5, scaleRun('min', -2, 10), 0.4);
  bigHit(whole, 0.92, { crash: 0.55, decay: 2.0 });
  gong(S.metal, whole, 73.4, 0.65, { T: 6, bloom: 0.5, partials: 42 });
  fx.boom(S.hits, whole, 0.55, { f0: 100, f1: 34, T: 1.8 });
  braam(S.braam, whole, A.t1 - whole, m('D2'), 0.6, { open: 1800, release: 0.5 });
  // majestic: the head of the theme, broad, over Bb - C - (D minor on the cut)
  const left = A.t1 - whole, hb = left / 4;
  const call = [[0, 1, 3], [1, 2, 5], [3, 1, 6]];
  horns(tune(call, whole, hb, 'min', { v: 1 }), 0.95, { bright: 1.3 });
  violins(tune(call, whole, hb, 'min', { shift: 12, v: 0.8 }), 0.85);
  pad(whole, 2 * hb, 'Bb3 D4 F4 Bb4 D5', 0.55, { attack: 0.1, width: 1 });
  pad(whole + 2 * hb, 2 * hb, 'C4 F4 G4 C5 D5', 0.6, { attack: 0.08, width: 1, swell: true });
  bass(whole, 2 * hb, 'Bb1', 0.68); bass(whole, 2 * hb, 'Bb2', 0.5);
  bass(whole + 2 * hb, 2 * hb, 'C2', 0.7); bass(whole + 2 * hb, 2 * hb, 'C3', 0.52);
  voices(whole, 2 * hb, 'Bb3 D4 F4 Bb4', 0.7, { attack: 0.15 });
  voices(whole + 2 * hb, 2 * hb, 'C4 F4 G4 C5', 0.75, { attack: 0.15, swell: true, release: 0.3 });
  taiko(S.taiko, whole + 2 * hb, 0.6, { size: 'big' });
  roll(whole + 2.8 * hb, A.t1 - 0.03, 0.2, 0.7);
}

// ================================================================== TAKE 2: dive. Wide air, then the rush
const DIVE_B = 0.5;
{
  const A = sh.dive, t0 = A.t0;
  bigHit(t0, 0.9, { crash: 0.35, decay: 1.8 });
  fx.boom(S.hits, t0, 0.4, { f0: 90, f1: 33, T: 1.4 });
  // wide: the dragon a ribbon beside the falls. Long lines, an ostinato that begins as a whisper
  const wide = rushIn - t0, wb = wide / 8;
  pad(t0, 4 * wb, 'D4 A4 D5 F5', 0.36, { width: 1, attack: 0.15 });
  pad(t0 + 4 * wb, 4 * wb, 'Bb3 F4 Bb4 D5', 0.38, { width: 1, swell: true });
  bass(t0, 4 * wb, 'D2', 0.5); bass(t0 + 4 * wb, 4 * wb, 'Bb1', 0.52);
  voices(t0, 4 * wb, 'D4 A4 D5', 0.45, { vowel: 'ah', attack: 0.2 });
  voices(t0 + 4 * wb, 4 * wb, 'D4 F4 Bb4', 0.45, { vowel: 'oo', attack: 0.8, swell: true });
  dizi(S.lead, tune([[0.4, 2.2, 8], [2.6, 0.4, 9], [3, 1.4, 8], [4.4, 1.2, 7], [5.6, 0.4, 8], [6, 1.8, 10]], t0, wb, 'min', { v: 0.7 }), { gain: 0.75, pan: 0.2 });
  const nq = Math.floor(wide / (DIVE_B / 2));
  for (let i = 4; i < nq; i++) {
    const k = i / nq, r = (t0 + i * DIVE_B / 2) < t0 + 4 * wb ? m('D3') : m('Bb2');
    spic(t0 + i * DIVE_B / 2, r + [0, 7, 12, 7][i % 4], (0.2 + 0.42 * k) * (i % 4 === 0 ? 1.25 : 1), i % 2 ? 0.35 : -0.35);
    if (i % 4 === 0 && k > 0.25) taiko(S.taiko, t0 + i * DIVE_B / 2, 0.2 + 0.35 * k, { size: 'tim', midi: r - 12 });
  }
  roll(rushIn - 1.2, rushIn - 0.04, 0.12, 0.6);
  swell(rushIn, 1.4, 0.5);
  // the rush back in
  bigHit(rushIn, 0.85, { crash: 0.3 });
  const n1 = Math.floor((bridgeDive - rushIn) / DIVE_B);
  groove(rushIn, DIVE_B, n1, { k: 0.62, k1: 0.9, ost: () => m('D3'), until: bridgeDive - 0.08 });
  pad(rushIn, bridgeDive - rushIn, 'A3 D4 F4 A4', 0.42, { swell: true });
  bass(rushIn, bridgeDive - rushIn, 'D2', 0.65, { swell: true });
  voices(rushIn, bridgeDive - rushIn, 'D4 F4 A4', 0.55, { swell: true, attack: 0.3, release: 0.2 });
  const hb = (bridgeDive - rushIn) / 8;
  horns(tune(HEAD, rushIn, hb, 'min', { shift: -12, v: 0.85 }), 0.9);
  // under the bridge: full drive
  bigHit(bridgeDive, 1.0, { crash: 0.55 });
  braam(S.braam, bridgeDive, 1.6, m('D2'), 0.65, { open: 2200 });
  const rest = A.t1 - bridgeDive, n2 = Math.max(4, Math.round(rest / DIVE_B)), db2 = rest / n2;
  const roots = ['D3', 'Bb2', 'C3'];
  groove(bridgeDive, db2, n2, { k: 0.92, k1: 1.0, ost: b => m(roots[Math.min(2, Math.floor(b / (n2 / 3)))]), wood: true });
  [['Bb3 D4 F4 Bb4', 'Bb1'], ['C4 E4 G4 C5', 'C2'], ['A3 D4 F4 A4', 'A1']].forEach(([up, low], j) => {
    const d = rest / 3, t = bridgeDive + j * d;
    pad(t, d, up, 0.46 + j * 0.05, { attack: 0.06, release: 0.2 });
    bass(t, d, low, 0.7);
    voices(t, d, up, 0.55 + j * 0.08, { attack: 0.12, release: 0.2 });
    brass(t, d * 0.92, up.split(' ').slice(0, 2).join(' '), 0.5 + j * 0.07, { swell: true });
  });
  horns(tune(ANSWER.slice(0, 4), bridgeDive, rest / 4, 'min', { first: 8, v: 0.9, shift: -12 }), 0.95, { bright: 1.3 });
  violins(tune(ANSWER.slice(0, 4), bridgeDive, rest / 4, 'min', { first: 8, v: 0.75 }), 0.85);
  scaleRun('min', 5, 14).forEach((n, i) => strings(S.strings, A.t1 - 1.25 + i * 0.12, 0.13, n, 0.3 + i * 0.045, { attack: 0.015, release: 0.1, voices: 6, cutoff: 6500 }));
  roll(A.t1 - 1.5, A.t1 - 0.03, 0.2, 0.85);
  swell(A.t1, 1.4, 0.65);
  fx.riser(S.hits, A.t1 - 2.2, A.t1, 0.16, { f0: 180, f1: 4600 });
}

// ================================================================== TAKE 3: coil. The theme, whole and soaring
{
  const A = sh.coil, t0 = A.t0;
  bigHit(t0, 1.0, { crash: 0.7, decay: 2.2 });
  taiko(S.taiko, t0, 0.9, { size: 'tim', midi: m('D2') });
  gong(S.metal, t0, 98, 0.6, { T: 6, bloom: 0.5, partials: 40 });
  braam(S.braam, t0, 1.8, m('D2'), 0.65, { open: 1700, release: 0.8 });
  fx.boom(S.hits, t0, 0.55, { f0: 105, f1: 31, T: 1.8 });
  const start = t0 + 1.1, beat = Math.min(0.8, (A.t1 - 1.6 - start) / 14);
  pad(t0, start - t0, 'A3 D4 A4', 0.4, { attack: 0.05 });
  const CH = [[0, 4, 'D2', 'D4 F4 A4 D5'], [4, 8, 'Bb1', 'D4 F4 Bb4 D5'], [8, 10, 'F2', 'C4 F4 A4 C5'], [10, 12, 'C2', 'C4 E4 G4 C5'], [12, 14, 'D2', 'D4 F4 A4 D5']];
  CH.forEach(([a, b, low, up], k) => {
    const t = start + a * beat, d = (b - a) * beat, notes = ms(up);
    pad(t, d, up, 0.46, { width: 1, attack: 0.18 });
    bass(t, d, low, 0.7); strings(S.strings, t, d, m(low) + 12, 0.5, { attack: 0.1, release: 0.3, width: 0.5, cutoff: 1300 });
    voices(t, d, up, k < 2 ? 0.74 : 0.82, { attack: 0.25, release: 0.45, singers: 6 });
    brass(t, d * 0.96, `${low.slice(0, -1)}${+low.slice(-1) + 1}`, 0.45, { swell: true });
    for (let i = 0; i < (b - a) * 3; i++) { const j = i % 8 < 4 ? i % 4 : 3 - (i % 4); zheng(t + i * beat / 3, notes[j] + (i % 8 >= 4 ? 12 : 0), 0.26 + (i % 3 ? 0 : 0.1), { pan: -0.55 + j * 0.35, t60: 1.5, vib: 0 }); }
    taiko(S.taiko, t, 0.75, { size: 'big', pan: k % 2 ? 0.2 : -0.2 });
    taiko(S.taiko, t + 1.5 * beat, 0.36, { size: 'med', pan: -0.4 });
    taiko(S.taiko, t + d - 0.5 * beat, 0.3, { size: 'small', pan: 0.4 });
    bell(S.bells, t, notes[3] + 12, 0.2, { pan: k % 2 ? 0.5 : -0.5 });
  });
  const th = tune([...HEAD, [8, 1.5, 9], [9.5, 0.5, 8], [10, 1, 7], [11, 1, 6], [12, 2, 5]], start, beat, 'min', { v: 1 });
  horns(th.map(n => ({ ...n, m: n.m - 12 })), 0.98, { players: 5, bright: 1.3 });
  violins(th, 0.82, { voices: 10 });
  erhu(S.lead, th.map(n => ({ ...n, v: 0.8 })), { gain: 0.85 });
  for (const b of [4, 8, 12]) { cymbal(S.metal, start + b * beat, 0.3, { type: 'crash', decay: 1.2 }); }
  chimeFall(start + 4 * beat, 6 * beat, 14, 0.05, 61);          // the pagoda's own wind bells as we wheel round it
  // the dragon calls as it bursts from the arch
  dc.growl(S.creature, coilCall - 0.1, { dur: 1.9, base: 78, vel: 1.0, pan: screenPan(coilCall, C.spineAt(row(coilCall).w, 0).p), open: 0.95, seed: 7 });
  // the face sweeps by, close
  dc.growl(S.creature, faceSweep - 0.5, { dur: 1.7, base: 52, vel: 0.9, pan: -0.15, open: 0.35, seed: 9 });
  fx.whoosh(S.rush, faceSweep + 0.15, { dur: 2.0, f0: 1500, f1: 150, gain: 0.7, pan0: -0.35, pan1: 0.6, low: 1.8, seed: 42 });
  taiko(S.taiko, faceSweep, 0.7, { size: 'tim', midi: m('A1') });
  chimeFall(faceSweep - 0.2, 1.6, 16, 0.13);
  // down to the lantern streets
  const after = start + 14 * beat, d = A.t1 - after;
  pad(after, d, 'A3 C#4 E4 A4', 0.46, { swell: true, release: 0.1 });
  bass(after, d, 'A1', 0.72, { swell: true });
  voices(after, d, 'A3 C#4 E4', 0.6, { swell: true, attack: 0.1, release: 0.15 });
  groove(after, d / 4, 4, { k: 0.5, k1: 0.9, ost: () => m('A2'), drums: false });
  roll(after, A.t1 - 0.03, 0.2, 0.9);
  swell(A.t1, 1.3, 0.7);
  fx.riser(S.hits, A.t1 - 1.7, A.t1, 0.14, { f0: 160, f1: 4200 });
}

// ================================================================== TAKE 4: canyon. Chase, frozen instant, snap, roar
const stopA = slowIn - 0.3, stopB = slowIn + 0.36;
{
  const A = sh.canyon, t0 = A.t0;
  bigHit(t0, 0.95, { crash: 0.45 });
  brass(t0, 0.4, 'D2 A2 D3 F3', 0.85, { attack: 0.03 });
  const n = Math.max(8, Math.round((slowIn - t0) / 0.44)), beat = (slowIn - t0) / n;
  groove(t0, beat, n, { k: 0.88, k1: 1.0, ost: b => m(b < n * 0.5 ? 'D3' : b < n * 0.75 ? 'F3' : 'G3'), wood: true, until: stopA + 0.1 });
  pad(t0, n * 0.5 * beat, 'A3 D4 F4', 0.4); bass(t0, n * 0.5 * beat, 'D2', 0.6);
  pad(t0 + n * 0.5 * beat, stopB - t0 - n * 0.5 * beat, 'Bb3 D4 G4', 0.46, { swell: true }); bass(t0 + n * 0.5 * beat, stopB - t0 - n * 0.5 * beat, 'G1', 0.65);
  // pipa runs and a dizi darting over the rooftops
  const run = ms('D5 F5 G5 A5 C6 A5 G5 F5 D5 C5 D5 F5 G5 F5 D5 C5');
  for (let i = 0; i < n * 2; i++) { const t = t0 + i * beat / 2; if (t < stopA) pluck(S.pluck, t, run[i % 16], i % 4 === 0 ? 0.46 : 0.3, { pan: 0.38, t60: 0.55, bright: 0.72, pick: 0.11, vib: 0 }); }
  dizi(S.lead, [[0, 0.9, 'A5'], [1, 0.45, 'C6'], [1.5, 1.4, 'D6'], [3, 0.45, 'C6'], [3.5, 0.45, 'A5'], [4, 0.9, 'G5'], [5, 0.9, 'A5'], [6, 1.5, 'D5']].map(([b, d, nn]) => ({ t: t0 + 0.2 + b * beat, d: d * beat, m: m(nn), v: 0.8 })), { gain: 0.8 });
  tremolo(S.pluck, t0 + (n - 4) * beat, 3 * beat, m('D5'), 0.26, { pan: -0.45, crescendo: true });
  // ---- inside the frozen instant: everything on stems that time does not stop
  const held = snap - slowIn;
  fx.boom(S.slow, slowIn, 0.5, { f0: 140, f1: 28, T: 2.2 });
  dc.slide(S.slow, slowIn - 0.12, 1.1, m('D4'), m('D2') - 4, 0.55, { cutoff: 1300, pow: 0.6 });
  dc.drone(S.slow, slowIn + 0.1, held - 0.35, mtof(m('Bb1')), 0.55, { attack: 0.5, release: 0.3, grit: 0.06 });
  choir(S.slow, slowIn + 0.15, held - 0.35, ms('Bb3 D4 E4 A4'), 0.42, { vowel: 'oo', attack: 0.8, release: 0.35 });
  strings(S.slow, slowIn + 0.3, held - 0.5, m('E6'), 0.09, { attack: 1.0, release: 0.4, vib: 0.002, pan: 0.35, cutoff: 3600 });
  strings(S.slow, slowIn + 0.5, held - 0.7, m('A5'), 0.12, { attack: 1.0, release: 0.4, vib: 0.002, pan: -0.35, cutoff: 3400 });
  dc.shimmer(S.slow, slowIn + 0.1, snap - 0.1, 0.4, ms('E6 A6 Bb6 D7'), { pow: 0.7, tail: 0.5, sparkle: 0.5 });
  // the theme's first three notes, time-stretched
  const k = Math.max(0.4, (held - 0.9) / 4.2);
  erhu(S.slow, [[0, 1, 3], [1, 2, 5], [3, 1.1, 6]].map(([b, d, g]) => ({ t: slowIn + 0.5 + b * k, d: d * k, m: pent(g, 'min'), v: 0.62 })), { gain: 1.15, pan: 0.15 });
  for (let t = slowIn + 0.45, j = 0; t < snap - 0.5; t += 0.95 - j * 0.03, j++) dc.heartbeat(S.heart, t, 0.78);
  dc.breath(S.slow, slowIn + 0.7, Math.max(0.8, held - 1.5), 0.36, { f: 170, throat: 1.8 });
  const r = rng(515);
  for (let j = 0; j < 14; j++) vf.glassPing(S.slow, slowIn + 0.3 + (j + r() * 0.8) * (held - 0.8) / 14, mtof(ms('D7 E7 A7 Bb6')[Math.floor(r() * 4)]), 0.035 + 0.05 * r(), r() * 1.6 - 0.8, 0.3 + 0.3 * r());
  // ---- time rushes back
  dc.slide(S.slow, snap - 0.55, 0.58, m('D2'), m('A4'), 0.55, { cutoff: 3000, pow: 2.2 });
  fx.riser(S.slow, snap - 0.8, snap, 0.26, { f0: 80, f1: 5000, pow: 2.4, tone: 0.2 });
  swell(snap, 0.75, 0.7, S.slow);
  bigHit(snap, 1.0, { crash: 0.75, decay: 1.6 });
  fx.boom(S.hits, snap, 0.75, { f0: 125, f1: 32, T: 1.5 });
  brass(snap, 0.55, 'D2 A2 D3 A3', 0.92, { attack: 0.02 });
  fx.whoosh(S.rush, snap + 0.25, { dur: 1.5, f0: 3400, f1: 190, gain: 0.85, pan0: -0.1, pan1: 0.85, low: 1.9, seed: 51 });
  // the chase again, with the theme's answer riding over the whole serpent
  const left = rCanyon - snap, n2 = Math.max(8, Math.round(left / 0.46)), b2 = left / n2;
  groove(snap, b2, n2, { k: 0.86, k1: 0.96, ost: b => m(b < n2 * 0.25 ? 'D3' : b < n2 * 0.5 ? 'Bb2' : b < n2 * 0.75 ? 'F3' : 'A2'), wood: true, until: rCanyon - 0.45 });
  [['A3 D4 F4 A4', 'D2'], ['Bb3 D4 F4 Bb4', 'Bb1'], ['C4 F4 A4 C5', 'F2'], ['A3 D4 F4 A4', 'A1']].forEach(([up, low], j) => {
    const d = left / 4, t = snap + j * d;
    pad(t, d, up, 0.46, { attack: 0.05, release: 0.2 }); bass(t, d, low, 0.7);
    voices(t, d, up, 0.52 + j * 0.06, { attack: 0.15, release: 0.2 });
  });
  const th = tune(THEME, snap + 0.35, (left - 0.55) / 14, 'min', { v: 0.95 }).slice(0, 10);
  horns(th.map(x => ({ ...x, m: x.m - 12 })), 0.9, { bright: 1.25 });
  violins(th, 0.6);
  // ---- THE ROAR down the street
  dc.breath(S.foley, rCanyon - 0.7, 0.68, 0.75, { inhale: true, f: 420 });
  swell(rCanyon, 1.1, 0.5);
  roll(rCanyon - 1.1, rCanyon - 0.1, 0.2, 0.75);
  const rd = clamp(rCanyonEnd - rCanyon + 0.2, 1.6, 2.6), rp = screenPan(rCanyon, F.CANYON.pos);
  dc.megaRoar(S.roar, rCanyon - 0.04, { dur: rd + 0.2, gain: 0.75, base: 94, seed: 5, open: 0.2 });
  fx.roar(S.roar, rCanyon, { dur: rd, gain: 0.82, base: 90, seed: 19 });
  bigHit(rCanyon, 1.0, { crash: 0.5 });
  fx.boom(S.hits, rCanyon, 0.45, { f0: 115, f1: 31, T: 1.4 });
  gong(S.metal, rCanyon, 110, 0.4, { T: 3.5, partials: 30 });
  braam(S.braam, rCanyon, rd - 0.3, m('A1'), 0.75, { open: 2400 });
  brass(rCanyon, rd - 0.2, 'A1 E2 A2 C#3', 0.7, { attack: 0.05, release: 0.2 });
  voices(rCanyon, rd - 0.2, 'A3 C#4 E4 A4', 0.7, { attack: 0.1, release: 0.25 });
  bass(rCanyon, rd, 'A1', 0.7, { attack: 0.03 });
  fx.whoosh(S.rush, rCanyon + 0.5, { dur: 1.4, f0: 3800, f1: 240, gain: 0.45, pan0: rp, pan1: -rp, low: 1.5, seed: 52 });
  // surging at the water gate
  const g0 = rCanyon + rd, gd = A.t1 - g0;
  if (gd > 0.5) {
    groove(g0 - 0.2, (gd + 0.2) / 4, 4, { k: 0.7, k1: 1.0, ost: () => m('A2') });
    pad(g0 - 0.1, gd + 0.1, 'A3 D4 E4 A4', 0.5, { swell: true, release: 0.08, tremolo: 0.3 });
    bass(g0 - 0.1, gd, 'A1', 0.72, { swell: true });
    voices(g0, gd, 'A3 D4 E4 A4', 0.65, { swell: true, attack: 0.2, release: 0.1 });
    fx.riser(S.hits, g0 - 0.1, A.t1, 0.18, { f0: 200, f1: 4800 });
    roll(g0 + gd * 0.3, A.t1 - 0.03, 0.3, 0.9);
    swell(A.t1, 1.2, 0.65);
  }
}

// ================================================================== TAKE 5: harbour. The gate bursts, the splash, one voice over water
{
  const A = sh.harbour, X = A.t0;
  // the gate bursts open and he comes out of it
  bigHit(X, 1.0, { crash: 0.7, decay: 2.0 });
  vf.subDrop(S.hits, X, { vel: 0.55, f0: 125, f1: 30, T: 1.2 });
  fx.thoom(S.rush, X, 0.55, 58);
  vf.airRipple(S.rush, X - 0.02, X + 0.4, { vel: 0.55, seed: 85, tail: 1.1 });
  braam(S.braam, X, 1.4, m('A1'), 0.8, { open: 2600 });
  dc.growl(S.creature, X + 0.15, { dur: 2.1, base: 72, vel: 1.1, pan: 0, open: 0.9, seed: 13 });
  // a held dominant, rising as he plunges at the lens
  const fall = splashT - X;
  for (const nn of ['A3', 'E4', 'A4', 'C#5']) strings(S.strings, X + 0.1, fall - 0.15, m(nn), 0.5, { attack: 0.3, release: 0.1, voices: 7, tremolo: 0.35, swell: true });
  bass(X, fall, 'A1', 0.62, { swell: true });
  voices(X + 0.2, fall - 0.25, 'A3 C#4 E4 A4', 0.7, { swell: true, attack: 0.4, release: 0.12 });
  horns([{ t: X + 0.4, d: fall * 0.4, m: m('E4'), v: 0.8 }, { t: X + 0.4 + fall * 0.42, d: fall * 0.38, m: m('A4'), v: 1 }], 0.85, { bright: 1.3 });
  roll(X + 0.5, splashT - 0.04, 0.15, 0.85);
  gliss(splashT - 0.55, 0.5, scaleRun('min', -2, 13), 0.46, { t60: 1.8 });
  swell(splashT, 1.4, 0.65);
  // SPLASH
  fx.splash(S.water, splashT, 2.3, 0, 82);
  fx.splash(S.water, splashT + 0.12, 1.4, -0.5, 83);
  fx.splash(S.water, splashT + 0.3, 1.1, 0.55, 84);
  fx.boom(S.hits, splashT, 0.9, { f0: 120, f1: 29, T: 2.0 });
  bigHit(splashT, 0.85, { crash: 0.6, decay: 1.8 });
  gong(S.metal, splashT, 87.3, 0.45, { T: 6, bloom: 0.6, partials: 36 });
  // the song over the water: the theme in F, one erhu, zheng ripples, the strings joining it
  const F4 = m('F4'), start = splashT + 1.0, beat = (bridgeMoon - 0.1 - start) / 15.5;
  const CH = [[0, 4, 'F2', 'C4 F4 A4', 'F3 C4 F4 G4 A4 C5'], [4, 8, 'D2', 'A3 D4 F4', 'D3 A3 D4 F4 A4 D5'], [8, 12, 'Bb1', 'Bb3 D4 F4', 'Bb2 F3 Bb3 D4 F4 Bb4'], [12, 16, 'F2', 'A3 C4 F4', 'F3 A3 C4 F4 A4 C5']];
  CH.forEach(([a, b, low, up, arp], k) => {
    const t = start + a * beat, d = (b - a) * beat * (k === 3 ? 0.97 : 1), notes = ms(arp);
    pad(t, d, up, 0.22 + k * 0.07, { width: 1, attack: 0.8, release: 0.9, swell: k === 3 });
    bass(t, d, low, 0.34 + k * 0.1, { attack: 0.3, release: 0.8 });
    for (let i = 0; i < 12; i++) { const j = i < 6 ? i : 11 - i; zheng(t + i * (b - a) * beat / 12, notes[j] + (k < 2 ? 12 : 0), 0.2 + (i % 3 ? 0 : 0.07), { pan: -0.55 + j * 0.22, t60: 2.0 }); }
    if (k >= 1) voices(t, d, up, 0.16 + k * 0.13, { vowel: k < 3 ? 'oo' : 'ah', attack: 1.0, release: 0.9, swell: k === 3 });
    bell(S.bells, t, notes[3] + 24, 0.14, { pan: k % 2 ? 0.55 : -0.55, T: 2.4 });
  });
  const th = tune([...HEAD, ...ANSWER.slice(0, 4), [12, 3.4, 5]], start, beat, 'maj', { v: 0.92, root: F4, legato: 1 });
  erhu(S.lead, th, { gain: 1.45 });
  violins(th.slice(6).map(x => ({ ...x, m: x.m, v: 0.55 })), 0.8, { attack: 0.18, release: 0.5, pan: 0.3 });
  horns(tune(ANSWER.slice(0, 4), start, beat, 'maj', { v: 0.6, root: F4, shift: -12 }), 0.7, { attack: 0.25, bright: 0.85 });
  dizi(S.lead, tune([[5.2, 0.4, 10], [5.6, 0.4, 11], [6, 1.6, 12], [13, 0.5, 9], [13.5, 0.5, 10], [14, 1.8, 8]], start, beat, 'maj', { v: 0.5, root: F4, shift: -12 }), { gain: 0.6, pan: -0.35 });
  // cellos answer from below
  for (const [b, d, nn] of [[2, 2, 'A3'], [6, 2, 'F3'], [10, 2, 'D3'], [13, 2.5, 'A3']]) strings(S.strings, start + b * beat, d * beat, m(nn), 0.34, { attack: 0.35, release: 0.6, pan: 0.45, voices: 7, vib: 0.0055, cutoff: 2400 });
  // building toward the moon bridge and the sun
  for (let b = 8; b < 12; b += 2) taiko(S.taiko, start + b * beat, 0.24 + (b - 8) * 0.05, { size: 'tim', midi: m('Bb1') });
  for (let b = 12; b < 15.5; b += 1) taiko(S.taiko, start + b * beat, 0.3 + (b - 12) * 0.12, { size: 'big', pan: b % 2 ? 0.25 : -0.25 });
  dc.breath(S.foley, start + 9.5 * beat, 1.5, 0.42, { f: 250, throat: 1.3 });
  fx.splash(S.water, X + sh.harbour.len * 0.6, 0.55, -0.4, 91);
  fx.crane(S.amb, start + 3 * beat, -0.65, 0.16, 4);
  roll(bridgeMoon - 1.4, bridgeMoon - 0.04, 0.12, 0.7);
  swell(bridgeMoon, 1.5, 0.55);
  bigHit(bridgeMoon, 0.75, { crash: 0.3 });
  const d = A.t1 - bridgeMoon;
  pad(bridgeMoon, d, 'A3 D4 E4 A4', 0.46, { swell: true, release: 0.1, attack: 0.05 });
  bass(bridgeMoon, d, 'A1', 0.65, { swell: true });
  voices(bridgeMoon, d, 'A3 D4 E4', 0.55, { swell: true, attack: 0.1, release: 0.15 });
  gliss(A.t1 - 0.6, 0.55, scaleRun('min', 0, 12), 0.4);
  roll(bridgeMoon + 0.2, A.t1 - 0.03, 0.2, 0.75);
}

// ================================================================== TAKE 6: ascent. Into the sun, then straight up
{
  const A = sh.ascent, t0 = A.t0;
  bigHit(t0, 0.82, { crash: 0.25 });
  // low over the water towards him: a held breath that fills
  const d = climb - t0, nq = Math.max(8, Math.round(d / 0.25));
  for (let i = 0; i < nq; i++) {
    const k = i / nq;
    spic(t0 + i * d / nq, m('D3') + [0, 7, 12, 7, 0, 10, 12, 7][i % 8], (0.24 + 0.42 * k) * (i % 4 === 0 ? 1.25 : 1), i % 2 ? 0.4 : -0.4);
    if (i % 4 === 0) taiko(S.taiko, t0 + i * d / nq, 0.2 + 0.4 * k, { size: 'tim', midi: m('D2') });
  }
  pad(t0, d, 'D4 F4 A4', 0.34, { swell: true, release: 0.1 }); bass(t0, d, 'D2', 0.55, { swell: true });
  horns([{ t: t0 + d * 0.1, d: d * 0.42, m: m('A3'), v: 0.7 }, { t: t0 + d * 0.55, d: d * 0.43, m: m('D4'), v: 0.9 }], 0.85, { swell: true });
  voices(t0, d, 'D4 A4', 0.42, { vowel: 'oh', swell: true, attack: 0.6, release: 0.15 });
  roll(climb - 1.3, climb - 0.04, 0.15, 0.85);
  swell(climb, 1.3, 0.65);
  fx.riser(S.hits, climb - 1.6, climb, 0.14, { f0: 150, f1: 3600 });
  // straight up: a ladder of rising chords, each with the theme's leap
  const up = cloudT - climb;
  const STEPS = [['D2', 'D3', 'D4 F4 A4', 'A3 D4'], ['F2', 'F3', 'F4 A4 C5', 'C4 F4'], ['G2', 'G3', 'G4 Bb4 D5', 'D4 G4'], ['Bb1', 'Bb2', 'F4 Bb4 D5 F5', 'F3 Bb3'], ['C2', 'C3', 'G4 C5 E5 G5', 'G3 C4'], ['D2', 'D3', 'A4 D5 F5 A5', 'A3 D4']];
  const L = up / STEPS.length;
  bigHit(climb, 1.0, { crash: 0.55 });
  fx.boom(S.hits, climb, 0.5, { f0: 110, f1: 31, T: 1.3 });
  // off the sea in a column of spray
  fx.splash(S.water, climb, 2.0, 0, 120);
  fx.splash(S.water, climb + 0.25, 1.2, -0.45, 121);
  fx.splash(S.water, climb + 0.55, 0.9, 0.5, 122);
  fx.whoosh(S.rush, climb + 0.5, { dur: 2.2, f0: 500, f1: 3000, gain: 0.55, pan0: -0.2, pan1: 0.2, low: 1.6, seed: 123 });
  STEPS.forEach(([low, ost, chord, call], k) => {
    const t = climb + k * L, v = 0.46 + k * 0.07, notes = ms(chord);
    const n = Math.max(8, Math.round(L / 0.115));
    for (let i = 0; i < n; i++) {
      spic(t + i * L / n, m(ost) + [0, 7, 12, 7][i % 4] + (i >= n / 2 ? 12 : 0), (i % 4 === 0 ? 0.68 : 0.46) * (0.85 + k * 0.06), i % 2 ? 0.5 : -0.5);
    }
    pad(t, L, chord, v * 0.8, { swell: true, attack: 0.05, release: 0.15 });
    bass(t, L, low, 0.7);
    voices(t, L, chord, v + 0.12, { attack: 0.12, release: 0.2, swell: true });
    braam(S.braam, t, L * 0.9, m(low), 0.36 + k * 0.08, { open: 900 + k * 450, release: 0.12 });
    horns([{ t, d: L * 0.42, m: ms(call)[0], v }, { t: t + L * 0.45, d: L * 0.52, m: ms(call)[1], v: v + 0.15 }], 1, { bright: 1.25 });
    scaleRun('min', 3 + k * 2, 8 + k * 2).forEach((nn, i) => strings(S.strings, t + L * 0.45 + i * L * 0.09, L * 0.1, nn, 0.3 + k * 0.05, { attack: 0.015, release: 0.08, voices: 6, cutoff: 6500, pan: -0.4 + i * 0.16 }));
    tremolo(S.pluck, t, L * 0.9, notes[notes.length - 1], 0.13 + k * 0.022, { pan: 0.45, crescendo: true });
    for (let i = 0; i < 4; i++) taiko(S.taiko, t + i * L / 4, (i ? 0.3 : 0.72) + k * 0.05, { size: i ? 'med' : 'big', pan: i % 2 ? 0.35 : -0.25 });
  });
  // far off beside the falls, tiny and climbing: the theme's leap, high and open
  if (wideT != null) {
    const w0 = wideT - 1.7;
    const leap = [[0, 0.75, 'A5'], [0.75, 1.4, 'D6'], [2.15, 0.55, 'C6'], [2.7, 1.0, 'D6']].map(([a, l, nn]) => ({ t: w0 + a, d: l, m: m(nn), v: 0.95 }));
    violins(leap, 0.75, { voices: 9, attack: 0.1, release: 0.3, cutoff: 7000 });
    erhu(S.lead, leap, { gain: 1.0, octaveUp: false });
    horns(leap.map(x => ({ ...x, m: x.m - 12 })), 0.8, { players: 5, bright: 1.25 });
    gong(S.metal, w0 + 0.75, 146.8, 0.3, { T: 3, partials: 24 });
    chimeFall(w0 + 0.8, 2.4, 12);
  }
  // into the cloud: the dominant, everything, and the top line climbing until it is cut
  const c = cloudT, cd = HUSH + 0.35 - c;
  if (cd > 0.6) {
    bigHit(c, 1.0, { crash: 0.75, decay: 2.2 });
    gong(S.metal, c, 110, 0.55, { T: 4, bloom: 0.4, partials: 36 });
    pad(c, cd, 'A3 C#4 E4 A4 E5', 0.72, { swell: true, width: 1, release: 0.15, attack: 0.04 });
    bass(c, cd, 'A1', 0.82); bass(c, cd, 'A2', 0.6, { swell: true });
    voices(c, cd, 'A3 C#4 E4 A4 C#5 E5', 0.92, { attack: 0.1, release: 0.15, swell: true, singers: 6 });
    brass(c, cd, 'A2 E3 A3', 0.78, { swell: true, bright: 1.2 });
    const top = [['E5', 0, 0.3], ['A5', 0.3, 0.3], ['C#6', 0.6, 0.18], ['E6', 0.78, 0.22]].map(([nn, a, l]) => ({ t: c + a * cd, d: l * cd, m: m(nn), v: 0.85 + a * 0.25 }));
    violins(top, 0.85, { attack: 0.05, release: 0.1, voices: 9 });
    horns(top.map(x => ({ ...x, m: x.m - 12 })), 0.9, { bright: 1.4 });
    braam(S.braam, c, cd, m('A1'), 0.95, { open: 3400, release: 0.1 });
    roll(c, HUSH, 0.4, 1.0);
    swell(HUSH + 0.1, 1.8, 0.8);
  }
  fx.cloudRush(S.rush, cloudT - 0.3, HUSH + 0.4, 0.5);
}

// ================================================================== TAKE 7: emptiness, the eyes, the breath in, THE ROAR
{
  const R = R0 - 0.03;
  dc.drone(S.rumble, HUSH + 0.35, R - HUSH - 0.45, mtof(m('D1')), 0.34, { attack: 0.9, release: 0.1, grit: 0 });
  const dk = darkT ?? HUSH + 0.4;
  dc.heartbeat(S.heart, dk, 0.5);                       // in the dark, one heartbeat
  if (R - dk > 2) dc.heartbeat(S.heart, dk + 1.05, 0.42);
  strings(S.slow, HUSH + 0.6, R - HUSH - 0.9, m('D6'), 0.05, { attack: 1.1, release: 0.15, vib: 0.002, cutoff: 4000 });
  zheng(HUSH + 0.75, 'D6', 0.16, { pan: 0.3, t60: 3 });
  // the eyes
  dc.shimmer(S.bells, eyeSnap - 0.25, eyeSnap + 0.04, 0.5, ms('D7 E7 A7'), { tail: 0.9, sparkle: 0 });
  bell(S.bells, eyeSnap, m('D6'), 0.42, { pan: -0.3, T: 1.5 });
  fx.boom(S.slow, eyeSnap, 0.3, { f0: 62, f1: 29, T: 1.0 });
  // the great breath in
  dc.breath(S.slow, R0 - 1.1, 1.06, 1.25, { inhale: true, f: 290, throat: 1.0 });
  swell(R - 0.02, 0.7, 0.38, S.slow);
  fx.riser(S.slow, R0 - 0.9, R - 0.02, 0.1, { f0: 90, f1: 1400, pow: 2.4 });
  // THE ROAR
  const dur = clamp(R1 - R + 0.9, 3.8, 4.8);
  dc.megaRoar(S.roar, R, { dur, gain: 0.8, base: 76, seed: 31, open: 0.15 });
  fx.roar(S.roar, R + 0.02, { dur: dur - 0.4, gain: 0.45, base: 82, seed: 31 });
  fx.boom(S.hits, R, 0.72, { f0: 125, f1: 27, T: 3.0 });
  taiko(S.taiko, R, 1.0, { size: 'tim', midi: m('D2') });
  taiko(S.taiko, R + 0.012, 1.0, { size: 'big' });
  cymbal(S.metal, R, 0.65, { type: 'crash', decay: 2.0 });
  gong(S.metal, R, 55, 0.9, { T: 7, bloom: 0.5, partials: 42 });
  const hold = sh.pullback.t0 + 0.8 - R;
  braam(S.braam, R, hold - 0.4, m('D2'), 0.8, { open: 1500, release: 1.0 });
  brass(R, hold, 'D2 A2 D3', 0.74, { attack: 0.08, release: 0.8, players: 4 });
  bass(R, hold, 'D2', 0.68, { attack: 0.03, release: 0.8 });
  voices(R + 0.1, hold, 'D3 A3 D4', 0.55, { vowel: 'oh', attack: 0.3, release: 1.0 });
  fx.whoosh(S.rush, R + 0.5, { dur: 2.4, f0: 5000, f1: 260, gain: 0.5, pan0: 0, pan1: 0, low: 1.6, seed: 112 });
  // echoes rolling back off the sky
  const i0 = Math.round(R * SR), len = Math.round(dur * SR);
  for (const [delay, g, pan] of [[0.46, 0.2, -0.8], [0.93, 0.13, 0.8], [1.55, 0.08, -0.4]]) {
    const out = new Float32Array(len), lp = new Biquad().lp(1500, 0.6);
    for (let i = 0; i < len && i0 + i < N; i++) out[i] = lp.p((S.roar.L[i0 + i] + S.roar.R[i0 + i]) * 0.5);
    mix(S.amb, out, R + delay, g, pan);
  }
}

// ================================================================== TAKE 8: pull back, the city. The theme in D major
{
  // gathering: from the roar's end to the downbeat, over the dominant
  const g0 = sh.pullback.t0 + 0.7, d = T0 - g0, hb = d / 4;
  const CH = [[0, 1.5, 'Bb1', 'Bb3 D4 F4', 0.3], [1.5, 3, 'G1', 'B3 D4 G4', 0.4], [3, 4, 'A1', 'A3 C#4 E4 A4', 0.58]];
  CH.forEach(([a, b, low, up, v], k) => {
    const t = g0 + a * hb, l = (b - a) * hb;
    pad(t, l, up, v, { swell: true, attack: k ? 0.1 : 0.9, release: 0.2 });
    bass(t, l, low, v + 0.14, { attack: k ? 0.08 : 0.8 });
    voices(t, l, up, v + 0.1, { vowel: k ? 'ah' : 'oo', attack: k ? 0.2 : 1.0, release: 0.25, swell: true });
  });
  horns([{ t: g0 + hb, d: hb * 1.4, m: m('D4'), v: 0.7 }, { t: g0 + hb * 2.5, d: hb * 1.1, m: m('E4'), v: 0.85 }], 0.8, { swell: true });
  dizi(S.lead, [[0.5, 0.3, 'D6'], [0.85, 0.3, 'E6'], [1.2, 1.2, 'F#6'], [2.5, 0.6, 'E6']].map(([b, l, nn]) => ({ t: g0 + b * hb, d: l * hb, m: m(nn), v: 0.5 })), { gain: 0.5, pan: 0.35 });
  gliss(g0 + hb * 1.5, 0.7, scaleRun('maj', -3, 8), 0.34);
  gliss(g0 + hb * 2.8, 0.65, scaleRun('maj', 0, 11), 0.42);
  gliss(T0 - 0.55, 0.52, scaleRun('maj', -2, 13), 0.55);
  scaleRun('maj', 5, 12).forEach((nn, i) => strings(S.strings, T0 - 0.62 + i * 0.077, 0.09, nn, 0.28 + i * 0.055, { attack: 0.012, release: 0.1, voices: 6, cutoff: 7500, pan: -0.2 }));
  // the theme's pickup: the A on its own
  horns([{ t: T0 - B8 * 0.9, d: B8 * 0.85, m: m('E4'), v: 0.7 }], 0.8);
  roll(T0 - 1.9, T0 - 0.04, 0.08, 0.9);
  swell(T0, 2.4, 0.9);
  fx.riser(S.hits, T0 - 1.8, T0, 0.13, { f0: 220, f1: 5200 });

  // ---- THE THEME, whole
  const Bt = b => T0 + b * B8;
  const tutti = (t, dur, low, mid, ch, vel, rel = 0.45) => {
    ms(low).forEach(n => strings(S.strings, t, dur, n, 0.8 * vel, { attack: 0.05, release: rel, width: 0.35, cutoff: 1100 }));
    ms(mid).forEach((n, i) => strings(S.strings, t, dur, n, 0.55 * vel, { attack: 0.08, release: rel, voices: 8, width: 1, pan: (i / 4 - 0.5) * 0.9 }));
    voices(t, dur, ch, 0.98 * vel, { attack: 0.1, release: rel + 0.3, singers: 6 });
    ms(low).forEach(n => horn(S.brass, t, dur * 0.97, n + 12, 0.6 * vel, { players: 3, attack: 0.05, release: rel * 0.7, bright: 1.05 }));
  };
  const CHT = [[0, 4, 'D2 A2', 'D4 F#4 A4 D5 F#5', 'D3 A3 D4 F#4 A4', 0.96, 'D4 F#4 A4 D5 F#5 A5'],
    [4, 8, 'B1 F#2', 'D4 F#4 B4 D5 F#5', 'B3 D4 F#4 B4', 0.94, 'D4 F#4 B4 D5 F#5 B5'],
    [8, 10, 'G1 D2', 'D4 G4 B4 D5 G5', 'G3 B3 D4 G4 B4', 0.98, 'D4 G4 B4 D5 G5 B5'],
    [10, 12, 'A1 E2', 'E4 A4 C#5 E5 A5', 'A3 C#4 E4 A4 C#5', 1.02, 'E4 A4 C#5 E5 A5 C#6']];
  CHT.forEach(([a, b, low, mid, ch, vel, arp], k) => {
    tutti(Bt(a), (b - a) * B8, low, mid, ch, vel, k === 3 ? 0.2 : 0.45);
    const notes = ms(arp), n = (b - a) * 4;
    for (let i = 0; i < n; i++) { const j = i % 12 < 6 ? i % 6 : 5 - (i % 6); zheng(Bt(a) + i * B8 / 4, notes[j], 0.24 + (i % 4 ? 0 : 0.08), { pan: -0.55 + j * 0.22, t60: 1.6, vib: 0 }); }
    bell(S.bells, Bt(a), notes[3] + 12, 0.34, { pan: k % 2 ? 0.45 : -0.45, T: 2.6 });
  });
  bigHit(T0, 1.0, { crash: 0.85, decay: 2.4 });
  taiko(S.taiko, T0, 0.95, { size: 'tim', midi: m('D2') });
  gong(S.metal, T0, 73.4, 0.85, { T: 8, bloom: 0.6, partials: 44 });
  fx.boom(S.hits, T0, 0.72, { f0: 112, f1: 36.7, T: 2.4 });
  bronze(S.temple, T0, m('D3'), 0.85, { pan: -0.1, T: 4, major: true });
  braam(S.braam, T0, 4 * B8, m('D2'), 0.55, { open: 2000, release: 0.9 });
  for (const [b, size, v] of [[1.5, 'med', 0.45], [2, 'big', 0.7], [3.5, 'med', 0.45], [4, 'big', 0.86], [5.5, 'med', 0.45], [6, 'big', 0.76], [7, 'med', 0.5], [7.5, 'med', 0.55], [8, 'big', 0.9], [9, 'big', 0.6], [9.5, 'med', 0.5], [10, 'big', 0.9], [11, 'big', 0.75]]) taiko(S.taiko, Bt(b), v, { size, pan: size === 'med' ? 0.35 : -0.1 });
  for (const b of [4, 8]) cymbal(S.metal, Bt(b), 0.45, { type: 'crash', decay: 1.4 });
  const th = tune(THEME.slice(0, -1).concat([[12, 5.4, 10]]), T0, B8, 'maj', { v: 1, legato: 0.99 });
  // the last long note fills what is left of the film
  th[th.length - 1].d = DUR - finalT - 1.9;
  for (const n of th) {
    horn(S.brass, n.t, n.d * 0.96, n.m - 12, 0.9 * n.v, { players: 5, bright: 1.3, width: 0.7, release: n.d > 2 ? 1.5 : 0.3 });
    horn(S.brass, n.t, n.d * 0.93, n.m - 24, 0.46 * n.v, { players: 3, bright: 0.95, release: 0.3 });
    strings(S.strings, n.t, n.d, n.m, 0.88 * n.v, { attack: 0.07, release: n.d > 2 ? 1.7 : 0.35, voices: 9, pan: -0.35, cutoff: 7500, vib: 0.0055 });
    strings(S.strings, n.t, n.d, n.m - 12, 0.6 * n.v, { attack: 0.08, release: n.d > 2 ? 1.7 : 0.35, voices: 7, pan: 0.35, cutoff: 6000, vib: 0.0055 });
  }
  erhu(S.lead, th.map(n => ({ ...n, v: 0.72 })), { gain: 0.75, pan: 0.15 });
  dizi(S.lead, th.slice(0, 10).map(n => ({ ...n, v: 0.55 })), { gain: 0.55, pan: -0.3 });
  // cellos and low horns climb against the melody
  const counter = [[0, 2, 'D4'], [2, 2, 'F#4'], [4, 2, 'B3'], [6, 2, 'D4'], [8, 1, 'B3'], [9, 1, 'D4'], [10, 1, 'E4'], [11, 1, 'G4']].map(([b, l, nn]) => ({ t: Bt(b), d: l * B8 * 0.98, m: m(nn) - 12, v: 1 }));
  violins(counter, 0.6, { attack: 0.1, release: 0.35, voices: 8, pan: 0.5, cutoff: 3400 });
  horns(counter, 0.5, { players: 3, bright: 0.9, attack: 0.1, release: 0.3 });
  roll(Bt(10.5), finalT - 0.04, 0.3, 0.95);
  swell(finalT, 1.3, 0.75);

  // ---- home: the golden chord, and the bell that opened the film
  const left = DUR - finalT;
  bigHit(finalT, 0.92, { crash: 0.55, decay: 2.4 });
  taiko(S.taiko, finalT, 0.9, { size: 'tim', midi: m('D2') });
  gong(S.metal, finalT, 73.4, 0.75, { T: 8, bloom: 0.6, partials: 44 });
  fx.boom(S.hits, finalT, 0.6, { f0: 100, f1: 36.7, T: 2.6 });
  tutti(finalT, left - 2.0, 'D2 A2', 'D4 A4 D5 F#5 A5', 'D3 A3 D4 F#4 A4', 0.92, 1.8);
  braam(S.braam, finalT, left - 2.5, m('D2'), 0.55, { open: 1600, release: 1.6 });
  bronze(S.temple, finalT, m('D3'), 0.95, { pan: -0.15, T: 5, major: true });
  gliss(finalT + 0.05, 1.2, scaleRun('maj', -3, 14), 0.46, { t60: 2.8 });
  for (const [dt, nn, pan] of [[0.7, 'D6', -0.5], [1.15, 'F#6', 0.5], [1.65, 'A6', -0.35], [2.35, 'D7', 0.4], [3.1, 'A6', -0.2]]) bell(S.bells, finalT + dt, m(nn), 0.26, { pan, T: 2.2 });
  bronze(S.temple, DUR - 2.35, m('D3'), 0.75, { pan: 0.1, T: 4, major: true });
  dc.shimmer(S.bells, finalT + 0.4, DUR - 2.0, 0.28, ms('D6 F#6 A6 E7'), { tail: 1.9, pow: 1, sparkle: 0.4 });
  fx.crane(S.amb, Bt(2.5), 0.5, 0.22, 4); fx.crane(S.amb, Bt(6.2), -0.55, 0.2, 5); fx.crane(S.amb, finalT + 1.5, 0.35, 0.22, 6);

}

if (greet != null) {
  dc.growl(S.creature, greet - 0.1, { dur: 2.0, base: 64, vel: 1.0, pan: screenPan(greet, C.spineAt(row(greet).w, 0).p), open: 0.55, seed: 77 });
  chimeFall(lookUs, 1.2, 7, 0.09, 78);
}

// ================================================================== THE CREATURE, ALWAYS PRESENT
{
  const closeness = d => 1 / (1 + Math.pow(d / 26, 1.35));
  const level = t => {
    const c = row(t), b = bodyAt(t);
    const quiet = t > HUSH && t < R0 ? 0.55 : 1;
    const away = c.roar > 0.15 ? 0.15 : t < whole - 0.5 ? 0.62 : 1;
    return { g: (0.1 + 0.9 * closeness(b.headD)) * quiet * away * (t > T0 - 1 ? (lookUs != null && t > lookUs - 0.5 && t < lookUs + 3.2 ? 0.9 : 0.35) : 1), jaw: c.jaw, snarl: c.snarl, pan: b.headPan * 0.9 };
  };
  dc.creature(S.creature, 0.05, DUR - 1.5, level);
  // snarls the picture shows get a voice of their own
  let on = false, last = -9, k = 0;
  const taken = [coilCall, faceSweep, sh.harbour.t0, rCanyon, R0, greet ?? R0];
  for (let t = 0.5; t < DUR - 3; t += 1 / 30) {
    const c = row(t), x = c.jaw + c.snarl * 0.6;
    if (x > 0.42 && !on && t - last > 3 && c.roar < 0.1 && !(t > slowIn && t < snap) && !taken.some(u => Math.abs(u - t) < 2.2)) {
      const b = bodyAt(t + 0.5);
      if (REPORT) console.log('growl at', t.toFixed(2), 'head', b.headD.toFixed(0), 'm');
      dc.growl(S.creature, t - 0.15, { dur: 1.5, base: 50 + (k % 3) * 6, vel: 0.45 + 0.75 * closeness(b.headD), pan: b.headPan, open: 0.45, seed: 60 + k });
      last = t; k++;
    }
    on = x > 0.42;
  }
}

// ================================================================== SOUND THAT FOLLOWS THE LENS
// wind: by the camera's own speed on screen (m per film second)
{
  const keys = [];
  for (let t = 0; t <= DUR + 0.25; t += 0.25) {
    const c = row(Math.min(t, DUR - 0.01));
    let g = clamp(0.08 + c.filmSpeed / 230, 0.08, 1.1);
    if (t < whole) g *= 0.75;
    if (t > HUSH + 0.3 && t < R0) g *= 0.3;
    if (t > T0) g *= 0.4;
    keys.push([t, g]);
  }
  const smoothKeys = keys.map(([t], i) => [t, [-2, -1, 0, 1, 2].reduce((a, d) => a + keys[clamp(i + d, 0, keys.length - 1)][1] * (3 - Math.abs(d)), 0) / 9]);
  fx.wind(S.wind, track, smoothKeys);
  fx.rumble(S.rumble, keys.map(([t]) => { const b = bodyAt(Math.min(t, DUR - 0.05)); return [t, (0.08 + 0.55 / (1 + Math.pow(b.near / 28, 1.3))) * (t > HUSH && t < R0 ? 0.35 : 1) * (t > T0 ? 0.35 : 1)]; }));
}
// the body going by: louder the closer and faster, placed where it is on screen
dc.bodyRush(S.rush, 0, DUR - 1.2, t => {
  const b = bodyAt(t), still = t > slowIn && t < snap ? 0.12 : 1;
  return { g: 0.55 * smooth(8, 90, b.speed) / (1 + Math.pow(b.near / 17, 1.7)) * still, speed: b.speed, pan: b.pan };
});
// and a whoosh for each close, fast pass
{
  let last = -9, k = 0;
  for (let j = 2; j < body.length - 2; j++) {
    const t = j / BH, b = body[j];
    if (b.near < 30 && b.speed > 55 && b.near <= body[j - 2].near && b.near <= body[j + 2].near && body[j - 2].i === body[j + 2].i && t - last > 1.6 && !(t > slowIn - 0.5 && t < snap + 1)) {
      const dir = b.pan >= 0 ? 1 : -1;
      fx.whoosh(S.rush, t, { dur: 1.3, f0: 2400, f1: 200, gain: clamp(b.speed / 180, 0.25, 0.7) * (1 - b.near / 45), pan0: b.pan - 0.5 * dir, pan1: b.pan + 0.5 * dir, low: 1.8, seed: 300 + k });
      last = t; k++;
    }
  }
  if (REPORT) console.log('close passes sounded', k);
}
// true Doppler on the great pass-bys
function passTracks(id, ds, t0, t1) {
  const hz = 200, n = Math.ceil((t1 - t0) * hz) + 2, i = sh[id].i;
  const tracks = ds.map(d => ({ d, r: new Float32Array(n), pan: new Float32Array(n), kind: d === 0 ? 'head' : 'body' }));
  const rate = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const t = Math.min(t0 + k / hz, sh[id].t1 - 0.002), s = D.stateAt(t, i);
    const f = C.vnorm(C.vsub(s.camTarget, s.camPos)), right = C.vnorm(C.vcross(f, s.camUp));
    rate[k] = rateAt(t, i);
    for (const tk of tracks) {
      const v = C.vsub(C.spineAt(s.t, tk.d).p, s.camPos), r = C.vlen(v);
      tk.r[k] = r; tk.pan[k] = C.vdot(v, right) / (r || 1);
    }
  }
  return { t0, hz, tracks, rate };
}
for (const [id, a, b, o] of [
  ['dive', rushIn - 2, sh.dive.t1, { gain: 1.2, ref: 30, seed: 11 }],
  ['coil', faceSweep - 3, sh.coil.t1, { gain: 1.0, ref: 34, seed: 21 }],
  ['canyon', snap, snap + 5, { gain: 1.5, ref: 24, seed: 61 }],
  ['harbour', sh.harbour.t0, splashT + 2.2, { gain: 1.7, ref: 34, seed: 81 }],
  ['ascent', sh.ascent.t0, climb + 2, { gain: 1.4, ref: 40, seed: 31 }],
]) dc.dopplerPass(S.pass, { ...passTracks(id, [0, 18, 40, 66, 92], Math.max(sh[id].t0, a), Math.min(sh[id].t1, b)), ...o, tone: 0.8, fadeIn: 0.5, fadeOut: 0.4 });
// waterfalls: close ones by themselves, and the great far roar of them all
fx.waterfalls(S.falls, track, C.WORLD.waterfalls);
{
  const gk = [], pk = [];
  for (let t = 0; t <= DUR + 0.2; t += 0.2) {
    const c = row(Math.min(t, DUR - 0.01));
    let g = 0, p = 0;
    for (const w of C.WORLD.waterfalls) {
      const hw = w.w / 2;
      const q = w.axis === 'x' ? [w.x, clamp(c.pos[1], w.bottom, w.top), clamp(c.pos[2], w.z - hw, w.z + hw)] : [clamp(c.pos[0], w.x - hw, w.x + hw), clamp(c.pos[1], w.bottom, w.top), w.z];
      const v = C.vsub(q, c.pos), d = C.vlen(v), gg = Math.sqrt(w.w / 100) / (1 + Math.pow(d / 330, 1.7));
      g += gg; p += gg * C.vdot(v, c.right) / (d || 1);
    }
    gk.push([t, Math.min(1.1, g)]); pk.push([t, p / (g + 1e-6)]);
  }
  for (let k = 0; k < 2; k++) {
    const pn = pink(rng(8100 + k)), br = brown(rng(8110 + k)), a = wander(rng(8120 + k), 2.3), lp = new Biquad().lp(1300, 0.6), hp = new Biquad().hp(90), bus = k ? S.falls.R : S.falls.L;
    let g = 0, p = 0;
    for (let i = 0; i < N; i++) {
      if ((i & 511) === 0) { const t = i / SR; g += (curve(gk, t) - g) * 0.15; p += (curve(pk, t) - p) * 0.15; }
      bus[i] += hp.p(lp.p(pn() * 2.4 + br())) * (1 + 0.22 * a()) * g * 0.22 * (0.35 + 0.65 * smooth(eyeFull, whole, i / SR)) * clamp(1 + (k ? 1 : -1) * p * 0.6, 0.35, 1.6);
    }
  }
}
// the harbour: spray off the skim, from the splash until he leaves the water
fx.waterSkim(S.water, track, splashT, waterOut);
fx.waterSkim(S.water, track, sh.ascent.t0 + 0.15, climb + 0.3);     // low over the water again before he leaps

// lantern strings bursting, wherever the lens is
{
  const r = rng(88), notes = ms('D6 F6 G6 A6 C7 D7');
  C.LANTERN_STRINGS.forEach((s, k) => {
    const w = C.timeAtS(s), pos = C.pathAt(s).p;
    for (const shot of D.shots) {
      const t = D.filmTimeIn(shot.i, w);
      if (t == null || (t > stopA && t < snap)) continue;
      const sp = fx.spatial(track, t, pos), g = clamp(1.3 / (1 + Math.pow(sp.dist / 38, 1.4)), 0.07, 1);
      const pan = clamp(screenPan(t, pos) + (k % 2 ? 0.2 : -0.2), -1, 1);
      dc.slowed(S.foley, t, clamp(rateAt(t) * 1.3, 0.6, 1), 0.62, tmp => fx.lanternBurst(tmp, 0, k, pan), g);
      bell(S.bells, t + 0.02 + r() * 0.05, notes[Math.floor(r() * notes.length)], (0.07 + r() * 0.09) * g, { pan: -pan, T: 0.7 });
      if (k % 4 === 1 && g > 0.2) dc.swirl(S.foley, t + 0.05, 1.5, 0.22 * g, { turns: 1.4 * (pan < 0 ? 1 : -1), f0: 2600, f1: 5200, seed: 400 + k });
    }
  });
}
// the lens punching through the street gates, and under the bridges
{
  C.STREET_GATES.forEach((s, k) => {
    const g = C.pathAt(s);
    let prev = null, prevShot = -1;
    for (let t = 0; t < DUR; t += 0.01) {
      const c = row(t).pos, v = C.vsub(c, g.p), d = C.vdot(v, g.t), i = D.shotIndexAt(t);
      if (prev != null && prevShot === i && prev < 0 && d >= 0 && C.vlen(v) < 60) {
        fx.whoosh(S.rush, t, { dur: 0.85, f0: 3200, f1: 420, gain: 0.5, pan0: -0.15, pan1: -0.95, seed: 10 + k, low: 1.1 });
        fx.whoosh(S.rush, t + 0.015, { dur: 0.85, f0: 2800, f1: 380, gain: 0.5, pan0: 0.15, pan1: 0.95, seed: 20 + k, low: 1.1 });
        fx.thoom(S.rush, t, 0.55, 74 + k * 5);
      }
      prev = d; prevShot = i;
    }
  });
  cue.bridgePasses.forEach((t, k) => {
    fx.boom(S.hits, t, 0.3, { f0: 86, f1: 33, T: 1.0 });
    fx.thoom(S.rush, t, 0.45, 66 + k * 4);
    fx.whoosh(S.rush, t, { dur: 1.3, f0: 2200, f1: 200, gain: 0.45, pan0: -0.5, pan1: 0.5, low: 1.7, seed: 130 + k });
  });
  // street rush: facades flicking past either ear
  const r = rng(71);
  let side = 1, i = 0;
  for (let t = sh.canyon.t0 + 0.1; t < sh.canyon.t1 - 0.1; t += 0.2 + r() * 0.2, side = -side, i++) {
    const c = row(t), v = c.filmSpeed;
    if (c.pos[2] < C.WORLD.quayZ || c.pos[1] > 70 || v < 40 || (t > stopA && t < snap + 0.3) || c.roar > 0.1) continue;
    fx.whoosh(S.rush, t, { dur: 0.34 + r() * 0.2, f0: 2400 + r() * 2200, f1: 500 + r() * 400, gain: (0.12 + r() * 0.14) * clamp(v / 110, 0.4, 1), pan0: side * 0.25, pan1: side * 0.98, q: 1.8, low: 0.5, seed: 100 + i });
  }
}

// ================================================================== THE ROARS, PUSHED FORWARD
{
  const pL = new Biquad().peak(1500, 0.7, 4), pR = new Biquad().peak(1500, 0.7, 4), hL = new Biquad().hp(30), hR = new Biquad().hp(30);
  for (let i = 0; i < N; i++) {
    S.roar.L[i] = Math.tanh(pL.p(hL.p(S.roar.L[i])) * 1.5) / 1.35;
    S.roar.R[i] = Math.tanh(pR.p(hR.p(S.roar.R[i])) * 1.5) / 1.35;
  }
}
// ================================================================== THE VISUAL EFFECTS (src/fxcues.js)
const wAt = t => D.worldTimeAt(t);
// the glint on the eye
vf.eyeGlint(S.spark, F.EYE_GLINT.filmT, { vel: 1.1, pan: screenPan(F.EYE_GLINT.filmT, F.EYE_GLINT.pos) });
// bullet time: the lantern string rips, sparks fly and hang
{
  const tb = BUL.filmT ?? slowIn + 0.6, panB = screenPan(tb, BUL.pos);
  vf.paperTear(S.spark, tb - 0.012, { vel: 0.9, pan: panB, rate: t => rateAt(t), dur: 2.4, seed: 8 });
  vf.subDrop(S.spark, tb, { vel: 0.24, f0: 170, f1: 44, T: 0.45, click: 1.2 });
  fx.lanternBurst(S.spark, tb - 0.005, 301, panB - 0.35); fx.lanternBurst(S.spark, tb + 0.02, 302, panB + 0.35);
  vf.sparkSpray(S.spark, tb, snap + 0.8, {
    density: t => { const tau = wAt(t) - BUL.burstW; return tau < 0 ? 0 : (1 - smooth(0.45, 1.1, tau)) * (50 + 1200 * rateAt(t) + 700 * Math.exp(-Math.max(0, t - tb) / 0.09)); },
    rate: t => rateAt(t), pan: () => panB, spread: 0.8, gain: 0.15, ping: 0.3, seed: 311,
  });
}
// the canyon roar: sparks, petals and torn paper out of the mouth
{
  const c = F.CANYON, r = rng(777);
  const born = Array.from({ length: 900 }, () => { const b = 0.62 * r() ** 1.6; return [b, b + 0.2 + 0.36 * r()]; });
  const alive = since => { let n = 0; for (const [a, b] of born) if (since > a && since < b) n++; return n / born.length; };
  const pan = screenPan(rCanyon, c.pos);
  vf.sparkSpray(S.spark, rCanyon, sh.canyon.t1, { density: t => 3000 * alive(wAt(t) - c.w), rate: t => rateAt(t), pan: () => pan, spread: 0.85, f0: 1800, f1: 8500, gain: 0.22, ping: 0.18, seed: 321 });
  vf.paperTear(S.spark, rCanyon + 0.03, { vel: 0.8, pan, rate: () => 0.85, dur: 1.5, seed: 12 });
}
// shockwaves: born at the mouth, striking the lens when the visible shell crosses it
const shockTimes = F.SHOCKS.map(s => {
  if (s.filmT == null) return null;
  for (let t = s.filmT; t < Math.min(DUR - 0.1, s.filmT + 2); t += 1 / 120) {
    const w = wAt(t), mo = F.mouthAt(w, Math.max(0.8, F.roarEnv(w) || F.canyonEnv(w)));
    const dist = C.vlen(C.vsub(row(t).pos, F.headPoint(w, C.lerp3(mo.throat, mo.front, 0.8))));
    if (F.shockRadius(s, w) >= dist) return t;
  }
  return s.filmT + 0.4;
});
F.SHOCKS.forEach((s, i) => {
  if (s.filmT == null) return;
  const t = s.filmT, k = s.k, canyon = inShot('canyon', t), pass = Math.max(t + 0.04, shockTimes[i]);
  vf.subDrop(S.shock, t, { vel: (canyon ? 0.7 : i === 0 ? 0.65 : 0.9) * k, f0: canyon ? 130 : 105, f1: canyon ? 34 : 23, T: 0.35 + 0.75 * k, drive: 2.2, click: 0.7 });
  vf.airRipple(S.shock, t, pass, { vel: 0.45 + 1.0 * k, seed: 40 + i, tail: 0.55 + 0.7 * k });
  if (!canyon && i !== 0) vf.subDrop(S.shock, pass, { vel: 0.28 * k, f0: 70, f1: 30, T: 0.5 });
});
// the golden breath of the great roar, and the hole punched in the cloud sea
{
  const b = F.BREATH;
  if (b.filmT != null) {
    const end = b.filmEnd ?? b.filmT + 4;
    const env = t => { const w = wAt(t); return smooth(0, 0.045, w - b.w) * (1 - smooth(b.wStop, b.wEnd, w)) * (0.35 + 0.65 * F.roarEnv(w)); };
    vf.torrent(S.breath, b.filmT, end + 0.15, { env, rate: t => rateAt(t), vel: 0.52, seed: 17 });
    vf.sparkSpray(S.breath, b.filmT + 0.02, end + 0.9, {
      density: t => { const w = wAt(t); return 580 * Math.min(1, 1.4 * F.roarEnv(w) + 0.15) * smooth(0, 0.05, w - b.w) * (1 - smooth(b.wStop, b.wStop + 0.75, w)); },
      rate: t => rateAt(t), pan: () => 0, spread: 0.95, f0: 1500, f1: 9500, gain: 0.15, decay: 0.006, ping: 0.12, seed: 331,
    });
    dc.shimmer(S.spark, b.filmT, b.filmT + 0.5, 0.45, ms('D6 A6 C#7 E7'), { tail: 2.2, pow: 0.6, sparkle: 0.4 });
  }
  if (F.BLAST.filmT != null) { vf.cloudPunch(S.shock, F.BLAST.filmT, { vel: 0.3, seed: 23 }); vf.cloudPunch(S.amb, F.BLAST.filmT + 0.62, { vel: 0.12, seed: 29 }); }
}
// the later waves must be felt through the voice: the roar steps back for a moment at each
F.SHOCKS.forEach((s, i) => {
  if (i === 0 || s.filmT == null || inShot('canyon', s.filmT)) return;
  const i0 = Math.round((s.filmT - 0.02) * SR), n = Math.round(0.3 * SR), depth = 0.5 * Math.min(1, s.k * 1.4);
  for (let j = 0; j < n && i0 + j < N; j++) { const u = j / SR, g = 1 - depth * smooth(0, 0.02, u) * (1 - smooth(0.09, 0.3, u)); for (const bus of [S.roar, S.hits, S.rumble]) { bus.L[i0 + j] *= g; bus.R[i0 + j] *= g; } }
});
// fireworks: mortar, whistle, bloom (seen and heard at once), the report late by its distance, crackle and willow
{
  const delayOf = d => clamp(0.04 + (d - 1700) / 9000, 0.03, 0.8);
  const endOf = w => D.filmTimeIn(sh.reveal.i, w) ?? DUR + 0.5;
  const openers = new Set(F.FIREWORKS.filter(f => f.dist < 4000).sort((a, b) => a.filmT - b.filmT).slice(0, 4).map(f => f.id));
  for (const f of F.FIREWORKS) {
    const size = clamp(f.radius / 400, 0, 1), strength = clamp(f.radius / f.dist * 7, 0.15, 1);
    const crowd = F.FIREWORKS.filter(o => o !== f && Math.abs(o.filmT - f.filmT) < 0.22).length, thin = 1 / Math.sqrt(1 + 0.3 * crowd);
    const near = Math.pow(1700 / Math.max(1700, f.dist), 0.35);
    const tB = f.filmT, tUp = F.filmTimeOf(f.w - f.rise) ?? tB - 1.35 * f.rise, delay = delayOf(f.dist), pan = screenPan(tB, f.pos), seed = f.id + 1;
    const opener = openers.has(f.id);
    vf.fwLaunch(S.fwair, tUp, tB, { pan0: screenPan(tUp, f.launch), pan1: pan, delay, seed,
      vel: (opener ? 1.2 : 0.65) * near * thin * (0.5 + 0.5 * strength), whistle: opener ? 1 : f.dist < 3600 && f.id % 2 === 0 ? 0.6 : 0 });
    vf.fwBloom(S.fwair, tB, { vel: (0.4 + 0.6 * strength) * thin, pan, size, seed });
    vf.fwBoom(S.fwboom, tB + delay, { vel: (opener ? 1.2 : 1) * (0.4 + 0.6 * strength) * near * thin, size, dist: f.dist, pan, seed, tail: thin * thin });
    if (f.kind === 2) vf.fwCrackle(S.fwair, endOf(f.w + f.life * 0.36), endOf(f.w + f.life), { vel: 0.5 * near * (0.5 + 0.5 * thin), pan, count: 150, seed });
    else if (f.kind === 1) vf.fwWillow(S.fwair, tB + 0.12, endOf(f.w + f.life), { vel: (0.4 + 0.6 * strength) * thin, pan, seed });
    else vf.fwCrackle(S.fwair, tB + 0.3, endOf(f.w + f.life * 0.8), { vel: 0.13 * near * thin, pan, count: 24, spread: 0.3, seed });
    if (f.ring) vf.glassPing(S.fwair, tB, mtof(m('A6')) * (1 + 0.003 * seed), 0.05 * thin, pan, 0.5);
  }
}

// --solo=a,b writes just those stems (dry), for inspection
const solo = process.argv.find(a => a.startsWith('--solo='))?.slice(7).split(',');
if (solo) {
  const b = stereo(N);
  for (const k of solo) for (let i = 0; i < N; i++) { b.L[i] += S[k].L[i] * 0.5; b.R[i] += S[k].R[i] * 0.5; }
  writeWav24(path.join(root, 'out', 'audiodc_solo.wav'), b);
  console.log('wrote out/audiodc_solo.wav');
  process.exit(0);
}

// ================================================================== THE DRAGON'S VOICE (src/vocals.js, shared with the picture)
for (const [k, v] of VOCALS.entries()) {
  const st = D.stateAt(v.t + 0.3), f = C.vnorm(C.vsub(st.camTarget, st.camPos)), r = C.vnorm(C.vcross(f, st.camUp)), to = C.vsub(st.head.p, st.camPos);
  const pan = clamp(C.vdot(C.vnorm(to), r) * 1.1, -0.6, 0.6), near = clamp(1.12 - 0.13 * Math.log2(Math.max(C.vlen(to), 12) / 30), 0.78, 1.18);
  // the bullet-time drone belongs to the slowed world, which the time dilation must not choke
  vocalise(v.kind === 'slow' ? S.slow : S.voice, v, { pan, near, seed: 400 + k * 17 });
}

// ================================================================== TIME DILATION
for (const name of STEMS) if (name !== 'slow' && name !== 'heart' && name !== 'spark' && !FIREWORK_STEMS.has(name)) dc.tapeStop(S[name], stopA, stopB, 0.16, snap - 0.004);

// ================================================================== MIX
for (const ch of [S.pluck.L, S.pluck.R]) new Biquad().lp(8200, 0.7).run(ch);     // the picks speak without ticking
const MIXCFG = {
  //         gain  hall  big   duck
  strings: [1.00, 0.34, 0.05, 0.42], ost: [0.95, 0.14, 0.00, 0.38], pluck: [0.95, 0.26, 0.06, 0.38], lead: [1.55, 0.30, 0.12, 0.25],
  brass: [1.00, 0.32, 0.04, 0.32], choir: [1.00, 0.10, 0.42, 0.32], taiko: [0.88, 0.18, 0.02, 0.16], perc: [0.85, 0.12, 0.00, 0.34],
  metal: [0.84, 0.08, 0.26, 0.26], bells: [0.90, 0.10, 0.42, 0.10], wind: [0.46, 0.00, 0.00, 0.45], rush: [0.80, 0.14, 0.00, 0.22],
  pass: [0.68, 0.14, 0.06, 0.15], falls: [0.75, 0.10, 0.00, 0.35], water: [0.92, 0.08, 0.00, 0.22], foley: [1.00, 0.22, 0.06, 0.12],
  creature: [1.05, 0.14, 0.05, 0.50], roar: [1.22, 0.17, 0.32, 0.00], voice: [1.80, 0.14, 0.26, 0.00], rumble: [0.43, 0.00, 0.00, 0.00], hits: [0.86, 0.16, 0.04, 0.00],
  amb: [1.00, 0.05, 0.80, 0.10], slow: [0.86, 0.20, 0.50, 0.00], heart: [1.70, 0.04, 0.04, 0.00],
  spark: [1.00, 0.22, 0.18, 0.00], breath: [1.00, 0.10, 0.16, 0.00], shock: [1.00, 0.10, 0.14, 0.00],
  braam: [0.76, 0.22, 0.14, 0.20], temple: [1.00, 0.20, 0.45, 0.10],
};
const ORCH = new Set(['strings', 'ost', 'pluck', 'lead', 'brass', 'choir', 'taiko', 'perc', 'metal', 'braam']);
const duckEnv = new Float32Array(N), melodyEnv = new Float32Array(N);
{
  const follow = (bus, env, upS, downS, ref) => {
    let e = 0;
    const up = 1 - Math.exp(-1 / (upS * SR)), down = 1 - Math.exp(-1 / (downS * SR));
    for (let i = 0; i < N; i++) { const x = Math.max(Math.abs(bus.L[i]), Math.abs(bus.R[i])); e += (x - e) * (x > e ? up : down); env[i] = clamp(e / ref, 0, 1); }
  };
  follow(S.roar, duckEnv, 0.02, 0.3, 0.18);       // the roar makes the world stand aside
  { const v = new Float32Array(N); follow(S.voice, v, 0.03, 0.35, 0.22); for (let i = 0; i < N; i++) duckEnv[i] = Math.max(duckEnv[i], v[i]); }   // so does its voice
  follow(S.lead, melodyEnv, 0.03, 0.28, 0.05);    // the effects give the singing voice their middle
}
// the held emptiness before the great roar: the orchestra and the world stop dead
const GATE = [[HUSH, 1], [HUSH + 0.55, 0], [R0 - 0.07, 0], [R0 - 0.03, 1]];
const GATED = new Set(['strings', 'ost', 'pluck', 'lead', 'brass', 'choir', 'taiko', 'perc', 'metal', 'braam', 'temple', 'rush', 'pass', 'falls', 'water']);
// a breath of vacuum before the great downbeats
const VACUUM = [[whole, 0.5, 0.14], [climb, 0.65, 0.16], [sh.coil.t0, 0.6, 0.13], [snap, 0.7, 0.12], [rCanyon, 0.6, 0.11], [splashT, 0.7, 0.14], [T0, 0.55, 0.13], [finalT, 0.35, 0.1]];
const vacuumAt = t => { let g = 1; for (const [a, depth, len] of VACUUM) if (t > a - len && t < a) g *= 1 - depth * smooth(a - len, a - len + 0.05, t) * (1 - smooth(a - 0.007, a, t)); return g; };
const SUCKED = new Set([...ORCH, 'wind', 'rush', 'pass', 'falls', 'water', 'amb', 'rumble', 'hits', 'creature']);
const UNDER = { wind: 0.5, rush: 0.4, pass: 0.55, falls: 0.55, water: 0.4, foley: 0.2, creature: 0.35 };

const dry = stereo(N), hallIn = stereo(N), bigIn = stereo(N);
for (const name of STEMS) {
  if (FIREWORK_STEMS.has(name)) continue;
  const s = S[name], [gain, hall, big, duck] = MIXCFG[name], gated = GATED.has(name);
  if (['wind', 'rush', 'rumble', 'falls', 'water', 'hits', 'pass', 'slow', 'foley', 'creature'].includes(name)) { const f = name === 'hits' || name === 'slow' ? 27 : 36; new Biquad().hp(f).run(s.L); new Biquad().hp(f).run(s.R); }
  const under = UNDER[name], sucked = SUCKED.has(name), midL = new Biquad().bp(950, 0.55), midR = new Biquad().bp(950, 0.55);
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    let L = s.L[i] * gain, R = s.R[i] * gain;
    if (under) { const k = under * melodyEnv[i], l = midL.p(L), r = midR.p(R); L -= l * k; R -= r * k; }
    if (sucked) { const k = vacuumAt(t); L *= k; R *= k; }
    if (duck) { const k = 1 - duck * duckEnv[i]; L *= k; R *= k; }
    // under the great roar everything else steps well back
    if (name !== 'roar' && name !== 'voice' && name !== 'hits' && name !== 'shock' && name !== 'breath') {
      const k = 1 - 0.55 * smooth(R0 - 0.08, R0, t) * (1 - smooth(R0 + 1.7, R0 + 3.4, t)); L *= k; R *= k;
    }
    if (gated) { const k = curve(GATE, t); L *= k; R *= k; }
    s.L[i] = L; s.R[i] = R;
    dry.L[i] += L; dry.R[i] += R;
    hallIn.L[i] += L * hall; hallIn.R[i] += R * hall;
    bigIn.L[i] += L * big; bigIn.R[i] += R * big;
  }
}
if (process.argv.includes('--voices')) {      // how far each vocal stands above (or below) everything else, dry, dB
  const rms = (get, a, b) => { let e = 0, n = 0; for (let i = Math.floor(a * SR); i < Math.min(N, b * SR); i += 3) { const x = get(i); e += x * x; n++; } return 10 * Math.log10(e / Math.max(1, n) + 1e-12); };
  for (const v of VOCALS) {
    const own = v.kind === 'slow' ? S.slow : S.voice, a = v.t + 0.05, b = v.t + v.dur * 0.65;
    console.log('VOX', v.t.toFixed(1).padStart(6), v.kind.padEnd(9), 'voice', rms(i => own.L[i], a, b).toFixed(1).padStart(6), ' vs rest', (rms(i => own.L[i], a, b) - rms(i => dry.L[i] - own.L[i], a, b)).toFixed(1).padStart(6), 'dB');
  }
  process.exit(0);
}
const hallOut = reverb(hallIn, { rt60: 2.3, size: 1.25, damp: 7200, predelay: 0.017 });
const bigOut = reverb(bigIn, { rt60: 4.6, size: 2.15, damp: 4800, predelay: 0.042, lowcut: 170 });
// reverb returns: choked for the emptiness, thinner while time stands still
const sorted = k => k.sort((a, b) => a[0] - b[0]);
const RETURN = sorted([[stopA, 1], [slowIn + 0.5, 0.75], [snap, 0.8], [snap + 0.05, 1], [HUSH, 1], [HUSH + 0.8, 0.22], [R0 - 0.06, 0.22], [R0, 1]]);
// the dynamic arc of the film: lows so that the highs can stand up out of them
const ARC = sorted([
  [0, 0.62], [eyeFull, 0.62], [eyeFull + 3, 0.62], [whole - 1.6, 0.66], [whole - 0.1, 0.76], [whole, 0.98], [sh.awaken.t1 - 0.1, 0.95],
  [sh.dive.t0 + 1.5, 0.72], [rushIn - 1, 0.74], [rushIn, 0.86], [bridgeDive - 0.1, 0.9], [bridgeDive, 1.02], [sh.coil.t0 - 0.1, 1.0],
  [sh.coil.t0, 1.08], [faceSweep - 1.5, 1.04], [faceSweep, 0.92], [sh.canyon.t0 - 0.1, 1.0],
  [sh.canyon.t0, 0.96], [slowIn, 0.9], [slowIn + 0.5, 0.52], [snap - 0.7, 0.55], [snap - 0.05, 0.85], [snap, 1.0], [rCanyon - 0.7, 0.8], [rCanyon - 0.1, 0.72], [rCanyon, 1.08], [rCanyonEnd, 0.9], [sh.harbour.t0 - 0.1, 1.0],
  [sh.harbour.t0, 1.0], [splashT - 1, 0.86], [splashT, 1.08], [splashT + 1.2, 0.66], [splashT + 5, 0.64], [bridgeMoon - 3, 0.76], [bridgeMoon, 0.94],
  [sh.ascent.t0 + 0.5, 0.74], [climb - 0.15, 0.84], [climb, 1.08], [cloudT - 0.1, 1.2], [cloudT, 1.02], [HUSH, 1.06], [HUSH + 0.6, 0.5], [R0 - 1.2, 0.5], [R0 - 0.1, 0.65], [R0 - 0.03, 1.52], [R0 + 1.8, 1.34],
  [sh.pullback.t0 + 0.8, 0.96], [T0 - 2.2, 0.92], [T0 - 0.15, 1.0], [T0, 1.2], [T0 + 4 * B8, 1.14], [T0 + 8 * B8, 1.2], [finalT, 1.28], [finalT + 1.4, 1.08], [DUR - 2.4, 0.88], [DUR, 0.8],
]);
// after the glue: the moments that must tower get their headroom back
const LIFT = sorted([[whole - 0.05, 1], [whole, 1.1], [whole + 1.2, 1], [sh.coil.t0 - 0.05, 0.94], [sh.coil.t0, 1.14], [sh.coil.t0 + 1.2, 1], [snap - 0.1, 1], [snap, 1.22], [snap + 0.9, 1], [rCanyon - 0.08, 1], [rCanyon - 0.02, 1.15], [rCanyon + 1.2, 1],
  [climb - 0.25, 0.92], [climb, 1.1], [climb + 0.9, 0.9], [cloudT - 0.2, 1.1], [cloudT, 1.14], [HUSH, 1.12], [HUSH + 0.5, 1], [R0 - 0.08, 1], [R0 - 0.03, 1.5], [R0 + 2.2, 1.3], [sh.pullback.t0 + 0.9, 1], [T0 - 0.1, 1], [T0, 1.12], [finalT + 1.2, 1.1], [DUR, 1]]);
// the fireworks have their own sky, and stay under the theme
const fwBus = stereo(N);
{
  const send = stereo(N);
  for (const ch of [S.fwboom.L, S.fwboom.R]) for (const q of [new Biquad().hp(32), new Biquad().peak(1100, 0.8, -3)]) q.run(ch);
  for (const ch of [S.fwair.L, S.fwair.R]) for (const q of [new Biquad().hp(420), new Biquad().peak(1400, 0.7, -4), new Biquad().lp(12500, 0.7)]) q.run(ch);
  for (let i = 0; i < N; i++) { send.L[i] = S.fwboom.L[i] * 0.34 + S.fwair.L[i] * 0.22; send.R[i] = S.fwboom.R[i] * 0.34 + S.fwair.R[i] * 0.22; }
  const sky = reverb(send, { rt60: 3.6, size: 2.4, damp: 4200, predelay: 0.085, lowcut: 110 });
  const BOOM = sorted([[T0, 1], [finalT - 1.5, 0.82], [finalT - 0.18, 0.7], [finalT - 0.03, 0.42], [finalT + 0.4, 0.55], [finalT + 1.4, 0.9], [DUR, 1]]);
  const AIR = sorted([[T0, 1], [finalT - 1.5, 0.72], [finalT - 0.2, 0.62], [finalT, 0.4], [finalT + 0.8, 0.6], [finalT + 2.0, 0.9], [DUR, 1]]);
  for (let i = 0; i < N; i++) {
    const t = i / SR, b = curve(BOOM, t) * 1.5, a = curve(AIR, t) * 1.55;
    fwBus.L[i] = S.fwboom.L[i] * b + S.fwair.L[i] * a + sky.L[i] * 0.5 * b;
    fwBus.R[i] = S.fwboom.R[i] * b + S.fwair.R[i] * a + sky.R[i] * 0.5 * b;
  }
}
const master = stereo(N);
{
  const hpL = new Biquad().hp(30, 0.54), hpR = new Biquad().hp(30, 0.54), h2L = new Biquad().hp(30, 1.31), h2R = new Biquad().hp(30, 1.31);
  // width: the bass stays in the middle; the sides open when the world opens
  const sideHp = new Biquad().hp(120, 0.7);
  const WIDTH = sorted([[0, 0.9], [whole - 0.1, 0.95], [whole, 1.2], [sh.dive.t1, 1.1], [sh.coil.t0, 1.2], [sh.canyon.t0, 1], [splashT - 0.1, 0.85], [splashT, 1.28], [sh.ascent.t0, 1], [HUSH, 1.3], [R0 - 0.05, 1], [R0, 1.22], [sh.pullback.t0 + 0.8, 1], [T0 - 0.1, 0.85], [T0, 1.34], [DUR, 1.34]]);
  const lsL = new Biquad().loshelf(100, -3.4), lsR = new Biquad().loshelf(100, -3.4);
  const mdL = new Biquad().peak(320, 0.8, -1.8), mdR = new Biquad().peak(320, 0.8, -1.8);
  const hsL = new Biquad().hishelf(5500, 2.0), hsR = new Biquad().hishelf(5500, 2.0);
  const aiL = new Biquad().hishelf(10500, 2.0), aiR = new Biquad().hishelf(10500, 2.0);
  let env = 0;
  const up = 1 - Math.exp(-1 / (0.025 * SR)), down = 1 - Math.exp(-1 / (0.22 * SR));
  const fadeFrom = DUR - 2.3;
  for (let i = 0; i < N; i++) {
    const t = i / SR, rg = curve(RETURN, t);
    let L = dry.L[i] + (hallOut.L[i] * 0.55 + bigOut.L[i] * 0.5) * rg;
    let R = dry.R[i] + (hallOut.R[i] * 0.55 + bigOut.R[i] * 0.5) * rg;
    L = aiL.p(hsL.p(mdL.p(lsL.p(h2L.p(hpL.p(L)))))); R = aiR.p(hsR.p(mdR.p(lsR.p(h2R.p(hpR.p(R))))));
    { const mid = (L + R) * 0.5, side = sideHp.p((L - R) * 0.5) * curve(WIDTH, t); L = mid + side; R = mid - side; }
    const arc = curve(ARC, t) * 0.8; L *= arc; R *= arc;
    const x = (L * L + R * R) * 0.5;                              // gentle glue compression
    env += (x - env) * (x > env ? up : down);
    const over = 10 * Math.log10(env + 1e-12) + 15;
    const gr = over > 0 ? db(-over * 0.3) : 1;
    const fade = Math.min(1, i / (0.02 * SR)) * (t > fadeFrom ? Math.pow(Math.cos(clamp((t - fadeFrom) / (DUR - 0.03 - fadeFrom), 0, 1) * Math.PI / 2), 1.5) : 1);
    // the hushed opening rides about 4 dB higher so that it survives laptop speakers
    const k0 = clamp((14 - t) / 3.5, 0, 1);
    const lift = curve(LIFT, t) * (1 + 0.6 * k0 * k0 * (3 - 2 * k0));
    master.L[i] = (L * gr * lift + fwBus.L[i]) * fade; master.R[i] = (R * gr * lift + fwBus.R[i]) * fade;
  }
}
// loudness to -14 LUFS under a true-peak limiter
let gain = db(-14 - lufs(master)), out;
for (let pass = 0; pass < 5; pass++) {
  out = stereo(N);
  const knee = x => { const a = Math.abs(x); return a < 0.6 ? x : Math.sign(x) * (0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4)); };
  for (let i = 0; i < N; i++) { out.L[i] = knee(master.L[i] * gain); out.R[i] = knee(master.R[i] * gain); }
  limit(out, -1.7, 5, 110);
  const l = lufs(out);
  if (Math.abs(l + 14) < 0.15) break;
  gain *= db(-14 - l);
}
fs.mkdirSync(path.join(root, 'out'), { recursive: true });
writeWav24(path.join(root, 'out', 'soundtrack_dc.wav'), out);

if (REPORT) {
  console.log('cues', Object.entries({ darkT: darkT ?? -1, lookUs: lookUs ?? -1, greet: greet ?? -1, wideT: wideT ?? -1, eyeFull, whole, rushIn, bridgeDive, coilCall, faceSweep, slowIn, snap, rCanyon, splashT, bridgeMoon, climb, cloudT, HUSH, eyeSnap, R0, T0, finalT }).map(([k, v]) => k + ' ' + v.toFixed(2)).join(' | '));
  const rms = (bus, a, b) => { let e = 0; const i0 = Math.round(a * SR), i1 = Math.min(N, Math.round(b * SR)); for (let i = i0; i < i1; i++) e += bus.L[i] ** 2 + bus.R[i] ** 2; return e / (2 * Math.max(1, i1 - i0)); };
  const GROUPS = { orch: ['strings', 'ost', 'pluck', 'brass', 'choir', 'braam'], lead: ['lead'], drums: ['taiko', 'perc', 'metal', 'bells', 'temple'], world: ['wind', 'rush', 'pass', 'falls', 'water', 'foley', 'amb'], dragon: ['creature', 'roar', 'voice'], low: ['rumble', 'hits', 'heart', 'slow'], vfx: ['spark', 'breath', 'shock'], works: ['fwboom', 'fwair'] };
  console.log('shot          LUFS   peak | ' + Object.keys(GROUPS).map(k => k.padStart(6)).join(''));
  for (const s of D.shots) {
    let pk = 0; for (let i = Math.round(s.t0 * SR); i < Math.min(N, Math.round(s.t1 * SR)); i++) pk = Math.max(pk, Math.abs(out.L[i]), Math.abs(out.R[i]));
    console.log(s.id.padEnd(12), lufs(out, s.t0, s.t1).toFixed(1).padStart(6), (20 * Math.log10(pk + 1e-9)).toFixed(1).padStart(6), '|',
      Object.values(GROUPS).map(list => (10 * Math.log10(list.reduce((e, k) => e + rms(S[k], s.t0, s.t1), 0) + 1e-12)).toFixed(0).padStart(6)).join(''));
  }
  for (const [a, b] of [[eyeFull + 1, whole - 1], [splashT + 3, bridgeMoon - 3], [HUSH + 0.8, R0 - 1.2], [T0, finalT]])
    console.log('stems', a.toFixed(0) + '-' + b.toFixed(0), STEMS.map(k => [k, 10 * Math.log10(rms(S[k], a, b) + 1e-12)]).filter(x => x[1] > -60).sort((x, y) => y[1] - x[1]).map(([k, v]) => k + ' ' + v.toFixed(0)).join(', '));
  // clicks: sample jumps unlike their neighbourhood
  const hits = [];
  for (const ch of [out.L, out.R]) {
    const d = new Float64Array(N); for (let i = 2; i < N; i++) d[i] = ch[i] - 2 * ch[i - 1] + ch[i - 2];
    const W = 480; let e = 0; for (let i = 0; i < 2 * W; i++) e += d[i] * d[i];
    for (let i = W; i < N - W; i++) { const rmsd = Math.sqrt(Math.max(0, e - d[i] * d[i]) / (2 * W)); if (Math.abs(d[i]) > 0.1 && Math.abs(d[i]) > 10 * rmsd) hits.push([i / SR, Math.abs(d[i]), Math.abs(d[i]) / rmsd]); e += d[i + W] ** 2 - d[i - W] ** 2; }
  }
  console.log('click outliers', hits.length, hits.sort((a, b) => b[2] - a[2]).slice(0, 10).map(h => h[0].toFixed(3) + ' (' + h[1].toFixed(2) + ' x' + h[2].toFixed(0) + ')').join('  '));
  for (const h of hits.slice(0, 4)) {
    const i = Math.round(h[0] * SR);
    const by = STEMS.filter(k => !FIREWORK_STEMS.has(k)).map(k => { let v = 0; for (const ch of [S[k].L, S[k].R]) for (let j = i - 1; j <= i + 1; j++) v = Math.max(v, Math.abs(ch[j] - 2 * ch[j - 1] + ch[j - 2])); return [k, v]; }).sort((a, b) => b[1] - a[1]).slice(0, 3);
    console.log('  at', h[0].toFixed(3), by.map(([k, v]) => k + ' ' + v.toFixed(3)).join(', '));
  }
  // truncation clicks: a stem stepping straight out of, or into, digital silence
  let steps = 0;
  for (const name of STEMS) {
    const at = [];
    for (const ch of [S[name].L, S[name].R]) for (let i = 1; i < N; i++) if ((ch[i - 1] === 0) !== (ch[i] === 0) && Math.abs(ch[i] - ch[i - 1]) > 0.02) at.push((i / SR).toFixed(3) + ':' + Math.abs(ch[i] - ch[i - 1]).toFixed(2));
    steps += at.length;
    if (at.length) console.log('  step', name, at.length, at.slice(0, 5).join(' '));
  }
  console.log('truncation steps in stems', steps);
  const badStem = STEMS.filter(k => { for (const ch of [S[k].L, S[k].R]) for (let i = 0; i < N; i++) if (!Number.isFinite(ch[i])) return true; return false; });
  let nan = 0; for (let i = 0; i < N; i++) if (!Number.isFinite(out.L[i]) || !Number.isFinite(out.R[i])) nan++;
  console.log('integrated', lufs(out).toFixed(2), 'LUFS | non-finite samples', nan, '| stems with non-finite:', badStem.join(',') || 'none', '| pre-gain', (20 * Math.log10(gain)).toFixed(1), 'dB');
}
console.log('wrote out/soundtrack_dc.wav', DUR.toFixed(3), 's');
