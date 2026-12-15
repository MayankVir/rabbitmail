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

const RANGES = {
  "24h": { hours: 24, period: 3600, label: "Last 24 hours" },
  "7d": { hours: 168, period: 6 * 3600, label: "Last 7 days" },
  "30d": { hours: 720, period: 86400, label: "Last 30 days" },
} as const;
type RangeKey = keyof typeof RANGES;

const OUTBOUND = ["message.sent", "message.delivered", "message.bounced", "message.complained", "message.opened"];
const INBOUND = ["message.received", "message.received.spam", "message.received.unauthenticated", "message.received.blocked"];
const ALL = "__all__";

function total(s: Bucket[] | undefined) {
  return (s ?? []).reduce((n, b) => n + b.count, 0);
}

export default function AnalyticsPage() {
  const [range, setRange] = useState<RangeKey>("24h");
  const [scope, setScope] = useState(ALL);
  // null = the API's default window (last 24 hours). Wider ranges get an explicit start, computed
  // when the range changes (not during render) and rounded so the query key stays stable.
  const [start, setStart] = useState<string | null>(null);
  const r = RANGES[range];
  const chooseRange = (k: RangeKey) => {
    const x = RANGES[k];
    setRange(k);
    setStart(k === "24h" ? null : new Date(Math.floor((Date.now() - x.hours * 3600_000) / (x.period * 1000)) * x.period * 1000).toISOString());
  };
  const since = start ? `&start=${start}` : "";
  const base = scope === ALL ? "/v0" : `/v0/inboxes/${enc(scope)}`;
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const { data: out } = useApiData<Series<Bucket>>(`${base}/metrics/events?event_types=${OUTBOUND.join(",")}&period=${r.period}${since}`);
  const { data: inb } = useApiData<Series<Bucket>>(`${base}/metrics/events?event_types=${INBOUND.join(",")}&period=${r.period}${since}`);
  const ratePeriod = range === "24h" ? 3600 : range === "7d" ? 6 * 3600 : 86400;
  const { data: rates } = useApiData<Series<RatePoint>>(`${base}/metrics/rates?period=${ratePeriod}&window=86400${since}`);
  const { data: usage } = useApiData<Series<UsagePoint>>(`${base}/metrics/usage?period=${r.period}${since}`);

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
            <Select value={range} onValueChange={(v) => chooseRange(v as RangeKey)}>
              <SelectTrigger className="w-40" aria-label="Time range">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(RANGES).map(([k, v]) => (
                  <SelectItem key={k} value={k}>
                    {v.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
            <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{s.k}</dt>
            <dd className="mt-1 font-mono text-xl font-semibold tabular-nums">{s.v ?? <Skeleton className="h-7 w-16" />}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Outbound</CardTitle>
            <CardDescription>Sent, delivered, bounced, complained and opened</CardDescription>
          </CardHeader>
          <CardContent>
            {out ? (
              <EventsChart
                spanHours={r.hours}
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
            <CardDescription>Delivered to inboxes, spam, unauthenticated and blocked</CardDescription>
          </CardHeader>
          <CardContent>
            {inb ? (
              <EventsChart
                spanHours={r.hours}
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
          <CardContent>{rates ? <RatesChart bounce={rates.bounce ?? []} complaint={rates.complaint ?? []} spanHours={r.hours} /> : <Skeleton className="h-64 w-full" />}</CardContent>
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
                      <dd className="font-mono text-lg font-semibold tabular-nums">{v}</dd>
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
