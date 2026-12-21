"use client";

/**
 * The hero demo: an agent creates an inbox, sends, follows up, gets a reply as a webhook and answers.
 * One loop, driven by a step counter. With reduced motion it shows the finished conversation.
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CheckCheckIcon, CheckIcon, CornerDownRightIcon, ZapIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const EASE = [0.22, 1, 0.36, 1] as const;

type Step = { code: string[]; ms: number };

const STEPS: Step[] = [
  { code: ["POST /v0/inboxes", '{ "username": "jane", "domain": "acme.ai" }'], ms: 2300 },
  { code: ["POST /v0/inboxes/jane@acme.ai/messages/send", '{ "to": ["ada@northwind.io"], "subject": "Your onboarding call" }'], ms: 2300 },
  { code: ["POST /v0/inboxes/jane@acme.ai/messages/send", '{ "thread_id": "th_8f2c", "text": "Do any of these times work?" }'], ms: 2300 },
  { code: ["← webhook  message.received", '{ "from": "ada@northwind.io", "thread_id": "th_8f2c" }'], ms: 2600 },
  { code: ["POST /v0/inboxes/jane@acme.ai/messages/m_31/reply", '{ "text": "Great. Thursday at 3pm works." }'], ms: 4200 },
];
const LAST = STEPS.length - 1;

function useTyped(text: string, run: boolean, speed = 16) {
  const [n, setN] = useState(run ? 0 : text.length);
  useEffect(() => {
    if (!run) return;
    let i = 0;
    const id = setInterval(() => {
      i += 1;
      setN(i);
      if (i >= text.length) clearInterval(id);
    }, speed);
    return () => clearInterval(id);
  }, [text, run, speed]);
  return text.slice(0, run ? n : text.length);
}

function CodePane({ step, animate }: { step: number; animate: boolean }) {
  const [head, body] = STEPS[step].code;
  const typedHead = useTyped(head, animate, 14);
  const typedBody = useTyped(body, animate && typedHead.length === head.length, 9);
  const incoming = head.startsWith("←");
  return (
    <div className="flex h-full flex-col bg-ink p-4 font-mono text-[12px] leading-relaxed text-white/85 sm:p-5">
      <div className="mb-3 flex items-center justify-between text-[11px] text-white/45">
        <span>agent.ts</span>
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-emerald-400" /> live
        </span>
      </div>
      <div className="space-y-1.5 opacity-40">
        {STEPS.slice(0, step).map((s, i) => (
          <div key={i} className="truncate">
            <span className={s.code[0].startsWith("←") ? "text-[#ff8a8d]" : "text-[#8fa6ff]"}>{s.code[0]}</span>
          </div>
        ))}
      </div>
      <div className="mt-1.5 min-h-[72px] break-all">
        <span className={incoming ? "text-[#ff8a8d]" : "text-[#8fa6ff]"}>{typedHead}</span>
        <div className="mt-1 text-white/70">
          {typedBody}
          <span className="caret ml-0.5 inline-block h-3.5 w-[7px] translate-y-0.5 bg-white/70" aria-hidden />
        </div>
      </div>
      <div className="mt-auto flex items-center gap-2 pt-4 text-[11px] text-white/40">
        <span className="rounded bg-white/10 px-1.5 py-0.5 text-white/70">{incoming ? "200" : step === 0 ? "201" : "200"}</span>
        {incoming ? "delivered to https://agent.acme.ai/hooks" : "Bearer rm_live_••••"}
      </div>
    </div>
  );
}

function Bubble({
  who,
  label,
  text,
  status,
  tone = "out",
  delay = 0,
}: {
  who: string;
  label: string;
  text: string;
  status?: "sent" | "delivered";
  tone?: "out" | "in";
  delay?: number;
}) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.45, ease: EASE, delay }}
      className={cn(
        "relative rounded-2xl border px-3 py-2.5 text-[13px]",
        tone === "in" ? "border-air-red/30 bg-[#fff5f5]" : "border-ink/10 bg-white",
      )}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="truncate font-medium text-ink">{who}</span>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
            tone === "in" ? "bg-air-red text-white" : "bg-ink/[0.06] text-ink/70",
          )}
        >
          {label}
        </span>
      </div>
      <p className="text-ink/70">{text}</p>
      {status && (
        <span className="mt-1.5 flex items-center gap-1 text-[11px] text-stamp">
          {status === "delivered" ? <CheckCheckIcon className="size-3.5 text-air-blue" /> : <CheckIcon className="size-3.5" />}
          {status === "delivered" ? "Delivered" : "Sent"}
        </span>
      )}
    </motion.li>
  );
}

export function LiveThread() {
  const reduce = useReducedMotion();
  const [step, setStep] = useState(0);
  const [cycle, setCycle] = useState(0);
  const shown = reduce ? LAST : step;

  useEffect(() => {
    if (reduce) return;
    const id = setTimeout(() => {
      if (step === LAST) {
        setStep(0);
        setCycle((c) => c + 1);
      } else setStep(step + 1);
    }, STEPS[step].ms);
    return () => clearTimeout(id);
  }, [step, reduce]);

  return (
    <div className="relative">
      {/* The airmail envelope edge around the demo window. */}
      <div className="airmail airmail-move rounded-[26px] p-[7px] shadow-[0_40px_80px_-40px_rgba(13,19,33,0.55)]">
        <div className="overflow-hidden rounded-[20px] bg-white">
          <div className="flex items-center justify-between border-b border-ink/10 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <span className="flex size-7 items-center justify-center rounded-full bg-air-blue text-[12px] font-semibold text-white">J</span>
              <div className="leading-tight">
                <AnimatePresence mode="wait">
                  <motion.p key={shown === 0 ? "new" : "ready"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="text-[13px] font-medium text-ink">
                    jane@acme.ai
                  </motion.p>
                </AnimatePresence>
                <p className="text-[11px] text-stamp">{shown === 0 ? "Inbox created just now" : "1 conversation · Your onboarding call"}</p>
              </div>
            </div>
            <span className="rounded-full border border-ink/10 px-2.5 py-1 text-[11px] text-stamp">Pod: northwind-site</span>
          </div>
          <div className="grid md:grid-cols-[0.8fr_1.2fr]">
            <div className="order-2 min-h-[230px] md:order-1">
              <CodePane key={`${cycle}-${shown}`} step={shown} animate={!reduce} />
            </div>
            <ul className="order-1 flex min-h-[400px] flex-col gap-2 bg-paper/70 p-4 md:order-2" key={cycle} aria-label="Example conversation">
              {shown === 0 && (
                <motion.li initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="m-auto text-center text-[13px] text-stamp">
                  A fresh inbox on your own domain.
                  <br />
                  Waiting for the first send…
                </motion.li>
              )}
              {shown >= 1 && <Bubble who="Jane" label="First email" text="Hi Ada, thanks for signing up. Here are three times for your onboarding call." status={shown >= 2 ? "delivered" : "sent"} />}
              {shown >= 2 && (
                <>
                  <motion.li initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-2 text-[11px] text-stamp">
                    <span className="h-px flex-1 bg-ink/10" /> 2 days later <span className="h-px flex-1 bg-ink/10" />
                  </motion.li>
                  <Bubble who="Jane" label="Follow-up 1" text="Checking in: do any of these times work for you?" status="delivered" />
                </>
              )}
              {shown >= 3 && <Bubble who="Ada Park" label="Reply" tone="in" text="Yes! Thursday afternoon works for me." />}
              {shown >= 4 && <Bubble who="Jane" label="Your reply" text="Great. Thursday at 3pm works." status="sent" />}
            </ul>
          </div>
        </div>
      </div>
      <AnimatePresence>
        {shown === 3 && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.35, ease: EASE }}
            className="absolute -bottom-5 left-4 flex items-center gap-2 rounded-xl bg-ink px-3 py-2 text-[12px] text-white shadow-2xl sm:-left-6"
          >
            <ZapIcon className="size-3.5 text-[#ffb3b5]" />
            <span className="font-mono">message.received</span>
            <CornerDownRightIcon className="size-3.5 text-white/50" />
            <span className="text-white/60">your agent</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
