"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterSelect } from "@/components/filters";
import { InboxDot } from "@/components/thread-list";
import { PageHeader } from "@/components/common";
import { EventsChart, Heatmap, RatesChart, zipSeries } from "@/components/charts";
import { Freshness, RangePills, useBreakdown } from "@/components/dashboard";
import { InboxCompare } from "@/components/inbox-compare";
import { SegmentedTabs } from "@/components/common";
import { THRESHOLD_NOTE } from "@/lib/thresholds";
import { useApiData } from "@/components/session";
import type { Bucket, Inbox, RatePoint, Series, UsagePoint } from "@/lib/types";
import { bytes, percent } from "@/lib/format";
import { enc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useDateRange } from "@/components/date-range-picker";
import { NumberTicker } from "@/components/ui/number-ticker";
import { ChartSkeleton, Refreshing, TilesSkeleton, refreshing } from "@/components/loading";

const OUTBOUND = ["message.sent", "message.delivered", "message.bounced", "message.complained", "message.opened"];
const INBOUND = ["message.received", "message.received.spam", "message.received.unauthenticated", "message.received.blocked"];
const ALL = "__all__";

const asPercent = (n: number) => percent(n, 1);
const MAX_COMPARE_DAYS = 31;

function total(s: Bucket[] | undefined) {
  return (s ?? []).reduce((n, b) => n + b.count, 0);
}

export default function AnalyticsPage() {
  const [range, r, setRange] = useDateRange();
  const [scope, setScope] = useState(ALL);
  const base = scope === ALL ? "/v0" : `/v0/inboxes/${enc(scope)}`;
  // Ranges that run up to now refresh; a finished range (Yesterday, a custom past range) does not change.
  // A new range or scope keeps the last numbers and charts on screen until its own data arrives.
  const opts = { keepPreviousData: true, ...(r?.live ? { refreshInterval: 60_000 } : {}) };
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const outQ = useApiData<Series<Bucket>>(r && `${base}/metrics/events?event_types=${OUTBOUND.join(",")}&period=${r.period}&${r.query}`, opts);
  const inbQ = useApiData<Series<Bucket>>(r && `${base}/metrics/events?event_types=${INBOUND.join(",")}&period=${r.period}&${r.query}`, opts);
  const ratesQ = useApiData<Series<RatePoint>>(r?.ratesReady ? `${base}/metrics/rates?period=${r.ratePeriod}&window=86400&${r.query}` : null, opts);
  const usageQ = useApiData<Series<UsagePoint>>(`${base}/metrics/usage?period=3600`, { keepPreviousData: true });
  const [out, inb, rates, usage] = [outQ.data, inbQ.data, ratesQ.data, usageQ.data];
  const [heat, setHeat] = useState<"message.sent" | "message.received">("message.sent");
  const [tz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const heatQ = useApiData<{ days: number[][] }>(`${base}/metrics/heatmap?event_type=${heat}&days=28&tz=${encodeURIComponent(tz)}`, { keepPreviousData: true, refreshInterval: 5 * 60_000 });
  // The comparison table covers at most 31 days; longer ranges compare the last 30.
  const longRange = !!r && r.spanHours > MAX_COMPARE_DAYS * 24;
  const [last30] = useState(() => `start=${new Date(Math.floor(Date.now() / 3600_000) * 3600_000 - 30 * 86400_000).toISOString()}`);
  const compareQuery = r ? (longRange ? last30 : r.query) : null;
  const breakdownQ = useBreakdown(scope === ALL && compareQuery ? `/v0/metrics/breakdown?${compareQuery}` : null, { refreshInterval: r?.live ? 60_000 : 0 });

  const sent = total(out?.["message.sent"]);
  const delivered = total(out?.["message.delivered"]);
  const opened = total(out?.["message.opened"]);
  const latest = (k: string) => usage?.[k]?.at(-1)?.value;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Telemetry"
        description="Email volume, bounce and complaint rates, when mail goes out, and how each inbox is doing."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect
              label="Inbox"
              value={scope}
              defaultValue={ALL}
              align="end"
              mono
              options={[{ value: ALL, label: "All" }, ...(inboxes?.inboxes ?? []).map((i) => ({ value: i.inbox_id, label: i.inbox_id, icon: <InboxDot address={i.inbox_id} /> }))]}
              onChange={setScope}
            />
            <RangePills id="telemetry-range" range={range} resolved={r} onChange={setRange} />
          </div>
        }
      />
      <Freshness live={!!r?.live} updatedAt={outQ.updatedAt} every={60_000} className="-mt-3" />

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { k: "Sent", q: outQ, v: out ? sent : undefined, foot: r ? r.phrase : "" },
          { k: "Delivery rate", q: outQ, v: out ? (sent ? delivered / sent : null) : undefined, pct: true, foot: out ? `${delivered.toLocaleString()} of ${sent.toLocaleString()} sent` : "" },
          { k: "Open rate", q: outQ, v: out ? (sent ? opened / sent : null) : undefined, pct: true, foot: out ? `${opened.toLocaleString()} opens · tracked sends only` : "" },
          { k: "Received", q: inbQ, v: inb ? total(inb["message.received"]) : undefined, foot: inb ? `${total(inb["message.received.spam"]).toLocaleString()} more went to spam` : "" },
        ].map((s) => (
          <div key={s.k} className="rounded-lg border border-border bg-card px-4 py-3">
            <dt className="text-[13px] font-medium text-muted-foreground">{s.k}</dt>
            <dd className={cn("mt-1 font-heading text-2xl font-bold tracking-[-0.03em] transition-opacity duration-200", refreshing(s.q) && "opacity-50 delay-150")}>
              {s.v === undefined ? <Skeleton className="h-8 w-16" /> : s.v === null ? "—" : <NumberTicker value={s.v} format={s.pct ? asPercent : undefined} />}
            </dd>
            <dd className="mt-0.5 truncate text-xs text-muted-foreground">{s.foot || "\u00a0"}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Outbound</CardTitle>
            <CardDescription>Sent, delivered, bounced, complained and opened{r ? ` · ${r.bucketLabel.toLowerCase()}, ${r.phrase}` : ""}</CardDescription>
          </CardHeader>
          <CardContent>
            {out ? (
              <Refreshing active={refreshing(outQ)}>
              <EventsChart
                spanHours={r?.spanHours ?? 24}
                data={zipSeries(out, OUTBOUND)}
                config={{
                  message_sent: { label: "Sent", color: "var(--chart-2)" },
                  message_delivered: { label: "Delivered", color: "var(--chart-1)" },
                  message_bounced: { label: "Bounced", color: "var(--chart-4)" },
                  message_complained: { label: "Complained", color: "var(--chart-3)" },
                  message_opened: { label: "Opened", color: "var(--chart-5)" },
                }}
              />
              </Refreshing>
            ) : (
              <ChartSkeleton legend={5} />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Inbound</CardTitle>
            <CardDescription>Delivered to inboxes, spam, unauthenticated and blocked{r ? ` · ${r.bucketLabel.toLowerCase()}, ${r.phrase}` : ""}</CardDescription>
          </CardHeader>
          <CardContent>
            {inb ? (
              <Refreshing active={refreshing(inbQ)}>
              <EventsChart
                spanHours={r?.spanHours ?? 24}
                data={zipSeries(inb, INBOUND)}
                config={{
                  message_received: { label: "Received", color: "var(--chart-1)" },
                  message_received_spam: { label: "Spam", color: "var(--chart-4)" },
                  message_received_unauthenticated: { label: "Unauthenticated", color: "var(--chart-3)" },
                  message_received_blocked: { label: "Blocked", color: "var(--chart-5)" },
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
            <CardTitle className="text-sm">Bounce and complaint rates</CardTitle>
            <CardDescription>Each point covers the 24 hours before it. Dashed lines mark where domain warnings start and where sending pauses.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {r && !r.ratesReady ? <p className="py-20 text-center text-sm text-muted-foreground">Not enough of this range has passed yet.</p> : rates ? <Refreshing active={refreshing(ratesQ)}><RatesChart bounce={rates.bounce ?? []} complaint={rates.complaint ?? []} spanHours={r?.spanHours ?? 24} /></Refreshing> : <ChartSkeleton legend={2} />}
            <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">{THRESHOLD_NOTE}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Usage</CardTitle>
            <CardDescription>Current totals</CardDescription>
          </CardHeader>
          <CardContent>
            {usage ? (
              <Refreshing active={refreshing(usageQ)}>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
                {[
                  ["Storage", latest("storage_bytes") !== undefined ? bytes(latest("storage_bytes")!) : "—"],
                  ["Messages", latest("message_count")?.toLocaleString() ?? "—"],
                  ["Threads", latest("thread_count")?.toLocaleString() ?? "—"],
                  ["Inboxes", latest("inbox_count")?.toLocaleString() ?? "—"],
                  ["Domains", latest("domain_count")?.toLocaleString() ?? "—"],
                  ["Pods", latest("pod_count")?.toLocaleString() ?? "—"],
                ]
                  .filter(([, v]) => v !== "—" || scope === ALL)
                  .map(([k, v]) => (
                    <div key={k} className="border-b border-border pb-2">
                      <dt className="text-xs text-muted-foreground">{k}</dt>
                      <dd className="font-heading text-xl font-bold tracking-[-0.02em]">{v}</dd>
                    </div>
                  ))}
              </dl>
              </Refreshing>
            ) : (
              <TilesSkeleton />
            )}
          </CardContent>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3 space-y-0">
            <div className="space-y-1.5">
              <CardTitle className="text-sm">When mail {heat === "message.sent" ? "goes out" : "comes in"}</CardTitle>
              <CardDescription>Last 28 days by weekday and hour, in your time zone ({tz})</CardDescription>
            </div>
            <SegmentedTabs id="heat" label="Direction" value={heat} onChange={setHeat} options={[{ id: "message.sent", label: "Sent" }, { id: "message.received", label: "Received" }]} />
          </CardHeader>
          <CardContent>
            {heatQ.data ? (
              <Refreshing active={refreshing(heatQ)}>
                <Heatmap days={heatQ.data.days} noun={heat === "message.sent" ? "sent" : "received"} />
              </Refreshing>
            ) : (
              <ChartSkeleton className="h-48" legend={0} />
            )}
          </CardContent>
        </Card>
        {scope === ALL ? (
          <Card className="xl:col-span-2">
            <CardHeader>
              <CardTitle className="text-sm">Compare inboxes</CardTitle>
              <CardDescription>Sort by any column. Switch to the grid to spot busy or bouncing inboxes at a glance.</CardDescription>
            </CardHeader>
            <CardContent>
              <InboxCompare breakdown={breakdownQ.data} loading={breakdownQ.isLoading} rangeLabel={longRange ? "the last 30 days" : (r?.phrase ?? "")} />
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
