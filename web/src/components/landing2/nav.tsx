"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRightIcon } from "lucide-react";
import { Logo } from "@/components/logo";
import { useSession } from "@/components/session";
import { cn } from "@/lib/utils";
import { DOCS_URL } from "@/components/landing/constants";
import { EASE } from "./motion";

const LINKS = [
  { href: "#use-cases", label: "Use cases" },
  { href: "#features", label: "Features" },
  { href: "#developers", label: "Developers" },
  { href: "#pricing", label: "Pricing" },
  { href: DOCS_URL, label: "Docs" },
];
const SECTIONS = LINKS.filter((l) => l.href.startsWith("#")).map((l) => l.href.slice(1));

/** Same curve the bar's corners use; matches the reference site's header. */
const CORNER_EASE = "ease-[cubic-bezier(0.2,0.8,0.2,1)]";

function Announcement() {
  return (
    <div className="relative z-50 bg-night px-4 py-2.5 text-center text-[14px] text-white/80">
      <span className="mr-2 rounded-full bg-white px-2 py-0.5 text-[12px] font-semibold text-ink">New</span>
      Send up to 100 messages in one request, from the API or MCP.{" "}
      <a href="/docs#send-several-messages-in-one-request" className="font-medium text-white underline decoration-white/40 underline-offset-4 transition-[text-decoration-color] duration-200 hover:decoration-white">
        See how
      </a>
    </div>
  );
}

/** Which section is under the middle of the screen, so the nav can mark it. */
function useCurrentSection() {
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => seen.set(e.target.id, e.isIntersecting));
        setCurrent(SECTIONS.find((id) => seen.get(id)) ?? null);
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    SECTIONS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
    return () => io.disconnect();
  }, []);
  return current;
}

/**
 * Announcement bar, then a full-width header: links on the left, the logo in the middle, actions on
 * the right. Over the sky it is clear with a hairline; once you scroll a frosted bar fades in behind
 * it, then its lower corners round off. A soft pill grows under the link you point at, and a white
 * pill slides to the section you are reading.
 */
export function Nav() {
  const { session, ready } = useSession();
  const [y, setY] = useState(0);
  const [open, setOpen] = useState(false);
  const current = useCurrentSection();

  useEffect(() => {
    const onScroll = () => setY(window.scrollY);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const solid = y > 12 || open;
  const round = y > 60 && !open;

  const link = cn(
    "relative isolate flex h-[37px] items-center rounded-[10px] px-3 text-[14.5px] font-medium tracking-[-0.01em] transition-colors duration-300",
    "before:absolute before:inset-0 before:-z-10 before:scale-90 before:rounded-[10px] before:opacity-0 before:transition-[opacity,transform] before:duration-200 before:ease-[cubic-bezier(0.2,0.8,0.2,1)] hover:before:scale-100 hover:before:opacity-100 focus-visible:outline-none focus-visible:before:scale-100 focus-visible:before:opacity-100",
    solid ? "text-ink/70 before:bg-ink/[0.05] before:shadow-[inset_0_0_0_1px_rgba(13,19,33,0.06)] hover:text-ink" : "text-white/85 before:bg-white/15 before:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.22)] hover:text-white",
  );

  return (
    <>
      <Announcement />
      <header className="sticky top-0 z-50 -mb-16">
        {/* The bar behind the header: fades in, then rounds its lower corners. */}
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 -z-10 border-b border-ink/[0.08] bg-white/75 backdrop-blur-[16px] backdrop-saturate-[1.4] transition-[opacity,border-radius,box-shadow] duration-[250ms,450ms,450ms]",
            CORNER_EASE,
            solid ? "opacity-100" : "opacity-0",
            round ? "rounded-b-[24px] shadow-[0_14px_30px_-22px_rgba(13,19,33,0.45)] lg:rounded-b-[40px]" : "rounded-b-none shadow-none",
            open && "bg-white",
          )}
        />
        {!solid && <div aria-hidden className="absolute inset-x-0 bottom-0 h-px bg-white/20" />}

        <nav aria-label="Main" className="mx-auto grid h-16 max-w-6xl grid-cols-[1fr_auto] items-center gap-6 px-5 sm:px-8 lg:grid-cols-[1fr_auto_1fr]">
          <ul className="hidden items-center gap-1 lg:-ml-3 lg:flex">
            {LINKS.map((l) => {
              const on = l.href === `#${current}`;
              return (
                <li key={l.label} className="relative">
                  {on && (
                    <motion.span
                      layoutId="nav-current"
                      transition={{ duration: 0.45, ease: EASE }}
                      className={cn("absolute inset-0 rounded-[10px]", solid ? "bg-white shadow-[0_0_0_1px_rgba(13,19,33,0.08),0_4px_10px_-6px_rgba(13,19,33,0.3)]" : "bg-white/20")}
                    />
                  )}
                  <a href={l.href} aria-current={on ? "true" : undefined} className={cn(link, on && (solid ? "text-ink" : "text-white"))}>
                    {l.label}
                  </a>
                </li>
              );
            })}
          </ul>

          <Link href="/landing2" aria-label="RabbitMail home" className="justify-self-start rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-air-blue lg:justify-self-center">
            <Logo className={cn("transition-colors duration-300", solid ? "text-ink" : "text-white")} markClassName={cn("transition-colors duration-300", solid ? "bg-ink text-white" : "bg-white text-ink")} />
          </Link>

          <div className="flex items-center gap-2 justify-self-end">
            {ready && session ? (
              <CtaLink href="/overview" solid={solid}>
                Open console
              </CtaLink>
            ) : (
              <>
                <Link href="/login" className={cn(link, "hidden lg:flex")}>
                  Log in
                </Link>
                <CtaLink href="/signup" solid={solid} className="hidden sm:flex">
                  Start free
                </CtaLink>
              </>
            )}
            <button
              type="button"
              className={cn("relative -mr-2 size-10 rounded-[10px] transition-colors duration-300 lg:hidden", solid ? "text-ink" : "text-white")}
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
            >
              <span className={cn("absolute left-[9px] h-[1.5px] w-[22px] bg-current transition-transform duration-300", CORNER_EASE, open ? "top-[19px] rotate-45" : "top-[15px]")} />
              <span className={cn("absolute left-[9px] h-[1.5px] w-[22px] bg-current transition-transform duration-300", CORNER_EASE, open ? "top-[19px] -rotate-45" : "top-[23px]")} />
            </button>
          </div>
        </nav>

        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.36, ease: [0.2, 0.8, 0.2, 1] }}
              className="overflow-hidden rounded-b-[24px] border-b border-ink/[0.08] bg-white shadow-[0_24px_40px_-28px_rgba(13,19,33,0.5)] lg:hidden"
            >
              <div className="px-3 pt-1 pb-4">
                {LINKS.map((l, i) => (
                  <motion.a
                    key={l.label}
                    href={l.href}
                    onClick={() => setOpen(false)}
                    initial={{ opacity: 0, x: 14 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.36, ease: [0.2, 0.8, 0.2, 1], delay: 0.04 + i * 0.03 }}
                    className="flex h-12 items-center rounded-[12px] px-3 text-[17px] font-medium text-ink/80 active:bg-ink/5"
                  >
                    {l.label}
                  </motion.a>
                ))}
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-ink/10 px-1 pt-4">
                  <Link href={session ? "/overview" : "/login"} className="flex h-12 items-center justify-center rounded-[11px] border border-ink/15 text-ink">
                    {session ? "Console" : "Log in"}
                  </Link>
                  <Link href="/signup" className="flex h-12 items-center justify-center rounded-[11px] bg-ink font-medium text-white">
                    Start free
                  </Link>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>
    </>
  );
}

function CtaLink({ href, solid, className, children }: { href: string; solid: boolean; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={cn(
        "group flex h-10 items-center gap-1.5 rounded-[9px] pr-3.5 pl-4 text-[14.5px] font-semibold tracking-[-0.01em] transition-[transform,background-color,color] duration-200 hover:-translate-y-px active:scale-[0.98]",
        solid ? "bg-ink text-white hover:bg-ink-soft" : "bg-white text-ink hover:bg-white/90",
        className,
      )}
    >
      {children}
      <ArrowRightIcon className="size-4 transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] group-hover:translate-x-0.5" />
    </Link>
  );
}
