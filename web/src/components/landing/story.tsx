"use client";

import { useRef, useState } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { CornerDownRightIcon, ReplyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Spotlight } from "./interactions";

gsap.registerPlugin(ScrollTrigger, useGSAP);

/* The four panels: what each step looks like from where it happens. */

function Code({ file, children }: { file: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-ink text-white shadow-[0_40px_80px_-40px_rgba(13,19,33,0.7)]">
      <div className="flex items-center justify-between border-b border-white/10 px-5 py-3 text-[12px] text-white/45">
        <span>{file}</span>
        <span className="flex gap-1.5" aria-hidden><span className="size-2 rounded-full bg-white/15" /><span className="size-2 rounded-full bg-white/15" /><span className="size-2 rounded-full bg-white/15" /></span>
      </div>
      <pre className="flex-1 overflow-x-auto p-5 font-mono text-[13px] leading-[1.75] text-white/85 sm:p-6">{children}</pre>
    </div>
  );
}

const k = (s: string) => <span className="text-[#9fb3ff]">{s}</span>;
const v = (s: string) => <span className="text-[#ffb4b6]">{s}</span>;
const dim = (s: string) => <span className="text-white/40">{s}</span>;

function PanelCreate() {
  return (
    <Code file="agent.ts">
      {dim("// one request, one real address")}
      {"\n"}
      <span className="text-white">POST</span> /v0/inboxes{"\n"}
      {"{\n  "}
      {k('"username"')}: {v('"maya"')},{"\n  "}
      {k('"domain"')}: {v('"mail.acme.io"')}
      {"\n}\n\n"}
      <span className="text-emerald-300">201 Created</span>
      {"\n{\n  "}
      {k('"inbox_id"')}: {v('"maya@mail.acme.io"')}
      {"\n}"}
    </Code>
  );
}

function MailCard({ from, addr, to, subject, children, className }: { from: string; addr: string; to: string; subject: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-2xl border border-ink/10 bg-white p-5 shadow-[0_30px_60px_-40px_rgba(13,19,33,0.55)] sm:p-6", className)}>
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ink text-[15px] font-semibold text-white">{from[0]}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold text-ink">
            {from} <span className="font-normal text-ink/45">&lt;{addr}&gt;</span>
          </p>
          <p className="text-[13px] text-ink/45">to {to}</p>
        </div>
      </div>
      <p className="font-semiwide mt-4 text-[18px] font-bold tracking-[-0.01em] text-ink">{subject}</p>
      <div className="mt-2 space-y-2 text-[15px] leading-relaxed text-ink/70">{children}</div>
    </div>
  );
}

function PanelSend() {
  return (
    <div className="flex h-full flex-col justify-center gap-4">
      <p className="w-fit rounded-full bg-ink px-3.5 py-1.5 font-mono text-[12px] text-white/80">POST /v0/inboxes/maya@mail.acme.io/messages/send</p>
      <MailCard from="Maya at Acme" addr="maya@mail.acme.io" to="dan@northwind.com" subject="Your onboarding call">
        <p>Hi Dan, thanks for signing up. Could we find 30 minutes this week to get your team set up?</p>
        <p>Thursday or Friday afternoon both work on our side.</p>
      </MailCard>
    </div>
  );
}

function PanelReply() {
  return (
    <div className="flex h-full flex-col justify-center gap-3">
      <div className="flex items-center gap-2 rounded-2xl border border-ink/10 bg-white/60 px-4 py-3 text-[14px] text-ink/50">
        <CornerDownRightIcon className="size-4" /> Maya at Acme · Your onboarding call
      </div>
      <MailCard from="Dan Reyes" addr="dan@northwind.com" to="maya@mail.acme.io" subject="Re: Your onboarding call" className="border-air-blue/30 ring-4 ring-air-blue/[0.07]">
        <p>Thursday at 3pm works for us. Can you send the invite to me and Priya?</p>
      </MailCard>
      <p className="flex items-center gap-2 pl-1 text-[13px] text-ink/50">
        <ReplyIcon className="size-4 text-air-blue" /> Lands in the same thread, matched by In-Reply-To.
      </p>
    </div>
  );
}

function PanelWebhook() {
  return (
    <Code file="POST your-app.example/hooks/rabbitmail">
      {"{\n  "}
      {k('"event_type"')}: {v('"message.received"')},{"\n  "}
      {k('"pod_id"')}: {v('"pod_northwind"')},{"\n  "}
      {k('"data"')}: {"{\n    "}
      {k('"message"')}: {"{\n      "}
      {k('"from"')}: {v('"dan@northwind.com"')},{"\n      "}
      {k('"thread_id"')}: {v('"th_8f2c"')},{"\n      "}
      {k('"preview"')}: {v('"Thursday at 3pm works…"')},{"\n      "}
      {k('"metadata"')}: {"{ "}
      {k('"campaign_id"')}: {v('"onboarding"')}
      {" }\n    }\n  }\n}"}
    </Code>
  );
}

const STEPS = [
  { title: "Create an inbox", text: "One request on a domain you've verified. The address can send and receive straight away.", Panel: PanelCreate },
  { title: "Your agent writes", text: "Send from that address with your own metadata attached. Retries with the same key never send twice.", Panel: PanelSend },
  { title: "A person replies", text: "The reply is threaded with the first email, so your agent sees the whole conversation.", Panel: PanelReply },
  { title: "Your agent hears it", text: "message.received reaches your webhook within seconds, with the thread and your metadata on it.", Panel: PanelWebhook },
];

export function Story() {
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [pinned, setPinned] = useState(false);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(min-width: 1024px) and (prefers-reduced-motion: no-preference)", () => {
        setPinned(true);
        return () => setPinned(false);
      });
    },
    { scope: root },
  );

  // Built after the pinned layout renders, so the panels exist.
  useGSAP(
    () => {
      if (!pinned) return;
      const panels = gsap.utils.toArray<HTMLElement>(".story-panel");
      gsap.set(panels.slice(1), { autoAlpha: 0, y: 60, scale: 0.96 });
      const tl = gsap.timeline({
        scrollTrigger: {
          trigger: ".story-stage",
          start: "top top",
          end: `+=${STEPS.length * 80}%`,
          pin: true,
          scrub: 0.6,
          onUpdate: (st) => setActive(Math.min(STEPS.length - 1, Math.floor(st.progress * STEPS.length * 0.999))),
        },
      });
      tl.to(".story-rail", { scaleY: 1, ease: "none", duration: STEPS.length }, 0);
      panels.forEach((p, i) => {
        if (i === 0) return;
        tl.to(panels[i - 1], { autoAlpha: 0, y: -50, scale: 0.96, duration: 0.35, ease: "power2.in" }, i - 0.3);
        tl.to(p, { autoAlpha: 1, y: 0, scale: 1, duration: 0.4, ease: "power2.out" }, i - 0.05);
      });
    },
    { scope: root, dependencies: [pinned] },
  );

  return (
    <section ref={root} id="how" className="relative bg-paper">
      {pinned ? (
        <div className="story-stage flex h-svh items-center px-8">
          <div className="mx-auto grid w-full max-w-7xl grid-cols-[0.85fr_1.15fr] items-center gap-16">
            <div>
              <h2 className="font-wide text-[clamp(2.4rem,4.2vw,3.9rem)] leading-[1.04] font-semibold tracking-[-0.03em] text-ink">One inbox, one conversation.</h2>
              <ol className="relative mt-12 space-y-7 pl-10">
                <span className="absolute top-1 bottom-1 left-[13px] w-[3px] rounded-full bg-ink/10" aria-hidden />
                <span className="story-rail absolute bg-air-blue top-1 bottom-1 left-[13px] w-[3px] origin-top scale-y-0 rounded-full" aria-hidden />
                {STEPS.map((s, i) => (
                  <li key={s.title} className="relative">
                    <span
                      className={cn(
                        "absolute top-0 -left-10 flex size-[29px] items-center justify-center rounded-full border-2 text-[13px] font-bold transition-colors duration-500",
                        i <= active ? "border-ink bg-ink text-white" : "border-[#d5d9e0] bg-paper text-ink/45",
                      )}
                    >
                      {i + 1}
                    </span>
                    <div className={cn("transition-opacity duration-500", i === active ? "opacity-100" : "opacity-35")}>
                      <h3 className="font-semiwide text-[21px] font-bold tracking-[-0.015em] text-ink">{s.title}</h3>
                      <p className="mt-1.5 max-w-md text-[16px] leading-relaxed text-ink/65">{s.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            <Spotlight tilt={4} className="h-[480px] rounded-2xl">
              {STEPS.map(({ title, Panel }) => (
                <div key={title} className="story-panel absolute inset-0">
                  <Panel />
                </div>
              ))}
            </Spotlight>
          </div>
        </div>
      ) : (
        <div className="mx-auto max-w-3xl px-5 py-24 sm:px-8">
          <h2 className="font-wide text-[clamp(2.2rem,8vw,3.4rem)] leading-[1.04] font-semibold tracking-[-0.03em] text-ink">One inbox, one conversation.</h2>
          <ol className="mt-12 space-y-14">
            {STEPS.map(({ title, text, Panel }, i) => (
              <li key={title}>
                <div className="flex items-baseline gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ink text-[13px] font-bold text-white">{i + 1}</span>
                  <h3 className="font-semiwide text-[20px] font-bold tracking-[-0.015em] text-ink">{title}</h3>
                </div>
                <p className="mt-2 text-[16px] leading-relaxed text-ink/65">{text}</p>
                <div className="mt-5">
                  <Panel />
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
