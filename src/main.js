// Scene assembly and the frame loop. World modules are loaded dynamically so that one broken module
// never takes down the others. See MODULES.md for the module contract.
import * as THREE from 'three';
import * as choreo from './choreography.js';
import * as shared from './shared.js';
import { createPipeline } from './pipeline.js';

const q = new URLSearchParams(location.search);
const mode = q.get('mode') || 'live';
const W = Number(q.get('w') || 1280), H = Number(q.get('h') || 720);
const SAMPLES = Number(q.get('samples') || (mode === 'video' ? 8 : 1));
const ALL = ['sky', 'terrain', 'city', 'landmarks', 'farcity', 'water', 'dragon', 'particles', 'effects'];
const only = q.get('only') ? q.get('only').split(',') : ALL;

const post = (path, body) => fetch(path, { method: 'POST', body });
const log = (...a) => { const s = a.map(x => x && x.stack ? x.stack : typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' '); if (mode !== 'live') post('/log', s.slice(0, 4000)); };
const origError = console.error.bind(console), origWarn = console.warn.bind(console);
console.error = (...a) => { origError(...a); log('console.error', ...a); };
console.warn = (...a) => { origWarn(...a); log('console.warn', ...a); };

async function main() {
  const canvas = document.getElementById('view');
  canvas.width = W; canvas.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, reversedDepthBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  log('GPU', dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?', 'reversedZ', renderer.capabilities.reversedDepthBuffer);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, W / H, 0.6, 200000);

  // lights
  const sun = new THREE.DirectionalLight(new THREE.Color(1.0, 0.66, 0.36), 7.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  sun.shadow.radius = 2.5;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(new THREE.Color(0.42, 0.52, 0.85), new THREE.Color(0.55, 0.30, 0.20), 1.5);
  scene.add(hemi);

  // environment map from the film's own sky, so gold and lacquer have something to reflect
  {
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), new THREE.ShaderMaterial({
      side: THREE.BackSide, uniforms: shared.commonUniforms(),
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `${shared.SKY_GLSL}
        varying vec3 vDir;
        void main(){ vec3 d = normalize(vDir); vec3 c = skyColor(d);
          c += vec3(1.0,0.7,0.35) * pow(max(dot(d,uSunDir),0.0), 300.0) * 12.0;
          if (d.y < 0.0) c = mix(c, vec3(0.20,0.11,0.07), 1.0 - smoothstep(-0.2,0.0,d.y));
          gl_FragColor = vec4(c,1.0); }`,
    })));
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(envScene, 0, 0.1, 1000).texture;
    scene.environmentIntensity = 0.75;
    pm.dispose();
  }

  // ?edit=director renders the edited film (director.js) instead of the one-take chase
  const EDIT = q.get('edit') === 'director' ? await import('./director.js') : null;
  const DURATION = EDIT ? EDIT.DURATION : choreo.DURATION;
  const pipeline = createPipeline(renderer, W, H);
  const ctx = { THREE, renderer, scene, camera, sun, hemi, size: { w: W, h: H }, mode };
  const modules = [];
  for (const name of only) {
    const t0 = performance.now();
    try {
      const m = await import(`./${name}.js`);
      const inst = await m.create(ctx);
      modules.push({ name, ...bind(inst) });
      log(`module ${name} ready in ${(performance.now() - t0).toFixed(0)} ms`);
    } catch (e) { log(`MODULE FAILED ${name}:`, e); }
  }
  // Collapsed roof tips and apexes leave zero or NaN vertex normals, which shade as black specks: repair them all.
  {
    const done = new Set();
    let fixed = 0;
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), n = new THREE.Vector3();
    scene.traverse(o => {
      const g = o.geometry;
      if (!g || done.has(g) || !g.attributes.normal || !g.attributes.position) return;
      done.add(g);
      const nor = g.attributes.normal, pos = g.attributes.position, idx = g.index;
      const bad = new Set();
      for (let i = 0; i < nor.count; i++) if (!(Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i)) > 0.5)) bad.add(i);
      if (!bad.size) return;
      const sum = new Map([...bad].map(i => [i, new THREE.Vector3()]));
      const count = idx ? idx.count : pos.count;
      for (let t = 0; t + 2 < count; t += 3) {
        const v = [0, 1, 2].map(k => idx ? idx.getX(t + k) : t + k);
        if (!v.some(i => bad.has(i))) continue;
        A.fromBufferAttribute(pos, v[0]); B.fromBufferAttribute(pos, v[1]); C.fromBufferAttribute(pos, v[2]);
        n.subVectors(B, A).cross(C.sub(A));
        if (!(n.lengthSq() > 0)) continue;
        for (const i of v) if (bad.has(i)) sum.get(i).add(n);
      }
      for (const [i, s] of sum) {
        if (s.lengthSq() > 0) s.normalize(); else s.set(0, 1, 0);
        nor.setXYZ(i, s.x, s.y, s.z);
      }
      nor.needsUpdate = true;
      fixed += bad.size;
    });
    log(`repaired ${fixed} broken normals`);
  }
  function bind(inst) {
    const out = {};
    for (const k of ['update', 'preRender', 'composite']) if (inst && inst[k]) out[k] = inst[k].bind(inst);
    return out;
  }
  const failed = new Set();
  const guard = (m, k, arg) => {
    if (!m[k] || failed.has(m.name + k)) return;
    try { m[k](arg); } catch (e) { failed.add(m.name + k); log(`MODULE ${m.name}.${k} threw:`, e); }
  };

  const center = new THREE.Vector3();
  function placeShadow(frame) {
    const half = frame.shadowHalf ?? (frame.t > 13 && frame.t < 24.2 ? 190 : 420);
    const fwd = new THREE.Vector3().subVectors(camera.userData.target, camera.position).setY(0).normalize();
    center.copy(camera.position).addScaledVector(fwd, half * 0.62);
    center.y = frame.head.p[1];
    if (frame.shadowCenter) center.set(...frame.shadowCenter);
    const texel = (half * 2) / 4096;
    // snap in light space to stop shadow edges crawling
    const lz = shared.SUN.clone(), lx = new THREE.Vector3(0, 1, 0).cross(lz).normalize(), ly = lz.clone().cross(lx);
    const a = Math.round(center.dot(lx) / texel) * texel, b = Math.round(center.dot(ly) / texel) * texel, c = center.dot(lz);
    center.set(0, 0, 0).addScaledVector(lx, a).addScaledVector(ly, b).addScaledVector(lz, c);
    sun.target.position.copy(center);
    sun.position.copy(center).addScaledVector(shared.SUN, 2500);
    const sc = sun.shadow.camera;
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 500; sc.far = 4500;
    sc.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
  }

  camera.userData.target = new THREE.Vector3();
  function poseAt(t, shot) {
    const frame = EDIT ? EDIT.stateAt(t, shot) : choreo.stateAt(t);
    shared.uniforms.uTime.value = frame.t;
    camera.position.set(...frame.camPos);
    camera.up.set(...frame.camUp);
    camera.fov = frame.fov;
    camera.userData.target.set(...frame.camTarget);
    camera.lookAt(camera.userData.target);
    return frame;
  }

  const SHUTTER = 0.55;   // fraction of the frame interval the "shutter" stays open
  const lensR = new THREE.Vector3(), lensU = new THREE.Vector3(), focusP = new THREE.Vector3();
  function renderFrame(time, samples) {
    const shot = EDIT ? EDIT.shotIndexAt(time) : undefined;
    const lens = EDIT ? EDIT.stateAt(time, shot) : null;
    // depth of field is integrated over the sub-frames, so shallow-focus shots get more of them
    if (lens && lens.aperture > 0 && mode !== 'live') samples = Math.max(samples, Math.min(40, samples * 2));
    renderer.info.reset();
    pipeline.begin(samples);
    let frame;
    for (let k = 0; k < samples; k++) {
      const t = time + ((k + 0.5) / samples - 0.5) * (SHUTTER / choreo.FPS);
      frame = poseAt(t, shot);
      if (frame.aperture > 0 && samples > 1) {      // thin lens: move over the aperture, keep the focus point still
        camera.updateMatrixWorld(true);
        focusP.copy(camera.userData.target).sub(camera.position).normalize().multiplyScalar(frame.focus).add(camera.position);
        const rad = Math.sqrt((k + 0.5) / samples) * frame.aperture, ang = k * 2.39996323;
        lensR.setFromMatrixColumn(camera.matrixWorld, 0); lensU.setFromMatrixColumn(camera.matrixWorld, 1);
        camera.position.addScaledVector(lensR, Math.cos(ang) * rad).addScaledVector(lensU, Math.sin(ang) * rad);
        camera.lookAt(focusP);
      }
      pipeline.jitter(camera);
      for (const m of modules) guard(m, 'update', frame);
      if (k === 0) { placeShadow(frame); renderer.shadowMap.needsUpdate = true; }
      for (const m of modules) guard(m, 'preRender', frame);
      pipeline.addSample(scene, camera, modules.filter(m => m.composite && !failed.has(m.name + 'composite')), frame);
    }
    const mid = EDIT ? EDIT.stateAt(time, shot) : choreo.stateAt(time);
    pipeline.finish(camera, mid);
    return mid;
  }

  const pixels = new Uint8Array(W * H * 4);
  const grab = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels); return pixels; };

  if (mode === 'still') {
    const times = (q.get('times') || '0').split(',').map(Number);
    for (const t of times) {
      const t0 = performance.now();
      renderFrame(t, SAMPLES);
      const data = grab();
      const ms = performance.now() - t0;
      log(`t=${t} ${(ms / SAMPLES).toFixed(0)} ms/sample, ${(renderer.info.render.triangles / SAMPLES / 1e6).toFixed(2)}M tris, ${Math.round(renderer.info.render.calls / SAMPLES)} calls`);
      await post(`/still?name=t${t.toFixed(2).padStart(5, '0')}&w=${W}&h=${H}`, data);
    }
    await post('/done', '');
  } else if (mode === 'video') {
    const total = Math.round(DURATION * choreo.FPS);
    const first = Number(q.get('first') || 0), last = Math.min(Number(q.get('last') || total), total);
    for (let f = first; f < last; f++) {
      renderFrame(f / choreo.FPS, SAMPLES);
      await post(`/frame?w=${W}&h=${H}`, grab());
    }
    await post('/done', '');
  } else {
    const start = performance.now() - Number(q.get('t') || 0) * 1000;
    const loop = () => { renderFrame(((performance.now() - start) / 1000) % DURATION, SAMPLES); requestAnimationFrame(loop); };
    loop();
  }
}

main().catch(e => { origError(e); post('/error', String(e && e.stack || e)); });
window.addEventListener('error', e => post('/error', `${e.message} ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', e => post('/error', String(e.reason && e.reason.stack || e.reason)));
