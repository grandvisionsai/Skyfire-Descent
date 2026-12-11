// HDR film pipeline: every frame is the average of N sub-frames (true motion blur + anti-aliasing),
// then bloom, sun shafts, lens, filmic tone map and grade.
import * as THREE from 'three';
import { uniforms } from './shared.js';

/** Camera uniforms for full-screen passes (volumetrics etc). Filled in before each sub-frame composite. */
export const viewUniforms = {
  uDepth: { value: null },
  uCamPos: { value: new THREE.Vector3() },
  uCamBasis: { value: new THREE.Matrix3() },   // columns: right, up, forward
  uTan: { value: new THREE.Vector2() },
  uJitterNdc: { value: new THREE.Vector2() },
  uNear: { value: 0.5 },
  uFar: { value: 2e5 },
  uReversed: { value: 1 },
};

/** GLSL for full-screen passes: viewRay(uv) and sceneDistance(uv, ray) (1e9 where only sky). */
export const VIEW_GLSL = /* glsl */`
uniform sampler2D uDepth;
uniform vec3 uCamPos;
uniform mat3 uCamBasis;
uniform vec2 uTan;
uniform vec2 uJitterNdc;
uniform float uNear, uFar, uReversed;
vec3 viewRay(vec2 uv) {
  vec2 ndc = uv * 2.0 - 1.0 + uJitterNdc;
  return normalize(uCamBasis * vec3(ndc * uTan, 1.0));
}
float sceneDistance(vec2 uv, vec3 ray) {
  float d = texture(uDepth, uv).r;
  if (uReversed > 0.5) {
    if (d <= 0.0) return 1e9;
  } else {
    if (d >= 1.0) return 1e9;
    d = 1.0 - d;
  }
  float z = (uNear * uFar) / (d * (uFar - uNear) + uNear);
  return z / max(dot(ray, uCamBasis[2]), 1e-4);
}
`;

const VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const tri = new THREE.BufferGeometry();
tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** A full-screen pass: fragment shader receives `in vec2 vUv;`, writes `out vec4 fragColor;` (GLSL 3). */
export function fullscreen(fragmentShader, uniformsIn = {}, extra = {}) {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, uniforms: uniformsIn,
    fragmentShader: 'precision highp float;\nin vec2 vUv;\nout vec4 fragColor;\n' + fragmentShader,
    depthTest: false, depthWrite: false, ...extra,
  });
  const mesh = new THREE.Mesh(tri, material);
  mesh.frustumCulled = false;
  return {
    material,
    uniforms: material.uniforms,
    render(renderer, target = null) {
      renderer.setRenderTarget(target);
      renderer.render(mesh, quadCam);
    },
  };
}

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

export function createPipeline(renderer, w, h) {
  const mk = (rw, rh, type = THREE.HalfFloatType, opts = {}) => new THREE.WebGLRenderTarget(rw, rh, {
    type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...opts,
  });
  const sceneRT = mk(w, h, THREE.HalfFloatType, { depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType) });
  const pingRT = [mk(w, h, THREE.HalfFloatType), mk(w, h, THREE.HalfFloatType)];
  const accRT = mk(w, h, THREE.FloatType);
  const LEVELS = 7;
  const down = [], up = [];
  for (let i = 0; i < LEVELS; i++) {
    const dw = Math.max(2, w >> (i + 1)), dh = Math.max(2, h >> (i + 1));
    down.push(mk(dw, dh)); up.push(mk(dw, dh));
  }
  const rayRT = [mk(w >> 2, h >> 2), mk(w >> 2, h >> 2)];
  viewUniforms.uDepth.value = sceneRT.depthTexture;
  viewUniforms.uReversed.value = renderer.capabilities.reversedDepthBuffer ? 1 : 0;

  const accumulate = fullscreen(`
    uniform sampler2D uTex; uniform float uW;
    void main() {
      vec3 c = texture(uTex, vUv).rgb;
      if (any(equal(floatBitsToUint(c) & uvec3(0x7f800000u), uvec3(0x7f800000u)))) c = vec3(0.0);   // NaN / Inf guard
      fragColor = vec4(min(c, vec3(60.0)) * uW, uW);
    }`, { uTex: { value: null }, uW: { value: 1 } },
    { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true });

  const downPass = fullscreen(`
    uniform sampler2D uTex; uniform vec2 uTexel; uniform float uFirst;
    vec3 s(vec2 o) { return texture(uTex, vUv + o * uTexel).rgb; }
    vec3 knee(vec3 c) {
      float l = max(c.r, max(c.g, c.b));
      float soft = clamp(l - 0.85 + 0.5, 0.0, 1.0);
      soft = soft * soft * 0.5;
      float k = max(soft, l - 0.85) / max(l, 1e-4);
      return c * (0.04 + 0.96 * k);
    }
    void main() {
      vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2)), d = s(vec2(-2, 0)), e = s(vec2(0)), f = s(vec2(2, 0));
      vec3 g = s(vec2(-2, -2)), hh = s(vec2(0, -2)), i = s(vec2(2, -2)), j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
      vec3 col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + hh) * 0.0625 + (j + k + l + m) * 0.125;
      if (uFirst > 0.5) col = knee(min(col, vec3(30.0)));
      fragColor = vec4(col, 1.0);
    }`, { uTex: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } });

  const upPass = fullscreen(`
    uniform sampler2D uLow; uniform sampler2D uHigh; uniform vec2 uTexel; uniform float uRadius;
    vec3 s(float x, float y) { return texture(uLow, vUv + vec2(x, y) * uTexel).rgb; }
    void main() {
      vec3 t = s(0.0, 0.0) * 4.0 + (s(-1.0, 0.0) + s(1.0, 0.0) + s(0.0, -1.0) + s(0.0, 1.0)) * 2.0
             + s(-1.0, -1.0) + s(1.0, -1.0) + s(-1.0, 1.0) + s(1.0, 1.0);
      fragColor = vec4(texture(uHigh, vUv).rgb + t / 16.0 * uRadius, 1.0);
    }`, { uLow: { value: null }, uHigh: { value: null }, uTexel: { value: new THREE.Vector2() }, uRadius: { value: 0.85 } });

  const rayMask = fullscreen(`
    ${VIEW_GLSL}
    uniform sampler2D uTex; uniform vec2 uSun; uniform float uAspect;
    void main() {
      vec3 ray = viewRay(vUv);
      float sky = sceneDistance(vUv, ray) > 3.0e4 ? 1.0 : 0.0;
      vec3 c = min(texture(uTex, vUv).rgb, vec3(8.0));
      float l = dot(c, vec3(0.3, 0.55, 0.15));
      vec2 d = (vUv - uSun) * vec2(uAspect, 1.0);
      fragColor = vec4(c * sky * smoothstep(0.7, 2.6, l) * exp(-dot(d, d) * 3.5), 1.0);
    }`, { ...viewUniforms, uTex: { value: null }, uSun: { value: new THREE.Vector2() }, uAspect: { value: w / h } });

  const rayBlur = fullscreen(`
    uniform sampler2D uTex; uniform vec2 uSun; uniform float uLen;
    void main() {
      vec2 dir = (uSun - vUv) * uLen;
      vec3 sum = vec3(0.0);
      float n = fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
      for (int i = 0; i < 24; i++) {
        float f = (float(i) + n) / 24.0;
        sum += texture(uTex, vUv + dir * f).rgb * (1.0 - f * 0.7);
      }
      fragColor = vec4(sum / 15.0, 1.0);
    }`, { uTex: { value: null }, uSun: { value: new THREE.Vector2() }, uLen: { value: 0.5 } });

  const final = fullscreen(`
    ${VIEW_GLSL}
    uniform sampler2D uAcc, uBloom, uRays;
    uniform vec2 uSun; uniform float uSunOn, uExposure, uFade, uTime, uAspect, uSpeed, uBloomAmt, uFinale, uBarPx, uHeight;
    vec3 aces(vec3 v) {
      const mat3 i = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
      const mat3 o = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
      v = i * v;
      vec3 a = v * (v + 0.0245786) - 0.000090537, b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return clamp(o * (a / b), 0.0, 1.0);
    }
    float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    float sunVisible() {
      if (uSunOn <= 0.0) return 0.0;
      float v = 0.0;
      for (int i = 0; i < 9; i++) {
        vec2 o = vec2(float(i - (i / 3) * 3) - 1.0, float(i / 3) - 1.0) * vec2(0.008 / uAspect, 0.008);
        vec2 p = uSun + o;
        if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) continue;
        if (sceneDistance(p, viewRay(p)) > 3.0e4) v += smoothstep(1.2, 4.0, dot(texture(uAcc, p).rgb, vec3(0.33)));
      }
      return v / 9.0;
    }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c * vec2(uAspect, 1.0), c * vec2(uAspect, 1.0));
      vec2 ca = c * r2 * (0.0016 + 0.0022 * uSpeed);
      vec3 col = vec3(texture(uAcc, vUv - ca).r, texture(uAcc, vUv).g, texture(uAcc, vUv + ca).b);
      vec3 bloom = texture(uBloom, vUv).rgb;
      col += bloom * uBloomAmt;
      col += texture(uRays, vUv).rgb * vec3(1.0, 0.72, 0.42) * 0.55 * uSunOn;
      // anamorphic-style lens ghosts and streak, only when the sun is really in view
      float vis = sunVisible() * uSunOn;
      if (vis > 0.0) {
        vec2 sp = (uSun - 0.5);
        vec2 q = c * vec2(uAspect, 1.0), s = sp * vec2(uAspect, 1.0);
        float streak = exp(-abs(q.y - s.y) * 90.0) * exp(-abs(q.x - s.x) * 2.2);
        col += vec3(1.0, 0.55, 0.25) * streak * 0.22 * vis;
        for (int i = 1; i <= 4; i++) {
          float fi = float(i);
          vec2 gp = s * (1.0 - fi * 0.55);
          float rad = 0.025 + 0.028 * fract(fi * 0.37);
          float d = length(q - gp);
          float ghost = smoothstep(rad, rad * 0.75, d) * (0.35 + 0.65 * smoothstep(rad * 0.4, rad, d));
          col += ghost * (0.5 + 0.5 * cos(vec3(0.0, 2.1, 4.2) + fi * 1.7)) * 0.025 * vis;
        }
      }
      col *= uExposure * 0.92;
      col = aces(col);
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, 1.12);                                     // saturation
      col += (1.0 - smoothstep(0.0, 0.45, l)) * vec3(-0.006, 0.004, 0.016);  // cool shadows
      col *= mix(vec3(1.0), vec3(1.035, 1.0, 0.955), smoothstep(0.4, 0.95, l)); // warm highlights
      col = clamp(col, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.16);               // gentle contrast
      // the finale: pour the sunset back into the haze (deeper gold, violet shadows, more snap)
      float lf = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 sunset = mix(vec3(lf), col, 1.22) * mix(vec3(0.90, 0.86, 1.10), vec3(1.07, 0.97, 0.80), smoothstep(0.2, 0.85, lf));
      sunset = mix(sunset, sunset * sunset * (3.0 - 2.0 * sunset), 0.30);
      col = mix(col, clamp(sunset, 0.0, 1.0), uFinale);
      col *= 1.0 - 0.34 * smoothstep(0.25, 1.15, r2);                    // vignette
      col = mix(col * 12.92, 1.055 * pow(col, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));
      float g = h12(gl_FragCoord.xy + fract(uTime * 7.13) * 513.0) + h12(gl_FragCoord.xy * 1.31 + fract(uTime * 3.71) * 291.0) - 1.0;
      col += g * 0.0075 * (1.0 - l * 0.6);
      col *= uFade;
      if (gl_FragCoord.y < uBarPx || gl_FragCoord.y > uHeight - uBarPx) col = vec3(0.0);   // cinema bars
      fragColor = vec4(col, 1.0);
    }`, {
    ...viewUniforms, uAcc: { value: null }, uBloom: { value: null }, uRays: { value: null },
    uSun: { value: new THREE.Vector2() }, uSunOn: { value: 0 }, uExposure: { value: 1 }, uFade: { value: 1 },
    uTime: { value: 0 }, uAspect: { value: w / h }, uSpeed: { value: 0 }, uBloomAmt: { value: 0.11 }, uFinale: { value: 0 }, uBarPx: { value: 0 }, uHeight: { value: h },
  });

  let samples = 1, index = 0;
  const jitter = new THREE.Vector2();
  const tmp = new THREE.Vector3();

  return {
    sceneRT,
    /** Start a frame made of n sub-frames. */
    begin(n) {
      samples = n; index = 0;
      renderer.setRenderTarget(accRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
    },
    /** Apply sub-pixel jitter to the camera for the next sub-frame (call after positioning it). */
    jitter(camera) {
      jitter.set(samples > 1 ? halton(index + 1, 2) - 0.5 : 0, samples > 1 ? halton(index + 1, 3) - 0.5 : 0);
      camera.setViewOffset(w, h, jitter.x, jitter.y, w, h);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      const v = viewUniforms;
      v.uCamPos.value.copy(camera.position);
      const e = camera.matrixWorld.elements;
      v.uCamBasis.value.set(e[0], e[4], -e[8], e[1], e[5], -e[9], e[2], e[6], -e[10]);
      const ty = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      v.uTan.value.set(ty * camera.aspect, ty);
      v.uJitterNdc.value.set(2 * jitter.x / w, -2 * jitter.y / h);
      v.uNear.value = camera.near; v.uFar.value = camera.far;
    },
    /** Render the scene, run full-screen compositors (volumetrics), add to the accumulation buffer. */
    addSample(scene, camera, compositors, frame) {
      renderer.setRenderTarget(sceneRT);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(scene, camera);
      let color = sceneRT.texture, k = 0;
      for (const comp of compositors) {
        comp.composite({ renderer, color, depth: sceneRT.depthTexture, target: pingRT[k], frame, sampleIndex: index, samples, width: w, height: h });
        color = pingRT[k].texture; k = 1 - k;
      }
      accumulate.uniforms.uTex.value = color;
      accumulate.uniforms.uW.value = 1 / samples;
      renderer.autoClear = false;
      accumulate.render(renderer, accRT);
      renderer.autoClear = true;
      index++;
    },
    /** Post-process the accumulated frame to the canvas. */
    finish(camera, frame) {
      // bloom
      let src = accRT.texture, sw = w, sh = h;
      for (let i = 0; i < LEVELS; i++) {
        downPass.uniforms.uTex.value = src;
        downPass.uniforms.uTexel.value.set(1 / sw, 1 / sh);
        downPass.uniforms.uFirst.value = i === 0 ? 1 : 0;
        downPass.render(renderer, down[i]);
        src = down[i].texture; sw = down[i].width; sh = down[i].height;
      }
      let low = down[LEVELS - 1];
      for (let i = LEVELS - 2; i >= 0; i--) {
        upPass.uniforms.uLow.value = low.texture;
        upPass.uniforms.uHigh.value = down[i].texture;
        upPass.uniforms.uTexel.value.set(1 / low.width, 1 / low.height);
        upPass.render(renderer, up[i]);
        low = up[i];
      }
      // sun position on screen
      tmp.copy(uniforms.uSunDir.value).multiplyScalar(1e5).add(camera.position).project(camera);
      const fwd = viewUniforms.uCamBasis.value.elements;
      const s = uniforms.uSunDir.value;
      const facing = fwd[6] * s.x + fwd[7] * s.y + fwd[8] * s.z;
      const sun = new THREE.Vector2(tmp.x * 0.5 + 0.5, tmp.y * 0.5 + 0.5);
      const edge = Math.max(Math.abs(sun.x - 0.5), Math.abs(sun.y - 0.5));
      const sunOn = facing > 0 ? THREE.MathUtils.smoothstep(facing, 0.25, 0.6) * (1 - THREE.MathUtils.smoothstep(edge, 0.55, 0.9)) : 0;
      if (sunOn > 0) {
        rayMask.uniforms.uTex.value = accRT.texture;
        rayMask.uniforms.uSun.value.copy(sun);
        rayMask.render(renderer, rayRT[0]);
        rayBlur.uniforms.uSun.value.copy(sun);
        rayBlur.uniforms.uTex.value = rayRT[0].texture; rayBlur.uniforms.uLen.value = 0.75; rayBlur.render(renderer, rayRT[1]);
        rayBlur.uniforms.uTex.value = rayRT[1].texture; rayBlur.uniforms.uLen.value = 0.2; rayBlur.render(renderer, rayRT[0]);
      }
      const u = final.uniforms;
      u.uAcc.value = accRT.texture;
      u.uBloom.value = up[0].texture;
      u.uRays.value = rayRT[0].texture;
      u.uSun.value.copy(sun);
      u.uSunOn.value = sunOn;
      u.uExposure.value = frame.exposure;
      u.uFade.value = frame.fade;
      u.uTime.value = frame.filmT ?? frame.t;
      u.uBarPx.value = Math.round(h * (1 - (16 / 9) / 2.39) * 0.5 * (frame.bars ?? 0));
      u.uSpeed.value = Math.min(1, Math.max(0, (frame.speed - 100) / 280));
      u.uBloomAmt.value = frame.bloom;
      u.uFinale.value = frame.finale;
      final.render(renderer, null);
    },
  };
}
