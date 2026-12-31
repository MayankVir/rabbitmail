"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { DOCS_URL } from "@/components/landing/constants";
import { Cloud } from "./sky";
import { InboxDemo } from "./inbox-demo";

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * The one orchestrated moment on the page: the headline rises, clouds drift in from the edges,
 * the inbox comes up, and an envelope flies into it.
 */
export function Hero() {
  return (
    <section className="sky relative z-10 px-5 pt-28 sm:px-8 sm:pt-36" id="top">
      {/* Clouds sit in their own clipped layer so the demo can hang over the section below. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
        <motion.div className="absolute inset-0" initial={{ x: -120, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 1.4, ease: EASE, delay: 0.25 }}>
          <Cloud shape="tall" bob className="top-[470px] -left-[260px] w-[380px] sm:-left-[250px] sm:w-[420px]" />
        </motion.div>
        <motion.div className="absolute inset-0" initial={{ x: 140, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 1.4, ease: EASE, delay: 0.35 }}>
          <Cloud shape="wide" bob className="top-[440px] -right-[270px] w-[380px] [animation-delay:-5s] sm:-right-[250px] sm:w-[440px]" />
        </motion.div>
        <motion.div className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1.6, delay: 0.5 }}>
          <Cloud shape="small" bob className="top-[130px] left-[34%] hidden w-[120px] [animation-delay:-9s] lg:block" />
          {/* A bank of clouds along the bottom of the sky, behind the inbox. */}
          <Cloud shape="wide" className="bottom-[-70px] -left-20 hidden w-[520px] sm:block" />
          <Cloud shape="tall" tone="mist" className="bottom-[-110px] left-[22%] hidden w-[560px] sm:block" />
          <Cloud shape="wide" tone="mist" className="right-[18%] bottom-[-90px] hidden w-[500px] sm:block" />
          <Cloud shape="tall" className="-right-24 bottom-[-60px] hidden w-[520px] sm:block" />
        </motion.div>
      </div>

      <div className="relative mx-auto grid max-w-6xl items-end gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:gap-14">
        <h1 className="font-wide text-[clamp(2.6rem,6vw,4.4rem)] leading-[1] font-medium tracking-[-0.05em] text-white">
          <motion.span className="block" initial={{ y: 28, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.9, ease: EASE }}>
            Give every agent
          </motion.span>
          <motion.span className="block text-white/70" initial={{ y: 28, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.9, ease: EASE, delay: 0.1 }}>
            its own inbox
          </motion.span>
        </h1>
        <motion.div initial={{ y: 18, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.9, ease: EASE, delay: 0.25 }} className="lg:pb-2">
          <p className="max-w-md text-[18px] leading-[1.55] text-white/85">
            Your agents send, receive and follow up from real addresses on your own domains. Every reply comes back to the same thread, ready to answer.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="flex h-12 items-center rounded-[11px] bg-ink px-6 text-[15px] font-semibold text-white shadow-[0_0_0_1px_rgba(255,255,255,0.18),0_12px_30px_-12px_rgba(5,10,40,0.8)] transition-transform hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              Start free
            </Link>
            <a
              href={DOCS_URL}
              className="flex h-12 items-center rounded-[11px] bg-white px-6 text-[15px] font-semibold text-ink transition-transform hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98]"
            >
              Read the docs
            </a>
          </div>
          <p className="mt-4 text-[14px] text-white/70">Built for conversations people expect. No cold email, ever.</p>
        </motion.div>
      </div>

      <motion.div
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 1, ease: EASE, delay: 0.45 }}
        id="demo"
        className="relative mx-auto mt-14 -mb-56 max-w-6xl scroll-mt-24 sm:mt-16"
      >
        <InboxDemo startDelay={1400} />
      </motion.div>
    </section>
  );
}
