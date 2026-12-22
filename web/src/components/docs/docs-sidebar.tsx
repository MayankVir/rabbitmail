"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

interface Page {
  href: string;
  title: string;
}
interface Heading {
  id: string;
  text: string;
  depth: 2 | 3;
}

/** Left sidebar: every docs page, with the current page's sections under it. Highlights the section in view. */
export function DocsSidebar({ pages, current, headings }: { pages: Page[]; current: string; headings: Heading[] }) {
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter((e): e is HTMLElement => !!e);
    const onScroll = () => {
      // The last heading above the top quarter of the screen is the one being read.
      let id: string | null = null;
      for (const el of els) {
        if (el.getBoundingClientRect().top <= 120) id = el.id;
        else break;
      }
      setActive(id);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [headings]);

  const activeH2 = (() => {
    const i = headings.findIndex((h) => h.id === active);
    for (let j = i; j >= 0; j--) if (headings[j].depth === 2) return headings[j].id;
    return null;
  })();

  const list = (
    <ul className="space-y-6">
      {pages.map((p) => {
        const isCurrent = p.href === current;
        return (
          <li key={p.href}>
            <Link
              href={p.href}
              onClick={() => setOpen(false)}
              className={cn(
                "block font-heading text-[15px] font-semibold tracking-[-0.01em]",
                isCurrent ? "text-ink" : "text-ink/55 hover:text-ink",
              )}
            >
              {p.title}
            </Link>
            {isCurrent && headings.length > 0 && (
              <ul className="mt-3 space-y-0.5 border-l border-ink/10">
                {headings.map((h) => {
                  const on = h.id === active || (h.depth === 2 && h.id === activeH2);
                  // Sub-sections show only under the section being read, to keep the list short.
                  if (h.depth === 3 && !isUnder(headings, h.id, activeH2)) return null;
                  return (
                    <li key={h.id}>
                      <a
                        href={`#${h.id}`}
                        onClick={() => setOpen(false)}
                        className={cn(
                          "-ml-px block border-l py-1.5 text-[14px] leading-snug transition-colors",
                          h.depth === 2 ? "pl-4" : "pl-7 text-[13.5px]",
                          on ? "border-air-blue font-medium text-air-blue" : "border-transparent text-ink/60 hover:border-ink/30 hover:text-ink",
                        )}
                      >
                        {h.text}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      {/* Small screens: a collapsible menu above the article. */}
      <div className="sticky top-16 z-30 -mx-4 border-b border-ink/10 bg-paper/95 px-4 backdrop-blur lg:hidden">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex w-full items-center justify-between py-3 text-[14px] font-medium text-ink"
        >
          <span>{headings.find((h) => h.id === activeH2)?.text ?? pages.find((p) => p.href === current)?.title}</span>
          <ChevronDownIcon className={cn("size-4 transition-transform", open && "rotate-180")} />
        </button>
        {open && <nav aria-label="Docs" className="max-h-[70vh] overflow-y-auto pb-5 pt-1">{list}</nav>}
      </div>
      <nav aria-label="Docs" className="sticky top-24 hidden max-h-[calc(100vh-7rem)] w-64 shrink-0 self-start overflow-y-auto pb-10 pr-4 lg:block">
        {list}
      </nav>
    </>
  );
}

function isUnder(headings: Heading[], id: string, h2: string | null) {
  if (!h2) return false;
  const i = headings.findIndex((h) => h.id === id);
  for (let j = i; j >= 0; j--) if (headings[j].depth === 2) return headings[j].id === h2;
  return false;
}
