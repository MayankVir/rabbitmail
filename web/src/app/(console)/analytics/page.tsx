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
import { DateRangePicker, useDateRange } from "@/components/date-range-picker";

const OUTBOUND = ["message.sent", "message.delivered", "message.bounced", "message.complained", "message.opened"];
const INBOUND = ["message.received", "message.received.spam", "message.received.unauthenticated", "message.received.blocked"];
const ALL = "__all__";

function total(s: Bucket[] | undefined) {
  return (s ?? []).reduce((n, b) => n + b.count, 0);
}

export default function AnalyticsPage() {
  const [range, r, setRange] = useDateRange();
  const [scope, setScope] = useState(ALL);
  const base = scope === ALL ? "/v0" : `/v0/inboxes/${enc(scope)}`;
  // Ranges that run up to now refresh; a finished range (Yesterday, a custom past range) does not change.
  const live = r?.live ? { refreshInterval: 60_000 } : undefined;
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const { data: out } = useApiData<Series<Bucket>>(r && `${base}/metrics/events?event_types=${OUTBOUND.join(",")}&period=${r.period}&${r.query}`, live);
  const { data: inb } = useApiData<Series<Bucket>>(r && `${base}/metrics/events?event_types=${INBOUND.join(",")}&period=${r.period}&${r.query}`, live);
  const { data: rates } = useApiData<Series<RatePoint>>(r?.ratesReady ? `${base}/metrics/rates?period=${r.ratePeriod}&window=86400&${r.query}` : null, live);
  const { data: usage } = useApiData<Series<UsagePoint>>(`${base}/metrics/usage?period=3600`);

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
          { k: "Sent", v: out ? sent.toLocaleString() : null },
          { k: "Delivery rate", v: out ? (sent ? percent(delivered / sent, 1) : "—") : null },
          { k: "Open rate", v: out ? (sent ? percent(opened / sent, 1) : "—") : null, hint: "tracked sends only" },
          { k: "Received", v: inb ? total(inb["message.received"]).toLocaleString() : null },
        ].map((s) => (
          <div key={s.k} className="rounded-lg border border-border bg-card px-4 py-3">
            <dt className="text-[13px] font-medium text-muted-foreground">{s.k}</dt>
            <dd className="mt-1 font-heading text-2xl font-bold tracking-[-0.03em]">{s.v ?? <Skeleton className="h-7 w-16" />}</dd>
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
            ) : (
              <Skeleton className="h-64 w-full" />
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
            ) : (
              <Skeleton className="h-64 w-full" />
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Bounce and complaint rates</CardTitle>
            <CardDescription>Rolling 24-hour window. We suspend sending above 4% hard bounces or 0.1% complaints.</CardDescription>
          </CardHeader>
          <CardContent>{r && !r.ratesReady ? <p className="py-20 text-center text-sm text-muted-foreground">Not enough of this range has passed yet.</p> : rates ? <RatesChart bounce={rates.bounce ?? []} complaint={rates.complaint ?? []} spanHours={r?.spanHours ?? 24} /> : <Skeleton className="h-64 w-full" />}</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Usage</CardTitle>
            <CardDescription>Current totals</CardDescription>
          </CardHeader>
          <CardContent>
            {usage ? (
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
            ) : (
              <Skeleton className="h-48 w-full" />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
