"use client";

import Image from "next/image";
import { useRef } from "react";
import { motion, useReducedMotion, useScroll, useTransform } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * The painted sky (public/landing2/sky.webp, generated from fractal noise in the RabbitMail blues)
 * with a fine grain on top. `parallax` lets the picture move a little slower than the page, and
 * `drift` adds a very slow sideways movement, the way the clouds drift on the reference sites.
 */
export function Sky({
  className,
  position = "50% 30%",
  parallax = false,
  drift = false,
  priority = false,
  shade,
  fit = "cover",
}: {
  className?: string;
  position?: string;
  parallax?: boolean;
  drift?: boolean;
  priority?: boolean;
  /** A gradient laid over the picture to keep text readable. */
  shade?: string;
  /** "cover" fills the box; "width" keeps the whole picture at page width from the top and lets
   * its foot melt into the hero's haze colour, so the cloud bank is seen rather than cropped. */
  fit?: "cover" | "width";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const y = useTransform(scrollYProgress, [0, 1], ["0%", "18%"]);

  return (
    <div ref={ref} className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)} aria-hidden>
      {fit === "width" ? (
        <motion.div className="absolute inset-x-0 top-0" style={parallax && !reduce ? { y } : undefined}>
          <div
            className={cn("relative -mx-[3%] aspect-[16/10] min-h-[760px] sm:min-h-[820px]", drift && "rm-drift")}
            style={{ maskImage: "linear-gradient(180deg, #000 62%, transparent 98%)", WebkitMaskImage: "linear-gradient(180deg, #000 62%, transparent 98%)" }}
          >
            <Image src="/landing2/sky.webp" alt="" fill loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} sizes="106vw" className="object-cover" style={{ objectPosition: position }} />
          </div>
        </motion.div>
      ) : (
        <motion.div className="absolute -inset-x-[4%] -top-[6%] -bottom-[14%]" style={parallax && !reduce ? { y } : undefined}>
          <div className={cn("absolute inset-0", drift && "rm-drift")}>
            <Image src="/landing2/sky.webp" alt="" fill loading={priority ? "eager" : "lazy"} fetchPriority={priority ? "high" : "auto"} sizes="100vw" className="object-cover" style={{ objectPosition: position }} />
          </div>
        </motion.div>
      )}
      {shade && <div className="absolute inset-0" style={{ background: shade }} />}
      <div className="grain absolute inset-0" />
    </div>
  );
}

/** A plain white envelope with the flap drawn in. */
export function Envelope({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 72 48" className={cn("drop-shadow-[0_14px_18px_rgba(10,20,70,0.35)]", className)} aria-hidden>
      <rect x="1" y="1" width="70" height="46" rx="6" fill="#fff" />
      <path d="M7 9 36 29 65 9" fill="none" stroke="#d3d8e4" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
