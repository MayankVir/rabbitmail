"use client";

/**
 * The small live visuals inside the product cards and the MCP section. Each one plays a short,
 * meaningful animation when it scrolls into view, and most respond to the cursor.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BoxesIcon, CheckIcon, LoaderCircleIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useInView } from "./interactions";

const REDUCED = "(prefers-reduced-motion: reduce)";
function useReduced() {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(REDUCED);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
}

/** Repeats `fn` every `ms` while `on` is true. */
function useTicker(on: boolean, ms: number, fn: () => void) {
  const saved = useRef(fn);
  useEffect(() => {
    saved.current = fn;
  });
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => saved.current(), ms);
    return () => clearInterval(id);
  }, [on, ms]);
}

/* A field of inboxes. Mail lands in random ones; the cursor lights the ones around it. */
export function InboxField() {
  const COUNT = 120;
  const [ref, inView] = useInView<HTMLDivElement>();
  const reduced = useReduced();
  const cells = useRef<(HTMLSpanElement | null)[]>([]);
  const [lit, setLit] = useState<number[]>([]);

  useTicker(inView && !reduced, 380, () => {
    const n = Math.floor(Math.random() * COUNT);
    setLit((l) => [...l.slice(-5), n]);
  });

  useEffect(() => {
    const grid = ref.current;
    if (!grid || reduced || !window.matchMedia("(hover: hover)").matches) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        for (const el of cells.current) {
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
          const k = Math.max(0, 1 - d / 70);
          el.style.setProperty("--hot", k.toFixed(3));
        }
      });
    };
    const leave = () => {
      cancelAnimationFrame(raf);
      for (const el of cells.current) el?.style.setProperty("--hot", "0");
    };
    grid.addEventListener("pointermove", move);
    grid.addEventListener("pointerleave", leave);
    return () => {
      grid.removeEventListener("pointermove", move);
      grid.removeEventListener("pointerleave", leave);
    };
  }, [ref, reduced]);

  return (
    <div ref={ref} className="grid grid-cols-12 gap-1 sm:grid-cols-20 lg:grid-cols-24" aria-hidden>
      {Array.from({ length: COUNT }, (_, i) => {
        const on = lit.includes(i) || (reduced && (i * 37) % 11 === 0);
        return (
          <span
            key={i}
            ref={(el) => {
              cells.current[i] = el;
            }}
            className={cn(
              "relative aspect-square overflow-hidden rounded-[4px] bg-ink/[0.06] transition-transform duration-300 [--hot:0]",
              on && "scale-110",
            )}
            style={on ? undefined : { transform: "scale(calc(1 + var(--hot) * 0.2))" }}
          >
            <span
              className={cn("absolute inset-0 bg-air-blue transition-opacity", on ? "opacity-100 duration-200" : "duration-700")}
              style={on ? undefined : { opacity: "calc(var(--hot) * 0.75)" }}
            />
          </span>
        );
      })}
    </div>
  );
}

/* A thread drawn in order: three sends, then the reply lands with a ping. */
export function ThreadMini() {
  const [ref, inView] = useInView<HTMLOListElement>();
  const rows = [
    ["First email", "Mon", "out"],
    ["Follow-up 1", "Wed", "out"],
    ["Follow-up 2", "Fri", "out"],
    ["Reply", "Fri", "in"],
  ];
  return (
    <ol ref={ref} className="relative space-y-2.5 pl-5">
      <span
        className="absolute top-2 bottom-2 left-[5px] w-px origin-top bg-ink/15 transition-transform duration-[1400ms] ease-out"
        style={{ transform: inView ? "scaleY(1)" : "scaleY(0)" }}
        aria-hidden
      />
      {rows.map(([label, day, dir], i) => (
        <li
          key={label}
          className="relative flex items-center justify-between text-[13px] transition-all duration-500 ease-out motion-reduce:transition-none"
          style={{ opacity: inView ? 1 : 0, transform: inView ? "none" : "translateX(-8px)", transitionDelay: `${250 + i * 320}ms` }}
        >
          <span className={cn("absolute -left-5 size-[11px] rounded-full border-2 border-white", dir === "in" ? "bg-air-red" : "bg-ink/30")}>
            {dir === "in" && inView && <span className="absolute inset-[-4px] animate-ping rounded-full bg-air-red/40 [animation-delay:1.4s] [animation-iteration-count:3]" />}
          </span>
          <span className={cn(dir === "in" ? "font-semibold text-air-red" : "text-ink/75")}>{label}</span>
          <span className="text-ink/40">{day}</span>
        </li>
      ))}
    </ol>
  );
}

/* DNS records check one by one, then go live. Hovering a row shows its full value. */
export function DnsList() {
  const [ref, inView] = useInView<HTMLUListElement>();
  const reduced = useReduced();
  const [checked, setDone] = useState(0);
  const rows = [
    ["MX", "Receiving", "inbound-smtp.ap-south-1.amazonaws.com"],
    ["TXT", "SPF", "v=spf1 include:amazonses.com ~all"],
    ["CNAME", "DKIM × 3", "…dkim.amazonses.com"],
    ["TXT", "DMARC", "v=DMARC1; p=none"],
  ];
  useEffect(() => {
    if (!inView || reduced) return;
    const ids = rows.map((_, i) => setTimeout(() => setDone(i + 1), 700 + i * 650));
    return () => ids.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, reduced]);
  const done = reduced && inView ? rows.length : checked;
  return (
    <ul ref={ref} className="space-y-1.5 font-mono text-[12px]">
      {rows.map(([type, name, value], i) => {
        const live = i < done;
        return (
          <li key={name} className="group/row flex items-center gap-3 rounded-xl bg-paper px-3 py-2 transition-colors hover:bg-air-blue/[0.06]">
            <span className="w-12 text-ink/45">{type}</span>
            <span className="w-20 text-ink">{name}</span>
            <span className="hidden flex-1 truncate text-ink/35 transition-colors group-hover/row:text-ink/70 sm:block">{value}</span>
            <span className={cn("ml-auto flex w-16 items-center justify-end gap-1 text-[11px] transition-colors", live ? "text-emerald-700" : "text-ink/40")}>
              {live ? <CheckIcon className="size-3.5" strokeWidth={2.5} /> : <LoaderCircleIcon className={cn("size-3.5", inView && "animate-spin")} />}
              {live ? "live" : "checking"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/* Events stream past: each one lights up in turn, the way they would arrive at a webhook. */
export function EventList() {
  const [ref, inView] = useInView<HTMLUListElement>();
  const reduced = useReduced();
  const [active, setActive] = useState(-1);
  const events = [
    ["message.sent", "bg-ink/40"],
    ["message.delivered", "bg-air-blue"],
    ["message.received", "bg-air-red"],
    ["message.bounced", "bg-amber-500"],
    ["message.complained", "bg-amber-600"],
    ["domain.verified", "bg-emerald-500"],
  ];
  useTicker(inView && !reduced, 1100, () => setActive((a) => (a + 1) % events.length));
  return (
    <ul ref={ref} className="flex flex-wrap gap-1.5 font-mono text-[12px]">
      {events.map(([e, dot], i) => (
        <li
          key={e}
          className={cn(
            "flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition-all duration-300 hover:-translate-y-0.5 hover:border-ink/30",
            i === active ? "border-ink bg-ink text-white" : "border-ink/10 text-ink/70",
          )}
        >
          <span className={cn("relative size-1.5 rounded-full", dot)}>
            {i === active && <span className={cn("absolute inset-[-3px] animate-ping rounded-full opacity-60", dot)} />}
          </span>
          {e}
        </li>
      ))}
    </ul>
  );
}

/* Metadata goes in, a pod comes out: the source key lights up, a dot travels, the pod counts up. */
export function PodFlow() {
  const [ref, inView] = useInView<HTMLDivElement>();
  const reduced = useReduced();
  const [stepState, setStep] = useState(0);
  const step = reduced && inView ? 3 : stepState;
  useEffect(() => {
    if (!inView || reduced) return;
    const ids = [setTimeout(() => setStep(1), 500), setTimeout(() => setStep(2), 1200), setTimeout(() => setStep(3), 1900)];
    return () => ids.forEach(clearTimeout);
  }, [inView, reduced]);
  return (
    <div ref={ref} className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <pre className="flex-1 rounded-2xl bg-ink p-3.5 font-mono text-[11.5px] leading-relaxed text-white/75">
        {'"metadata": {\n  '}
        <span className={cn("rounded px-0.5 transition-colors duration-500", step >= 1 && "bg-air-blue/40 text-white")}>&quot;source_id&quot;: &quot;bakery-site&quot;</span>
        {',\n  "campaign_id": "spring-launch"\n}'}
      </pre>
      <span className="relative mx-auto h-5 w-10 sm:mx-0" aria-hidden>
        <span className="absolute top-1/2 right-0 left-0 h-px bg-ink/20" />
        <span
          className="absolute top-1/2 size-2 -translate-y-1/2 rounded-full bg-air-blue transition-[left,opacity] duration-700 ease-in-out"
          style={{ left: step >= 2 ? "calc(100% - 8px)" : "0%", opacity: step >= 1 ? 1 : 0 }}
        />
      </span>
      <div className="flex flex-1 flex-col gap-1.5">
        {[
          ["bakery-site", step >= 3 ? 12 : 11],
          ["florist-site", 8],
        ].map(([p, n], i) => (
          <div
            key={p}
            className={cn(
              "flex items-center justify-between rounded-xl border px-3 py-2 text-[13px] transition-all duration-500",
              i === 0 && step >= 3 ? "border-air-blue/50 bg-air-blue/[0.07] shadow-[0_8px_20px_-12px_rgba(33,67,214,0.6)]" : "border-ink/10",
            )}
          >
            <span className="flex items-center gap-2 font-medium text-ink">
              <BoxesIcon className="size-3.5 text-air-blue" /> {p}
            </span>
            <span className="text-ink/45 tabular-nums">{n} domains</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* Three guardrails; the rate-limit one counts down its Retry-After. */
export function Guardrails() {
  const [ref, inView] = useInView<HTMLDivElement>();
  const reduced = useReduced();
  const [left, setLeft] = useState(3);
  useTicker(inView && !reduced, 1000, () => setLeft((s) => (s <= 1 ? 3 : s - 1)));
  const items = [
    ["Hard bounce", "Suppressed"],
    ["Complaint", "Suppressed"],
    ["Rate limit", `429 · retry in ${left}s`],
  ];
  return (
    <div ref={ref} className="grid gap-2 sm:grid-cols-3">
      {items.map(([k, v], i) => (
        <div
          key={k}
          className="rounded-2xl bg-paper p-3 transition-all duration-500 hover:-translate-y-0.5 hover:bg-white hover:shadow-[0_10px_24px_-16px_rgba(13,19,33,0.5)]"
          style={{ opacity: inView ? 1 : 0, transform: inView ? undefined : "translateY(8px)", transitionDelay: inView ? `${i * 120}ms` : "0ms" }}
        >
          <p className="text-[12px] text-ink/45">{k}</p>
          <p className="font-wide mt-1 text-[15px] font-semibold tracking-tight text-ink tabular-nums">{v}</p>
        </div>
      ))}
    </div>
  );
}

/* MCP tools light up in turn, as if an assistant were calling them. */
export function ToolChips({ tools, more }: { tools: string[]; more: number }) {
  const [ref, inView] = useInView<HTMLUListElement>();
  const reduced = useReduced();
  const [active, setActive] = useState(-1);
  useTicker(inView && !reduced, 900, () => setActive((a) => (a + 1 + Math.floor(Math.random() * 3)) % tools.length));
  return (
    <ul ref={ref} className="mt-8 flex flex-wrap gap-2">
      {tools.map((t, i) => (
        <li
          key={t}
          className={cn(
            "rounded-full border px-3 py-1 font-mono text-[12px] transition-all duration-300 hover:-translate-y-0.5 hover:border-white/50 hover:text-white",
            i === active ? "border-[#7d95ff] bg-air-blue text-white shadow-[0_0_24px_-4px_rgba(91,123,255,0.8)]" : "border-white/15 bg-white/[0.04] text-white/75",
          )}
        >
          {t}
        </li>
      ))}
      <li className="rounded-full px-3 py-1 text-[12px] text-white/45">+{more} more</li>
    </ul>
  );
}
