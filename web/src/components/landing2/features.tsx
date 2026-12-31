"use client";

import { useEffect, useState } from "react";
import { BotIcon, CheckIcon, GlobeIcon, MessagesSquareIcon, ShieldCheckIcon, WebhookIcon, InboxIcon } from "lucide-react";
import { LogoMark } from "@/components/logo";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";
import { Sky } from "./sky";
import { EASE } from "./motion";

function Float({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("absolute rounded-[18px] bg-white p-4 text-ink shadow-[0_30px_60px_-28px_rgba(7,11,22,0.6)]", className)}>{children}</div>;
}

function Ok({ children = "Verified" }: { children?: React.ReactNode }) {
  return <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11.5px] font-medium text-emerald-700">{children}</span>;
}

/* ---------- the floating UI on each tile ---------- */

function InboxesArt() {
  return (
    <>
      <Float className="top-[12%] left-[7%] w-[72%]">
        <p className="text-[14px] font-semibold">New inbox</p>
        <div className="mt-3 flex items-center gap-1.5 text-[13.5px]">
          <span className="flex-1 rounded-[9px] border border-ink/12 px-2.5 py-2">support</span>
          <span className="text-ink/40">@</span>
          <span className="flex-1 rounded-[9px] border border-ink/12 px-2.5 py-2">acme.com</span>
        </div>
        <span className="mt-3 block rounded-[9px] bg-ink py-2 text-center text-[13px] font-semibold text-white">Create inbox</span>
      </Float>
      <Float className="right-[6%] bottom-[9%] w-[62%] rotate-[2deg]">
        <ul className="space-y-2 text-[13px]">
          {["support@acme.com", "billing@acme.com", "ava@acme.com"].map((a) => (
            <li key={a} className="flex items-center gap-2">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              <span className="truncate">{a}</span>
              <span className="ml-auto text-[12px] text-ink/40">Ready</span>
            </li>
          ))}
        </ul>
      </Float>
    </>
  );
}

function DomainsArt() {
  return (
    <>
      <Float className="top-[10%] left-[6%] w-[80%]">
        <p className="text-[14px] font-semibold">acme.com</p>
        <ul className="mt-3 divide-y divide-ink/[0.07] text-[13px]">
          {[
            ["MX", "acme.com"],
            ["TXT", "SPF"],
            ["CNAME", "DKIM"],
            ["TXT", "_dmarc"],
          ].map(([t, n]) => (
            <li key={n} className="flex items-center gap-3 py-2">
              <code className="w-12 font-mono text-[12px] text-ink/50">{t}</code>
              <span className="truncate">{n}</span>
              <span className="ml-auto">
                <Ok />
              </span>
            </li>
          ))}
        </ul>
      </Float>
      <Float className="right-[6%] bottom-[8%] flex items-center gap-3 py-3 -rotate-[2deg]">
        <span className="relative h-5 w-9 rounded-full bg-air-blue">
          <span className="absolute top-0.5 right-0.5 size-4 rounded-full bg-white" />
        </span>
        <span className="text-[13px] font-medium">Publish DNS records for me</span>
      </Float>
    </>
  );
}

function ThreadsArt() {
  return (
    <>
      <Float className="top-[11%] left-[7%] w-[78%]">
        <p className="text-[14px] font-semibold">Your demo request</p>
        <ol className="mt-3 space-y-2.5 border-l-2 border-ink/10 pl-4 text-[13px]">
          {[
            ["You wrote", "Mon"],
            ["Follow-up 1", "Wed"],
            ["Follow-up 2", "Fri"],
          ].map(([t, d]) => (
            <li key={t} className="relative flex justify-between text-ink/60">
              <span className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-ink/25" />
              {t}
              <span className="text-ink/40">{d}</span>
            </li>
          ))}
          <li className="relative flex justify-between font-semibold text-ink">
            <span className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-air-blue ring-4 ring-air-blue/15" />
            Maya replied
            <span className="font-normal text-ink/40">Sat</span>
          </li>
        </ol>
      </Float>
      <Float className="right-[7%] bottom-[9%] w-[58%] rotate-[2deg]">
        <p className="font-wide text-[30px] leading-none font-medium tracking-[-0.04em]">2</p>
        <p className="mt-1 text-[13px] text-ink/55">follow-ups before the first reply</p>
      </Float>
    </>
  );
}

function EventsArt() {
  return (
    <>
      <Float className="top-[10%] left-[6%] w-[84%] bg-ink text-white">
        <div className="flex items-center gap-2 text-[12.5px]">
          <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11.5px]">POST</code>
          <span className="truncate text-white/70">agent.acme.com/hooks</span>
        </div>
        <pre className="mt-3 overflow-hidden font-mono text-[12px] leading-relaxed text-white/80">
          {`{
  "type": "message.received",
  "inbox_id": "ava@acme.com",
  "thread_id": "thr_8f2a91",
  "metadata": { "source_id": "acme-site" }
}`}
        </pre>
      </Float>
      <Float className="right-[7%] bottom-[9%] flex items-center gap-2.5 py-3 rotate-[2deg]">
        <Ok>200</Ok>
        <span className="text-[13px] font-medium">Delivered and signed</span>
      </Float>
    </>
  );
}

function GuardrailsArt() {
  return (
    <>
      <Float className="top-[11%] left-[7%] w-[74%]">
        <div className="flex items-baseline justify-between">
          <p className="text-[14px] font-semibold">Sent today</p>
          <p className="text-[13px] text-ink/50">640 of 1,000</p>
        </div>
        <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-ink/[0.07]">
          <div className="h-full w-[64%] rounded-full bg-air-blue" />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 text-[12.5px] text-ink/55">
          <span className="rounded-[10px] bg-ink/[0.04] px-2.5 py-2">
            <b className="block text-[15px] font-semibold text-ink">20,000</b> a month
          </span>
          <span className="rounded-[10px] bg-ink/[0.04] px-2.5 py-2">
            <b className="block text-[15px] font-semibold text-ink">5</b> a second
          </span>
        </div>
      </Float>
      <Float className="right-[6%] bottom-[8%] w-[66%] -rotate-[2deg]">
        <p className="text-[13px] font-semibold">Suppressed</p>
        <ul className="mt-2 space-y-1.5 text-[12.5px]">
          {[
            ["old@northwind.io", "Bounced"],
            ["sam@quillio.com", "Complaint"],
          ].map(([a, r]) => (
            <li key={a} className="flex items-center gap-2">
              <span className="truncate text-ink/70">{a}</span>
              <span className="ml-auto shrink-0 rounded-full bg-air-red/10 px-2 py-0.5 text-[11.5px] font-medium text-air-red">{r}</span>
            </li>
          ))}
        </ul>
      </Float>
    </>
  );
}

function McpArt() {
  return (
    <>
      <Float className="top-[9%] left-[6%] w-[82%]">
        <p className="rounded-[12px] bg-ink/[0.05] px-3 py-2 text-[13px] text-ink/80">Make an inbox for the Fernway client and answer Leo&apos;s email.</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {["create_inbox", "get_thread", "reply_to_message"].map((t) => (
            <code key={t} className="rounded-[7px] bg-air-blue/10 px-2 py-1 font-mono text-[11.5px] text-air-blue">
              {t}
            </code>
          ))}
        </div>
        <div className="mt-3 flex gap-2.5">
          <LogoMark className="size-6 rounded-full bg-air-blue" />
          <p className="text-[13px] leading-snug text-ink/80">Done. fernway@acme.com is live and Leo has his answer in the same thread.</p>
        </div>
      </Float>
      <Float className="right-[7%] bottom-[8%] rotate-[2deg] py-3">
        <p className="text-[13px] font-medium">39 tools, one API key</p>
      </Float>
    </>
  );
}

const FEATURES = [
  {
    id: "inboxes",
    icon: InboxIcon,
    nav: "Inboxes",
    title: "An address for every agent",
    text: "Create inboxes on any domain you own, one at a time or hundreds at once. Each one sends and receives on its own address.",
    points: ["Named or random usernames", "Display names and your own metadata", "API keys scoped to a single inbox"],
    tile: "sky",
    sky: "25% 70%",
    swatch: "bg-air-blue text-white",
    Art: InboxesArt,
  },
  {
    id: "domains",
    icon: GlobeIcon,
    nav: "Domains",
    title: "Your domains, set up for you",
    text: "Add a domain and get every DNS record it needs. We can publish them for you and check DKIM and the receiving MX automatically.",
    points: ["SPF, DKIM and DMARC", "Verification runs on its own", "Move a domain to another pod any time"],
    tile: "bg-[radial-gradient(120%_90%_at_20%_0%,#ffffff,#eef1f8)] border border-ink/[0.08]",
    swatch: "bg-white text-ink ring-1 ring-ink/10",
    Art: DomainsArt,
  },
  {
    id: "threads",
    icon: MessagesSquareIcon,
    nav: "Threads",
    title: "Replies land in the right thread",
    text: "Pass a thread_id to follow up. RabbitMail sets In-Reply-To and the Re: subject, and counts follow-ups before the first reply.",
    points: ["Reply and reply all", "Drafts your team can check first", "Attachments kept with the thread"],
    tile: "bg-ink",
    grain: true,
    swatch: "bg-ink text-white",
    Art: ThreadsArt,
  },
  {
    id: "events",
    icon: WebhookIcon,
    nav: "Events",
    title: "Know the moment someone writes back",
    text: "Signed webhooks or a WebSocket stream for every send, reply, bounce and complaint, with your pod and metadata on each one.",
    points: ["Retries when your endpoint is down", "A signature on every payload", "Your own metadata echoed back"],
    tile: "sky",
    sky: "88% 80%",
    swatch: "bg-[#5b78ea] text-white",
    Art: EventsArt,
  },
  {
    id: "guardrails",
    icon: ShieldCheckIcon,
    nav: "Guardrails",
    title: "Autonomy, with boundaries",
    text: "Agents can send on their own. Bounces and complaints suppress an address before the next send, and limits you choose cap how much goes out.",
    points: ["Daily, monthly and per-second limits", "Roles for owners, admins and members", "Every organization kept apart from the rest"],
    tile: "bg-[radial-gradient(120%_90%_at_80%_0%,#ffffff,#e9ecf2)] border border-ink/[0.08]",
    swatch: "bg-paper text-ink ring-1 ring-ink/10",
    Art: GuardrailsArt,
  },
  {
    id: "mcp",
    icon: BotIcon,
    nav: "MCP",
    title: "Works inside the AI you already use",
    text: "Point Claude, ChatGPT, Cursor or any MCP client at RabbitMail. Your assistant can create inboxes, send, read replies and tidy your data.",
    points: ["The same API key as the REST API", "Send up to 100 messages in one call", "A guide written for agents"],
    tile: "bg-night bg-[radial-gradient(90%_70%_at_70%_0%,rgba(33,67,214,0.45),transparent)]",
    grain: true,
    swatch: "bg-night text-white",
    Art: McpArt,
  },
] as const;

export function Features() {
  const [active, setActive] = useState<string>(FEATURES[0].id);

  useEffect(() => {
    const els = FEATURES.map((f) => document.getElementById(`feature-${f.id}`)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id.replace("feature-", ""));
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="grid gap-12 lg:grid-cols-[210px_1fr] lg:gap-16">
      <nav aria-label="Features" className="hidden lg:block">
        <ul className="sticky top-28 space-y-1">
          {FEATURES.map((f) => {
            const on = active === f.id;
            return (
              <li key={f.id}>
                <a
                  href={`#feature-${f.id}`}
                  aria-current={on ? "true" : undefined}
                  className={cn(
                    "relative flex items-center gap-3 rounded-[14px] px-2.5 py-2 text-[15px] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-air-blue",
                    on ? "font-medium text-ink" : "text-ink/55 hover:text-ink",
                  )}
                >
                  {on && (
                    <motion.span
                      layoutId="feature-active"
                      className="absolute inset-0 rounded-[14px] bg-white shadow-[0_10px_24px_-16px_rgba(13,19,33,0.5)]"
                      transition={{ duration: 0.45, ease: EASE }}
                    />
                  )}
                  <span className={cn("relative flex size-8 items-center justify-center rounded-[10px]", f.swatch)}>
                    <f.icon className="size-4" />
                  </span>
                  <span className="relative">{f.nav}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="space-y-20 sm:space-y-28">
        {FEATURES.map((f) => (
          <article key={f.id} id={`feature-${f.id}`} className="grid scroll-mt-28 items-center gap-8 md:grid-cols-[0.85fr_1.15fr] lg:gap-12">
            <div>
              <span className={cn("flex size-10 items-center justify-center rounded-[12px] lg:hidden", f.swatch)}>
                <f.icon className="size-5" />
              </span>
              <h3 className="mt-4 font-wide text-[clamp(1.6rem,2.6vw,2.1rem)] leading-[1.1] font-medium tracking-[-0.035em] text-ink lg:mt-0">{f.title}</h3>
              <p className="mt-4 text-[16px] leading-relaxed text-ink/65">{f.text}</p>
              <ul className="mt-6 space-y-2.5">
                {f.points.map((p) => (
                  <li key={p} className="flex items-start gap-2.5 text-[15px] text-ink/80">
                    <span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full bg-air-blue text-white">
                      <CheckIcon className="size-3" strokeWidth={3} />
                    </span>
                    {p}
                  </li>
                ))}
              </ul>
            </div>
            <div className={cn("relative aspect-[6/5] overflow-hidden rounded-[32px]", f.tile)} aria-hidden>
              {"sky" in f && <Sky position={f.sky} />}
              {"grain" in f && <div className="grain-strong absolute inset-0" />}
              <f.Art />
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
