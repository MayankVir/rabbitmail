import Link from "next/link";
import {
  ArrowUpRightIcon,
  BoxesIcon,
  CheckIcon,
  GlobeIcon,
  KeyRoundIcon,
  MessagesSquareIcon,
  PlusIcon,
  RepeatIcon,
  ShieldCheckIcon,
  UsersIcon,
  WebhookIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { body, display } from "./fonts";
import { Logo, Nav } from "./nav";
import { AGENT_DOC_URL, API_BASE, DOCS_URL } from "./constants";
import { LiveThread } from "./live-thread";
import { CodeTabs } from "./code-tabs";


function Section({ id, className, children }: { id?: string; className?: string; children: React.ReactNode }) {
  return (
    <section id={id} className={cn("scroll-mt-24 px-5 sm:px-8", className)}>
      <div className="mx-auto max-w-6xl">{children}</div>
    </section>
  );
}

function Heading({ title, lead, className, invert }: { title: React.ReactNode; lead?: React.ReactNode; className?: string; invert?: boolean }) {
  return (
    <div className={cn("max-w-2xl", className)}>
      <h2 className={cn("font-display text-[clamp(2rem,4.4vw,3.4rem)] leading-[1.02] font-bold tracking-[-0.035em]", invert ? "text-white" : "text-ink")}>{title}</h2>
      {lead && <p className={cn("mt-4 text-[17px] leading-relaxed", invert ? "text-white/65" : "text-ink/65")}>{lead}</p>}
    </div>
  );
}

/* ---------------- Hero ---------------- */

function Hero() {
  return (
    <Section className="relative overflow-hidden pt-32 pb-20 sm:pt-40 lg:pb-28">
      <div className="paper-grain pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_top,black_30%,transparent_75%)]" aria-hidden />
      <div className="relative grid items-center gap-14 lg:grid-cols-[0.95fr_1.1fr] lg:gap-12">
        <div>
          <a
            href="#mcp"
            className="inline-flex items-center gap-2 rounded-full border border-ink/10 bg-white/80 py-1 pr-3 pl-1 text-[13px] text-ink/75 shadow-sm backdrop-blur transition-colors hover:border-ink/20"
          >
            <span className="rounded-full bg-air-blue px-2 py-0.5 text-[11px] font-semibold text-white">New</span>
            39 MCP tools for Claude, ChatGPT and Cursor
            <ArrowUpRightIcon className="size-3.5" />
          </a>
          <h1 className="mt-6 font-display text-[clamp(2.9rem,7.2vw,5.6rem)] leading-[0.95] font-extrabold tracking-[-0.045em] text-ink">
            Give every agent its own inbox.
          </h1>
          <p className="mt-6 max-w-xl text-[18px] leading-relaxed text-ink/65">
            RabbitMail is the email API for AI agents. Create real inboxes on your own domains, send and follow up, and get every reply back as a
            webhook, all from a few API calls.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="group relative overflow-hidden rounded-2xl bg-ink px-6 py-3.5 text-[16px] font-semibold text-white shadow-[0_14px_30px_-14px_rgba(13,19,33,0.8)] transition-transform hover:-translate-y-0.5 active:scale-[0.97]"
            >
              <span className="airmail absolute inset-x-0 bottom-0 h-[3px] opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
              Create your first inbox
            </Link>
            <a href={DOCS_URL} className="rounded-2xl border border-ink/15 bg-white px-6 py-3.5 text-[16px] font-medium text-ink transition-colors hover:border-ink/30">
              Read the API docs
            </a>
          </div>
          <ul className="mt-9 flex flex-wrap gap-x-6 gap-y-2 text-[14px] text-ink/60">
            {["Your own domains", "DNS verified for you", "Replies as webhooks"].map((t) => (
              <li key={t} className="flex items-center gap-1.5">
                <CheckIcon className="size-4 text-air-blue" strokeWidth={2.5} />
                {t}
              </li>
            ))}
          </ul>
        </div>
        <LiveThread />
      </div>
    </Section>
  );
}

/* ---------------- Use-case marquee ---------------- */

const USES = [
  "Outbound sales agents",
  "Recruiting outreach",
  "Customer support triage",
  "Lead follow-ups",
  "Invoice and receipt parsing",
  "Sign-up verification codes",
  "Partner introductions",
  "Scheduling assistants",
];

function Marquee() {
  return (
    <div className="border-y border-ink/10 bg-white py-5" aria-label="What teams build">
      <div className="flex overflow-hidden [mask-image:linear-gradient(90deg,transparent,black_10%,black_90%,transparent)]">
        <ul className="marquee flex shrink-0 gap-10 pr-10">
          {[...USES, ...USES].map((u, i) => (
            <li key={i} aria-hidden={i >= USES.length} className="flex shrink-0 items-center gap-3 font-display text-[20px] font-semibold tracking-tight whitespace-nowrap text-ink/35">
              <span className={cn("size-2 rotate-45", i % 2 ? "bg-air-red" : "bg-air-blue")} />
              {u}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ---------------- Developers ---------------- */

function Developers() {
  return (
    <Section id="developers" className="py-24 sm:py-32">
      <div className="grid items-end gap-6 lg:grid-cols-[1fr_auto]">
        <Heading title="Your first inbox is one request away." lead="Plain REST with JSON. Bring your own domain, pick a username, and the inbox can send and receive right away." />
        <a href={DOCS_URL} className="inline-flex items-center gap-1.5 text-[15px] font-medium text-air-blue hover:underline">
          Full API reference <ArrowUpRightIcon className="size-4" />
        </a>
      </div>
      <div className="mt-12">
        <CodeTabs />
      </div>
      <dl className="mt-10 grid gap-8 sm:grid-cols-3">
        {[
          ["Idempotent sends", "Retry with the same Idempotency-Key and the email goes out once."],
          ["Threads built in", "Pass thread_id to follow up. In-Reply-To and Re: are set for you."],
          ["Realtime events", "Webhooks or a WebSocket stream for every send, reply and bounce."],
        ].map(([t, d]) => (
          <div key={t} className="border-l-2 border-ink/10 pl-4">
            <dt className="font-display text-[18px] font-semibold tracking-tight text-ink">{t}</dt>
            <dd className="mt-1.5 text-[15px] leading-relaxed text-ink/60">{d}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

/* ---------------- Product bento ---------------- */

function Tile({ className, icon: Icon, title, text, children }: { className?: string; icon: React.ElementType; title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className={cn("group relative flex flex-col overflow-hidden rounded-[28px] border border-ink/10 bg-white p-6 transition-shadow duration-300 hover:shadow-[0_24px_50px_-30px_rgba(13,19,33,0.45)] sm:p-7", className)}>
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-paper text-ink">
          <Icon className="size-[18px]" />
        </span>
        <h3 className="font-display text-[20px] font-semibold tracking-tight text-ink">{title}</h3>
      </div>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-ink/60">{text}</p>
      {children && <div className="mt-6 flex-1">{children}</div>}
    </div>
  );
}

function InboxField() {
  // A field of inboxes; a few light up as if mail is moving through them.
  const cells = Array.from({ length: 120 });
  return (
    <div className="grid grid-cols-12 gap-1 sm:grid-cols-20 lg:grid-cols-24" aria-hidden>
      {cells.map((_, i) => {
        const lit = (i * 37) % 11 === 0;
        const red = (i * 53) % 17 === 0;
        return (
          <span
            key={i}
            className={cn("aspect-square rounded-[4px]", red ? "animate-pulse bg-air-red" : lit ? "animate-pulse bg-air-blue" : "bg-ink/[0.06]")}
            style={lit || red ? { animationDelay: `${(i % 9) * 0.35}s`, animationDuration: "2.6s" } : undefined}
          />
        );
      })}
    </div>
  );
}

function DnsList() {
  const rows = [
    ["MX", "Receiving", "inbound-smtp"],
    ["TXT", "SPF", "v=spf1 include:amazonses.com"],
    ["CNAME", "DKIM × 3", "dkim.amazonses.com"],
    ["TXT", "DMARC", "v=DMARC1; p=none"],
  ];
  return (
    <ul className="space-y-1.5 font-mono text-[12px]">
      {rows.map(([type, name, value]) => (
        <li key={name} className="flex items-center gap-3 rounded-xl bg-paper px-3 py-2">
          <span className="w-12 text-ink/45">{type}</span>
          <span className="w-20 text-ink">{name}</span>
          <span className="hidden flex-1 truncate text-ink/40 sm:block">{value}</span>
          <span className="ml-auto flex items-center gap-1 text-[11px] text-emerald-700">
            <CheckIcon className="size-3.5" strokeWidth={2.5} /> live
          </span>
        </li>
      ))}
    </ul>
  );
}

function EventList() {
  const events = [
    ["message.sent", "bg-ink/40"],
    ["message.delivered", "bg-air-blue"],
    ["message.received", "bg-air-red"],
    ["message.bounced", "bg-amber-500"],
    ["message.complained", "bg-amber-600"],
    ["domain.verified", "bg-emerald-500"],
  ];
  return (
    <ul className="flex flex-wrap gap-1.5 font-mono text-[12px]">
      {events.map(([e, dot]) => (
        <li key={e} className="flex items-center gap-1.5 rounded-full border border-ink/10 px-2.5 py-1 text-ink/70">
          <span className={cn("size-1.5 rounded-full", dot)} />
          {e}
        </li>
      ))}
    </ul>
  );
}

function PodFlow() {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <pre className="flex-1 rounded-2xl bg-ink p-3.5 font-mono text-[11.5px] leading-relaxed text-white/80">
        {`"metadata": {
  "source_id": "bakery-site",
  "campaign_id": "dec-outreach"
}`}
      </pre>
      <span className="self-center font-mono text-ink/30 sm:rotate-0">→</span>
      <div className="flex flex-1 flex-col gap-1.5">
        {[
          ["bakery-site", "12 domains"],
          ["florist-site", "8 domains"],
        ].map(([p, n], i) => (
          <div key={p} className={cn("flex items-center justify-between rounded-xl border px-3 py-2 text-[13px]", i === 0 ? "border-air-blue/40 bg-air-blue/[0.06]" : "border-ink/10")}>
            <span className="flex items-center gap-2 font-medium text-ink">
              <BoxesIcon className="size-3.5 text-air-blue" /> {p}
            </span>
            <span className="text-ink/45">{n}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ThreadMini() {
  const rows = [
    ["First email", "Mon", "out"],
    ["Follow-up 1", "Wed", "out"],
    ["Follow-up 2", "Fri", "out"],
    ["Reply", "Fri", "in"],
  ];
  return (
    <ol className="relative space-y-2 pl-5">
      <span className="absolute top-2 bottom-2 left-[5px] w-px bg-ink/15" aria-hidden />
      {rows.map(([label, day, dir]) => (
        <li key={label} className="relative flex items-center justify-between text-[13px]">
          <span className={cn("absolute -left-5 size-[11px] rounded-full border-2 border-white", dir === "in" ? "bg-air-red" : "bg-ink/30")} />
          <span className={cn(dir === "in" ? "font-semibold text-air-red" : "text-ink/75")}>{label}</span>
          <span className="text-ink/40">{day}</span>
        </li>
      ))}
    </ol>
  );
}

function Product() {
  return (
    <Section id="product" className="bg-paper py-24 sm:py-32">
      <Heading
        title="Everything an agent needs to hold a conversation over email."
        lead="Inboxes, domains, threads and events in one API, with sending limits and reputation checks that keep your domains healthy."
      />
      <div className="mt-14 grid gap-4 md:grid-cols-6">
        <Tile className="md:col-span-4" icon={MessagesSquareIcon} title="Inboxes by the thousand" text="Create inboxes on any domain you own, named or random, one at a time or in bulk with the domain. Each one sends and receives on its own address.">
          <InboxField />
        </Tile>
        <Tile className="md:col-span-2" icon={RepeatIcon} title="Replies and follow-ups" text="Every thread knows how many follow-ups went out before the first reply.">
          <ThreadMini />
        </Tile>
        <Tile className="md:col-span-3" icon={GlobeIcon} title="Your domains, verified for you" text="Add a domain and get every record it needs. We can publish the DNS for you and verify DKIM and the receive MX automatically.">
          <DnsList />
        </Tile>
        <Tile className="md:col-span-3" icon={BoxesIcon} title="Pods from your own metadata" text="Send any metadata you already have. A source_id groups domains and inboxes into a pod per website or lead source, created on first sight.">
          <PodFlow />
        </Tile>
        <Tile className="md:col-span-2" icon={WebhookIcon} title="An event for everything" text="Signed webhooks with your pod, campaign and lead on every payload.">
          <EventList />
        </Tile>
        <Tile className="md:col-span-4" icon={ShieldCheckIcon} title="Reputation guarded" text="Bounces and complaints suppress the address before your next send. Each organization sends through its own isolated SES tenant, under daily and per-second limits you control.">
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              ["Hard bounce", "Suppressed"],
              ["Complaint", "Suppressed"],
              ["Rate limit", "429 + Retry-After"],
            ].map(([k, v]) => (
              <div key={k} className="rounded-2xl bg-paper p-3">
                <p className="text-[12px] text-ink/45">{k}</p>
                <p className="mt-1 font-display text-[15px] font-semibold tracking-tight text-ink">{v}</p>
              </div>
            ))}
          </div>
        </Tile>
      </div>
    </Section>
  );
}

/* ---------------- How a conversation runs (a real sequence) ---------------- */

const FLOW = [
  ["Create an inbox", "POST /v0/inboxes on a verified domain."],
  ["Send the first email", "Idempotent, tagged with your campaign and lead."],
  ["Follow up", "Send again with thread_id. It lands in the same thread."],
  ["Get the reply", "message.received hits your webhook within seconds."],
  ["Answer in-thread", "Reply, forward, or hand off to a person in the console."],
];

function Flow() {
  return (
    <Section className="py-24 sm:py-32">
      <Heading title="How one conversation runs." lead="The same five steps whether your agent handles one lead or ten thousand." />
      <ol className="relative mt-14 grid gap-8 md:grid-cols-5 md:gap-4">
        <span className="airmail absolute top-[19px] right-[10%] left-[10%] hidden h-[3px] rounded-full opacity-80 md:block" aria-hidden />
        {FLOW.map(([t, d], i) => (
          <li key={t} className="relative flex gap-4 md:flex-col md:gap-0">
            <span className="relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full border border-ink/15 bg-white font-display text-[15px] font-bold text-ink shadow-sm">
              {i + 1}
            </span>
            <div className="md:mt-5">
              <h3 className="font-display text-[18px] font-semibold tracking-tight text-ink">{t}</h3>
              <p className="mt-1.5 text-[14px] leading-relaxed text-ink/60">{d}</p>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/* ---------------- MCP ---------------- */

const TOOLS = [
  "create_inbox",
  "send_message",
  "reply_to_message",
  "list_threads",
  "get_thread",
  "add_domain",
  "verify_domain",
  "sync_metadata",
  "resolve_pod",
  "move_domain",
  "list_all_messages",
  "update_thread",
];

function Mcp() {
  return (
    <Section id="mcp" className="relative overflow-hidden bg-ink py-24 sm:py-32">
      <div className="pointer-events-none absolute -top-40 right-[-10%] size-[520px] rounded-full bg-air-blue/25 blur-[120px]" aria-hidden />
      <div className="pointer-events-none absolute bottom-[-30%] left-[-10%] size-[420px] rounded-full bg-air-red/15 blur-[120px]" aria-hidden />
      <div className="relative grid items-center gap-14 lg:grid-cols-2">
        <div>
          <Heading
            invert
            title="Works inside the AI you already use."
            lead="Point Claude, ChatGPT, Cursor or any MCP client at RabbitMail and your assistant can create inboxes, send, read replies and tidy your data with the same API key."
          />
          <ul className="mt-8 flex flex-wrap gap-2">
            {TOOLS.map((t) => (
              <li key={t} className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 font-mono text-[12px] text-white/75">
                {t}
              </li>
            ))}
            <li className="rounded-full px-3 py-1 text-[12px] text-white/45">+27 more</li>
          </ul>
          <a href={AGENT_DOC_URL} className="mt-8 inline-flex items-center gap-1.5 text-[15px] font-medium text-[#aebcff] hover:underline">
            Guide for agents: metadata and pods <ArrowUpRightIcon className="size-4" />
          </a>
        </div>
        <div className="rounded-3xl border border-white/10 bg-white/[0.04] p-2 backdrop-blur">
          <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-white/45">
            <span className="airmail size-3 rounded-sm" aria-hidden /> mcp.json
          </div>
          <pre className="overflow-x-auto rounded-2xl bg-black/30 p-5 font-mono text-[13px] leading-relaxed text-white/85">
            <code>
              {`{
  "mcpServers": {
    "rabbitmail": {
      "type": "http",
      "url": "${API_BASE}/mcp",
      "headers": {
        "Authorization": "Bearer rm_..."
      }
    }
  }
}`}
            </code>
          </pre>
        </div>
      </div>
    </Section>
  );
}

/* ---------------- Boundaries ---------------- */

function Boundaries() {
  const items = [
    [KeyRoundIcon, "Scoped API keys", "Keys for the whole organization, one pod, or a single inbox. A key never sees more than it should."],
    [UsersIcon, "Roles for your team", "Owners, admins and members, each with their own login and only the access they need."],
    [ShieldCheckIcon, "Limits you set", "Daily, monthly and per-second send caps, per plan. Lowering a limit never deletes anything."],
    [BoxesIcon, "Pods keep work apart", "Each website or client in its own pod, with its own domains, inboxes, metrics and keys."],
  ] as const;
  return (
    <Section className="py-24 sm:py-32">
      <div className="grid gap-14 lg:grid-cols-[0.9fr_1.1fr]">
        <Heading title="Autonomy, with boundaries." lead="Agents can send on their own. You decide how far they can go." />
        <dl className="grid gap-x-10 gap-y-10 sm:grid-cols-2">
          {items.map(([Icon, t, d]) => (
            <div key={t}>
              <dt className="flex items-center gap-2.5 font-display text-[18px] font-semibold tracking-tight text-ink">
                <Icon className="size-5 text-air-blue" /> {t}
              </dt>
              <dd className="mt-2 text-[15px] leading-relaxed text-ink/60">{d}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}

/* ---------------- FAQ ---------------- */

const FAQ = [
  ["Do I need my own domain?", "Yes. Every inbox lives on a domain you own, so replies come back to you and the reputation is yours. Add the domain and we give you every DNS record. We can publish them for you and verify them automatically."],
  ["How do replies reach my agent?", "Each reply is stored in its thread and sent to your webhook as message.received, with the thread, the lead and your metadata. You can also listen on a WebSocket or read threads with the API."],
  ["Can I send follow-ups in the same thread?", "Yes. Pass the thread_id when you send. RabbitMail sets In-Reply-To and the Re: subject, and counts follow-ups before the first reply."],
  ["What stops an agent from hurting my domains?", "Bounced and complaining addresses are suppressed automatically, every organization sends through its own SES tenant, and daily and per-second limits cap how much goes out."],
  ["Does it work with Claude or ChatGPT?", "Yes. RabbitMail has an MCP server with 39 tools. Add the URL and your API key to any MCP client."],
  ["What is a pod?", "A group of domains and inboxes for one website, client or lead source. Pods are created from the metadata you send, so you never manage them by hand."],
];

function Faq() {
  return (
    <Section id="faq" className="bg-paper py-24 sm:py-32">
      <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr]">
        <Heading title="Questions, answered." lead={<>Anything else? Write to <a className="text-air-blue hover:underline" href="mailto:hello@rabbitmail.io">hello@rabbitmail.io</a>.</>} />
        <div className="divide-y divide-ink/10 border-y border-ink/10">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group py-5 [&_summary::-webkit-details-marker]:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-display text-[18px] font-semibold tracking-tight text-ink">
                {q}
                <PlusIcon className="size-5 shrink-0 text-ink/40 transition-transform duration-300 group-open:rotate-45" />
              </summary>
              <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink/60">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </Section>
  );
}

/* ---------------- Final CTA + footer ---------------- */

function FinalCta() {
  return (
    <Section className="py-24 sm:py-32">
      <div className="airmail airmail-move rounded-[34px] p-2">
        <div className="relative overflow-hidden rounded-[28px] bg-white px-6 py-16 text-center sm:px-12 sm:py-24">
          <div className="paper-grain pointer-events-none absolute inset-0 opacity-60" aria-hidden />
          <div className="relative">
            <h2 className="mx-auto max-w-3xl font-display text-[clamp(2.4rem,6vw,4.6rem)] leading-[0.98] font-extrabold tracking-[-0.045em] text-ink">
              Your agents are ready to write back.
            </h2>
            <p className="mx-auto mt-5 max-w-lg text-[17px] text-ink/60">Set up a domain, create an inbox and send your first email in a few minutes.</p>
            <div className="mt-9 flex flex-wrap justify-center gap-3">
              <Link href="/signup" className="rounded-2xl bg-ink px-7 py-4 text-[16px] font-semibold text-white transition-transform hover:-translate-y-0.5 active:scale-[0.97]">
                Start free
              </Link>
              <a href="mailto:hello@rabbitmail.io" className="rounded-2xl border border-ink/15 bg-white px-7 py-4 text-[16px] font-medium text-ink hover:border-ink/30">
                Talk to us
              </a>
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}

function Footer() {
  const cols = [
    ["Product", [["Inboxes", "#product"], ["Domains", "#product"], ["Pods", "#product"], ["MCP", "#mcp"]]],
    ["Developers", [["API docs", DOCS_URL], ["Agent guide", AGENT_DOC_URL], ["Quickstart", "#developers"]]],
    ["Account", [["Log in", "/login"], ["Sign up", "/signup"], ["Contact", "mailto:hello@rabbitmail.io"]]],
  ] as const;
  return (
    <footer className="border-t border-ink/10 px-5 pt-16 pb-10 sm:px-8">
      <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-[14px] leading-relaxed text-ink/55">Email inboxes for AI agents. Send, receive and follow up on your own domains.</p>
        </div>
        {cols.map(([title, links]) => (
          <div key={title}>
            <p className="text-[13px] font-semibold text-ink">{title}</p>
            <ul className="mt-3 space-y-2">
              {links.map(([l, href]) => (
                <li key={l}>
                  <a href={href} className="text-[14px] text-ink/55 transition-colors hover:text-ink">
                    {l}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-14 flex max-w-6xl flex-wrap items-center justify-between gap-4 border-t border-ink/10 pt-6 text-[13px] text-ink/45">
        <span>© 2026 RabbitMail</span>
        <span className="flex items-center gap-2">
          <span className="airmail h-2 w-8 rounded-full" aria-hidden /> rabbitmail.io
        </span>
      </div>
    </footer>
  );
}

export function Landing() {
  return (
    <div className={cn(display.variable, body.variable, "min-h-screen bg-[#fbfbfc] font-body text-ink antialiased selection:bg-air-blue selection:text-white")}>
      <Nav />
      <main>
        <Hero />
        <Marquee />
        <Developers />
        <Product />
        <Flow />
        <Mcp />
        <Boundaries />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
