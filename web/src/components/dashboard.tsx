"use client";

/* Building blocks for the Overview and Telemetry dashboards. */

import { useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AlertTriangleIcon, ArrowDownRightIcon, ArrowRightIcon, ArrowUpRightIcon, CheckCircle2Icon, ExternalLinkIcon, GlobeIcon, InboxIcon, MailIcon, WebhookIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { EmptyState, SegmentedTabs } from "@/components/common";
import { DateRangePicker } from "@/components/date-range-picker";
import { ListSkeleton } from "@/components/loading";
import { ThreadView } from "@/components/mail";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { InboxDot, StateChip } from "@/components/thread-list";
import { podParam, useAllInboxes, useApiData } from "@/components/session";
import { threadState } from "@/lib/conversation";
import type { DateRange, Preset, ResolvedRange } from "@/lib/date-range";
import { THRESHOLDS } from "@/lib/thresholds";
import { percent, timeAgo } from "@/lib/format";
import type { Domain, Thread, WebhookDelivery } from "@/lib/types";
import { enc } from "@/lib/api";
import { cn } from "@/lib/utils";

/* ------------------------------ freshness ------------------------------ */

const subscribeSecond = (l: () => void) => {
  const id = setInterval(l, 5_000);
  return () => clearInterval(id);
};
const nowSecond = () => Math.floor(Date.now() / 5_000) * 5_000;

/** "Live · updated 12s ago" for ranges that run to now, "Fixed range" for finished ones. */
export function Freshness({ live, updatedAt, every, compare, className }: { live: boolean; updatedAt: number; every: number; compare?: string; className?: string }) {
  const now = useSyncExternalStore(subscribeSecond, nowSecond, () => 0);
  const ago = updatedAt && now ? Math.max(0, Math.round((now - updatedAt) / 1000)) : null;
  const stale = live && ago !== null && ago > (every / 1000) * 3;
  return (
    <p className={cn("flex items-center gap-2 text-xs text-muted-foreground", className)} aria-live="polite">
      <span className="relative flex size-2">
        {live && !stale ? <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" /> : null}
        <span className={cn("relative inline-flex size-2 rounded-full", !live ? "bg-muted-foreground/50" : stale ? "bg-warning" : "bg-success")} />
      </span>
      {!live ? (
        <span>Fixed range, numbers won&apos;t change{compare ? ` · arrows compare ${compare.replace(/^vs /, "with ")}` : ""}</span>
      ) : ago === null ? (
        <span>Loading…</span>
      ) : (
        <span>
          {stale ? "Delayed" : "Live"} · updated {ago < 10 ? "just now" : ago < 60 ? `${ago}s ago` : `${Math.round(ago / 60)}m ago`} · refreshes every {every / 1000}s
          {compare ? ` · arrows compare ${compare.replace(/^vs /, "with ")}` : ""}
        </span>
      )}
    </p>
  );
}

/* ------------------------------ range pills ----------------------------- */

const QUICK: { id: Preset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
];

/** One click for the ranges people use most; the calendar picker keeps everything else. */
export function RangePills({ range, resolved, onChange, id }: { range: DateRange; resolved: ResolvedRange | null; onChange: (r: DateRange) => void; id: string }) {
  const quick = QUICK.some((q) => q.id === range.preset);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SegmentedTabs
        id={id}
        label="Date range"
        options={QUICK}
        value={quick ? range.preset : ("__other" as Preset)}
        onChange={(p) => onChange({ preset: p })}
      />
      <DateRangePicker range={range} resolved={resolved} onChange={onChange} />
    </div>
  );
}

/* --------------------------------- delta -------------------------------- */

/**
 * Change against the earlier period. `goodWhen` says which direction is good news: more mail sent
 * is neutral-good, a higher bounce rate is bad. Rates compare in percentage points.
 */
export function Delta({ now, before, label, goodWhen = "up", rate = false }: { now: number | null | undefined; before: number | null | undefined; label: string; goodWhen?: "up" | "down"; rate?: boolean }) {
  if (now === undefined || before === undefined) return <span className="block h-4" />;
  if (now === null || before === null) return <span className="block truncate text-xs text-muted-foreground">nothing to compare</span>;
  const diff = now - before;
  const title = `${label}: ${rate ? percent(before, 2) : before.toLocaleString()}`;
  if (!rate && before === 0) return <span className="block truncate text-xs text-muted-foreground" title={title}>{now ? "new" : "same as before"}</span>;
  const pct = rate ? diff * 100 : (diff / before) * 100;
  const flat = Math.abs(pct) < (rate ? 0.005 : 0.5);
  if (flat) return <span className="block truncate text-xs text-muted-foreground" title={title}>same as before</span>;
  const up = diff > 0;
  const good = goodWhen === "up" ? up : !up;
  const Icon = up ? ArrowUpRightIcon : ArrowDownRightIcon;
  const abs = Math.abs(pct);
  const text = rate ? `${abs.toFixed(2)} pts` : `${abs >= 100 ? Math.round(abs).toLocaleString() : abs.toFixed(abs < 10 ? 1 : 0)}%`;
  return (
    <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground" title={title}>
      <span className={cn("inline-flex items-center font-medium tabular-nums", good ? "text-success" : "text-destructive")}>
        <Icon className="size-3.5" aria-hidden />
        <span className="sr-only">{up ? "up" : "down"} </span>
        {text}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/* ---------------------------- outcome bars ------------------------------ */

export interface Outcome {
  key: string;
  label: string;
  value: number;
  color: string;
  note: string;
}

/** What happened to the mail that went out, each as a share of everything sent. */
export function OutcomeBars({ sent, rows, footnote }: { sent: number | undefined; rows: Outcome[]; footnote?: React.ReactNode }) {
  if (sent === undefined) return <ListSkeleton rows={4} icon={false} />;
  if (!sent) return <p className="py-8 text-center text-sm text-muted-foreground">Nothing sent in this range yet.</p>;
  return (
    <div className="space-y-4">
      <dl className="space-y-3.5">
        {rows.map((r) => {
          const share = r.value / sent;
          return (
            <div key={r.key} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <dt className="flex min-w-0 items-baseline gap-2">
                  <span className="font-medium">{r.label}</span>
                  <span className="truncate text-xs text-muted-foreground">{r.note}</span>
                </dt>
                <dd className="shrink-0 tabular-nums">
                  <span className="font-medium">{r.value.toLocaleString()}</span>
                  <span className="ml-2 inline-block w-14 text-right text-xs text-muted-foreground">{percent(share, share < 0.1 ? 2 : 1)}</span>
                </dd>
              </div>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="meter"
                aria-label={`${r.label}: ${r.value.toLocaleString()} of ${sent.toLocaleString()} sent`}
                aria-valuemin={0}
                aria-valuemax={sent}
                aria-valuenow={r.value}
              >
                <motion.div
                  className="h-full rounded-full"
                  style={{ background: r.color }}
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(100, Math.max(share > 0 ? 0.8 : 0, share * 100))}%` }}
                  transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
                />
              </div>
            </div>
          );
        })}
      </dl>
      {footnote ? <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">{footnote}</p> : null}
    </div>
  );
}

/* -------------------------- per-inbox breakdown -------------------------- */

export interface InboxStats {
  inbox_id: string;
  counts: Record<string, number>;
  hard_bounces: number;
  last_event_at: string;
  bounce_rate: number | null;
  complaint_rate: number | null;
}

export interface Breakdown {
  start: string;
  end: string;
  inboxes: InboxStats[];
}

export interface Totals {
  key: string;
  sent: number;
  delivered: number;
  received: number;
  bounced: number;
  hard: number;
  complained: number;
  opened: number;
  bounceRate: number | null;
  complaintRate: number | null;
  last: string | null;
}

export const emptyTotals = (key: string): Totals => ({ key, sent: 0, delivered: 0, received: 0, bounced: 0, hard: 0, complained: 0, opened: 0, bounceRate: null, complaintRate: null, last: null });

export function addTotals(t: Totals, x: InboxStats): Totals {
  const c = x.counts;
  const sent = t.sent + (c["message.sent"] ?? 0);
  const hard = t.hard + x.hard_bounces;
  const complained = t.complained + (c["message.complained"] ?? 0);
  return {
    key: t.key,
    sent,
    delivered: t.delivered + (c["message.delivered"] ?? 0),
    received: t.received + (c["message.received"] ?? 0),
    bounced: t.bounced + (c["message.bounced"] ?? 0),
    hard,
    complained,
    opened: t.opened + (c["message.opened"] ?? 0),
    bounceRate: sent ? hard / sent : null,
    complaintRate: sent ? complained / sent : null,
    last: !t.last || x.last_event_at > t.last ? x.last_event_at : t.last,
  };
}

export const domainOf = (address: string) => address.slice(address.indexOf("@") + 1);

/** Totals per domain, summed from the per-inbox rows. */
export function byDomain(b: Breakdown | undefined): Map<string, Totals> {
  const m = new Map<string, Totals>();
  for (const x of b?.inboxes ?? []) {
    const d = domainOf(x.inbox_id);
    m.set(d, addTotals(m.get(d) ?? emptyTotals(d), x));
  }
  return m;
}

/** The last 7 days per inbox, for tables and the attention card. */
export function useBreakdown(path: string | null, opts: { refreshInterval?: number } = {}) {
  return useApiData<Breakdown>(path, { keepPreviousData: true, refreshInterval: opts.refreshInterval ?? 60_000 });
}

export function weekQuery(now = Date.now()) {
  return `start=${new Date(Math.floor(now / 3600_000) * 3600_000 - 7 * 86400_000).toISOString()}`;
}

/* ---------------------------- needs attention --------------------------- */

interface Issue {
  id: string;
  tone: "bad" | "warn" | "info";
  icon: React.ReactNode;
  title: string;
  detail: string;
  href: string;
}

/** Things worth a look, from data the console already has. Nothing to show is good news, said plainly. */
export function NeedsAttention({ podId, dailyUsed, dailyLimit }: { podId: string; dailyUsed: number | undefined; dailyLimit: number | null }) {
  const [week] = useState(() => weekQuery());
  const domains = useApiData<{ domains: Domain[] }>(`/v0/domains?limit=100${podParam(podId)}`, { refreshInterval: 60_000 });
  const deliveries = useApiData<{ deliveries: WebhookDelivery[] }>("/v0/webhook-deliveries?status=failed&limit=50", { refreshInterval: 60_000 });
  const breakdown = useBreakdown(`${podId ? `/v0/pods/${podId}` : "/v0"}/metrics/breakdown?${week}`);
  const inboxes = useAllInboxes();

  const issues = useMemo<Issue[] | null>(() => {
    if (!domains.data || !breakdown.data || !inboxes.data) return null;
    const out: Issue[] = [];
    if (dailyLimit && dailyUsed !== undefined && dailyUsed / dailyLimit >= 0.8) {
      out.push({
        id: "limit",
        tone: dailyUsed / dailyLimit >= 0.95 ? "bad" : "warn",
        icon: <MailIcon />,
        title: `Daily sending at ${Math.round((dailyUsed / dailyLimit) * 100)}%`,
        detail: `${dailyUsed.toLocaleString()} of ${dailyLimit.toLocaleString()} in the last 24 hours. Sends past the limit wait for the next day.`,
        href: "/billing",
      });
    }
    for (const d of domains.data.domains) {
      if (d.reputation?.suspended_at) {
        out.push({ id: `sus-${d.domain_id}`, tone: "bad", icon: <GlobeIcon />, title: `${d.domain} is paused`, detail: d.reputation.suspended_reason ?? "Sending stopped for a high bounce rate. Receiving still works.", href: "/domains" });
      } else if (d.status === "failed") {
        out.push({ id: `fail-${d.domain_id}`, tone: "bad", icon: <GlobeIcon />, title: `${d.domain} failed verification`, detail: "The DNS records could not be found. Check them and verify again.", href: "/domains" });
      } else if (d.status !== "verified") {
        out.push({ id: `pend-${d.domain_id}`, tone: "info", icon: <GlobeIcon />, title: `${d.domain} isn't verified yet`, detail: "Add its DNS records to start sending from it.", href: "/domains" });
      }
    }
    for (const [domain, t] of byDomain(breakdown.data)) {
      if (t.sent >= 50 && t.bounceRate !== null && t.bounceRate >= THRESHOLDS.domainBounceWarn * 0.8) {
        out.push({
          id: `rate-${domain}`,
          tone: t.bounceRate >= THRESHOLDS.domainBounceWarn ? "bad" : "warn",
          icon: <AlertTriangleIcon />,
          title: `${domain} at ${percent(t.bounceRate, 1)} hard bounces`,
          detail: `Over the last 7 days (${t.hard.toLocaleString()} of ${t.sent.toLocaleString()}). Sending pauses at ${THRESHOLDS.domainBouncePause * 100}%.`,
          href: "/domains",
        });
      }
    }
    const failedHooks = deliveries.data?.deliveries.length ?? 0;
    if (failedHooks) {
      out.push({ id: "hooks", tone: "warn", icon: <WebhookIcon />, title: `${failedHooks}${failedHooks === 50 ? "+" : ""} webhook deliver${failedHooks === 1 ? "y" : "ies"} failing`, detail: "Your endpoint returned errors. They retry on their own.", href: "/errors" });
    }
    const active = new Set(breakdown.data.inboxes.map((x) => x.inbox_id));
    const idle = inboxes.data.filter((i) => !active.has(i.inbox_id) && !i.suspended_at && (!podId || i.pod_id === podId));
    if (idle.length) {
      out.push({
        id: "idle",
        tone: "info",
        icon: <InboxIcon />,
        title: `${idle.length} inbox${idle.length === 1 ? "" : "es"} had no mail in 7 days`,
        detail: idle.slice(0, 3).map((i) => i.inbox_id).join(", ") + (idle.length > 3 ? ` and ${idle.length - 3} more` : ""),
        href: "/inboxes",
      });
    }
    return out;
  }, [domains.data, breakdown.data, inboxes.data, deliveries.data, dailyLimit, dailyUsed, podId]);

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Needs attention</CardTitle>
        <CardDescription>{issues === null ? " " : issues.length ? `${issues.length} thing${issues.length === 1 ? "" : "s"} to look at` : "Domains, limits and webhooks look fine"}</CardDescription>
      </CardHeader>
      <CardContent className="px-2">
        {issues === null ? (
          <ListSkeleton rows={2} />
        ) : issues.length === 0 ? (
          <p className="flex items-center gap-2 px-2 pb-1 text-sm text-muted-foreground">
            <CheckCircle2Icon className="size-4 text-success" /> Nothing needs you right now.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {issues.slice(0, 5).map((i) => (
              <li key={i.id}>
                <Link href={i.href} className="group flex items-start gap-3 rounded-md px-2 py-2 transition-colors duration-150 hover:bg-accent">
                  <span
                    className={cn(
                      "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md [&_svg]:size-3.5",
                      i.tone === "bad" ? "bg-destructive/12 text-destructive" : i.tone === "warn" ? "bg-warning/15 text-warning" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {i.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{i.title}</span>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{i.detail}</span>
                  </span>
                  <ArrowRightIcon className="mt-1 size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all duration-200 group-hover:translate-x-0 group-hover:opacity-100" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/* ------------------------------ replies feed ---------------------------- */

const FEED = [
  { id: "replies", label: "Replies", query: "&replied=true" },
  { id: "unread", label: "Unread", query: "&labels=unread" },
  { id: "spam", label: "Spam", query: "&labels=spam&include_spam=true" },
] as const;
type FeedId = (typeof FEED)[number]["id"];
const FEED_LIMIT = 25;

/**
 * The latest conversations, in tabs. Opening one reads it in a side panel without leaving the
 * dashboard; "Open in Mail" goes to the full view.
 */
export function RepliesFeed({ podId }: { podId: string }) {
  const [tab, setTab] = useState<FeedId>("replies");
  const [open, setOpen] = useState<Thread | null>(null);
  const results = {
    replies: useApiData<{ threads: Thread[] }>(`/v0/threads?limit=${FEED_LIMIT}${FEED[0].query}${podParam(podId)}`, { refreshInterval: 30_000 }),
    unread: useApiData<{ threads: Thread[] }>(`/v0/threads?limit=${FEED_LIMIT}${FEED[1].query}${podParam(podId)}`, { refreshInterval: 30_000 }),
    spam: useApiData<{ threads: Thread[] }>(`/v0/threads?limit=${FEED_LIMIT}${FEED[2].query}${podParam(podId)}`, { refreshInterval: 60_000 }),
  };
  const count = (id: FeedId) => {
    const n = results[id].data?.threads.length;
    return n === undefined ? undefined : n;
  };
  const threads = results[tab].data?.threads;

  return (
    <Card className="gap-3">
      <CardHeader className="gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-sm">Latest conversations</CardTitle>
            <CardDescription>Open one to read it here</CardDescription>
          </div>
          <Button asChild size="sm" variant="ghost" className="-mr-2 text-muted-foreground">
            <Link href="/mail">
              All mail <ArrowRightIcon />
            </Link>
          </Button>
        </div>
        <SegmentedTabs
          id="feed"
          label="Conversations"
          value={tab}
          onChange={setTab}
          options={FEED.map((f) => {
            const n = count(f.id);
            return { id: f.id, label: f.label, count: n === undefined ? undefined : n >= FEED_LIMIT ? `${FEED_LIMIT}+` : n };
          })}
        />
      </CardHeader>
      <CardContent className="px-2">
        {!threads ? (
          <ListSkeleton rows={5} />
        ) : threads.length === 0 ? (
          <EmptyState
            icon={<MailIcon />}
            title={tab === "replies" ? "No replies yet" : tab === "unread" ? "All read" : "No spam"}
            description={tab === "replies" ? "Replies to your emails show up here as they arrive." : tab === "unread" ? "Nothing new since you last looked." : "Mail flagged as spam would show up here."}
          />
        ) : (
          // Capped and scrolling, so a busy day never stretches the cards beside it.
          <motion.ul key={tab} className="max-h-[34rem] divide-y divide-border overflow-y-auto overscroll-contain pr-1 [scrollbar-width:thin]" variants={staggerParent} initial="hidden" animate="show">
            {threads.map((t) => {
              const state = threadState(t);
              const from = t.last_direction === "inbound" ? t.senders[0] : t.recipients[0];
              return (
                <motion.li key={t.thread_id} variants={staggerItem}>
                  <button
                    type="button"
                    onClick={() => setOpen(t)}
                    className={cn("group flex w-full items-start gap-3 rounded-md px-2 py-2.5 text-left transition-colors duration-150 hover:bg-accent", open?.thread_id === t.thread_id && "bg-accent")}
                  >
                    <InboxDot address={t.inbox_id} className="mt-1.5" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className={cn("truncate text-sm", t.labels.includes("unread") && "font-semibold")}>{from ?? t.subject ?? "(no subject)"}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(t.timestamp)}</span>
                      </span>
                      <span className="block truncate text-[13px]">{t.subject || "(no subject)"}</span>
                      <span className="block truncate text-xs text-muted-foreground">{t.preview}</span>
                      <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        {state && state.kind !== "awaiting" ? <StateChip state={state} /> : null}
                        <span className="min-w-0 truncate">{t.inbox_id}</span>
                      </span>
                    </span>
                  </button>
                </motion.li>
              );
            })}
          </motion.ul>
        )}
      </CardContent>

      <Sheet open={!!open} onOpenChange={(v) => (v ? undefined : setOpen(null))}>
        <SheetContent className="w-full gap-0 data-[side=right]:sm:max-w-2xl">
          {/* ThreadView shows the subject and people itself; this bar only adds the way out to the full view. */}
          <SheetHeader className="flex-row items-center justify-between gap-3 border-b border-border py-3 pr-14">
            <SheetTitle className="sr-only">{open?.subject || "(no subject)"}</SheetTitle>
            <SheetDescription className="truncate text-xs">Reading in {open?.inbox_id}</SheetDescription>
            {open ? (
              <Button asChild size="sm" variant="outline" className="shrink-0">
                <Link href={`/mail?thread=${open.thread_id}&in=${enc(open.inbox_id)}`}>
                  Open in Mail <ExternalLinkIcon />
                </Link>
              </Button>
            ) : null}
          </SheetHeader>
          <div className="relative min-h-0 flex-1 overflow-y-auto p-4">
            {open ? <ThreadView key={open.thread_id} inbox={open.inbox_id} threadId={open.thread_id} onBack={() => setOpen(null)} onDeleted={() => setOpen(null)} /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </Card>
  );
}
