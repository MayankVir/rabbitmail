"use client";

import Link from "next/link";
import { motion, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { ArrowRightIcon, BookOpenIcon } from "lucide-react";
import { DOCS_URL } from "@/components/landing/constants";
import { Sky } from "./sky";
import { InboxDemo } from "./inbox-demo";
import { EASE } from "./motion";

const rise = (delay: number) => ({
  initial: { y: 14, opacity: 0, filter: "blur(4px)" },
  animate: { y: 0, opacity: 1, filter: "blur(0px)" },
  transition: { duration: 0.7, ease: EASE, delay },
});

/** Each word slides up from behind its own mask, one after another. */
function Words({ text, start, className }: { text: string; start: number; className?: string }) {
  const words = text.split(" ");
  return (
    <span className={className}>
      {words.map((w, i) => (
        <span key={i} className="-mb-[0.14em] inline-block overflow-hidden pb-[0.14em] align-bottom">
          <motion.span
            className="inline-block origin-bottom-left"
            initial={{ y: "110%", rotate: 3 }}
            animate={{ y: "0%", rotate: 0 }}
            transition={{ duration: 0.85, ease: EASE, delay: start + i * 0.06 }}
          >
            {w}
            {i < words.length - 1 && " "}
          </motion.span>
        </span>
      ))}
    </span>
  );
}

/** A check inside a circle that draws itself in. */
function DrawnCheck({ delay }: { delay: number }) {
  return (
    <svg viewBox="0 0 20 20" className="size-[18px] shrink-0" aria-hidden>
      <motion.circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.7, ease: EASE, delay }} />
      <motion.path
        d="M6.4 10.3 8.9 12.7 13.7 7.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.4, ease: EASE, delay: delay + 0.45 }}
      />
    </svg>
  );
}

/**
 * The one orchestrated moment on the page: the headline slides up word by word, the copy and
 * buttons follow, then the inbox comes up and an envelope flies into it. The sky leans a few pixels
 * away from the pointer and moves slower than the page as you scroll.
 */
export function Hero() {
  const reduce = useReducedMotion();
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const x = useSpring(mx, { stiffness: 50, damping: 18, mass: 0.8 });
  const y = useSpring(my, { stiffness: 50, damping: 18, mass: 0.8 });

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (reduce || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    mx.set(((e.clientX - r.left) / r.width - 0.5) * -18);
    my.set(((e.clientY - r.top) / r.height - 0.5) * -10);
  };
  const onPointerLeave = () => {
    mx.set(0);
    my.set(0);
  };

  return (
    <section className="relative bg-[#a5b0d6] px-5 pt-28 sm:px-8 sm:pt-36" id="top" onPointerMove={onPointerMove} onPointerLeave={onPointerLeave}>
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <motion.div className="absolute inset-0 scale-[1.03]" style={{ x, y }}>
          <Sky fit="width" parallax drift priority position="50% 0%" shade="linear-gradient(180deg, rgba(7,11,22,0.35) 0%, rgba(7,11,22,0) 38%)" />
        </motion.div>
      </div>

      <div className="relative mx-auto grid max-w-6xl items-end gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:gap-14">
        <h1 className="font-wide text-[clamp(2.6rem,6vw,4.4rem)] leading-[1] font-medium tracking-[-0.05em] text-white">
          <Words text="Give every agent" start={0.05} className="block" />
          <Words text="its own inbox" start={0.26} className="block text-white/70" />
        </h1>
        <motion.div {...rise(0.45)} className="lg:pb-2">
          <p className="max-w-md text-[18px] leading-[1.55] text-white/85">
            Your agents send, receive and follow up from real addresses on your own domains. Every reply comes back to the same thread, ready to answer.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="group relative flex h-12 items-center gap-2 overflow-hidden rounded-[11px] bg-ink pr-5 pl-6 text-[15px] font-semibold text-white shadow-[0_0_0_1px_rgba(255,255,255,0.16),0_12px_30px_-12px_rgba(5,10,40,0.8)] transition-[transform,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px hover:bg-ink-soft hover:shadow-[0_0_0_1px_rgba(255,255,255,0.22),0_16px_34px_-12px_rgba(5,10,40,0.85)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              {/* A soft sheen that sweeps across once on hover. */}
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/2 -skew-x-12 bg-gradient-to-r from-transparent via-white/20 to-transparent opacity-0 group-hover:left-[120%] group-hover:opacity-100 group-hover:transition-[left,opacity] group-hover:duration-700 group-hover:ease-[cubic-bezier(0.2,0.7,0.2,1)] motion-reduce:hidden"
              />
              Start free
              <ArrowRightIcon className="size-4 transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:translate-x-1" />
            </Link>
            <a
              href={DOCS_URL}
              className="group flex h-12 items-center gap-2 rounded-[11px] bg-white/95 px-6 text-[15px] font-semibold text-ink transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              <BookOpenIcon className="size-4 text-ink/55 transition-[transform,color] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:-rotate-6 group-hover:text-ink" />
              Read the docs
            </a>
          </div>
          <p className="mt-4 flex items-center gap-2 text-[14px] text-white/70">
            <DrawnCheck delay={1.0} />
            Built for conversations people expect. No cold email, ever.
          </p>
        </motion.div>
      </div>

      <motion.div
        initial={{ y: 36, opacity: 0, scale: 0.985 }}
        animate={{ y: 0, opacity: 1, scale: 1 }}
        transition={{ duration: 0.9, ease: EASE, delay: 0.55 }}
        id="demo"
        className="relative z-20 mx-auto mt-14 -mb-56 max-w-6xl scroll-mt-24 sm:mt-16"
      >
        <InboxDemo startDelay={1300} />
      </motion.div>
    </section>
  );
}
