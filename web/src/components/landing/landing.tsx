import Link from "next/link";
import {
  ArrowUpRightIcon,
  BanIcon,
  BoxesIcon,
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
import { Logo, Nav } from "./nav";
import { AGENT_DOC_URL, API_BASE, DOCS_URL } from "./constants";
import { HeroStack } from "./hero-stack";
import { Story } from "./story";
import { CodeTabs } from "./code-tabs";
import { Magnetic, RevealText, Spotlight } from "./interactions";
import { Pricing } from "./pricing";
import { DnsList, EventList, Guardrails, InboxField, PodFlow, ThreadMini, ToolChips } from "./tiles";


function Section({ id, className, children }: { id?: string; className?: string; children: React.ReactNode }) {
  return (
    <section id={id} className={cn("scroll-mt-24 px-5 sm:px-8", className)}>
      <div className="mx-auto max-w-6xl">{children}</div>
    </section>
  );
}

function Heading({ title, lead, className, invert }: { title: string; lead?: React.ReactNode; className?: string; invert?: boolean }) {
  return (
    <div className={cn("max-w-2xl", className)}>
      <RevealText text={title} className={cn("font-wide text-[clamp(2rem,4.2vw,3.3rem)] leading-[1.06] font-semibold tracking-[-0.028em]", invert ? "text-white" : "text-ink")} />
      {lead && <p className={cn("mt-4 text-[17px] leading-relaxed", invert ? "text-white/65" : "text-ink/65")}>{lead}</p>}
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
          <div key={t} className="border-l-2 border-ink/10 pl-4 transition-colors duration-300 hover:border-air-blue">
            <dt className="font-semiwide text-[18px] font-semibold tracking-tight text-ink">{t}</dt>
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
    <Spotlight
      tilt={3}
      className={cn("group overflow-hidden rounded-[28px] border border-ink/10 bg-white transition-shadow duration-300 hover:shadow-[0_30px_60px_-34px_rgba(13,19,33,0.5)]", className)}
    >
      <div className="flex h-full flex-col p-6 sm:p-7">
      <div className="flex items-center gap-2.5">
        <span className="flex size-9 items-center justify-center rounded-xl bg-paper text-ink transition-all duration-300 group-hover:-rotate-6 group-hover:bg-air-blue group-hover:text-white">
          <Icon className="size-[18px]" />
        </span>
        <h3 className="font-semiwide text-[20px] font-semibold tracking-tight text-ink">{title}</h3>
      </div>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-ink/60">{text}</p>
      {children && <div className="mt-6 flex-1">{children}</div>}
      </div>
    </Spotlight>
  );
}

function Product() {
  return (
    <Section id="product" className="bg-paper py-24 sm:py-32">
      <Heading
        title="Everything an agentic inbox needs."
        lead="Inboxes, domains, threads and events in one API. Each inbox remembers every conversation, and limits and reputation checks keep your domains healthy."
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
        <Tile className="md:col-span-3" icon={BoxesIcon} title="Pods from your own metadata" text="Send any metadata you already have. A source_id groups domains and inboxes into a pod per website, client or product, created on first sight.">
          <PodFlow />
        </Tile>
        <Tile className="md:col-span-2" icon={WebhookIcon} title="An event for everything" text="Signed webhooks with your pod and your own metadata on every payload.">
          <EventList />
        </Tile>
        <Tile className="md:col-span-4" icon={ShieldCheckIcon} title="Reputation guarded" text="Bounces and complaints suppress the address before your next send. Each organization is isolated from every other, under daily and per-second limits you control.">
          <Guardrails />
        </Tile>
      </div>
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
    <Section id="mcp" className="relative overflow-hidden bg-night py-24 sm:py-32">
      <div className="pointer-events-none absolute -top-40 right-[-10%] size-[520px] rounded-full bg-air-blue/25 blur-[120px]" aria-hidden />
      <div className="relative grid items-center gap-14 lg:grid-cols-2">
        <div>
          <Heading
            invert
            title="Works inside the AI you already use."
            lead="Point Claude, ChatGPT, Cursor or any MCP client at RabbitMail and your assistant can create inboxes, send, read replies and tidy your data with the same API key."
          />
          <ToolChips tools={TOOLS} more={27} />
          <a href={AGENT_DOC_URL} className="mt-8 inline-flex items-center gap-1.5 text-[15px] font-medium text-[#aebcff] hover:underline">
            Guide for agents: metadata and pods <ArrowUpRightIcon className="size-4" />
          </a>
        </div>
        <Spotlight tilt={4} tone="dark" className="rounded-3xl border border-white/10 bg-white/[0.04] p-2 backdrop-blur">
          <div className="flex items-center gap-2 px-3 py-2 text-[12px] text-white/45">
            <span className="size-2 rounded-full bg-air-blue" aria-hidden /> mcp.json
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
        </Spotlight>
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
            <div key={t} className="group">
              <dt className="flex items-center gap-2.5 font-semiwide text-[18px] font-semibold tracking-tight text-ink">
                <span className="flex size-9 items-center justify-center rounded-xl bg-air-blue/[0.08] text-air-blue transition-all duration-300 group-hover:scale-110 group-hover:bg-air-blue group-hover:text-white">
                  <Icon className="size-[18px]" />
                </span>
                {t}
              </dt>
              <dd className="mt-2 text-[15px] leading-relaxed text-ink/60">{d}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="group mt-16 flex flex-col gap-5 rounded-[28px] border border-air-red/20 bg-air-red/[0.04] p-7 transition-colors duration-300 hover:border-air-red/40 sm:flex-row sm:items-center sm:p-9">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-air-red/10 text-air-red transition-transform duration-300 group-hover:-rotate-12">
          <BanIcon className="size-6" />
        </span>
        <div>
          <p className="font-semiwide text-[20px] font-semibold tracking-tight text-ink">No cold email. Ever.</p>
          <p className="mt-1.5 max-w-3xl text-[15px] leading-relaxed text-ink/65">
            RabbitMail is for inboxes people expect to hear from: support, onboarding, scheduling and replies to people who wrote first. We don&apos;t support or allow cold emailing or unsolicited bulk mail.
          </p>
        </div>
      </div>
    </Section>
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
    <Section id="faq" className="bg-paper py-24 sm:py-32">
      <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr]">
        <Heading title="Questions, answered." lead={<>Anything else? Write to <a className="text-air-blue hover:underline" href="mailto:hello@rabbitmail.cc">hello@rabbitmail.cc</a>.</>} />
        <div className="divide-y divide-ink/10 border-y border-ink/10">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group py-5 [&_summary::-webkit-details-marker]:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-semiwide text-[18px] font-semibold tracking-tight text-ink">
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
      <Spotlight tone="dark" className="overflow-hidden rounded-[32px] bg-night">
        <div className="relative px-6 py-20 text-center sm:px-12 sm:py-28">
          <div className="pointer-events-none absolute -top-48 left-1/2 size-[560px] -translate-x-1/2 rounded-full bg-air-blue/30 blur-[130px]" aria-hidden />
          <div className="relative">
            <RevealText
              text="Your agents are ready to write back."
              className="font-wide mx-auto max-w-3xl text-[clamp(2.4rem,6vw,4.6rem)] leading-[1.04] font-semibold tracking-[-0.03em] text-white"
            />
            <p className="mx-auto mt-6 max-w-lg text-[17px] text-white/65">Verify a domain and give your first agent its own inbox in a few minutes.</p>
            <div className="mt-10 flex flex-wrap justify-center gap-3">
              <Magnetic>
                <Link href="/signup" className="rounded-xl bg-white px-7 py-4 text-[16px] font-semibold text-ink transition-transform active:scale-[0.97]">
                  Start free
                </Link>
              </Magnetic>
              <Magnetic>
                <a href="mailto:hello@rabbitmail.cc" className="rounded-xl border border-white/20 px-7 py-4 text-[16px] font-medium text-white transition-colors hover:border-white/45">
                  Talk to us
                </a>
              </Magnetic>
            </div>
          </div>
        </div>
      </Spotlight>
    </Section>
  );
}

export function Footer() {
  const cols = [
    ["Product", [["Inboxes", "/#product"], ["Domains", "/#product"], ["Pricing", "/pricing"], ["MCP", "/#mcp"]]],
    ["Developers", [["API docs", DOCS_URL], ["Agent guide", AGENT_DOC_URL], ["Quickstart", "/#developers"]]],
    ["Account", [["Log in", "/login"], ["Sign up", "/signup"], ["Contact", "mailto:hello@rabbitmail.cc"]]],
  ] as const;
  return (
    <footer className="border-t border-ink/10 px-5 pt-16 pb-10 sm:px-8">
      <div className="mx-auto grid max-w-6xl gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-[14px] leading-relaxed text-ink/55">Agentic inboxes on your own domains. Built for conversations, never for cold email.</p>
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
          rabbitmail.cc
        </span>
      </div>
    </footer>
  );
}

export function Landing() {
  return (
    <div className={cn("min-h-screen bg-[#fbfbfc] font-body text-ink antialiased selection:bg-air-blue selection:text-white")}>
      <Nav />
      <main>
        <HeroStack />
        <Story />
        <Developers />
        <Product />
        <Mcp />
        <Boundaries />
        <Pricing className="bg-[#fbfbfc]" />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </div>
  );
}
