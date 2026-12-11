// The lantern street canyon and the lower city that fills the basin. Everything is procedural.
import * as THREE from 'three';
import * as C from './choreography.js';
import { standard, rng, SUN } from './shared.js';

const G = C.WORLD.cityGroundY;
const { STREET, STREET_GATES } = C;
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V3(0, 1, 0);

// linear-space palette
const P = {
  verm: [0.40, 0.030, 0.016], deep: [0.20, 0.018, 0.012], wood: [0.070, 0.030, 0.017],
  plaster: [0.55, 0.43, 0.30], stone: [0.33, 0.30, 0.27], bark: [0.045, 0.028, 0.022],
  teal: [0.012, 0.150, 0.130], jade: [0.030, 0.230, 0.140], amber: [0.60, 0.29, 0.028],
  slate: [0.045, 0.065, 0.105], rtile: [0.27, 0.036, 0.020], ridge: [0.030, 0.075, 0.070],
};
const TILES = [P.amber, P.amber, P.teal, P.jade, P.slate, P.slate, P.rtile];
const WALLS = [P.verm, P.verm, P.deep, P.wood, P.plaster];
const pick = (r, a) => a[Math.floor(r() * a.length) % a.length];
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ merged geometry builder
class Builder {
  constructor() { this.p = []; this.n = []; this.t = []; this.c = []; this.a = []; this.i = []; this.count = 0; }
  vert(p, n, u, v, col, info) {
    this.p.push(p.x, p.y, p.z); this.n.push(n.x, n.y, n.z); this.t.push(u, v);
    this.c.push(col[0], col[1], col[2]); this.a.push(info[0], info[1], info[2], info[3]);
    return this.count++;
  }
  /** pts: 4 local points, counter-clockwise seen from the front. */
  quad(M, pts, uvs, col, info) {
    const w = pts.map(q => V3(q[0], q[1], q[2]).applyMatrix4(M));
    const n = V3().subVectors(w[1], w[0]).cross(V3().subVectors(w[3], w[0])).normalize();
    if (!Number.isFinite(n.x) || n.lengthSq() < 0.5) n.set(0, 1, 0);
    const b = this.count;
    for (let k = 0; k < 4; k++) this.vert(w[k], n, uvs[k][0], uvs[k][1], col, Array.isArray(info[0]) ? info[k] : info);
    this.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  box(M, x0, x1, y0, y1, z0, z1, col, info = [0, 0, 0, 0], skip = '') {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    const uv = (a, b) => [[0, 0], [a, 0], [a, b], [0, b]];
    if (!skip.includes('f')) this.quad(M, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], uv(w, h), col, info);
    if (!skip.includes('k')) this.quad(M, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], uv(w, h), col, info);
    if (!skip.includes('r')) this.quad(M, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], uv(d, h), col, info);
    if (!skip.includes('l')) this.quad(M, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], uv(d, h), col, info);
    if (!skip.includes('t')) this.quad(M, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], uv(w, d), col, info);
    if (!skip.includes('b')) this.quad(M, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], uv(w, d), col, info);
  }
  /** Parametric grid: fn(i, j) -> [x, y, z, u, v, info0]. Normal = dv x du, or du x dv when flipped. */
  grid(M, nu, nv, fn, col, flip, info = [0, 0, 0, 0]) {
    const pts = [], uvs = [], ex = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const q = fn(i, j);
      pts.push(V3(q[0], q[1], q[2]).applyMatrix4(M)); uvs.push([q[3], q[4]]); ex.push(q[5] ?? info[0]);
    }
    const at = (i, j) => pts[i * nv + j];
    const base = this.count;
    const du = V3(), dv = V3(), n = V3();
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      du.subVectors(at(Math.min(nu - 1, i + 1), j), at(Math.max(0, i - 1), j));
      dv.subVectors(at(i, Math.min(nv - 1, j + 1)), at(i, Math.max(0, j - 1)));
      if (du.lengthSq() < 1e-8) du.subVectors(at(Math.min(nu - 1, i + 1), Math.min(nv - 1, j + 1)), at(Math.max(0, i - 1), Math.min(nv - 1, j + 1)));
      n.crossVectors(dv, du); if (flip) n.negate();
      if (n.lengthSq() < 1e-10) n.set(0, 1, 0); else n.normalize();
      this.vert(at(i, j), n, uvs[i * nv + j][0], uvs[i * nv + j][1], col, [ex[i * nv + j], info[1], info[2], info[3]]);
    }
    for (let i = 0; i < nu - 1; i++) for (let j = 0; j < nv - 1; j++) {
      const a = base + i * nv + j, b = a + 1, d = a + nv, c = d + 1;
      if (flip) this.i.push(a, d, b, b, d, c); else this.i.push(a, b, d, b, c, d);
    }
  }
  geom(M, g, col, info = [0, 0, 0, 0]) {
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const base = this.count, p = V3(), n = V3();
    for (let k = 0; k < pos.count; k++) {
      p.fromBufferAttribute(pos, k).applyMatrix4(M);
      n.fromBufferAttribute(nor, k).transformDirection(M);
      this.vert(p, n, uv ? uv.getX(k) : 0, uv ? uv.getY(k) : 0, col, info);
    }
    const idx = g.index;
    if (idx) for (let k = 0; k < idx.count; k++) this.i.push(base + idx.getX(k));
    else for (let k = 0; k < pos.count; k++) this.i.push(base + k);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.a, 4));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

class Instances {
  constructor() { this.m = []; this.c = []; this.d = []; }
  add(matrix, color, data) { this.m.push(matrix.clone()); this.c.push(color || [1, 1, 1]); this.d.push(data || [0, 0, 0, 0]); }
  mesh(geometry, material, { data = false, cast = false, receive = true } = {}) {
    if (!this.m.length) return null;
    const g = data ? geometry.clone() : geometry;
    if (data) g.setAttribute('iData', new THREE.InstancedBufferAttribute(new Float32Array(this.d.flat()), 4));
    const mesh = new THREE.InstancedMesh(g, material, this.m.length);
    const col = new THREE.Color();
    for (let i = 0; i < this.m.length; i++) {
      mesh.setMatrixAt(i, this.m[i]);
      mesh.setColorAt(i, col.setRGB(this.c[i][0], this.c[i][1], this.c[i][2]));
    }
    mesh.computeBoundingSphere();
    mesh.castShadow = cast; mesh.receiveShadow = receive;
    return mesh;
  }
}

// ------------------------------------------------------------------ procedural textures
function paintGlyph(g, cx, cy, size, r) {
  const stroke = (x0, y0, mx, my, x1, y1, w) => {
    let px = x0, py = y0;
    for (let k = 1; k <= 9; k++) {
      const t = k / 9, a = 1 - t;
      const x = a * a * x0 + 2 * a * t * mx + t * t * x1, y = a * a * y0 + 2 * a * t * my + t * t * y1;
      g.lineWidth = size * w * (0.62 + 0.55 * Math.sin(Math.PI * (t * 0.85 + 0.08)));
      g.beginPath(); g.moveTo(cx + px * size, cy + py * size); g.lineTo(cx + x * size, cy + y * size); g.stroke();
      px = x; py = y;
    }
  };
  const split = r() < 0.6;
  const parts = split ? [[-0.45, -0.12, -0.46, 0.46], [-0.02, 0.46, -0.46, 0.46]] : [[-0.45, 0.45, -0.47, -0.08], [-0.45, 0.45, 0.02, 0.47]];
  for (const [x0, x1, y0, y1] of parts) {
    const w = x1 - x0, h = y1 - y0, mx = (x0 + x1) / 2;
    const nh = 2 + Math.floor(r() * 2);
    for (let k = 0; k < nh; k++) {
      const y = y0 + h * (k + 0.5) / nh + (r() - 0.5) * 0.05;
      stroke(x0 + r() * w * 0.12, y + 0.01, mx, y - 0.015, x1 - r() * w * 0.12, y - 0.025, 0.075);
    }
    const vx = x0 + w * (0.3 + r() * 0.4);
    if (r() < 0.8) stroke(vx, y0, vx + 0.012, (y0 + y1) / 2, vx - 0.004, y1, 0.095);
    if (r() < 0.6) stroke(mx, y0 + h * 0.5, mx - w * 0.15, y0 + h * 0.8, x0, y1, 0.085);
    if (r() < 0.5) stroke(mx, y0 + h * 0.55, mx + w * 0.2, y0 + h * 0.8, x1, y1, 0.095);
    if (r() < 0.5) stroke(x1 - 0.08, y0 + 0.02, x1 - 0.04, y0 + 0.06, x1 - 0.02, y0 + 0.1, 0.1);
  }
}

function makeAtlas() {
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 1024;
  const g = cv.getContext('2d'), r = rng(77);
  g.lineCap = 'round'; g.lineJoin = 'round';
  const schemes = [['#a81c10', '#ffd27a'], ['#e8d6b0', '#1a1008'], ['#16254f', '#f2c25a'], ['#c9861c', '#4a0905'],
    ['#8e120c', '#ffe0a0'], ['#0f4a40', '#f3d489'], ['#b02a12', '#ffecc0'], ['#241208', '#e8b04a']];
  for (let i = 0; i < 8; i++) {
    const [bg, fg] = schemes[i], x = i * 128;
    g.fillStyle = bg; g.fillRect(x, 0, 128, 512);
    g.strokeStyle = fg; g.lineWidth = 5; g.strokeRect(x + 9, 10, 110, 492);
    g.lineWidth = 2; g.strokeRect(x + 17, 18, 94, 476);
    const n = 3 + (i % 2);
    for (let k = 0; k < n; k++) paintGlyph(g, x + 64, 40 + (k + 0.5) * 432 / n, Math.min(82, 360 / n), r);
  }
  const plaques = [['#0e1330', '#ffcf6a'], ['#2a0b06', '#ffd98a'], ['#08221d', '#f6c65c'], ['#120a06', '#ffdf9a']];
  for (let j = 0; j < 4; j++) {
    const [bg, fg] = plaques[j], x = (j % 2) * 512, y = 512 + Math.floor(j / 2) * 224;
    g.fillStyle = bg; g.fillRect(x, y, 512, 224);
    g.strokeStyle = '#c98f2c'; g.lineWidth = 16; g.strokeRect(x + 10, y + 10, 492, 204);
    g.lineWidth = 4; g.strokeRect(x + 30, y + 30, 452, 164);
    g.strokeStyle = fg;
    const n = 3 + (j % 2);
    for (let k = 0; k < n; k++) paintGlyph(g, x + 40 + (k + 0.5) * 432 / n, y + 112, 112 - n * 6, r);
  }
  g.fillStyle = '#ffffff'; g.fillRect(0, 968, 1024, 56);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return tex;
}

function makeBlossomTexture() {
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const g = cv.getContext('2d'), r = rng(31);
  g.lineCap = 'round';
  g.strokeStyle = '#3a2420';
  for (let k = 0; k < 7; k++) {
    g.lineWidth = 2 + r() * 2.5; g.beginPath(); g.moveTo(S / 2, S / 2);
    g.quadraticCurveTo(S / 2 + (r() - 0.5) * 120, S / 2 + (r() - 0.5) * 120, S / 2 + (r() - 0.5) * 190, S / 2 + (r() - 0.5) * 190); g.stroke();
  }
  const tones = ['#ffd7e4', '#ffc0d6', '#fff0f4', '#f79ebd', '#ffe3ec'];
  for (let k = 0; k < 78; k++) {
    const a = r() * 6.283, d = Math.pow(r(), 0.65) * 104;
    const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d, sz = 8 + r() * 10, rot = r() * 6.283;
    g.fillStyle = tones[Math.floor(r() * tones.length)];
    for (let p = 0; p < 5; p++) {
      const pa = rot + p * 1.2566;
      g.beginPath(); g.ellipse(x + Math.cos(pa) * sz * 0.52, y + Math.sin(pa) * sz * 0.52, sz * 0.52, sz * 0.36, pa, 0, 6.283); g.fill();
    }
    g.fillStyle = '#d8466f'; g.beginPath(); g.arc(x, y, sz * 0.2, 0, 6.283); g.fill();
    g.fillStyle = '#ffd566'; g.beginPath(); g.arc(x, y, sz * 0.09, 0, 6.283); g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

// ------------------------------------------------------------------ materials
const AA_GLSL = `float aaLine(float d, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, d); }`;
// evening mist over the lower city, only where the lens looks down into it from far above (street views untouched)
const HAZE_GLSL = `float gHz;
float cityHaze(vec3 wp) {
  vec3 v = wp - cameraPosition; float dist = length(v);
  float down = smoothstep(0.30, 0.78, -v.y / max(dist, 1.0));
  float patchy = smoothstep(0.36, 0.70, fbm2(wp.xz * 0.0062 + 3.1));
  return down * smoothstep(110.0, 520.0, dist) * (1.0 - smoothstep(1400.0, 2600.0, dist)) * (0.03 + 0.28 * patchy);
}
const vec3 MIST = vec3(0.46, 0.235, 0.100);`;
const MIST_EMIT = 'totalEmissiveRadiance = totalEmissiveRadiance * (1.0 - gHz) + MIST * gHz;';
const INFO_VARY = { vertexPars: 'attribute vec4 aInfo; varying vec4 vInfo; varying vec2 vUvm;', vertexTransform: 'vInfo = aInfo; vUvm = uv;', fragmentPars: 'varying vec4 vInfo; varying vec2 vUvm;' };

function makeMaterials() {
  const atlas = makeAtlas(), blossom = makeBlossomTexture();

  // painted timber, plaster, stone: aInfo.x selects the finish
  const paint = standard({ vertexColors: true, roughness: 0.46, metalness: 0.0 }, {
    key: 'city-paint', ...INFO_VARY,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL + 'vec3 gWash; float gGold;',
    color: `{
      float k = floor(vInfo.x + 0.5); gWash = vec3(0.0); gGold = 0.0;
      vec2 q = vUvm; float aa = max(fwidth(q.x), fwidth(q.y)) + 1e-4;
      float far = smoothstep(0.12, 0.5, aa);
      if (k == 0.0) {
        diffuseColor.rgb *= 0.86 + 0.28 * noise2(vec2(q.x * 3.0, q.y * 0.4));
        float trim = max(aaLine(abs(q.y - 0.12), 0.035, aa), aaLine(abs(q.y - 0.72), 0.025, aa)) * (1.0 - far);
        gGold = trim;
      } else if (k == 1.0) {
        float seg = floor(q.x / 3.2), x = q.x - seg * 3.2 - 1.6;
        vec3 base = mod(seg, 2.0) < 0.5 ? vec3(0.012, 0.19, 0.17) : vec3(0.018, 0.055, 0.30);
        vec2 e = vec2(x / 0.85, (q.y - 0.42) / 0.34); float r = length(e);
        float ring = aaLine(abs(r - 1.0) * 0.34, 0.035, aa);
        float petal = aaLine(abs(r - (0.5 + 0.18 * cos(atan(e.y, e.x) * 6.0))) * 0.34, 0.025, aa);
        float hoop = aaLine(abs(abs(x) - 1.42), 0.07, aa) + aaLine(abs(abs(x) - 1.24), 0.025, aa);
        float edge = aaLine(abs(q.y - 0.06), 0.045, aa) + aaLine(abs(q.y - 0.7), 0.045, aa);
        diffuseColor.rgb = mix(base, vec3(0.34, 0.03, 0.02), step(r, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.55, 0.5), aaLine(abs(abs(x) - 1.33), 0.04, aa));
        gGold = clamp(ring + petal + hoop + edge, 0.0, 1.0) * (1.0 - far * 0.7);
        gWash = vec3(0.34);
      } else if (k == 2.0) {
        diffuseColor.rgb *= 0.78 + 0.35 * fbm2(q * 0.5) - 0.18 * smoothstep(2.0, 0.0, q.y);
      } else if (k == 3.0) {
        diffuseColor.rgb *= 0.7 + 0.6 * noise2(vec2(q.x * 7.0, q.y * 0.6));
      } else if (k == 4.0) {
        diffuseColor.rgb *= 0.75 + 0.35 * fbm2(q * 1.7);
        diffuseColor.rgb *= 1.0 - 0.35 * aaLine(abs(fract(q.y / 0.7) - 0.5) * 0.7, 0.02, aa);
      } else if (k == 5.0) {
        float d1 = abs(fract((q.x + q.y) / 0.42) - 0.5) * 0.42, d2 = abs(fract((q.x - q.y) / 0.42) - 0.5) * 0.42;
        float c = max(max(aaLine(d1, 0.035, aa), aaLine(d2, 0.035, aa)), aaLine(min(q.y, 1.0 - q.y), 0.09, aa));
        if (mix(c, 0.55, far) < 0.4) discard;
      } else if (k == 6.0) {
        float c = abs(fract(q.x / 0.46) - 0.5) * 0.46;
        float raft = mix(aaLine(c, 0.11, aa), 0.5, far);
        diffuseColor.rgb = mix(vec3(0.016, 0.05, 0.045), vec3(0.26, 0.025, 0.014), raft);
        gGold = aaLine(length(vec2(c, (q.y - 0.22) * 1.2)), 0.07, aa) * (1.0 - far);
        gWash = vec3(0.30);
      } else if (k == 7.0) {
        diffuseColor.rgb *= 0.6 + 0.9 * noise3(vWorldPos * vec3(5.0, 1.2, 5.0));
      }
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.52, 0.13), gGold);
    }`,
    surface: 'roughnessFactor = mix(roughnessFactor, 0.28, gGold); metalnessFactor = mix(metalnessFactor, 0.85, gGold); if (vInfo.x > 1.5 && vInfo.x < 5.0) roughnessFactor = 0.85;',
    emissive: `{
      // warm lantern light washing up the lower storeys
      float h = vWorldPos.y - ${G.toFixed(1)};
      float low = exp(-max(h, 0.0) / 26.0);
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.46, 0.17) * (0.22 * low + gWash * low) + gGold * vec3(0.10, 0.055, 0.012);
    }`,
  });

  // paper lattice windows, glowing from inside
  const windows = standard({ vertexColors: true, roughness: 0.55 }, {
    key: 'city-window', ...INFO_VARY,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL + 'vec3 gGlow;',
    color: `{
      float seed = vInfo.y, W = vInfo.z, H = vInfo.w;
      float nb = max(1.0, floor(W / 1.85 + 0.5)), bw = W / nb;
      float bay = floor(vUvm.x / bw), x = vUvm.x - bay * bw, y = vUvm.y;
      float aa = max(fwidth(vUvm.x), fwidth(vUvm.y)) + 1e-4;
      float hs = hash11(seed * 7.31 + 3.0);
      float top = H - 0.75;
      float frame = max(aaLine(min(x, bw - x), 0.10, aa), max(aaLine(min(y, H - y), 0.10, aa), aaLine(abs(y - top), 0.07, aa)));
      frame = max(frame, aaLine(abs(x - bw * 0.5), 0.035, aa));
      float cx = x - bw * 0.5, cy = y - top * 0.5, lat = 0.0;
      if (y > top) {
        lat = max(aaLine(abs(fract((x + y) / 0.3) - 0.5) * 0.3, 0.022, aa), aaLine(abs(fract((x - y) / 0.3) - 0.5) * 0.3, 0.022, aa));
      } else if (hs < 0.3) {
        lat = max(aaLine(abs(fract(cx / 0.30) - 0.5) * 0.30, 0.020, aa), aaLine(abs(fract(cy / 0.44) - 0.5) * 0.44, 0.020, aa));
      } else if (hs < 0.58) {
        lat = max(aaLine(abs(fract((cx + cy) / 0.42) - 0.5) * 0.42, 0.022, aa), aaLine(abs(fract((cx - cy) / 0.42) - 0.5) * 0.42, 0.022, aa));
      } else if (hs < 0.82) {
        float d = max(abs(cx), abs(cy) - max(0.0, top * 0.5 - bw * 0.5));
        lat = aaLine(abs(fract(d / 0.22) - 0.5) * 0.22, 0.020, aa) * step(0.12, min(abs(cx), abs(cy)) + step(bw * 0.3, d));
      } else {
        float R = min(bw, top) * 0.36, rr = length(vec2(cx, cy));
        lat = max(aaLine(abs(rr - R), 0.05, aa), step(R, rr) * aaLine(abs(fract(atan(cy, cx) * 2.5465) - 0.5) * 0.39 * rr, 0.020, aa));
      }
      float cover = clamp(max(frame, lat), 0.0, 1.0);
      cover = mix(cover, 0.34, smoothstep(0.06, 0.30, aa));
      float hh = hash12(vec2(seed * 3.7, bay * 5.1 + 1.0));
      float lit = step(0.40, hash12(vec2(bay + 2.0, seed * 13.7)));
      vec3 paper = mix(vec3(1.0, 0.34, 0.06), vec3(1.0, 0.62, 0.24), hh);
      float glow = lit * (0.85 + 1.5 * hh * hh) * (1.2 - 0.62 * clamp(y / H, 0.0, 1.0));
      glow *= 0.62 + 0.76 * noise2(vec2(vUvm.x * 1.3 + seed * 41.0, vUvm.y * 0.8));
      glow += (1.0 - lit) * 0.06;
      gGlow = paper * glow * (1.0 - cover) * 0.92 + paper * lit * cover * 0.035;
      diffuseColor.rgb *= mix(vec3(0.30, 0.19, 0.10), vec3(0.14, 0.030, 0.018), cover);
    }`,
    emissive: 'totalEmissiveRadiance += gGlow;',
  });

  // glazed tile roofs: geometry carries the corrugation, aInfo.x = crest (0 valley, 1 ridge)
  const roof = standard({ vertexColors: true, roughness: 0.30, metalness: 0.22 }, {
    key: 'city-roof', ...INFO_VARY,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL,
    color: `{
      float aa = fwidth(vUvm.y) + 1e-4;
      float far = smoothstep(0.1, 0.45, max(aa, fwidth(vUvm.x)));
      float row = floor(vUvm.y / 0.46);
      float joint = aaLine(abs(fract(vUvm.y / 0.46) - 0.5) * 0.46, 0.035, aa);
      float var_ = hash12(vec2(floor(vUvm.x / 0.6), row));
      diffuseColor.rgb *= mix(0.58 + 0.55 * vInfo.x, 0.82, far) * (1.0 - 0.38 * joint * (1.0 - far)) * mix(0.8 + 0.42 * var_, 1.0, far);
      diffuseColor.rgb += vec3(0.05, 0.035, 0.0) * step(0.93, var_) * (1.0 - far);
    }`,
    surface: 'roughnessFactor = 0.24 + 0.22 * noise2(vUvm * 2.3);',
  });

  const gold = standard({ vertexColors: true, color: 0xffffff, roughness: 0.27, metalness: 1.0 }, {
    key: 'city-gold', emissive: 'totalEmissiveRadiance += vec3(0.10, 0.055, 0.012);',
  });

  // banners, awnings and sign boards. aInfo = (kind, phase, wave weight, time the dragon passes)
  const cloth = standard({ vertexColors: true, map: atlas, roughness: 0.72, side: THREE.DoubleSide }, {
    key: 'city-cloth',
    vertexPars: INFO_VARY.vertexPars,
    vertexTransform: `vInfo = aInfo; vUvm = uv;
      {
        float w = aInfo.z, dt = uTime - aInfo.w;
        float gust = dt > -0.12 ? exp(-max(dt, 0.0) * 1.1) * smoothstep(-0.12, 0.2, dt) : 0.0;
        float sway = 0.13 * sin(uTime * 2.1 + aInfo.y + w * 4.0) + 0.05 * sin(uTime * 4.3 + aInfo.y * 2.0 + w * 9.0);
        transformed += objectNormal * w * (sway + gust * (0.55 + 0.75 * sin(dt * 8.0 + w * 3.5 + aInfo.y)));
        transformed.y += w * w * gust * 0.8;
      }`,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL,
    color: `if (vInfo.x > 0.5 && vInfo.x < 1.5) {
        float aa = fwidth(vUvm.x) + 1e-4;
        float stripe = mix(step(0.5, fract(vUvm.x / 1.1)), 0.5, smoothstep(0.2, 0.6, aa));
        diffuseColor.rgb = mix(vColor.rgb, vec3(0.66, 0.47, 0.24), stripe * 0.8);
        diffuseColor.rgb *= 0.86 + 0.28 * noise2(vUvm * 3.0);
        if (vUvm.y < 0.0 && -vUvm.y > 0.12 + 0.22 * abs(sin(vUvm.x * 5.7))) discard;
      }`,
    emissive: `{
      // thin silk and paper let the lantern light through
      float k = vInfo.x < 1.5 ? 0.16 : 0.34;
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.62, 0.36) * k;
    }`,
  });

  const column = standard({ vertexColors: true, roughness: 0.28, metalness: 0.1 }, {
    key: 'city-column',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.45, 0.16) * 0.25 * exp(-max(vWorldPos.y - 24.0, 0.0) / 26.0);',
  });
  const trim = standard({ vertexColors: true, roughness: 0.42 }, {
    key: 'city-trim',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.5, 0.2) * 0.30 * exp(-max(vWorldPos.y - 24.0, 0.0) / 30.0);',
  });
  const cap = standard({ roughness: 0.25, metalness: 0.35 }, { key: 'city-cap', emissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.06;' });

  const lantern = standard({ vertexColors: true, roughness: 0.6 }, {
    key: 'city-lantern',
    vertexPars: 'attribute vec4 iData; varying vec4 vData; varying vec3 vLocal;',
    vertexTransform: `vData = iData; vLocal = position;
      {
        float dt = uTime - iData.x;
        float amp = dt > -0.1 ? exp(-max(dt, 0.0) * 0.85) * smoothstep(-0.1, 0.18, dt) : 0.0;
        float a = 0.075 * sin(uTime * 1.9 + iData.y) + amp * 0.65 * sin(dt * 6.2 + iData.y * 0.3);
        float b = 0.055 * sin(uTime * 1.35 + iData.y * 2.3) + amp * (0.45 + 0.7 * sin(dt * 5.1));
        float ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b);
        transformed.yz = vec2(ca * transformed.y - sa * transformed.z, sa * transformed.y + ca * transformed.z);
        transformed.xy = vec2(cb * transformed.x - sb * transformed.y, sb * transformed.x + cb * transformed.y);
      }`,
    fragmentPars: 'varying vec4 vData; varying vec3 vLocal;',
    emissive: `if (vColor.r > 0.3 && vColor.g < 0.1) {
        float ang = atan(vLocal.x, vLocal.z);
        float rib = 0.72 + 0.28 * smoothstep(0.0, 0.55, abs(sin(ang * 7.0)));
        float yy = (vLocal.y + 1.05) / 0.55;
        float core = exp(-yy * yy * 1.3);
        float fl = 0.9 + 0.1 * sin(uTime * 11.0 + vData.y * 7.0) * sin(uTime * 7.3 + vData.y);
        totalEmissiveRadiance += mix(vec3(1.0, 0.07, 0.012), vec3(1.0, 0.45, 0.07), core) * (1.1 + 4.2 * core) * rib * fl * vData.z;
      } else totalEmissiveRadiance += diffuseColor.rgb * 0.35;`,
  });

  const mini = standard({ color: 0x180402, roughness: 0.7 }, {
    key: 'city-mini',
    emissive: 'totalEmissiveRadiance += vec3(1.0, 0.30, 0.05) * (3.6 + 1.4 * sin(uTime * 5.0 + vWorldPos.x * 3.0 + vWorldPos.z * 1.7));',
  });

  const petals = standard({ map: blossom, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.8 }, {
    key: 'city-blossom',
    vertexTransform: `#ifdef USE_INSTANCING
        {
          vec3 o = instanceMatrix[3].xyz;
          float ph = o.x * 0.37 + o.z * 0.23;
          transformed.x += 0.07 * sin(uTime * 2.2 + ph);
          transformed.y += 0.05 * sin(uTime * 3.1 + ph * 1.7);
        }
      #endif`,
    emissive: `{
        vec3 vd = normalize(vWorldPos - cameraPosition);
        float back = pow(max(dot(vd, uSunDir), 0.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * (vec3(0.22, 0.12, 0.15) + vec3(1.5, 0.75, 0.40) * back);
      }`,
  });

  // wet flagstone street: analytic reflection of the lit facades
  const street = standard({ roughness: 0.7, metalness: 0.0, color: 0xffffff }, {
    key: 'city-street',
    vertexPars: 'attribute vec2 aStreet; attribute vec4 aDir; varying vec2 vStreet; varying vec4 vDir;',
    vertexTransform: 'vStreet = aStreet; vDir = aDir;',
    fragmentPars: 'varying vec2 vStreet; varying vec4 vDir; float gWet; vec3 gRefl;' + AA_GLSL,
    color: `{
      float s = vStreet.x, l = vStreet.y;
      float aa = max(fwidth(s), fwidth(l)) + 1e-4;
      float far = smoothstep(0.15, 0.7, aa);
      bool royal = abs(l) < 3.6;
      vec2 sz = royal ? vec2(3.2, 1.8) : vec2(1.5, 0.95);
      float row = floor(l / sz.y);
      vec2 q = vec2(s + row * 0.77 * sz.x, l);
      vec2 cell = floor(q / sz);
      vec2 f = fract(q / sz) * sz;
      float groove = aaLine(min(min(f.x, sz.x - f.x), min(f.y, sz.y - f.y)), 0.04, aa) * (1.0 - far);
      float h = hash12(cell + 17.0);
      vec3 col = royal ? vec3(0.20, 0.175, 0.15) : vec3(0.085, 0.078, 0.080);
      col *= 0.72 + 0.55 * h + 0.18 * noise2(vec2(s, l) * 2.6) * (1.0 - far);
      col *= 1.0 - 0.6 * groove;
      col = mix(col, vec3(0.30, 0.19, 0.06), aaLine(abs(abs(l) - 3.75), 0.16, aa));
      float drift = smoothstep(6.5, 12.5, abs(l)) * smoothstep(0.35, 0.75, noise2(vec2(s * 0.16, l * 0.4)));
      vec2 pc = vec2(s, l) * 4.5; vec2 pi = floor(pc);
      float pet = step(0.86 - 0.28 * drift, hash12(pi)) * smoothstep(0.45, 0.2, length(fract(pc) - 0.5)) * drift * (1.0 - far);
      col = mix(col, vec3(0.78, 0.30, 0.42), pet);
      diffuseColor.rgb = col;
      float pud = fbm2(vec2(s * 0.065, l * 0.17));
      gWet = clamp(smoothstep(0.30, 0.62, pud) + 0.35 * groove, 0.0, 1.0) * (1.0 - pet);
      diffuseColor.rgb *= mix(1.0, 0.5, gWet);

      // mirror ray against the two facade planes, in street coordinates
      vec3 V = normalize(vWorldPos - cameraPosition);
      vec2 jit = vec2(noise2(vec2(s * 2.1, l * 2.1)) - 0.5, noise2(vec2(s * 2.1 + 31.0, l * 2.1)) - 0.5) * (1.0 - far);
      vec3 N = normalize(vec3(jit.x * mix(0.10, 0.018, gWet), 1.0, jit.y * mix(0.10, 0.018, gWet)));
      vec3 R = reflect(V, N);
      float rl = dot(R.xz, vDir.zw), rs = dot(R.xz, vDir.xy), ru = max(R.y, 0.02);
      float side = rl >= 0.0 ? 1.0 : -1.0;
      float d = (side * 14.3 - l) / (side * max(abs(rl), 0.03));
      vec3 sum = vec3(0.0);
      float spread = mix(2.6, 0.55, gWet);
      for (int i = 0; i < 6; i++) {
        float t = (float(i) + 0.5) / 6.0 - 0.5;
        float hh = d * ru + t * spread * (1.0 + d * 0.06), sh = s + d * rs + t * 0.35;
        if (hh < 0.0 || hh > 46.0) continue;
        float fl = floor(hh / 6.2), fy = hh - fl * 6.2;
        float bay = floor(sh / 3.1);
        float lit = step(0.32, hash12(vec2(bay, fl + side * 9.0)));
        float win = lit * smoothstep(0.5, 1.2, fy) * smoothstep(5.0, 4.0, fy) * smoothstep(0.1, 0.45, fract(sh / 3.1)) * smoothstep(0.9, 0.55, fract(sh / 3.1));
        vec2 lp = vec2((fract(sh / 3.4) - 0.5) * 3.4, hh - 4.7);
        float lamp = exp(-dot(lp, lp) * 1.4) * step(fl, 0.5);
        sum += vec3(1.0, 0.45, 0.12) * win * 1.5 + vec3(1.0, 0.16, 0.03) * lamp * 7.0;
      }
      float fres = 0.04 + 0.96 * pow(1.0 - clamp(-V.y, 0.0, 1.0), 5.0);
      gRefl = sum / 6.0 * (0.10 + 0.9 * fres) * mix(0.35, 1.5, gWet) * exp(-d / 90.0);
    }`,
    surface: 'roughnessFactor = mix(0.74, 0.07, gWet); metalnessFactor = 0.12 * gWet;',
    emissive: `{
      float l = vStreet.y, s = vStreet.x;
      float edge = exp(-pow((abs(l) - 12.6) / 2.8, 2.0));
      float pools = 0.45 + 0.55 * pow(0.5 + 0.5 * cos(s * 1.848), 2.0);
      totalEmissiveRadiance += gRefl + diffuseColor.rgb * vec3(1.0, 0.40, 0.11) * (edge * pools * 2.3 + 0.16);
    }`,
  });

  // ---------------- lower city (instanced LOD)
  const INST_SCALE = `
    #ifdef USE_INSTANCING
      vScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
      vSeed = fract(instanceMatrix[3].x * 0.0713 + instanceMatrix[3].z * 0.1379);
    #else
      vScale = vec3(1.0); vSeed = 0.5;
    #endif`;
  const lodWall = standard({ roughness: 0.8 }, {
    key: 'city-lodwall',
    vertexPars: 'varying vec3 vScale; varying float vSeed; varying vec3 vNrm;',
    vertexTransform: INST_SCALE + '\nvNrm = normal;',
    fragmentPars: 'varying vec3 vScale; varying float vSeed; varying vec3 vNrm; vec3 gGlow;' + AA_GLSL + HAZE_GLSL,
    color: `{
      gGlow = vec3(0.0);
      gHz = cityHaze(vWorldPos);
      if (abs(vNrm.y) < 0.5) {
        float u = abs(vNrm.x) > 0.5 ? (vObjPos.z + 0.5) * vScale.z : (vObjPos.x + 0.5) * vScale.x;
        float wlen = abs(vNrm.x) > 0.5 ? vScale.z : vScale.x;
        float v = vObjPos.y * vScale.y;
        float aa = max(fwidth(u), fwidth(v)) + 1e-4;
        float far = smoothstep(0.5, 1.8, aa);
        float nb = max(2.0, floor(wlen / 2.8)); float bw = wlen / nb;
        float bay = floor(u / bw), fl = floor(v / 3.9);
        float bx = u - bay * bw, fy = v - fl * 3.9;
        float col_ = aaLine(min(bx, bw - bx), 0.2, aa);
        float win = smoothstep(0.7 - aa, 0.7 + aa, fy) * smoothstep(3.0 + aa, 3.0 - aa, fy) * (1.0 - col_);
        float beam = smoothstep(3.2 - aa, 3.2 + aa, fy);
        float lit = step(0.46, hash12(vec2(bay + vSeed * 57.0, fl + vSeed * 23.0 + (abs(vNrm.x) > 0.5 ? 7.0 : 0.0))));
        win = mix(win, 0.42, far);
        float litv = mix(lit, 0.54, far);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.06, 0.025, 0.018), win * 0.85);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.09, 0.085), mix(beam, 0.18, far) * 0.8);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.025, 0.014), col_ * 0.7 * (1.0 - far));
        gGlow = vec3(1.0, 0.46, 0.13) * win * litv * (1.3 + 1.2 * hash11(bay + vSeed * 9.0)) * (1.0 - 0.45 * clamp((fy - 0.7) / 2.3, 0.0, 1.0));
        diffuseColor.rgb *= 1.0 - 0.45 * smoothstep(vScale.y - 1.4, vScale.y, v);
      }
      diffuseColor.rgb *= 1.0 - gHz;
    }`,
    emissive: 'totalEmissiveRadiance += gGlow + diffuseColor.rgb * vec3(1.0, 0.45, 0.18) * 0.14;' + MIST_EMIT,
  });

  // glazed tile roofs seen from the air: ribs running down each slope, ridge and hip tiles, a shadowed eave
  // aRidge: 0 tiles, 1 main ridge, 2 hip ridges, 3 eave edge.  aTile: (across, down the slope, 1 on the end slopes)
  const lodRoof = standard({ vertexColors: true, roughness: 0.5, metalness: 0.08, side: THREE.DoubleSide }, {
    key: 'city-lodroof',
    vertexPars: 'attribute float aRidge; attribute vec3 aTile; varying float vRidge; varying vec3 vTile; varying vec3 vScale; varying float vSeed; varying vec2 vSunAxis; varying float vSunFace;',
    vertexTransform: INST_SCALE + `
      vRidge = aRidge; vTile = aTile; vSunAxis = vec2(0.0); vSunFace = 0.0;
      #ifdef USE_INSTANCING
        {
          vec2 sun = normalize(vec2(${SUN.x.toFixed(4)}, ${SUN.z.toFixed(4)}));
          vSunAxis = vec2(dot(normalize(instanceMatrix[0].xz), sun), dot(normalize(instanceMatrix[2].xz), sun));
          vec3 wn = mat3(instanceMatrix) * (normal / (vScale * vScale));
          vSunFace = dot(wn.xz, sun) / max(length(wn.xz), 1e-5);
        }
      #endif`,
    fragmentPars: 'varying float vRidge; varying vec3 vTile; varying vec3 vScale; varying float vSeed; varying vec2 vSunAxis; varying float vSunFace; float gRidge;' + AA_GLSL + HAZE_GLSL,
    color: `{
      float end = step(0.5, vTile.z);
      float u = vTile.x * mix(vScale.x, vScale.z, end);
      vec3 base = diffuseColor.rgb;
      float glaze = smoothstep(0.10, 0.30, base.r);                       // golden roofs
      float grey = 1.0 - smoothstep(0.02, 0.05, max(base.g, base.b) - base.r);
      vec3 ridgeCol = mix(mix(vec3(0.34, 0.215, 0.07), vec3(0.17, 0.15, 0.125), grey), vec3(0.74, 0.43, 0.085), glaze);
      gRidge = 0.0;
      if (vRidge < 0.5) {
        float p = u / 1.55 + vSeed;
        float aa = fwidth(p) + 1e-4;
        float far = smoothstep(0.20, 0.55, aa);
        float rib = cos(6.28318 * p), flank = sin(6.28318 * p) * -mix(vSunAxis.x, vSunAxis.y, end);
        float groove = smoothstep(0.55, 0.95, -rib);
        float tone = mix(1.04 + 0.22 * rib - 0.42 * groove + 0.30 * flank, 0.93, far);
        float down = vTile.y * 0.8 * mix(vScale.z, vScale.x, end) / 2.1;
        float aad = fwidth(down) + 1e-4;
        tone *= 1.0 - 0.20 * aaLine(abs(fract(down) - 0.5), 0.07, aad) * (1.0 - smoothstep(0.2, 0.5, aad));
        float n = noise2(vWorldPos.xz * 0.17 + vSeed * 31.0), n2 = noise2(vWorldPos.xz * 0.55 + 7.0);
        float cell = hash12(vec2(floor(p), floor(down * 0.5)) + vSeed * 91.0);
        tone *= (0.74 + 0.52 * n) * mix(0.88 + 0.24 * cell, 1.0, far);
        diffuseColor.rgb = base * tone;
        float moss = smoothstep(0.56, 0.80, n2 * 0.55 + n * 0.45) * (1.0 - glaze * 0.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.052, 0.058, 0.034), moss * 0.45);
        // drip tiles along the eave, a dark seam under the ridge
        float aat = fwidth(vTile.y) + 1e-4;
        diffuseColor.rgb *= 1.0 + 0.45 * smoothstep(0.90 - aat, 0.90 + aat, vTile.y);
        diffuseColor.rgb *= 1.0 - 0.45 * (1.0 - smoothstep(0.04, 0.16, vTile.y));
      } else if (vRidge < 1.5) {
        diffuseColor.rgb = ridgeCol; gRidge = 1.0;
      } else if (vRidge < 2.5) {
        diffuseColor.rgb = mix(base * 0.55, ridgeCol, 0.62); gRidge = 0.4;
      } else {
        float p = u / 1.05, aa = fwidth(p) + 1e-4;
        float dots = aaLine(abs(fract(p) - 0.5), 0.2, aa) * (1.0 - smoothstep(0.2, 0.5, aa));
        diffuseColor.rgb = mix(base * 0.16, ridgeCol * 0.75, dots);
      }
      // the low sun rakes across: one side of every ridge warm, the other deep
      diffuseColor.rgb *= mix(0.66, 1.52, smoothstep(-0.75, 0.75, vSunFace)) * (0.9 + 0.2 * vSeed);
      gHz = cityHaze(vWorldPos);
      diffuseColor.rgb *= 1.0 - gHz;
    }`,
    surface: 'if (gRidge > 0.9) { roughnessFactor = 0.34; metalnessFactor = 0.45; }',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * (0.04 + 0.08 * gRidge + 0.10 * smoothstep(0.2, 0.5, vColor.r));' + MIST_EMIT,
  });

  // courtyard walls: plaster or red lacquer under a little tiled coping
  const lodFence = standard({ roughness: 0.78 }, {
    key: 'city-lodfence',
    fragmentPars: HAZE_GLSL,
    color: `{
      if (vObjPos.y > 0.79) diffuseColor.rgb = vec3(0.075, 0.085, 0.095) * (0.8 + 0.5 * noise2(vWorldPos.xz * 1.4));
      else diffuseColor.rgb *= 0.8 + 0.35 * noise2(vWorldPos.xz * 0.6 + vWorldPos.y);
      gHz = cityHaze(vWorldPos);
      diffuseColor.rgb *= 1.0 - gHz;
    }`,
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.45, 0.16) * 0.12;' + MIST_EMIT,
  });

  // the ground between the houses. uv = metres from the block centre, aInfo = (block kind, seed)
  const ground = standard({ vertexColors: true, roughness: 0.86 }, {
    key: 'city-ground', ...INFO_VARY,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL + HAZE_GLSL,
    color: `{
      vec2 q = vUvm; float k = floor(vInfo.x + 0.5);
      float aa = max(fwidth(q.x), fwidth(q.y)) + 1e-4;
      float near_ = 1.0 - smoothstep(0.25, 1.1, aa);
      vec2 s = q / vec2(2.3, 1.5); s.x += 0.5 * floor(s.y);
      vec2 f = fract(s);
      float joint = 1.0 - smoothstep(0.03, 0.03 + aa, min(min(f.x, 1.0 - f.x) * 2.3, min(f.y, 1.0 - f.y) * 1.5));
      float n = noise2(vWorldPos.xz * 0.13), m = noise2(vWorldPos.xz * 0.5 + 11.0);
      diffuseColor.rgb *= (0.68 + 0.5 * n + 0.22 * m) * (1.0 - 0.45 * joint * near_) * mix(1.0, 0.8 + 0.4 * hash12(floor(s) + vInfo.y * 53.0), near_);
      if (k == 1.0) {
        // courtyard: a pale processional path to the main hall, planting beds either side
        float path = aaLine(abs(q.x), 1.9, aa) * step(abs(q.y), 24.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.160, 0.115) * (0.8 + 0.3 * m), path);
        float bed = aaLine(abs(abs(q.x) - 7.0), 2.2, aa) * aaLine(abs(q.y - 1.0), 6.0, aa);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.030, 0.048, 0.022) * (0.5 + 1.1 * m), bed * 0.85);
      } else if (k == 2.0) {
        diffuseColor.rgb = mix(vec3(0.026, 0.042, 0.022), vec3(0.070, 0.074, 0.030), smoothstep(0.35, 0.65, n)) * (0.6 + 0.8 * m);
        float walk = aaLine(abs(abs(q.x - 5.0 * sin(q.y * 0.13)) - 0.0), 1.3, aa);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.19, 0.155, 0.11), walk);
      }
      // narrow lanes between blocks
      float lane = smoothstep(21.4 - aa, 21.4 + aa, max(abs(q.x), abs(q.y)));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.135, 0.108, 0.086) * (0.75 + 0.5 * m), lane);
      gHz = cityHaze(vWorldPos);
      diffuseColor.rgb *= 1.0 - gHz;
    }`,
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.50, 0.20) * 0.10;' + MIST_EMIT,
  });

  // soft shadows thrown away from the low sun, and pools of light under the lamps
  const decal = (blend, frag) => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: blend,
    vertexShader: `varying vec2 vQ; varying vec2 vHalf; varying vec3 vCol; varying vec3 vW;
      void main() {
        vec3 sc = vec3(length(instanceMatrix[0].xyz), 1.0, length(instanceMatrix[2].xyz));
        vHalf = sc.xz * 0.5; vQ = position.xz * sc.xz;
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #else
          vCol = vec3(1.0);
        #endif
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `varying vec2 vQ; varying vec2 vHalf; varying vec3 vCol; varying vec3 vW;
      float fade(vec3 wp) { return 1.0 - smoothstep(700.0, 1300.0, length(wp - cameraPosition)); }
      void main() { ${frag} }`,
  });
  const shade = decal(THREE.NormalBlending, `
    vec2 d = abs(vQ) - (vHalf - 4.5);
    float r = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    float a = (1.0 - smoothstep(0.0, 4.5, r)) * 0.62 * fade(vW);
    if (a < 0.004) discard;
    gl_FragColor = vec4(0.010, 0.006, 0.014, a);`);
  const pool = decal(THREE.AdditiveBlending, `
    vec2 d = vQ / vHalf; float k = dot(d, d);
    float a = (exp(-k * 4.2) - exp(-4.2)) * fade(vW);
    if (a < 0.002) discard;
    gl_FragColor = vec4(vCol * a * 0.85, 1.0);`);

  const lodTree = standard({ roughness: 0.95, flatShading: true }, {
    key: 'city-lodtree',
    fragmentPars: HAZE_GLSL,
    color: 'diffuseColor.rgb *= 0.65 + 0.7 * noise3(vWorldPos * 0.9); gHz = cityHaze(vWorldPos); diffuseColor.rgb *= 1.0 - gHz;',
    emissive: `totalEmissiveRadiance += diffuseColor.rgb * (0.07 + 0.55 * pow(max(dot(normalize(vWorldPos - cameraPosition), uSunDir), 0.0), 3.0));` + MIST_EMIT,
  });
  const lodPagoda = standard({ vertexColors: true, roughness: 0.38, metalness: 0.2, side: THREE.DoubleSide }, {
    key: 'city-lodpagoda',
    color: 'diffuseColor.rgb *= 0.8 + 0.4 * noise3(vWorldPos * 0.6);',
    emissive: `if (vColor.g < 0.05 && vColor.r > 0.2) {
        float h = vWorldPos.y;
        float w = step(0.45, fract((vWorldPos.x + vWorldPos.z) * 0.42));
        totalEmissiveRadiance += vec3(1.0, 0.42, 0.10) * w * 0.9;
      } else totalEmissiveRadiance += diffuseColor.rgb * 0.05;`,
  });
  const lamp = standard({ color: 0x201004, roughness: 0.8 }, {
    key: 'city-lamp',
    emissive: 'totalEmissiveRadiance += vColor.rgb * 6.5;',
  });
  // avenues. uv = (metres across, metres along)
  const paving = standard({ vertexColors: true, roughness: 0.62 }, {
    key: 'city-paving', ...INFO_VARY,
    fragmentPars: INFO_VARY.fragmentPars + AA_GLSL + HAZE_GLSL,
    color: `{
      float x = vUvm.x, y = vUvm.y;
      float aa = max(fwidth(x), fwidth(y)) + 1e-4;
      float near_ = 1.0 - smoothstep(0.25, 1.1, aa);
      vec2 s = vec2(x / 1.5, y / 2.6); s.y += 0.5 * floor(s.x);
      vec2 f = fract(s);
      float joint = 1.0 - smoothstep(0.03, 0.03 + aa, min(min(f.x, 1.0 - f.x) * 1.5, min(f.y, 1.0 - f.y) * 2.6));
      float n = noise2(vWorldPos.xz * 0.2), m = noise2(vWorldPos.xz * 0.9);
      diffuseColor.rgb *= (0.62 + 0.5 * n + 0.25 * m) * (1.0 - 0.45 * joint * near_);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.7, aaLine(abs(x), 1.7, aa));        // the processional way
      diffuseColor.rgb *= 1.0 - 0.6 * aaLine(abs(abs(x) - 5.1), 0.55, aa);                          // gutters
      gHz = cityHaze(vWorldPos);
      diffuseColor.rgb *= 1.0 - gHz;
    }`,
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.45, 0.14) * 0.16;' + MIST_EMIT,
  });

  return { paint, windows, roof, gold, cloth, column, trim, cap, lantern, mini, petals, street, lodWall, lodRoof, lodFence, lodTree, lodPagoda, lamp, paving, ground, shade, pool };
}

// ------------------------------------------------------------------ instanced part geometries
function colorGeo(g, col) {
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function mergeColored(list) {
  const b = new Builder(), I = new THREE.Matrix4();
  for (const [g, col, m] of list) b.geom(m || I, g, col);
  return b.build();
}
const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);

function makeParts() {
  const goldC = [0.85, 0.52, 0.14];
  // column: unit height, unit radius
  const column = mergeColored([
    [new THREE.CylinderGeometry(0.92, 1.0, 1, 9, 1, true), P.verm, T(0, 0.5, 0)],
    [new THREE.CylinderGeometry(1.12, 1.12, 0.045, 9, 1, true), goldC, T(0, 0.93, 0)],
    [new THREE.CylinderGeometry(1.35, 1.55, 0.07, 9, 1), P.stone, T(0, 0.035, 0)],
  ]);
  // dougong bracket set, stepping out towards the street (+z)
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const bracket = mergeColored([
    [box(0.34, 0.2, 0.5), P.teal, T(0, 0.1, 0.1)],
    [box(0.95, 0.15, 0.24), [0.02, 0.09, 0.36], T(0, 0.28, 0.3)],
    [box(0.2, 0.16, 1.0), P.jade, T(0, 0.42, 0.4)],
    [box(0.22, 0.18, 0.1), goldC, T(0, 0.42, 0.94)],
    [box(0.18, 0.14, 0.26), goldC, T(-0.45, 0.42, 0.3)],
    [box(0.18, 0.14, 0.26), goldC, T(0.45, 0.42, 0.3)],
  ]);
  const cap = new THREE.CircleGeometry(0.14, 8);
  // upturned golden eave tip
  const tipCurve = new THREE.QuadraticBezierCurve3(V3(0, 0, 0), V3(0, 0.12, 0.7), V3(0, 0.85, 0.85));
  const tipG = new THREE.TubeGeometry(tipCurve, 8, 0.11, 5, false);
  {
    const p = tipG.attributes.position;
    for (let i = 0; i <= 8; i++) {
      const c = tipCurve.getPointAt(i / 8), k = 1 - 0.85 * (i / 8);
      for (let j = 0; j <= 5; j++) {
        const id = i * 6 + j;
        p.setXYZ(id, c.x + (p.getX(id) - c.x) * k, c.y + (p.getY(id) - c.y) * k, c.z + (p.getZ(id) - c.z) * k);
      }
    }
  }
  const tip = mergeColored([[tipG, goldC], [new THREE.SphereGeometry(0.09, 6, 4), goldC, T(0, 0.9, 0.86)]]);
  const post = mergeColored([[box(0.13, 1.1, 0.13), P.verm, T(0, 0.55, 0)], [new THREE.SphereGeometry(0.1, 6, 4), goldC, T(0, 1.17, 0)]]);

  // paper lantern: origin at the hook
  const prof = [[0.16, -0.62], [0.40, -0.70], [0.55, -0.90], [0.58, -1.06], [0.54, -1.24], [0.39, -1.43], [0.16, -1.50]].map(q => new THREE.Vector2(q[0], q[1]));
  const body = new THREE.LatheGeometry(prof.reverse(), 12);
  body.computeVertexNormals();
  const lanternB = new Builder(), I = new THREE.Matrix4();
  lanternB.geom(I, body, [0.5, 0.02, 0.01]);
  lanternB.geom(T(0, -0.58, 0), new THREE.CylinderGeometry(0.2, 0.2, 0.11, 10), [0.45, 0.26, 0.05]);
  lanternB.geom(T(0, -1.55, 0), new THREE.CylinderGeometry(0.2, 0.18, 0.1, 10), [0.45, 0.26, 0.05]);
  lanternB.geom(T(0, -0.27, 0), new THREE.CylinderGeometry(0.018, 0.018, 0.55, 4, 1, true), [0.05, 0.03, 0.02]);
  lanternB.geom(T(0, -1.92, 0), new THREE.CylinderGeometry(0.03, 0.13, 0.62, 6, 1, true), [0.55, 0.2, 0.02]);
  const lantern = lanternB.build();

  const mini = new THREE.IcosahedronGeometry(0.19, 0); mini.scale(1, 1.25, 1);
  const petal = new THREE.PlaneGeometry(1, 1);
  return { column, bracket, cap, tip, post, lantern, mini, petal };
}

// ------------------------------------------------------------------ street frame helpers
function frameAt(s) {
  const f = C.pathAt(s);
  const t = V3(f.t[0], 0, f.t[2]).normalize();
  const r = V3(-t.z, 0, t.x);
  return { p: V3(f.p[0], f.p[1], f.p[2]), t, r };
}
/** Local frame: X = along facade, Y = up, Z = toward the street; origin on the ground. */
function basis(origin, toStreet) {
  const Z = toStreet.clone().setY(0).normalize();
  const X = V3().crossVectors(UP, Z);
  return new THREE.Matrix4().makeBasis(X, UP, Z).setPosition(origin);
}
const local = (M, x, y, z) => M.clone().multiply(T(x, y, z));
const maxPathY = (s, r) => { let y = -1e9; for (let d = -r; d <= r; d += 2) y = Math.max(y, C.pathAt(s + d).p[1]); return y; };

function newChunk() {
  return {
    paint: new Builder(), win: new Builder(), roof: new Builder(), gold: new Builder(), cloth: new Builder(),
    column: new Instances(), bracket: new Instances(), cap: new Instances(), tip: new Instances(), post: new Instances(),
    lantern: new Instances(), mini: new Instances(), petal: new Instances(),
  };
}

// ------------------------------------------------------------------ architectural elements
/**
 * A tiled skirt roof along a facade. Local: wall at zIn (high), eave edge at zOut (low), width W.
 * miter < 1 narrows the inner edge so four of them close around a tower.
 */
function eave(ch, M, W, yIn, yEdge, zIn, zOut, col, { lift = 0.9, miter = 1, caps = true, tips = true } = {}) {
  const hw = W / 2 + 0.35, L = Math.min(3.2, W * 0.35), PER = 0.62;
  const xs = [[-hw, 0]];
  for (let x = -hw; x < hw - PER; x += PER) xs.push([x + PER * 0.2, 0], [x + PER * 0.5, 1], [x + PER * 0.8, 0]);
  xs.push([hw, 0]);
  const rows = [0, 0.28, 0.58, 0.84, 1];
  const surf = (x, v, crest, drop) => {
    const c = Math.max(0, Math.min(1, (Math.abs(x) - (hw - L)) / L));
    const wm = miter + (1 - miter) * v;
    const y = yEdge + (yIn - yEdge) * Math.pow(1 - v, 1.8) + 0.16 * sm(0.68, 1, v) + lift * Math.pow(c, 2.4) * Math.pow(v, 1.3) + crest * 0.13 - drop;
    const z = zIn + (zOut - zIn) * v + 0.22 * c * c * v;
    return [x * wm + Math.sign(x) * 0.34 * c * c * c * v, y, z];
  };
  const slope = Math.hypot(zOut - zIn, yIn - yEdge);
  ch.roof.grid(M, xs.length, rows.length, (i, j) => {
    const p = surf(xs[i][0], rows[j], xs[i][1], 0);
    return [p[0], p[1], p[2], xs[i][0], rows[j] * slope, xs[i][1]];
  }, col, false);
  // underside with painted rafters, and a fascia board
  const cx = [-hw, -hw + L * 0.35, -hw + L * 0.7, -hw + L, 0, hw - L, hw - L * 0.7, hw - L * 0.35, hw];
  ch.paint.grid(M, cx.length, 3, (i, j) => {
    const v = [0, 0.55, 1][j], p = surf(cx[i], v, 0, 0.2);
    return [p[0], p[1], p[2], cx[i] + 100, (1 - v) * slope, 6];
  }, P.deep, true);
  ch.paint.grid(M, cx.length, 2, (i, j) => {
    const p = surf(cx[i], 1, 0, j ? 0.22 : -0.02);
    return [p[0], p[1], p[2] + 0.01, cx[i], j ? 0.12 : 0.34, 0];
  }, P.verm, false);
  ch.gold.grid(M, cx.length, 2, (i, j) => {
    const p = surf(cx[i], 1, 0, j ? 0.12 : 0.05);
    return [p[0], p[1], p[2] + 0.035, 0, 0, 0];
  }, [0.75, 0.45, 0.1], false);
  if (caps) {
    for (const [x, crest] of xs) {
      if (!crest) continue;
      const p = surf(x, 1, 1, 0.06);
      ch.cap.add(local(M, p[0], p[1], p[2] + 0.04), [col[0] * 1.6 + 0.05, col[1] * 1.6 + 0.03, col[2] * 1.4]);
    }
  }
  if (tips) {
    for (const sgn of [-1, 1]) {
      const p = surf(sgn * hw, 1, 0, 0.05);
      const m = local(M, p[0], p[1], p[2] - 0.15).multiply(new THREE.Matrix4().makeRotationY(sgn * 0.75));
      ch.tip.add(m, [1, 1, 1]);
    }
  }
}

const finialGeo = (() => {
  const c = new THREE.CatmullRomCurve3([V3(0, 0, 0), V3(0.55, 0.25, 0), V3(0.6, 0.95, 0), V3(0.1, 1.45, 0), V3(-0.25, 1.2, 0)]);
  const g = new THREE.TubeGeometry(c, 12, 0.24, 6, false), p = g.attributes.position;
  for (let i = 0; i <= 12; i++) {
    const q = c.getPointAt(i / 12), k = 1 - 0.75 * (i / 12);
    for (let j = 0; j <= 6; j++) {
      const id = i * 7 + j;
      p.setXYZ(id, q.x + (p.getX(id) - q.x) * k, q.y + (p.getY(id) - q.y) * k, q.z + (p.getZ(id) - q.z) * k);
    }
  }
  return g;
})();

/** Hip roof with curved, upturned slopes. Ridge runs along local x. */
function hipRoof(ch, M, a, zb, zf, yE, H, col, { lift = 1.1, finials = true, per = 0.66 } = {}) {
  const zm = (zb + zf) / 2, hd = (zf - zb) / 2;
  const inset = Math.min(a * 0.92, hd * 0.95);
  const rows = [0, 0.22, 0.46, 0.7, 0.88, 1];
  const cols = len => {
    const n = Math.max(3, Math.round(len / per)), out = [[-1, 0]];
    for (let k = 0; k < n; k++) for (const [o, c] of [[0.2, 0], [0.5, 1], [0.8, 0]]) out.push([-1 + 2 * (k + o) / n, c]);
    out.push([1, 0]);
    return out;
  };
  const yAt = (u, v, c) => yE + H * Math.pow(1 - v, 1.75) + 0.14 * sm(0.72, 1, v) + lift * Math.pow(Math.abs(u), 7) * v * v + c * 0.13;
  const slopeF = Math.hypot(hd, H), slopeS = Math.hypot(inset, H);
  const frontBack = cols(2 * a);
  for (const dir of [1, -1]) {
    ch.roof.grid(M, frontBack.length, rows.length, (i, j) => {
      const [u, c] = frontBack[i], v = rows[j];
      const x = u * (a - inset + inset * v) + Math.sign(u) * 0.5 * Math.pow(Math.abs(u), 9) * v * v * v;
      return [x, yAt(u, v, c), zm + dir * hd * v, u * a, v * slopeF, c];
    }, col, dir < 0);
  }
  const sides = cols(2 * hd);
  for (const dir of [1, -1]) {
    ch.roof.grid(M, sides.length, rows.length, (i, j) => {
      const [u, c] = sides[i], v = rows[j];
      return [dir * (a - inset + inset * v + 0.5 * Math.pow(Math.abs(u), 9) * v * v * v), yAt(u, v, c), zm + u * hd * v, u * hd, v * slopeS, c];
    }, col, dir > 0);
  }
  // soffit
  ch.paint.quad(M, [[-a, yE - 0.12, zb], [a, yE - 0.12, zb], [a, yE - 0.12, zf], [-a, yE - 0.12, zf]],
    [[0, 0], [2 * a, 0], [2 * a, 1], [0, 1]], P.deep, [6, 0, 0, 0]);
  const rx = a - inset;
  ch.paint.box(M, -rx - 0.15, rx + 0.15, yE + H - 0.15, yE + H + 0.55, zm - 0.28, zm + 0.28, P.ridge, [0, 0, 0, 0]);
  ch.gold.box(M, -rx - 0.2, rx + 0.2, yE + H + 0.55, yE + H + 0.72, zm - 0.2, zm + 0.2, [1.0, 0.64, 0.2]);
  ch.gold.geom(local(M, 0, yE + H + 0.9, zm), new THREE.SphereGeometry(0.42, 8, 6), [1.0, 0.64, 0.2]);
  for (const sx of [-1, 1]) {
    if (finials) {
      const m = local(M, sx * (rx + 0.1), yE + H + 0.3, zm).multiply(new THREE.Matrix4().makeScale(sx, 1, 1));
      if (sx > 0) ch.gold.geom(m, finialGeo, [1.0, 0.62, 0.18]);
      else ch.gold.geom(local(M, sx * (rx + 0.1), yE + H + 0.3, zm).multiply(new THREE.Matrix4().makeRotationY(Math.PI)), finialGeo, [1.0, 0.62, 0.18]);
    }
    for (const sz of [-1, 1]) {
      const pts = rows.map(v => V3(sx * (rx + inset * v + 0.5 * v * v * v), yAt(1, v, 0) + 0.18, zm + sz * hd * v));
      const curve = new THREE.CatmullRomCurve3(pts);
      ch.paint.geom(M, new THREE.TubeGeometry(curve, 8, 0.2, 5, false), P.ridge, [0, 0, 0, 0]);
      const end = pts[pts.length - 1];
      const m = local(M, end.x, end.y - 0.1, end.z).multiply(new THREE.Matrix4().makeRotationY(Math.atan2(sx, sz * 0.9)));
      ch.tip.add(m.multiply(new THREE.Matrix4().makeScale(1.35, 1.35, 1.35)), [1, 1, 1]);
    }
  }
}

const hang = (ch, M, x, y, z, scale, tPass, phase, power = 1) =>
  ch.lantern.add(local(M, x, y, z).multiply(new THREE.Matrix4().makeScale(scale, scale, scale)), [1, 1, 1], [tPass, phase, power, 0]);

function miniString(ch, M, x0, x1, y, z, sag) {
  const n = Math.max(3, Math.round((x1 - x0) / 0.95));
  for (let k = 0; k <= n; k++) {
    const u = k / n;
    ch.mini.add(local(M, x0 + (x1 - x0) * u, y - sag * 4 * u * (1 - u), z));
  }
}

function winPanel(ch, M, x0, x1, y0, y1, z, seed) {
  const w = x1 - x0, h = y1 - y0;
  ch.win.quad(M, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [[0, 0], [w, 0], [w, h], [0, h]], [1, 1, 1], [0, seed, w, h]);
}

function banner(ch, M, x, yTop, len, width, kind, phase, tPass) {
  const NV = 12, NU = 3, u0 = kind / 8, z0 = 0.35;
  ch.paint.box(M, x - 0.07, x + 0.07, yTop + 0.02, yTop + 0.18, -0.1, z0 + width + 0.25, P.wood, [3, 0, 0, 0]);
  ch.gold.geom(local(M, x, yTop + 0.1, z0 + width + 0.3), new THREE.SphereGeometry(0.16, 6, 4), [1, 0.64, 0.2]);
  for (let i = 0; i < NU - 1; i++) for (let j = 0; j < NV - 1; j++) {
    const za = z0 + width * i / (NU - 1), zb = z0 + width * (i + 1) / (NU - 1);
    const va = j / (NV - 1), vb = (j + 1) / (NV - 1);
    const uva = u0 + (i / (NU - 1)) / 8, uvb = u0 + ((i + 1) / (NU - 1)) / 8;
    const info = w => [0, phase, Math.pow(w, 1.2), tPass];
    ch.cloth.quad(M, [[x, yTop - len * vb, zb], [x, yTop - len * vb, za], [x, yTop - len * va, za], [x, yTop - len * va, zb]],
      [[uvb, 1 - 0.5 * vb], [uva, 1 - 0.5 * vb], [uva, 1 - 0.5 * va], [uvb, 1 - 0.5 * va]], [1, 1, 1],
      [info(vb), info(vb), info(va), info(va)]);
  }
}

function plaque(ch, M, x, y, z, w, h, k) {
  const u0 = (k % 2) * 0.5, top = 1 - (512 + Math.floor(k / 2) * 224 + 6) / 1024, bot = top - 212 / 1024;
  ch.cloth.quad(M, [[x - w / 2, y, z], [x + w / 2, y, z], [x + w / 2, y + h, z], [x - w / 2, y + h, z]],
    [[u0 + 0.006, bot], [u0 + 0.494, bot], [u0 + 0.494, top], [u0 + 0.006, top]], [1, 1, 1], [2, 0, 0, 0]);
}

function awning(ch, M, x0, x1, y, zOut, col, phase, tPass) {
  const white = 1 - 996 / 1024, n = 4;
  const info = w => [1, phase, w, tPass];
  for (let k = 0; k < n; k++) {
    const a = x0 + (x1 - x0) * k / n, b = x0 + (x1 - x0) * (k + 1) / n;
    const m = [a, b, y - 0.55, zOut * 0.55];
    ch.cloth.quad(M, [[m[0], m[2], m[3]], [m[1], m[2], m[3]], [b, y, 0.05], [a, y, 0.05]],
      [[a, 1], [b, 1], [b, 2], [a, 2]], col, [info(0.14), info(0.14), info(0), info(0)]);
    ch.cloth.quad(M, [[a, y - 1.25, zOut], [b, y - 1.25, zOut], [m[1], m[2], m[3]], [m[0], m[2], m[3]]],
      [[a, white], [b, white], [b, 1], [a, 1]], col, [info(0.1), info(0.1), info(0.14), info(0.14)]);
    ch.cloth.quad(M, [[a, y - 1.72, zOut + 0.04], [b, y - 1.72, zOut + 0.04], [b, y - 1.25, zOut], [a, y - 1.25, zOut]],
      [[a, -0.34], [b, -0.34], [b, 0], [a, 0]], col, [info(0.2), info(0.2), info(0.1), info(0.1)]);
  }
  for (const x of [x0 + 0.05, x1 - 0.05]) ch.paint.box(M, x - 0.05, x + 0.05, 0, y - 1.25, zOut - 0.1, zOut, P.wood, [3, 0, 0, 0]);
}

function balcony(ch, M, W, y, z, r) {
  const hw = W / 2 - 0.15, d = 1.15;
  ch.paint.box(M, -hw, hw, y - 0.12, y + 0.14, z, z + d, P.deep, [0, 0, 0, 0]);
  ch.paint.box(M, -hw, hw, y + 1.04, y + 1.18, z + d - 0.14, z + d, P.verm, [3, 0, 0, 0]);
  ch.paint.quad(M, [[-hw, y + 0.14, z + d - 0.07], [hw, y + 0.14, z + d - 0.07], [hw, y + 1.02, z + d - 0.07], [-hw, y + 1.02, z + d - 0.07]],
    [[0, 0], [2 * hw, 0], [2 * hw, 1], [0, 1]], r < 0.5 ? P.verm : [0.5, 0.26, 0.05], [5, 0, 0, 0]);
  const n = Math.max(2, Math.round(2 * hw / 2.4));
  for (let k = 0; k <= n; k++) ch.post.add(local(M, -hw + 2 * hw * k / n, y + 0.14, z + d - 0.07));
}

/** One street house. Local origin: centre of the front, on the ground. */
function facade(ch, M, W, D, floors, fh, r, tPass, style) {
  const { tile, wall, seed } = style;
  const bays = Math.max(2, Math.round(W / 3.5));
  let top = floors * fh;
  for (let f = 0; f < floors; f++) {
    const y0 = f * fh, sb = f >= 2 ? Math.min((f - 1) * 0.42, 1.6) : 0;
    const hw = W / 2 - (f >= 2 ? 0.25 * Math.min(f - 1, 3) : 0);
    const sideKind = wall === P.plaster ? 2 : wall === P.wood ? 3 : 0;
    ch.paint.box(M, -hw, hw, y0, y0 + fh, -D, -sb - 0.42, wall, [sideKind, 0, 0, 0], 'bf');
    // narrow lit windows on the gable ends
    for (const sx of [-1, 1]) {
      const side = local(M, sx * (hw + 0.03), 0, -D / 2 - 1).multiply(new THREE.Matrix4().makeRotationY(sx * Math.PI / 2));
      if (f > 0 && r() < 0.7) winPanel(ch, side, -2.6, 2.6, y0 + 1.6, y0 + fh - 1.6, 0, seed + f * 3.3 + sx);
    }
    const sill = f === 0 ? 0.35 : 0.95;
    winPanel(ch, M, -hw + 0.2, hw - 0.2, y0 + sill, y0 + fh - 1.12, -sb - 0.3, seed + f * 17.7);
    ch.paint.box(M, -hw, hw, y0, y0 + sill, -sb - 0.42, -sb - 0.12, f === 0 ? P.stone : P.verm, [f === 0 ? 4 : 0, 0, 0, 0], 'bk');
    ch.paint.box(M, -hw, hw, y0 + fh - 1.14, y0 + fh - 0.36, -sb - 0.42, -sb + 0.16, P.verm, [1, 0, 0, 0], 'kt');
    ch.paint.box(M, -hw, hw, y0 + fh - 0.36, y0 + fh, -sb - 0.42, -sb - 0.05, P.deep, [0, 0, 0, 0], 'kbt');
    for (let k = 0; k <= bays; k++) {
      const x = -hw + 0.34 + (2 * hw - 0.68) * k / bays;
      const rad = f === 0 ? 0.34 : 0.25;
      ch.column.add(local(M, x, y0, -sb - 0.02).multiply(new THREE.Matrix4().makeScale(rad, fh - 1.1, rad)));
    }
    const nbr = Math.max(2, Math.round(2 * hw / 1.75));
    for (let k = 0; k <= nbr; k++) ch.bracket.add(local(M, -hw + 0.3 + (2 * hw - 0.6) * k / nbr, y0 + fh - 0.4, -sb + 0.05));
    if (f < floors - 1) {
      const zOut = Math.min(-sb + 2.05, 1.85);
      eave(ch, M, 2 * hw, y0 + fh + 0.95, y0 + fh - 0.02, -sb - 0.75, zOut, tile, { lift: 0.65 + r() * 0.5, caps: f < 6 });
      // hanging lanterns and strings of small lights under the eaves
      const roll = r();
      if (f === 0 || (f === 2 && roll < 0.6) || (f > 2 && roll < 0.22)) {
        const n = Math.max(2, Math.round(2 * hw / (f === 0 ? 3.9 : 4.6)));
        for (let k = 0; k < n; k++) {
          const x = -hw + (2 * hw) * (k + 0.5) / n;
          hang(ch, M, x, y0 + fh - 0.12, zOut - 0.55, f === 0 ? 1.05 : 0.88, tPass, seed * 3 + k * 1.7 + f, 1);
        }
      } else if (roll > 0.62) {
        const n = 2 + Math.floor(r() * 2);
        for (let k = 0; k < n; k++) miniString(ch, M, -hw + 2 * hw * k / n, -hw + 2 * hw * (k + 1) / n, y0 + fh - 0.25, zOut - 0.18, 0.55);
      }
    }
    if (f > 0 && f < floors && (f === 1 ? r() < 0.75 : r() < 0.3)) balcony(ch, M, 2 * hw, y0, -sb - 0.2, r());
  }
  const sbTop = Math.min(Math.max(0, floors - 2) * 0.42, 1.6);
  const hwTop = W / 2 - 0.25 * Math.max(0, Math.min(floors - 2, 3));
  const rise = Math.min(D * 0.36, 5.8) * (0.85 + r() * 0.35);
  eave(ch, M, 2 * hwTop, top + 0.55, top - 0.1, -sbTop - 0.7, Math.min(-sbTop + 2.1, 1.85), tile, { lift: 1.0, caps: true, tips: false });
  hipRoof(ch, M, hwTop + 1.0, -D - 1.2, Math.min(-sbTop + 1.5, 1.6), top + 0.25, rise, tile, { lift: 1.25 });
  // a little upper pavilion on some roofs breaks the skyline
  if (r() < 0.22 && W > 15) {
    const w2 = W * 0.34, y2 = top + rise * 0.55, h2 = 4.6;
    ch.paint.box(M, -w2 / 2, w2 / 2, y2, y2 + h2, -D / 2 - 3, -D / 2 + 3, P.verm, [0, 0, 0, 0], 'f');
    winPanel(ch, M, -w2 / 2 + 0.25, w2 / 2 - 0.25, y2 + 1.2, y2 + h2 - 0.5, -D / 2 + 3.02, seed + 91);
    hipRoof(ch, M, w2 / 2 + 1.5, -D / 2 - 4.5, -D / 2 + 4.5, y2 + h2, 3.2, tile, { lift: 1.1 });
  }
  // ground floor life
  if (r() < 0.55) {
    const w = Math.min(W * 0.6, 7), x = (r() - 0.5) * (W - w - 1);
    awning(ch, M, x - w / 2, x + w / 2, fh - 1.35, 1.75, pick(r, [P.verm, [0.03, 0.06, 0.22], [0.02, 0.16, 0.12], [0.5, 0.22, 0.02]]), r() * 6, tPass);
  }
  if (r() < 0.75) plaque(ch, M, (r() - 0.5) * W * 0.3, fh - 1.5, 0.42, 3.4 + r(), 1.35, Math.floor(r() * 4));
  if (floors > 2 && r() < 0.5) plaque(ch, M, 0, 2 * fh - 1.5, 0.42, 3.8, 1.5, Math.floor(r() * 4));
  const nBan = r() < 0.62 ? (r() < 0.3 ? 2 : 1) : 0;
  for (let k = 0; k < nBan; k++) {
    const x = nBan === 1 ? (r() - 0.5) * (W - 3) : (k ? 1 : -1) * (W / 2 - 1.6);
    const yTop = fh * (2 + (r() < 0.4 ? 1 : 0)) - 0.9;
    if (yTop < top) banner(ch, M, x, yTop, 4.6 + r() * 2.6, 1.35 + r() * 0.35, Math.floor(r() * 8), r() * 6, tPass);
  }
  // door lanterns and wine jars
  for (let k = 0; k < 2; k++) {
    if (r() < 0.45) continue;
    const x = (r() - 0.5) * (W - 3);
    for (let j = 0; j < 2 + Math.floor(r() * 3); j++) {
      const jar = new THREE.SphereGeometry(0.38 + r() * 0.2, 8, 6); jar.scale(1, 1.15, 1);
      ch.paint.geom(local(M, x + j * 0.8, 0.45, 0.75 + (j % 2) * 0.35), jar, r() < 0.5 ? [0.16, 0.07, 0.03] : [0.03, 0.08, 0.09], [3, 0, 0, 0]);
    }
  }
  return top + rise;
}

/** A square multi-storey pagoda tower. Local origin: centre of its front edge, on the ground. */
function tower(ch, M, S, floors, fh, r, tPass, style) {
  const { tile, seed } = style;
  const centre = local(M, 0, 0, -S / 2);
  let size = S;
  for (let f = 0; f < floors; f++) {
    const y0 = f * fh, h = size / 2;
    ch.paint.box(centre, -h + 0.4, h - 0.4, y0, y0 + fh, -h + 0.4, h - 0.4, P.deep, [0, 0, 0, 0], 'bt');
    for (let k = 0; k < 4; k++) {
      const F = centre.clone().multiply(new THREE.Matrix4().makeRotationY(k * Math.PI / 2));
      winPanel(ch, F, -h + 0.6, h - 0.6, y0 + 0.9, y0 + fh - 1.1, h - 0.32, seed + f * 5 + k * 11);
      ch.paint.box(F, -h + 0.2, h - 0.2, y0 + fh - 1.14, y0 + fh - 0.34, h - 0.5, h + 0.05, P.verm, [1, 0, 0, 0], 'ktlr');
      ch.paint.box(F, -h + 0.2, h - 0.2, y0, y0 + 0.9, h - 0.5, h - 0.15, P.verm, [0, 0, 0, 0], 'kblr');
      for (let c = 0; c < 3; c++) ch.column.add(local(F, -h + 0.35 + c * (2 * h - 0.7) / 3, y0, h - 0.18).multiply(new THREE.Matrix4().makeScale(0.28, fh - 1.1, 0.28)));
      const nbr = Math.max(2, Math.round(size / 2.1));
      for (let c = 0; c < nbr; c++) ch.bracket.add(local(F, -h + size * (c + 0.5) / nbr, y0 + fh - 0.4, h - 0.1));
      const out = h + 1.75;
      eave(ch, F, out * 2 - 0.7, y0 + fh + 0.85, y0 + fh - 0.12, h - 0.5, out, tile, { lift: 0.95, miter: (h - 0.5) / out, caps: k === 0 && f < 5, tips: false });
      for (const sx of [-1, 1]) {
        const tm = local(F, sx * (out + 0.25), y0 + fh + 0.8, out).multiply(new THREE.Matrix4().makeRotationY(sx * 0.78));
        if (sx > 0) ch.tip.add(tm);
      }
      if (f > 0 && f % 2 === 0) hang(ch, F, out - 0.5, y0 + fh - 0.1, out - 0.5, 0.8, tPass, seed + f + k, 1);
      if (f === 0 || f === 3) miniString(ch, F, -h, h, y0 + fh - 0.3, out - 0.25, 0.6);
    }
    size *= 0.955;
  }
  const h = size / 2, yTop = floors * fh;
  hipRoof(ch, centre, h + 1.9, -h - 1.9, h + 1.9, yTop + 0.1, size * 0.52, tile, { lift: 1.5, finials: false });
  let y = yTop + size * 0.52 + 0.9;
  ch.gold.geom(local(centre, 0, y + 2.2, 0), new THREE.CylinderGeometry(0.1, 0.22, 4.6, 8), [1, 0.64, 0.2]);
  for (let k = 0; k < 5; k++) ch.gold.geom(local(centre, 0, y + 0.5 + k * 0.62, 0), new THREE.TorusGeometry(0.8 - k * 0.11, 0.12, 5, 10).rotateX(Math.PI / 2), [1, 0.64, 0.2]);
  ch.gold.geom(local(centre, 0, y + 4.8, 0), new THREE.SphereGeometry(0.45, 10, 8), [1, 0.66, 0.22]);
  return y + 5.2;
}

/** Ceremonial paifang across the street. */
function gate(ch, s, r) {
  const f = frameAt(s);
  const M = basis(V3(f.p.x, G, f.p.z), f.t.clone().negate());
  const yb = Math.ceil(maxPathY(s, 10) + 19.5) - G;
  const tPass = C.timeAtS(s);
  const goldC = [1, 0.64, 0.2];
  for (const sx of [-1, 1]) {
    for (const sz of [-1.7, 1.7]) {
      const x = sx * 12.45;
      ch.column.add(local(M, x, 0, sz).multiply(new THREE.Matrix4().makeScale(0.78, yb + 6.6, 0.78)));
      ch.paint.geom(local(M, x, 1.3, sz), new THREE.CylinderGeometry(1.25, 1.45, 2.6, 12), P.stone, [4, 0, 0, 0]);
      // a golden dragon coiled up each pillar
      const pts = [];
      for (let k = 0; k <= 90; k++) {
        const u = k / 90, a = u * Math.PI * 2 * 6.5 + sz;
        pts.push(V3(x + Math.cos(a) * 0.92, 3.2 + u * (yb - 5), sz + Math.sin(a) * 0.92));
      }
      ch.gold.geom(M, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, 0.15, 5, false), goldC);
    }
    for (const y of [yb * 0.55, yb + 3.6]) ch.paint.box(M, sx * 12.45 - 0.35, sx * 12.45 + 0.35, y, y + 0.7, -1.7, 1.7, P.verm, [0, 0, 0, 0]);
    // lattice screens between the beams
    for (const face of [1, -1]) {
      const F = local(M, 0, 0, face * 0.7).multiply(new THREE.Matrix4().makeRotationY(face > 0 ? 0 : Math.PI));
      winPanel(ch, F, sx > 0 ? 5.7 : -11.7, sx > 0 ? 11.7 : -5.7, yb + 1.8, yb + 5.0, 0, s + sx * 7 + face);
    }
  }
  ch.paint.box(M, -13.6, 13.6, yb, yb + 1.8, -1.15, 1.15, P.verm, [1, 0, 0, 0]);
  ch.paint.box(M, -13.6, 13.6, yb + 5.0, yb + 6.3, -1.0, 1.0, P.verm, [1, 0, 0, 0]);
  for (const y of [yb - 0.18, yb + 1.8, yb + 4.84, yb + 6.3]) ch.gold.box(M, -13.7, 13.7, y, y + 0.18, -1.24, 1.24, goldC);
  ch.paint.box(M, -5.5, 5.5, yb + 1.9, yb + 4.9, -0.75, 0.75, P.wood, [3, 0, 0, 0]);
  for (const face of [1, -1]) {
    const F = M.clone().multiply(new THREE.Matrix4().makeRotationY(face > 0 ? 0 : Math.PI));
    plaque(ch, F, 0, yb + 2.0, 0.79, 10.4, 2.8, Math.floor(r() * 4));
    for (let x = -12.6; x <= 12.61; x += 1.4) ch.bracket.add(local(F, x, yb + 6.4, 0.55).multiply(new THREE.Matrix4().makeScale(1.15, 1.25, 1.25)));
    miniString(ch, F, -11.4, 0, yb - 0.3, 1.2, 0.7);
    miniString(ch, F, 0, 11.4, yb - 0.3, 1.2, 0.7);
  }
  hipRoof(ch, M, 8.2, -2.9, 2.9, yb + 7.6, 3.5, P.amber, { lift: 1.5 });
  for (const sx of [-1, 1]) hipRoof(ch, local(M, sx * 11.9, 0, 0), 4.0, -2.5, 2.5, yb + 6.9, 2.4, P.amber, { lift: 1.2, finials: false });
  for (const sx of [-1, 1]) hang(ch, M, sx * 9.6, yb - 0.05, 0, 1.75, tPass, sx * 2 + s, 1.1);
  return { M, yb };
}

/** Covered timber walkway arching over the street. */
function walkway(ch, s, r) {
  const f = frameAt(s);
  const M = basis(V3(f.p.x, G, f.p.z), f.t.clone().negate());
  const yb = maxPathY(s, 9) + 15.2 - G;
  const tPass = C.timeAtS(s);
  const arch = x => yb + 1.9 * Math.max(0, 1 - (x / 15) * (x / 15));
  const N = 18, W = 33;
  for (let k = 0; k < N; k++) {
    const x0 = -W / 2 + W * k / N, x1 = -W / 2 + W * (k + 1) / N, y0 = arch(x0), y1 = arch(x1);
    ch.paint.quad(M, [[x0, y0, -2.6], [x1, y1, -2.6], [x1, y1, 2.6], [x0, y0, 2.6]], [[x0, 0], [x1, 0], [x1, 1], [x0, 1]], P.deep, [6, 0, 0, 0]);
    for (const face of [1, -1]) {
      const F = M.clone().multiply(new THREE.Matrix4().makeRotationY(face > 0 ? 0 : Math.PI));
      const a = face > 0 ? y0 : arch(-x0), b = face > 0 ? y1 : arch(-x1);
      ch.paint.quad(F, [[x0, a, 2.6], [x1, b, 2.6], [x1, b + 0.9, 2.6], [x0, a + 0.9, 2.6]], [[x0 + 20, 0], [x1 + 20, 0], [x1 + 20, 0.8], [x0 + 20, 0.8]], P.verm, [1, 0, 0, 0]);
      ch.paint.quad(F, [[x0, a + 0.9, 2.5], [x1, b + 0.9, 2.5], [x1, b + 1.9, 2.5], [x0, a + 1.9, 2.5]], [[x0 + 20, 0], [x1 + 20, 0], [x1 + 20, 1], [x0 + 20, 1]], [0.5, 0.26, 0.05], [5, 0, 0, 0]);
    }
    ch.paint.quad(M, [[x0, y0 + 0.9, 2.6], [x1, y1 + 0.9, 2.6], [x1, y1 + 0.9, -2.6], [x0, y0 + 0.9, -2.6]], [[0, 0], [1, 0], [1, 1], [0, 1]], P.wood, [3, 0, 0, 0]);
  }
  const yRoof = arch(0) + 5.0;
  for (let k = 0; k <= 10; k++) {
    const x = -15 + 3 * k;
    for (const z of [-2.35, 2.35]) ch.column.add(local(M, x, arch(x) + 0.9, z).multiply(new THREE.Matrix4().makeScale(0.2, yRoof - arch(x) - 0.9, 0.2)));
  }
  for (const face of [1, -1]) {
    const F = M.clone().multiply(new THREE.Matrix4().makeRotationY(face > 0 ? 0 : Math.PI));
    winPanel(ch, F, -9, 9, arch(0) + 1.9, yRoof - 0.4, 1.9, s + face * 3);
    ch.paint.box(F, -15.5, 15.5, yRoof - 0.7, yRoof, 2.1, 2.5, P.verm, [1, 0, 0, 0], 'k');
    for (let x = -14.2; x <= 14.3; x += 2.2) ch.bracket.add(local(F, x, yRoof - 0.3, 2.4));
    miniString(ch, F, -14, 0, yRoof - 0.9, 3.0, 0.9);
    miniString(ch, F, 0, 14, yRoof - 0.9, 3.0, 0.9);
  }
  hipRoof(ch, M, 16.6, -3.5, 3.5, yRoof, 2.7, pick(r, [P.amber, P.teal, P.slate]), { lift: 1.6 });
  for (const sx of [-1, 1]) {
    for (const z of [-1.9, 1.9]) ch.column.add(local(M, sx * 14.3, 0, z).multiply(new THREE.Matrix4().makeScale(0.5, arch(14.3) + 0.2, 0.5)));
    hang(ch, M, sx * 11.0, arch(11) + 0.05, 2.0, 0.62, tPass, s + sx, 1);
    hang(ch, M, sx * 11.0, arch(11) + 0.05, -2.0, 0.62, tPass, s - sx, 1);
  }
  return { M, yb };
}

function taperTube(builder, pts, r0, r1, col) {
  const curve = new THREE.CatmullRomCurve3(pts), SEG = 8, RAD = 6;
  const g = new THREE.TubeGeometry(curve, SEG, 1, RAD, false), p = g.attributes.position;
  for (let i = 0; i <= SEG; i++) {
    const q = curve.getPointAt(i / SEG), k = r0 + (r1 - r0) * (i / SEG);
    for (let j = 0; j <= RAD; j++) {
      const id = i * (RAD + 1) + j;
      p.setXYZ(id, q.x + (p.getX(id) - q.x) * k, q.y + (p.getY(id) - q.y) * k, q.z + (p.getZ(id) - q.z) * k);
    }
  }
  builder.geom(new THREE.Matrix4(), g, col, [7, 0, 0, 0]);
}

/** Cherry tree in full bloom. M: local frame at its foot, +z towards the street. */
function cherry(ch, M, r, size) {
  const w = (x, y, z) => V3(x, y, z).applyMatrix4(M);
  const lean = 0.5 + r() * 0.9, h = 5.5 + r() * 2.5;
  taperTube(ch.paint, [w(0, 0, 0), w((r() - 0.5) * 0.6, h * 0.45, lean * 0.2), w((r() - 0.5) * 1.0, h, lean)], 0.52 * size, 0.28 * size, P.bark);
  const cy = h + 3.0 + r() * 1.2, cz = lean + 0.35;
  const clusters = [[0, cy, cz, 3.0]];
  for (let k = 0; k < 5; k++) {
    const a = k * 1.2566 + r();
    clusters.push([Math.cos(a) * (2.6 + r() * 1.6), cy + (r() - 0.55) * 2.8, cz + Math.sin(a) * (1.4 + r() * 1.1), 1.7 + r() * 0.8]);
  }
  for (let k = 1; k < clusters.length; k++) {
    const c = clusters[k];
    taperTube(ch.paint, [w(0, h * (0.7 + r() * 0.3), lean * 0.8), w(c[0] * 0.5, (h + c[1]) / 2 + 0.7, (lean + c[2]) / 2), w(c[0], c[1], c[2])], 0.2 * size, 0.05, P.bark);
  }
  const q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4(), sc = V3(), tone = r();
  for (const [x, y, z, rad] of clusters) {
    const n = Math.round(rad * rad * 4.6);
    for (let k = 0; k < n; k++) {
      let dx, dy, dz, d2;
      do { dx = r() * 2 - 1; dy = r() * 2 - 1; dz = r() * 2 - 1; d2 = dx * dx + dy * dy + dz * dz; } while (d2 > 1 || d2 < 0.12);
      const pos = w(x + dx * rad, y + dy * rad * 0.72, z + dz * rad * 0.85);
      e.set((r() - 0.5) * 2.4, r() * Math.PI * 2, (r() - 0.5) * 2.4); q.setFromEuler(e);
      const s = (1.0 + r() * 0.9) * size;
      m.compose(pos, q, sc.set(s, s, s));
      const shade = 0.72 + 0.4 * sm(-0.6, 0.9, dy) + (r() - 0.5) * 0.14;
      ch.petal.add(m, tone < 0.7 ? [shade, shade * 0.9, shade * 0.93] : [shade, shade * 0.98, shade * 0.98]);
    }
  }
}

// ------------------------------------------------------------------ the street
function buildStreet(scene, mats, parts, report) {
  const r = rng(2024);
  const sA = STREET.s0 - 62;
  let sB = STREET.s0;
  while (C.pathAt(sB).p[2] > 706) sB += 2;
  let sQ = sB;
  while (C.pathAt(sQ).p[2] > 668) sQ += 1;

  const CH = 150;
  const chunks = [];
  const chunkFor = s => { const i = Math.max(0, Math.floor((s - sA) / CH)); return chunks[i] || (chunks[i] = newChunk()); };

  // centreline samples for keeping houses out of the roadway on bends
  const road = [];
  for (let s = sA - 40; s <= sQ + 30; s += 2) road.push(C.pathAt(s).p);
  const roadDist = (x, z) => { let d = 1e9; for (const p of road) d = Math.min(d, (p[0] - x) ** 2 + (p[2] - z) ** 2); return Math.sqrt(d); };

  const obstacles = [];
  const walkS = [150, 322, 520, 713, 905].map(d => STREET.s0 + d).filter(s => s < sB - 25 && STREET_GATES.every(g => Math.abs(g - s) > 30));

  STREET_GATES.forEach(g => {
    const res = gate(chunkFor(g), g, r);
    for (const sx of [-1, 1]) obstacles.push({ M: res.M, lo: [sx * 12.45 - 1.3, 0, -3], hi: [sx * 12.45 + 1.3, res.yb + 7, 3], name: 'gate pillar' });
    obstacles.push({ M: res.M, lo: [-14, res.yb - 0.2, -3], hi: [14, res.yb + 12, 3], name: 'gate beam' });
  });
  walkS.forEach(s => {
    // The footbridge 713 m in swept across the crane shot as a green pipe through the dragon (film 34.6 s). It is still
    // built, so the random sequence and the rest of the city stay identical, but into a chunk that is never emitted.
    const hidden = Math.abs(s - STREET.s0 - 713) < 1;
    const res = walkway(hidden ? newChunk() : chunkFor(s), s, r);
    if (!hidden) obstacles.push({ M: res.M, lo: [-16.5, res.yb - 0.2, -3.6], hi: [16.5, res.yb + 11, 3.6], name: 'walkway' });
  });

  for (const side of [-1, 1]) {
    // arc-length table along the facade line
    const line = [];
    for (let s = sA; s <= sB + 1; s += 1) {
      const f = frameAt(s);
      line.push({ s, p: V3(f.p.x + f.r.x * side * 15.05, 0, f.p.z + f.r.z * side * 15.05) });
    }
    const arc = [0];
    for (let i = 1; i < line.length; i++) arc.push(arc[i - 1] + line[i].p.distanceTo(line[i - 1].p));
    const total = arc[arc.length - 1];
    const at = a => {
      let i = 1;
      while (i < arc.length - 1 && arc[i] < a) i++;
      const k = (a - arc[i - 1]) / (arc[i] - arc[i - 1] || 1);
      return { p: line[i - 1].p.clone().lerp(line[i].p, k), s: line[i - 1].s + k };
    };
    let a = side < 0 ? 0 : 4, count = 0, sinceTower = side < 0 ? 5 : 2;
    while (a < total - 9) {
      const isTower = sinceTower >= 7;
      let W = isTower ? 11.5 + r() * 2 : 12 + r() * 14;
      if (a + W > total) W = total - a;
      // alleys where the ceremonial gates stand
      const m0 = at(a + W / 2);
      const hit = STREET_GATES.find(g => Math.abs(m0.s - g) < W / 2 + 4.5);
      if (hit !== undefined) {
        let aa = a;
        const room = (() => { while (at(aa).s < hit - 4.6 && aa < total) aa += 0.5; return aa - a; })();
        if (room >= 8) W = room;
        else { do a += 0.5; while (at(a).s < hit + 4.6 && a < total); continue; }   // always advance (bends)
      }
      const A = at(a), B = at(a + W), mid = at(a + W / 2);
      const dir = B.p.clone().sub(A.p).normalize();
      const f = frameAt(mid.s);
      const toStreet = V3(-dir.z, 0, dir.x);
      if (toStreet.dot(f.r) * side > 0) toStreet.negate();
      const origin = A.p.clone().add(B.p).multiplyScalar(0.5).setY(G);
      // slide back if any part of the front would crowd the road
      let push = 0;
      for (const u of [-0.5, -0.25, 0, 0.25, 0.5]) {
        const d = roadDist(origin.x + dir.x * u * W, origin.z + dir.z * u * W);
        push = Math.max(push, 14.9 - d);
      }
      if (push > 0) origin.addScaledVector(toStreet, -push);
      const M = basis(origin, toStreet);
      const tPass = C.timeAtS(mid.s);
      const ch = chunkFor(mid.s);
      const style = { tile: pick(r, TILES), wall: pick(r, WALLS), seed: r() * 100 };
      const entry = mid.s < STREET.s0 - 12;
      let h;
      const D = isTower ? W : 13 + r() * 7;
      if (isTower && !entry) {
        h = tower(ch, M, W, 7 + Math.floor(r() * 3), 6.1 + r() * 0.6, r, tPass, style);
        sinceTower = 0;
      } else {
        const fh = 5.7 + r() * 1.0;
        let floors = 5 + Math.floor(r() * 4.2);
        if (r() < 0.12) floors = 4;
        if (entry) floors = 4;
        h = facade(ch, M, W - 0.5, D, floors, fh, r, tPass, style);
        sinceTower++;
      }
      obstacles.push({ M, lo: [-W / 2 - 0.5, 0, -D], hi: [W / 2 + 0.5, h, 1.9], name: `house side ${side} s ${mid.s.toFixed(0)}` });
      a += W + (r() < 0.16 ? 2.4 + r() * 2 : 0.15);
      count++;
    }
    report.houses += count;

    // cherry trees down both kerbs
    for (let s = STREET.s0 - 30 + (side < 0 ? 0 : 10); s < sB - 6; s += 17 + r() * 9) {
      if (STREET_GATES.some(g => Math.abs(g - s) < 11) || walkS.some(w => Math.abs(w - s) < 7)) continue;
      const f = frameAt(s);
      const l = 13.6 + r() * 0.5;
      const pos = V3(f.p.x + f.r.x * side * l, G, f.p.z + f.r.z * side * l);
      if (roadDist(pos.x, pos.z) < 13.0) continue;
      cherry(chunkFor(s), basis(pos, f.r.clone().multiplyScalar(-side)), r, 0.9 + r() * 0.25);
      report.trees++;
    }
  }

  // emit meshes
  const add = (m, cast = true) => { if (!m) return; m.castShadow = cast; m.receiveShadow = true; scene.add(m); };
  for (const ch of chunks) {
    if (!ch) continue;
    const merged = (b, mat, cast) => { if (b.count) add(new THREE.Mesh(b.build(), mat), cast); };
    merged(ch.paint, mats.paint, true);
    merged(ch.win, mats.windows, false);
    merged(ch.roof, mats.roof, true);
    merged(ch.gold, mats.gold, false);
    merged(ch.cloth, mats.cloth, false);
    add(ch.column.mesh(parts.column, mats.column, { cast: true }), true);
    add(ch.bracket.mesh(parts.bracket, mats.trim), false);
    add(ch.cap.mesh(parts.cap, mats.cap), false);
    add(ch.tip.mesh(parts.tip, mats.gold), false);
    add(ch.post.mesh(parts.post, mats.trim), false);
    add(ch.lantern.mesh(parts.lantern, mats.lantern, { data: true }), false);
    add(ch.mini.mesh(parts.mini, mats.mini), false);
    add(ch.petal.mesh(parts.petal, mats.petals, { cast: true }), true);
  }

  // wet stone roadway
  {
    const NL = 11, pos = [], nor = [], st = [], dir = [], idx = [];
    let rows = 0;
    for (let s = sA - 22; s <= sQ; s += 2, rows++) {
      const f = frameAt(s);
      for (let j = 0; j < NL; j++) {
        const l = -17 + 34 * j / (NL - 1);
        pos.push(f.p.x + f.r.x * l, G + 0.07, f.p.z + f.r.z * l); nor.push(0, 1, 0);
        st.push(s, l); dir.push(f.t.x, f.t.z, f.r.x, f.r.z);
      }
    }
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < NL - 1; j++) {
      const a = i * NL + j, b = a + 1, c = a + NL, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('aStreet', new THREE.Float32BufferAttribute(st, 2));
    g.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 4));
    g.setIndex(idx);
    // wind towards +y whatever the heading
    const A = V3().fromArray(pos, idx[0] * 3), B = V3().fromArray(pos, idx[1] * 3), Cc = V3().fromArray(pos, idx[2] * 3);
    if (B.sub(A).cross(Cc.sub(A)).y < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } g.setIndex(idx); }
    const mesh = new THREE.Mesh(g, mats.street);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  return { obstacles, sA, sB };
}

// ------------------------------------------------------------------ lower city
function lodRoofGeometry() {
  const pos = [], col = [], kind = [], tile = [], idx = [];
  const v = (x, y, z, k = 0, tu = 0, tv = 0, end = 0) => { pos.push(x, y, z); col.push(1, 1, 1); kind.push(k); tile.push(tu, tv, end); return pos.length / 3 - 1; };
  const rows = [0, 0.28, 0.55, 0.8, 1];
  const yAt = (u, t) => Math.pow(1 - t, 1.7) + 0.26 * Math.pow(Math.abs(u), 4) * t * t;
  const strip = (ids, flip) => {
    for (let i = 0; i < ids.length - 1; i++) for (let j = 0; j < ids[0].length - 1; j++) {
      const a = ids[i][j], b = ids[i][j + 1], c = ids[i + 1][j + 1], d = ids[i + 1][j];
      if (flip) idx.push(a, d, b, b, d, c); else idx.push(a, b, d, b, c, d);
    }
  };
  const long_ = (u, t, s) => [u * (0.34 + 0.28 * t), yAt(u, t), s * 0.7 * t];
  const end_ = (u, t, s) => [s * (0.34 + 0.28 * t), yAt(u, t), u * 0.7 * t];
  for (const s of [1, -1]) {
    const us = [-1, -0.82, -0.45, 0, 0.45, 0.82, 1], es = [-1, -0.7, 0, 0.7, 1];
    strip(us.map(u => rows.map(t => { const p = long_(u, t, s); return v(p[0], p[1], p[2], 0, p[0], t, 0); })), s < 0);
    strip(es.map(u => rows.map(t => { const p = end_(u, t, s); return v(p[0], p[1], p[2], 0, p[2], t, 1); })), s > 0);
    // the eave edge gives the roof its thickness
    strip(us.map(u => [0, 0.17].map(h => { const p = long_(u, 1, s); return v(p[0], p[1] - h, p[2], 3, p[0], 1, 0); })), s < 0);
    strip(es.map(u => [0, 0.17].map(h => { const p = end_(u, 1, s); return v(p[0], p[1] - h, p[2], 3, p[2], 1, 1); })), s > 0);
  }
  // hip ridges sweeping down to upturned corners
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ox = sx * 0.032, oz = -sz * 0.030;
    const path = rows.map(t => [sx * (0.34 + 0.28 * t), yAt(1, t) + 0.01, sz * 0.7 * t]);
    path.push([sx * 0.665, yAt(1, 1) + 0.17, sz * 0.755]);
    strip(path.map((p, i) => {
      const w = i === path.length - 1 ? 0.15 : 1;
      return [v(p[0] + ox * w, p[1], p[2] + oz * w, 2), v(p[0], p[1] + 0.085 * w, p[2], 2), v(p[0] - ox * w, p[1], p[2] - oz * w, 2)];
    }), sx * sz < 0);
  }
  // main ridge with raised ends
  const bar = (x0, x1, y0, y1, z) => {
    const c = [v(x0, y0, -z, 1), v(x1, y0, -z, 1), v(x1, y0, z, 1), v(x0, y0, z, 1), v(x0, y1, -z, 1), v(x1, y1, -z, 1), v(x1, y1, z, 1), v(x0, y1, z, 1)];
    for (const [a, b, d, e] of [[3, 2, 6, 7], [1, 0, 4, 5], [2, 1, 5, 6], [0, 3, 7, 4], [7, 6, 5, 4]]) idx.push(c[a], c[b], c[d], c[a], c[d], c[e]);
  };
  bar(-0.36, 0.36, 0.95, 1.11, 0.055);
  for (const s of [-1, 1]) {
    bar(Math.min(s * 0.305, s * 0.385), Math.max(s * 0.305, s * 0.385), 1.05, 1.24, 0.05);
    bar(Math.min(s * 0.345, s * 0.385), Math.max(s * 0.345, s * 0.385), 1.22, 1.40, 0.03);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aRidge', new THREE.Float32BufferAttribute(kind, 1));
  g.setAttribute('aTile', new THREE.Float32BufferAttribute(tile, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Courtyard wall of unit length (x), height and thickness, under a tiled coping. */
function lodFenceGeometry() {
  const b = new Builder(), I = new THREE.Matrix4(), c = [1, 1, 1];
  b.box(I, -0.5, 0.5, 0, 0.8, -0.35, 0.35, c, [0, 0, 0, 0], 'tb');
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  b.quad(I, [[-0.5, 0.8, 0.85], [0.5, 0.8, 0.85], [0.5, 1.08, 0], [-0.5, 1.08, 0]], uv, c, [0, 0, 0, 0]);
  b.quad(I, [[0.5, 0.8, -0.85], [-0.5, 0.8, -0.85], [-0.5, 1.08, 0], [0.5, 1.08, 0]], uv, c, [0, 0, 0, 0]);
  return b.build();
}

function lodPagodaGeometry() {
  const b = new Builder();
  let y = 0;
  for (let f = 0; f < 5; f++) {
    const rr = 0.13 * (1 - f * 0.11), h = 0.13 - f * 0.006;
    b.geom(T(0, y + h / 2, 0), new THREE.CylinderGeometry(rr * 0.95, rr, h, 8, 1, true), P.verm);
    const prof = [new THREE.Vector2(rr * 1.75, h - 0.004), new THREE.Vector2(rr * 1.5, h + 0.004), new THREE.Vector2(rr * 1.0, h + 0.022), new THREE.Vector2(rr * 0.7, h + 0.045)];
    const g = new THREE.LatheGeometry(prof, 8); g.computeVertexNormals();
    b.geom(T(0, y, 0), g, f % 2 ? [0.55, 0.28, 0.035] : [0.5, 0.25, 0.03]);
    y += h + 0.035;
  }
  b.geom(T(0, y + 0.03, 0), new THREE.ConeGeometry(0.07, 0.07, 8), [0.5, 0.25, 0.03]);
  b.geom(T(0, y + 0.11, 0), new THREE.CylinderGeometry(0.004, 0.012, 0.13, 5), [0.9, 0.55, 0.12]);
  b.geom(T(0, y + 0.18, 0), new THREE.SphereGeometry(0.012, 6, 5), [0.9, 0.55, 0.12]);
  return b.build();
}

function buildLowerCity(scene, mats, streetInfo, report) {
  const r = rng(555);
  const rv = rng(991);          // surface variety only, so that the plan of the city does not depend on it
  const road = [];
  for (let s = streetInfo.sA - 60; s <= streetInfo.sB + 80; s += 7) road.push(C.pathAt(s).p);
  const roadDist = (x, z) => { let d = 1e9; for (const p of road) d = Math.min(d, (p[0] - x) ** 2 + (p[2] - z) ** 2); return Math.sqrt(d); };
  const bridges = C.WORLD.bridges;
  const gp = C.WORLD.grandPagoda;
  const open = (x, z, rad) => {
    if (z < 704 + rad || z > 3165 - rad || Math.abs(x) > 2150 - rad) return false;
    if (Math.hypot(x - gp.x, z - gp.z) < 112 + rad) return false;
    for (const p of C.WORLD.pillars) if (Math.hypot(x - p.x, z - p.z) < p.r + 30 + rad) return false;
    for (let i = 0; i < 2; i++) if (Math.abs(z - bridges[i].z) < bridges[i].width / 2 + 10 + rad && Math.abs(x) < bridges[i].halfSpan + 20) return false;
    for (const w of C.WORLD.waterfalls) {
      if (w.bottom < 20) continue;
      const wx = w.axis === 'x' ? w.x * 0.95 : w.x, wz = w.axis === 'x' ? w.z : w.z - 40;
      if (Math.hypot(x - wx, z - wz) < w.w + 30 + rad) return false;
    }
    return true;
  };

  const NX = 5, NZ = 3;
  const chunks = Array.from({ length: NX * NZ }, () => ({
    wall: new Instances(), roof: new Instances(), tree: new Instances(), lamp: new Instances(), pagoda: new Instances(), paving: new Builder(),
    ground: new Builder(), fence: new Instances(), shade: new Instances(), pool: new Instances(),
  }));
  const chunkAt = (x, z) => chunks[Math.min(NX - 1, Math.max(0, Math.floor((x + 2200) / (4400 / NX)))) * NZ + Math.min(NZ - 1, Math.max(0, Math.floor((z - 660) / (2540 / NZ))))];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = V3(), sv = V3();
  const compose = (x, y, z, yaw, sx, sy, sz) => m.compose(pv.set(x, y, z), q.setFromAxisAngle(UP, yaw), sv.set(sx, sy, sz));
  const wallTones = [[0.50, 0.38, 0.27], [0.50, 0.38, 0.27], [0.34, 0.035, 0.018], [0.26, 0.026, 0.016], [0.34, 0.035, 0.018], [0.09, 0.04, 0.022]];
  // grey-blue and warm grey clay, weathered teal and jade glaze, old and imperial gold, terracotta
  const roofTones = [[0.070, 0.082, 0.102], [0.105, 0.088, 0.073], [0.022, 0.100, 0.092], [0.062, 0.128, 0.078], [0.52, 0.255, 0.040], [0.74, 0.39, 0.050], [0.26, 0.062, 0.028]];
  /** A soft shadow under and beyond a building: footprint W x D turned by yaw, height h. */
  const sunShade = (x, z, yaw, W, D, h) => {
    const L = Math.min(24, h * 1.25), sl = Math.hypot(SUN.x, SUN.z), dx = -SUN.x / sl * L, dz = -SUN.z / sl * L;
    const c = Math.cos(yaw), s = Math.sin(yaw), lx = dx * c - dz * s, lz = dx * s + dz * c;
    chunkAt(x, z).shade.add(compose(x + dx * 0.45, G + 0.30 + rv() * 0.03, z + dz * 0.45, yaw, W + Math.abs(lx) * 0.9 + 5, 1, D + Math.abs(lz) * 0.9 + 5));
  };
  const lampTones = [[1.0, 0.48, 0.13], [1.0, 0.48, 0.13], [1.0, 0.18, 0.04], [1.0, 0.62, 0.24]];

  const hall = (x, z, yaw, w, d, h, rh, wallC, roofC, double = false) => {
    if (!open(x, z, Math.max(w, d) * 0.55)) return false;
    const ch = chunkAt(x, z);
    const k = 0.8 + 0.42 * rv(), warm = (rv() - 0.5) * 0.22, tone = [roofC[0] * k * (1 + warm), roofC[1] * k, roofC[2] * k * (1 - warm)];
    ch.wall.add(compose(x, G, z, yaw, w, h, d), wallC);
    ch.roof.add(compose(x, G + h, z, yaw, w, rh, d), tone);
    if (double) ch.roof.add(compose(x, G + h * 0.6, z, yaw, w * 1.1, rh * 0.5, d * 1.12), tone);
    sunShade(x, z, yaw, w * 1.15, d * 1.3, h + rh * 0.5);
    report.halls++;
    return true;
  };
  const tree = (x, z, rad) => {
    if (!open(x, z, rad)) return;
    const k = r();
    const c = k < 0.28 ? [0.85, 0.30, 0.42] : k < 0.38 ? [0.72, 0.22, 0.04] : k < 0.7 ? [0.045, 0.11, 0.035] : [0.10, 0.15, 0.03];
    chunkAt(x, z).tree.add(compose(x, G + rad * 0.95, z, r() * 6.3, rad, rad * 0.85, rad), c);
  };
  const lampAt = (x, z, y = 3.6, s = 1) => {
    if (!open(x, z, 1)) return;
    const yaw = r() * 6.3, tint = pick(r, lampTones);
    const big = s * (0.55 + 0.7 * rv());
    x += (rv() - 0.5) * 3.6; z += (rv() - 0.5) * 3.6;      // not a runway: nobody hangs lamps on a ruler
    chunkAt(x, z).lamp.add(compose(x, G + y, z, yaw, big, big, big), tint);
    const R = (12 + rv() * 11) * s, lit = 0.35 + 1.15 * rv() * rv() + 0.25 * rv();
    chunkAt(x, z).pool.add(compose(x, G + 0.36 + rv() * 0.03, z, 0, R, 1, R), [tint[0] * lit, tint[1] * 0.78 * lit, tint[2] * 0.6 * lit]);
  };
  const pagoda = (x, z, H, tint) => {
    if (!open(x, z, H * 0.24)) return false;
    if (C.pathDistance(x, G + H, z, 90) < 55 || C.pathDistance(x, G + H * 0.5, z, 90) < 45) return false;
    chunkAt(x, z).pagoda.add(compose(x, G, z, r() * 0.7, H, H, H), tint);
    report.pagodas++;
    return true;
  };

  // second rank of taller buildings directly behind the street houses
  for (const side of [-1, 1]) {
    for (let s = streetInfo.sA - 20; s < streetInfo.sB; s += 25 + r() * 8) {
      const f = frameAt(s), yaw = Math.atan2(f.t.x, f.t.z) + Math.PI / 2;
      for (const [l, hmin, hmax] of [[47, 24, 42], [76, 14, 30]]) {
        const x = f.p.x + f.r.x * side * (l + r() * 6), z = f.p.z + f.r.z * side * (l + r() * 6);
        const d = roadDist(x, z);
        if (d < 41 || C.pathDistance(x, G + hmax, z, 60) < 24) continue;
        const wall = pick(r, wallTones), roof = pick(r, roofTones);
        if (r() < 0.14) { pagoda(x, z, 52 + r() * 34, [1, 1, 1]); continue; }
        hall(x, z, yaw, 17 + r() * 8, 12 + r() * 4, hmin + r() * (hmax - hmin), 5 + r() * 3, wall, roof, r() < 0.35);
      }
    }
  }

  // districts, each with its own street grid
  const seeds = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) {
    seeds.push({ x: -1850 + i * 740 + (r() - 0.5) * 380, z: 960 + j * 640 + (r() - 0.5) * 300, a: (r() - 0.5) * 0.9, tall: r(), roof: Math.floor(r() * roofTones.length) });
  }
  const nearest = (x, z) => { let b = 0, bd = 1e18; for (let i = 0; i < seeds.length; i++) { const d = (seeds[i].x - x) ** 2 + (seeds[i].z - z) ** 2; if (d < bd) { bd = d; b = i; } } return b; };
  const CELL = 52;
  seeds.forEach((sd, si) => {
    const ca = Math.cos(sd.a), sa = Math.sin(sd.a);
    const world = (u, v) => [sd.x + u * ca + v * sa, sd.z - u * sa + v * ca];
    const N = 16;
    /** Paving, earth or planting over the whole cell: kind 0 yard, 1 courtyard, 2 garden. */
    const floor_ = (u, v, kind) => {
      const [x, z] = world(u, v), h = CELL / 2;
      const pts = [[-h, h], [h, h], [h, -h], [-h, -h]];
      const t = rv(), tone = t < 0.4 ? [0.088, 0.071, 0.060] : t < 0.7 ? [0.066, 0.054, 0.050] : t < 0.88 ? [0.100, 0.064, 0.042] : [0.050, 0.055, 0.060];
      chunkAt(x, z).ground.quad(new THREE.Matrix4(), pts.map(p => { const q = world(u + p[0], v + p[1]); return [q[0], G + 0.05 + si * 0.003, q[1]]; }), pts, tone, [kind, rv(), 0, 0]);
    };
    for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) {
      const u = i * CELL, v = j * CELL;
      const [x, z] = world(u, v);
      if (nearest(x, z) !== si || !open(x, z, 4)) continue;
      const rd = roadDist(x, z);
      if (rd < 108) { if (rd > 72) floor_(u, v, 0); continue; }
      const aveU = ((i % 4) + 4) % 4 === 0, aveV = ((j % 5) + 5) % 5 === 0;
      if (aveU || aveV) {
        // avenue: paving, lamps, a few blossom trees
        const along = aveU ? [0, 1] : [1, 0];
        const hu = aveU ? 6 : CELL / 2, hv = aveU ? CELL / 2 : 6;
        const pts = [[u - hu, v + hv], [u + hu, v + hv], [u + hu, v - hv], [u - hu, v - hv]].map(p => world(p[0], p[1]));
        const ok = pts.every(p => open(p[0], p[1], 0));
        const mine = [[-hu, hv], [hu, hv], [hu, -hv], [-hu, -hv]].map(p => aveU ? p : [p[1], p[0]]);
        if (ok) chunkAt(x, z).paving.quad(new THREE.Matrix4(), pts.map(p => [p[0], G + (aveU ? 0.16 : 0.2), p[1]]), mine, [0.135, 0.102, 0.078], [0, 0, 0, 0]);
        floor_(u, v, 0);
        for (let k = -1; k <= 1; k++) {
          for (const e of [-7.5, 7.5]) {
            const [lx, lz] = world(u + along[0] * k * 17 + along[1] * e, v + along[1] * k * 17 + along[0] * e);
            lampAt(lx, lz, 4.2, 1.15);
          }
        }
        continue;
      }
      const jx = (r() - 0.5) * 4, jz = (r() - 0.5) * 4;
      const at = (du, dv) => world(u + du + jx, v + dv + jz);
      const roofC = r() < 0.55 ? roofTones[sd.roof] : pick(r, roofTones);
      const wallC = pick(r, wallTones);
      const base = 6 + sd.tall * 5;
      const type = r();
      floor_(u, v, type < 0.52 ? 1 : type >= 0.935 ? 2 : 0);
      if (type < 0.52) {
        // courtyard compound: main hall, two shorter wings, a low gate house, walls closing the yard
        const hN = base + r() * 6, hs = [hN + 4, base - 1 + r() * 3, (base + r() * 3) * 0.8, (base + r() * 3) * 0.8];
        const spots = [[0, -16, 0, 33, 1.15, 1.35], [0, 19, 0, 14, 0.75, 0.8], [-18, 2, Math.PI / 2, 20, 0.9, 0.85], [18, 2, Math.PI / 2, 20, 0.9, 0.85]];
        const turn = Math.floor(rv() * 4) * Math.PI / 2, ct = Math.round(Math.cos(turn)), st = Math.round(Math.sin(turn));
        const yard = (du, dv) => at(du * ct + dv * st, -du * st + dv * ct);
        spots.forEach(([du, dv, yaw, w, dk, rk], k) => {
          const [hx, hz] = yard(du, dv);
          hall(hx, hz, sd.a + turn + yaw, w * (0.85 + r() * 0.2), (10 + r() * 3) * dk, hs[k], (3.6 + r() * 2.2) * rk, wallC, roofC, k === 0 && r() < 0.3);
        });
        const fenceC = wallC === wallTones[0] || rv() < 0.5 ? [0.46, 0.37, 0.27] : [0.30, 0.040, 0.022];
        for (const [u0, v0, u1, v1] of [[-20, 21, -9, 21], [9, 21, 20, 21], [-20, 21, -20, 13], [20, 21, 20, 13], [-20, -9, -20, -16], [20, -9, 20, -16]]) {
          const p = yard(u0, v0), q = yard(u1, v1), fx = (p[0] + q[0]) / 2, fz = (p[1] + q[1]) / 2;
          if (!open(fx, fz, 6)) continue;
          chunkAt(fx, fz).fence.add(compose(fx, G, fz, Math.atan2(-(q[1] - p[1]), q[0] - p[0]), Math.hypot(q[0] - p[0], q[1] - p[1]), 3.4, 1.4), fenceC);
        }
        const [tx, tz] = at(r() * 8 - 4, r() * 8 - 4); tree(tx, tz, 3.5 + r() * 3);
        const [lx, lz] = yard(0, 8); lampAt(lx, lz, 3.0, 0.9);
        const [mx, mz] = yard(r() * 12 - 6, -6); lampAt(mx, mz, 3.0, 0.8);
      } else if (type < 0.72) {
        // parallel ranges
        for (let k = -1; k <= 1; k++) {
          const [hx, hz] = at((r() - 0.5) * 6, k * 15.5);
          hall(hx, hz, sd.a, 30 + r() * 12, 9 + r() * 3, base - 1 + r() * 7, 3.2 + r() * 2, k ? wallC : pick(r, wallTones), roofC);
          const [lx, lz] = at(-20 + r() * 40, k * 15.5 + 7.6); lampAt(lx, lz, 2.8, 0.75);
        }
      } else if (type < 0.84) {
        // tall tea house
        const [hx, hz] = at(0, 0);
        const h = base * 1.7 + r() * 12;
        if (hall(hx, hz, sd.a + (r() < 0.5 ? 0 : Math.PI / 2), 24 + r() * 8, 18 + r() * 5, h, 7 + r() * 3, wallC, roofC, true)) {
          if (r() < 0.6) hall(hx, hz, sd.a, 11, 10, h + 8, 4.5, wallC, roofC);
        }
        for (let k = 0; k < 5; k++) { const [tx, tz] = at((r() - 0.5) * 42, (r() < 0.5 ? -1 : 1) * (17 + r() * 5)); tree(tx, tz, 2.8 + r() * 2.2); }
        for (const e of [-18, 18]) { const [lx, lz] = at(e, 14); lampAt(lx, lz, 5, 1.2); }
      } else if (type < 0.9) {
        // temple precinct with a golden great hall
        const [hx, hz] = at(0, -5);
        hall(hx, hz, sd.a, 40, 21, 13 + r() * 4, 10 + r() * 2, [0.34, 0.035, 0.018], [0.66, 0.34, 0.035], true);
        for (const e of [-17, 17]) { const [wx, wz] = at(e, 17); hall(wx, wz, sd.a, 11, 11, 8, 5, [0.34, 0.035, 0.018], [0.66, 0.34, 0.035]); }
        for (let k = -2; k <= 2; k++) { const [lx, lz] = at(k * 7, 12); lampAt(lx, lz, 2.4, 1.0); }
      } else if (type < 0.935) {
        const [px, pz] = at(0, 0);
        pagoda(px, pz, 42 + r() * 42, [1, 1, 1]);
        for (let k = 0; k < 9; k++) { const a = k * 0.698; const [tx, tz] = at(Math.cos(a) * 19, Math.sin(a) * 19); tree(tx, tz, 3 + r() * 2.5); }
        for (let k = 0; k < 6; k++) { const a = k * 1.047 + 0.4; const [lx, lz] = at(Math.cos(a) * 12, Math.sin(a) * 12); lampAt(lx, lz, 2.6, 1); }
      } else {
        // garden
        for (let k = 0; k < 17; k++) { const [tx, tz] = at((r() - 0.5) * 44, (r() - 0.5) * 44); tree(tx, tz, 2.6 + r() * 3.4); }
        const [hx, hz] = at(8, 8); hall(hx, hz, sd.a, 9, 9, 5, 4, [0.34, 0.035, 0.018], roofC);
        const [lx, lz] = at(-6, -4); lampAt(lx, lz, 2.4, 0.9);
      }
    }
  });

  // lanes right beside the street, so no bare ground shows between the houses and the first grid
  for (let k = 0; k < 2600; k++) {
    const s = streetInfo.sA + r() * (streetInfo.sB - streetInfo.sA), f = frameAt(s), side = r() < 0.5 ? -1 : 1;
    const l = 90 + r() * 34;
    const x = f.p.x + f.r.x * side * l, z = f.p.z + f.r.z * side * l;
    if (roadDist(x, z) < 86) continue;
    if (k % 4 === 0) hall(x, z, Math.atan2(f.t.x, f.t.z) + Math.PI / 2, 11 + r() * 6, 8 + r() * 3, 8 + r() * 9, 3.5 + r() * 2, pick(r, wallTones), pick(r, roofTones));
    else if (k % 4 === 1) lampAt(x, z, 3, 0.8);
    else tree(x, z, 2.5 + r() * 2.5);
  }

  const wallGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const roofGeo = lodRoofGeometry();
  const fenceGeo = lodFenceGeometry();
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const treeGeo = (() => {
    const g = new THREE.IcosahedronGeometry(1, 1), p = g.attributes.position, v = V3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const k = 0.78 + 0.4 * Math.abs(Math.sin(v.x * 4.1 + v.y * 2.7) * Math.cos(v.z * 3.3 - v.y * 1.9));
      p.setXYZ(i, v.x * k, v.y * k, v.z * k);
    }
    g.computeVertexNormals();
    return g;
  })();
  const pagodaGeo = lodPagodaGeometry();
  const lampGeo = new THREE.OctahedronGeometry(0.62, 0);
  for (const ch of chunks) {
    for (const [inst, geo, mat, opts] of [
      [ch.wall, wallGeo, mats.lodWall, { cast: true }], [ch.roof, roofGeo, mats.lodRoof, { cast: true }],
      [ch.tree, treeGeo, mats.lodTree, { cast: true }], [ch.pagoda, pagodaGeo, mats.lodPagoda, { cast: true }],
      [ch.lamp, lampGeo, mats.lamp, { receive: false }], [ch.fence, fenceGeo, mats.lodFence, { cast: true }],
      [ch.shade, flat, mats.shade, { receive: false }], [ch.pool, flat, mats.pool, { receive: false }],
    ]) {
      const mesh = inst.mesh(geo, mat, opts);
      if (mesh) scene.add(mesh);
      if (mesh && mat === mats.shade) mesh.renderOrder = 1;
      if (mesh && mat === mats.pool) mesh.renderOrder = 2;
    }
    if (ch.ground.count) {
      const mesh = new THREE.Mesh(ch.ground.build(), mats.ground);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
    if (ch.paving.count) {
      const mesh = new THREE.Mesh(ch.paving.build(), mats.paving);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }
  }
}

/** Development check: how close does the lens ever come to anything solid in the street? */
function cameraClearance(obstacles) {
  const inv = obstacles.map(o => o.M.clone().invert());
  let best = 1e9, who = '', when = 0;
  const p = V3();
  for (let t = 11.5; t <= 24.6; t += 1 / 30) {
    const cam = C.stateAt(t).camPos;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      p.set(cam[0], cam[1], cam[2]).applyMatrix4(inv[i]);
      const dx = Math.max(o.lo[0] - p.x, 0, p.x - o.hi[0]), dy = Math.max(o.lo[1] - p.y, 0, p.y - o.hi[1]), dz = Math.max(o.lo[2] - p.z, 0, p.z - o.hi[2]);
      const d = Math.hypot(dx, dy, dz);
      if (d < best) { best = d; who = o.name; when = t; }
    }
  }
  return { best, who, when };
}

export async function create(ctx) {
  const group = new THREE.Group();
  group.name = 'city';
  ctx.scene.add(group);
  const mats = makeMaterials();
  const parts = makeParts();
  const report = { houses: 0, trees: 0, halls: 0, pagodas: 0 };
  const streetInfo = buildStreet(group, mats, parts, report);
  buildLowerCity(group, mats, streetInfo, report);
  group.traverse(o => { if (o.isMesh) { o.matrixAutoUpdate = false; o.updateMatrix(); } });
  const clear = cameraClearance(streetInfo.obstacles);
  if (clear.best < 3.5) console.warn(`city: camera clearance only ${clear.best.toFixed(1)} m from ${clear.who} at t=${clear.when.toFixed(2)}`);
  let tris = 0, calls = 0;
  group.traverse(o => {
    if (!o.isMesh) return;
    calls++;
    const g = o.geometry, n = (g.index ? g.index.count : g.attributes.position.count) / 3;
    tris += n * (o.isInstancedMesh ? o.count : 1);
  });
  ctx.cityStats = { ...report, clearance: clear.best, tris, calls };
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('citystats'))
    console.warn('city stats ' + JSON.stringify(ctx.cityStats));
  return {};
}
