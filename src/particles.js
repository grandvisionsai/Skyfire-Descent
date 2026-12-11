// Everything small and flying: lantern strings that burst into a slipstream hurricane, cherry petals,
// rising sky lanterns, white cranes and the motes that sell speed. Every position is a closed-form
// function of time (mostly in the vertex shader), so sub-frames and out-of-order frames agree.
import * as THREE from 'three';
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import {
  DURATION, STREET, LANTERN_STRINGS, WORLD, pathAt, sAt, timeAtS, stateAt, pathDistance, gorgeAt, spineAt, clamp, smooth, lerp,
} from './choreography.js';
import { commonUniforms, COMMON_GLSL, rng } from './shared.js';

// ------------------------------------------------------------------------------------------ path as a texture
const PS0 = STREET.s0 - 200, PSTEP = 1.5, PS1 = STREET.s1 + 360;
const PN = Math.ceil((PS1 - PS0) / PSTEP) + 1;

function makePathTexture() {
  const data = new Float32Array(PN * 3 * 4);
  for (let i = 0; i < PN; i++) {
    const f = pathAt(PS0 + i * PSTEP);
    data.set([...f.p, 1], i * 4);
    data.set([...f.r, 0], (PN + i) * 4);
    data.set([...f.u, 0], (2 * PN + i) * 4);
  }
  const tex = new THREE.DataTexture(data, PN, 3, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Cheap inverse of the head position: time at which the head reaches arc length s. */
function makeTimeTable() {
  const step = 2, n = Math.ceil((PS1 - PS0) / step) + 1;
  const tab = Array.from({ length: n }, (_, i) => timeAtS(PS0 + i * step));
  return s => {
    const x = clamp((s - PS0) / step, 0, n - 1.001), i = Math.floor(x);
    return lerp(tab[i], tab[i + 1], x - i);
  };
}

// The crane shot looks down on the whole dragon, so there the storm must frame it instead of covering it:
// anything between the lens and head or body shrinks away, anything just behind the outline is turned down.
const VEIL_GLSL = /* glsl */`
uniform vec3 uBody[5];
uniform float uVeil;
float veil(vec3 c) {
  if (uVeil <= 0.0) return 1.0;
  vec3 v = c - uCamPos; float dist = length(v); vec3 d = v / max(dist, 0.001);
  float x = 1e3, depth = 0.0;
  for (int i = 0; i < 4; i++) {
    vec3 a = uBody[i] - uCamPos, b = uBody[i + 1] - uCamPos;
    float la = length(a), lb = length(b);
    a /= la; b /= lb;
    float t = clamp(dot(d - a, b - a) / max(dot(b - a, b - a), 1e-8), 0.0, 1.0);
    float z = mix(la, lb, t);
    float k = length(d - mix(a, b, t)) * z / (i == 0 ? 8.5 : 6.5);
    if (k < x) { x = k; depth = z; }
  }
  float front = smoothstep(0.9, 1.7, x), behind = mix(0.3, 1.0, smoothstep(0.9, 2.2, x));
  return mix(1.0, mix(front, behind, smoothstep(depth + 1.0, depth + 7.0, dist)), uVeil);
}
`;

const PATH_GLSL = /* glsl */`
uniform sampler2D uPath;
uniform vec3 uPathInfo;          // s0, step, count
uniform vec3 uCamPos;
uniform float uTime;
uniform vec3 uSight;             // the dragon's head, which the storm must not veil
${VEIL_GLSL}
vec3 clearSight(vec3 c, float radius) {
  vec3 ab = uSight - uCamPos;
  float h = clamp(dot(c - uCamPos, ab) / max(dot(ab, ab), 1.0), 0.0, 1.12);
  vec3 q = uCamPos + ab * h, d = c - q;
  float R = radius * smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(1.02, 1.12, h)) + 1e-3;
  float l = length(d);
  float nl = sqrt(l * l + R * R * exp(-l * l / (R * R)));
  return q + (l > 0.001 ? d / l : vec3(1.0, 0.0, 0.0)) * nl;
}
void pathFrame(float s, out vec3 P, out vec3 T, out vec3 R, out vec3 U) {
  float x = clamp((s - uPathInfo.x) / uPathInfo.y, 0.0, uPathInfo.z - 1.001);
  int i = int(floor(x)); float f = x - float(i);
  P = mix(texelFetch(uPath, ivec2(i, 0), 0).xyz, texelFetch(uPath, ivec2(i + 1, 0), 0).xyz, f);
  R = normalize(mix(texelFetch(uPath, ivec2(i, 1), 0).xyz, texelFetch(uPath, ivec2(i + 1, 1), 0).xyz, f));
  U = normalize(mix(texelFetch(uPath, ivec2(i, 2), 0).xyz, texelFetch(uPath, ivec2(i + 1, 2), 0).xyz, f));
  T = normalize(cross(U, R));
}
mat3 rotAxis(vec3 a, float ang) {
  float c = cos(ang), s = sin(ang), k = 1.0 - c;
  return mat3(k * a.x * a.x + c,       k * a.x * a.y + a.z * s, k * a.x * a.z - a.y * s,
              k * a.x * a.y - a.z * s, k * a.y * a.y + c,       k * a.y * a.z + a.x * s,
              k * a.x * a.z + a.y * s, k * a.y * a.z - a.x * s, k * a.z * a.z + c);
}
// keep a wide soft lens bubble so nothing swallows the frame
vec3 pushFromLens(vec3 c, float radius) {
  vec3 d = c - uCamPos; float l = length(d);
  float nl = sqrt(l * l + radius * radius * exp(-l * l / (radius * radius)));
  return uCamPos + d / max(l, 0.001) * nl;
}
uniform vec3 uCamVel;
// stretch a flake along its motion relative to the lens by one sub-frame step, so the blur reads as one streak
vec3 smear(vec3 offset, vec3 vel) {
  vec3 rel = vel - uCamVel; float sp = length(rel);
  if (sp < 8.0) return offset;
  vec3 d = rel / sp;
  return offset + d * (dot(offset, d) >= 0.0 ? 0.5 : -0.5) * min(sp * 0.00115, 0.3);
}
// facades stand 15 m out: let the storm swirl up to them but not through
float softWall(float x) { return sign(x) * (min(abs(x), 10.0) + 3.2 * tanh(max(abs(x) - 10.0, 0.0) / 3.2)); }
`;

// ------------------------------------------------------------------------------------------ lanterns
function part(geo, id) {
  const n = geo.attributes.position.count;
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(new Float32Array(n).fill(id), 1));
  return geo;
}

/** One round Chinese lantern, body centred at the origin, ribbed, with gilt caps, tassel and hanging cord. */
function lanternGeometry() {
  const body = new THREE.SphereGeometry(0.62, 28, 9, 0, Math.PI * 2, 0.2, Math.PI - 0.4);
  const p = body.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), a = Math.atan2(z, x);
    const k = 1 + 0.075 * (Math.abs(Math.cos(a * 7)) - 0.55);
    p.setXYZ(i, x * k, p.getY(i) * 0.82, z * k);
  }
  body.computeVertexNormals();
  const top = new THREE.CylinderGeometry(0.19, 0.25, 0.13, 12).translate(0, 0.53, 0);
  const bot = new THREE.CylinderGeometry(0.24, 0.18, 0.12, 12).translate(0, -0.53, 0);
  const knot = new THREE.SphereGeometry(0.075, 8, 6).translate(0, -0.66, 0);
  const tassel = new THREE.CylinderGeometry(0.06, 0.17, 0.62, 10, 3, true).translate(0, -1.0, 0);
  const cord = new THREE.CylinderGeometry(0.016, 0.016, 1, 4, 1, true).translate(0, 0.5 + 0.58, 0);
  return mergeGeometries([part(body, 0), part(top, 1), part(bot, 1), part(knot, 1), part(tassel, 2), part(cord, 3)]);
}

const LANTERN_MOTION = /* glsl */`
attribute vec4 aSA;     // s of the string, lateral, vertical (path frame), burst time
attribute vec4 aRnd;
attribute vec4 aLook;   // size, colour id, cord length, -
vec3 lanternCentre(out mat3 rot, out float tau, out vec3 flow) {
  float s0 = aSA.x, lat = aSA.y, vert = aSA.z;
  vec3 P, T, R, U; pathFrame(s0, P, T, R, U);
  tau = uTime - aSA.w;
  float sw = sin(uTime * 1.7 + aRnd.x * 6.283 + s0 * 0.11), sw2 = sin(uTime * 2.2 + aRnd.y * 6.283);
  flow = vec3(0.0);
  vec3 sway = R * sw * 0.09 + T * sw2 * 0.24;
  vec3 c = P + R * lat + U * vert + sway;
  rot = rotAxis(R, sw2 * 0.11) * rotAxis(T, sw * 0.09);
  if (tau > 0.0) {
  float Td = mix(0.5, 1.2, aRnd.z), Vd = mix(46.0, 102.0, aRnd.y);
  float drag = Vd * Td * (1.0 - exp(-tau / Td));
  float r0 = length(vec2(lat, vert)), a0 = atan(vert, lat);
  float ex = 1.0 - exp(-tau / (0.05 + 0.012 * r0));
  float rT = mix(6.0, 15.0, aRnd.w * aRnd.w);
  float r = mix(r0, rT, ex) + (sin(tau * 5.3 + aRnd.x * 40.0) - sin(aRnd.x * 40.0)) * 0.8 * ex + 1.7 * tau * aRnd.x;
  float om = mix(3.2, 7.5, fract(aRnd.y * 7.31));
  float ang = a0 + om * 0.85 * (1.0 - exp(-tau / 0.85)) + 0.55 * tau;
  pathFrame(s0 + drag, P, T, R, U);
  c = P + R * softWall(cos(ang) * r) + U * (sin(ang) * r) + sway * exp(-tau * 5.0);
  float settle = max(tau - 1.3, 0.0);
  c.y -= 1.1 * settle * settle / (1.0 + 0.35 * settle);
  c.y = max(c.y, ${(STREET.ground + 1.4).toFixed(1)} + aRnd.z * 2.0);
  flow = T * exp(-tau / Td) + (-R * sin(ang) + U * cos(ang)) * 0.5 * exp(-tau / 0.85);
  vec3 axis = normalize(aRnd.xyz * 2.0 - 1.0 + 0.001);
  float spin = mix(2.5, 10.0, aRnd.w) * 1.1 * (1.0 - exp(-tau / 1.1));
  rot = rotAxis(axis, spin);
  c = pushFromLens(clearSight(c, 6.2), 3.6 * aLook.x);
  }
  c = pushFromLens(c, 9.0 * aLook.x);      // unburst strings too: never a giant lantern across the face
  return c;
}
`;

const LANTERN_COLOURS = /* glsl */`
void lanternColour(float id, out vec3 deep, out vec3 hot) {
  if (id < 0.5)      { deep = vec3(0.80, 0.028, 0.008); hot = vec3(5.2, 0.95, 0.12); }   // vermilion
  else if (id < 1.5) { deep = vec3(1.25, 0.17, 0.012);  hot = vec3(5.8, 2.1, 0.36); }    // amber
  else if (id < 2.5) { deep = vec3(1.35, 0.52, 0.07);   hot = vec3(5.4, 3.3, 1.05); }    // gold
  else if (id < 3.5) { deep = vec3(0.95, 0.10, 0.17);   hot = vec3(5.0, 1.35, 1.2); }    // rose
  else               { deep = vec3(0.02, 0.34, 0.34);   hot = vec3(0.7, 3.6, 3.0); }     // jade
}
`;

function lanternMaterials(shared) {
  const body = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    side: THREE.DoubleSide,
    vertexShader: `
${PATH_GLSL}
${LANTERN_MOTION}
attribute float aPart;
varying vec3 vWorld, vN, vLocal; varying vec4 vInfo;
void main() {
  mat3 rot; float tau; vec3 flow;
  vec3 c = lanternCentre(rot, tau, flow);
  vec3 p = position;
  vLocal = p;
  if (aPart > 2.5) p.y = 0.58 + (p.y - 0.58) * aLook.z * (tau > 0.0 ? exp(-tau * 7.0) : 1.0);   // the cord snaps
  float seen = veil(c);
  vec3 w = c + rot * (p * aLook.x * clamp(length(c - uCamPos) * 0.0011, 1.0, 2.2) * seen);
  if (aPart > 1.5 && aPart < 2.5) w -= flow * max(-position.y - 0.7, 0.0) * aLook.x * 1.1 * seen;      // tassel streams
  vWorld = w; vN = rot * normal;
  vInfo = vec4(aLook.y, aRnd.x, aPart, tau);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: `
${COMMON_GLSL}
uniform float uTime;
varying vec3 vWorld, vN, vLocal; varying vec4 vInfo;
${LANTERN_COLOURS}
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  vec3 deep, hot; lanternColour(vInfo.x, deep, hot);
  float id = vInfo.y, kind = vInfo.z, tau = vInfo.w;
  float flick = 1.0 + 0.07 * sin(uTime * 11.0 + id * 70.0) + 0.05 * sin(uTime * 23.0 + id * 31.0);
  float flare = 1.0 + (tau > 0.0 ? 0.55 * exp(-tau * 3.0) : 0.0);
  float ang = atan(vLocal.z, vLocal.x);
  vec3 col;
  if (kind < 0.5) {
    float yr = vLocal.y / 0.5;
    float facing = abs(dot(N, V));
    float core = pow(facing, 2.2) * clamp(1.0 - 0.62 * (yr + 0.18) * (yr + 0.18), 0.0, 1.0);
    col = mix(deep, hot, core * 0.82);
    float rib = smoothstep(0.0, 0.34, abs(sin(ang * 7.0)));
    col *= mix(0.46, 1.0, rib);
    col *= 0.90 + 0.18 * noise3(vLocal * 9.0 + id * 20.0);                              // paper fibre
    float band = smoothstep(0.055, 0.02, abs(abs(yr) - 0.70));
    col = mix(col, vec3(2.4, 1.35, 0.28), band * 0.85);
    // a gilt roundel with a square-fret centre on two faces
    vec2 q = vec2((abs(ang) - 1.5708) * 0.55, vLocal.y - 0.01);
    float d = length(q);
    float ring = smoothstep(0.035, 0.012, abs(d - 0.22));
    float sq = max(abs(q.x), abs(q.y));
    float fret = smoothstep(0.022, 0.006, abs(sq - 0.09)) + smoothstep(0.016, 0.004, abs(q.x)) * step(sq, 0.15);
    col = mix(col, vec3(4.6, 2.7, 0.5), clamp(ring + fret, 0.0, 1.0) * step(fract(id * 5.7), 0.6) * 0.8);
    col *= flick * flare;
  } else if (kind < 1.5) {
    float nd = max(dot(N, uSunDir), 0.0);
    vec3 H = normalize(uSunDir + V);
    col = vec3(0.75, 0.42, 0.08) * (uSunColor * (0.12 + 0.35 * nd) + vec3(0.25, 0.22, 0.28))
        + uSunColor * vec3(1.0, 0.75, 0.3) * pow(max(dot(N, H), 0.0), 40.0) * 0.9
        + hot * 0.07;
  } else if (kind < 2.5) {
    if (vLocal.y < -0.92 && fract(ang * 3.6) > 0.58) discard;                           // loose strands
    float strand = 0.65 + 0.35 * abs(sin(ang * 14.0));
    vec3 silk = (vInfo.x > 3.5) ? vec3(0.02, 0.45, 0.4) : vec3(0.75, 0.045, 0.012);
    col = (silk * (uSunColor * 0.22 + 0.35) + deep * 0.35) * strand;
    col += vec3(1.4, 0.8, 0.16) * smoothstep(0.05, 0.0, abs(vLocal.y + 0.75));
  } else {
    col = vec3(0.12, 0.05, 0.02);
  }
  col += dragonLight(vWorld, N, col * 0.25 + 0.05);
  float far = smoothstep(220.0, 1100.0, length(cameraPosition - vWorld));
  if (kind < 0.5) col = mix(col, vec3(7.5, 2.9, 0.5), far * 0.65);
  vec3 hz = applyAtmosphere(col, vWorld);
  gl_FragColor = vec4(mix(hz, col, kind < 0.5 ? 0.3 + 0.4 * far : 0.0), 1.0);
}`,
  });

  const halo = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
${PATH_GLSL}
${LANTERN_MOTION}
varying vec2 vC; varying vec3 vCol;
${LANTERN_COLOURS}
void main() {
  mat3 rot; float tau; vec3 flow;
  vec3 c = lanternCentre(rot, tau, flow);
  vec3 deep, hot; lanternColour(aLook.y, deep, hot);
  float dist = length(c - uCamPos);
  vec4 mv = viewMatrix * vec4(c, 1.0);
  mv.xy += position.xy * aLook.x * 2.1;
  mv.z += aLook.x * 0.9;
  vC = position.xy;
  vCol = mix(mix(deep, hot, 0.22), vec3(5.0, 2.0, 0.35), smoothstep(250.0, 900.0, dist)) * 0.17 * smoothstep(3.0, 14.0, dist)
       * (1.0 + (tau > 0.0 ? 0.6 * exp(-tau * 3.0) : 0.0));
  float seen = veil(c);
  vCol *= seen * seen * (1.0 - 0.45 * uVeil);
  gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: `
varying vec2 vC; varying vec3 vCol;
void main() {
  float d2 = dot(vC, vC);
  if (d2 > 1.0) discard;
  gl_FragColor = vec4(vCol * (exp(-d2 * 4.5) - exp(-4.5)), 1.0);
}`,
  });
  return { body, halo };
}

function instanced(base, attrs, count) {
  const g = new THREE.InstancedBufferGeometry();
  if (base.index) g.setIndex(base.index);
  for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
  for (const k in attrs) g.setAttribute(k, new THREE.InstancedBufferAttribute(attrs[k][0], attrs[k][1]));
  g.instanceCount = count;
  return g;
}
const mesh = (geo, mat, group) => { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; group.add(m); return m; };

/** Strings across the street: returns lantern instance data and the rope definitions. */
function buildStrings(tAt) {
  const r = rng(4021);
  const lanterns = [], ropes = [];
  const colourOf = () => { const x = r(); return x < 0.52 ? 0 : x < 0.74 ? 1 : x < 0.86 ? 2 : x < 0.95 ? 3 : 4; };
  function rope(sA, sB, hA, hB, sag, count, sizeK, theme) {
    const sMid = (sA + sB) / 2;
    ropes.push([sA, sB, hA, hB, sag, tAt(sMid - 4), r()]);
    for (let i = 0; i < count; i++) {
      const u = (i + 1) / (count + 1) + (r() - 0.5) * 0.3 / (count + 1);
      const s = lerp(sA, sB, u), lat = -15 + 30 * u;
      const size = (0.82 + r() * 0.5) * sizeK;
      const cord = 0.25 + r() * 0.75;
      const vert = lerp(hA, hB, u) - sag * 4 * u * (1 - u) - cord - 0.58 * size;
      const col = r() < 0.7 ? theme : colourOf();
      const tb = tAt(s - 4) + Math.abs(lat) * 0.006;
      lanterns.push({ sa: [s, lat, vert, tb], rnd: [r(), r(), r(), r()], look: [size, col, cord / size, 0] });
    }
  }
  LANTERN_STRINGS.forEach((s, k) => {
    const theme = [0, 0, 1, 0, 3, 0, 2, 0, 1, 4][k % 10];
    // main swag just over flight height
    rope(s, s, 6 + r() * 2.5, 6 + r() * 2.5, 3.4 + r() * 1.6, 11, 1.0, theme);
    // diagonal festoon to the next position
    const flip = k % 2 ? 1 : -1;
    rope(s + 13 - 8 * flip, s + 13 + 8 * flip, 8.5 + r() * 2, 8.5 + r() * 2, 2.6 + r() * 1.5, 9, 0.85, colourOf());
    // low string the dragon's belly ploughs through
    rope(s + 5, s + 5, 0.6 + r(), 0.6 + r(), 2.2 + r(), 7, 0.9, theme);
  });
  return { lanterns, ropes };
}

function ropeMesh(ropes, shared) {
  const SEG = 40;
  const pos = [], idx = [];
  for (let i = 0; i <= SEG; i++) pos.push(i / SEG, -1, 0, i / SEG, 1, 0);
  for (let i = 0; i < SEG; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const base = new THREE.BufferGeometry();
  base.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  base.setIndex(idx);
  const ends = new Float32Array(ropes.length * 4), shape = new Float32Array(ropes.length * 3);
  ropes.forEach((q, i) => { ends.set(q.slice(0, 4), i * 4); shape.set(q.slice(4), i * 3); });
  const mat = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    side: THREE.DoubleSide,
    vertexShader: `
${PATH_GLSL}
attribute vec4 aEnds; attribute vec3 aShape;
varying vec3 vWorld;
vec3 ropeAt(float u) {
  float tau = uTime - aShape.y;
  float s = mix(aEnds.x, aEnds.y, u);
  vec3 P, T, R, U; pathFrame(s, P, T, R, U);
  vec3 rest = P + R * (-15.0 + 30.0 * u) + U * (mix(aEnds.z, aEnds.w, u) - aShape.x * 4.0 * u * (1.0 - u));
  if (tau <= 0.0) return rest;
  bool left = u < 0.5;
  float w = left ? u * 2.0 : (1.0 - u) * 2.0;               // 0 at the wall, 1 at the break
  float side = left ? -1.0 : 1.0;
  vec3 Pa, Ta, Ra, Ua; pathFrame(left ? aEnds.x : aEnds.y, Pa, Ta, Ra, Ua);
  vec3 anchor = Pa + Ra * (15.0 * side) + Ua * (left ? aEnds.z : aEnds.w);
  vec3 hang = anchor - Ua * w * 13.0;
  float fall = 1.0 - exp(-tau * 1.5);
  vec3 p = mix(rest, hang, fall * w);
  p += T * w * w * 34.0 * tau * exp(-tau * 1.9);
  p += R * side * w * 7.0 * (1.0 - exp(-tau * 9.0)) * exp(-tau * 0.9);
  p += (U * sin(w * 17.0 - tau * 15.0 + aShape.z * 6.0) + R * cos(w * 13.0 - tau * 12.0)) * 0.9 * w * (1.0 - exp(-tau * 12.0)) * exp(-tau * 2.0);
  return p;
}
void main() {
  float u = position.x;
  vec3 a = ropeAt(u), b = ropeAt(u < 0.5 ? min(u + 0.012, 0.4999) : min(u + 0.012, 1.012));
  vec3 dir = b - a;
  if (dot(dir, dir) < 1e-6) dir = a - ropeAt(max(u - 0.012, 0.0));
  float dist = length(a - cameraPosition);
  vec3 side = normalize(cross(dir, a - cameraPosition) + 1e-5);
  float width = max(0.035, dist * 0.00042) * (1.0 - smoothstep(130.0, 320.0, dist)) * veil(a);
  vec3 w = a + side * position.y * width;
  vWorld = w;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: `
${COMMON_GLSL}
varying vec3 vWorld;
void main() {
  vec3 col = vec3(0.20, 0.045, 0.02) * (uSunColor * 0.2 + 0.4);
  col += dragonLight(vWorld, vec3(0.0, 1.0, 0.0), vec3(0.3, 0.1, 0.05));
  gl_FragColor = vec4(applyAtmosphere(col, vWorld), 1.0);
}`,
  });
  return new THREE.Mesh(instanced(base, { aEnds: [ends, 4], aShape: [shape, 3] }, ropes.length), mat);
}

// ------------------------------------------------------------------------------------------ cherry petals
/** A cupped, notched sakura petal, 1 unit long. */
function petalGeometry() {
  const out = [[0, -0.5], [0.17, -0.38], [0.33, -0.12], [0.39, 0.16], [0.32, 0.40], [0.15, 0.50], [0.0, 0.37],
    [-0.15, 0.50], [-0.32, 0.40], [-0.39, 0.16], [-0.33, -0.12], [-0.17, -0.38]];
  const pos = [0, 0.02, 0], idx = [];
  const cup = (x, y) => 0.75 * x * x + 0.16 * y * y;
  pos[2] = cup(0, 0.02);
  for (const [x, y] of out) pos.push(x, y, cup(x, y));
  for (let i = 0; i < out.length; i++) idx.push(0, 1 + i, 1 + ((i + 1) % out.length));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const PETAL_FRAG = `
${COMMON_GLSL}
varying vec3 vWorld, vN, vP; varying float vRnd;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  float tip = clamp(vP.y + 0.5, 0.0, 1.0);
  vec3 base = mix(vec3(0.62, 0.045, 0.17), mix(vec3(0.93, 0.27, 0.44), vec3(1.0, 0.58, 0.66), vRnd), smoothstep(0.05, 0.7, tip));
  base *= 0.93 + 0.07 * smoothstep(0.02, 0.07, abs(vP.x));                      // midrib
  float nd = max(dot(N, uSunDir), 0.0);
  float back = pow(max(dot(-V, uSunDir), 0.0), 4.0);
  vec3 amb = mix(vec3(0.34, 0.22, 0.22), vec3(0.42, 0.44, 0.66), N.y * 0.5 + 0.5);
  vec3 col = base * (uSunColor * (0.06 + 0.22 * nd) + amb * 0.9) + base * vec3(1.5, 0.6, 0.5) * back * 1.0;
  col += dragonLight(vWorld, N, base) * 0.8;
  gl_FragColor = vec4(applyAtmosphere(col, vWorld), 1.0);
}`;

function burstPetals(tAt, shared) {
  const r = rng(977);
  const from = STREET.s0 - 40, to = STREET.s1 + 70, N = Math.round((to - from) * 30);
  const sa = new Float32Array(N * 4), rnd = new Float32Array(N * 4), kind = new Float32Array(N);
  // cherry canopies along both facades
  const clumps = [];
  for (let s = from; s < to; s += 17) for (const side of [-1, 1]) clumps.push([s + r() * 8, side * (9.5 + r() * 3.5), 6 + r() * 7]);
  for (let i = 0; i < N; i++) {
    const pick = r();
    let s, lat, vert, k;
    if (pick < 0.28) {                 // carpet on the paving
      s = from + r() * (to - from);
      lat = (r() - 0.5) * 27;
      vert = STREET.ground + 0.12 - pathAt(s).p[1];
      k = 0;
    } else if (pick < 0.68) {          // blossom canopies
      const c = clumps[Math.floor(r() * clumps.length)];
      const a = r() * 6.283, e = Math.acos(2 * r() - 1), rr = 3.2 * Math.cbrt(r());
      s = c[0] + rr * Math.cos(a) * Math.sin(e);
      lat = c[1] + rr * Math.sin(a) * Math.sin(e);
      vert = STREET.ground + c[2] + rr * 0.7 * Math.cos(e) - pathAt(s).p[1];
      k = 1;
    } else {                           // already adrift
      s = from + r() * (to - from);
      lat = (r() - 0.5) * 24;
      vert = -8 + r() * 18;
      k = 2;
    }
    const r0 = Math.hypot(lat, vert);
    sa.set([s, lat, vert, tAt(s - 2) + r0 * 0.007 + r() * 0.03], i * 4);
    rnd.set([r(), r(), r(), r()], i * 4);
    kind[i] = k;
  }
  const mat = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    side: THREE.DoubleSide,
    vertexShader: `
${PATH_GLSL}
attribute vec4 aSA, aRnd; attribute float aKind;
varying vec3 vWorld, vN, vP; varying float vRnd;
void main() {
  float s0 = aSA.x, lat = aSA.y, vert = aSA.z, tau = uTime - aSA.w;
  vec3 P, T, R, U; pathFrame(s0, P, T, R, U);
  vec3 c; mat3 rot; vec3 vel = vec3(0.0);
  vec3 axis = normalize(aRnd.xyz * 2.0 - 1.0 + 0.001);
  float airy = aKind < 0.5 ? 0.0 : (aKind < 1.5 ? 0.35 : 1.0);
  vec3 drift = vec3(sin(uTime * 0.9 + aRnd.x * 30.0), sin(uTime * 1.3 + aRnd.y * 30.0) * 0.45, cos(uTime * 0.8 + aRnd.z * 30.0)) * 0.55 * airy;
  if (tau <= 0.0) {
    c = P + R * lat + U * vert + drift;
    rot = aKind < 0.5 ? rotAxis(vec3(1.0, 0.0, 0.0), -1.5708) * rotAxis(vec3(0.0, 0.0, 1.0), aRnd.x * 6.283)
                      : rotAxis(axis, aRnd.w * 6.283 + uTime * (0.8 + aRnd.x * 1.6) * airy);
  } else {
    float Td = mix(0.45, 1.75, aRnd.z), Vd = mix(48.0, 112.0, aRnd.y);
    float drag = Vd * Td * (1.0 - exp(-tau / Td));
    float r0 = length(vec2(lat, vert)), a0 = atan(vert, lat);
    float ex = 1.0 - exp(-tau / (0.05 + 0.011 * r0));
    float rT = mix(3.8, 15.5, pow(aRnd.w, 1.3));
    float r = mix(r0, rT, ex) + (sin(tau * 7.0 + aRnd.x * 40.0) - sin(aRnd.x * 40.0)) * 1.0 * ex + 2.2 * tau * aRnd.x;
    float om = mix(4.0, 12.0, fract(aRnd.y * 5.77)) / (1.0 + rT * 0.05);
    float ang = a0 + om * 0.75 * (1.0 - exp(-tau / 0.75)) + 0.7 * tau;
    pathFrame(s0 + drag, P, T, R, U);
    vel = T * Vd * exp(-tau / Td) + (-R * sin(ang) + U * cos(ang)) * r * om * 0.5 * exp(-tau / 0.75);
    c = P + R * softWall(cos(ang) * r) + U * (sin(ang) * r) + drift * min(tau, 1.0);
    float settle = max(tau - 1.6, 0.0);
    c.y -= 0.9 * settle * settle / (1.0 + 0.5 * settle);
    c.y = max(c.y, ${(STREET.ground + 0.15).toFixed(2)});
    float spin = (6.0 + aRnd.w * 16.0) * 0.9 * (1.0 - exp(-tau / 0.9)) + tau * 2.0;
    rot = rotAxis(axis, aRnd.w * 6.283 + spin);
  }
  float size = 0.23 + aRnd.x * aRnd.x * 0.27;
  if (tau > 0.0) c = clearSight(c, 4.2);
  c = pushFromLens(c, 1.9);
  size *= mix(0.3, 1.0, smoothstep(2.0, 11.0, length(c - uCamPos)));   // near the lens: flecks, never fat hearts
  float seen = veil(c);
  vec3 w = c + smear(rot * (position * size * seen), vel * seen);
  vWorld = w; vN = rot * normal; vP = position; vRnd = aRnd.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: PETAL_FRAG,
  });
  return new THREE.Mesh(instanced(petalGeometry(), { aSA: [sa, 4], aRnd: [rnd, 4], aKind: [kind, 1] }, N), mat);
}

/** Petals drifting in a box that travels with the camera (wrapped world-space positions). */
function ambientPetals(shared) {
  const r = rng(5531), N = 2600;
  const seed = new Float32Array(N * 3), rnd = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { seed.set([r(), r(), r()], i * 3); rnd.set([r(), r(), r(), r()], i * 4); }
  const uAmb = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms: commonUniforms({ ...shared, uAmb }),
    side: THREE.DoubleSide,
    vertexShader: `
${PATH_GLSL}
uniform float uAmb;
attribute vec3 aSeed; attribute vec4 aRnd;
varying vec3 vWorld, vN, vP; varying float vRnd;
void main() {
  vec3 box = vec3(70.0, 34.0, 70.0);
  vec3 p = aSeed * box + vec3(1.6, -0.9, 0.8) * uTime
         + vec3(sin(uTime * 1.1 + aRnd.x * 30.0), sin(uTime * 1.5 + aRnd.y * 30.0) * 0.5, cos(uTime * 0.9 + aRnd.z * 30.0));
  vec3 c = uCamPos + mod(p - uCamPos + box * 0.5, box) - box * 0.5;
  vec3 d = abs(c - uCamPos) / (box * 0.5);
  float edge = 1.0 - smoothstep(0.78, 1.0, max(d.x, max(d.y, d.z)));
  float size = (0.2 + aRnd.x * 0.18) * edge * step(aRnd.w, uAmb);
  c = pushFromLens(clearSight(c, 3.5), 2.6);
  size *= veil(c) * mix(0.35, 1.0, smoothstep(2.5, 11.0, length(c - uCamPos)));
  mat3 rot = rotAxis(normalize(aRnd.xyz * 2.0 - 1.0 + 0.001), aRnd.w * 6.283 + uTime * (1.0 + aRnd.x * 2.5));
  vec3 w = c + smear(rot * (position * size), vec3(1.6, -0.9, 0.8));
  if (c.y < 1.5) w = vec3(0.0, -9999.0, 0.0);
  vWorld = w; vN = rot * normal; vP = position; vRnd = aRnd.y;
  gl_Position = size > 0.001 ? projectionMatrix * viewMatrix * vec4(w, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`,
    fragmentShader: PETAL_FRAG,
  });
  const m = new THREE.Mesh(instanced(petalGeometry(), { aSeed: [seed, 3], aRnd: [rnd, 4] }, N), mat);
  return { mesh: m, uAmb };
}

// ------------------------------------------------------------------------------------------ sky lanterns
function skyLanternGeometry() {
  const prof = [[0.50, 0.0], [0.68, 0.34], [0.77, 0.86], [0.64, 1.19], [0.34, 1.35], [0.001, 1.39]]
    .map(([x, y]) => new THREE.Vector2(x, y));
  const shell = new THREE.LatheGeometry(prof, 8);
  const flame = new THREE.CircleGeometry(0.2, 6).rotateX(Math.PI / 2).translate(0, 0.06, 0);
  const rim = new THREE.CylinderGeometry(0.52, 0.50, 0.07, 8, 1, true).translate(0, 0.02, 0);
  return mergeGeometries([part(shell, 0), part(flame, 1), part(rim, 2)]);
}

function cameraTrack() {
  const out = [];
  for (let t = 0; t <= DURATION + 0.01; t += 0.2) out.push([t, stateAt(t).camPos]);
  return out;
}

/** Thousands of paper sky lanterns: over the upper city, the basin and harbour, and above all the reveal. */
function skyLanterns(shared) {
  const r = rng(8086);
  const cam = cameraTrack();
  const base = [], mot = [];
  const T0 = 30;
  function add(x, y, z, vy, size, tMin = -1) {
    const wx = 0.8 + r() * 1.4, wz = -0.4 + r() * 1.0, ph = r() * 6.283;
    // refuse any lantern that would ever collide with the lens or the dragon's corridor
    for (const [t, c] of cam) {
      if (t < tMin) continue;
      const dx = x + wx * (t - T0) - c[0], dy = y + vy * (t - T0) - c[1], dz = z + wz * (t - T0) - c[2];
      if (dx * dx + dy * dy + dz * dz < 17 * 17) return false;
    }
    if (pathDistance(x, y, z, 40) < 30) return false;
    base.push(x, y, z, size);
    mot.push(vy, wx, wz, ph);
    return true;
  }
  // harbour: loose constellations and rising columns (they double in the water)
  for (let k = 0; k < 46; k++) {
    const cx = -1500 + r() * 3000, cz = -1450 + r() * 2050, n = 14 + Math.floor(r() * 30);
    const vy = 1.6 + r() * 2.2, y0 = 8 + r() * 130;
    for (let i = 0; i < n; i++) add(cx + (r() - 0.5) * 90, y0 + r() * r() * 300, cz + (r() - 0.5) * 90, vy + r() * 0.8, 1.6 + r() * 0.9);
  }
  for (let i = 0; i < 900; i++) {           // scattered, many low over the water either side of the flight
    const z = -1350 + r() * 1900;
    add((r() < 0.5 ? -1 : 1) * (40 + r() * r() * 900), 7 + r() * r() * 190, z, 0.5 + r() * 1.8, 1.5 + r() * 0.8);
  }
  // lower city and the lantern district: drifting above the rooftops
  for (let i = 0; i < 1100; i++) {
    const z = 680 + r() * 2300, x = (r() - 0.5) * 2400;
    add(x, 85 + r() * r() * 480, z, 1.2 + r() * 2.6, 1.5 + r() * 0.9);
  }
  // upper city on the near plateau (opening shot)
  for (let i = 0; i < 600; i++) add((r() - 0.5) * 2600, 1625 + r() * r() * 520, 3340 + r() * 2200, 1.5 + r() * 3, 2.0 + r() * 1.2);
  // the reveal: great released flocks rising from the endless city
  for (let k = 0; k < 135; k++) {
    let cx = -5200 + r() * 10800, cz = -1900 - Math.pow(r(), 1.5) * 9000;
    const g = gorgeAt(cz);
    if (Math.abs(cx - g.cx) < g.half) cx += (cx < g.cx ? -1 : 1) * g.half;
    const n = 22 + Math.floor(r() * 46), lean = (r() - 0.5) * 220, tall = 250 + r() * 1100, y0 = 1625 + r() * 260;
    const vy = 7 + r() * 9;
    for (let i = 0; i < n; i++) {
      const h = Math.pow(r(), 1.35);
      add(cx + h * lean + (r() - 0.5) * (50 + h * 260), y0 + h * tall, cz + (r() - 0.5) * (50 + h * 260), vy + r() * 3, 3.0 + r() * 2.2, 38);
    }
  }
  for (let i = 0; i < 1500; i++) {
    const z = -1800 - r() * r() * 8000;
    add(-3600 + r() * 7600, 1650 + r() * r() * 1700, z, 4 + r() * 8, 2.6 + r() * 2.0, 38);
  }
  // a few close to the final camera for scale and parallax
  const hero = [];
  for (const t of [45.0, 46.2, 47.4, 48.6, 49.8, 51.0, 52.2, 53.4]) hero.push(stateAt(t));
  hero.forEach((st, k) => {
    const f = [0, 1, 2].map(i => st.camTarget[i] - st.camPos[i]);
    const l = Math.hypot(...f); f.forEach((v, i) => { f[i] = v / l; });
    const side = [-f[2], 0, f[0]];
    let made = 0;
    for (let tries = 0; tries < 120 && made < 24; tries++) {
      const d = 70 + r() * 420, a = (r() - 0.5) * 1.8 * d, b = -d * 0.62 + r() * d * 0.9, vy = 3 + r() * 6;
      const t = 45 + k * 1.2;
      const x = st.camPos[0] + f[0] * d + side[0] * a, y = st.camPos[1] + f[1] * d + b, z = st.camPos[2] + f[2] * d + side[2] * a;
      const wzGuess = 0.1;
      if (add(x - 1.5 * (t - T0), y - vy * (t - T0), z - wzGuess * (t - T0), vy, 2.2 + r() * 1.2, 38)) made++;
    }
  });
  const count = base.length / 4;
  const attrs = { aBase: [new Float32Array(base), 4], aMot: [new Float32Array(mot), 4] };

  const MOTION = /* glsl */`
  uniform float uTime; uniform vec3 uCamPos;
  attribute vec4 aBase, aMot;
  vec3 skyCentre() {
    float dt = uTime - ${T0.toFixed(1)};
    return aBase.xyz + vec3(aMot.y * dt + sin(uTime * 0.5 + aMot.w) * 0.8, aMot.x * dt + sin(uTime * 0.8 + aMot.w * 2.0) * 0.35,
                            aMot.z * dt + cos(uTime * 0.43 + aMot.w) * 0.8);
  }`;
  const body = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    side: THREE.DoubleSide,
    vertexShader: `
${MOTION}
attribute float aPart;
varying vec3 vWorld, vLocal, vN; varying vec3 vInfo;
void main() {
  vec3 c = skyCentre();
  float dist = length(c - uCamPos);
  float size = max(aBase.w, dist * 0.00115) * smoothstep(7.0, 24.0, dist);   // never a blob across the lens
  vec3 p = position; p.y -= 0.7;
  float tilt = sin(uTime * 0.9 + aMot.w) * 0.10;
  p.xy = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt)) * p.xy;
  vec3 w = c + p * size;
  vWorld = w; vLocal = position; vN = normal;
  vInfo = vec3(aPart, aMot.w, aBase.w / size);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: `
${COMMON_GLSL}
uniform float uTime;
varying vec3 vWorld, vLocal, vN; varying vec3 vInfo;
void main() {
  vec3 V = normalize(cameraPosition - vWorld);
  float h = vLocal.y / 1.39;
  float flick = 1.0 + 0.09 * sin(uTime * 9.0 + vInfo.y * 11.0) + 0.06 * sin(uTime * 17.0 + vInfo.y * 29.0);
  float warm = fract(vInfo.y * 3.17);
  vec3 col = mix(vec3(6.2, 2.45, 0.40), vec3(2.0, 0.42, 0.045), smoothstep(0.02, 0.85, h));
  col *= mix(vec3(1.0), vec3(1.0, 0.72, 0.8), step(0.72, warm));
  float facing = abs(dot(normalize(vN), V));
  col *= 0.55 + 0.45 * facing;
  float ang = atan(vLocal.z, vLocal.x);
  col *= 1.0 - 0.28 * smoothstep(0.10, 0.0, abs(sin(ang * 3.0)));                    // bamboo ribs
  col *= 0.88 + 0.24 * noise3(vLocal * 5.0 + vInfo.y * 9.0);
  if (vInfo.x > 0.5 && vInfo.x < 1.5) col = vec3(13.0, 7.2, 2.2);
  else if (vInfo.x > 1.5) col = vec3(1.2, 0.5, 0.1);
  col *= flick * mix(1.0, vInfo.z, 0.30);
  vec3 hz = applyAtmosphere(col, vWorld);
  gl_FragColor = vec4(mix(hz, col, 0.28), 1.0);
}`,
  });
  const halo = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
${MOTION}
varying vec2 vC; varying float vI;
void main() {
  vec3 c = skyCentre();
  float dist = length(c - uCamPos);
  float size = max(aBase.w, dist * 0.00115);
  vec4 mv = viewMatrix * vec4(c, 1.0);
  mv.xy += position.xy * size * 2.6;
  mv.z += size;
  vC = position.xy;
  vI = smoothstep(8.0, 40.0, dist) * exp(-dist / 14000.0);
  gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: `
varying vec2 vC; varying float vI;
void main() {
  float d2 = dot(vC, vC);
  if (d2 > 1.0) discard;
  gl_FragColor = vec4(vec3(0.62, 0.24, 0.045) * vI * (exp(-d2 * 4.0) - exp(-4.0)), 1.0);
}`,
  });
  return {
    body: new THREE.Mesh(instanced(skyLanternGeometry(), attrs, count), body),
    halo: new THREE.Mesh(instanced(new THREE.PlaneGeometry(2, 2), attrs, count), halo),
    count,
  };
}

// ------------------------------------------------------------------------------------------ cranes
/** A red-crowned crane facing +Z, wingspan about 4.4 units. aWing marks the flapping vertices. */
function craneGeometry() {
  const pos = [], nor = [], col = [], wing = [], idx = [];
  const WHITE = [0.86, 0.84, 0.82], BLACK = [0.025, 0.022, 0.03], RED = [0.7, 0.02, 0.01], GREY = [0.10, 0.09, 0.08];
  function append(g, colourFn) {
    g.computeVertexNormals();
    const base = pos.length / 3, p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const v = [p.getX(i), p.getY(i), p.getZ(i)];
      pos.push(...v); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(...colourFn(v)); wing.push(0);
    }
    if (g.index) for (const k of g.index.array) idx.push(base + k);
    else for (let i = 0; i < p.count; i++) idx.push(base + i);
  }
  append(new THREE.SphereGeometry(1, 10, 8).scale(0.21, 0.19, 0.66), () => WHITE);
  const neck = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.03, 0.48), new THREE.Vector3(0, 0.2, 0.86), new THREE.Vector3(0, 0.29, 1.22), new THREE.Vector3(0, 0.34, 1.45)]);
  append(new THREE.TubeGeometry(neck, 10, 0.055, 6), v => v[2] > 0.82 ? BLACK : WHITE);
  append(new THREE.SphereGeometry(1, 8, 6).scale(0.075, 0.075, 0.13).translate(0, 0.35, 1.5), v => v[1] > 0.385 ? RED : BLACK);
  append(new THREE.ConeGeometry(0.032, 0.34, 5).rotateX(Math.PI / 2).translate(0, 0.34, 1.76), () => GREY);
  append(new THREE.ConeGeometry(0.19, 0.55, 7).rotateX(-Math.PI / 2).scale(1, 0.4, 1).translate(0, 0.02, -0.82), () => BLACK);
  for (const x of [-0.06, 0.06]) append(new THREE.CylinderGeometry(0.016, 0.012, 1.0, 4).rotateX(Math.PI / 2).translate(x, -0.09, -1.15), () => GREY);
  const SPAN = 14, CH = 3;
  for (const sgn of [-1, 1]) {
    const start = pos.length / 3;
    for (let i = 0; i <= SPAN; i++) {
      const u = i / SPAN, x = sgn * (0.14 + 2.06 * u);
      const le = 0.30 + 0.06 * Math.sin(u * Math.PI) - 0.42 * Math.pow(Math.max(u - 0.62, 0) / 0.38, 2);
      let te = -0.40 + 0.12 * u * u;
      if (u > 0.64) te -= (i % 2 ? 0.17 : 0.0) * (1 - (u - 0.64) * 1.4);          // finger feathers
      if (i === SPAN) te = le - 0.05;
      for (let j = 0; j <= CH; j++) {
        const v = j / CH;
        pos.push(x, 0.045 + 0.07 * Math.sin(v * Math.PI) * (1 - u * 0.7), lerp(le, te, v));
        nor.push(0, 1, 0);
        col.push(...(u > 0.72 || (v > 0.7 && u < 0.42) ? BLACK : WHITE));
        wing.push(sgn * (0.02 + u));
      }
    }
    for (let i = 0; i < SPAN; i++) for (let j = 0; j < CH; j++) {
      const a = start + i * (CH + 1) + j, b = a + CH + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  g.setIndex(idx);
  return g;
}

/** Each bird is { at(t, out) -> position, phase, freq, size }. Motion is closed-form. */
function craneFlocks() {
  const r = rng(1212), birds = [];
  const V = (a) => new THREE.Vector3(...a);
  let life = [0, 99];              // seconds during which the flock being built exists
  const bird = (at, size, glide = 0) => birds.push({ at, size, phase: r() * 6.283, freq: 7.2 + r() * 2.4, glide, from: life[0], to: life[1] });

  // 1. the dive: flocks that burst apart as the dragon tears past
  const dive = [[2.9, 52, -10, 16, 1.15], [4.3, -66, 12, 18, 1.25], [5.5, 64, 20, 20, 1.2], [6.9, -58, 18, 16, 1.15], [7.9, 70, 26, 18, 1.1], [9.4, -62, 28, 16, 1.0]];
  for (const [tp, ox, oy, n, size] of dive) {
    life = [tp - 6, tp + 4];
    const f = pathAt(sAt(tp));
    const centre = V(f.p).addScaledVector(V(f.r), ox).addScaledVector(V(f.u), oy);
    const away = V(f.r).multiplyScalar(Math.sign(ox)).addScaledVector(V(f.u), 0.55).normalize();
    const heading = new THREE.Vector3(r() - 0.5, 0.05, r() - 0.5).normalize().multiplyScalar(11);
    for (let i = 0; i < n; i++) {
      const o = new THREE.Vector3((r() - 0.5) * 48, (r() - 0.5) * 28, (r() - 0.5) * 48);
      const dir = away.clone().add(new THREE.Vector3((r() - 0.5) * 0.9, (r() - 0.3) * 0.7, (r() - 0.5) * 0.9)).normalize();
      const k = 28 + r() * 40;
      bird((t, out) => {
        const tau = t - (tp - 0.25);
        out.copy(centre).add(o).addScaledVector(heading, t - tp);
        if (tau > 0) out.addScaledVector(dir, k * (tau - (1 - Math.exp(-tau * 3)) / 3));
        return out;
      }, size * (0.7 + r() * 0.45));
    }
  }
  // 2. the harbour: birds on the water that take off ahead of the dragon and peel away
  const passTime = z => { let t = 24.6; while (t < 35 && stateAt(t).head.p[2] > z) t += 0.05; return t; };
  const flush = [[200, -36, 14], [40, 36, 12], [-190, 28, 16], [-420, -40, 12], [-610, -30, 14], [-860, 34, 16]];
  life = [20, 38];
  for (const [z, ox, n] of flush) {
    const tp = passTime(z), p = stateAt(tp).head.p, side = Math.sign(ox);
    for (let i = 0; i < n; i++) {
      const sx = p[0] + ox + (r() - 0.5) * 18, sz = z - 20 + (r() - 0.5) * 40, delay = r() * 0.45;
      const vx = side * (2 + r() * 8), vz = -8 - r() * 16, vy = 5 + r() * 9;
      bird((t, out) => {
        const tau = Math.max(t - (tp - 2.1) - delay, 0);
        const ramp = tau - (1 - Math.exp(-tau * 2.2)) / 2.2;
        return out.set(sx + vx * ramp, 1.4 + vy * (1 - Math.exp(-tau * 0.8)) * 1.6 + Math.sin(tau * 3 + delay * 9) * 0.5, sz + vz * ramp);
      }, 1.05 + r() * 0.45);
    }
  }
  // V formations: anchor + velocity, birds trail back on both arms
  function vee(anchor, vel, t0, n, spacing, size, wob) {
    const fwd = vel.clone().normalize(), side = new THREE.Vector3(0, 1, 0).cross(fwd).normalize();
    for (let i = 0; i < n; i++) {
      const rank = Math.ceil(i / 2), arm = i % 2 ? 1 : -1;
      const o = fwd.clone().multiplyScalar(-rank * spacing).addScaledVector(side, arm * rank * spacing * 0.8);
      o.add(new THREE.Vector3((r() - 0.5) * wob, (r() - 0.5) * wob * 0.5 + rank * 0.5, (r() - 0.5) * wob));
      const ph = r() * 6.283;
      bird((t, out) => out.copy(anchor).add(o).addScaledVector(vel, t - t0).add(new THREE.Vector3(0, Math.sin(t * 1.4 + ph) * 0.8, 0)), size, 1);
    }
  }
  vee(new THREE.Vector3(-40, 34, -300), new THREE.Vector3(13, 0.5, -5), 28.5, 15, 6.5, 2.4, 2);
  vee(new THREE.Vector3(55, 50, -640), new THREE.Vector3(-14, 0, -8), 30.5, 13, 7.5, 2.6, 2);
  vee(new THREE.Vector3(-80, 78, -920), new THREE.Vector3(9, 0.5, 6), 31.5, 17, 8, 2.8, 2);
  // 3. the reveal: skeins gliding with the dragon, below and beside the lens
  const reveal = [
    { t: 46.0, d: 85, a: -52, b: -26, n: 11, size: 2.8 }, { t: 49.0, d: 130, a: 70, b: -40, n: 13, size: 3.4 },
    { t: 50.5, d: 260, a: -150, b: -105, n: 17, size: 4.2 }, { t: 52.0, d: 105, a: -48, b: -34, n: 9, size: 3.0 },
    { t: 51.0, d: 420, a: 190, b: -170, n: 21, size: 5.0 },
  ];
  life = [42.3, 99];               // appear while the lens is buried in cloud
  for (const q of reveal) {
    const st = stateAt(q.t);
    const f = V(st.camTarget).sub(V(st.camPos)).normalize();
    const right = f.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
    const up = right.clone().cross(f).normalize();
    const anchor = V(st.camPos).addScaledVector(f, q.d).addScaledVector(right, q.a).addScaledVector(up, q.b);
    const hv = V(stateAt(q.t + 0.1).camPos).sub(V(stateAt(q.t - 0.1).camPos)).multiplyScalar(5 * 0.84);
    hv.y *= 0.3;
    hv.addScaledVector(right, -Math.sign(q.a) * 9);
    vee(anchor, hv, q.t, q.n, 7.5, q.size * 0.75, 2.5);
  }
  return birds;
}

function craneSystem(shared) {
  const birds = craneFlocks(), n = birds.length;
  const iPos = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
  const iQuat = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
  const iFlap = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
  const base = craneGeometry();
  const g = new THREE.InstancedBufferGeometry();
  g.setIndex(base.index);
  for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
  g.setAttribute('iPos', iPos); g.setAttribute('iQuat', iQuat); g.setAttribute('iFlap', iFlap);
  g.instanceCount = n;
  const mat = new THREE.ShaderMaterial({
    uniforms: commonUniforms(shared),
    side: THREE.DoubleSide,
    vertexShader: `
attribute vec3 aCol; attribute float aWing;
attribute vec4 iPos, iQuat; attribute vec2 iFlap;
varying vec3 vWorld, vN, vCol; varying float vWing;
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec2 rot2(vec2 v, float a) { return vec2(v.x * cos(a) - v.y * sin(a), v.x * sin(a) + v.y * cos(a)); }
void main() {
  vec3 p = position, nn = normal;
  if (aWing != 0.0) {
    float sg = sign(aWing);
    float a1 = (0.10 + iFlap.y * 0.72 * sin(iFlap.x)) * sg;
    float a2 = (iFlap.y * 0.62 * sin(iFlap.x - 1.15) - 0.06) * sg;
    vec2 mid = vec2(1.1 * sg, 0.045), root = vec2(0.14 * sg, 0.045);
    if (abs(p.x) > 1.1) { p.xy = mid + rot2(p.xy - mid, a2); nn.xy = rot2(nn.xy, a2); }
    p.xy = root + rot2(p.xy - root, a1); nn.xy = rot2(nn.xy, a1);
  } else {
    p.y -= iFlap.y * 0.07 * sin(iFlap.x);
  }
  vec3 w = iPos.xyz + qrot(iQuat, p * iPos.w);
  vWorld = w; vN = qrot(iQuat, nn); vCol = aCol; vWing = abs(aWing);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`,
    fragmentShader: `
${COMMON_GLSL}
varying vec3 vWorld, vN, vCol; varying float vWing;
void main() {
  vec3 N = normalize(vN), V = normalize(cameraPosition - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  float nd = max(dot(N, uSunDir), 0.0);
  float back = pow(max(dot(-V, uSunDir), 0.0), 3.0) * step(0.01, vWing);          // sun through the feathers
  vec3 amb = mix(vec3(0.40, 0.25, 0.22), vec3(0.48, 0.52, 0.80), N.y * 0.5 + 0.5);
  float feather = 0.9 + 0.1 * smoothstep(0.1, 0.4, abs(fract(vWing * 17.0) - 0.5));
  vec3 col = vCol * feather * (uSunColor * (0.07 + 0.45 * nd) + amb) + vCol * uSunColor * back * 0.55;
  col += vCol * pow(1.0 - abs(dot(N, V)), 3.0) * uSunColor * 0.18;
  col += dragonLight(vWorld, N, vCol);
  gl_FragColor = vec4(applyAtmosphere(col, vWorld), 1.0);
}`,
  });
  const m = new THREE.Mesh(g, mat);
  const p = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  const f = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), basis = new THREE.Matrix4(), q = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);
  function update(t) {
    for (let i = 0; i < n; i++) {
      const bd = birds[i];
      bd.at(t, p); bd.at(t + 0.06, a); bd.at(t - 0.06, b);
      f.subVectors(a, b);
      if (f.lengthSq() < 1e-4) f.set(0.3, 0, -1);
      f.normalize();
      f.y = clamp(f.y, -0.6, 0.6); f.normalize();
      right.crossVectors(UP, f).normalize();
      up.crossVectors(f, right);
      basis.makeBasis(right, up, f);
      q.setFromRotationMatrix(basis);
      iPos.array.set([p.x, p.y, p.z, t >= bd.from && t <= bd.to ? bd.size : 0], i * 4);
      iQuat.array.set([q.x, q.y, q.z, q.w], i * 4);
      // gliding skeins beat in bursts and sail in between
      const amp = bd.glide ? 0.22 + 0.78 * smooth(-0.25, 0.5, Math.sin(t * 1.9 + bd.phase * 1.7)) : 1.0;
      iFlap.array[i * 2] = t * (bd.glide ? bd.freq * 0.72 : bd.freq) + bd.phase;
      iFlap.array[i * 2 + 1] = amp;
    }
    iPos.needsUpdate = iQuat.needsUpdate = iFlap.needsUpdate = true;
  }
  return { mesh: m, update, count: n };
}

// ------------------------------------------------------------------------------------------ motes and embers
function motes(shared) {
  const r = rng(31337), N = 2200;
  const seed = new Float32Array(N * 3), rnd = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) { seed.set([r(), r(), r()], i * 3); rnd.set([r(), r(), r(), r()], i * 4); }
  const own = { uVel: { value: new THREE.Vector3(0, 0, -100) }, uAmount: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms: commonUniforms({ ...shared, ...own }),
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `
uniform float uTime, uAmount; uniform vec3 uCamPos, uVel;
${VEIL_GLSL}
attribute vec3 aSeed; attribute vec4 aRnd;
varying vec2 vC; varying vec3 vCol;
void main() {
  vec3 box = vec3(64.0, 40.0, 64.0);
  vec3 p = aSeed * box + vec3(0.7, 0.9 * aRnd.z - 0.2, -0.4) * uTime
         + vec3(sin(uTime * 2.0 + aRnd.x * 30.0), cos(uTime * 2.4 + aRnd.y * 30.0), sin(uTime * 1.7 + aRnd.z * 30.0)) * 0.35;
  vec3 c = uCamPos + mod(p - uCamPos + box * 0.5, box) - box * 0.5;
  float speed = length(uVel);
  vec3 axis = uVel / max(speed, 0.001);
  float dist = length(c - uCamPos);
  float wid = 0.016 + 0.03 * aRnd.x * aRnd.x;
  float len = max(wid, speed * 0.0044 * (0.5 + aRnd.y));
  vec3 view = normalize(c - cameraPosition);
  vec3 side = normalize(cross(axis, view) + 1e-4);
  vec3 w = c + axis * position.x * len + side * position.y * wid;
  vC = position.xy;
  float fade = smoothstep(2.5, 7.0, dist) * (1.0 - smoothstep(18.0, 31.0, dist)) * step(aRnd.w, uAmount);
  float tw = 0.65 + 0.35 * sin(uTime * 13.0 + aRnd.w * 90.0);
  vec3 tint = aRnd.z < 0.72 ? vec3(3.4, 1.9, 0.55) : (aRnd.z < 0.9 ? vec3(3.8, 0.9, 0.2) : vec3(0.5, 2.6, 3.0));
  vCol = tint * 0.7 * fade * tw * clamp(wid * 5.0 / len + 0.3, 0.0, 1.0) * veil(c);
  gl_Position = fade > 0.0 ? projectionMatrix * viewMatrix * vec4(w, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`,
    fragmentShader: `
varying vec2 vC; varying vec3 vCol;
void main() {
  float a = max(1.0 - vC.x * vC.x, 0.0) * max(1.0 - vC.y * vC.y, 0.0);
  gl_FragColor = vec4(vCol * a * a, 1.0);
}`,
  });
  const m = new THREE.Mesh(instanced(new THREE.PlaneGeometry(2, 2), { aSeed: [seed, 3], aRnd: [rnd, 4] }, N), mat);
  return { mesh: m, own };
}

/** Rim light for the crane shot: a soft warm bloom just beyond head and neck, so their outline lifts off the dark street. */
function rimGlow(shared) {
  const m = new THREE.Mesh(instanced(new THREE.PlaneGeometry(2, 2), { aSpot: [new Float32Array([0, 9.5, 1.0, 1, 7.5, 0.55, 2, 7.0, 0.3]), 3] }, 3),
    new THREE.ShaderMaterial({
      uniforms: commonUniforms(shared), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
uniform vec3 uCamPos, uBody[5]; uniform float uVeil;
attribute vec3 aSpot;     // body point, radius, strength
varying vec2 vC; varying float vA;
void main() {
  vec3 c = uBody[int(aSpot.x)];
  c += normalize(c - uCamPos) * 5.0;
  vec4 mv = viewMatrix * vec4(c, 1.0);
  mv.xy += position.xy * aSpot.y;
  vC = position.xy; vA = aSpot.z * uVeil;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: `
varying vec2 vC; varying float vA;
void main() {
  float d2 = dot(vC, vC);
  if (d2 > 1.0) discard;
  gl_FragColor = vec4(vec3(1.0, 0.56, 0.22) * 0.20 * vA * (exp(-d2 * 3.2) - exp(-3.2)), 1.0);
}`,
    }));
  m.frustumCulled = false;
  return m;
}

const track = (keys, t) => {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) if (t <= keys[i][0]) return lerp(keys[i - 1][1], keys[i][1], smooth(keys[i - 1][0], keys[i][0], t));
  return keys[keys.length - 1][1];
};

export async function create(ctx) {
  const group = new THREE.Group();
  group.name = 'particles';
  ctx.scene.add(group);

  const shared = {
    uPath: { value: makePathTexture() },
    uPathInfo: { value: new THREE.Vector3(PS0, PSTEP, PN) },
    uCamPos: { value: new THREE.Vector3() },
    uSight: { value: new THREE.Vector3() },
    uCamVel: { value: new THREE.Vector3() },
    uBody: { value: Array.from({ length: 5 }, () => new THREE.Vector3()) },
    uVeil: { value: 0 },
  };
  const tAt = makeTimeTable();

  // lanterns and their ropes
  const { lanterns, ropes } = buildStrings(tAt);
  const flat = key => { const a = new Float32Array(lanterns.length * 4); lanterns.forEach((l, i) => a.set(l[key], i * 4)); return [a, 4]; };
  const attrs = { aSA: flat('sa'), aRnd: flat('rnd'), aLook: flat('look') };
  const mats = lanternMaterials(shared);
  const near = new THREE.Group(); group.add(near);          // the street set: only drawn when it can be seen
  mesh(instanced(lanternGeometry(), attrs, lanterns.length), mats.body, near);
  mesh(instanced(new THREE.PlaneGeometry(2, 2), attrs, lanterns.length), mats.halo, near);
  const rm = ropeMesh(ropes, shared); rm.frustumCulled = false; near.add(rm);

  const burst = burstPetals(tAt, shared); burst.frustumCulled = false; near.add(burst);
  const amb = ambientPetals(shared); amb.mesh.frustumCulled = false; group.add(amb.mesh);

  const sky = skyLanterns(shared);
  sky.body.frustumCulled = sky.halo.frustumCulled = false;
  group.add(sky.body, sky.halo);

  const cranes = craneSystem(shared); cranes.mesh.frustumCulled = false; group.add(cranes.mesh);
  const dust = motes(shared); dust.mesh.frustumCulled = false; group.add(dust.mesh);
  const rim = rimGlow(shared); group.add(rim);

  return {
    update(frame) {
      const t = frame.t;
      shared.uCamPos.value.set(...frame.camPos);
      shared.uSight.value.set(...frame.head.p.map((v, i) => v + frame.head.t[i] * 5));
      if (frame.camVel) shared.uCamVel.value.set(...frame.camVel); else shared.uCamVel.value.set(...frame.head.t).multiplyScalar(frame.speed);
      // world 18.4 to 20.2 is on screen only in the director's crane shot
      shared.uVeil.value = frame.filmT === undefined ? 0 : track([[18.2, 0], [18.38, 1], [20.22, 1], [20.38, 0]], t);   // not in the one-take version
      if (shared.uVeil.value > 0) [-7, 8, 22, 38, 58].forEach((d, i) => shared.uBody.value[i].set(...(d < 0
        ? frame.head.p.map((v, k) => v - frame.head.t[k] * d) : spineAt(t, d).p)));
      rim.visible = shared.uVeil.value > 0;
      near.visible = t > 5.0 && t < 29;
      burst.visible = t > 10.0 && t < 28;
      amb.uAmb.value = track([[0, 0.0], [8, 0.05], [12.5, 0.22], [14, 1.0], [22.2, 0.9], [23.4, 0.04], [28, 0.07], [36, 0.04], [43, 0.0], [46, 0.1], [54, 0.1]], t);
      amb.mesh.visible = amb.uAmb.value > 0.001;
      dust.own.uAmount.value = track([[0, 0.12], [3, 0.4], [9, 0.55], [13.5, 0.8], [23, 0.8], [26, 0.4], [34.5, 0.5], [38, 0.85], [43, 0.4], [47, 0.2], [54, 0.18]], t);
      if (frame.camVel) dust.own.uVel.value.set(...frame.camVel); else dust.own.uVel.value.set(...frame.head.t).multiplyScalar(frame.speed);
      cranes.update(t);
    },
  };
}
