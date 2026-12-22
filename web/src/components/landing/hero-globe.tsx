"use client";

import { useEffect, useRef, useState } from "react";
import { HeroFrame } from "./hero-frame";
import type { GlobeScene } from "./globe-scene";

/* Hero 2: a dotted globe with conversations arcing between agent inboxes and people. */

export function HeroGlobe() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let scene: GlobeScene | null = null;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    import("./globe-scene")
      .then(({ createGlobeScene }) => {
        if (disposed || !canvas.current) return;
        scene = createGlobeScene(canvas.current, { reducedMotion });
      })
      .catch(() => setFailed(true));
    return () => {
      disposed = true;
      scene?.dispose();
    };
  }, []);

  return (
    <HeroFrame
      backdrop={<div className="pointer-events-none absolute top-1/2 right-[-5%] size-[900px] -translate-y-1/2 rounded-full bg-air-blue/20 blur-[170px]" aria-hidden />}
    >
      <div className="relative mx-auto aspect-square w-full max-w-[640px] lg:-mr-6 lg:max-w-none">
        {!failed && <canvas ref={canvas} className="absolute inset-0 size-full touch-pan-y" aria-hidden />}
        <div className="pointer-events-none absolute top-[14%] left-[2%] flex items-center gap-2 rounded-full border border-white/10 bg-night/70 px-3 py-1.5 text-[12px] text-white/75 backdrop-blur [animation:rm-float_6s_ease-in-out_infinite]">
          <span className="size-2 rounded-full bg-[#7d97ff]" /> agent inbox
        </div>
        <div className="pointer-events-none absolute right-[4%] bottom-[16%] flex items-center gap-2 rounded-full border border-white/10 bg-night/70 px-3 py-1.5 text-[12px] text-white/75 backdrop-blur [animation:rm-float_7s_ease-in-out_-2s_infinite]">
          <span className="size-2 rounded-full bg-white" /> a person replies
        </div>
      </div>
    </HeroFrame>
  );
}
