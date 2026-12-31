"use client";

import { useId, useState } from "react";
import { PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** One answer open at a time. The answer's row grows from 0fr to 1fr so it opens smoothly. */
export function FaqList({ items }: { items: readonly (readonly [string, string])[] }) {
  const [open, setOpen] = useState<number | null>(0);
  const base = useId();
  return (
    <div className="divide-y divide-ink/[0.08] rounded-[26px] border border-ink/[0.08] bg-white px-6 shadow-[0_30px_60px_-50px_rgba(13,19,33,0.5)]">
      {items.map(([q, a], i) => {
        const on = open === i;
        return (
          <div key={q}>
            <h3>
              <button
                type="button"
                id={`${base}-q${i}`}
                aria-expanded={on}
                aria-controls={`${base}-a${i}`}
                onClick={() => setOpen(on ? null : i)}
                className="flex w-full items-center justify-between gap-6 rounded-md py-5 text-left text-[17px] font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-air-blue"
              >
                {q}
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full transition-[background-color,color] duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)]",
                    on ? "bg-ink text-white" : "bg-ink/[0.05] text-ink",
                  )}
                >
                  <PlusIcon className={cn("size-4 transition-transform duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)]", on && "rotate-45")} />
                </span>
              </button>
            </h3>
            <div
              id={`${base}-a${i}`}
              role="region"
              aria-labelledby={`${base}-q${i}`}
              className={cn("grid transition-[grid-template-rows,opacity] duration-[450ms] ease-[cubic-bezier(0.2,0.7,0.2,1)]", on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}
            >
              <div className="overflow-hidden" inert={!on}>
                <p className="max-w-2xl pr-10 pb-5 text-[15px] leading-relaxed text-ink/60">{a}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
