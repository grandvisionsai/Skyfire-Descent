// "Skyfire Descent": the score and sound design, synthesized sample by sample.
//   node audio/score.mjs            -> out/soundtrack.wav (48 kHz / 24-bit stereo)
//   node audio/score.mjs --report   -> also prints per-section stem levels
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as choreo from '../src/choreography.js';
import { SR, clamp, curve, db, rng, stereo, Biquad, SVF, reverb, lufs, limit, writeWav24 } from './dsp.mjs';
import { pluck, tremolo, strings, horn, choir, dizi, erhu, taiko, frameDrum, shaker, woodblock, gong, cymbal, bell } from './instruments.mjs';
import * as fx from './sfx.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = process.argv.includes('--report');
const DUR = choreo.DURATION, N = Math.round(DUR * SR);
const cue = choreo.cues();
const track = fx.cameraTrack(choreo);

const STEMS = ['strings', 'ost', 'pluck', 'lead', 'brass', 'choir', 'taiko', 'perc', 'metal', 'bells',
  'wind', 'rush', 'falls', 'water', 'foley', 'roar', 'rumble', 'hits', 'amb'];
const S = Object.fromEntries(STEMS.map(k => [k, stereo(N)]));

// ------------------------------------------------------------------ notation
const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const m = s => { const [, n, acc, o] = /^([A-G])(#|b)?(-?\d)$/.exec(s); return 12 * (+o + 1) + NAMES[n] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0); };
const ms = list => list.split(' ').map(m);

// section clocks: B(section, bar, beat)
const DIVE = { t0: cue.roars[0], bar: (cue.streetEnter - cue.roars[0]) / 6 };
const STREET = { t0: cue.streetEnter, bar: (cue.streetExit - cue.streetEnter) / 6 };
const HARBOR = { t0: cue.waterStart, bar: (35.0 - cue.waterStart) / 6 };
const ASCENT = { t0: 35.0, bar: 1.9 };
const REVEAL = { t0: 43.5, bar: 3.0 };
const CUT = 42.66;                                   // the orchestra stops dead: a breath above the clouds
const B = (sec, bar, beat = 0) => sec.t0 + (bar + beat / 4) * sec.bar;
const beatLen = sec => sec.bar / 4;

// the theme: [beat, length, note] over two bars each (D minor pentatonic)
const PHRASE1 = [[0, 1.5, 'A4'], [1.5, 0.5, 'D5'], [2, 1, 'C5'], [3, 0.5, 'D5'], [3.5, 0.5, 'F5'], [4, 2.5, 'A5'], [6.5, 0.5, 'G5'], [7, 0.5, 'F5'], [7.5, 0.5, 'D5']];
const PHRASE2 = [[0, 1.5, 'G5'], [1.5, 0.5, 'F5'], [2, 1, 'D5'], [3, 1, 'C5'], [4, 3, 'D5'], [7, 1, 'A4']];
// the same contour transfigured into D major pentatonic for the reveal
const PHRASE1_MAJOR = [[0, 1.5, 'A4'], [1.5, 0.5, 'D5'], [2, 1, 'B4'], [3, 0.5, 'D5'], [3.5, 0.5, 'E5'], [4, 2.5, 'A5'], [6.5, 0.5, 'F#5'], [7, 0.5, 'E5'], [7.5, 0.5, 'D5']];

const lineNotes = (sec, startBeat, phrase, vel, shift = 0, stretch = 1, legato = 1.0) =>
  phrase.map(([b, d, n]) => ({ t: sec.t0 + (startBeat + b * stretch) * beatLen(sec), d: d * stretch * beatLen(sec) * legato, m: m(n) + shift, v: vel * (d >= 1.5 ? 1 : 0.9) }));

// ------------------------------------------------------------------ small arranging helpers
const clipDur = (t, d) => (t < CUT ? Math.min(d, CUT - t) : d);
function pad(t, dur, notes, vel, o = {}) {
  const d = clipDur(t, dur);
  notes.forEach((n, i) => strings(S.strings, t, d, n, vel * (i === 0 ? 1.1 : 1), { attack: 0.25, release: t < CUT && t + dur >= CUT ? 0.08 : 0.45, pan: clamp((i / Math.max(1, notes.length - 1) - 0.5) * 0.9, -1, 1), ...o }));
}
const stab = (t, notes, vel, dur = 0.35, o = {}) => notes.forEach((n, i) => horn(S.brass, t, dur, n, vel, { pan: (i % 2 ? 0.3 : -0.3), release: 0.28, bright: 1.15, ...o }));
const sus = (t, dur, notes, vel, o = {}) => notes.forEach((n, i) => horn(S.brass, t, clipDur(t, dur), n, vel, { pan: (i % 2 ? 0.35 : -0.35), attack: 0.18, release: 0.4, ...o }));
const spic = (t, n, vel, pan) => strings(S.ost, t, 0.09, n, vel, { attack: 0.006, release: 0.09, decay: 0.075, voices: 4, width: 0.35, pan, cutoff: 1100 + vel * 3800, vib: 0 });
const gliss = (t0, span, notes, vel, o = {}) => notes.forEach((n, i) => {
  const k = i / Math.max(1, notes.length - 1);
  pluck(S.pluck, t0 + span * Math.pow(k, 0.85), n, vel * (0.55 + 0.45 * k), { pan: -0.55 + 1.1 * k, t60: 2.2, bright: 0.65, vib: 0, ...o });
});
const PENT_MIN = ms('D3 F3 G3 A3 C4 D4 F4 G4 A4 C5 D5 F5 G5 A5 C6 D6');
const PENT_MAJ = ms('D3 E3 F#3 A3 B3 D4 E4 F#4 A4 B4 D5 E5 F#5 A5 B5 D6 E6 F#6');
function bigHit(t, vel = 1, o = {}) {
  taiko(S.taiko, t, vel, { size: 'big', pan: -0.28 });
  taiko(S.taiko, t + 0.012, vel * 0.85, { size: 'big', pan: 0.3 });
  taiko(S.taiko, t + 0.004, vel * 0.7, { size: 'med' });
  if (!o.noCrash) cymbal(S.metal, t, vel * (o.crash || 0.55), { type: 'crash', decay: o.decay || 1.1 });
}
function roll(t0, t1, v0, v1, size = 'med', accel = true) {
  let t = t0, i = 0;
  while (t < t1 - 0.02) {
    const k = (t - t0) / (t1 - t0);
    taiko(S.taiko, t, v0 + (v1 - v0) * k * k, { size, pan: i % 2 ? 0.4 : -0.4 });
    t += accel ? 0.125 - 0.062 * k : 0.115; i++;
  }
}

// ================================================================== INTRO 0 - 2.3  (the held breath)
gong(S.metal, 0.03, 73.4, 0.85, { T: 6, bloom: 0.9, partials: 42 });
strings(S.strings, 0, 2.3, m('D2'), 0.62, { attack: 1.1, release: 0.5, width: 0.4 });
strings(S.strings, 0.1, 2.2, m('D3'), 0.5, { attack: 1.4, release: 0.5, swell: true });
strings(S.strings, 0.3, 2.0, m('A3'), 0.4, { attack: 1.4, release: 0.5, swell: true, pan: 0.4 });
choir(S.choir, 0.15, 2.1, ms('D3 A3'), 0.55, { vowel: 'oo', attack: 1.2, release: 0.8, swell: true });
gliss(0.42, 0.95, PENT_MIN, 0.62);
bell(S.bells, 0.62, m('D6'), 0.5, { pan: -0.4 }); bell(S.bells, 1.12, m('A6'), 0.35, { pan: 0.45 });
dizi(S.lead, [{ t: 1.4, d: 0.2, m: m('A5'), v: 0.7 }, { t: 1.62, d: 0.13, m: m('C6'), v: 0.75 }, { t: 1.77, d: 0.8, m: m('D6'), v: 0.95 }], { gain: 0.95 });
cymbal(S.metal, 0.85, 0.7, { type: 'swell', len: 1.45 });
fx.riser(S.hits, 1.05, 2.3, 0.32);
roll(1.62, 2.28, 0.12, 0.55, 'med');

// ================================================================== DIVE 2.3 - 13.5
const DIVE_CH = [
  { low: 'D2', up: 'A3 D4 F4 A4', root: 'D3' }, { low: 'Bb1', up: 'Bb3 D4 F4 Bb4', root: 'Bb2' },
  { low: 'F2', up: 'A3 C4 F4 A4', root: 'F3' }, { low: 'C2', up: 'G3 C4 E4 G4', root: 'C3' },
  { low: 'G1', up: 'Bb3 D4 G4 Bb4', root: 'G2' }, { low: 'A1', up: 'A3 D4 E4 A4', root: 'A2', second: 'A3 C#4 E4 A4' },
];
bigHit(DIVE.t0, 1.0, { crash: 0.8, decay: 1.5 });
gong(S.metal, DIVE.t0, 146.8, 0.5, { T: 3, partials: 28 });
stab(DIVE.t0, ms('D2 A2 D3 F3 A3'), 0.85, 0.5);
DIVE_CH.forEach((c, bar) => {
  const t = B(DIVE, bar), v = 0.42 + bar * 0.05;
  if (c.second) { pad(t, DIVE.bar / 2, ms(c.up), v); pad(t + DIVE.bar / 2, DIVE.bar / 2, ms(c.second), v + 0.08, { swell: true }); }
  else pad(t, DIVE.bar, ms(c.up), v);
  strings(S.strings, t, DIVE.bar, m(c.low), 0.6, { attack: 0.08, release: 0.3, width: 0.3, cutoff: 900 });
  sus(t, DIVE.bar * 0.96, [m(c.low) + 12], 0.45 + bar * 0.06, { players: 3, bright: 0.8 });
  // driving ostinato: 3+3+3+3+2+2 accents
  const root = m(c.root), ACC = new Set([0, 3, 6, 9, 12, 14]);
  for (let i = 0; i < 16; i++) {
    if (bar === 0 && i < 3) continue;
    const ti = B(DIVE, bar, i / 4), acc = ACC.has(i);
    const note = acc ? root + 12 : i % 2 ? root + 7 : root;
    spic(ti, note, (acc ? 0.74 : 0.42) * (0.75 + bar * 0.06), -0.35);
    if (acc) spic(ti, root, 0.6 * (0.75 + bar * 0.06), 0.4);
  }
  // taiko
  const last = bar === 5;
  taiko(S.taiko, B(DIVE, bar, 0), 0.82 + bar * 0.03, { size: 'big' });
  taiko(S.taiko, B(DIVE, bar, 0.75), 0.36, { size: 'small', pan: 0.45 });
  taiko(S.taiko, B(DIVE, bar, 1.5), 0.55, { size: 'med', pan: -0.45 });
  if (!last) {
    taiko(S.taiko, B(DIVE, bar, 2), 0.68, { size: 'big', pan: 0.2 });
    taiko(S.taiko, B(DIVE, bar, 2.75), 0.34, { size: 'small', pan: -0.5 });
    taiko(S.taiko, B(DIVE, bar, 3), 0.52, { size: 'med', pan: 0.45 });
    taiko(S.taiko, B(DIVE, bar, 3.5), 0.46, { size: 'med', pan: -0.3 });
  } else roll(B(DIVE, bar, 2), B(DIVE, bar, 4), 0.25, 0.85);
  if (bar >= 1) for (let i = 0; i < (bar >= 3 ? 16 : 8); i++) {
    const step = bar >= 3 ? 0.25 : 0.5;
    frameDrum(S.perc, B(DIVE, bar, i * step), (i * step) % 1 === 0 ? 0.6 : 0.32, { pan: 0.35 });
  }
  if (bar >= 2) for (let i = 0; i < 16; i++) shaker(S.perc, B(DIVE, bar, i / 4), i % 4 === 2 ? 0.7 : 0.35);
});
// horns state the theme; violins join for its answer
for (const n of [...lineNotes(DIVE, 4, PHRASE1, 0.86, -12), ...lineNotes(DIVE, 12, PHRASE2, 0.9, -12)]) {
  horn(S.brass, n.t, n.d * 0.96, n.m, n.v, { players: 4, bright: 1.15, release: 0.16 });
  horn(S.brass, n.t, n.d * 0.9, n.m - 12, n.v * 0.55, { players: 2, bright: 0.8, release: 0.16, pan: -0.25 });
}
for (const n of lineNotes(DIVE, 12, PHRASE2, 0.7, 0)) strings(S.strings, n.t, n.d, n.m, 0.62, { attack: 0.07, release: 0.2, voices: 7, pan: -0.3, cutoff: 5200 });
// pipa tremolo and zheng waves
tremolo(S.pluck, B(DIVE, 3, 0), DIVE.bar * 0.9, m('G5'), 0.4, { pan: 0.45, crescendo: true });
tremolo(S.pluck, B(DIVE, 4, 0), DIVE.bar * 0.9, m('Bb5'), 0.46, { pan: 0.45, crescendo: true });
[[2, 'F4 A4 C5 F5'], [3, 'E4 G4 C5 E5'], [4, 'G4 Bb4 D5 G5']].forEach(([bar, ch]) => {
  const notes = ms(ch);
  for (let i = 0; i < 16; i++) {
    const k = i % 8 < 4 ? i % 4 : 3 - (i % 4);
    pluck(S.pluck, B(DIVE, bar, i / 4), notes[k] + (i >= 8 ? 12 : 0), 0.3, { pan: -0.45, t60: 1.2, bright: 0.6, vib: 0 });
  }
});
choir(S.choir, B(DIVE, 3), DIVE.bar * 2, ms('G3 C4 E4'), 0.55, { attack: 0.8, release: 0.5, swell: true });
choir(S.choir, B(DIVE, 5), DIVE.bar * 0.98, ms('A3 C#4 E4 A4'), 0.75, { attack: 0.3, release: 0.35, swell: true });
// the run into the streets
'A4 C5 D5 F5 G5 A5 C6 D6'.split(' ').forEach((n, i) => {
  const t = B(DIVE, 5, i / 2), v = 0.5 + i * 0.05;
  strings(S.strings, t, DIVE.bar / 8, m(n), v, { attack: 0.015, release: 0.12, voices: 6, cutoff: 6000, pan: -0.2 });
  pluck(S.pluck, t, m(n), v * 0.8, { pan: 0.35, t60: 1.0, bright: 0.75 });
});
gong(S.metal, B(DIVE, 4), 110, 0.35, { T: 3.5, partials: 26 });
cymbal(S.metal, STREET.t0 - 1.5, 0.65, { type: 'swell', len: 1.5 });

// ================================================================== STREET 13.5 - 23.6  (the chase)
const STREET_CH = [['D'], ['Bb', 'C'], ['D'], ['F', 'C'], ['G', 'Bb'], ['A', 'A']];
const STREET_ROOT = { D: ['D2', 'D3', 'A3 D4 F4'], Bb: ['Bb1', 'Bb2', 'Bb3 D4 F4'], C: ['C2', 'C3', 'G3 C4 E4'], F: ['F2', 'F3', 'A3 C4 F4'], G: ['G1', 'G2', 'G3 Bb3 D4'], A: ['A1', 'A2', 'A3 C#4 E4'] };
bigHit(STREET.t0, 0.95, { crash: 0.45 });
STREET_CH.forEach((chs, bar) => {
  chs.forEach((name, half) => {
    const len = STREET.bar / chs.length, t = B(STREET, bar) + half * len;
    const [low, root, up] = STREET_ROOT[name];
    pad(t, len, ms(up), 0.34 + bar * 0.04);
    strings(S.strings, t, len, m(low), 0.55, { attack: 0.05, release: 0.2, width: 0.25, cutoff: 800 });
    const r = m(root), PAT = [0, 12, 7, 12];
    const steps = 16 / chs.length;
    for (let i = 0; i < steps; i++) {
      const s16 = half * steps + i, acc = s16 % 4 === 0 || s16 === 6 || s16 === 14;
      const ti = t + i * STREET.bar / 16;
      spic(ti, r + PAT[i % 4], (acc ? 0.66 : 0.36) * (0.85 + bar * 0.03), i % 2 ? 0.45 : -0.45);
      if (acc) spic(ti, r + 12, 0.45, 0);
    }
    if (bar % 2 === 0 && half === 0) stab(t, [m(low) + 12, r, r + 7], 0.78, 0.22);
  });
  const hits = [[0, 'big', 0.92, 0], [0.75, 'small', 0.45, 0.5], [1.5, 'med', 0.68, -0.4], [2, 'big', 0.66, 0.15], [2.5, 'small', 0.35, -0.55], [3, 'med', 0.62, 0.4], [3.5, 'med', 0.52, -0.2], [3.75, 'small', 0.3, 0.3]];
  if (bar < 5) for (const [b, size, v, pan] of hits) taiko(S.taiko, B(STREET, bar, b), v, { size, pan });
  else { for (const [b, size, v, pan] of hits.slice(0, 4)) taiko(S.taiko, B(STREET, bar, b), v, { size, pan }); roll(B(STREET, bar, 2.5), B(STREET, bar, 4), 0.35, 0.9); }
  for (let i = 0; i < 16; i++) {
    frameDrum(S.perc, B(STREET, bar, i / 4), i % 4 === 0 ? 0.55 : i % 4 === 2 ? 0.42 : 0.22, { pan: i % 2 ? 0.45 : 0.15 });
    shaker(S.perc, B(STREET, bar, i / 4), i % 4 === 2 ? 0.75 : 0.32);
    if (i % 4 === 2) woodblock(S.perc, B(STREET, bar, i / 4), 0.55, { pan: i % 8 === 2 ? -0.55 : 0.55, f: i % 8 === 2 ? 880 : 1100 });
  }
});
// pipa riff
const RIFF = ['D5 F5 G5 A5 G5 F5 D5 C5 D5 A4 C5 D5 F5 D5 C5 A4', 'D5 F5 D5 F5 G5 D5 F5 G5 C5 E5 C5 E5 G5 E5 G5 C6',
  'D5 A4 D5 F5 A5 F5 D5 A4 D5 F5 G5 A5 C6 A5 G5 F5', 'F5 A5 C6 A5 F5 C5 A4 C5 E5 G5 C6 G5 E5 C5 G4 C5',
  'G4 Bb4 D5 G5 Bb5 G5 D5 Bb4 Bb4 D5 F5 Bb5 D6 Bb5 F5 D5'];
RIFF.forEach((line, bar) => line.split(' ').forEach((n, i) => {
  pluck(S.pluck, B(STREET, bar, i / 4), m(n), (i % 4 === 0 ? 0.5 : 0.34) * (bar === 2 || bar === 3 ? 0.8 : 1), { pan: 0.38, t60: 0.55, bright: 0.72, pick: 0.11, vib: 0 });
}));
// erhu leads, dizi answers, then both climb together
const bl = beatLen(STREET), sn = (b, d, n, v = 0.9) => ({ t: STREET.t0 + b * bl, d: d * bl, m: m(n), v });
erhu(S.lead, [sn(0, 0.5, 'A4'), sn(0.5, 1, 'D5', 1), sn(1.5, 0.5, 'C5'), sn(2, 0.5, 'D5'), sn(2.5, 0.5, 'F5'), sn(3, 1, 'A5', 1), sn(4, 0.75, 'G5'), sn(4.75, 0.25, 'F5'), sn(5, 0.5, 'D5'), sn(5.5, 0.5, 'F5'), sn(6, 1.4, 'G5', 1), sn(7.5, 0.45, 'C5')]);
dizi(S.lead, [sn(8, 0.45, 'A5'), sn(8.5, 0.2, 'C6'), sn(8.75, 0.72, 'D6', 1), sn(9.5, 0.45, 'C6'), sn(10, 0.45, 'A5'), sn(10.5, 0.45, 'G5'), sn(11, 0.9, 'A5'), sn(12, 0.42, 'F5'), sn(12.5, 0.42, 'G5'), sn(13, 0.42, 'A5'), sn(13.5, 0.4, 'C6'), sn(14, 0.12, 'E6'), sn(14.14, 1.5, 'D6', 1)]);
const CLIMB = [[16, 1.5, 'D5'], [17.5, 0.5, 'F5'], [18, 1, 'G5'], [19, 1, 'A5'], [20, 1, 'C#6'], [21, 1, 'D6'], [22, 2, 'E6']];
erhu(S.lead, CLIMB.map(([b, d, n]) => sn(b, d, n, 0.95)), { gain: 0.9 });
for (const [b, d, n] of CLIMB) strings(S.strings, STREET.t0 + b * bl, d * bl, m(n) - 12, 0.7, { attack: 0.05, release: 0.15, voices: 7, pan: -0.25, cutoff: 5600 });
sus(B(STREET, 2), STREET.bar * 0.95, ms('D4 F4'), 0.55); sus(B(STREET, 3), STREET.bar * 0.95, ms('C4 E4'), 0.55);
sus(B(STREET, 4), STREET.bar * 0.97, ms('Bb3 D4'), 0.66, { swell: true }); sus(B(STREET, 5), STREET.bar, ms('A3 C#4 E4'), 0.8, { swell: true });
choir(S.choir, B(STREET, 4), STREET.bar * 2, ms('A3 D4 E4'), 0.72, { attack: 1.0, release: 0.5, swell: true });
cue.gatePasses.forEach((t, i) => {                         // zheng sweeps into every gate
  const base = 3 + (i % 3);
  gliss(t - 0.2, 0.2, PENT_MIN.slice(base, base + 9), 0.55, { t60: 1.4 });
  taiko(S.taiko, t, 0.5, { size: 'med' });
});
cymbal(S.metal, cue.streetExit - 1.7, 0.7, { type: 'swell', len: 1.7 });

// burst out of the water gate
roll(cue.streetExit, HARBOR.t0 - 0.03, 0.4, 1.0, 'med');
for (const n of ms('A3 E4 A4 C#5 E5')) strings(S.strings, cue.streetExit, HARBOR.t0 - cue.streetExit, n, 0.7, { attack: 0.12, release: 0.1, tremolo: 0.45, swell: true });
gliss(cue.streetExit + 0.15, 0.82, [...PENT_MIN, m('F6'), m('G6')], 0.7, { t60: 1.8 });
cymbal(S.metal, cue.streetExit, 0.8, { type: 'swell', len: HARBOR.t0 - cue.streetExit });

// ================================================================== HARBOUR 24.6 - 35  (wings spread)
const HARBOR_CH = [
  { low: 'D2', up: 'A3 D4 F4 A4', arp: 'D4 F4 A4 D5 F5 A5', horn: 'D4' }, { low: 'F2', up: 'A3 C4 F4 A4', arp: 'C4 F4 A4 C5 F5 A5', horn: 'C4' },
  { low: 'C2', up: 'G3 C4 E4 G4', arp: 'C4 E4 G4 C5 E5 G5', horn: 'E4' }, { low: 'Bb1', up: 'Bb3 D4 F4 Bb4', arp: 'D4 F4 Bb4 D5 F5 Bb5', horn: 'F4' },
  { low: 'G1', up: 'Bb3 D4 G4 Bb4', arp: 'D4 G4 Bb4 D5 G5 Bb5', horn: 'D4' }, { low: 'A1', up: 'A3 C#4 E4 A4', arp: 'C#4 E4 A4 C#5 E5 A5', horn: 'E4' },
];
bigHit(HARBOR.t0, 1.0, { crash: 0.75, decay: 1.6 });
gong(S.metal, HARBOR.t0, 73.4, 0.75, { T: 5, partials: 38 });
stab(HARBOR.t0, ms('D2 A2 D3 A3 D4'), 0.9, 0.7);
HARBOR_CH.forEach((c, bar) => {
  const t = B(HARBOR, bar);
  pad(t, HARBOR.bar, ms(c.up), 0.4, { width: 1 });
  strings(S.strings, t, HARBOR.bar, m(c.low), 0.65, { attack: 0.1, release: 0.4, width: 0.3, cutoff: 800 });
  strings(S.strings, t, HARBOR.bar, m(c.low) + 12, 0.5, { attack: 0.1, release: 0.4, width: 0.5 });
  const a = ms(c.arp);
  for (let i = 0; i < 12; i++) {                                   // water: rolling triplets
    const k = i < 6 ? i : 11 - i;
    pluck(S.pluck, B(HARBOR, bar, i / 3), a[k], 0.3 + (i % 3 === 0 ? 0.1 : 0), { pan: -0.55 + k * 0.2, t60: 1.5, bright: 0.55, vib: 0 });
  }
  horn(S.brass, t, HARBOR.bar * 0.97, m(c.horn), 0.55, { players: 4, attack: 0.2, release: 0.35, width: 0.6 });
  horn(S.brass, t, HARBOR.bar * 0.97, m(c.low) + 12, 0.45, { players: 2, attack: 0.15, release: 0.35 });
  taiko(S.taiko, B(HARBOR, bar, 0), 0.82, { size: 'big' });
  taiko(S.taiko, B(HARBOR, bar, 2), 0.55, { size: 'med', pan: -0.35 });
  taiko(S.taiko, B(HARBOR, bar, 3.5), 0.3, { size: 'small', pan: 0.4 });
  for (let i = 0; i < 8; i++) shaker(S.perc, B(HARBOR, bar, i / 2), i % 2 ? 0.5 : 0.28);
  choir(S.choir, t, HARBOR.bar, ms(c.up).slice(0, 3), bar < 4 ? 0.45 : 0.62, { attack: 0.5, release: 0.6 });
  bell(S.bells, t, a[3] + 12, 0.28, { pan: bar % 2 ? 0.5 : -0.5 });
});
const BROAD = [...lineNotes(HARBOR, 0, PHRASE1, 0.95, 0, 2, 0.99),
  { t: B(HARBOR, 4), d: beatLen(HARBOR) * 3, m: m('G5'), v: 1 }, { t: B(HARBOR, 4, 3), d: beatLen(HARBOR), m: m('F5'), v: 0.85 },
  { t: B(HARBOR, 5), d: beatLen(HARBOR) * 2, m: m('D5'), v: 0.9 }, { t: B(HARBOR, 5, 2), d: beatLen(HARBOR) * 2, m: m('E5'), v: 0.95 }];
erhu(S.lead, BROAD, { gain: 1.1, octaveUp: true });
for (const n of BROAD) {
  strings(S.strings, n.t, n.d * 0.97, n.m, 0.72, { attack: 0.14, release: 0.3, voices: 8, pan: -0.35, cutoff: 5200, vib: 0.0052 });
  strings(S.strings, n.t, n.d * 0.97, n.m - 12, 0.6, { attack: 0.12, release: 0.3, voices: 6, pan: 0.35 });
}
cymbal(S.metal, B(HARBOR, 4) - 1.5, 0.55, { type: 'swell', len: 1.5 });
bigHit(B(HARBOR, 4), 0.7, { crash: 0.4 });
cymbal(S.metal, 35.0 - 1.4, 0.75, { type: 'swell', len: 1.4 });
roll(35.0 - beatLen(HARBOR) * 1.5, 34.97, 0.3, 0.8, 'med');

// ================================================================== ASCENT 35 - 42.66  (straight up)
const ASC_CH = [
  { low: 'Bb1', arp: 'Bb2 F3 Bb3 D4', choir: 'Bb3 D4 F4', lead: ['F4', 'Bb4'], vln: 'D5', trem: 'F5' },
  { low: 'C2', arp: 'C3 G3 C4 E4', choir: 'C4 E4 G4', lead: ['G4', 'C5'], vln: 'E5', trem: 'G5' },
  { low: 'D2', arp: 'D3 A3 D4 F4', choir: 'D4 F4 A4', lead: ['A4', 'D5'], vln: 'F5', trem: 'A5' },
  { low: 'A1', arp: 'A3 D4 E4 A4', choir: 'E4 A4 D5', lead: ['A4', 'E5'], vln: 'A5', trem: 'E6' },
];
bigHit(35.0, 1.0, { crash: 0.7 });
stab(35.0, ms('Bb1 F2 Bb2 D3'), 0.9, 0.5);
ASC_CH.forEach((c, bar) => {
  const t = B(ASCENT, bar), arp = ms(c.arp), bt = beatLen(ASCENT), v = 0.5 + bar * 0.13;
  const dur = clipDur(t, ASCENT.bar);
  for (let i = 0; i < 16; i++) {
    const ti = B(ASCENT, bar, i / 4); if (ti > CUT - 0.1) break;
    const n = arp[i % 4] + (i % 8 >= 4 ? 12 : 0);
    spic(ti, n, (i % 4 === 0 ? 0.7 : 0.48) * (0.8 + bar * 0.1), i % 2 ? 0.5 : -0.5);
    if (bar >= 2) spic(ti, n + 12, 0.3 * (0.8 + bar * 0.1), i % 2 ? -0.3 : 0.3);
  }
  pad(t, ASCENT.bar, ms(c.choir), v, { swell: true });
  strings(S.strings, t, dur, m(c.low), 0.75, { attack: 0.05, release: 0.1, width: 0.3, cutoff: 850 });
  strings(S.strings, t, dur, m(c.vln), v, { attack: 0.1, release: 0.08, voices: 8, pan: -0.4, tremolo: 0.35, swell: true, cutoff: 6500 });
  strings(S.strings, t, dur, m(c.vln) + 12, v * 0.55, { attack: 0.1, release: 0.08, voices: 6, pan: 0.4, tremolo: 0.35, swell: true, cutoff: 7500 });
  // brass climbs by leaps
  const [a, b] = c.lead.map(m);
  horn(S.brass, t, bt * 1.4, a, v + 0.15, { players: 4, bright: 1.2 });
  horn(S.brass, t + bt * 1.5, clipDur(t + bt * 1.5, bt * 2.45), b, v + 0.25, { players: 4, bright: 1.25, swell: true, release: 0.1 });
  horn(S.brass, t, bt * 1.4, a - 12, v, { players: 2 });
  horn(S.brass, t + bt * 1.5, clipDur(t + bt * 1.5, bt * 2.45), b - 12, v + 0.1, { players: 2, release: 0.1 });
  horn(S.brass, t, dur, m(c.low) + 12, v, { players: 3, swell: true, release: 0.08, bright: 1.1 });
  choir(S.choir, t, dur, ms(c.choir), 0.55 + bar * 0.15, { attack: 0.3, release: bar === 3 ? 0.1 : 0.4, swell: true });
  tremolo(S.pluck, t, dur * 0.98, m(c.trem), 0.34 + bar * 0.07, { pan: 0.45, crescendo: true });
  gliss(t, 0.28, PENT_MIN.slice(3 + bar * 2, 12 + bar * 2), 0.45 + bar * 0.08, { t60: 1.2 });
  if (bar === 0) for (let q = 0; q < 4; q++) taiko(S.taiko, B(ASCENT, 0, q), 0.82 - (q % 2) * 0.2, { size: q % 2 ? 'med' : 'big' });
  if (bar === 1) for (let e = 0; e < 8; e++) taiko(S.taiko, B(ASCENT, 1, e / 2), e % 2 ? 0.45 : 0.78, { size: e % 2 ? 'med' : 'big', pan: e % 2 ? 0.35 : -0.2 });
  if (bar === 2) for (let i = 0; i < 16; i++) { const ti = B(ASCENT, 2, i / 4); if (i % 2 === 0 || i > 11) taiko(S.taiko, ti, i % 4 === 0 ? 0.85 : 0.42 + i * 0.012, { size: i % 4 === 0 ? 'big' : 'med', pan: i % 2 ? 0.4 : -0.3 }); }
  for (let i = 0; i < 16; i++) { const ti = B(ASCENT, bar, i / 4); if (ti < CUT - 0.1) shaker(S.perc, ti, 0.3 + bar * 0.15); }
});
roll(B(ASCENT, 3), CUT - 0.04, 0.4, 1.0, 'med');
for (let q = 0; q < 4; q++) { const t = B(ASCENT, 3, q); if (t < CUT - 0.15) taiko(S.taiko, t, 0.75 + q * 0.08, { size: 'big' }); }
cymbal(S.metal, CUT - 2.8, 0.95, { type: 'swell', len: 2.8 - 0.02 });

// ================================================================== THE BREATH 42.66 - 43.5
dizi(S.lead, [{ t: 42.76, d: 0.66, m: m('A5'), v: 0.5 }], { gain: 0.9, pan: 0.1 });
bell(S.bells, 42.84, m('D6'), 0.34, { pan: -0.5 }); bell(S.bells, 43.12, m('A6'), 0.24, { pan: 0.5 });
cymbal(S.metal, 43.5 - 0.62, 0.5, { type: 'swell', len: 0.62 });

// ================================================================== REVEAL 43.5 - 54  (the endless city)
const RB = beatLen(REVEAL);
function tutti(t, dur, low, mid, ch, vel, rel = 0.6) {
  ms(low).forEach(n => strings(S.strings, t, dur, n, 0.8 * vel, { attack: 0.06, release: rel, width: 0.35, cutoff: 1100 }));
  ms(mid).forEach((n, i) => strings(S.strings, t, dur, n, 0.6 * vel, { attack: 0.1, release: rel, voices: 8, width: 1, pan: (i / 4 - 0.5) * 0.9 }));
  choir(S.choir, t, dur, ms(ch), 0.95 * vel, { attack: 0.12, release: rel + 0.3, singers: 6 });
  ms(low).forEach(n => horn(S.brass, t, dur * 0.96, n + 12, 0.62 * vel, { players: 3, attack: 0.06, release: rel * 0.7, bright: 1.1 }));
}
bigHit(43.5, 1.0, { crash: 1.0, decay: 2.2 });
taiko(S.taiko, 43.5, 1.0, { size: 'tim', midi: m('D2') });
gong(S.metal, 43.5, 73.4, 1.0, { T: 8, bloom: 0.6, partials: 46 });
fx.boom(S.hits, 43.5, 0.75, { f0: 110, f1: 36.7, T: 2.2 });
['D5', 'A5', 'F#6'].forEach((n, i) => bell(S.bells, 43.5 + i * 0.07, m(n), 0.7, { pan: (i - 1) * 0.5, T: 2.6 }));
tutti(43.5, REVEAL.bar, 'D2 A2', 'D4 F#4 A4 D5 F#5', 'D3 A3 D4 F#4 A4', 1.0);
tutti(46.5, REVEAL.bar / 2, 'G1 D2', 'D4 G4 B4 D5 G5', 'G3 B3 D4 G4 B4', 0.92, 0.35);
tutti(48.0, REVEAL.bar / 2, 'C2 G2', 'E4 G4 C5 E5 G5', 'G3 C4 E4 G4 C5', 1.0, 0.35);
for (const n of lineNotes(REVEAL, 0, PHRASE1_MAJOR, 1.0, 0, 1, 0.99)) {
  horn(S.brass, n.t, n.d * 0.96, n.m - 12, 0.95, { players: 5, bright: 1.35, width: 0.7, release: 0.2 });
  horn(S.brass, n.t, n.d * 0.93, n.m, 0.55, { players: 3, bright: 1.1, release: 0.2 });
  strings(S.strings, n.t, n.d, n.m, 0.9, { attack: 0.07, release: 0.3, voices: 9, pan: -0.35, cutoff: 6800, vib: 0.0055 });
  strings(S.strings, n.t, n.d, n.m + 12, 0.62, { attack: 0.07, release: 0.3, voices: 7, pan: 0.35, cutoff: 8500, vib: 0.0055 });
}
dizi(S.lead, lineNotes(REVEAL, 0, PHRASE1_MAJOR, 0.8, 12, 1, 0.98), { gain: 0.72, pan: 0.25 });
// cascading zheng
[[43.5, 'D4 F#4 A4 D5 F#5 A5 D6 F#6'], [45.0, 'E4 A4 B4 E5 A5 B5 E6 A6'], [46.5, 'D4 G4 B4 D5 G5 B5 D6 G6'], [48.0, 'E4 G4 C5 E5 G5 C6 E6 G6']].forEach(([t, ch]) => {
  const a = ms(ch);
  for (let i = 0; i < 16; i++) {
    const k = i < 8 ? 7 - i : i - 8;
    pluck(S.pluck, t + i * RB / 8, a[k], 0.34, { pan: -0.6 + k * 0.17, t60: 1.6, bright: 0.65, vib: 0 });
  }
});
for (const [bar, beat, size, v] of [[0, 1.5, 'med', 0.5], [0, 2, 'big', 0.85], [0, 3.5, 'med', 0.55], [1, 0, 'big', 0.92], [1, 1.5, 'med', 0.5], [1, 2, 'big', 0.9]]) taiko(S.taiko, B(REVEAL, bar, beat), v, { size, pan: size === 'med' ? 0.3 : 0 });
cymbal(S.metal, 46.5, 0.45, { type: 'crash', decay: 1.2 });
cymbal(S.metal, 48.0, 0.4, { type: 'crash', decay: 0.9 });
roll(48.55, 49.46, 0.3, 0.95, 'med');
cymbal(S.metal, 49.5 - 1.3, 0.8, { type: 'swell', len: 1.3 });
// final resolution
const END = 49.5;
bigHit(END, 1.0, { crash: 0.9, decay: 2.4 });
taiko(S.taiko, END, 1.0, { size: 'tim', midi: m('D2') });
gong(S.metal, END, 73.4, 0.9, { T: 8, bloom: 0.7, partials: 46, dur: 4.5 });
fx.boom(S.hits, END, 0.65, { f0: 100, f1: 36.7, T: 2.4 });
tutti(END, 2.9, 'D2 A2', 'D4 A4 D5 F#5 A5', 'D3 A3 D4 F#4 A4', 0.98, 1.6);
for (const [n, v] of [['D4', 0.8], ['F#4', 0.7], ['A4', 0.75], ['D5', 0.7]]) horn(S.brass, END, 2.7, m(n), v, { players: 3, attack: 0.07, release: 1.4, bright: 1.15 });
gliss(END + 0.05, 1.05, PENT_MAJ, 0.62, { t60: 2.6 });
for (const [t, n] of [[49.55, 'D6'], [49.95, 'F#6'], [50.45, 'A6'], [51.3, 'D7']]) bell(S.bells, t, m(n), 0.36, { pan: t % 1 > 0.5 ? 0.5 : -0.5, T: 2 });
dizi(S.lead, [{ t: 50.35, d: 0.42, m: m('A5'), v: 0.7 }, { t: 50.78, d: 0.38, m: m('B5'), v: 0.75 }, { t: 51.18, d: 0.12, m: m('E6'), v: 0.7 }, { t: 51.3, d: 1.7, m: m('D6'), v: 0.85 }], { gain: 0.95 });

// ================================================================== SOUND DESIGN
fx.wind(S.wind, track, [[0, 0.3], [1.2, 0.5], [2.3, 0.85], [4, 1.0], [9, 0.9], [11.5, 0.7], [13.5, 0.62], [23.2, 0.68], [24.8, 0.55], [30, 0.5], [34.9, 0.65], [36, 1.0], [41, 0.85], [42.6, 0.55], [42.9, 0.14], [43.5, 0.3], [46, 0.42], [52, 0.34], [54, 0.2]]);
fx.rumble(S.rumble, [[0, 0.4], [2.3, 0.75], [9, 0.55], [13.5, 0.7], [23.6, 0.95], [25, 0.55], [35, 0.85], [42.4, 0.65], [43, 0.12], [44.5, 0.55], [50, 0.4], [54, 0.25]]);
fx.waterfalls(S.falls, track, choreo.WORLD.waterfalls);
fx.waterSkim(S.water, track, cue.waterStart, cue.waterEnd);
fx.splash(S.water, cue.waterStart, 1.7, 0, 3);
[[26.15, 0.65, -0.6], [28.35, 0.5, 0.6], [29.9, 0.75, 0.4], [32.7, 0.55, -0.5], [34.7, 1.0, 0]].forEach(([t, s, p], i) => fx.splash(S.water, t, s, p, 20 + i));

// bridges overhead, the grand pagoda, gates, and the rush of facades
fx.whoosh(S.rush, cue.bridgePasses[0], { dur: 1.9, f0: 1900, f1: 190, gain: 0.85, pan0: -0.25, pan1: 0.3, low: 1.5, seed: 2 });
fx.boom(S.hits, cue.bridgePasses[0], 0.32, { f0: 90, f1: 34, T: 0.9 });
fx.whoosh(S.rush, cue.bridgePasses[1], { dur: 1.4, f0: 2200, f1: 240, gain: 0.65, pan0: 0.2, pan1: -0.25, low: 1.3, seed: 3 });
fx.whoosh(S.rush, cue.bridgePasses[2], { dur: 1.7, f0: 2100, f1: 180, gain: 0.85, pan0: -0.1, pan1: 0.15, low: 1.7, seed: 4 });
fx.boom(S.hits, cue.bridgePasses[2], 0.3, { f0: 86, f1: 33, T: 0.9 });
{
  const p = choreo.WORLD.grandPagoda, c = track.at(cue.pagodaPass).pos;
  const side = fx.spatial(track, cue.pagodaPass - 0.35, [p.x, c[1], p.z]).pan >= 0 ? 1 : -1;
  fx.whoosh(S.rush, cue.pagodaPass, { dur: 2.4, f0: 1300, f1: 150, gain: 0.75, pan0: 0.3 * side, pan1: 0.95 * side, low: 1.8, seed: 5 });
}
cue.gatePasses.forEach((t, i) => {
  fx.whoosh(S.rush, t, { dur: 0.85, f0: 3400, f1: 420, gain: 0.55, pan0: -0.15, pan1: -0.95, seed: 10 + i, low: 1.1 });
  fx.whoosh(S.rush, t + 0.015, { dur: 0.85, f0: 3000, f1: 380, gain: 0.55, pan0: 0.15, pan1: 0.95, seed: 20 + i, low: 1.1 });
  fx.thoom(S.rush, t, 0.55, 74 + i * 5);
});
{
  const r = rng(71); let side = 1, i = 0;
  for (let t = cue.streetEnter + 0.1; t < cue.streetExit - 0.1; t += 0.22 + r() * 0.2, side = -side, i++)
    fx.whoosh(S.rush, t, { dur: 0.34 + r() * 0.2, f0: 2600 + r() * 2400, f1: 500 + r() * 400, gain: 0.17 + r() * 0.17, pan0: side * 0.25, pan1: side * 0.98, q: 1.8, low: 0.5, seed: 100 + i });
}
[[3.25, -1, 0.34], [4.45, -1, 0.42], [5.35, 1, 0.3], [7.5, 1, 0.34], [8.55, -1, 0.38], [9.5, 1, 0.34], [12.1, -1, 0.3], [12.75, 1, 0.34],
 [26.9, -1, 0.24], [28.6, 1, 0.3], [33.1, -1, 0.34]].forEach(([t, side, g], i) => fx.whoosh(S.rush, t, { dur: 0.8, f0: 2300, f1: 330, gain: g, pan0: side * 0.2, pan1: side * 0.9, seed: 200 + i }));
fx.whoosh(S.rush, cue.streetExit, { dur: 1.8, f0: 3200, f1: 250, gain: 0.8, pan0: 0, pan1: 0, low: 1.6, seed: 7 });
fx.thoom(S.rush, cue.streetExit, 0.8, 62);

// the dragon's voice
fx.roar(S.roar, cue.roars[0] + 0.02, { dur: 2.2, gain: 0.82, base: 92, seed: 7 });
fx.roar(S.roar, cue.roars[1], { dur: 2.3, gain: 0.92, base: 88, seed: 19 });
fx.roar(S.roar, cue.roars[2], { dur: 3.4, gain: 1.0, base: 80, seed: 31 });
fx.roar(S.roar, 36.15, { dur: 1.3, gain: 0.34, base: 74, seed: 43 });

// lantern strings bursting, with pentatonic chimes
{
  const r = rng(88), notes = ms('D6 F6 G6 A6 C7 D7');
  cue.lanternBursts.forEach((t, i) => {
    if (t < 13.3 || t > DUR) return;
    const pan = (i % 2 ? 1 : -1) * (0.25 + r() * 0.5);
    fx.lanternBurst(S.foley, t, i, pan);
    bell(S.bells, t + 0.02 + r() * 0.05, notes[Math.floor(r() * notes.length)], 0.17 + r() * 0.12, { pan: -pan, T: 0.7 });
  });
}
// pull-up and climb
fx.riser(S.hits, 33.85, 35.0, 0.3, { f0: 180, f1: 3800 });
fx.boom(S.hits, 35.0, 0.85, { f0: 120, f1: 30, T: 1.7 });
fx.whoosh(S.rush, 35.15, { dur: 2.2, f0: 500, f1: 2600, gain: 0.55, pan0: 0, pan1: 0, low: 1.6, seed: 8 });
fx.riser(S.hits, 36.2, CUT, 0.3, { f0: 220, f1: 6200, pow: 2.2, q: 2.2, tone: 0.18 });
fx.cloudRush(S.rush, cue.cloudEnter - 0.15, Math.min(cue.cloudExit, CUT + 0.1), 0.5);
fx.whoosh(S.rush, 43.35, { dur: 1.6, f0: 4200, f1: 300, gain: 0.42, pan0: 0, pan1: 0, low: 1.0, seed: 9 });
// cranes, far away
fx.crane(S.amb, 5.15, -0.55, 0.28, 1); fx.crane(S.amb, 12.35, 0.6, 0.22, 2); fx.crane(S.amb, 27.4, -0.65, 0.2, 3);
fx.crane(S.amb, 46.05, 0.5, 0.3, 4); fx.crane(S.amb, 48.0, -0.55, 0.26, 5); fx.crane(S.amb, 52.0, 0.35, 0.24, 6);

// ================================================================== MIX
const MIXCFG = {
  //         gain  hall  big   duck
  strings: [1.00, 0.36, 0.00, 0.38],
  ost:     [0.95, 0.14, 0.00, 0.34],
  pluck:   [0.95, 0.24, 0.04, 0.34],
  lead:    [1.55, 0.30, 0.10, 0.22],
  brass:   [1.00, 0.34, 0.00, 0.30],
  choir:   [1.00, 0.10, 0.42, 0.30],
  taiko:   [0.90, 0.20, 0.00, 0.12],
  perc:    [0.85, 0.12, 0.00, 0.30],
  metal:   [0.90, 0.08, 0.26, 0.25],
  bells:   [0.90, 0.10, 0.40, 0.10],
  wind:    [0.50, 0.00, 0.00, 0.40],
  rush:    [0.82, 0.14, 0.00, 0.20],
  falls:   [0.72, 0.10, 0.00, 0.30],
  water:   [1.00, 0.08, 0.00, 0.22],
  foley:   [1.00, 0.22, 0.00, 0.10],
  roar:    [1.32, 0.16, 0.30, 0.00],
  rumble:  [0.60, 0.00, 0.00, 0.00],
  hits:    [0.90, 0.16, 0.00, 0.00],
  amb:     [1.00, 0.00, 0.85, 0.10],
};
const MUSIC = new Set(['strings', 'ost', 'pluck', 'lead', 'brass', 'choir', 'taiko', 'perc', 'metal', 'bells']);

// sidechain from the roar: the world makes room for the dragon
const duckEnv = new Float32Array(N);
{
  let e = 0;
  const up = 1 - Math.exp(-1 / (0.02 * SR)), down = 1 - Math.exp(-1 / (0.28 * SR));
  for (let i = 0; i < N; i++) {
    const x = Math.max(Math.abs(S.roar.L[i]), Math.abs(S.roar.R[i]));
    e += (x - e) * (x > e ? up : down);
    duckEnv[i] = clamp(e / 0.16, 0, 1);
  }
}
// muffled inside the cloud, then opening as it breaks
const MUFFLE = [[40.85, 19000], [41.35, 2600], [41.95, 3300], [42.55, 15000], [42.7, 19000]];
// the dry orchestra is cut at the breath (the lead, bells and the swell into the reveal pass through)
const GATE = [[42.62, 1], [42.74, 0], [43.44, 0], [43.49, 1]];
const gated = new Set(['strings', 'ost', 'pluck', 'brass', 'choir', 'taiko', 'perc']);

const dry = stereo(N), hallIn = stereo(N), bigIn = stereo(N);
const sections = [['intro', 0, 2.3], ['dive', 2.3, 13.5], ['street', 13.5, 23.6], ['harbor', 24.6, 35], ['ascent', 35, 42.6], ['breath', 42.8, 43.45], ['reveal', 43.5, 49.5], ['final', 49.5, 54]];
const levels = {};
for (const name of STEMS) {
  const s = S[name], [gain, hall, big, duck] = MIXCFG[name];
  const fl = new SVF(), fr = new SVF();
  if (['wind', 'rush', 'rumble', 'falls', 'water', 'hits'].includes(name)) { new Biquad().hp(name === 'hits' ? 28 : 40).run(s.L); new Biquad().hp(name === 'hits' ? 28 : 40).run(s.R); }
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    let L = s.L[i] * gain, R = s.R[i] * gain;
    if (duck) { const k = 1 - duck * duckEnv[i]; L *= k; R *= k; }
    if (MUSIC.has(name) && t > 40.85 && t < 42.72) {
      if ((i & 63) === 0 || fl.a1 === 0) { const f = curve(MUFFLE, t); fl.set(f, 0.65); fr.set(f, 0.65); }
      L = fl.p(L); R = fr.p(R);
    }
    if (gated.has(name)) { const k = curve(GATE, t); L *= k; R *= k; }
    s.L[i] = L; s.R[i] = R;
    dry.L[i] += L; dry.R[i] += R;
    hallIn.L[i] += L * hall; hallIn.R[i] += R * hall;
    bigIn.L[i] += L * big; bigIn.R[i] += R * big;
  }
  if (REPORT) levels[name] = sections.map(([, a, b]) => { let e = 0; const i0 = Math.round(a * SR), i1 = Math.round(b * SR); for (let i = i0; i < i1; i++) e += s.L[i] * s.L[i] + s.R[i] * s.R[i]; return 10 * Math.log10(e / (2 * (i1 - i0)) + 1e-12); });
}
const hallOut = reverb(hallIn, { rt60: 2.4, size: 1.25, damp: 6000, predelay: 0.017 });
const bigOut = reverb(bigIn, { rt60: 4.6, size: 2.15, damp: 4800, predelay: 0.042, lowcut: 170 });
const RETURN = [[42.62, 1], [42.95, 0.2], [43.42, 0.22], [43.5, 1]];
// the dynamic arc of the whole film: hushed opening, drive, a held breath, then everything
const ARC = [[0, 0.6], [1.9, 0.72], [2.3, 0.98], [13.4, 1.0], [13.6, 0.9], [23.4, 0.95], [24.6, 1.02], [34.8, 0.96], [35.0, 0.9], [38, 0.95], [42.5, 1.12],
  [42.8, 0.52], [43.38, 0.52], [43.5, 1.34], [46.4, 1.3], [49.4, 1.3], [49.55, 1.34], [54, 1.2]];
const master = stereo(N);
{
  const hpL = new Biquad().hp(31), hpR = new Biquad().hp(31);
  const lsL = new Biquad().loshelf(95, -2.0), lsR = new Biquad().loshelf(95, -2.0);
  const mdL = new Biquad().peak(320, 0.8, -1.5), mdR = new Biquad().peak(320, 0.8, -1.5);
  const hsL = new Biquad().hishelf(5500, 2.0), hsR = new Biquad().hishelf(5500, 2.0);
  let env = 0;
  const up = 1 - Math.exp(-1 / (0.025 * SR)), down = 1 - Math.exp(-1 / (0.22 * SR));
  for (let i = 0; i < N; i++) {
    const t = i / SR, rg = curve(RETURN, t);
    let L = dry.L[i] + (hallOut.L[i] * 0.55 + bigOut.L[i] * 0.5) * rg;
    let R = dry.R[i] + (hallOut.R[i] * 0.55 + bigOut.R[i] * 0.5) * rg;
    L = hsL.p(mdL.p(lsL.p(hpL.p(L)))); R = hsR.p(mdR.p(lsR.p(hpR.p(R))));
    const arc = curve(ARC, t) * 0.8; L *= arc; R *= arc;
    // gentle glue compression
    const x = (L * L + R * R) * 0.5;
    env += (x - env) * (x > env ? up : down);
    const lvl = 10 * Math.log10(env + 1e-12), over = lvl + 15;
    const gr = over > 0 ? db(-over * 0.3) : 1;
    const fade = Math.min(1, i / (0.02 * SR)) * (t > 52.4 ? Math.pow(Math.cos(clamp((t - 52.4) / (DUR - 52.4), 0, 1) * Math.PI / 2), 1.6) : 1);
    master.L[i] = L * gr * fade; master.R[i] = R * gr * fade;
  }
}
// loudness to -14 LUFS with a true-peak limiter
let gain = db(-14 - lufs(master)), out;
for (let pass = 0; pass < 3; pass++) {
  out = stereo(N);
  for (let i = 0; i < N; i++) { out.L[i] = master.L[i] * gain; out.R[i] = master.R[i] * gain; }
  const g = limit(out, -1.5, 5, 110);
  if (REPORT) { let min = 1, over = 0; for (let i = 0; i < N; i++) { if (g[i] < min) min = g[i]; if (g[i] < 0.891) over++; } console.log('limiter: max reduction', (20 * Math.log10(min)).toFixed(1), 'dB, >1 dB for', (100 * over / N).toFixed(1), '% of samples'); }
  const l = lufs(out);
  if (Math.abs(l + 14) < 0.2) break;
  gain *= db(-14 - l);
}
fs.mkdirSync(path.join(root, 'out'), { recursive: true });
writeWav24(path.join(root, 'out', 'soundtrack.wav'), out);

if (REPORT) {
  console.log('stem RMS dBFS      ' + sections.map(s => s[0].padStart(7)).join(''));
  for (const k of STEMS) console.log(k.padEnd(18) + levels[k].map(v => (v < -90 ? '-' : v.toFixed(0)).padStart(7)).join(''));
  console.log('master LUFS'.padEnd(18) + sections.map(([, a, b]) => lufs(out, a, Math.max(b, a + 0.45)).toFixed(1).padStart(7)).join(''));
  let dcL = 0, nan = 0, pk = 0;
  for (let i = 0; i < N; i++) { dcL += out.L[i]; if (!Number.isFinite(out.L[i]) || !Number.isFinite(out.R[i])) nan++; pk = Math.max(pk, Math.abs(out.L[i]), Math.abs(out.R[i])); }
  const band = (bus, lo, hi) => { let e = 0; const a = new Biquad().hp(Math.max(lo, 5)), b = new Biquad().lp(hi), c = new Biquad().hp(Math.max(lo, 5)), d = new Biquad().lp(hi);
    for (let i = 0; i < N; i++) { const x = d.p(c.p(b.p(a.p(bus.L[i])))); e += x * x; } return (10 * Math.log10(e / N + 1e-12)).toFixed(0); };
  const BANDS = [[5, 40], [40, 90], [90, 250], [250, 1000], [1000, 4000], [4000, 20000]];
  console.log('band RMS dBFS     ' + BANDS.map(([a, b]) => (a + '-' + b).padStart(11)).join(''));
  for (const k of [...STEMS]) console.log(k.padEnd(18) + BANDS.map(([a, b]) => band(S[k], a, b).padStart(11)).join(''));
  console.log('MASTER'.padEnd(18) + BANDS.map(([a, b]) => band(out, a, b).padStart(11)).join(''));
  // what carries each key moment (200 Hz - 5 kHz, dBFS)
  const GROUPS = { melody: ['lead'], orchestra: ['strings', 'ost', 'pluck', 'brass', 'choir'], drums: ['taiko', 'perc', 'metal'], sfx: ['wind', 'rush', 'falls', 'water', 'foley', 'hits', 'rumble'], roar: ['roar'] };
  const WIN = [['roar1', 2.4, 4.2], ['dive', 5, 11], ['street', 14, 23], ['roar2', 23.8, 25.8], ['harbor', 26, 34], ['climb', 36, 40], ['cloud', 41, 42.5], ['roar3', 44.3, 47], ['theme', 43.6, 49]];
  console.log('200-5k           ' + WIN.map(w => w[0].padStart(8)).join(''));
  for (const [g, list] of Object.entries(GROUPS)) console.log(g.padEnd(17) + WIN.map(([, a, b]) => {
    let e = 0; const f = [new Biquad().hp(200), new Biquad().lp(5000)], i0 = Math.round(a * SR), i1 = Math.round(b * SR);
    for (let i = i0; i < i1; i++) { let x = 0; for (const k of list) x += (S[k].L[i] + S[k].R[i]) * 0.5; x = f[1].p(f[0].p(x)); e += x * x; }
    return (10 * Math.log10(e / (i1 - i0) + 1e-12)).toFixed(0).padStart(8);
  }).join(''));
  console.log('master by band   ' + WIN.map(w => w[0].padStart(8)).join(''));
  for (const [lo, hi] of BANDS) console.log((lo + '-' + hi).padEnd(17) + WIN.map(([, a, b]) => {
    let e = 0; const f = [new Biquad().hp(lo), new Biquad().hp(lo), new Biquad().lp(hi), new Biquad().lp(hi)], i0 = Math.round(a * SR), i1 = Math.round(b * SR);
    for (let i = i0; i < i1; i++) { let x = (out.L[i] + out.R[i]) * 0.5; for (const q of f) x = q.p(x); e += x * x; }
    return (10 * Math.log10(e / (i1 - i0) + 1e-12)).toFixed(0).padStart(8);
  }).join(''));
  console.log('short-term LUFS per 2 s: ' + Array.from({ length: 27 }, (_, k) => lufs(out, k * 2, k * 2 + 2).toFixed(0)).join(' '));
  console.log('integrated', lufs(out).toFixed(2), 'LUFS | sample peak', (20 * Math.log10(pk)).toFixed(2), 'dBFS | DC', (dcL / N).toExponential(2), '| non-finite', nan, '| pre-gain', (20 * Math.log10(gain)).toFixed(1), 'dB');
}
console.log('wrote out/soundtrack.wav');
