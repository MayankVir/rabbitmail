"use client";

import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BotIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HeroStage, useReducedMotion, useTypedCycle } from "./hero-stage";

/* Hero 3: a deck of agent inboxes. Mail lands in the front inbox, then the deck shuffles to the next agent. */

type Msg = { from: string; subject: string; preview: string };
type Inbox = { address: string; agent: string; pool: Msg[]; call: string };

const INBOXES: Inbox[] = [
  {
    address: "support@acme.io",
    agent: "Support agent",
    call: "rm.inboxes.messages.list(\"support@acme.io\")",
    pool: [
      { from: "Priya Shah", subject: "Can't log in after reset", preview: "I reset my password but the link expired…" },
      { from: "Leo Martins", subject: "Export to CSV?", preview: "Is there a way to export last month's data?" },
      { from: "Ana Ortiz", subject: "Re: Access for my team", preview: "That worked, thanks! One more question…" },
      { from: "Tom Becker", subject: "Invoice copy", preview: "Could you resend the March invoice?" },
    ],
  },
  {
    address: "maya@acme.io",
    agent: "Onboarding agent",
    call: "inbox.reply(thread.id, { text: \"Invite sent\" })",
    pool: [
      { from: "Dan Reyes", subject: "Re: Your onboarding call", preview: "Thursday at 3pm works for us." },
      { from: "Kim Park", subject: "Re: Welcome to Acme", preview: "Quick question about the API limits…" },
      { from: "Ravi Nair", subject: "Re: Setup checklist", preview: "Domain is verified now, what's next?" },
      { from: "Ella Moore", subject: "Re: Kickoff", preview: "Adding our CTO to the thread." },
    ],
  },
  {
    address: "orders@bakery.site",
    agent: "Orders agent",
    call: "rm.threads.list({ inbox_id: \"orders@bakery.site\" })",
    pool: [
      { from: "Sofia Ricci", subject: "Cake for Saturday", preview: "Can we do chocolate instead of vanilla?" },
      { from: "James Cole", subject: "Re: Order #1042", preview: "Pickup at 10 is perfect, thank you." },
      { from: "Nora Lind", subject: "Catering quote", preview: "We'd need pastries for about 40 people." },
      { from: "Ben Ito", subject: "Re: Allergy info", preview: "Great, nut-free works for us." },
    ],
  },
];

const ease = [0.22, 1, 0.36, 1] as const;
const ARRIVE_MS = 2300;
const PER_INBOX = 2;

function Card({ inbox, msgs, fresh, unread }: { inbox: Inbox; msgs: Msg[]; fresh: boolean; unread: number }) {
  return (
    <div className="overflow-hidden rounded-[22px] border border-white/12 bg-[#0e1529] shadow-[0_50px_100px_-40px_rgba(0,0,0,0.95),inset_0_1px_0_rgba(255,255,255,0.06)]">
      <div className="flex items-center gap-3 border-b border-white/[0.08] px-5 py-4">
        <span className="flex size-9 items-center justify-center rounded-xl bg-air-blue text-white">
          <BotIcon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[13.5px] text-white">{inbox.address}</p>
          <p className="text-[12px] text-white/45">{inbox.agent}</p>
        </div>
        <motion.span
          key={unread}
          initial={{ scale: 1.35 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 500, damping: 18 }}
          className={cn("rounded-full px-2.5 py-1 text-[12px] font-semibold tabular-nums", unread ? "bg-[#7d97ff] text-night" : "bg-white/10 text-white/60")}
        >
          {unread} new
        </motion.span>
      </div>
      <div className="relative h-[216px] overflow-hidden px-2 py-2">
        <AnimatePresence initial={false}>
          {msgs.slice(0, 3).map((m, i) => (
            <motion.div
              key={m.subject}
              layout
              initial={{ opacity: 0, y: -30 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6, ease }}
              className={cn("flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors duration-700", i === 0 && fresh ? "bg-air-blue/[0.18]" : "")}
            >
              <span className={cn("mt-2 size-2 shrink-0 rounded-full", i < unread ? "bg-[#7d97ff]" : "bg-transparent")} />
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-[13px] font-semibold text-white">{m.from[0]}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  <span className={cn("truncate text-[13.5px]", i < unread ? "font-semibold text-white" : "text-white/70")}>{m.from}</span>
                  <span className="shrink-0 text-[11px] text-white/40">{i === 0 ? "now" : `${i * 4}m`}</span>
                </span>
                <span className="block truncate text-[12.5px] text-white/75">{m.subject}</span>
                <span className="block truncate text-[12px] text-white/35">{m.preview}</span>
              </span>
            </motion.div>
          ))}
        </AnimatePresence>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[#0e1529] to-transparent" />
      </div>
    </div>
  );
}

function TypedLine({ text, reduced }: { text: string; reduced: boolean }) {
  const [lines] = useState(() => [text]);
  const typed = useTypedCycle(lines, reduced, 60_000);
  return (
    <span className="truncate">
      {typed}
      <span className="caret ml-px inline-block h-[12px] w-[6px] translate-y-[2px] bg-[#7d97ff]" />
    </span>
  );
}

function Stack() {
  const reduced = useReducedMotion();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setTick((t) => t + 1), ARRIVE_MS);
    return () => clearInterval(id);
  }, [reduced]);

  // Every inbox shows PER_INBOX arrivals, then the deck moves on.
  const front = Math.floor(tick / (PER_INBOX + 1)) % INBOXES.length;
  const phase = tick % (PER_INBOX + 1); // 0 = just came to the front, 1..PER_INBOX = arrivals
  const rounds = Math.floor(tick / ((PER_INBOX + 1) * INBOXES.length));

  const stateFor = (idx: number) => {
    const inbox = INBOXES[idx];
    const isFront = idx === front;
    const seen = isFront ? phase : 0;
    const offset = (rounds * PER_INBOX + seen) % inbox.pool.length;
    const msgs = Array.from({ length: inbox.pool.length }, (_, k) => inbox.pool[(offset - k + inbox.pool.length * 4) % inbox.pool.length]);
    return { inbox, msgs, unread: isFront ? 1 + seen : 1, fresh: isFront && seen > 0 };
  };

  return (
    <div className="relative w-full max-w-[540px]">
      {/* the API call that is "running" against the front inbox */}
      <div className="relative z-40 mx-auto mb-12 flex w-fit max-w-full items-center gap-2 rounded-full border border-white/12 bg-white/[0.06] px-4 py-2 font-mono text-[12px] text-white/80 backdrop-blur">
        <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
        <span className="text-white/40">await</span>
        <TypedLine key={front} text={INBOXES[front].call} reduced={reduced} />
      </div>

      <div className="relative h-[330px]">
        {INBOXES.map((_, idx) => {
          const pos = (idx - front + INBOXES.length) % INBOXES.length; // 0 front, 1, 2 behind
          const s = stateFor(idx);
          return (
            <motion.div
              key={idx}
              className="absolute inset-x-0 top-0"
              style={{ zIndex: 30 - pos * 10 }}
              initial={false}
              animate={
                pos === INBOXES.length - 1 && !reduced
                  ? { y: [0, 70, -44], scale: [1, 0.97, 0.9], opacity: [1, 0.4, 0.45] }
                  : { y: -pos * 22, scale: 1 - pos * 0.05, opacity: pos === 0 ? 1 : 0.7 - pos * 0.15 }
              }
              transition={{ duration: pos === INBOXES.length - 1 ? 0.9 : 0.7, ease }}
            >
              <Card {...s} />
            </motion.div>
          );
        })}
      </div>

      <div className="mt-6 flex justify-center gap-2" aria-hidden>
        {INBOXES.map((ib, i) => (
          <span key={ib.address} className={cn("h-1 rounded-full transition-all duration-500", i === front ? "w-6 bg-[#7d97ff]" : "w-1.5 bg-white/25")} />
        ))}
      </div>
    </div>
  );
}

export function HeroStack() {
  return (
    <HeroStage>
      <Stack />
    </HeroStage>
  );
}
