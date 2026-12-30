"use client";

import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/components/common";
import { EventsChart, RatesChart, zipSeries } from "@/components/charts";
import { useApiData } from "@/components/session";
import type { Bucket, Inbox, RatePoint, Series, UsagePoint } from "@/lib/types";
import { bytes, percent } from "@/lib/format";
import { enc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { DateRangePicker, useDateRange } from "@/components/date-range-picker";
import { NumberTicker } from "@/components/ui/number-ticker";
import { ChartSkeleton, Refreshing, TilesSkeleton, refreshing } from "@/components/loading";

const OUTBOUND = ["message.sent", "message.delivered", "message.bounced", "message.complained", "message.opened"];
const INBOUND = ["message.received", "message.received.spam", "message.received.unauthenticated", "message.received.blocked"];
const ALL = "__all__";

const asPercent = (n: number) => percent(n, 1);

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

  const sent = total(out?.["message.sent"]);
  const delivered = total(out?.["message.delivered"]);
  const opened = total(out?.["message.opened"]);
  const latest = (k: string) => usage?.[k]?.at(-1)?.value;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Telemetry"
        description="Email volume, bounce and complaint rates, and storage. A domain is suspended when its bounce rate reaches 5%."
        actions={
          <div className="flex flex-wrap gap-2">
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger className="w-60" aria-label="Scope">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All inboxes</SelectItem>
                {inboxes?.inboxes.map((i) => (
                  <SelectItem key={i.inbox_id} value={i.inbox_id}>
                    {i.inbox_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DateRangePicker range={range} resolved={r} onChange={setRange} />
          </div>
        }
      />

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { k: "Sent", q: outQ, v: out ? sent : undefined },
          { k: "Delivery rate", q: outQ, v: out ? (sent ? delivered / sent : null) : undefined, pct: true },
          { k: "Open rate", q: outQ, v: out ? (sent ? opened / sent : null) : undefined, pct: true },
          { k: "Received", q: inbQ, v: inb ? total(inb["message.received"]) : undefined },
        ].map((s) => (
          <div key={s.k} className="rounded-lg border border-border bg-card px-4 py-3">
            <dt className="text-[13px] font-medium text-muted-foreground">{s.k}</dt>
            <dd className={cn("mt-1 font-heading text-2xl font-bold tracking-[-0.03em] transition-opacity duration-200", refreshing(s.q) && "opacity-50 delay-150")}>
              {s.v === undefined ? <Skeleton className="h-8 w-16" /> : s.v === null ? "—" : <NumberTicker value={s.v} format={s.pct ? asPercent : undefined} />}
            </dd>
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
            <CardDescription>Rolling 24-hour window. We suspend sending above 4% hard bounces or 0.1% complaints.</CardDescription>
          </CardHeader>
          <CardContent>{r && !r.ratesReady ? <p className="py-20 text-center text-sm text-muted-foreground">Not enough of this range has passed yet.</p> : rates ? <Refreshing active={refreshing(ratesQ)}><RatesChart bounce={rates.bounce ?? []} complaint={rates.complaint ?? []} spanHours={r?.spanHours ?? 24} /></Refreshing> : <ChartSkeleton legend={2} />}</CardContent>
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
      </div>
    </div>
  );
}
