// The shared "look": sun, sky, aerial perspective, dragon glow light, noise, material patching.
// Every surface in the film goes through these so the world reads as one place.
import * as THREE from 'three';
import { SUN_DIR, WORLD } from './choreography.js';

export const SUN = new THREE.Vector3(...SUN_DIR);

/** Uniform objects are SHARED by reference between all materials. */
export const uniforms = {
  uTime: { value: 0 },
  uSunDir: { value: SUN.clone() },
  uSunColor: { value: new THREE.Color(3.4, 2.15, 1.05) },        // linear HDR sunlight
  uHazeDensity: { value: 1.0 },
  // glow cast by the dragon onto the world: 8 points along its body, w = intensity
  uDragonGlowPos: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, -1e5, 0, 0)) },
};

export const rng = (seed = 1) => () => {                          // mulberry32
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

export const NOISE_GLSL = /* glsl */`
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm2(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float fbm3(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * noise3(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

/** skyColor(dir): the golden-hour sky WITHOUT the sun disc (the sky module draws disc and clouds). */
export const SKY_GLSL = /* glsl */`
uniform vec3 uSunDir;
uniform vec3 uSunColor;
vec3 skyColor(vec3 d) {
  d = normalize(d);
  float h = clamp(d.y, -1.0, 1.0);
  float sd = max(dot(d, uSunDir), 0.0);
  vec2 az = normalize(d.xz + 1e-5), saz = normalize(uSunDir.xz);
  float toward = clamp(0.5 + 0.5 * dot(az, saz), 0.0, 1.0);  // 1 facing the sun azimuth
  vec3 horizon = mix(vec3(0.46, 0.33, 0.46), vec3(1.30, 0.62, 0.24), pow(toward, 2.2));
  vec3 mid     = mix(vec3(0.20, 0.27, 0.52), vec3(0.62, 0.40, 0.40), pow(toward, 3.0));
  vec3 zenith  = vec3(0.045, 0.105, 0.30);
  float e = max(h, 0.0);
  vec3 c = mix(horizon, mid, smoothstep(0.0, 0.22, e));
  c = mix(c, zenith, smoothstep(0.16, 0.85, e));
  c += vec3(1.0, 0.55, 0.18) * pow(sd, 6.0) * 0.55;
  c += vec3(1.0, 0.76, 0.40) * pow(sd, 48.0) * 1.10;
  c += vec3(1.0, 0.88, 0.66) * pow(sd, 600.0) * 2.50;
  c = mix(c, horizon * vec3(0.55, 0.45, 0.5), 1.0 - smoothstep(-0.25, 0.0, h));
  return c;
}
`;

/** applyAtmosphere(color, worldPos): height-dependent golden haze. Needs SKY_GLSL first. */
export const ATMO_GLSL = /* glsl */`
uniform float uHazeDensity;
float hazeAmount(vec3 ro, vec3 wp) {
  vec3 v = wp - ro; float dist = length(v);
  const float H = 900.0, B = 1.0 / 11000.0;
  float h0 = max(ro.y, 0.0), h1 = max(wp.y, 0.0);
  float dh = h1 - h0;
  float avg = abs(dh) > 1.0 ? H * (exp(-h0 / H) - exp(-h1 / H)) / dh : exp(-h0 / H);
  float optical = (B * avg + 1.0 / 90000.0) * dist * uHazeDensity;
  return 1.0 - exp(-optical);
}
vec3 hazeColor(vec3 ro, vec3 wp) {
  vec3 d = normalize(wp - ro);
  vec3 flat_ = normalize(vec3(d.x, max(d.y, 0.0) * 0.35 + 0.025, d.z));
  return skyColor(flat_) * vec3(0.92, 0.90, 0.95);
}
vec3 applyAtmosphere(vec3 color, vec3 worldPos) {
  float a = min(hazeAmount(cameraPosition, worldPos), 0.985);
  return mix(color, hazeColor(cameraPosition, worldPos), a);
}
`;

/** dragonLight(P, N, albedo): cyan-and-gold glow from the passing dragon (world space). */
export const DRAGONLIGHT_GLSL = /* glsl */`
uniform vec4 uDragonGlowPos[8];
vec3 dragonLight(vec3 P, vec3 N, vec3 albedo) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 L = uDragonGlowPos[i].xyz - P;
    float d2 = dot(L, L);
    if (d2 > 4900.0) continue;
    float d = sqrt(d2);
    float fall = 1.0 - d / 70.0; fall *= fall;
    float att = fall / (1.0 + d2 / 140.0);
    float ndl = 0.25 + 0.75 * max(dot(N, L / max(d, 0.001)), 0.0);
    vec3 col = (i - (i / 2) * 2 == 0) ? vec3(0.10, 0.85, 1.0) : vec3(1.0, 0.62, 0.16);
    sum += col * att * ndl * uDragonGlowPos[i].w;
  }
  return sum * albedo;
}
`;

export const COMMON_GLSL = NOISE_GLSL + SKY_GLSL + ATMO_GLSL + DRAGONLIGHT_GLSL;

/** Uniforms to merge into any custom ShaderMaterial that uses COMMON_GLSL. */
export const commonUniforms = (extra = {}) => ({
  uTime: uniforms.uTime, uSunDir: uniforms.uSunDir, uSunColor: uniforms.uSunColor,
  uHazeDensity: uniforms.uHazeDensity, uDragonGlowPos: uniforms.uDragonGlowPos, ...extra,
});

/**
 * Give a built-in lit material (Standard/Physical/Lambert/Phong) the film's haze + dragon light, plus
 * optional GLSL hooks. Inside hooks: vWorldPos (vec3), vObjPos (vec3, untransformed position), uTime,
 * all of NOISE_GLSL, and your own varyings declared in vertexPars/fragmentPars.
 *   opts.uniforms        extra uniform objects
 *   opts.vertexPars      declarations for the vertex shader
 *   opts.vertexTransform code run after `#include <begin_vertex>`; may modify `transformed`
 *   opts.fragmentPars    declarations for the fragment shader
 *   opts.color           may modify diffuseColor.rgb
 *   opts.surface         may modify roughnessFactor / metalnessFactor (Standard/Physical only)
 *   opts.emissive        may add to totalEmissiveRadiance
 *   opts.key             unique program-cache key (REQUIRED if you pass any hook)
 */
export function patchMaterial(material, opts = {}) {
  material.fog = false;
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, commonUniforms(opts.uniforms || {}));
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vWorldPos;
varying vec3 vObjPos;
uniform float uTime;
${NOISE_GLSL}
${opts.vertexPars || ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vObjPos = position;
${opts.vertexTransform || ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
{
  vec4 swp = vec4(transformed, 1.0);
  #ifdef USE_BATCHING
    swp = batchingMatrix * swp;
  #endif
  #ifdef USE_INSTANCING
    swp = instanceMatrix * swp;
  #endif
  vWorldPos = (modelMatrix * swp).xyz;
}`);
    let fs = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWorldPos;
varying vec3 vObjPos;
uniform float uTime;
${COMMON_GLSL.replace('uniform float uTime;', '')}
${opts.fragmentPars || ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${opts.color || ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${opts.emissive || ''}`)
      .replace('#include <opaque_fragment>', `outgoingLight += dragonLight(vWorldPos, inverseTransformDirection(normal, viewMatrix), diffuseColor.rgb);
#include <opaque_fragment>`)
      .replace('#include <fog_fragment>', 'gl_FragColor.rgb = applyAtmosphere(gl_FragColor.rgb, vWorldPos);');
    if (opts.surface) fs = fs.replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${opts.surface}`);
    shader.fragmentShader = fs;
  };
  material.customProgramCacheKey = () => 'sf:' + (opts.key || 'plain') + ':' + material.type;
  return material;
}

/** Shorthand: a patched MeshStandardMaterial. */
export const standard = (params, opts) => patchMaterial(new THREE.MeshStandardMaterial(params), opts);

export { WORLD };
