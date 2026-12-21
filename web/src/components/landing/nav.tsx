"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MenuIcon, RabbitIcon, XIcon } from "lucide-react";
import { useSession } from "@/components/session";
import { cn } from "@/lib/utils";
import { DOCS_URL } from "./constants";


const LINKS = [
  { href: "#product", label: "Product" },
  { href: "#developers", label: "Developers" },
  { href: "#mcp", label: "MCP" },
  { href: "#faq", label: "FAQ" },
  { href: DOCS_URL, label: "Docs" },
];

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <span className="relative flex size-8 items-center justify-center overflow-hidden rounded-[9px] bg-ink text-white">
        <RabbitIcon className="size-[18px]" strokeWidth={2.2} />
        <span className="airmail absolute inset-x-0 bottom-0 h-[3px]" aria-hidden />
      </span>
      <span className="font-display text-[19px] font-bold tracking-[-0.03em]">rabbitmail</span>
    </span>
  );
}

export function Nav() {
  const { session, ready } = useSession();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header className="fixed inset-x-0 top-0 z-50 px-3 pt-3 sm:px-6">
      <nav
        aria-label="Main"
        className={cn(
          "mx-auto flex h-14 max-w-6xl items-center justify-between rounded-2xl px-3 transition-[background-color,box-shadow,border-color] duration-300 sm:px-4",
          scrolled || open
            ? "border border-ink/10 bg-white/80 shadow-[0_8px_30px_-18px_rgba(13,19,33,0.35)] backdrop-blur-xl"
            : "border border-transparent",
        )}
      >
        <Link href="/" aria-label="RabbitMail home" className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-air-blue">
          <Logo />
        </Link>
        <ul className="hidden items-center gap-1 md:flex">
          {LINKS.map((l) => (
            <li key={l.label}>
              <a href={l.href} className="rounded-lg px-3 py-2 text-[15px] text-ink/70 transition-colors hover:bg-ink/5 hover:text-ink">
                {l.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="hidden items-center gap-2 md:flex">
          {ready && session ? (
            <Link href="/overview" className="rounded-xl bg-ink px-4 py-2 text-[15px] font-medium text-white transition-transform hover:-translate-y-px active:scale-[0.97]">
              Open console
            </Link>
          ) : (
            <>
              <Link href="/login" className="rounded-xl px-3 py-2 text-[15px] text-ink/80 transition-colors hover:text-ink">
                Log in
              </Link>
              <Link href="/signup" className="rounded-xl bg-ink px-4 py-2 text-[15px] font-medium text-white transition-transform hover:-translate-y-px active:scale-[0.97]">
                Start free
              </Link>
            </>
          )}
        </div>
        <button
          type="button"
          className="flex size-10 items-center justify-center rounded-xl text-ink md:hidden"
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
            transition={{ duration: 0.2 }}
            className="mx-auto mt-2 max-w-6xl rounded-2xl border border-ink/10 bg-white p-2 shadow-xl md:hidden"
          >
            {LINKS.map((l) => (
              <a key={l.label} href={l.href} onClick={() => setOpen(false)} className="block rounded-xl px-4 py-3 text-ink/80 hover:bg-ink/5">
                {l.label}
              </a>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2 border-t border-ink/10 pt-2">
              <Link href={session ? "/overview" : "/login"} className="rounded-xl border border-ink/15 px-4 py-3 text-center text-ink">
                {session ? "Console" : "Log in"}
              </Link>
              <Link href="/signup" className="rounded-xl bg-ink px-4 py-3 text-center font-medium text-white">
                Start free
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
