"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon, RabbitIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HeroStage, useReducedMotion, useTypedCycle } from "./hero-stage";

/* Hero 2: an envelope with a letter that types API calls; click it to pull out a prompt for your agent. */

const CALLS = [
  'rm.inboxes.create({ username: "maya" })',
  'inbox.send({ to: "dan@northwind.com" })',
  "rm.threads.list({ inbox_id: inbox.id })",
  'inbox.reply(thread.id, { text: "Thursday works" })',
  "rm.webhooks.create({ events: [\"message.received\"] })",
];

const PROMPT = `Give yourself an email inbox with RabbitMail.
Follow the guide at https://rabbitmail.io/docs/agents
and use https://rabbitmail.io/docs for the full API.`;

function Envelope() {
  const reduced = useReducedMotion();
  const code = useTypedCycle(CALLS, reduced);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [unread, setUnread] = useState(3);
  const tiltRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setUnread((u) => (u >= 9 ? 1 : u + 1)), 3800);
    return () => clearInterval(id);
  }, [reduced]);

  // gentle tilt toward the cursor
  useEffect(() => {
    const el = tiltRef.current;
    if (!el || reduced || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const x = e.clientX / window.innerWidth - 0.5;
        const y = e.clientY / window.innerHeight - 0.5;
        el.style.transform = `perspective(1400px) rotateX(${-y * 6}deg) rotateY(${x * 8}deg)`;
      });
    };
    window.addEventListener("pointermove", move);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
    };
  }, [reduced]);

  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(PROMPT).catch(() => null);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div ref={tiltRef} className="relative h-[400px] w-full max-w-[560px] transition-transform duration-700 ease-out sm:h-[440px]">
      {/* the stack underneath: more inboxes */}
      <div className="absolute inset-x-[4%] bottom-[2px] h-[60px] rounded-[18px] bg-[#c8d2f7] shadow-[0_20px_40px_-20px_rgba(0,0,0,0.8)]">
        <span className="absolute right-5 bottom-3 font-mono text-[11px] tracking-[0.14em] text-ink/40">SUPPORT@</span>
      </div>
      <div className="absolute inset-x-[2%] bottom-[30px] h-[60px] rounded-[18px] bg-[#e6eaf6] shadow-[0_20px_40px_-20px_rgba(0,0,0,0.8)]">
        <span className="absolute right-5 bottom-3 font-mono text-[11px] tracking-[0.14em] text-ink/40">BILLING@</span>
      </div>

      <div className={cn("absolute inset-x-0 top-0 bottom-[58px] transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]", open && "translate-y-16")}>
        {/* back of the envelope and its open flap */}
        <div className="absolute inset-x-0 top-[44px] bottom-0 rounded-[20px] bg-[#16309e]" />
        <div className="absolute inset-x-[1%] top-0 h-[70px] bg-[#1b39b8] [clip-path:polygon(4%_100%,10%_8%,90%_8%,96%_100%)] rounded-t-[18px]" />

        {/* the letter */}
        <div
          className={cn(
            "absolute inset-x-[6%] top-[30px] h-[250px] rounded-[10px] bg-[#f4f5f7] text-ink shadow-[0_10px_30px_-10px_rgba(0,0,0,0.5)] transition-transform duration-700 ease-[cubic-bezier(0.22,1,0.36,1)]",
            open ? "-translate-y-[140px]" : "hover:-translate-y-3 hover:[animation:none]",
            !open && !reduced && "animate-[rm-float_5s_ease-in-out_infinite]",
          )}
        >
          <button
            type="button"
            aria-expanded={open}
            aria-label="Prompt for your agent"
            onClick={() => setOpen((o) => !o)}
            className="absolute inset-0 cursor-pointer rounded-[10px] outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
          <div className="pointer-events-none relative">
            <div className="flex h-[46px] items-center gap-2 border-b border-ink/10 px-4 font-mono text-[12.5px]">
              <span className="text-ink/35">await</span>
              <span className="min-w-0 flex-1 truncate text-ink">
                {code}
                <span className="caret ml-px inline-block h-[14px] w-[7px] translate-y-[2px] bg-air-blue" />
              </span>
              <span className="rounded-md bg-air-blue/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-air-blue">MCP</span>
            </div>
            <div className="px-4 pt-4">
              <div className="flex items-center justify-between font-mono text-[10.5px] tracking-[0.16em] text-ink/45">
                PROMPT FOR YOUR AGENT
                <button
                  type="button"
                  tabIndex={open ? 0 : -1}
                  onClick={copy}
                  className="pointer-events-auto flex size-7 items-center justify-center rounded-md text-ink/50 transition-colors hover:bg-ink/5 hover:text-ink"
                  aria-label="Copy prompt"
                >
                  {copied ? <CheckIcon className="size-3.5 text-emerald-600" /> : <CopyIcon className="size-3.5" />}
                </button>
              </div>
              <p className="mt-2 font-mono text-[12.5px] leading-[1.75] whitespace-pre-line text-ink/80">{PROMPT}</p>
            </div>
          </div>
        </div>

        {/* the front pocket */}
        <div className="pointer-events-none absolute inset-x-0 top-[80px] bottom-0 overflow-hidden rounded-[20px] bg-[radial-gradient(120%_90%_at_30%_0%,#3a5cf0,#2143d6_45%,#1a36b3)] shadow-[0_40px_80px_-30px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.18)]">
          <svg className="absolute inset-0 size-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path d="M0 0 L50 58 L100 0" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="0.4" vectorEffect="non-scaling-stroke" />
            <path d="M0 100 L38 50 M100 100 L62 50" fill="none" stroke="rgba(0,0,0,0.16)" strokeWidth="0.4" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="absolute inset-0 opacity-[0.18] mix-blend-overlay [background-image:radial-gradient(rgba(255,255,255,0.9)_0.6px,transparent_0.7px)] [background-size:4px_4px]" />
          <RabbitIcon className="absolute top-[46%] left-1/2 size-16 -translate-x-1/2 -translate-y-1/2 text-white/25 drop-shadow-[0_1px_0_rgba(0,0,0,0.25)]" strokeWidth={1.4} />
          <span className="absolute bottom-4 left-5 font-mono text-[11px] text-white/55">to: your-agent@your-domain.com</span>
          <span className="absolute right-5 bottom-4 font-mono text-[11px] tracking-[0.14em] text-white/55">INBOXES FOR AI AGENTS</span>
        </div>

        {/* unread badge */}
        <span key={unread} className="absolute top-[66px] -right-3 flex h-7 min-w-7 animate-[rm-pop_0.5s_cubic-bezier(0.22,1.6,0.36,1)] items-center justify-center rounded-full bg-white px-2 text-[12px] font-semibold text-air-blue shadow-[0_8px_20px_-6px_rgba(0,0,0,0.6)]">
          {unread} new
        </span>
      </div>

      <p className={cn("absolute -bottom-10 left-1/2 -translate-x-1/2 text-[12px] whitespace-nowrap text-white/40 transition-opacity", open && "opacity-0")}>
        Click the letter for a prompt you can give your agent
      </p>
    </div>
  );
}

export function HeroEnvelope() {
  return (
    <HeroStage>
      <Envelope />
    </HeroStage>
  );
}
