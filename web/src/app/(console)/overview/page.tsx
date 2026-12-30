"use client";

import Link from "next/link";
import { ArrowRightIcon, InboxIcon, MailIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { EmptyState, PageHeader } from "@/components/common";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { InboxDot, StateChip } from "@/components/thread-list";
import { threadState } from "@/lib/conversation";
import { EventsChart, zipSeries } from "@/components/charts";
import { podParam, useApiData, usePodFilter } from "@/components/session";
import type { Bucket, Organization, Series, Summary, Thread } from "@/lib/types";
import { DateRangePicker, useDateRange } from "@/components/date-range-picker";
import { percent, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartSkeleton, ListSkeleton, Refreshing, refreshing } from "@/components/loading";

const TYPES = ["message.sent", "message.delivered", "message.received", "message.bounced"];

const asPercent = (n: number) => percent(n, 1);

function Stat({
  label,
  value,
  hint,
  tone,
  format = "number",
  updating = false,
}: {
  label: string;
  value: number | null | undefined;
  hint?: string;
  tone?: "good" | "bad";
  format?: "number" | "percent";
  /** A newer value is loading; the old one stays, dimmed, and counts to the new one when it lands. */
  updating?: boolean;
}) {
  return (
    <motion.div variants={staggerItem}>
    <Card className="hover-lift h-full gap-2 py-4 hover:ring-foreground/20">
      <CardHeader className="px-4">
        <CardDescription className="text-[13px] font-medium">{label}</CardDescription>
      </CardHeader>
      <CardContent className="px-4">
        {value === undefined ? (
          <Skeleton className="h-9 w-20" />
        ) : (
          <p
            className={cn(
              "font-heading text-3xl font-bold tracking-[-0.03em] transition-opacity duration-200",
              tone === "bad" && "text-destructive",
              tone === "good" && "text-brand",
              updating && "opacity-50 delay-150",
            )}
          >
            {value === null ? "—" : <NumberTicker value={value} format={format === "percent" ? asPercent : undefined} />}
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
  const [range, r, setRange] = useDateRange();
  // Ranges that run up to now refresh; a finished range (Yesterday, a custom past range) does not change.
  const live = (ms: number) => (r?.live ? { refreshInterval: ms } : undefined);
  // A new range keeps the last numbers and chart on screen until its own data arrives.
  const eventsQ = useApiData<Series<Bucket>>(r && `${metrics}/events?event_types=${TYPES.join(",")}&period=${r.period}&${r.query}`, { keepPreviousData: true, ...live(30_000) });
  const summaryQ = useApiData<Summary>(r && `${metrics}/summary?${r.query}`, { keepPreviousData: true, ...live(30_000) });
  const events = eventsQ.data;
  const summary = summaryQ.data;
  const updating = refreshing(summaryQ);
  // The daily limit always compares against the last 24 hours, whatever range is picked.
  const { data: day } = useApiData<Summary>(`${metrics}/summary`, { refreshInterval: 30_000 });
  const { data: threads } = useApiData<{ threads: Thread[] }>(`/v0/threads?limit=8&replied=true${podParam(podId)}`, { refreshInterval: 30_000 });

  const sent = summary?.counts["message.sent"];
  const delivered = summary?.counts["message.delivered"];
  const received = summary?.counts["message.received"];
  const bounce = summary ? summary.bounce_rate : undefined;
  const complaint = summary ? summary.complaint_rate : undefined;
  const sent24h = day?.counts["message.sent"];
  const daily = org?.limits.dailySend ?? null;
  const when = r?.short ?? "24h";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={`${org?.name ?? "This organization"}: domains, inboxes, mail volume, and anything that needs attention.`}
        actions={
          <>
            <DateRangePicker range={range} resolved={r} onChange={setRange} />
            <Button asChild variant="outline" size="sm">
              <Link href="/analytics">
                Open analytics <ArrowRightIcon />
              </Link>
            </Button>
          </>
        }
      />

      <motion.div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" variants={staggerParent} initial="hidden" animate="show">
        <Stat label="Inboxes" value={org?.inbox_count} hint={org?.limits.inboxes ? `of ${org.limits.inboxes} on ${org.plan}` : "unlimited"} />
        <Stat label={`Sent · ${when}`} value={sent} updating={updating} hint={daily ? `daily limit ${daily.toLocaleString()}` : "no daily limit"} />
        <Stat label={`Delivered · ${when}`} value={delivered} updating={updating} />
        <Stat label={`Received · ${when}`} value={received} updating={updating} />
        <Stat label={`Bounce rate · ${when}`} value={bounce} updating={updating} format="percent" tone={bounce && bounce > 0.02 ? "bad" : "good"} hint="hard bounces / sent" />
        <Stat label={`Complaint rate · ${when}`} value={complaint} updating={updating} format="percent" tone={complaint && complaint > 0.0008 ? "bad" : "good"} hint="complaints / sent" />
      </motion.div>

      {daily && sent24h !== undefined ? (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Daily sending used (last 24 hours)</span>
            <span className="font-mono tabular-nums">
              {sent24h.toLocaleString()} / {daily.toLocaleString()}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={sent24h} aria-valuemax={daily} aria-label="Daily sending used">
            <div className={cn("h-full rounded-full transition-[width] duration-500", sent24h / daily > 0.9 ? "bg-destructive" : "bg-brand")} style={{ width: `${Math.min(100, (sent24h / daily) * 100)}%` }} />
          </div>
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm">Mail volume</CardTitle>
            <CardDescription>{r ? `${r.bucketLabel}, ${r.phrase}` : "\u00a0"}</CardDescription>
          </CardHeader>
          <CardContent>
            {events ? (
              <Refreshing active={refreshing(eventsQ)}>
              <EventsChart
                spanHours={r?.spanHours ?? 24}
                data={zipSeries(events, TYPES)}
                config={{
                  message_sent: { label: "Sent", color: "var(--chart-2)" },
                  message_delivered: { label: "Delivered", color: "var(--chart-1)" },
                  message_received: { label: "Received", color: "var(--chart-5)" },
                  message_bounced: { label: "Bounced", color: "var(--chart-4)" },
                }}
              />
              </Refreshing>
            ) : (
              <ChartSkeleton />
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
              <ListSkeleton rows={5} />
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
                          {t.labels.includes("unread") && threadState(t) ? <StateChip state={threadState(t)!} /> : null}
                          <InboxDot address={t.inbox_id} />
                          <span className="min-w-0 flex-1 truncate">{t.inbox_id}</span>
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
