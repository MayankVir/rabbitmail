"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import { BoxesIcon, CheckIcon, ChevronsUpDownIcon, GlobeIcon, InboxIcon, MessagesSquareIcon, RotateCcwIcon, WebhookIcon } from "lucide-react";
import { LogoMark } from "@/components/logo";
import { cn } from "@/lib/utils";
import { Envelope } from "./sky";

type Job = "support" | "scheduling" | "onboarding";
type Phase = "idle" | "flying" | "landed" | "typing" | "sent";
type Ev = { id: number; type: "message.received" | "message.sent"; detail: string };

const JOBS: Record<Job, { label: string; name: string; email: string; subject: string; body: string; reply: (agent: string, company: string) => string }> = {
  support: {
    label: "Support",
    name: "Maya Chen",
    email: "maya@northwind.io",
    subject: "Charged twice this month",
    body: "Hi, I can see two charges for December on my card. Could you check what happened?",
    reply: (a, c) => `Hi Maya, thanks for flagging this. I found the duplicate charge from December 3 and refunded it. It will be back on your card in 3 to 5 days.\n\n${a}, ${c} support`,
  },
  scheduling: {
    label: "Scheduling",
    name: "Leo Martins",
    email: "leo@fernway.co",
    subject: "Can we move Thursday?",
    body: "Something came up on Thursday. Could we do Friday afternoon instead?",
    reply: (a, c) => `Hi Leo, no problem. Friday at 2:00 or 3:30 pm both work. I've held 2:00 pm and sent you a new invite. Reply with the other time if that suits you better.\n\n${a}, ${c}`,
  },
  onboarding: {
    label: "Onboarding",
    name: "Priya Raman",
    email: "priya@cobaltlabs.io",
    subject: "Re: Welcome to {company}",
    body: "Thanks for the welcome! How do I invite the rest of my team?",
    reply: (a, c) => `Hi Priya, glad you're here. Open Settings, then Team, and add their emails. Each person gets an invite link that works for 7 days. Want me to send the invites for you?\n\n${a}, ${c}`,
  },
};

const OLDER = [
  { name: "Sam Rivera", subject: "Invoice for November", snippet: "Got it, thank you!", time: "9:12" },
  { name: "Elena Ruiz", subject: "Reset link not arriving", snippet: "That worked, all sorted now.", time: "Yesterday" },
  { name: "Tom Becker", subject: "A question about exports", snippet: "Perfect, that's what I needed.", time: "Tue" },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 20);
const host = (s: string) => s.toLowerCase().replace(/^https?:\/\//, "").replace(/[^a-z0-9.-]/g, "").slice(0, 30);
const titleCase = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const initials = (n: string) => n.split(" ").map((p) => p[0]).join("").slice(0, 2);

export function InboxDemo({ startDelay = 0 }: { startDelay?: number }) {
  const [agent, setAgent] = useState("Ava");
  const [domain, setDomain] = useState("acme.com");
  const [job, setJob] = useState<Job>("support");
  const [run, setRun] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [typed, setTyped] = useState(0);
  const [events, setEvents] = useState<Ev[]>([]);
  const frame = useRef<HTMLDivElement>(null);
  const inView = useInView(frame, { once: true, amount: 0.35 });
  const reduce = useReducedMotion();
  const firstRun = useRef(true);
  const evId = useRef(0);

  const agentName = agent.trim() || "Ava";
  const user = slug(agent) || "agent";
  const dom = host(domain).includes(".") ? host(domain) : "acme.com";
  const company = titleCase(dom.split(".")[0]);
  const address = `${user}@${dom}`;
  const j = JOBS[job];
  const subject = j.subject.replace("{company}", company);
  const reply = j.reply(agentName, company);
  const arrived = phase === "landed" || phase === "typing" || phase === "sent";

  const push = (type: Ev["type"], detail: string) => setEvents((e) => [...e, { id: ++evId.current, type, detail }].slice(-3));

  // Typing a new name or domain replays the demo once the person pauses.
  const edited = useRef(false);
  useEffect(() => {
    if (!edited.current) return;
    const t = setTimeout(() => setRun((r) => r + 1), 900);
    return () => clearTimeout(t);
  }, [agent, domain]);

  // One run: an envelope flies in, the mail lands, the agent writes back.
  useEffect(() => {
    if (!inView) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
    const mail = JOBS[job];
    if (reduce) {
      at(0, () => {
        setPhase("sent");
        setTyped(Number.MAX_SAFE_INTEGER);
        setEvents([
          { id: ++evId.current, type: "message.received", detail: mail.email },
          { id: ++evId.current, type: "message.sent", detail: mail.email },
        ]);
      });
    } else {
      const d = firstRun.current ? startDelay : 120;
      firstRun.current = false;
      at(0, () => {
        setPhase("idle");
        setTyped(0);
        setEvents([]);
      });
      at(d, () => setPhase("flying"));
      at(d + 1150, () => {
        setPhase("landed");
        push("message.received", mail.email);
      });
      at(d + 2300, () => setPhase("typing"));
    }
    return () => timers.forEach(clearTimeout);
    // The run counter is the replay trigger; job is read fresh on each run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, inView, reduce]);

  const typedAll = typed >= reply.length;

  useEffect(() => {
    if (phase !== "typing" || typedAll) return;
    const id = setInterval(() => setTyped((t) => t + 3), 26);
    return () => clearInterval(id);
  }, [phase, typedAll]);

  useEffect(() => {
    if (phase !== "typing" || !typedAll) return;
    const t = setTimeout(() => {
      setPhase("sent");
      push("message.sent", JOBS[job].email);
    }, 450);
    return () => clearTimeout(t);
  }, [phase, typedAll, job]);

  const pickJob = (next: Job) => {
    setJob(next);
    setRun((r) => r + 1);
  };

  return (
    <div>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-3 rounded-[22px] border border-white/25 bg-air-blue/70 p-3 shadow-[0_20px_50px_-30px_rgba(8,16,70,0.6)] backdrop-blur-xl">
        <label className="flex flex-col gap-1.5">
          <span className="pl-1 text-[13px] text-white/80">Agent name</span>
          <input
            value={agent}
            maxLength={20}
            onChange={(e) => {
              edited.current = true;
              setAgent(e.target.value);
            }}
            className="h-10 w-36 rounded-[10px] bg-white px-3 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="pl-1 text-[13px] text-white/80">Your domain</span>
          <input
            value={domain}
            maxLength={30}
            spellCheck={false}
            onChange={(e) => {
              edited.current = true;
              setDomain(e.target.value);
            }}
            className="h-10 w-44 rounded-[10px] bg-white px-3 text-[15px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="pl-1 text-[13px] text-white/80" id="demo-job">
            What it does
          </span>
          <div role="radiogroup" aria-labelledby="demo-job" className="flex h-10 items-center gap-1 rounded-[12px] bg-ink/25 p-1">
            {(Object.keys(JOBS) as Job[]).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={job === k}
                onClick={() => pickJob(k)}
                className={cn(
                  "relative h-8 rounded-[9px] px-3 text-[14px] font-medium transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-white",
                  job === k ? "text-ink" : "text-white/80 hover:text-white",
                )}
              >
                {job === k && <motion.span layoutId="job-active" className="absolute inset-0 rounded-[9px] bg-white" transition={{ duration: 0.4, ease: [0.2, 0.7, 0.2, 1] }} />}
                <span className="relative">{JOBS[k].label}</span>
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setRun((r) => r + 1)}
          className="ml-auto flex h-10 items-center gap-2 rounded-[10px] px-3 text-[14px] font-medium text-white/85 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
        >
          <RotateCcwIcon className="size-4" /> Replay
        </button>
      </div>

      <p className="sr-only" aria-live="polite">
        {arrived ? `${j.name} wrote to ${address}. ${phase === "sent" ? `${agentName} replied in the same thread.` : `${agentName} is replying.`}` : ""}
      </p>

      <div ref={frame} className="relative mt-3 rounded-[30px] border border-white/40 bg-white/25 p-2 shadow-[0_50px_100px_-40px_rgba(8,16,70,0.7)] backdrop-blur-xl" aria-hidden>
        <AnimatePresence>
          {phase === "flying" && (
            <motion.div
              key={`env-${run}`}
              className="pointer-events-none absolute z-20 w-16 sm:w-20"
              initial={{ left: "88%", top: "-38%", rotate: -22, scale: 1.15, opacity: 0 }}
              animate={{ left: ["88%", "62%", "33%"], top: ["-38%", "-22%", "17%"], rotate: [-22, -8, 6], scale: [1.15, 1, 0.5], opacity: [0, 1, 1] }}
              exit={{ opacity: 0, scale: 0.3, transition: { duration: 0.15 } }}
              transition={{ duration: 1.1, ease: [0.45, 0, 0.25, 1], times: [0, 0.5, 1] }}
            >
              <Envelope className="w-full" />
            </motion.div>
          )}
        </AnimatePresence>

        <div className="grid h-[520px] overflow-hidden rounded-[23px] bg-white text-ink md:grid-cols-[280px_1fr] lg:grid-cols-[200px_290px_1fr]">
          {/* Sidebar */}
          <div className="hidden flex-col border-r border-ink/[0.07] bg-[#fafbfc] p-3 lg:flex">
            <div className="flex items-center gap-2 rounded-[10px] px-1.5 py-1.5">
              <LogoMark className="size-6 rounded-[7px]" />
              <span className="truncate text-[14px] font-semibold">{company}</span>
              <ChevronsUpDownIcon className="ml-auto size-3.5 text-ink/35" />
            </div>
            <p className="mt-5 px-2 text-[12px] text-ink/45">Inboxes</p>
            <ul className="mt-1.5 space-y-0.5 text-[13px]">
              <li className="flex items-center gap-2 rounded-[8px] bg-ink/[0.06] px-2 py-1.5 font-medium">
                <span className="size-1.5 shrink-0 rounded-full bg-air-blue" />
                <span className="truncate">{address}</span>
                <AnimatePresence>
                  {phase === "landed" || phase === "typing" ? (
                    <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} className="ml-auto rounded-full bg-air-blue px-1.5 text-[11px] leading-[18px] text-white">
                      1
                    </motion.span>
                  ) : null}
                </AnimatePresence>
              </li>
              {["hello", "billing"].map((u) => (
                <li key={u} className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-ink/60">
                  <span className="size-1.5 shrink-0 rounded-full bg-ink/15" />
                  <span className="truncate">
                    {u}@{dom}
                  </span>
                </li>
              ))}
            </ul>
            <ul className="mt-5 space-y-0.5 border-t border-ink/[0.07] pt-4 text-[13px] text-ink/60">
              {[
                [MessagesSquareIcon, "Threads"],
                [GlobeIcon, "Domains"],
                [WebhookIcon, "Webhooks"],
                [BoxesIcon, "Pods"],
              ].map(([Icon, l]) => {
                const I = Icon as React.ElementType;
                return (
                  <li key={l as string} className="flex items-center gap-2 px-2 py-1.5">
                    <I className="size-3.5" /> {l as string}
                  </li>
                );
              })}
            </ul>
            <div className="mt-auto flex items-center gap-2 rounded-[10px] border border-ink/[0.07] bg-white px-2.5 py-2 text-[12px] text-ink/60">
              <span className="flex size-4 items-center justify-center rounded-full bg-emerald-500 text-white">
                <CheckIcon className="size-2.5" strokeWidth={3} />
              </span>
              <span className="truncate">{dom} verified</span>
            </div>
          </div>

          {/* Thread list */}
          <div className="hidden min-w-0 flex-col border-r border-ink/[0.07] md:flex">
            <div className="flex items-center gap-2 border-b border-ink/[0.07] px-4 py-3.5">
              <InboxIcon className="size-4 text-ink/45" />
              <span className="truncate text-[14px] font-semibold">{address}</span>
            </div>
            <ul className="min-h-0 flex-1 overflow-hidden">
              <AnimatePresence initial={false}>
                {arrived && (
                  <motion.li
                    key={`new-${run}`}
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    transition={{ duration: 0.4, ease: [0.2, 0.7, 0.2, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="relative border-b border-ink/[0.06] bg-air-blue/[0.06] px-4 py-3">
                      <span className="absolute inset-y-0 left-0 w-[3px] bg-air-blue" />
                      <div className="flex items-center gap-2">
                        {phase !== "sent" && <span className="size-2 shrink-0 rounded-full bg-air-blue" />}
                        <span className="truncate text-[14px] font-semibold">{j.name}</span>
                        <span className="ml-auto shrink-0 text-[12px] text-ink/45">now</span>
                      </div>
                      <p className="mt-0.5 truncate text-[13px] font-medium">{subject}</p>
                      {phase === "sent" ? (
                        <p className="mt-0.5 flex items-center gap-1 text-[13px] text-ink/50">
                          <CheckIcon className="size-3 shrink-0 text-emerald-600" strokeWidth={3} />
                          <span className="truncate">
                            {agentName}: {reply}
                          </span>
                        </p>
                      ) : (
                        <p className="mt-0.5 truncate text-[13px] text-ink/50">{j.body}</p>
                      )}
                    </div>
                  </motion.li>
                )}
              </AnimatePresence>
              {OLDER.map((t) => (
                <li key={t.subject} className="border-b border-ink/[0.06] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] text-ink/80">{t.name}</span>
                    <span className="ml-auto shrink-0 text-[12px] text-ink/40">{t.time}</span>
                  </div>
                  <p className="mt-0.5 truncate text-[13px] text-ink/70">{t.subject}</p>
                  <p className="mt-0.5 flex items-center gap-1 truncate text-[13px] text-ink/45">
                    <CheckIcon className="size-3 shrink-0 text-emerald-600" strokeWidth={3} /> {t.snippet}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          {/* Thread view */}
          <div className="flex min-w-0 flex-col">
            {arrived ? (
              <motion.div key={`thread-${run}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex min-h-0 flex-1 flex-col">
                <div className="border-b border-ink/[0.07] px-5 py-3.5">
                  <p className="truncate text-[16px] font-semibold tracking-[-0.01em]">{subject}</p>
                  <p className="mt-0.5 truncate text-[13px] text-ink/50">
                    {j.email} to {address}
                  </p>
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-hidden px-5 py-4">
                  <div className="flex gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ink/[0.06] text-[12px] font-semibold text-ink/70">{initials(j.name)}</span>
                    <div className="min-w-0 rounded-[14px] rounded-tl-[4px] bg-ink/[0.045] px-4 py-3">
                      <p className="text-[13px] font-semibold">
                        {j.name} <span className="font-normal text-ink/45">just now</span>
                      </p>
                      <p className="mt-1 text-[14px] leading-relaxed text-ink/80">{j.body}</p>
                    </div>
                  </div>
                  {(phase === "typing" || phase === "sent") && (
                    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-row-reverse gap-3">
                      <LogoMark className="size-8 rounded-full bg-air-blue" />
                      <div className="min-w-0 max-w-[92%] rounded-[14px] rounded-tr-[4px] border border-air-blue/15 bg-air-blue/[0.05] px-4 py-3">
                        <p className="flex items-center gap-2 text-[13px] font-semibold">
                          {agentName}
                          {phase === "sent" ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                              <CheckIcon className="size-3" strokeWidth={3} /> Sent from {address}
                            </span>
                          ) : (
                            <span className="text-[12px] font-normal text-ink/45">writing a reply</span>
                          )}
                        </p>
                        <p className="mt-1 whitespace-pre-line text-[14px] leading-relaxed text-ink/85">
                          {phase === "sent" ? reply : reply.slice(0, typed)}
                          {phase === "typing" && <span className="caret ml-px inline-block h-[1.05em] w-[2px] translate-y-[3px] bg-air-blue" />}
                        </p>
                      </div>
                    </motion.div>
                  )}
                </div>
              </motion.div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
                <Envelope className="w-12 opacity-40 drop-shadow-none" />
                <p className="text-[14px] text-ink/45">New mail for {address} lands here.</p>
              </div>
            )}

            <div className="border-t border-ink/[0.07] bg-[#fafbfc] px-5 py-3">
              <p className="text-[12px] text-ink/45">Webhook events</p>
              <ul className="mt-1.5 h-[52px] space-y-1 overflow-hidden">
                <AnimatePresence initial={false}>
                  {events.map((e) => (
                    <motion.li
                      key={e.id}
                      layout
                      initial={{ opacity: 0, x: -6 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0 }}
                      className="flex items-center gap-2.5 text-[12.5px]"
                    >
                      <span className={cn("size-1.5 rounded-full", e.type === "message.sent" ? "bg-emerald-500" : "bg-air-blue")} />
                      <code className="font-mono text-ink/80">{e.type}</code>
                      <span className="truncate text-ink/45">{e.detail}</span>
                      <span className="ml-auto shrink-0 rounded bg-emerald-500/10 px-1.5 font-mono text-[11px] text-emerald-700">200</span>
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
