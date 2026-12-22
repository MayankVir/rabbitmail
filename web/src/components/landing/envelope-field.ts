/**
 * The hero scene: envelopes gliding in a few calm flight lanes. As the page scrolls they file into a
 * wall of inboxes, one envelope per inbox, where new mail lights up blue.
 * Plain three.js, one instanced draw call, no React.
 *
 * progress 0 → flight lanes. progress 1 → the wall.
 */
import {
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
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
} from "three";

const NIGHT = "#070b16";
const PAPER = "#fbfaf7";
const BLUE = "#2143d6";

export interface EnvelopeField {
  setProgress(p: number): void;
  dispose(): void;
}

/* ---------- textures, drawn once on a 2D canvas ---------- */

function canvas2d(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
}

function frontTexture() {
  const [c, ctx] = canvas2d(512, 328);
  const w = 512;
  const h = 328;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  // A soft fold shadow so the paper reads as an envelope, not a card.
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "rgba(13,19,33,0)");
  g.addColorStop(1, "rgba(13,19,33,0.05)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(13,19,33,0.08)";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  // Stamp: blue, perforated, with the rabbit.
  const sx = w - 112;
  const sy = 34;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(sx - 7, sy - 7, 84, 100);
  ctx.fillStyle = PAPER;
  for (let i = 0; i <= 8; i++) {
    for (const [x, y] of [[sx - 7 + i * 10.5, sy - 7], [sx - 7 + i * 10.5, sy + 93], [sx - 7, sy - 7 + i * 12.5], [sx + 77, sy - 7 + i * 12.5]]) {
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = BLUE;
  ctx.fillRect(sx, sy, 70, 86);
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.beginPath();
  ctx.ellipse(sx + 35, sy + 54, 14, 17, 0, 0, Math.PI * 2);
  ctx.ellipse(sx + 29, sy + 26, 4.5, 13, -0.2, 0, Math.PI * 2);
  ctx.ellipse(sx + 41, sy + 26, 4.5, 13, 0.2, 0, Math.PI * 2);
  ctx.fill();
  // Postmark rings, faint.
  ctx.strokeStyle = "rgba(13,19,33,0.22)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(sx - 22, sy + 44, 30, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sx - 22, sy + 44, 22, 0, Math.PI * 2);
  ctx.stroke();

  // Sender and recipient lines.
  ctx.fillStyle = "rgba(13,19,33,0.22)";
  roundRect(ctx, 40, 44, 118, 10, 5);
  roundRect(ctx, 40, 62, 80, 10, 5);
  ctx.fillStyle = "rgba(13,19,33,0.75)";
  roundRect(ctx, 168, 176, 188, 14, 7);
  ctx.fillStyle = "rgba(13,19,33,0.3)";
  roundRect(ctx, 168, 202, 230, 11, 5.5);
  roundRect(ctx, 168, 224, 150, 11, 5.5);
  return c;
}

function backTexture() {
  const [c, ctx] = canvas2d(512, 328);
  const w = 512;
  const h = 328;
  ctx.fillStyle = "#f2f1ec";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#eae8e1";
  ctx.beginPath();
  ctx.moveTo(0, h);
  ctx.lineTo(w / 2, h * 0.48);
  ctx.lineTo(w, h);
  ctx.fill();
  ctx.fillStyle = "rgba(13,19,33,0.07)";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w / 2, h * 0.64);
  ctx.lineTo(w, 0);
  ctx.fill();
  ctx.fillStyle = PAPER;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w / 2, h * 0.6);
  ctx.lineTo(w, 0);
  ctx.fill();
  ctx.fillStyle = BLUE;
  ctx.beginPath();
  ctx.arc(w / 2, h * 0.58, 20, 0, Math.PI * 2);
  ctx.fill();
  return c;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

/* ---------- shader: two-sided paper, soft light, depth fade, blue glow for new mail and hover ---------- */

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
    vec3 L = normalize(vec3(-0.4, 0.6, 0.85));
    vShade = 0.62 + 0.38 * abs(dot(n, L)) + 0.12 * pow(abs(n.z), 10.0);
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
    vec3 col = tex.rgb * vShade * mix(1.0, 0.5, uDim);
    col = mix(col, uGlowColor * 1.25 + tex.rgb * 0.3, vGlow * 0.8);
    col = mix(col, uFogColor, vFog * (1.0 - vGlow * 0.6));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/* ---------- helpers ---------- */

function rand(seed: number) {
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
const smooth = (a: number, b: number, t: number) => {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
};

/* ---------- the field ---------- */

export function createEnvelopeField(canvas: HTMLCanvasElement, opts: { reducedMotion: boolean; initialProgress?: number }): EnvelopeField {
  const small = window.matchMedia("(max-width: 767px)").matches;
  const LANES = small ? 4 : 6;
  const PER_LANE = small ? 8 : 11;
  const FLY = LANES * PER_LANE;
  // Extra envelopes stay hidden in flight and only join for the wall.
  const COUNT = FLY + (small ? 84 : 150);

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.5 : 2));
  renderer.setClearColor(new Color(NIGHT), 1);

  const scene = new Scene();
  const camera = new PerspectiveCamera(36, 1, 0.1, 60);
  camera.position.set(0, 0, 12);

  const front = new CanvasTexture(frontTexture());
  const back = new CanvasTexture(backTexture());
  for (const t of [front, back]) {
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  }

  const geometry = new PlaneGeometry(1, 0.64);
  const glow = new Float32Array(COUNT);
  const mail = new Float32Array(COUNT);
  const hover = new Float32Array(COUNT);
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
      uFogNear: { value: 10 },
      uFogFar: { value: 22 },
      uDim: { value: 0 },
    },
  });

  const mesh = new InstancedMesh(geometry, material, COUNT);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  scene.add(mesh);

  // Per-envelope constants.
  const r = rand(11);
  const lane = new Uint8Array(COUNT);
  const slot = new Float32Array(COUNT);
  const phase = new Float32Array(COUNT);
  const delay = new Float32Array(COUNT);
  const cell = new Uint32Array(COUNT);
  for (let i = 0; i < COUNT; i++) {
    lane[i] = i % LANES;
    slot[i] = Math.floor(i / LANES) / PER_LANE + ((lane[i] * 0.37) % 1) / PER_LANE;
    phase[i] = r() * Math.PI * 2;
    cell[i] = i;
  }
  for (let i = COUNT - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [cell[i], cell[j]] = [cell[j], cell[i]];
  }
  // Each lane: a depth and a speed. Depths alternate so lanes read as layers.
  const laneZ = [-3.2, -0.6, -2.0, 0.6, -4.2, -1.2].slice(0, LANES);
  const laneSpeed = Array.from({ length: LANES }, (_, j) => 0.016 + ((j * 7) % 5) * 0.002);

  let halfW = 7;
  let halfH = 4;
  let cols = 1;
  let rows = 1;
  let gap = 0.9;
  let compact = small;

  function layoutWall() {
    const aspect = halfW / (halfH / 0.72);
    cols = Math.max(6, Math.round(Math.sqrt(COUNT * aspect)));
    rows = Math.floor(COUNT / cols);
    gap = Math.max((halfW * 2.04) / cols, (halfH * 2.04) / (rows * 0.72));
    for (let i = 0; i < COUNT; i++) delay[i] = ((cell[i] % cols) / cols) * 0.5 + (phase[i] / (Math.PI * 2)) * 0.15;
  }

  function resize() {
    const rect = canvas.parentElement!.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    compact = width < 768;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = compact ? 48 : 36;
    camera.updateProjectionMatrix();
    halfH = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
    halfW = halfH * camera.aspect;
    layoutWall();
  }

  // Lane j as a quadratic curve. Desktop: rising from below the fold up through the right half.
  // Phones: low across the bottom, under the copy.
  const P = new Vector3();
  const T = new Vector3();
  function lanePoint(j: number, u: number) {
    let sx: number, sy: number, cx: number, cy: number, ex: number, ey: number;
    if (compact) {
      sx = -halfW - 1.2;
      sy = -halfH * 0.98 + j * 0.3;
      ex = halfW + 1.2;
      ey = -halfH * 0.45 + j * 0.32;
      cx = 0;
      cy = -halfH * 0.95 + j * 0.25;
    } else {
      sx = halfW * (-0.35 + j * 0.15);
      sy = -halfH - 1.2;
      ex = halfW * (1.05 + j * 0.06);
      ey = halfH * (0.55 + j * 0.12);
      cx = halfW * (0.45 + j * 0.08);
      cy = -halfH * (0.75 - j * 0.05);
    }
    const a = 1 - u;
    P.set(a * a * sx + 2 * a * u * cx + u * u * ex, a * a * sy + 2 * a * u * cy + u * u * ey, laneZ[j]);
    T.set(2 * a * (cx - sx) + 2 * u * (ex - cx), 2 * a * (cy - sy) + 2 * u * (ey - cy), 0).normalize();
  }

  // Pointer: world point on z = 0 for hover, and NDC for the scene's parallax tilt.
  const pointer = new Vector3(999, 999, 0);
  const ndc = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  const tmp = new Vector3();
  function onPointer(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    if (e.clientY > rect.bottom || e.clientY < rect.top) return;
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    tmp.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(camera.position).normalize();
    pointer.copy(camera.position).addScaledVector(tmp, -camera.position.z / tmp.z);
  }
  function onLeave() {
    pointer.set(999, 999, 0);
    ndc.x = 0;
    ndc.y = 0;
  }

  let progress = clamp01(opts.initialProgress ?? 0);
  const m = new Matrix4();
  const pos = new Vector3();
  const scl = new Vector3();
  const qFly = new Quaternion();
  const qFlat = new Quaternion();
  const q = new Quaternion();
  const euler = new Euler();
  let last = 0;

  function frame(time: number) {
    const dt = Math.min(0.05, Math.max(0, time - last));
    last = time;

    // The whole scene leans gently toward the cursor.
    tilt.x += (ndc.y * 0.06 - tilt.x) * 0.05;
    tilt.y += (ndc.x * 0.09 - tilt.y) * 0.05;
    mesh.rotation.set(-tilt.x, tilt.y, 0);

    for (let i = 0; i < COUNT; i++) {
      const flying = i < FLY;
      const j = lane[i];
      const u = flying ? (slot[i] + time * laneSpeed[j]) % 1 : 0.5;
      if (flying) lanePoint(j, u);
      else {
        // Waiting below the fold, invisible until the wall forms.
        P.set(((cell[i] % cols) / cols - 0.5) * halfW * 2, -halfH - 2.5, -1);
        T.set(0, 1, 0);
      }
      const bob = Math.sin(time * 0.9 + phase[i]) * 0.06;
      const fx = P.x;
      const fy = P.y + bob;
      const fz = P.z;

      // Hover: the envelope under the cursor lifts toward you and turns to face it.
      const d = Math.hypot(fx - pointer.x, fy - pointer.y);
      const target = d < 0.9 && progress < 0.3 ? 1 - d / 0.9 : 0;
      hover[i] += (target - hover[i]) * 0.12;
      const h = hover[i];

      // Flying pose: long edge leaning into the direction of travel, a slow flutter.
      const lean = Math.atan2(T.y, T.x) - Math.PI / 2;
      euler.set(0.1 + Math.sin(time * 1.1 + phase[i]) * 0.06, -0.38, lean * 0.85 + Math.PI / 2 * 0.85 - 0.25 + Math.sin(time * 0.7 + phase[i]) * 0.04);
      qFly.setFromEuler(euler);
      qFly.slerp(qFlat, h * 0.7);

      // Appear and vanish at the ends of a lane.
      const edge = flying ? smooth(0, 0.06, u) * (1 - smooth(0.94, 1, u)) : 0;

      const c = cell[i] % cols;
      const row = Math.floor(cell[i] / cols);
      const wx = (c - (cols - 1) / 2) * gap;
      const wy = ((rows - 1) / 2 - row) * gap * 0.72 - (row >= rows ? gap * 2 : 0);

      const e = easeInOut(clamp01((progress - delay[i] * 0.45) / 0.55));
      const flyScale = 0.72 * (1 + h * 0.28) * Math.max(edge, e);
      pos.set(fx + (wx - fx) * e, fy + (wy - fy) * e, fz + h * 0.9 + (0 - fz - h * 0.9) * e + Math.sin(e * Math.PI) * 1.6);
      q.slerpQuaternions(qFly, qFlat, e);
      const s = flyScale + (gap * 0.88 - flyScale) * e;
      scl.set(s, s, s);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;

    // New mail on the wall: an envelope lights up now and then and fades.
    const wallOn = clamp01((progress - 0.7) / 0.3);
    const decay = Math.pow(0.25, dt);
    for (let i = 0; i < COUNT; i++) {
      mail[i] *= decay;
      glow[i] = Math.max(mail[i], hover[i] * 0.35);
    }
    if (wallOn > 0 && Math.random() < dt * 5 * wallOn) mail[Math.floor(Math.random() * COUNT)] = 1;
    glowAttr.needsUpdate = true;
    material.uniforms.uDim.value = wallOn * 0.7;

    renderer.render(scene, camera);
  }

  let raf = 0;
  let visible = true;
  const start = performance.now();
  const FROZEN = 22;
  const now = () => (opts.reducedMotion ? FROZEN : (performance.now() - start) / 1000 + 30);
  function loop() {
    raf = requestAnimationFrame(loop);
    frame(now());
  }
  function play() {
    if (opts.reducedMotion) return frame(FROZEN);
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
    if (!raf) frame(now());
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
      if (!raf) frame(now());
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
