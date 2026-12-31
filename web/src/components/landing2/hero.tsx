"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { DOCS_URL } from "@/components/landing/constants";
import { Sky } from "./sky";
import { InboxDemo } from "./inbox-demo";
import { EASE } from "./motion";

const rise = (delay: number) => ({
  initial: { y: 14, opacity: 0 },
  animate: { y: 0, opacity: 1 },
  transition: { duration: 0.6, ease: EASE, delay },
});

/**
 * The one orchestrated moment on the page: the headline and copy rise in, the inbox comes up,
 * and an envelope flies into it. The sky behind moves slower than the page as you scroll.
 */
export function Hero() {
  return (
    <section className="relative bg-[#a5b0d6] px-5 pt-28 sm:px-8 sm:pt-36" id="top">
      <Sky fit="width" parallax drift priority position="50% 0%" shade="linear-gradient(180deg, rgba(7,11,22,0.35) 0%, rgba(7,11,22,0) 38%)" />

      <div className="relative mx-auto grid max-w-6xl items-end gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:gap-14">
        <h1 className="font-wide text-[clamp(2.6rem,6vw,4.4rem)] leading-[1] font-medium tracking-[-0.05em] text-white">
          <motion.span className="block" {...rise(0.05)}>
            Give every agent
          </motion.span>
          <motion.span className="block text-white/70" {...rise(0.12)}>
            its own inbox
          </motion.span>
        </h1>
        <motion.div {...rise(0.22)} className="lg:pb-2">
          <p className="max-w-md text-[18px] leading-[1.55] text-white/85">
            Your agents send, receive and follow up from real addresses on your own domains. Every reply comes back to the same thread, ready to answer.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="flex h-12 items-center rounded-[11px] bg-ink px-6 text-[15px] font-semibold text-white shadow-[0_0_0_1px_rgba(255,255,255,0.16),0_12px_30px_-12px_rgba(5,10,40,0.8)] transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px hover:bg-ink-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              Start free
            </Link>
            <a
              href={DOCS_URL}
              className="flex h-12 items-center rounded-[11px] bg-white/95 px-6 text-[15px] font-semibold text-ink transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              Read the docs
            </a>
          </div>
          <p className="mt-4 text-[14px] text-white/70">Built for conversations people expect. No cold email, ever.</p>
        </motion.div>
      </div>

      <motion.div
        initial={{ y: 28, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.8, ease: EASE, delay: 0.35 }}
        id="demo"
        className="relative z-20 mx-auto mt-14 -mb-56 max-w-6xl scroll-mt-24 sm:mt-16"
      >
        <InboxDemo startDelay={1100} />
      </motion.div>
    </section>
  );
}
