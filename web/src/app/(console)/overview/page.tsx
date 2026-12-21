"use client";

import Link from "next/link";
import { ArrowRightIcon, InboxIcon, MailIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { EmptyState, PageHeader } from "@/components/common";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { StateChip, ThreadCounters } from "@/components/thread-list";
import { threadState } from "@/lib/conversation";
import { EventsChart, zipSeries } from "@/components/charts";
import { podParam, useApiData, usePodFilter } from "@/components/session";
import type { Bucket, Organization, RatePoint, Series, Thread } from "@/lib/types";
import { percent, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

const TYPES = ["message.sent", "message.delivered", "message.received", "message.bounced"];

function sum(s: Bucket[] | undefined) {
  return (s ?? []).reduce((n, b) => n + b.count, 0);
}

function Stat({ label, value, hint, tone, format = "number" }: { label: string; value: number | null | undefined; hint?: string; tone?: "good" | "bad"; format?: "number" | "percent" }) {
  return (
    <motion.div variants={staggerItem}>
    <Card className="hover-lift h-full gap-2 py-4 hover:ring-foreground/20">
      <CardHeader className="px-4">
        <CardDescription className="text-xs font-medium uppercase tracking-wide">{label}</CardDescription>
      </CardHeader>
      <CardContent className="px-4">
        {value === undefined ? (
          <Skeleton className="h-8 w-20" />
        ) : (
          <p className={cn("font-mono text-2xl font-semibold tabular-nums", tone === "bad" && "text-destructive", tone === "good" && "text-brand")}>
            {value === null ? "—" : format === "percent" ? percent(value, 1) : <NumberTicker value={value} className="text-inherit" />}
          </p>
        )}
        {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
      </CardContent>
    </Card>
    </motion.div>
  );
}

export default function OverviewPage() {
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const [podId] = usePodFilter();
  const metrics = podId ? `/v0/pods/${podId}/metrics` : "/v0/metrics";
  const { data: events } = useApiData<Series<Bucket>>(`${metrics}/events?event_types=${TYPES.join(",")}&period=3600`, { refreshInterval: 30_000 });
  const { data: rates } = useApiData<Series<RatePoint>>(`${metrics}/rates?period=3600&window=86400`, { refreshInterval: 60_000 });
  const { data: threads } = useApiData<{ threads: Thread[] }>(`/v0/threads?limit=8&replied=true${podParam(podId)}`, { refreshInterval: 30_000 });

  const sent = events ? sum(events["message.sent"]) : undefined;
  const delivered = events ? sum(events["message.delivered"]) : undefined;
  const received = events ? sum(events["message.received"]) : undefined;
  const bounce = rates ? (rates.bounce?.at(-1)?.rate ?? null) : undefined;
  const complaint = rates ? (rates.complaint?.at(-1)?.rate ?? null) : undefined;
  const daily = org?.limits.dailySend ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={`${org?.name ?? "This organization"}: domains, inboxes, mail volume, and anything that needs attention.`}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/analytics">
              Open analytics <ArrowRightIcon />
            </Link>
          </Button>
        }
      />

      <motion.div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" variants={staggerParent} initial="hidden" animate="show">
        <Stat label="Inboxes" value={org?.inbox_count} hint={org?.limits.inboxes ? `of ${org.limits.inboxes} on ${org.plan}` : "unlimited"} />
        <Stat label="Sent · 24h" value={sent} hint={daily ? `daily limit ${daily.toLocaleString()}` : "no daily limit"} />
        <Stat label="Delivered · 24h" value={delivered} />
        <Stat label="Received · 24h" value={received} />
        <Stat label="Bounce rate" value={bounce} format="percent" tone={bounce && bounce > 0.02 ? "bad" : "good"} hint="rolling 24h, hard bounces" />
        <Stat label="Complaint rate" value={complaint} format="percent" tone={complaint && complaint > 0.0008 ? "bad" : "good"} hint="rolling 24h" />
      </motion.div>

      {daily && sent !== undefined ? (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Daily sending used</span>
            <span className="font-mono tabular-nums">
              {sent.toLocaleString()} / {daily.toLocaleString()}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={sent} aria-valuemax={daily} aria-label="Daily sending used">
            <div className={cn("h-full rounded-full transition-[width] duration-500", sent / daily > 0.9 ? "bg-destructive" : "bg-brand")} style={{ width: `${Math.min(100, (sent / daily) * 100)}%` }} />
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm">Mail volume</CardTitle>
            <CardDescription>Hourly, last 24 hours</CardDescription>
          </CardHeader>
          <CardContent>
            {events ? (
              <EventsChart
                spanHours={24}
                data={zipSeries(events, TYPES)}
                config={{
                  message_sent: { label: "Sent", color: "var(--chart-2)" },
                  message_delivered: { label: "Delivered", color: "var(--chart-1)" },
                  message_received: { label: "Received", color: "var(--chart-5)" },
                  message_bounced: { label: "Bounced", color: "var(--chart-4)" },
                }}
              />
            ) : (
              <Skeleton className="h-64 w-full" />
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Latest replies</CardTitle>
            <CardDescription>Conversations where a lead answered</CardDescription>
          </CardHeader>
          <CardContent className="px-2">
            {!threads ? (
              <div className="space-y-2 px-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : threads.threads.length === 0 ? (
              <EmptyState icon={<MailIcon />} title="No replies yet" description="Replies to your emails show up here as they arrive." action={<Button asChild size="sm" variant="outline"><Link href="/mail">Open mail</Link></Button>} />
            ) : (
              <motion.ul className="divide-y divide-border" variants={staggerParent} initial="hidden" animate="show">
                {threads.threads.map((t) => (
                  <motion.li key={t.thread_id} variants={staggerItem}>
                    <Link
                      href={`/mail?thread=${t.thread_id}&in=${encodeURIComponent(t.inbox_id)}`}
                      className="group flex items-start gap-3 rounded-md px-2 py-2.5 transition-colors duration-150 hover:bg-accent"
                    >
                      <InboxIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className={cn("truncate text-sm", t.labels.includes("unread") && "font-semibold")}>{t.subject || "(no subject)"}</p>
                          <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(t.timestamp)}</span>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">{t.preview}</p>
                        <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          {threadState(t) ? <StateChip state={threadState(t)!} /> : null}
                          <span className="min-w-0 flex-1 truncate font-mono">{t.inbox_id}</span>
                          <ThreadCounters t={t} />
                        </p>
                      </div>
                      <ArrowRightIcon className="mt-0.5 size-3.5 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all duration-200 group-hover:translate-x-0 group-hover:opacity-100" />
                    </Link>
                  </motion.li>
                ))}
              </motion.ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
