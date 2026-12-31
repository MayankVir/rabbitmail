"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MenuIcon, XIcon } from "lucide-react";
import { Logo } from "@/components/logo";
import { useSession } from "@/components/session";
import { cn } from "@/lib/utils";
import { DOCS_URL } from "@/components/landing/constants";

const LINKS = [
  { href: "#demo", label: "Try it" },
  { href: "#use-cases", label: "Use cases" },
  { href: "#features", label: "Features" },
  { href: "#developers", label: "Developers" },
  { href: "#pricing", label: "Pricing" },
  { href: DOCS_URL, label: "Docs" },
];

function Announcement() {
  return (
    <div className="relative z-50 bg-night px-4 py-2.5 text-center text-[14px] text-white/80">
      <span className="mr-2 rounded-full bg-white px-2 py-0.5 text-[12px] font-semibold text-ink">New</span>
      Send up to 100 messages in one request, from the API or MCP.{" "}
      <a href="/docs#send-several-messages-in-one-request" className="font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white">
        See how
      </a>
    </div>
  );
}

/** Announcement bar, then a nav that is clear over the sky and turns into a white bar once you scroll. */
export function Nav() {
  const { session, ready } = useSession();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 80);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const solid = scrolled || open;

  return (
    <>
      <Announcement />
      <header className="sticky top-0 z-50 -mb-[76px] px-3 pt-3 sm:px-6">
        <nav
          aria-label="Main"
          className={cn(
            "mx-auto flex h-16 items-center justify-between rounded-[18px] border px-3 transition-[max-width,background-color,box-shadow,border-color,backdrop-filter] duration-500 ease-[cubic-bezier(0.2,0.7,0.2,1)] sm:px-4",
            solid
              ? "max-w-5xl border-ink/[0.07] bg-white/85 shadow-[0_18px_40px_-26px_rgba(13,19,33,0.45)] backdrop-blur-xl"
              : "max-w-6xl border-transparent bg-transparent shadow-none",
          )}
        >
          <Link href="/landing2" aria-label="RabbitMail home" className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-air-blue">
            <Logo className={cn("transition-colors duration-500", solid ? "text-ink" : "text-white")} markClassName={cn("transition-colors duration-500", solid ? "bg-ink text-white" : "bg-white text-ink")} />
          </Link>
          <ul className="hidden items-center gap-0.5 lg:flex">
            {LINKS.map((l) => (
              <li key={l.label}>
                <a
                  href={l.href}
                  className={cn(
                    "rounded-[10px] px-3 py-2 text-[15px] transition-colors duration-300",
                    solid ? "text-ink/65 hover:bg-ink/5 hover:text-ink" : "text-white/80 hover:bg-white/10 hover:text-white",
                  )}
                >
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
          <div className="hidden items-center gap-2 lg:flex">
            {ready && session ? (
              <Link href="/overview" className={cn("rounded-[11px] px-4 py-2.5 text-[15px] font-semibold transition-[transform,background-color,color] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px", solid ? "bg-ink text-white" : "bg-white text-ink")}>
                Open console
              </Link>
            ) : (
              <>
                <Link href="/login" className={cn("rounded-[11px] px-3 py-2.5 text-[15px] transition-colors duration-300", solid ? "text-ink/70 hover:text-ink" : "text-white/85 hover:text-white")}>
                  Log in
                </Link>
                <Link href="/signup" className={cn("rounded-[11px] px-4 py-2.5 text-[15px] font-semibold transition-[transform,background-color,color] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] hover:-translate-y-px", solid ? "bg-ink text-white" : "bg-white text-ink")}>
                  Start free
                </Link>
              </>
            )}
          </div>
          <button
            type="button"
            className={cn("flex size-10 items-center justify-center rounded-[11px] lg:hidden", solid ? "text-ink" : "text-white")}
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <XIcon className="size-5" /> : <MenuIcon className="size-5" />}
          </button>
        </nav>
        <AnimatePresence>
          {open && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.28, ease: [0.2, 0.7, 0.2, 1] }}
              className="mx-auto mt-2 max-w-6xl rounded-[18px] border border-ink/10 bg-white p-2 shadow-xl lg:hidden"
            >
              {LINKS.map((l) => (
                <a key={l.label} href={l.href} onClick={() => setOpen(false)} className="block rounded-[12px] px-4 py-3 text-ink/80 hover:bg-ink/5">
                  {l.label}
                </a>
              ))}
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-ink/10 pt-2">
                <Link href={session ? "/overview" : "/login"} className="rounded-[12px] border border-ink/15 px-4 py-3 text-center text-ink">
                  {session ? "Console" : "Log in"}
                </Link>
                <Link href="/signup" className="rounded-[12px] bg-ink px-4 py-3 text-center font-medium text-white">
                  Start free
                </Link>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>
    </>
  );
}
