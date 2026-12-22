"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { HeroFrame } from "./hero-frame";
import type { ParticleScene } from "./particles-scene";

/* Hero 3: thousands of dots that form an envelope, an @, then a grid of inboxes. */

const LABELS = [
  ["01", "An inbox for your agent"],
  ["02", "Its own address on your domain"],
  ["03", "As many inboxes as you need"],
] as const;

export function HeroParticles() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [shape, setShape] = useState(0);

  useEffect(() => {
    let disposed = false;
    let scene: ParticleScene | null = null;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const family = getComputedStyle(document.documentElement).getPropertyValue("--font-sora").trim() || "sans-serif";
    Promise.all([import("./particles-scene"), document.fonts.load(`600 100px ${family}`).catch(() => null)])
      .then(([{ createParticleScene }]) => {
        if (disposed || !canvas.current) return;
        scene = createParticleScene(canvas.current, { reducedMotion, font: family, onShape: setShape });
      })
      .catch(() => setFailed(true));
    return () => {
      disposed = true;
      scene?.dispose();
    };
  }, []);

  return (
    <HeroFrame
      backdrop={<div className="pointer-events-none absolute top-1/2 right-0 size-[760px] -translate-y-1/2 rounded-full bg-air-blue/[0.16] blur-[160px]" aria-hidden />}
    >
      <div className="relative mx-auto aspect-square w-full max-w-[600px]">
        {!failed && <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden />}
      </div>
      <div className="mx-auto -mt-2 flex max-w-[600px] items-center justify-between gap-6 px-2">
        <div className="relative h-6 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={shape}
              initial={{ y: 22, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -22, opacity: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-0 flex items-center gap-3 text-[14px] text-white/70"
            >
              <span className="font-mono text-[12px] text-[#9fb3ff]">{LABELS[shape][0]}</span>
              {LABELS[shape][1]}
            </motion.p>
          </AnimatePresence>
        </div>
        <div className="flex gap-1.5" aria-hidden>
          {LABELS.map((_, i) => (
            <span key={i} className={cn("h-1 rounded-full transition-all duration-500", i === shape ? "w-6 bg-[#7d97ff]" : "w-1.5 bg-white/20")} />
          ))}
        </div>
      </div>
    </HeroFrame>
  );
}
