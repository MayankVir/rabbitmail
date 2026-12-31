import Link from "next/link";
import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Mirrors the server's plan list (server/src/lib/services.ts and domain/billing/catalog.ts). */
export const PLANS = [
  {
    plan: "starter",
    name: "Starter",
    price: 12,
    lead: "For a first agent in production.",
    rows: ["100 inboxes", "25 custom domains", "20,000 emails a month", "Up to 1,000 a day", "25 GB storage"],
  },
  {
    plan: "pro",
    name: "Pro",
    price: 24,
    lead: "For a team of agents talking to customers.",
    rows: ["250 inboxes", "50 custom domains", "50,000 emails a month", "Up to 2,500 a day", "50 GB storage"],
    popular: true,
  },
  {
    plan: "business",
    name: "Business",
    price: 49,
    lead: "For products where every user gets an inbox.",
    rows: ["500 inboxes", "100 custom domains", "100,000 emails a month", "Up to 5,000 a day", "100 GB storage"],
  },
  {
    plan: "startup",
    name: "Startup",
    price: 149,
    lead: "For high volume, with no monthly cap.",
    rows: ["Unlimited inboxes", "150 custom domains", "10,000 emails a day", "No monthly cap", "200 GB storage"],
  },
];

export const EVERY_PLAN = ["Unlimited receiving", "REST API, webhooks and MCP server", "Threads, drafts and follow-ups", "Bounce and complaint protection"];

export const ADDONS = [
  ["Extra sends", "+1,000 emails a month and +100 a day", "$1"],
  ["Extra domain", "One more custom domain", "$1"],
  ["Extra storage", "50 GB more stored mail", "$2"],
];

export function Pricing({ className, headingLevel = "h2" }: { className?: string; headingLevel?: "h1" | "h2" }) {
  const H = headingLevel;
  return (
    <section id="pricing" className={cn("scroll-mt-24 px-5 py-24 sm:px-8 sm:py-32", className)}>
      <div className="mx-auto max-w-6xl">
        <div className="max-w-2xl">
          <H className="font-wide text-[clamp(2rem,4.2vw,3.3rem)] leading-[1.06] font-semibold tracking-[-0.028em] text-ink">Simple monthly plans.</H>
          <p className="mt-4 text-[17px] leading-relaxed text-ink/65">
            Pay for the inboxes and sending you need. Receiving is unlimited on every plan. Upgrade, downgrade or cancel any time.
          </p>
        </div>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {PLANS.map((p) => (
            <div
              key={p.plan}
              className={cn(
                "relative flex flex-col rounded-3xl border bg-white p-6",
                p.popular ? "border-air-blue shadow-[0_24px_60px_-30px_rgba(46,108,246,0.55)]" : "border-ink/10",
              )}
            >
              {p.popular ? (
                <span className="absolute -top-3 left-6 rounded-full bg-air-blue px-3 py-1 text-[12px] font-semibold text-white">Most popular</span>
              ) : null}
              <p className="font-semiwide text-[18px] font-semibold text-ink">{p.name}</p>
              <p className="mt-1 min-h-10 text-[14px] leading-snug text-ink/55">{p.lead}</p>
              <p className="mt-5 font-wide text-[44px] leading-none font-semibold tracking-[-0.03em] text-ink">
                ${p.price}
                <span className="font-body text-[15px] font-normal tracking-normal text-ink/50"> / month</span>
              </p>
              <ul className="mt-6 flex-1 space-y-2.5">
                {p.rows.map((r) => (
                  <li key={r} className="flex items-start gap-2.5 text-[15px] text-ink/80">
                    <CheckIcon className="mt-0.5 size-4 shrink-0 text-air-blue" />
                    {r}
                  </li>
                ))}
              </ul>
              <Link
                href={`/signup?plan=${p.plan}`}
                className={cn(
                  "mt-8 rounded-xl px-4 py-3 text-center text-[15px] font-semibold transition-transform hover:-translate-y-px active:scale-[0.97]",
                  p.popular ? "bg-ink text-white" : "border border-ink/15 text-ink hover:border-ink/35",
                )}
              >
                Get {p.name}
              </Link>
            </div>
          ))}
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
          <div className="rounded-3xl border border-ink/10 bg-white p-6">
            <p className="font-semiwide text-[16px] font-semibold text-ink">On every plan</p>
            <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {EVERY_PLAN.map((r) => (
                <li key={r} className="flex items-start gap-2.5 text-[15px] text-ink/75">
                  <CheckIcon className="mt-0.5 size-4 shrink-0 text-air-blue" />
                  {r}
                </li>
              ))}
            </ul>
            <p className="mt-6 font-semiwide text-[16px] font-semibold text-ink">Add-ons</p>
            <ul className="mt-3 divide-y divide-ink/10">
              {ADDONS.map(([name, what, price]) => (
                <li key={name} className="flex items-baseline justify-between gap-4 py-2.5 text-[15px]">
                  <span className="text-ink/80">
                    <span className="font-medium text-ink">{name}</span> <span className="text-ink/50">· {what}</span>
                  </span>
                  <span className="shrink-0 font-medium text-ink">{price}/mo</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col justify-between rounded-3xl bg-night p-6 text-white">
            <div>
              <p className="font-semiwide text-[18px] font-semibold">Enterprise</p>
              <p className="mt-2 text-[15px] leading-relaxed text-white/65">
                Your own volume, a dedicated sending IP, higher sending rates and priority support. Priced for how you use it.
              </p>
            </div>
            <a
              href="mailto:hello@rabbitmail.cc?subject=RabbitMail%20Enterprise"
              className="mt-8 rounded-xl bg-white px-4 py-3 text-center text-[15px] font-semibold text-ink transition-transform hover:-translate-y-px active:scale-[0.97]"
            >
              Talk to us
            </a>
          </div>
        </div>
        <p className="mt-6 text-[13px] text-ink/45">Prices in US dollars. Taxes are added at checkout where they apply.</p>
      </div>
    </section>
  );
}
