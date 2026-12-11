// Geometric clearance of the camera from all static world triangles. node clear.mjs awaken,dive,coil
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
const root = path.dirname(fileURLToPath(import.meta.url));
const shots = process.argv[2] || 'awaken,dive,coil';
const page = `<!doctype html><meta charset=utf-8><canvas id=view width=64 height=64></canvas>
<script type="importmap">{"imports":{"three":"./vendor/three.module.js"}}</script>
<script type="module">
import * as THREE from 'three';
import * as D from './src/director.js';
const post = (p, b) => fetch(p, { method: 'POST', body: b });
const q = new URLSearchParams(location.search);
(async () => {
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('view'), reversedDepthBuffer: true });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(70, 1, 0.6, 200000);
  const sun = new THREE.DirectionalLight(), hemi = new THREE.HemisphereLight();
  const ctx = { THREE, renderer, scene, camera, sun, hemi, size: { w: 64, h: 64 }, mode: 'still' };
  const mods = ['terrain', 'city', 'landmarks', 'farcity'];
  for (const n of mods) {
    const before = new Set(scene.children);
    try { await (await import('./src/' + n + '.js')).create(ctx); } catch (e) { await post('/log', 'module ' + n + ' failed ' + e.stack); }
    for (const c of scene.children) if (!before.has(c)) c.userData.mod = n;
  }
  const want = q.get('shots').split(',');
  const S = [];
  for (const s of D.shots) if (want.includes(s.id)) for (let T = s.t0; T < s.t1 - 1e-6; T += 1 / 60) { const st = D.stateAt(T, s.i); S.push({ id: s.id, T, p: st.camPos, d: 1e9, who: '' }); }
  const M = 25, CELL = 40, grid = new Map();
  S.forEach(o => { const k = o.p.map(v => Math.floor(v / CELL)).join(); (grid.get(k) || grid.set(k, []).get(k)).push(o); });
  const near = (min, max, fn) => {
    const a = [0,1,2].map(i => Math.floor((min[i] - M) / CELL)), b = [0,1,2].map(i => Math.floor((max[i] + M) / CELL));
    if ((b[0]-a[0]+1)*(b[1]-a[1]+1)*(b[2]-a[2]+1) > grid.size) {
      for (const list of grid.values()) for (const o of list) if (o.p[0] > min[0]-M && o.p[0] < max[0]+M && o.p[1] > min[1]-M && o.p[1] < max[1]+M && o.p[2] > min[2]-M && o.p[2] < max[2]+M) fn(o);
      return;
    }
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) { const l = grid.get(x+','+y+','+z); if (l) for (const o of l) fn(o); }
  };
  scene.updateMatrixWorld(true);
  const tri = new THREE.Triangle(), cp = new THREE.Vector3(), P = new THREE.Vector3(), box = new THREE.Box3(), m = new THREE.Matrix4(), sph = new THREE.Sphere();
  let ntri = 0;
  const meshes = [];
  scene.traverse(o => { if (o.isMesh && o.visible) meshes.push(o); });
  for (const o of meshes) {
    let top = o; while (top.parent && top.parent !== scene) top = top.parent;
    const g = o.geometry, pos = g.attributes.position;
    if (!pos || g.isInstancedBufferGeometry) continue;
    const idx = g.index, count = idx ? idx.count : pos.count;
    const name = (top.userData.mod || '?') + ':' + (o.name || o.parent.name || o.material.type);
    if (!g.boundingSphere) g.computeBoundingSphere();
    const n = o.isInstancedMesh ? o.count : 1;
    for (let k = 0; k < n; k++) {
      if (o.isInstancedMesh) { o.getMatrixAt(k, m); m.premultiply(o.matrixWorld); } else m.copy(o.matrixWorld);
      sph.copy(g.boundingSphere).applyMatrix4(m);
      let any = false;
      const c = sph.center, r = sph.radius;
      near([c.x-r, c.y-r, c.z-r], [c.x+r, c.y+r, c.z+r], s => { if (!any && Math.hypot(s.p[0]-c.x, s.p[1]-c.y, s.p[2]-c.z) < r + M) any = true; });
      if (!any) continue;
      for (let t = 0; t + 2 < count; t += 3) {
        const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t+1) : t+1, i2 = idx ? idx.getX(t+2) : t+2;
        tri.a.fromBufferAttribute(pos, i0).applyMatrix4(m); tri.b.fromBufferAttribute(pos, i1).applyMatrix4(m); tri.c.fromBufferAttribute(pos, i2).applyMatrix4(m);
        box.makeEmpty().expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c);
        ntri++;
        near(box.min.toArray(), box.max.toArray(), s => {
          P.set(...s.p);
          if (box.distanceToPoint(P) >= Math.min(s.d, M)) return;
          tri.closestPointToPoint(P, cp);
          const d = cp.distanceTo(P);
          if (d < s.d) { s.d = d; s.who = name; s.tri = [box.min.toArray().map(v=>v.toFixed(1)), box.max.toArray().map(v=>v.toFixed(1))].join(' to '); }
        });
      }
    }
  }
  let out = 'triangles tested ' + ntri;
  for (const id of want) {
    const L = S.filter(s => s.id === id);
    const worst = L.reduce((a, b) => b.d < a.d ? b : a);
    out += '\\n== ' + id + ': min clearance ' + (worst.d > M ? '>' + M : worst.d.toFixed(1) + ' m (' + worst.who + ') at T=' + worst.T.toFixed(2) + ' tri ' + worst.tri);
    for (let i = 0; i < L.length; i += 30) {
      const seg = L.slice(i, i + 30), w = seg.reduce((a, b) => b.d < a.d ? b : a);
      if (w.d < Number(q.get('lim') || 8)) out += '\\n   T=' + w.T.toFixed(2) + ' ' + w.d.toFixed(1) + ' m ' + w.who + ' at ' + w.p.map(v => v.toFixed(0)).join(',');
    }
  }
  await post('/log', out);
  await post('/done', '');
})().catch(e => post('/log', 'ERR ' + e.stack).then(() => post('/done', '')));
</script>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST') {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => { const s = Buffer.concat(chunks).toString(); res.end('ok'); if (url.pathname === '/log') console.log(s); else if (url.pathname === '/done') finish(); });
    return;
  }
  if (url.pathname === '/__p.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page); }
  const file = path.resolve(root, url.pathname.slice(1));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/plain', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
let child, profile;
const finish = () => { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} server.close(); setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(0); }, 500); };
server.listen(0, '127.0.0.1', () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-chrome-'));
  child = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', `--user-data-dir=${profile}`, '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-hang-monitor', `http://127.0.0.1:${server.address().port}/__p.html?shots=${shots}&lim=${process.argv[3] || 8}`], { stdio: 'ignore' });
  setTimeout(() => { console.log('timeout'); finish(); }, 280000);
});
