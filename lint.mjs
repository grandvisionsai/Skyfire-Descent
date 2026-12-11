// Camera sanity report for the edit, without rendering: node lint.mjs [shotId ...]
// Per 0.5 s: world rate, camera speed (m per film s), view turn rate (deg per film s), distance to the dragon's
// spine, where the face sits in the visible 2.39 frame (-1..1) and how far, and how much of the body is in frame.
import * as D from './src/director.js';
import * as C from './src/choreography.js';

const { vsub: sub, vdot: dot, vcross: cross, vnorm: norm, vlen: len, vadd: add, vmul: mul } = C;
const ids = process.argv.slice(2);
const picks = ids.length ? D.shots.filter(s => ids.includes(s.id)) : D.shots;
const BAR = (16 / 9) / 2.39;

function view(T, i) {
  const s = D.stateAt(T, i);
  const f = norm(sub(s.camTarget, s.camPos)), r = norm(cross(f, s.camUp)), u = cross(r, f);
  const tanV = Math.tan(s.fov * Math.PI / 360);
  return { s, f, r, u, tx: tanV * 16 / 9, ty: tanV * (1 + (BAR - 1) * s.bars) };
}
const project = (v, p) => { const d = sub(p, v.s.camPos), z = dot(d, v.f); return { x: dot(d, v.r) / (z * v.tx), y: dot(d, v.u) / (z * v.ty), z }; };

for (const shot of picks) {
  console.log(`\n== ${shot.id}  film ${shot.t0.toFixed(1)}-${shot.t1.toFixed(1)}  world ${shot.w0.toFixed(2)}-${shot.w1.toFixed(2)}`);
  console.log('   T     world rate   cam m/s  turn/s  clear   face x,y      dist   body in frame');
  let worst = { turn: 0, clear: 1e9 };
  const h = 1 / 60;
  for (let T = shot.t0; T < shot.t1 - 1e-6; T += 0.5) {
    const a = view(Math.max(shot.t0, T - h), shot.i), b = view(Math.min(shot.t1 - 1e-4, T + h), shot.i), v = view(T, shot.i);
    const dt = Math.min(shot.t1 - 1e-4, T + h) - Math.max(shot.t0, T - h);
    const speed = len(sub(b.s.camPos, a.s.camPos)) / dt;
    const turn = Math.acos(Math.min(1, dot(a.f, b.f))) * 180 / Math.PI / dt;
    const rate = (D.worldTimeAt(T + h, shot.i) - D.worldTimeAt(T - h, shot.i)) / (2 * h);
    const bent = C.bentNeck(v.s.t, v.s.perf);
    const hs = C.sAt(v.s.t), amp = C.undulationAt(hs);
    const point = d => d <= C.NECK_REACH ? bent.pts[Math.round(d / bent.step)] : C.spineAt(v.s.t, d, hs, amp).p;
    let clear = 1e9, inFrame = 0, n = 0;
    for (let d = 0; d <= 100; d += 1) {
      const p = point(d);
      clear = Math.min(clear, len(sub(p, v.s.camPos)) - (d < 8 ? 3 : 3.2 * (1 - d / 130)));
      const q = project(v, p); n++;
      if (q.z > 0 && Math.abs(q.x) < 1 && Math.abs(q.y) < 1) inFrame++;
    }
    for (const d of [3, 6, 9]) clear = Math.min(clear, len(sub(add(bent.head.p, mul(bent.head.f, d)), v.s.camPos)) - 2);
    const face = add(bent.head.p, add(mul(bent.head.u, 0.6), mul(bent.head.f, 4.5)));
    const q = project(v, face);
    const flags = [];
    if (clear < 1.2) flags.push('CLIPS DRAGON');
    if (turn > 90) flags.push('fast turn');
    if (v.s.camPos[2] < C.WORLD.quayZ && v.s.camPos[1] < 1.2) flags.push('IN WATER');
    worst = { turn: Math.max(worst.turn, turn), clear: Math.min(worst.clear, clear) };
    console.log(`${T.toFixed(1).padStart(6)} ${v.s.t.toFixed(2).padStart(7)} ${rate.toFixed(2).padStart(5)} ${speed.toFixed(0).padStart(8)} ${turn.toFixed(0).padStart(7)} ${clear.toFixed(1).padStart(7)}   ${q.z > 0 ? `${q.x.toFixed(2).padStart(5)},${q.y.toFixed(2).padStart(5)}` : '  behind   '} ${q.z.toFixed(0).padStart(6)}   ${(100 * inFrame / n).toFixed(0).padStart(3)}%  ${flags.join(' ')}`);
  }
  console.log(`   worst: turn ${worst.turn.toFixed(0)} deg/s, clearance ${worst.clear.toFixed(1)} m`);
}
