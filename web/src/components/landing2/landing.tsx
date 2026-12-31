import Link from "next/link";
import {
  ArrowUpRightIcon,
  BanIcon,
  BellRingIcon,
  BoxesIcon,
  CalendarClockIcon,
  CheckIcon,
  GlobeIcon,
  KeyRoundIcon,
  LifeBuoyIcon,
  MailCheckIcon,
  MessagesSquareIcon,
  PlusIcon,
  RepeatIcon,
  SendIcon,
  ShieldCheckIcon,
  WebhookIcon,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import { AGENT_DOC_URL, API_BASE, DOCS_URL } from "@/components/landing/constants";
import { CodeTabs } from "@/components/landing/code-tabs";
import { ADDONS, EVERY_PLAN, PLANS } from "@/components/landing/pricing";
import { Nav } from "./nav";
import { Hero } from "./hero";
import { UseCases } from "./use-cases";
import { Features } from "./features";
import { Cloud, Envelope } from "./sky";

/** Air blue at 9% on white: the pale sky behind the use cases. */
const PALE_SKY = "bg-[#ebeefb]";

function Heading({ title, lead, invert, center, className }: { title: React.ReactNode; lead?: React.ReactNode; invert?: boolean; center?: boolean; className?: string }) {
  return (
    <div className={cn("max-w-2xl", center && "mx-auto text-center", className)}>
      <h2 className={cn("font-wide text-[clamp(2.1rem,4.6vw,3.5rem)] leading-[1.04] font-medium tracking-[-0.045em]", invert ? "text-white" : "text-ink")}>{title}</h2>
      {lead && <p className={cn("mt-5 text-[17px] leading-relaxed", invert ? "text-white/65" : "text-ink/60")}>{lead}</p>}
    </div>
  );
}

/* ---------------- What agents do: two drifting rows of pills ---------------- */

const ROW_A = [
  [LifeBuoyIcon, "Answers support email"],
  [CalendarClockIcon, "Books and moves meetings"],
  [RepeatIcon, "Follows up in the same thread"],
  [MailCheckIcon, "Reads every reply"],
  [GlobeIcon, "Sends from your own domain"],
  [SendIcon, "Sends 100 messages in one request"],
] as const;
const ROW_B = [
  [ShieldCheckIcon, "Skips addresses that bounced"],
  [WebhookIcon, "Signs every webhook"],
  [BoxesIcon, "Keeps each client in its own pod"],
  [KeyRoundIcon, "Uses keys scoped to one inbox"],
  [BellRingIcon, "Hears about replies right away"],
  [MessagesSquareIcon, "Works from Claude, ChatGPT or Cursor"],
] as const;

function PillRow({ items, reverse }: { items: readonly (readonly [React.ElementType, string])[]; reverse?: boolean }) {
  const pills = [...items, ...items];
  return (
    <div className="flex overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_8%,#000_92%,transparent)]">
      <ul className={cn("marquee flex w-max shrink-0 items-center", reverse && "[animation-direction:reverse]")}>
        {pills.map(([Icon, label], i) => (
          <li key={i} className="flex items-center" aria-hidden={i >= items.length}>
            <span className="flex items-center gap-2.5 rounded-full border border-ink/10 bg-white py-2 pr-4 pl-2 text-[15px] whitespace-nowrap text-ink shadow-[0_8px_20px_-16px_rgba(13,19,33,0.5)]">
              <span className={cn("flex size-7 items-center justify-center rounded-full", i % 3 === 1 ? "bg-air-red/10 text-air-red" : "bg-air-blue/10 text-air-blue")}>
                <Icon className="size-3.5" />
              </span>
              {label}
            </span>
            <span className="w-10 border-t-2 border-dotted border-ink/20" />
          </li>
        ))}
      </ul>
    </div>
  );
}

function WhatAgentsDo() {
  return (
    <section className="grid-paper relative pt-72 pb-24 sm:pt-80 sm:pb-28">
      <Heading center className="max-w-4xl px-5" title={<>Your agents, with an inbox<br className="hidden sm:block" /> they can actually use</>} />
      <div className="mt-12 space-y-4">
        <PillRow items={ROW_A} />
        <PillRow items={ROW_B} reverse />
      </div>
    </section>
  );
}

/* ---------------- Developers ---------------- */

function Developers() {
  return (
    <section id="developers" className="scroll-mt-24 bg-paper px-3 py-3 sm:px-5">
      <div className="relative overflow-hidden rounded-[40px] bg-ink px-5 py-20 text-white sm:px-10 sm:py-28 lg:px-16">
        <div className="tex-dots-light pointer-events-none absolute inset-0 opacity-60 [mask-image:linear-gradient(180deg,#000,transparent_60%)]" aria-hidden />
        <div className="relative mx-auto max-w-6xl">
          <div className="grid items-end gap-6 lg:grid-cols-[1fr_auto]">
            <Heading invert title="Your first inbox is one request away" lead="Plain REST with JSON. Bring your own domain, pick a username, and the inbox can send and receive right away." />
            <a href={DOCS_URL} className="inline-flex items-center gap-1.5 text-[15px] font-medium text-white/85 hover:text-white hover:underline">
              Full API reference <ArrowUpRightIcon className="size-4" />
            </a>
          </div>
          <div className="mt-12 rounded-[26px] ring-1 ring-white/10">
            <CodeTabs />
          </div>
          <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_1fr]">
            <dl className="grid gap-7 sm:grid-cols-2 lg:grid-cols-1">
              {[
                ["Sends that go out once", "Retry with the same Idempotency-Key and the email is still sent only once."],
                ["Bursts wait their turn", "Sends above your per-second rate are queued and go out as soon as there is room. Nothing is refused."],
                ["Realtime events", "Webhooks or a WebSocket stream for every send, reply and bounce."],
              ].map(([t, d]) => (
                <div key={t}>
                  <dt className="font-wide text-[18px] font-medium tracking-[-0.02em]">{t}</dt>
                  <dd className="mt-1.5 text-[15px] leading-relaxed text-white/60">{d}</dd>
                </div>
              ))}
            </dl>
            <div className="rounded-[26px] border border-white/10 bg-white/[0.04] p-2">
              <p className="px-3 py-2 text-[13px] text-white/55">Add RabbitMail to any MCP client</p>
              <pre className="overflow-x-auto rounded-[20px] bg-black/30 p-5 font-mono text-[13px] leading-relaxed text-white/85">
                <code>{`{
  "mcpServers": {
    "rabbitmail": {
      "type": "http",
      "url": "${API_BASE}/mcp",
      "headers": { "Authorization": "Bearer rm_..." }
    }
  }
}`}</code>
              </pre>
              <a href={AGENT_DOC_URL} className="m-3 inline-flex items-center gap-1.5 text-[14px] font-medium text-white/85 hover:text-white hover:underline">
                Guide for agents <ArrowUpRightIcon className="size-4" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------- No cold email: an airmail envelope with a postmark ---------------- */

function Postmark() {
  return (
    <svg viewBox="0 0 220 130" className="w-[220px] -rotate-6 text-air-red" aria-hidden>
      {[34, 50, 66, 82, 98].map((y) => (
        <path key={y} d={`M0 ${y} q 12 -9 24 0 t 24 0 t 24 0 t 24 0`} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" opacity="0.85" />
      ))}
      <circle cx="160" cy="65" r="56" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="160" cy="65" r="40" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <defs>
        <path id="pm-arc" d="M 160 65 m -48 0 a 48 48 0 1 1 96 0 a 48 48 0 1 1 -96 0" />
      </defs>
      <text fontSize="10.5" fontWeight="600" letterSpacing="1.4" fill="currentColor">
        <textPath href="#pm-arc">conversations only • rabbitmail.cc •</textPath>
      </text>
      <text x="160" y="62" textAnchor="middle" fontSize="13" fontWeight="700" fill="currentColor">No cold</text>
      <text x="160" y="78" textAnchor="middle" fontSize="13" fontWeight="700" fill="currentColor">email</text>
    </svg>
  );
}

function NoColdEmail() {
  return (
    <section className="bg-paper px-5 py-24 sm:px-8 sm:py-32">
      <div className="airmail-border mx-auto max-w-6xl rounded-[30px] p-[10px] shadow-[0_40px_80px_-50px_rgba(13,19,33,0.55)]">
        <div className="grid items-center gap-8 rounded-[21px] bg-white px-6 py-10 sm:px-12 sm:py-14 md:grid-cols-[1fr_auto]">
          <div>
            <span className="flex size-12 items-center justify-center rounded-[14px] bg-air-red/10 text-air-red">
              <BanIcon className="size-6" />
            </span>
            <h2 className="mt-5 font-wide text-[clamp(1.9rem,3.6vw,2.8rem)] leading-[1.05] font-medium tracking-[-0.04em] text-ink">No cold email. Ever.</h2>
            <p className="mt-4 max-w-2xl text-[16px] leading-relaxed text-ink/65">
              RabbitMail is for inboxes people expect to hear from: support, onboarding, scheduling and replies to people who wrote first. We don&apos;t support or allow cold emailing or unsolicited bulk mail.
            </p>
          </div>
          <Postmark />
        </div>
      </div>
    </section>
  );
}

/* ---------------- Pricing ---------------- */

export function Pricing2() {
  return (
    <section id="pricing" className="grid-paper scroll-mt-24 px-5 py-24 sm:px-8 sm:py-32">
      <div className="mx-auto max-w-6xl">
        <Heading center title="Simple monthly plans" lead="Pay for the inboxes and sending you need. Receiving is unlimited on every plan. Upgrade, downgrade or cancel any time." />
        <div className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((p) => {
            const pop = "popular" in p && p.popular;
            return (
              <div key={p.plan} className={cn("relative flex flex-col rounded-[26px] p-6", pop ? "bg-ink text-white shadow-[0_30px_60px_-30px_rgba(13,19,33,0.7)]" : "border border-ink/10 bg-white text-ink")}>
                <div className="flex items-center justify-between">
                  <p className="font-wide text-[18px] font-medium tracking-[-0.02em]">{p.name}</p>
                  {pop && <span className="rounded-full bg-air-blue px-2.5 py-1 text-[12px] font-semibold text-white">Most popular</span>}
                </div>
                <p className={cn("mt-1 min-h-10 text-[14px] leading-snug", pop ? "text-white/60" : "text-ink/55")}>{p.lead}</p>
                <p className="mt-5 font-wide text-[46px] leading-none font-medium tracking-[-0.05em]">
                  ${p.price}
                  <span className={cn("font-body text-[15px] font-normal tracking-normal", pop ? "text-white/55" : "text-ink/50")}> a month</span>
                </p>
                <ul className="mt-6 flex-1 space-y-2.5">
                  {p.rows.map((r) => (
                    <li key={r} className={cn("flex items-start gap-2.5 text-[15px]", pop ? "text-white/85" : "text-ink/80")}>
                      <CheckIcon className={cn("mt-0.5 size-4 shrink-0", pop ? "text-white" : "text-air-blue")} />
                      {r}
                    </li>
                  ))}
                </ul>
                <Link
                  href={`/signup?plan=${p.plan}`}
                  className={cn(
                    "mt-8 rounded-[11px] px-4 py-3 text-center text-[15px] font-semibold transition-transform hover:-translate-y-px active:scale-[0.98]",
                    pop ? "bg-white text-ink" : "bg-ink text-white",
                  )}
                >
                  Get {p.name}
                </Link>
              </div>
            );
          })}
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
          <div className="rounded-[26px] border border-ink/10 bg-white p-6">
            <p className="font-wide text-[16px] font-medium text-ink">On every plan</p>
            <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {EVERY_PLAN.map((r) => (
                <li key={r} className="flex items-start gap-2.5 text-[15px] text-ink/75">
                  <CheckIcon className="mt-0.5 size-4 shrink-0 text-air-blue" />
                  {r}
                </li>
              ))}
            </ul>
            <p className="mt-6 font-wide text-[16px] font-medium text-ink">Add-ons</p>
            <ul className="mt-3 divide-y divide-ink/10">
              {ADDONS.map(([name, what, price]) => (
                <li key={name} className="flex items-baseline justify-between gap-4 py-2.5 text-[15px]">
                  <span>
                    <span className="font-medium text-ink">{name}</span> <span className="text-ink/50">{what}</span>
                  </span>
                  <span className="shrink-0 font-medium text-ink">{price} a month</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="sky relative flex flex-col justify-between overflow-hidden rounded-[26px] p-6 text-white">
            <Cloud shape="small" className="-right-10 -bottom-8 w-[200px]" />
            <div className="relative">
              <p className="font-wide text-[18px] font-medium">Enterprise</p>
              <p className="mt-2 max-w-sm text-[15px] leading-relaxed text-white/75">Your own volume, a dedicated sending IP, higher sending rates and priority support. Priced for how you use it.</p>
            </div>
            <a
              href="mailto:hello@rabbitmail.cc?subject=RabbitMail%20Enterprise"
              className="relative mt-8 self-start rounded-[11px] bg-white px-5 py-3 text-center text-[15px] font-semibold text-ink transition-transform hover:-translate-y-px active:scale-[0.98]"
            >
              Talk to us
            </a>
          </div>
        </div>
        <p className="mt-6 text-center text-[13px] text-ink/45">Prices in US dollars. Taxes are added at checkout where they apply.</p>
      </div>
    </section>
  );
}

/* ---------------- FAQ ---------------- */

const FAQ = [
  ["Do I need my own domain?", "Yes. Every inbox lives on a domain you own, so replies come back to you and the reputation is yours. Add the domain and we give you every DNS record. We can publish them for you and verify them automatically."],
  ["How do replies reach my agent?", "Each reply is stored in its thread and sent to your webhook as message.received, with the thread, the sender and your metadata. You can also listen on a WebSocket or read threads with the API."],
  ["Can I send follow-ups in the same thread?", "Yes. Pass the thread_id when you send. RabbitMail sets In-Reply-To and the Re: subject, and counts follow-ups before the first reply."],
  ["What stops an agent from hurting my domains?", "Bounced and complaining addresses are suppressed automatically, every organization is isolated from the others, and daily and per-second limits cap how much goes out."],
  ["Can I use RabbitMail for cold email?", "No. We don't support or allow cold emailing. RabbitMail gives agents inboxes for conversations people expect: support, onboarding, scheduling, replies to people who wrote first. Unsolicited bulk sending is against our terms."],
  ["Does it work with Claude or ChatGPT?", "Yes. RabbitMail has an MCP server with 39 tools. Add the URL and your API key to any MCP client."],
  ["What is a pod?", "A group of domains and inboxes for one website, client or product. Pods are created from the metadata you send, so you never manage them by hand."],
];

function Faq() {
  return (
    <section id="faq" className="scroll-mt-24 bg-paper px-5 py-24 sm:px-8 sm:py-32">
      <div className="mx-auto grid max-w-6xl gap-12 lg:grid-cols-[0.8fr_1.2fr]">
        <Heading
          title="Everything else you might ask"
          lead={
            <>
              Anything we missed? Write to{" "}
              <a className="text-air-blue hover:underline" href="mailto:hello@rabbitmail.cc">
                hello@rabbitmail.cc
              </a>
              .
            </>
          }
        />
        <div className="divide-y divide-ink/10 rounded-[26px] border border-ink/10 bg-white px-6">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group py-5 [&_summary::-webkit-details-marker]:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 rounded-md text-[17px] font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-air-blue">
                {q}
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ink/[0.05] transition-colors group-open:bg-air-blue group-open:text-white">
                  <PlusIcon className="size-4 transition-transform duration-300 group-open:rotate-45" />
                </span>
              </summary>
              <p className="mt-3 max-w-2xl pr-10 text-[15px] leading-relaxed text-ink/60">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---------------- Closing sky + footer ---------------- */

function FinalCta() {
  return (
    <section className="bg-paper px-3 pb-3 sm:px-5">
      <div className="sky relative overflow-hidden rounded-[40px] px-6 py-24 text-center sm:py-32">
        <div className="pointer-events-none absolute inset-0" aria-hidden>
          <Cloud shape="tall" className="-bottom-16 -left-20 w-[420px]" />
          <Cloud shape="wide" tone="mist" className="-right-24 -bottom-20 w-[460px]" />
          <Cloud shape="small" className="top-10 right-[12%] hidden w-[150px] md:block" />
          <Envelope className="absolute top-[18%] left-[12%] hidden w-16 -rotate-12 md:block" />
          <Envelope className="absolute right-[22%] bottom-[30%] hidden w-12 rotate-[14deg] md:block" />
        </div>
        <div className="relative">
          <h2 className="mx-auto max-w-3xl font-wide text-[clamp(2.4rem,6vw,4.4rem)] leading-[1.02] font-medium tracking-[-0.05em] text-white">Your agents are ready to write back</h2>
          <p className="mx-auto mt-6 max-w-lg text-[17px] text-white/80">Verify a domain and give your first agent its own inbox in a few minutes.</p>
          <div className="mt-10 flex flex-wrap justify-center gap-3">
            <Link href="/signup" className="flex h-12 items-center rounded-[11px] bg-ink px-7 text-[15px] font-semibold text-white transition-transform hover:-translate-y-px active:scale-[0.98]">
              Start free
            </Link>
            <a href="mailto:hello@rabbitmail.cc" className="flex h-12 items-center rounded-[11px] bg-white px-7 text-[15px] font-semibold text-ink transition-transform hover:-translate-y-px active:scale-[0.98]">
              Talk to us
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  const cols = [
    ["Product", [["Try it", "#demo"], ["Use cases", "#use-cases"], ["Features", "#features"], ["Pricing", "#pricing"]]],
    ["Developers", [["API docs", DOCS_URL], ["Agent guide", AGENT_DOC_URL], ["Quickstart", "#developers"]]],
    ["Account", [["Log in", "/login"], ["Sign up", "/signup"], ["Contact", "mailto:hello@rabbitmail.cc"]]],
  ] as const;
  return (
    <footer className="bg-paper px-3 sm:px-5">
      <div className="rounded-t-[40px] bg-ink px-5 pt-16 pb-10 text-white sm:px-10">
        <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <Logo markClassName="bg-white text-ink" />
            <p className="mt-4 max-w-xs text-[14px] leading-relaxed text-white/55">Agentic inboxes on your own domains. Built for conversations, never for cold email.</p>
          </div>
          {cols.map(([title, links]) => (
            <div key={title}>
              <p className="text-[13px] font-semibold">{title}</p>
              <ul className="mt-3 space-y-2">
                {links.map(([l, href]) => (
                  <li key={l}>
                    <a href={href} className="text-[14px] text-white/55 transition-colors hover:text-white">
                      {l}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mx-auto mt-14 flex max-w-6xl flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-6 text-[13px] text-white/45">
          <span>© 2026 RabbitMail</span>
          <span>rabbitmail.cc</span>
        </div>
      </div>
    </footer>
  );
}

export function Landing2() {
  return (
    <div className="min-h-screen bg-paper font-body text-ink antialiased selection:bg-air-blue selection:text-white">
      <Nav />
      <main>
        <Hero />
        <WhatAgentsDo />
        <section id="use-cases" className={cn("relative scroll-mt-20 rounded-t-[48px] px-5 py-24 sm:px-8 sm:py-32", PALE_SKY)}>
          <div className="mx-auto max-w-6xl">
            <Heading title="One inbox per agent, whatever the job" lead="Pick a job and see what the inbox looks like. The same API runs all of them." />
            <div className="mt-12">
              <UseCases />
            </div>
          </div>
        </section>
        <section id="features" className="grid-paper relative -mt-12 scroll-mt-20 rounded-t-[48px] px-5 py-24 sm:px-8 sm:py-32">
          <div className="mx-auto max-w-6xl">
            <Heading title="Everything an inbox needs, in one API" lead="Inboxes, domains, threads and events, with guardrails that keep your domains healthy while agents work on their own." />
            <div className="mt-16">
              <Features />
            </div>
          </div>
        </section>
        <Developers />
        <NoColdEmail />
        <Pricing2 />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
