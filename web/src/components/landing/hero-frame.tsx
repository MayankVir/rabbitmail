"use client";

import Link from "next/link";
import { useRef } from "react";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import { ArrowUpRightIcon, BanIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { DOCS_URL } from "./constants";
import { Magnetic } from "./interactions";

gsap.registerPlugin(useGSAP);

/**
 * Shared layout for the alternative heroes: the headline on the left, a visual on the right
 * (below the copy on phones). `backdrop` is painted behind everything.
 */
export function HeroFrame({ children, backdrop, visualClassName }: { children: React.ReactNode; backdrop?: React.ReactNode; visualClassName?: string }) {
  const root = useRef<HTMLElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline({ defaults: { ease: "expo.out" } })
          .from(".hero-line", { yPercent: 110, duration: 1.3, stagger: 0.09 })
          .from(".hero-fade", { autoAlpha: 0, y: 18, duration: 1, stagger: 0.08 }, "-=0.9")
          .from(".hero-visual", { autoAlpha: 0, y: 40, scale: 0.97, duration: 1.4 }, 0.25);
      });
    },
    { scope: root },
  );

  return (
    <section ref={root} className="relative overflow-hidden bg-night text-white" aria-label="RabbitMail">
      {backdrop}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-night to-transparent" aria-hidden />
      <div className="relative mx-auto grid min-h-svh max-w-7xl items-center gap-12 px-5 pt-28 pb-20 sm:px-8 lg:grid-cols-[1fr_1.05fr] lg:gap-8 lg:pt-24 lg:pb-16">
        <div>
          <a
            href="#mcp"
            className="hero-fade inline-flex w-fit items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] py-1 pr-3 pl-1 text-[13px] text-white/80 backdrop-blur transition-colors hover:border-white/30"
          >
            <span className="rounded-full bg-air-blue px-2 py-0.5 text-[11px] font-semibold text-white">MCP</span>
            39 tools for Claude, ChatGPT and Cursor
            <ArrowUpRightIcon className="size-3.5" />
          </a>
          <h1 className="font-wide mt-7 max-w-[13ch] text-[clamp(2.5rem,5.6vw,5.2rem)] leading-[1.03] font-semibold tracking-[-0.035em]">
            <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">Give every</span></span>
            <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">agent its</span></span>
            <span className="block overflow-hidden pb-[0.06em]"><span className="hero-line block">own inbox.</span></span>
          </h1>
          <p className="hero-fade mt-7 max-w-[32rem] text-[18px] leading-relaxed text-white/70">
            RabbitMail gives AI agents real inboxes on your own domains. Each inbox has its own address and threads, and tells your agent the moment someone replies.
          </p>
          <div className="hero-fade mt-9 flex flex-wrap items-center gap-3">
            <Magnetic>
              <Link href="/signup" className="rounded-xl bg-white px-6 py-3.5 text-[16px] font-semibold text-ink transition-transform hover:-translate-y-0.5 active:scale-[0.97]">
                Create your first inbox
              </Link>
            </Magnetic>
            <Magnetic>
              <a href={DOCS_URL} className="rounded-xl border border-white/20 px-6 py-3.5 text-[16px] font-medium text-white transition-colors hover:border-white/45 hover:bg-white/[0.04]">
                Read the docs
              </a>
            </Magnetic>
          </div>
          <p className="hero-fade mt-8 flex items-center gap-2 text-[13px] text-white/45">
            <BanIcon className="size-3.5" /> Built for conversations. Cold email is not allowed.
          </p>
        </div>
        <div className={cn("hero-visual relative", visualClassName)}>{children}</div>
      </div>
    </section>
  );
}
