"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ArrowRightIcon, BanIcon, BotIcon, UserIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { DOCS_URL } from "./constants";
import { Magnetic } from "./interactions";

gsap.registerPlugin(useGSAP);

/*
 * A layered hero: a quiet grid of agents and people that light up as they talk, a wireframe
 * horizon with inbox addresses drifting across it, and a centrepiece (passed as children).
 */

function subscribeReduced(cb: () => void) {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
export const useReducedMotion = () =>
  useSyncExternalStore(subscribeReduced, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);

/* ---------------- background grid of agents and people ---------------- */

const COLS = 20;
const ROWS = 18; // enough 68px rows for tall screens; extra rows are clipped

function IconGrid() {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<Map<number, number>>(new Map());

  // A few cells light at a time, as if an agent and a person were trading messages.
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => {
      setLit((prev) => {
        const next = new Map<number, number>();
        const now = Date.now();
        prev.forEach((t, k) => now - t < 2600 && next.set(k, t));
        const a = Math.floor(Math.random() * COLS * ROWS);
        next.set(a, now);
        if (Math.random() < 0.6) next.set((a + 1 + Math.floor(Math.random() * 6)) % (COLS * ROWS), now);
        return next;
      });
    }, 420);
    return () => clearInterval(id);
  }, [reduced]);

  // The cursor warms the icons around it.
  useEffect(() => {
    const el = ref.current;
    if (!el || reduced || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const cells = Array.from(el.querySelectorAll<HTMLElement>("[data-cell]"));
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        for (const c of cells) {
          const r = c.getBoundingClientRect();
          const d = Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY);
          c.style.setProperty("--hot", String(Math.max(0, 1 - d / 170)));
        }
      });
    };
    window.addEventListener("pointermove", move);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
    };
  }, [reduced]);

  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-0 grid content-start overflow-hidden [mask-image:radial-gradient(ellipse_70%_55%_at_50%_40%,transparent_20%,black_62%,rgba(0,0,0,0.35)_100%)]"
      style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))`, gridAutoRows: "68px" }}
    >
      {Array.from({ length: COLS * ROWS }, (_, i) => {
        const agent = (i * 7 + Math.floor(i / COLS)) % 3 !== 0;
        const on = lit.has(i);
        const Icon = agent ? BotIcon : UserIcon;
        return (
          <span key={i} data-cell className="relative flex items-center justify-center [--hot:0]">
            <Icon
              className={cn(
                "size-[18px] transition-[color,opacity,transform] duration-700",
                on ? (agent ? "scale-110 text-[#7d97ff] opacity-100" : "scale-110 text-white opacity-90") : "text-white opacity-[calc(0.07+var(--hot)*0.4)]",
              )}
              strokeWidth={1.6}
            />
            {on && <span className="absolute size-8 animate-ping rounded-full bg-air-blue/20 [animation-iteration-count:1] [animation-fill-mode:forwards]" />}
          </span>
        );
      })}
    </div>
  );
}

/* ---------------- wireframe horizon with drifting inbox labels ---------------- */

const LABELS = [
  "maya@acme.io",
  "support@northwind.com",
  "billing@bakery.site",
  "agent-7@studio.dev",
  "hello@clinic.care",
  "ops@fleet.app",
  "sam@acme.io",
  "jobs@hireloop.co",
];

function Horizon() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-geist-mono").trim() || "monospace";
    let w = 0, h = 0, dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio, 2);
      w = c.clientWidth;
      h = c.clientHeight;
      c.width = w * dpr;
      c.height = h * dpr;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(c);

    const dots = LABELS.map((label, i) => ({ label, lon: (i / LABELS.length) * Math.PI * 2, lat: 0.25 + ((i * 0.37) % 0.55), speed: 0.05 + (i % 3) * 0.02 }));
    const tilt = { x: 0, tx: 0 };
    const onMove = (e: PointerEvent) => (tilt.tx = (e.clientX / window.innerWidth - 0.5) * 0.5);
    if (!reduced) window.addEventListener("pointermove", onMove);

    let rot = 0;
    let raf = 0;
    let last = performance.now();
    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(c);

    const draw = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!reduced) rot += dt * 0.06;
      tilt.x += (tilt.tx - tilt.x) * 0.04;
      const R = Math.min(w * 0.62, h * 1.5);
      const cx = w / 2;
      const cy = h + R * 0.42; // only the top cap shows
      const tiltX = 0.42; // camera looks slightly down on the sphere
      const project = (lat: number, lon: number) => {
        const x = Math.cos(lat) * Math.sin(lon + rot + tilt.x);
        const y = Math.sin(lat);
        const z = Math.cos(lat) * Math.cos(lon + rot + tilt.x);
        const y2 = y * Math.cos(tiltX) - z * Math.sin(tiltX);
        const z2 = y * Math.sin(tiltX) + z * Math.cos(tiltX);
        return { x: cx + x * R, y: cy - y2 * R, z: z2 };
      };

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;

      // parallels
      for (let i = 1; i < 9; i++) {
        const lat = (i / 9) * (Math.PI / 2);
        ctx.beginPath();
        for (let k = 0; k <= 96; k++) {
          const p = project(lat, (k / 96) * Math.PI * 2);
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = "rgba(159,179,255,0.13)";
        ctx.stroke();
      }
      // meridians, brighter in front
      for (let m = 0; m < 24; m++) {
        const lon = (m / 24) * Math.PI * 2;
        const front = project(0.4, lon).z;
        ctx.beginPath();
        for (let k = 0; k <= 40; k++) {
          const p = project((k / 40) * (Math.PI / 2), lon);
          if (k === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = `rgba(159,179,255,${0.05 + Math.max(0, front) * 0.14})`;
        ctx.stroke();
      }

      // inbox labels riding the surface
      ctx.font = `12px ${mono}`;
      for (const d of dots) {
        if (!reduced) d.lon += dt * d.speed * 0.4;
        const p = project(d.lat, d.lon);
        if (p.z < 0.05 || p.y > h - 6) continue;
        const a = Math.min(1, p.z * 1.6);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(125,151,255,${a})`;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7 + Math.sin(now / 400 + d.lon * 5) * 2, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(125,151,255,${a * 0.35})`;
        ctx.stroke();
        ctx.fillStyle = `rgba(230,235,255,${a * 0.75})`;
        ctx.fillText(d.label, p.x + 12, p.y + 4);
      }
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (visible && !document.hidden) draw(now);
    };
    if (reduced) draw(performance.now());
    else raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, [reduced]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[58%] w-full [mask-image:linear-gradient(to_bottom,black_55%,transparent)]"
    />
  );
}

/* ---------------- the stage ---------------- */

export function HeroStage({ children }: { children: React.ReactNode }) {
  const root = useRef<HTMLElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline({ defaults: { ease: "expo.out" } })
          .from(".hero-line", { yPercent: 110, duration: 1.2, stagger: 0.08 })
          .from(".hero-fade", { autoAlpha: 0, y: 14, duration: 0.9, stagger: 0.07 }, "-=0.85")
          .from(".hero-piece", { autoAlpha: 0, y: 90, duration: 1.5, ease: "expo.out" }, 0.35);
      });
    },
    { scope: root },
  );

  return (
    <section ref={root} className="relative flex min-h-svh flex-col overflow-hidden bg-night text-white" aria-label="RabbitMail">
      <IconGrid />
      <Horizon />
      <div className="pointer-events-none absolute top-[-30%] left-1/2 size-[900px] -translate-x-1/2 rounded-full bg-air-blue/[0.14] blur-[160px]" aria-hidden />

      <div className="relative mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-5 pt-28 pb-10 sm:px-8 sm:pt-32">
        <div className="grid items-end gap-8 lg:grid-cols-[1.25fr_1fr] lg:gap-16">
          <h1 className="font-wide text-[clamp(2.6rem,6vw,5.4rem)] leading-[1.02] font-semibold tracking-[-0.035em]">
            <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">Inboxes for</span></span>
            <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block text-[#aebcff]">AI agents.</span></span>
          </h1>
          <div className="lg:pb-3">
            <p className="hero-fade max-w-sm text-[17px] leading-relaxed text-white/70">
              Give every agent its own inbox on your domain. It sends, receives, keeps its threads and tells your agent when someone replies.
            </p>
            <div className="hero-fade mt-6 flex flex-wrap items-center gap-3">
              <Magnetic>
                <Link href="/signup" className="group inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-[15px] font-semibold text-ink transition-transform active:scale-[0.97]">
                  Start free <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
                </Link>
              </Magnetic>
              <a href={DOCS_URL} className="rounded-xl border border-white/20 px-5 py-3 text-[15px] font-medium text-white transition-colors hover:border-white/45">
                Read the docs
              </a>
            </div>
            <p className="hero-fade mt-5 flex items-center gap-2 text-[12.5px] text-white/40">
              <BanIcon className="size-3.5" /> Built for conversations. Cold email is not allowed.
            </p>
          </div>
        </div>

        <div className="hero-piece relative mt-14 flex justify-center pb-16 sm:mt-[clamp(4rem,9vh,8rem)] sm:pb-20">{children}</div>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-night to-transparent" aria-hidden />
    </section>
  );
}

/* ---------------- typed, cycling API call ---------------- */

export function useTypedCycle(lines: string[], reduced: boolean, holdMs = 2400) {
  const [i, setI] = useState(0);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const full = lines[i].length;
    const t = n < full ? setTimeout(() => setN(n + 1), 28) : setTimeout(() => { setI((i + 1) % lines.length); setN(0); }, holdMs);
    return () => clearTimeout(t);
  }, [i, n, lines, reduced, holdMs]);
  return reduced ? lines[0] : lines[i].slice(0, n);
}
