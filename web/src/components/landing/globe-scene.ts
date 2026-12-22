import * as THREE from "three";

/**
 * A dotted globe. Blue arcs are emails leaving agent inboxes; white arcs are people replying.
 * Everything lives in one group that turns slowly, tilts toward the cursor and can be dragged.
 */

export type GlobeScene = { dispose: () => void };

const BLUE = new THREE.Color("#7d97ff");
const WHITE = new THREE.Color("#f1f4ff");

function fibonacciSphere(n: number) {
  const pts: THREE.Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i;
    pts.push(new THREE.Vector3(Math.cos(t) * r, y, Math.sin(t) * r));
  }
  return pts;
}

/* Cheap smooth noise on the sphere, used to keep dots only in "continent" patches. */
function patch(p: THREE.Vector3) {
  return (
    Math.sin(p.x * 2.6 + 1.3) * Math.sin(p.y * 2.9 + 0.4) * Math.sin(p.z * 2.4 + 2.1) +
    0.45 * Math.sin(p.x * 5.3 + p.z * 1.7 + 0.8) * Math.sin(p.y * 4.9 - 1.1) +
    0.2 * Math.sin(p.z * 9.1 + p.y * 3.3)
  );
}

export function createGlobeScene(canvas: HTMLCanvasElement, opts: { reducedMotion: boolean }): GlobeScene {
  const small = window.matchMedia("(max-width: 767px)").matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
  camera.position.set(0, 0, 5.3);

  const world = new THREE.Group();
  world.rotation.set(0.32, -0.6, 0.08);
  scene.add(world);
  const spin = new THREE.Group();
  world.add(spin);

  /* body: a dark sphere that hides the far side */
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.985, 64, 64),
    new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: `varying vec3 vN; void main(){ vN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vN; void main(){ float f = pow(1.-max(vN.z,0.),2.5); gl_FragColor = vec4(mix(vec3(0.035,0.055,0.11), vec3(0.13,0.2,0.48), f), 1.); }`,
    }),
  );
  spin.add(body);

  /* atmosphere rim */
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(1.09, 64, 64),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN; void main(){ vN = normalize(normalMatrix*normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vN; void main(){ float f = pow(clamp(0.72 + vN.z, 0., 1.), 5.); gl_FragColor = vec4(vec3(0.33,0.45,1.)*f, f*0.9); }`,
    }),
  );
  world.add(atmo);

  /* dots */
  const all = fibonacciSphere(small ? 7000 : 12000);
  const land = all.filter((p) => patch(p) > 0.05);
  // every dot is drawn; "land" dots are bright, the rest faint, so the sphere always reads
  const dotPos = new Float32Array(all.length * 3);
  const dotSeed = new Float32Array(all.length);
  const dotLand = new Float32Array(all.length);
  all.forEach((p, i) => {
    dotPos.set([p.x, p.y, p.z], i * 3);
    dotSeed[i] = Math.random();
    dotLand[i] = patch(p) > 0.05 ? 1 : 0;
  });
  const dotGeo = new THREE.BufferGeometry();
  dotGeo.setAttribute("position", new THREE.BufferAttribute(dotPos, 3));
  dotGeo.setAttribute("aSeed", new THREE.BufferAttribute(dotSeed, 1));
  dotGeo.setAttribute("aLand", new THREE.BufferAttribute(dotLand, 1));
  const dotMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: { value: 0 }, uPx: { value: renderer.getPixelRatio() } },
    vertexShader: `
      attribute float aSeed; attribute float aLand; uniform float uTime; uniform float uPx; varying float vA;
      void main(){
        vec4 mv = modelViewMatrix*vec4(position,1.);
        vec3 n = normalize(normalMatrix*position);
        vA = smoothstep(-0.05, 0.55, n.z) * (aLand > 0.5 ? 0.7 + 0.3*sin(uTime*0.8 + aSeed*40.) : 0.3);
        gl_PointSize = uPx * (aLand > 0.5 ? 2.8 : 2.0) * (5.3 / -mv.z);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: `
      varying float vA;
      void main(){ vec2 c = gl_PointCoord-0.5; float d = length(c); if(d>0.5) discard; gl_FragColor = vec4(vec3(0.62,0.7,1.), vA*smoothstep(0.5,0.25,d)); }`,
  });
  spin.add(new THREE.Points(dotGeo, dotMat));

  /* nodes: a few agent inboxes and the people they talk to */
  const pick = (seed: number) => land[Math.floor(seed * land.length) % land.length].clone();
  const agents = [0.11, 0.37, 0.62, 0.86].map(pick);
  const people = Array.from({ length: small ? 10 : 14 }, (_, i) => pick((i * 0.6180339 + 0.05) % 1));
  const nodes = [...agents, ...people];
  const nodePos = new Float32Array(nodes.length * 3);
  const nodeKind = new Float32Array(nodes.length);
  const nodePulse = new Float32Array(nodes.length);
  nodes.forEach((p, i) => {
    p.multiplyScalar(1.004);
    nodePos.set([p.x, p.y, p.z], i * 3);
    nodeKind[i] = i < agents.length ? 1 : 0;
  });
  const nodeGeo = new THREE.BufferGeometry();
  nodeGeo.setAttribute("position", new THREE.BufferAttribute(nodePos, 3));
  nodeGeo.setAttribute("aKind", new THREE.BufferAttribute(nodeKind, 1));
  const pulseAttr = new THREE.BufferAttribute(nodePulse, 1);
  pulseAttr.setUsage(THREE.DynamicDrawUsage);
  nodeGeo.setAttribute("aPulse", pulseAttr);
  const nodeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPx: { value: renderer.getPixelRatio() } },
    vertexShader: `
      attribute float aKind; attribute float aPulse; uniform float uTime; uniform float uPx;
      varying float vKind; varying float vPulse; varying float vA;
      void main(){
        vec4 mv = modelViewMatrix*vec4(position,1.);
        vec3 n = normalize(normalMatrix*position);
        vA = smoothstep(0.0, 0.4, n.z);
        vKind = aKind; vPulse = aPulse;
        float base = aKind > 0.5 ? 15. : 9.;
        gl_PointSize = uPx * (base + aPulse*26.) * (5.3 / -mv.z);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: `
      varying float vKind; varying float vPulse; varying float vA;
      void main(){
        float d = length(gl_PointCoord-0.5)*2.;
        if(d>1.) discard;
        vec3 col = vKind > 0.5 ? vec3(0.49,0.59,1.) : vec3(0.95,0.96,1.);
        float core = smoothstep(0.34, 0.12, d);
        float ring = smoothstep(0.08, 0.0, abs(d - (0.45 + vPulse*0.5))) * vPulse;
        float halo = smoothstep(1., 0.2, d) * 0.25;
        gl_FragColor = vec4(col, (core + ring + halo) * vA);
      }`,
  });
  spin.add(new THREE.Points(nodeGeo, nodeMat));

  /* arcs */
  const ARCS = small ? 6 : 10;
  type Arc = { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; t: number; speed: number; from: number; to: number; reply: boolean; live: boolean; landed: boolean };
  const arcVert = `varying float vT; void main(){ vT = uv.x; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`;
  const arcFrag = `
    uniform float uHead; uniform vec3 uColor; varying float vT;
    void main(){
      float tail = uHead - 0.42;
      float a = smoothstep(tail, uHead, vT) * step(vT, uHead);
      float head = smoothstep(uHead-0.05, uHead, vT) * step(vT, uHead);
      gl_FragColor = vec4(uColor + head*0.6, a*0.9 + head);
    }`;
  const arcs: Arc[] = Array.from({ length: ARCS }, () => {
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uHead: { value: 0 }, uColor: { value: BLUE.clone() } },
      vertexShader: arcVert,
      fragmentShader: arcFrag,
    });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.visible = false;
    spin.add(mesh);
    return { mesh, mat, t: 0, speed: 0.5, from: 0, to: 0, reply: false, live: false, landed: false };
  });

  const curveBetween = (a: THREE.Vector3, b: THREE.Vector3) => {
    const dist = a.distanceTo(b);
    const lift = 1 + 0.22 + dist * 0.32;
    const m1 = a.clone().lerp(b, 0.25).normalize().multiplyScalar(lift);
    const m2 = a.clone().lerp(b, 0.75).normalize().multiplyScalar(lift);
    return new THREE.CubicBezierCurve3(a, m1, m2, b);
  };

  const launch = (from: number, to: number, reply: boolean, t0 = 0) => {
    const arc = arcs.find((a) => !a.live);
    if (!arc) return;
    arc.mesh.geometry.dispose();
    arc.mesh.geometry = new THREE.TubeGeometry(curveBetween(nodes[from], nodes[to]), 72, reply ? 0.006 : 0.0075, 6, false);
    arc.mat.uniforms.uColor.value.copy(reply ? WHITE : BLUE);
    arc.from = from;
    arc.to = to;
    arc.reply = reply;
    arc.t = t0;
    arc.speed = 0.42 + Math.random() * 0.12;
    arc.live = true;
    arc.landed = t0 >= 1;
    arc.mesh.visible = true;
  };

  const pending: { at: number; from: number; to: number }[] = [];
  let clock = 0;
  let nextSend = 0.3;
  const sendOne = () => {
    const a = Math.floor(Math.random() * agents.length);
    const p = agents.length + Math.floor(Math.random() * people.length);
    launch(a, p, false);
  };

  /* interaction */
  const target = { x: 0, y: 0 };
  const tilt = { x: 0, y: 0 };
  let dragging = false;
  let lastX = 0;
  let spinVel = 0;
  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    target.x = ((e.clientY - r.top) / r.height - 0.5) * 0.35;
    target.y = ((e.clientX - r.left) / r.width - 0.5) * 0.5;
    if (dragging) {
      spinVel = (e.clientX - lastX) * 0.004;
      spin.rotation.y += spinVel;
      lastX = e.clientX;
    }
  };
  const onDown = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    canvas.style.cursor = "grabbing";
  };
  const onUp = () => {
    dragging = false;
    canvas.style.cursor = "grab";
  };
  const onLeave = () => {
    target.x = 0;
    target.y = 0;
  };
  const hover = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  if (!opts.reducedMotion && hover) {
    canvas.style.cursor = "grab";
    window.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointerleave", onLeave);
  }

  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  const step = (dt: number) => {
    clock += dt;
    dotMat.uniforms.uTime.value = clock;
    nodeMat.uniforms.uTime.value = clock;

    if (!dragging) {
      spinVel *= 0.94;
      spin.rotation.y += dt * 0.07 + spinVel;
    }
    tilt.x += (target.x - tilt.x) * 0.05;
    tilt.y += (target.y - tilt.y) * 0.05;
    world.rotation.x = 0.32 + tilt.x;
    world.rotation.z = 0.08 + tilt.y * 0.25;
    world.rotation.y = -0.6 + tilt.y;

    if (clock > nextSend) {
      sendOne();
      nextSend = clock + 0.4 + Math.random() * 0.5;
    }
    for (let i = pending.length - 1; i >= 0; i--) {
      if (clock >= pending[i].at) {
        launch(pending[i].from, pending[i].to, true);
        pending.splice(i, 1);
      }
    }
    for (const arc of arcs) {
      if (!arc.live) continue;
      arc.t += dt * arc.speed;
      arc.mat.uniforms.uHead.value = arc.t;
      if (!arc.landed && arc.t >= 1) {
        arc.landed = true;
        nodePulse[arc.to] = 1;
        if (!arc.reply && Math.random() < 0.65) pending.push({ at: clock + 0.5 + Math.random() * 0.9, from: arc.to, to: arc.from });
      }
      if (arc.t > 1.45) {
        arc.live = false;
        arc.mesh.visible = false;
      }
    }
    for (let i = 0; i < nodePulse.length; i++) nodePulse[i] = Math.max(0, nodePulse[i] - dt * 0.9);
    pulseAttr.needsUpdate = true;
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
    // One still frame with a few conversations in flight.
    for (let i = 0; i < Math.min(ARCS, 6); i++) launch(i % agents.length, agents.length + ((i * 3) % people.length), i % 2 === 1, 0.5 + i * 0.12);
    nextSend = Infinity;
    for (const arc of arcs) arc.speed = 0;
    step(0);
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
      canvas.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | undefined;
        mat?.dispose();
      });
      renderer.dispose();
    },
  };
}
