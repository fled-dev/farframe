import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';

// The animated banner of the README. All shapes live in its 1600x400 pixel space.
const BLUE = '#2447E8', WHITE = '#FFFFFF', YELLOW = '#FFD84A', NAVY = '#14236B';
const DEPTH = 56, COMPACT = -595, FAR = 1900, PLATES = 14;
const TAGLINE = 'Renders heavy WebGL pages on a Colab GPU.';
const LOOP = 10;

const letters = [
  ['a', 0, 'M114 205.94H191.88C215.209 205.94 234.12 224.851 234.12 248.18V351.14H150.96C127.631 351.14 108.72 332.229 108.72 308.9V293.588C108.72 277.258 121.958 264.02 138.288 264.02H205.08V234.98H114V205.94ZM137.76 322.1H205.08V293.06H137.76V322.1Z'],
  ['r', 0, 'M248.64 205.94H326.52V234.98H277.68V351.14H248.64V205.94Z'],
  ['r', 1, 'M991 205.94H1068.88V234.98H1020.04V351.14H991V205.94Z'],
  ['a', 2, 'M1088.68 205.94H1166.56C1189.89 205.94 1208.8 224.851 1208.8 248.18V351.14H1125.64C1102.31 351.14 1083.4 332.229 1083.4 308.9V293.588C1083.4 277.258 1096.64 264.02 1112.97 264.02H1179.76V234.98H1088.68V205.94ZM1112.44 322.1H1179.76V293.06H1112.44V322.1Z'],
  ['m', 3, 'M1223.32 205.94H1369.84C1393.17 205.94 1412.08 224.851 1412.08 248.18V351.14H1383.04V234.98H1332.22V351.14H1303.18V234.98H1252.36V351.14H1223.32V205.94Z'],
  ['e', 4, 'M1426.6 248.18C1426.6 224.851 1445.51 205.94 1468.84 205.94H1509.76C1533.09 205.94 1552 224.851 1552 248.18V293.06H1455.64V322.1H1549.36V351.14H1468.84C1445.51 351.14 1426.6 332.229 1426.6 308.9V248.18ZM1455.64 264.02H1522.96V234.98H1455.64V264.02Z'],
];
// The f-f ligature: everything right of the bridge moves by d, the bars stretch.
const ligature = d => { const x = v => (v + d).toFixed(3); return `M65.16 91.1001C65.16 67.771 84.0709 48.8601 107.4 48.8601H${x(1045.12)}V77.9001H${x(976.48)}V162.38H${x(1018.72)}V191.42H${x(976.48)}V351.14H${x(947.44)}V191.42H94.2V351.14H65.16V191.42H48V162.38H65.16V91.1001ZM94.2 162.38H${x(947.44)}V77.9001H94.2V162.38Z`; };

const loader = new SVGLoader();
function extrude(d) {
  const path = loader.parse(`<svg xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${d}"/></svg>`).paths[0];
  const g = new THREE.ExtrudeGeometry(path.toShapes(), { depth: DEPTH, bevelEnabled: false, curveSegments: 20 });
  g.scale(1, -1, -1); // SVG y points down; the front face stays at z = 0
  g.translate(0, 200, 0);
  g.computeVertexNormals();
  return g;
}

// Flat graphic shading: the front is pure colour, the sides get a tint by direction.
const solid = (front, top, side, bottom, back = front) => new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  uniforms: Object.fromEntries(Object.entries({ front, top, side, bottom, back }).map(([k, v]) => [k, { value: new THREE.Color(v) }])),
  vertexShader: 'varying vec3 p; varying vec3 q; void main(){ p = (modelMatrix*vec4(position,1.)).xyz; q = position; gl_Position = projectionMatrix*viewMatrix*vec4(p,1.); }',
  // Normals from derivatives: scaling by -1 above flips the winding, so attribute normals are not reliable.
  fragmentShader: `uniform vec3 front, top, side, bottom, back; varying vec3 p; varying vec3 q;
    void main(){
      vec3 n = normalize(cross(dFdx(p), dFdy(p))); if (dot(n, cameraPosition - p) < 0.) n = -n;
      vec3 o = normalize(cross(dFdx(q), dFdy(q)));
      vec3 c = mix(side, n.y > 0. ? top : bottom, smoothstep(.15, .95, abs(n.y)));
      if (abs(o.z) > .7) c = q.z > ${(-DEPTH / 2).toFixed(1)} ? front : back;
      gl_FragColor = vec4(c, 1.);
    }`,
});

const clamp = v => Math.min(1, Math.max(0, v));
const smooth = v => { v = clamp(v); return v * v * v * (v * (v * 6 - 15) + 10); };
const outBack = v => { v = clamp(v); const s = 1.1; return 1 + (s + 1) * (v - 1) ** 3 + s * (v - 1) ** 2; };
const span = (t, a, b, ease = smooth) => ease((t - a) / (b - a));
const mix = (a, b, k) => a + (b - a) * k;

// One loop: hold the banner, send "frame" far away, bring it back, snap shut, open again.
const T = { out: 3.1, far: 5.1, back: 5.7, shut: 7.5, open: 8.3, done: 9.4 };
function stretch(t) {
  let d = FAR * span(t, T.out, T.far);
  d = mix(d, COMPACT, span(t, T.back, T.shut));
  return mix(d, 0, span(t, T.open, T.done, outBack));
}
const side = t => span(t, T.out - 0.2, T.far - 0.3) - span(t, T.back + 0.1, T.shut);

let renderer, scene, camera, lig, movers, plates, tag, rt, acc, quad, fsScene, fsCam, addMat, outMat, W, H;

async function setup({ width, height }) {
  W = width; H = height;
  await document.fonts.load('700 100px Anybody');
  renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas'), preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(W, H, false); renderer.autoClear = false;
  scene = new THREE.Scene(); scene.background = new THREE.Color(BLUE);
  camera = new THREE.PerspectiveCamera(20, W / H, 10, 40000);
  const white = solid(WHITE, '#C6D2FF', '#8CA2FA', '#1B38BD');
  lig = new THREE.Mesh(new THREE.BufferGeometry(), white); scene.add(lig);
  movers = letters.map(([, order, d]) => { const m = new THREE.Mesh(extrude(d), white); m.userData.order = order; scene.add(m); return m; });
  const gold = solid(YELLOW, '#FFEBA3', '#E0A91C', '#A87708', NAVY);
  plates = Array.from({ length: PLATES }, () => {
    const g = new THREE.BoxGeometry(1, 87.12, 8); const m = new THREE.Mesh(g, gold.clone());
    m.material.fragmentShader = m.material.fragmentShader.replace((-DEPTH / 2).toFixed(1), '0.0');
    scene.add(m); return m;
  });
  // Tagline as a texture, centred on the yellow frame.
  const S = 4, c = document.createElement('canvas'); c.width = 820 * S; c.height = 60 * S;
  const x = c.getContext('2d'); x.scale(S, S); x.font = '700 33px Anybody'; x.fillStyle = NAVY; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
  x.fillText(TAGLINE, 410, 41);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 16; tex.premultiplyAlpha = true;
  tag = new THREE.Mesh(new THREE.PlaneGeometry(820, 60), new THREE.ShaderMaterial({
    transparent: true, premultipliedAlpha: true, uniforms: { map: { value: tex }, a: { value: 0 }, b: { value: 1 } },
    vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'uniform sampler2D map; uniform float a, b; varying vec2 u; void main(){ if (u.x < a || u.x > b) discard; gl_FragColor = texture2D(map, u); }',
  }));
  scene.add(tag);

  // Samples are averaged in linear light: anti-aliasing plus motion blur.
  const o = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
  rt = new THREE.WebGLRenderTarget(W, H, o);
  acc = new THREE.WebGLRenderTarget(W, H, { ...o, type: THREE.FloatType, depthBuffer: false });
  const vs = 'varying vec2 u; void main(){ u = uv; gl_Position = vec4(position.xy, 0., 1.); }';
  addMat = new THREE.ShaderMaterial({ uniforms: { t: { value: rt.texture } }, vertexShader: vs, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    fragmentShader: 'uniform sampler2D t; varying vec2 u; void main(){ gl_FragColor = vec4(texture2D(t,u).rgb, 1.); }' });
  outMat = new THREE.ShaderMaterial({ uniforms: { t: { value: acc.texture } }, vertexShader: vs, depthTest: false, depthWrite: false,
    fragmentShader: 'uniform sampler2D t; varying vec2 u; void main(){ vec4 c = texture2D(t,u); gl_FragColor = vec4(c.rgb/c.a, 1.);\n#include <colorspace_fragment>\n}' });
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), addMat); quad.frustumCulled = false;
  fsScene = new THREE.Scene(); fsScene.add(quad); fsCam = new THREE.Camera();
}

function pose(t) {
  const d = stretch(t), k = side(t);
  lig.geometry.dispose(); lig.geometry = extrude(ligature(d));
  for (const m of movers) {
    const n = m.userData.order;
    // Letters of "frame" trail behind while closing, one after the other.
    m.position.x = n ? Math.max(d, stretch(t - n * 0.022)) : 0;
  }
  const x0 = 93.5, x1 = 948 + d, gap = 16 * k, w = (x1 - x0) / PLATES;
  plates.forEach((p, i) => {
    const u = i / (PLATES - 1);
    const off = span(t, T.out + 0.3 + u * 0.9, T.out + 0.8 + u * 0.9);
    const on = span(t, T.far - 0.35 + (1 - u) * 0.9, T.far + 0.2 + (1 - u) * 0.9);
    p.scale.x = Math.max(1, w - gap) + (gap < 0.01 ? 0.5 : 0);
    p.position.set(x0 + w * (i + 0.5), 200 - 120.14, -22);
    p.rotation.x = Math.PI * (off + on);
  });
  const leave = span(t, T.out - 0.75, T.out - 0.05), enter = span(t, T.done - 0.6, T.done + 0.15);
  tag.visible = t < T.out || t > T.done - 0.6;
  tag.material.uniforms.a.value = t < T.out ? leave : 0;
  tag.material.uniforms.b.value = t < T.out ? 1 : enter;
  tag.position.set((x0 + x1) / 2, 200 - 120.14, -17);

  // Dolly zoom: almost orthographic at rest, so the logo is flat and true, wide angle in flight.
  const az = -0.78 * k, el = 0.17 * k, dist = 1 / mix(1 / 14000, 1 / 1150, k), high = mix(400, 800, k);
  const target = new THREE.Vector3(mix(800 + Math.min(0, d) / 2, 930, k), mix(0, -70, k), mix(0, -30, k));
  camera.position.set(target.x + dist * Math.sin(az) * Math.cos(el), target.y + dist * Math.sin(el), target.z + dist * Math.cos(az) * Math.cos(el));
  camera.fov = 2 * Math.atan(high / 2 / dist) * 180 / Math.PI;
  camera.near = Math.max(5, dist - 3000); camera.far = dist + 6000;
  camera.lookAt(target);
}

const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
function sample({ time }, i) {
  if (i === 0) { renderer.setRenderTarget(acc); renderer.setClearColor(0, 0); renderer.clear(); }
  const n = 16, t = time + ((i + 0.5) / n - 0.5) * 0.5 / 25; // 180 degree shutter
  pose((t + LOOP) % LOOP);
  camera.setViewOffset(W, H, halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5, W, H);
  renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, camera);
  quad.material = addMat; renderer.setRenderTarget(acc); renderer.render(fsScene, fsCam);
}
function finish() { quad.material = outMat; renderer.setRenderTarget(null); renderer.render(fsScene, fsCam); }

window.farframe = { setup, sample, finish };
