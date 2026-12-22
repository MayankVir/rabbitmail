"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckIcon, InboxIcon, ZapIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HeroFrame } from "./hero-frame";
import { Spotlight } from "./interactions";

/* Hero 1: a product window that plays one agent conversation on a loop. */

const STEPS = 6; // 0 idle, 1 create, 2 send, 3 reply lands, 4 webhook, 5 agent answers
const STEP_MS = 1900;

function subscribeReduced(cb: () => void) {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
const useReduced = () =>
  useSyncExternalStore(subscribeReduced, () => window.matchMedia("(prefers-reduced-motion: reduce)").matches, () => false);

const ease = [0.22, 1, 0.36, 1] as const;

function CodeLine({ show, children, result }: { show: boolean; children: React.ReactNode; result?: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.5, ease }} className="py-0.5">
          <div className="truncate">{children}</div>
          {result && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.55, duration: 0.4 }} className="flex items-center gap-1.5 pl-4 text-emerald-300/90">
              <CheckIcon className="size-3" strokeWidth={3} /> {result}
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

const k = (s: string) => <span className="text-[#9fb3ff]">{s}</span>;
const str = (s: string) => <span className="text-[#ffc9a8]">{s}</span>;

function Row({ name, subject, preview, time, unread, fresh }: { name: string; subject: string; preview: string; time: string; unread?: boolean; fresh?: boolean }) {
  return (
    <div className={cn("relative flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors duration-700", fresh ? "bg-air-blue/[0.16]" : "bg-transparent")}>
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-[#7d97ff]" : "bg-transparent")} />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-[13px] font-semibold">{name[0]}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className={cn("truncate text-[13.5px]", unread ? "font-semibold text-white" : "text-white/70")}>{name}</p>
          <span className="shrink-0 text-[11px] text-white/40">{time}</span>
        </div>
        <p className={cn("truncate text-[12.5px]", unread ? "text-white/85" : "text-white/50")}>{subject}</p>
        <p className="truncate text-[12px] text-white/35">{preview}</p>
      </div>
    </div>
  );
}

function Window({ step }: { step: number }) {
  return (
    <div className="overflow-hidden rounded-[22px] border border-white/12 bg-[#0c1224]/90 shadow-[0_60px_120px_-40px_rgba(0,0,0,0.9),0_0_0_1px_rgba(255,255,255,0.03)_inset] backdrop-blur-xl">
      {/* title bar */}
      <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3">
        <span className="flex gap-1.5" aria-hidden>
          <span className="size-2.5 rounded-full bg-white/15" />
          <span className="size-2.5 rounded-full bg-white/15" />
          <span className="size-2.5 rounded-full bg-white/15" />
        </span>
        <span className="flex-1 text-center font-mono text-[11.5px] text-white/40">agent.ts · maya@acme.io</span>
        <span className="w-10" />
      </div>

      {/* agent code */}
      <div className="h-[132px] border-b border-white/[0.08] px-5 py-4 font-mono text-[12px] leading-[1.6] text-white/80">
        <CodeLine show={step >= 1} result={<>maya@acme.io is live</>}>
          {k("const")} inbox = {k("await")} rm.inboxes.create({"{"} username: {str('"maya"')} {"}"})
        </CodeLine>
        <CodeLine show={step >= 2} result={<>sent · thread th_8f2c</>}>
          {k("await")} inbox.send({"{"} to: {str('"dan@northwind.com"')} {"}"})
        </CodeLine>
      </div>

      {/* inbox */}
      <div className="px-3 pt-3 pb-2">
        <div className="mb-1.5 flex items-center justify-between px-2 text-[11.5px] text-white/45">
          <span className="flex items-center gap-1.5"><InboxIcon className="size-3.5" /> Inbox</span>
          <motion.span key={step >= 3 ? "u1" : "u0"} initial={{ scale: 1.25 }} animate={{ scale: 1 }} className={cn("rounded-full px-2 py-0.5 tabular-nums", step >= 3 && step < 5 ? "bg-[#7d97ff] text-night" : "bg-white/10")}>
            {step >= 3 && step < 5 ? "1 new" : "0 new"}
          </motion.span>
        </div>
        <div className="relative h-[198px] overflow-hidden">
          <motion.div layout className="space-y-0.5">
            <AnimatePresence initial={false}>
              {step >= 3 && (
                <motion.div
                  key="dan"
                  layout
                  initial={{ opacity: 0, y: -24, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.7, ease }}
                >
                  <Row
                    name="Dan Reyes"
                    subject={step >= 5 ? "Re: Your onboarding call · 3 messages" : "Re: Your onboarding call"}
                    preview={step >= 5 ? "You: Invite sent for Thursday at 3pm." : "Thursday at 3pm works for us. Can you send the invite?"}
                    time="now"
                    unread={step < 5}
                    fresh={step === 3 || step === 4}
                  />
                </motion.div>
              )}
            </AnimatePresence>
            <motion.div layout transition={{ duration: 0.7, ease }}>
              <Row name="Priya Shah" subject="Re: Access for the design team" preview="Perfect, that worked. Thanks!" time="9:41" />
            </motion.div>
            <motion.div layout transition={{ duration: 0.7, ease }}>
              <Row name="Leo Martins" subject="Invoice question" preview="Answered: your plan renews on the 1st." time="Mon" />
            </motion.div>
            <motion.div layout transition={{ duration: 0.7, ease }}>
              <Row name="Ana Ortiz" subject="Re: Trial extension" preview="Extended to Friday as asked." time="Sun" />
            </motion.div>
          </motion.div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#0c1224] to-transparent" />
        </div>
      </div>

      {/* event log */}
      <div className="flex h-[46px] items-center gap-2.5 border-t border-white/[0.08] px-5 font-mono text-[11.5px]">
        <AnimatePresence mode="wait" initial={false}>
          {step >= 4 ? (
            <motion.div key={step >= 5 ? "sent" : "recv"} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 10 }} transition={{ duration: 0.45, ease }} className="flex min-w-0 items-center gap-2.5">
              <span className="relative flex size-5 shrink-0 items-center justify-center rounded-md bg-air-blue/30 text-[#aebcff]">
                <ZapIcon className="size-3" />
                <span className="absolute inset-0 animate-ping rounded-md bg-air-blue/30" />
              </span>
              <span className="truncate text-white/75">
                {step >= 5 ? "message.sent" : "message.received"} <span className="text-white/35">→</span> POST /hooks/rabbitmail
              </span>
              <span className="ml-auto shrink-0 rounded bg-emerald-400/15 px-1.5 py-0.5 text-emerald-300">200</span>
            </motion.div>
          ) : (
            <motion.span key="wait" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-2 text-white/35">
              <span className="size-1.5 animate-pulse rounded-full bg-white/40" /> listening for events
            </motion.span>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function Demo() {
  const reduced = useReduced();
  const [tick, setTick] = useState(1);
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setTick((t) => t + 1), STEP_MS);
    return () => clearInterval(id);
  }, [reduced]);
  const step = reduced ? 5 : tick % STEPS;

  return (
    <div className="relative mx-auto w-full max-w-[580px]">
      <Spotlight tilt={5} tone="dark" className="rounded-[22px]">
        <Window step={step} />
      </Spotlight>

      {/* floating reply bubble, appears when the person writes back */}
      <AnimatePresence>
        {step >= 3 && step < 5 && (
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={{ duration: 0.6, ease }}
            className="absolute -bottom-6 -left-3 z-20 hidden w-60 rounded-2xl border border-white/10 bg-white p-3.5 text-ink shadow-[0_30px_60px_-20px_rgba(0,0,0,0.7)] sm:block lg:-left-12"
          >
            <p className="text-[11px] font-medium text-ink/45">dan@northwind.com replied</p>
            <p className="mt-1 text-[13px] leading-snug">Thursday at 3pm works for us. Can you send the invite?</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* step dots */}
      <div className="mt-9 flex justify-center gap-1.5" aria-hidden>
        {Array.from({ length: STEPS - 1 }, (_, i) => (
          <span key={i} className={cn("h-1 rounded-full transition-all duration-500", step === i + 1 ? "w-6 bg-[#7d97ff]" : "w-1.5 bg-white/20")} />
        ))}
      </div>
    </div>
  );
}

export function HeroDemo() {
  return (
    <HeroFrame
      backdrop={
        <>
          <div className="pointer-events-none absolute top-[-20%] right-[-10%] size-[760px] rounded-full bg-air-blue/25 blur-[160px]" aria-hidden />
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:radial-gradient(rgba(255,255,255,0.12)_1px,transparent_1px)] [background-size:28px_28px] [mask-image:radial-gradient(ellipse_70%_60%_at_70%_50%,black,transparent)]"
            aria-hidden
          />
        </>
      }
    >
      <Demo />
    </HeroFrame>
  );
}
