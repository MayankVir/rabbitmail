"use client";

/**
 * Small interaction primitives for the landing page. Every one does nothing under reduced motion
 * and nothing on touch-only devices where there is no cursor to follow.
 */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

function prefersReduced() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function hasHover() {
  return typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** True once the element has scrolled into view (and stays true). */
export function useInView<T extends Element>(margin = "0px 0px -15% 0px") {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [margin]);
  return [ref, inView] as const;
}

/** Pulls its child a few pixels toward the cursor while hovered, then springs back. */
export function Magnetic({ children, strength = 0.28, className }: { children: React.ReactNode; strength?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReduced() || !hasHover()) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - (r.left + r.width / 2)) * strength;
      const y = (e.clientY - (r.top + r.height / 2)) * strength;
      el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };
    const leave = () => (el.style.transform = "translate3d(0,0,0)");
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
    };
  }, [strength]);
  return (
    <span ref={ref} className={cn("inline-flex transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform", className)}>
      {children}
    </span>
  );
}

/**
 * A card with a soft light that follows the cursor, and an optional few degrees of tilt.
 * The light is a CSS radial gradient positioned by --mx / --my.
 */
export function Spotlight({
  children,
  className,
  tilt = 0,
  tone = "light",
}: {
  children: React.ReactNode;
  className?: string;
  tilt?: number;
  tone?: "light" | "dark";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReduced() || !hasHover()) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width;
        const py = (e.clientY - r.top) / r.height;
        el.style.setProperty("--mx", `${px * 100}%`);
        el.style.setProperty("--my", `${py * 100}%`);
        el.style.setProperty("--spot", "1");
        if (tilt) el.style.transform = `perspective(1100px) rotateX(${(0.5 - py) * tilt}deg) rotateY(${(px - 0.5) * tilt}deg)`;
      });
    };
    const leave = () => {
      cancelAnimationFrame(raf);
      el.style.setProperty("--spot", "0");
      el.style.transform = "";
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
    };
  }, [tilt]);
  return (
    <div
      ref={ref}
      className={cn(
        "group/spot relative transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] [--spot:0]",
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-0 rounded-[inherit] opacity-[var(--spot)] transition-opacity duration-300"
        style={{
          background:
            tone === "dark"
              ? "radial-gradient(420px circle at var(--mx, 50%) var(--my, 50%), rgba(91,123,255,0.22), transparent 60%)"
              : "radial-gradient(380px circle at var(--mx, 50%) var(--my, 50%), rgba(33,67,214,0.08), transparent 65%)",
        }}
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}

/**
 * A headline whose words rise into place once it scrolls into view.
 * Renders plain text for screen readers; the animated words are hidden from them.
 */
export function RevealText({ text, className, as: Tag = "h2" }: { text: string; className?: string; as?: "h1" | "h2" | "h3" | "p" }) {
  const [ref, inView] = useInView<HTMLHeadingElement>();
  const words = text.split(" ");
  return (
    <Tag ref={ref} className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden className="reveal-words" data-in={inView || undefined}>
        {words.map((w, i) => (
          <span key={i}>
            <span className="inline-block overflow-hidden pb-[0.08em] align-bottom">
              <span className="reveal-word inline-block" style={{ transitionDelay: `${i * 45}ms` }}>
                {w}
              </span>
            </span>
            {i < words.length - 1 ? " " : ""}
          </span>
        ))}
      </span>
    </Tag>
  );
}
