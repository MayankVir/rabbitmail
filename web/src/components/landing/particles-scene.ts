import * as THREE from "three";

/**
 * Fine dots that morph between shapes: an envelope, an @, then a grid of inboxes.
 * Dots scatter a little while they travel and move away from the cursor.
 */

export type ParticleScene = { dispose: () => void };

const HOLD = 3.4;
const MORPH = 1.7;

type Shape = "envelope" | "at" | "grid";
export const SHAPES: Shape[] = ["envelope", "at", "grid"];

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, S: number, font: string) {
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (shape === "envelope") {
    const w = S * 0.78, h = S * 0.52, x = (S - w) / 2, y = (S - h) / 2;
    ctx.lineWidth = S * 0.028;
    rr(ctx, x, y, w, h, S * 0.04);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + S * 0.02, y + S * 0.03);
    ctx.lineTo(S / 2, y + h * 0.58);
    ctx.lineTo(x + w - S * 0.02, y + S * 0.03);
    ctx.stroke();
    // a faint fill so the body reads as a surface
    ctx.globalAlpha = 0.09;
    rr(ctx, x, y, w, h, S * 0.04);
    ctx.fill();
    ctx.globalAlpha = 1;
  } else if (shape === "at") {
    ctx.font = `600 ${Math.round(S * 0.86)}px ${font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("@", S / 2, S * 0.53);
  } else {
    const cols = 5, rows = 4, gap = S * 0.028;
    const cw = (S * 0.84 - gap * (cols - 1)) / cols;
    const ch = cw * 0.72;
    const x0 = (S - (cw * cols + gap * (cols - 1))) / 2;
    const y0 = (S - (ch * rows + gap * (rows - 1))) / 2;
    ctx.lineWidth = S * 0.012;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = x0 + c * (cw + gap), y = y0 + r * (ch + gap);
        rr(ctx, x, y, cw, ch, S * 0.018);
        ctx.stroke();
        // the tray line of an inbox icon
        ctx.beginPath();
        ctx.moveTo(x + cw * 0.04, y + ch * 0.6);
        ctx.lineTo(x + cw * 0.3, y + ch * 0.6);
        ctx.lineTo(x + cw * 0.38, y + ch * 0.74);
        ctx.lineTo(x + cw * 0.62, y + ch * 0.74);
        ctx.lineTo(x + cw * 0.7, y + ch * 0.6);
        ctx.lineTo(x + cw * 0.96, y + ch * 0.6);
        ctx.stroke();
      }
  }
}

function sample(shape: Shape, n: number, font: string) {
  const S = 360;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  drawShape(ctx, shape, S, font);
  const data = ctx.getImageData(0, 0, S, S).data;
  const strong: number[] = [];
  const faint: number[] = [];
  for (let i = 0; i < S * S; i++) {
    const a = data[i * 4 + 3];
    if (a > 160) strong.push(i);
    else if (a > 10) faint.push(i);
  }
  const out = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    const pool = faint.length && Math.random() < 0.12 ? faint : strong;
    const i = pool[Math.floor(Math.random() * pool.length)];
    const x = ((i % S) + Math.random()) / S - 0.5;
    const y = 0.5 - (Math.floor(i / S) + Math.random()) / S;
    out.set([x * 2.3, y * 2.3, (Math.random() - 0.5) * 0.12], k * 3);
  }
  return out;
}

export function createParticleScene(
  canvas: HTMLCanvasElement,
  opts: { reducedMotion: boolean; font: string; onShape?: (i: number) => void },
): ParticleScene {
  const small = window.matchMedia("(max-width: 767px)").matches;
  const N = small ? 6000 : 11000;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  camera.position.set(0, 0, 4.1);

  const shapes = SHAPES.map((s) => sample(s, N, opts.font));
  const seed = new Float32Array(N);
  const dir = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    seed[i] = Math.random();
    const v = new THREE.Vector3().randomDirection();
    dir.set([v.x, v.y, v.z], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  const fromAttr = new THREE.BufferAttribute(shapes[0].slice(), 3);
  const toAttr = new THREE.BufferAttribute(shapes[0].slice(), 3);
  geo.setAttribute("position", fromAttr);
  geo.setAttribute("aTo", toAttr);
  geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  geo.setAttribute("aDir", new THREE.BufferAttribute(dir, 3));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMix: { value: 0 },
      uTime: { value: 0 },
      uMouse: { value: new THREE.Vector3(99, 99, 0) },
      uPx: { value: renderer.getPixelRatio() },
    },
    vertexShader: `
      attribute vec3 aTo; attribute float aSeed; attribute vec3 aDir;
      uniform float uMix; uniform float uTime; uniform vec3 uMouse; uniform float uPx;
      varying float vSeed; varying float vFly;
      float ease(float t){ return t < 0.5 ? 4.*t*t*t : 1. - pow(-2.*t + 2., 3.) / 2.; }
      void main(){
        float m = ease(clamp(uMix * 1.45 - aSeed * 0.45, 0., 1.));
        float fly = sin(m * 3.14159);
        vec3 p = mix(position, aTo, m) + aDir * fly * 0.38;
        p += aDir * 0.012 * sin(uTime * 1.3 + aSeed * 60.);
        vec4 w = modelMatrix * vec4(p, 1.);
        vec2 d = w.xy - uMouse.xy;
        float r = length(d);
        w.xy += normalize(d + 1e-4) * smoothstep(0.55, 0., r) * 0.32;
        vec4 mv = viewMatrix * w;
        vSeed = aSeed; vFly = fly;
        gl_PointSize = uPx * (1.6 + aSeed * 1.4 + fly * 1.2) * (4.1 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying float vSeed; varying float vFly;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        vec3 blue = vec3(0.45, 0.56, 1.);
        vec3 white = vec3(0.92, 0.94, 1.);
        vec3 col = mix(blue, white, step(0.72, vSeed));
        gl_FragColor = vec4(col, smoothstep(0.5, 0.05, d) * (0.75 + vFly * 0.25));
      }`,
  });
  const points = new THREE.Points(geo, mat);
  scene.add(points);

  /* cursor → world point on the z=0 plane */
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const ndc = new THREE.Vector2();
  const hit = new THREE.Vector3();
  const mouseTarget = new THREE.Vector3(99, 99, 0);
  const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (ray.ray.intersectPlane(plane, hit)) mouseTarget.copy(hit);
    tilt.tx = ndc.y * -0.18;
    tilt.ty = ndc.x * 0.28;
  };
  const onLeave = () => {
    mouseTarget.set(99, 99, 0);
    tilt.tx = tilt.ty = 0;
  };
  const hover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!opts.reducedMotion && hover) {
    window.addEventListener("pointermove", onMove);
    document.documentElement.addEventListener("pointerleave", onLeave);
  }

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  let current = 0;
  let phase: "hold" | "morph" = "hold";
  let phaseT = 0;
  let clock = 0;
  const begin = (next: number) => {
    fromAttr.array.set(shapes[current]);
    toAttr.array.set(shapes[next]);
    fromAttr.needsUpdate = toAttr.needsUpdate = true;
    mat.uniforms.uMix.value = 0;
    current = next;
    opts.onShape?.(next);
  };

  const step = (dt: number) => {
    clock += dt;
    phaseT += dt;
    mat.uniforms.uTime.value = clock;
    if (phase === "hold" && phaseT > HOLD) {
      phase = "morph";
      phaseT = 0;
      begin((current + 1) % shapes.length);
    } else if (phase === "morph") {
      mat.uniforms.uMix.value = Math.min(phaseT / MORPH, 1);
      if (phaseT > MORPH) {
        phase = "hold";
        phaseT = 0;
      }
    }
    mat.uniforms.uMouse.value.lerp(mouseTarget, 0.12);
    tilt.x += (tilt.tx - tilt.x) * 0.05;
    tilt.y += (tilt.ty - tilt.y) * 0.05;
    points.rotation.x = tilt.x;
    points.rotation.y = tilt.y + Math.sin(clock * 0.35) * 0.18;
    renderer.render(scene, camera);
  };

  let raf = 0;
  let last = performance.now();
  let visible = true;
  const loop = (now: number) => {
    raf = requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (visible && !document.hidden) step(dt);
  };
  let io: IntersectionObserver | null = null;
  if (opts.reducedMotion) {
    renderer.render(scene, camera);
  } else {
    io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      last = performance.now();
    });
    io.observe(canvas);
    raf = requestAnimationFrame(loop);
  }

  return {
    dispose() {
      cancelAnimationFrame(raf);
      io?.disconnect();
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      geo.dispose();
      mat.dispose();
      renderer.dispose();
    },
  };
}
