// Small camera tools shared by the takes. Pure JS (also imported by node tools and the soundtrack).
export const UP = [0, 1, 0];
export const BAR_VISIBLE = (16 / 9) / 2.39;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => mul(a, 1 / (len(a) || 1));
export const mix = (a, b, k) => a + (b - a) * k;
export const mix3 = (a, b, k) => add(mul(a, 1 - k), mul(b, k));
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** 6t^5 - 15t^4 + 10t^3: zero speed AND zero acceleration at both ends, for the gentlest moves. */
export const ease5 = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); };

/**
 * Monotone cubic through [[x, value], ...] (value: number or array). Continuous speed, no overshoot.
 * Beyond the ends it carries on at the end speed (the shutter needs that).
 */
export function key(x, keys) {
  if (Array.isArray(keys[0][1])) return keys[0][1].map((_, i) => key(x, keys.map(k => [k[0], k[1][i]])));
  const n = keys.length;
  const d = [];
  for (let j = 0; j < n - 1; j++) d.push((keys[j + 1][1] - keys[j][1]) / (keys[j + 1][0] - keys[j][0]));
  const m = keys.map((_, j) => j === 0 ? d[0] : j === n - 1 ? d[n - 2] : d[j - 1] * d[j] <= 0 ? 0 : 2 / (1 / d[j - 1] + 1 / d[j]));
  if (x <= keys[0][0]) return keys[0][1] + m[0] * (x - keys[0][0]);
  if (x >= keys[n - 1][0]) return keys[n - 1][1] + m[n - 1] * (x - keys[n - 1][0]);
  let j = 0;
  while (x > keys[j + 1][0]) j++;
  const h = keys[j + 1][0] - keys[j][0], t = (x - keys[j][0]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * keys[j][1] + (t3 - 2 * t2 + t) * h * m[j] + (-2 * t3 + 3 * t2) * keys[j + 1][1] + (t3 - t2) * h * m[j + 1];
}

/**
 * Smooth (C2-continuous, quintic-free Catmull-Rom with eased ends) track through [[x, [a, b, ...]], ...] — use for
 * camera moves with many keys: no kinks and no stalls at interior keys.
 */
export function flow(x, keys) {
  const n = keys.length, arr = Array.isArray(keys[0][1]);
  const val = (i, c) => arr ? keys[i][1][c] : keys[i][1];
  const dim = arr ? keys[0][1].length : 1;
  const out = [];
  let i = 0;
  while (i < n - 2 && x > keys[i + 1][0]) i++;
  const x0 = keys[i][0], x1 = keys[i + 1][0], h = x1 - x0, t = clamp((x - x0) / h, 0, 1), t2 = t * t, t3 = t2 * t;
  for (let c = 0; c < dim; c++) {
    const slope = j => (j <= 0 || j >= n - 1) ? 0 : (val(j + 1, c) - val(j - 1, c)) / (keys[j + 1][0] - keys[j - 1][0]);
    out.push((2 * t3 - 3 * t2 + 1) * val(i, c) + (t3 - 2 * t2 + t) * h * slope(i) + (-2 * t3 + 3 * t2) * val(i + 1, c) + (t3 - t2) * h * slope(i + 1));
  }
  return arr ? out : out[0];
}

/** Look point that puts `subject` at (sx, sy) of the visible 2.39 frame (-1..1, +x right, +y up). */
export function aim(pos, subject, sx, sy, fov) {
  const d = sub(subject, pos);
  const L = len(d), tv = Math.tan(fov * Math.PI / 360);
  const yaw = Math.atan2(d[0], -d[2]) - Math.atan(sx * tv * 2.39);
  const pitch = Math.asin(clamp(d[1] / L, -1, 1)) - Math.atan(sy * tv);
  return [pos[0] + Math.sin(yaw) * Math.cos(pitch) * L, pos[1] + Math.sin(pitch) * L, pos[2] - Math.cos(yaw) * Math.cos(pitch) * L];
}

/** The head's heading flattened to the horizon: f forward, r right. */
export function level(c) {
  const f = norm([c.head.f[0], 0, c.head.f[2]]);
  return { f, r: norm(cross(f, UP)) };
}

/** A point around `centre`: az 0 = dead ahead of the dragon, +PI/2 = off its right side; el above the horizon. */
export function around(c, centre, az, el, dist) {
  const { f, r } = level(c), h = Math.cos(el) * dist;
  return add(centre, [(f[0] * Math.cos(az) + r[0] * Math.sin(az)) * h, Math.sin(el) * dist, (f[2] * Math.cos(az) + r[2] * Math.sin(az)) * h]);
}

/** Roll an up vector about the view direction (positive = same sense as director.js's cam.roll). */
export function rolled(look, pos, up, a) {
  const f = norm(sub(look, pos)), r = norm(cross(f, up)), u = cross(r, f);
  return add(mul(u, Math.cos(a)), mul(r, Math.sin(a)));
}
