// The dragon's voice: one timeline, in film seconds, shared by the picture (jaw, snarl, head) and the sound.
// Pure JS. t = when the sound starts, dur = its length, kind = which voice (audio/voice.mjs), vol = loudness.
// mouth 0..1 how wide it opens, snarl 0..1, lift = nose raised (rad), rings = visible shockwave strength,
// shake = how hard the head trembles, jaw = extra gape on top of a camera-driven roar.
export const VOCALS = [
  { t: 0.7, dur: 2.4, kind: 'rumble', vol: 0.9 },                                              // waking, deep in its chest
  { t: 5.2, dur: 1.7, kind: 'purr', vol: 1.15, mouth: 0.1, snarl: 0.1 },                       // it has seen us
  { t: 8.7, dur: 1.5, kind: 'growl', vol: 0.8, mouth: 0.3, snarl: 0.65 },
  { t: 11.9, dur: 3.0, kind: 'call', vol: 1.15, mouth: 0.9, lift: 0.2, rings: 0.4 },           // the awakening cry
  { t: 16.9, dur: 2.0, kind: 'screech', vol: 0.85, mouth: 0.75, lift: 0.1, snarl: 0.5 },       // over the edge
  { t: 22.6, dur: 1.5, kind: 'growl', vol: 1.1, mouth: 0.35, snarl: 0.6 },
  { t: 26.0, dur: 2.2, kind: 'roar', vol: 1.0, mouth: 0.9, lift: 0.06, snarl: 0.8, rings: 0.4 },  // filling the frame in the dive
  { t: 31.5, dur: 3.2, kind: 'call', vol: 1.0, mouth: 0.75, lift: 0.18 },                      // calling across the city
  { t: 36.6, dur: 1.1, kind: 'chuff', vol: 1.8, mouth: 0.3, snarl: 0.4 },
  { t: 40.8, dur: 2.2, kind: 'roar', vol: 1.05, mouth: 0.95, snarl: 0.9, rings: 0.4 },         // sweeping past the lens
  { t: 45.3, dur: 1.2, kind: 'snarl', vol: 1.15, mouth: 0.45, snarl: 0.8 },
  { t: 50.0, dur: 2.9, kind: 'slow', vol: 1.15, mouth: 0.2, snarl: 0.3 },                       // bullet time: drawn out and deep
  { t: 54.5, dur: 2.2, kind: 'call', vol: 1.45, mouth: 0.6, lift: 0.1 },
  { t: 58.3, dur: 1.3, kind: 'growl', vol: 1.65, mouth: 0.35, snarl: 0.7 },
  { t: 61.25, dur: 2.5, kind: 'roar', vol: 1.35, snarl: 0.5, shake: 1 },                        // the canyon roar (jaw: camera)
  { t: 66.7, dur: 2.7, kind: 'roar', vol: 1.35, mouth: 0.95, lift: 0.18, snarl: 0.7, rings: 0.45 }, // out of the water gate
  { t: 71.7, dur: 1.2, kind: 'chuff', vol: 1.65, mouth: 0.25 },
  { t: 77.3, dur: 2.4, kind: 'purr', vol: 1.8, mouth: 0.18, snarl: 0.15 },                     // eye to eye over the water
  { t: 81.0, dur: 2.2, kind: 'call', vol: 0.75, mouth: 0.55, lift: 0.14 },
  { t: 86.8, dur: 2.8, kind: 'roar', vol: 1.25, mouth: 0.9, lift: 0.1, snarl: 0.8, rings: 0.4 },   // off the sea
  { t: 91.7, dur: 2.1, kind: 'screech', vol: 0.95, mouth: 0.7, lift: 0.05 },
  { t: 95.4, dur: 1.9, kind: 'call', vol: 1.4, mouth: 0.55, lift: 0.1 },
  { t: 102.97, dur: 4.6, kind: 'colossal', vol: 1.65, jaw: 0.4, snarl: 1, shake: 2 },          // THE ROAR
  { t: 109.9, dur: 3.2, kind: 'call', vol: 1.45, mouth: 0.7, lift: 0.12 },                     // across the open sky
  { t: 115.9, dur: 2.6, kind: 'purr', vol: 2.4, mouth: 0.2 },                                 // it looks at us
  { t: 120.3, dur: 3.0, kind: 'call', vol: 1.05, mouth: 0.65, lift: 0.14 },                     // farewell
];

const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;

/** Lay the voice's body language over a performance at film time T. */
export function actVoice(perf, T) {
  let voice = 0, yaw = 0, pitch = 0, roll = 0, snarl = 0, jaw = 0;
  for (const v of VOCALS) {
    const x = T - v.t;
    if (x < -0.8 || x > v.dur + 0.6) continue;
    const env = ss(-0.02, 0.22, x) * (1 - ss(v.dur * 0.55, v.dur, x));
    voice = Math.max(voice, (v.mouth || 0) * env * (0.96 + 0.04 * Math.sin(x * TAU * 9)));
    snarl = Math.max(snarl, (v.snarl || 0) * ss(-0.3, 0.2, x) * (1 - ss(v.dur * 0.6, v.dur + 0.3, x)));
    jaw = Math.max(jaw, (v.jaw || 0) * env);
    if (v.lift) {           // it draws its head down to take breath, then throws it up
      pitch += v.lift * ss(-0.15, 0.6, x) * (1 - ss(v.dur * 0.5, v.dur + 0.5, x));
      pitch -= v.lift * 0.4 * ss(-0.75, -0.3, x) * (1 - ss(-0.3, 0.25, x));
    }
    const shake = v.shake ?? (v.rings ? 0.8 : 0);
    if (shake && env > 0) {
      yaw += 0.011 * shake * env * Math.sin(x * TAU * 7.3);
      roll += 0.017 * shake * env * Math.sin(x * TAU * 5.9 + 1);
      pitch += 0.008 * shake * env * Math.sin(x * TAU * 8.7 + 2);
    }
  }
  return { ...perf, yaw: perf.yaw + yaw, pitch: perf.pitch + pitch, roll: perf.roll + roll, snarl: Math.max(perf.snarl || 0, snarl), jaw: Math.max(perf.jaw || 0, jaw), voice };
}
