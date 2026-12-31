"use client";

import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BoxesIcon, CalendarClockIcon, CheckIcon, LifeBuoyIcon, UsersIcon } from "lucide-react";
import { LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";
import { Sky } from "./sky";
import { EASE } from "./motion";

const CASES = [
  {
    key: "support",
    icon: LifeBuoyIcon,
    title: "Support desks",
    text: "Answer customers from support@ and keep every reply in the thread it belongs to.",
  },
  {
    key: "scheduling",
    icon: CalendarClockIcon,
    title: "Scheduling assistants",
    text: "Book, move and confirm meetings over email, without a person in the loop.",
  },
  {
    key: "agencies",
    icon: BoxesIcon,
    title: "Agencies with many clients",
    text: "Each client gets a pod with its own domains, inboxes, keys and numbers.",
  },
  {
    key: "products",
    icon: UsersIcon,
    title: "An inbox for every user",
    text: "Give each user of your product an address of their own, created from your code.",
  },
] as const;

type Key = (typeof CASES)[number]["key"];

function Card({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("rounded-[18px] bg-white p-4 text-ink shadow-[0_24px_50px_-24px_rgba(7,11,22,0.55)]", className)}>{children}</div>;
}

function Bubble({ who, me, children }: { who: string; me?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("flex gap-2.5", me && "flex-row-reverse")}>
      {me ? (
        <LogoMark className="size-7 rounded-full bg-air-blue" />
      ) : (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ink/[0.06] text-[11px] font-semibold text-ink/70">{who.slice(0, 1)}</span>
      )}
      <div className={cn("rounded-[12px] px-3 py-2 text-[13.5px] leading-snug", me ? "rounded-tr-[4px] bg-air-blue text-white" : "rounded-tl-[4px] bg-ink/[0.05] text-ink/85")}>{children}</div>
    </div>
  );
}

function Panel({ k }: { k: Key }) {
  if (k === "support")
    return (
      <div className="space-y-3">
        <Card>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[14px] font-semibold">Can&apos;t log in after the update</p>
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[12px] font-medium text-emerald-700">Resolved</span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-ink/50">support@acme.com, 3 messages in this thread</p>
          <div className="mt-4 space-y-2.5">
            <Bubble who="Jordan">Since this morning the app says my password is wrong.</Bubble>
            <Bubble who="Ava" me>
              Sorry about that. I&apos;ve sent you a reset link. It works for the next hour.
            </Bubble>
            <Bubble who="Jordan">That did it, thanks!</Bubble>
          </div>
        </Card>
      </div>
    );
  if (k === "scheduling")
    return (
      <Card>
        <p className="text-[14px] font-semibold">Re: Can we move Thursday?</p>
        <p className="mt-0.5 text-[12.5px] text-ink/50">From ava@acme.com to leo@fernway.co</p>
        <p className="mt-4 text-[14px] leading-relaxed text-ink/80">Friday works. Pick the time that suits you and I&apos;ll send the invite:</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {["Fri 11:00", "Fri 2:00 pm", "Fri 3:30 pm"].map((t, i) => (
            <span key={t} className={cn("rounded-[10px] border px-2 py-2 text-center text-[13px] font-medium", i === 1 ? "border-air-blue bg-air-blue text-white" : "border-ink/12 text-ink/70")}>
              {t}
            </span>
          ))}
        </div>
        <p className="mt-4 flex items-center gap-2 rounded-[10px] bg-ink/[0.04] px-3 py-2 text-[13px] text-ink/70">
          <CheckIcon className="size-4 text-emerald-600" strokeWidth={3} /> Leo picked Fri 2:00 pm. Invite sent.
        </p>
      </Card>
    );
  if (k === "agencies")
    return (
      <div className="space-y-2.5">
        {[
          ["Northwind", "northwind-site", 2, 14],
          ["Fernway", "fernway-app", 1, 6],
          ["Cobalt Labs", "cobalt-labs", 3, 40],
        ].map(([name, src, d, i]) => (
          <Card key={name as string} className="flex items-center gap-3">
            <span className="flex size-9 items-center justify-center rounded-[10px] bg-air-blue/10 text-air-blue">
              <BoxesIcon className="size-[18px]" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold">{name}</p>
              <p className="truncate text-[12.5px] text-ink/50">
                source_id <code className="font-mono text-ink/70">{src}</code>
              </p>
            </div>
            <div className="ml-auto flex shrink-0 gap-4 text-right text-[12.5px] text-ink/55">
              <span>
                <b className="block text-[15px] font-semibold text-ink">{d}</b> domains
              </span>
              <span>
                <b className="block text-[15px] font-semibold text-ink">{i}</b> inboxes
              </span>
            </div>
          </Card>
        ))}
      </div>
    );
  return (
    <Card>
      <div className="rounded-[10px] bg-ink px-3 py-2 font-mono text-[12.5px] text-white/80">
        <span className="text-[#9db0ff]">POST</span> /v0/inboxes {"{"} &quot;username&quot;: &quot;maya&quot; {"}"}
      </div>
      <ul className="mt-3 divide-y divide-ink/[0.07]">
        {["maya", "leo", "priya", "sam"].map((u, i) => (
          <li key={u} className="flex items-center gap-3 py-2.5 text-[14px]">
            <span className="flex size-7 items-center justify-center rounded-full bg-ink/[0.05] text-[12px] font-semibold text-ink/70">{u[0].toUpperCase()}</span>
            <span className="truncate">{u}@mail.yourapp.com</span>
            <span className={cn("ml-auto shrink-0 rounded-full px-2 py-0.5 text-[12px] font-medium", i === 0 ? "bg-air-blue/10 text-air-blue" : "bg-emerald-500/10 text-emerald-700")}>
              {i === 0 ? "Just created" : "Active"}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function UseCases() {
  const [active, setActive] = useState<Key>("support");
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + CASES.length) % CASES.length;
    setActive(CASES[n].key);
    tabs.current[n]?.focus();
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr] lg:gap-8">
      <div role="tablist" aria-label="Use cases" aria-orientation="vertical" className="flex flex-col gap-2">
        {CASES.map((c, i) => {
          const on = c.key === active;
          return (
            <button
              key={c.key}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={`uc-tab-${c.key}`}
              role="tab"
              type="button"
              aria-selected={on}
              aria-controls="uc-panel"
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(c.key)}
              onKeyDown={(e) => onKey(e, i)}
              className={cn(
                "relative flex items-start gap-4 rounded-[20px] p-4 text-left transition-colors duration-300 ease-[cubic-bezier(0.2,0.7,0.2,1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-air-blue sm:p-5",
                on ? "text-white" : "bg-white/60 text-ink hover:bg-white",
              )}
            >
              {on && (
                <motion.span
                  layoutId="uc-active"
                  className="absolute inset-0 rounded-[20px] bg-ink shadow-[0_24px_40px_-24px_rgba(13,19,33,0.7)]"
                  transition={{ duration: 0.45, ease: EASE }}
                />
              )}
              <span className={cn("relative flex size-10 shrink-0 items-center justify-center rounded-[12px] transition-colors duration-300", on ? "bg-white/10 text-white" : "bg-air-blue/[0.08] text-air-blue")}>
                <c.icon className="size-5" />
              </span>
              <span className="relative">
                <span className="block font-wide text-[18px] font-medium tracking-[-0.02em]">{c.title}</span>
                <span className={cn("mt-1 block text-[15px] leading-relaxed", on ? "text-white/65" : "text-ink/55")}>{c.text}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div
        id="uc-panel"
        role="tabpanel"
        aria-labelledby={`uc-tab-${active}`}
        className="sky relative flex min-h-[420px] items-center overflow-hidden rounded-[32px] p-5 sm:p-10"
      >
        <Sky position="70% 75%" />
        <AnimatePresence mode="wait">
          <motion.div
            key={active}
            initial={{ opacity: 0, y: 10, filter: "blur(4px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: -6, filter: "blur(4px)" }}
            transition={{ duration: 0.32, ease: EASE }}
            className="relative w-full"
          >
            <Panel k={active} />
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
