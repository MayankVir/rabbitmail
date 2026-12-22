/**
 * The hero scene: a river of airmail envelopes that, as the page scrolls, files itself into a wall of
 * pigeonholes, one envelope per inbox. Plain three.js, one instanced draw call, no React.
 *
 * progress 0 → the river. progress 1 → the wall, where envelopes light up as mail "arrives".
 */
import {
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  DoubleSide,
  Euler,
} from "three";

const NIGHT = "#070b16";
const PAPER = "#fbfaf6";
const RED = "#e0393e";
const BLUE = "#2143d6";

export interface EnvelopeField {
  setProgress(p: number): void;
  dispose(): void;
}

/* ---------- textures, drawn once on a 2D canvas ---------- */

function airmailBorder(ctx: CanvasRenderingContext2D, w: number, h: number, band: number) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.rect(band, band, w - band * 2, h - band * 2);
  ctx.clip("evenodd");
  const seg = band * 1.7;
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 4);
  const span = Math.hypot(w, h);
  for (let x = -span, i = 0; x < span; x += seg, i++) {
    ctx.fillStyle = i % 4 === 0 ? RED : i % 4 === 2 ? BLUE : PAPER;
    ctx.fillRect(x, -span, seg, span * 2);
  }
  ctx.restore();
}

function frontTexture() {
  const w = 512;
  const h = 328;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  airmailBorder(ctx, w, h, 20);
  // Stamp: perforated paper, blue field, a postmark running over it.
  const sx = w - 118;
  const sy = 42;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(sx - 6, sy - 6, 82, 98);
  ctx.fillStyle = PAPER;
  for (let i = 0; i < 9; i++) {
    for (const [x, y] of [[sx - 6 + i * 10.25, sy - 6], [sx - 6 + i * 10.25, sy + 92], [sx - 6, sy - 6 + i * 12.25], [sx + 76, sy - 6 + i * 12.25]]) {
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = BLUE;
  ctx.fillRect(sx, sy, 70, 86);
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.beginPath();
  ctx.ellipse(sx + 35, sy + 50, 13, 17, 0, 0, Math.PI * 2);
  ctx.ellipse(sx + 29, sy + 22, 4, 13, -0.2, 0, Math.PI * 2);
  ctx.ellipse(sx + 41, sy + 22, 4, 13, 0.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(13,19,33,0.45)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(sx - 14, sy + 44, 34, 0, Math.PI * 2);
  ctx.stroke();
  for (let k = 0; k < 4; k++) {
    ctx.beginPath();
    for (let x = 0; x <= 120; x += 4) {
      const y = sy + 22 + k * 15 + Math.sin(x / 9) * 4;
      if (x === 0) ctx.moveTo(sx + 26 + x - 60, y);
      else ctx.lineTo(sx + 26 + x - 60, y);
    }
    ctx.stroke();
  }
  // Address lines.
  ctx.fillStyle = "rgba(13,19,33,0.78)";
  ctx.fillRect(150, 178, 190, 13);
  ctx.fillStyle = "rgba(13,19,33,0.32)";
  ctx.fillRect(150, 204, 230, 10);
  ctx.fillRect(150, 226, 160, 10);
  ctx.fillStyle = "rgba(13,19,33,0.25)";
  ctx.fillRect(48, 52, 120, 9);
  ctx.fillRect(48, 70, 84, 9);
  return c;
}

function backTexture() {
  const w = 512;
  const h = 328;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#f1efe8";
  ctx.fillRect(0, 0, w, h);
  // Side and bottom flaps.
  ctx.fillStyle = "#e9e6dd";
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w / 2, h * 0.46);
  ctx.lineTo(w, h);
  ctx.fill();
  // Top flap, folded down, with its shadow.
  ctx.fillStyle = "rgba(13,19,33,0.08)";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w / 2, h * 0.62);
  ctx.lineTo(w, 0);
  ctx.fill();
  ctx.fillStyle = PAPER;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w / 2, h * 0.58);
  ctx.lineTo(w, 0);
  ctx.fill();
  ctx.strokeStyle = "rgba(13,19,33,0.12)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w / 2, h * 0.46);
  ctx.lineTo(w, h);
  ctx.stroke();
  // A seal where the flap meets.
  ctx.fillStyle = RED;
  ctx.beginPath();
  ctx.arc(w / 2, h * 0.56, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.font = "bold 20px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("R", w / 2, h * 0.56 + 1);
  airmailBorder(ctx, w, h, 14);
  return c;
}

/* ---------- shader: two-sided paper, soft light, depth fade, a blue glow for new mail ---------- */

const vertex = /* glsl */ `
  attribute float aGlow;
  varying vec2 vUv;
  varying float vShade;
  varying float vFog;
  varying float vGlow;
  uniform float uFogNear;
  uniform float uFogFar;
  void main() {
    vUv = uv;
    mat4 m = modelMatrix * instanceMatrix;
    vec4 world = m * vec4(position, 1.0);
    vec3 n = normalize(mat3(m) * normal);
    vec3 L = normalize(vec3(-0.35, 0.55, 0.9));
    float d = dot(n, L);
    vShade = 0.5 + 0.5 * abs(d) + 0.18 * pow(abs(n.z), 8.0);
    vec4 mv = viewMatrix * world;
    vFog = smoothstep(uFogNear, uFogFar, -mv.z);
    vGlow = aGlow;
    gl_Position = projectionMatrix * mv;
  }
`;

const fragment = /* glsl */ `
  uniform sampler2D uFront;
  uniform sampler2D uBack;
  uniform vec3 uFogColor;
  uniform vec3 uGlowColor;
  uniform float uDim;
  varying vec2 vUv;
  varying float vShade;
  varying float vFog;
  varying float vGlow;
  void main() {
    vec4 tex = gl_FrontFacing ? texture2D(uFront, vUv) : texture2D(uBack, vec2(1.0 - vUv.x, vUv.y));
    vec3 col = tex.rgb * vShade * mix(1.0, 0.42, uDim);
    col = mix(col, uGlowColor * 1.35 + tex.rgb * 0.25, vGlow * 0.85);
    col = mix(col, uFogColor, vFog * (1.0 - vGlow * 0.6));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ---------- the field ---------- */

function rand(seed: number) {
  // Small deterministic PRNG so the river looks the same on every load.
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

export function createEnvelopeField(canvas: HTMLCanvasElement, opts: { reducedMotion: boolean; initialProgress?: number }): EnvelopeField {
  const small = window.matchMedia("(max-width: 767px)").matches;
  const COUNT = small ? 560 : 1400;

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.5 : 1.75));
  renderer.setClearColor(new Color(NIGHT), 1);

  const scene = new Scene();
  const camera = new PerspectiveCamera(38, 1, 0.1, 60);
  camera.position.set(0, 0, 12);

  const front = new CanvasTexture(frontTexture());
  const back = new CanvasTexture(backTexture());
  for (const t of [front, back]) {
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  }

  const geometry = new PlaneGeometry(1, 0.64);
  const glow = new Float32Array(COUNT);
  const glowAttr = new InstancedBufferAttribute(glow, 1);
  glowAttr.setUsage(DynamicDrawUsage);
  geometry.setAttribute("aGlow", glowAttr);

  const material = new ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    side: DoubleSide,
    uniforms: {
      uFront: { value: front },
      uBack: { value: back },
      uFogColor: { value: new Color(NIGHT) },
      uGlowColor: { value: new Color("#5b7bff") },
      uFogNear: { value: 9 },
      uFogFar: { value: 24 },
      uDim: { value: 0 },
    },
  });

  const mesh = new InstancedMesh(geometry, material, COUNT);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  scene.add(mesh);

  // Per-envelope constants.
  const r = rand(7);
  const t0 = new Float32Array(COUNT);
  const speed = new Float32Array(COUNT);
  const lane = new Float32Array(COUNT);
  const depth = new Float32Array(COUNT);
  const seed = new Float32Array(COUNT);
  const spin = new Float32Array(COUNT);
  const size = new Float32Array(COUNT);
  const delay = new Float32Array(COUNT);
  const cell = new Uint32Array(COUNT);
  const pushX = new Float32Array(COUNT);
  const pushY = new Float32Array(COUNT);
  for (let i = 0; i < COUNT; i++) {
    t0[i] = r();
    speed[i] = 0.012 + r() * 0.022;
    // Roughly normal spread across the river's width.
    lane[i] = (r() + r() + r() - 1.5) * 1.25;
    depth[i] = -7 + r() * 9.5;
    seed[i] = r() * Math.PI * 2;
    spin[i] = (0.25 + r() * 0.7) * (r() < 0.5 ? -1 : 1);
    size[i] = 0.42 + r() * 0.3;
    cell[i] = i;
  }
  // Shuffle the wall cells so the river scatters as it files in.
  for (let i = COUNT - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [cell[i], cell[j]] = [cell[j], cell[i]];
  }

  let width = 1;
  let height = 1;
  let halfW = 7;
  let halfH = 4;
  let cols = 1;
  let rows = 1;
  let gap = 0.3;
  let riverY = -0.35;

  function layoutWall() {
    // Cover the view edge to edge. Full rows fill the screen; the remainder sits in a row below it.
    const aspect = halfW / (halfH / 0.72);
    cols = Math.max(8, Math.round(Math.sqrt(COUNT * aspect)));
    rows = Math.floor(COUNT / cols);
    gap = Math.max((halfW * 2.06) / cols, (halfH * 2.06) / (rows * 0.72));
    for (let i = 0; i < COUNT; i++) {
      const c = cell[i] % cols;
      delay[i] = (c / cols) * 0.55 + (seed[i] / (Math.PI * 2)) * 0.2;
    }
  }

  function resize() {
    const rect = canvas.parentElement!.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = width < 768 ? 50 : 38;
    camera.updateProjectionMatrix();
    halfH = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
    halfW = halfH * camera.aspect;
    // On phones the copy fills the top of the screen, so the river runs along the bottom.
    riverY = width < 768 ? -halfH * 0.72 : -0.35;
    layoutWall();
  }

  // Pointer in world units on the z = 0 plane.
  const pointer = new Vector3(999, 999, 0);
  const tmp = new Vector3();
  function onPointer(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    tmp.set(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
    const t = -camera.position.z / tmp.z;
    pointer.copy(camera.position).addScaledVector(tmp, t);
  }
  function onLeave() {
    pointer.set(999, 999, 0);
  }

  let progress = clamp01(opts.initialProgress ?? 0);
  const m = new Matrix4();
  const pos = new Vector3();
  const scl = new Vector3();
  const qRiver = new Quaternion();
  const qFlat = new Quaternion();
  const q = new Quaternion();
  const euler = new Euler();
  let lastGlow = 0;

  function frame(time: number) {
    const L = halfW + 3;
    for (let i = 0; i < COUNT; i++) {
      // River position: a slow S-curve rising left to right.
      const t = (t0[i] + time * speed[i]) % 1;
      const x = -L + t * L * 2;
      const center = Math.sin(x * 0.26 + time * 0.12) * 0.9 + x * 0.16 + riverY;
      let rx = x;
      let ry = center + lane[i] * (1 + 0.35 * Math.sin(x * 0.4)) + Math.sin(time * 0.6 + seed[i]) * 0.12;
      const rz = depth[i];

      // Cursor pushes nearby envelopes aside (stronger for the ones closest to the screen).
      const dx = rx - pointer.x;
      const dy = ry - pointer.y;
      const dist = Math.hypot(dx, dy);
      const reach = 2.2;
      const k = dist < reach ? Math.pow(1 - dist / reach, 2) * (1.4 + rz * 0.12) : 0;
      pushX[i] += ((dist > 0 ? (dx / dist) * k : 0) - pushX[i]) * 0.06;
      pushY[i] += ((dist > 0 ? (dy / dist) * k : 0) - pushY[i]) * 0.06;
      rx += pushX[i];
      ry += pushY[i];

      euler.set(Math.sin(time * 0.35 + seed[i]) * 0.7, seed[i] + time * spin[i] * 0.6, Math.sin(time * 0.27 + seed[i] * 1.7) * 0.45);
      qRiver.setFromEuler(euler);

      // Wall position.
      const c = cell[i] % cols;
      const row = Math.floor(cell[i] / cols);
      const wx = (c - (cols - 1) / 2) * gap;
      const wy = ((rows - 1) / 2 - row) * gap * 0.72 - (row >= rows ? gap : 0);

      const e = easeInOut(clamp01((progress - delay[i] * 0.45) / 0.55));
      pos.set(rx + (wx - rx) * e, ry + (wy - ry) * e, rz + (0 - rz) * e + Math.sin(e * Math.PI) * 2.2);
      q.slerpQuaternions(qRiver, qFlat, e);
      const s = size[i] + (gap * 0.86 - size[i]) * e;
      scl.set(s, s, s);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;

    // New mail on the wall: a few envelopes flash blue and fade.
    const wallOn = clamp01((progress - 0.7) / 0.3);
    const dt = Math.min(0.05, time - lastGlow);
    lastGlow = time;
    for (let i = 0; i < COUNT; i++) glow[i] *= Math.pow(0.18, dt);
    if (wallOn > 0) {
      const n = Math.random() < COUNT * 0.006 * wallOn * dt * 6 ? 1 + Math.floor(Math.random() * 3) : 0;
      for (let j = 0; j < n; j++) glow[Math.floor(Math.random() * COUNT)] = 1;
    }
    glowAttr.needsUpdate = true;
    material.uniforms.uDim.value = wallOn * 0.85;

    renderer.render(scene, camera);
  }

  // Loop only while the canvas is on screen and the tab is visible.
  let raf = 0;
  let visible = true;
  const start = performance.now();
  const frozen = 14; // reduced motion: one fixed moment of the river
  function loop() {
    raf = requestAnimationFrame(loop);
    frame((performance.now() - start) / 1000 + 40);
  }
  function play() {
    if (opts.reducedMotion) {
      frame(frozen);
      return;
    }
    if (!raf && visible && !document.hidden) loop();
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) play();
    else stop();
  });
  io.observe(canvas);
  const onVis = () => (document.hidden ? stop() : play());
  document.addEventListener("visibilitychange", onVis);
  const ro = new ResizeObserver(() => {
    resize();
    if (opts.reducedMotion || !raf) frame(opts.reducedMotion ? frozen : (performance.now() - start) / 1000 + 40);
  });
  ro.observe(canvas.parentElement!);
  if (!opts.reducedMotion) {
    window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("pointerleave", onLeave);
  }

  resize();
  play();

  return {
    setProgress(p: number) {
      progress = clamp01(p);
      if (opts.reducedMotion || !raf) frame(opts.reducedMotion ? frozen : (performance.now() - start) / 1000 + 40);
    },
    dispose() {
      stop();
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("pointerleave", onLeave);
      geometry.dispose();
      material.dispose();
      front.dispose();
      back.dispose();
      renderer.dispose();
    },
  };
}

