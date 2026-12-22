"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { ArrowUpRightIcon } from "lucide-react";
import type { EnvelopeField } from "./envelope-field";
import { DOCS_URL } from "./constants";
import { Magnetic } from "./interactions";

gsap.registerPlugin(ScrollTrigger, useGSAP);

/**
 * Full-screen night hero. The envelope river (three.js) loads after first paint; scrolling pins the
 * hero and files the river into a wall of inboxes while the headline changes.
 */
export function Hero() {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<EnvelopeField | null>(null);
  const progress = useRef(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    import("./envelope-field")
      .then(({ createEnvelopeField }) => {
        if (disposed || !canvas.current) return;
        field.current = createEnvelopeField(canvas.current, { reducedMotion, initialProgress: progress.current });
      })
      .catch(() => setFailed(true));
    return () => {
      disposed = true;
      field.current?.dispose();
      field.current = null;
    };
  }, []);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline({ defaults: { ease: "expo.out" } })
          .from(".hero-line", { yPercent: 110, duration: 1.3, stagger: 0.09 })
          .from(".hero-fade", { autoAlpha: 0, y: 18, duration: 1, stagger: 0.08 }, "-=0.9");

        const proxy = { p: 0 };
        const tl = gsap.timeline({
          scrollTrigger: { trigger: root.current, start: "top top", end: "+=140%", pin: true, scrub: 0.8, anticipatePin: 1 },
        });
        tl.to(proxy, {
          p: 1,
          ease: "none",
          duration: 1,
          onUpdate: () => {
            progress.current = proxy.p;
            field.current?.setProgress(proxy.p);
          },
        }, 0)
          .to(".hero-a", { autoAlpha: 0, y: -60, duration: 0.28, ease: "power2.in" }, 0.08)
          .fromTo(".hero-b", { autoAlpha: 0, y: 50 }, { autoAlpha: 1, y: 0, duration: 0.3, ease: "power2.out" }, 0.62);
      });
    },
    { scope: root },
  );

  return (
    <section ref={root} className="relative h-svh min-h-[640px] overflow-hidden bg-night text-white" aria-label="RabbitMail">
      {!failed && <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden />}
      {/* Keeps the headline readable over the moving envelopes. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_62%_70%_at_14%_58%,rgba(7,11,22,0.96),rgba(7,11,22,0.8)_40%,rgba(7,11,22,0.25)_68%,transparent_85%)]" aria-hidden />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-night to-transparent" aria-hidden />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-night to-transparent" aria-hidden />

      <div className="hero-a relative mx-auto flex h-full max-w-7xl flex-col justify-start px-5 pt-28 sm:px-8 md:justify-center md:pt-16">
        <a
          href="#mcp"
          className="hero-fade inline-flex w-fit items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] py-1 pr-3 pl-1 text-[13px] text-white/80 backdrop-blur transition-colors hover:border-white/30"
        >
          <span className="rounded-full bg-air-blue px-2 py-0.5 text-[11px] font-semibold text-white">MCP</span>
          39 tools for Claude, ChatGPT and Cursor
          <ArrowUpRightIcon className="size-3.5" />
        </a>
        <h1 className="font-wide mt-7 max-w-[15ch] text-[clamp(2.5rem,6.2vw,5.6rem)] leading-[1.03] font-semibold tracking-[-0.035em]">
          <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">Give every</span></span>
          <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">agent its</span></span>
          <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">own inbox.</span></span>
        </h1>
        <p className="hero-fade mt-7 max-w-[34rem] text-[18px] leading-relaxed text-white/70">
          RabbitMail gives AI agents real inboxes on your own domains. Each inbox has its own address and threads, and tells your agent the moment someone replies.
        </p>
        <div className="hero-fade mt-9 flex flex-wrap items-center gap-3">
          <Magnetic>
          <Link
            href="/signup"
            className="group relative overflow-hidden rounded-xl bg-white px-6 py-3.5 text-[16px] font-semibold text-ink transition-transform hover:-translate-y-0.5 active:scale-[0.97]"
          >
            Create your first inbox
          </Link>
          </Magnetic>
          <Magnetic>
          <a href={DOCS_URL} className="rounded-xl border border-white/20 px-6 py-3.5 text-[16px] font-medium text-white transition-colors hover:border-white/45 hover:bg-white/[0.04]">
            Read the docs
          </a>
          </Magnetic>
        </div>
      </div>

      <div className="hero-b invisible absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_55%_45%_at_50%_50%,rgba(7,11,22,0.9),transparent_75%)]" aria-hidden />
        <p className="relative font-mono text-[14px] text-[#9fb3ff]">POST /v0/inboxes</p>
        <h2 className="font-wide relative mt-5 max-w-[17ch] text-[clamp(2.1rem,5.2vw,4.6rem)] leading-[1.04] font-semibold tracking-[-0.03em] text-white">
          One request makes an inbox. Make ten thousand.
        </h2>
        <p className="relative mt-6 max-w-lg text-[17px] leading-relaxed text-white/70">
          Each one is a real address on a domain you own. It sends, receives and keeps its own threads.
        </p>
      </div>
    </section>
  );
}
