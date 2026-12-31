"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import type { Bucket, RatePoint, Series } from "@/lib/types";
import { THRESHOLDS } from "@/lib/thresholds";
import { cn } from "@/lib/utils";

/** Zip per-type bucket series (same timestamps) into recharts rows. */
export function zipSeries(series: Series<Bucket> | undefined, keys: string[]) {
  if (!series) return [];
  const first = series[keys[0]] ?? [];
  return first.map((b, i) => {
    const row: Record<string, number | string> = { t: b.timestamp };
    for (const k of keys) row[k.replace(/\./g, "_")] = series[k]?.[i]?.count ?? 0;
    return row;
  });
}

function tickTime(spanHours: number) {
  return (v: string) => {
    const d = new Date(v);
    return spanHours <= 48
      ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
}

/** Wide enough for the longest tick label, so "14,000" is never clipped to "4,000". */
function axisWidth(max: number) {
  const label = Math.round(max).toLocaleString();
  return Math.max(28, label.length * 7.5 + 10);
}

const rowMax = (data: Record<string, number | string>[], keys: string[], stacked = false) =>
  data.reduce((m, row) => {
    const vals = keys.map((k) => Number(row[k]) || 0);
    return Math.max(m, stacked ? vals.reduce((a, b) => a + b, 0) : Math.max(0, ...vals));
  }, 0);

/** Seconds between the first two rows, i.e. the bucket size. */
const stepOf = (data: { t?: unknown }[]) => (data.length > 1 ? Math.round((Date.parse(String(data[1].t)) - Date.parse(String(data[0].t))) / 1000) : 3600);

const dayFmt = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
const hourFmt = (d: Date, withMinutes: boolean) => d.toLocaleTimeString(undefined, withMinutes ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" });

/**
 * A tooltip heading for one bucket: "Thu, Dec 31", "Thu, Dec 31 · 2 – 3 PM", "Thu, Dec 31 · 2:05 – 2:10 PM".
 * `endsAt` reads the timestamp as the end of the bucket (rolling rates), not its start.
 */
export function bucketTitle(iso: string, step: number, endsAt = false) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  if (step >= 86400 && !endsAt) return dayFmt(t);
  const a = endsAt ? new Date(t.getTime() - step * 1000) : t;
  const b = endsAt ? t : new Date(t.getTime() + step * 1000);
  const minutes = step % 3600 !== 0 || a.getMinutes() !== 0;
  const ha = hourFmt(a, minutes);
  const hb = hourFmt(b, minutes);
  // "2 – 3 PM" rather than "2 PM – 3 PM" when both share the day period.
  const pa = ha.match(/\s?([AP]M)$/i)?.[1];
  const pb = hb.match(/\s?([AP]M)$/i)?.[1];
  const range = pa && pa === pb ? `${ha.replace(/\s?[AP]M$/i, "")} – ${hb}` : `${ha} – ${hb}`;
  return a.toDateString() === b.toDateString() || b.getHours() + b.getMinutes() === 0 ? `${dayFmt(a)} · ${range}` : `${dayFmt(a)} ${ha} – ${dayFmt(b)} ${hb}`;
}

export function EventsChart({
  data,
  config,
  spanHours,
  className = "h-64 w-full",
}: {
  data: Record<string, number | string>[];
  config: ChartConfig;
  spanHours: number;
  className?: string;
}) {
  const keys = Object.keys(config);
  const yWidth = axisWidth(rowMax(data, keys));
  const step = stepOf(data);
  return (
    <ChartContainer config={config} className={className}>
      <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <defs>
          {keys.map((k) => (
            <linearGradient key={k} id={`fill-${k}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={`var(--color-${k})`} stopOpacity={0.35} />
              <stop offset="95%" stopColor={`var(--color-${k})`} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="t" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={tickTime(spanHours)} />
        <YAxis tickLine={false} axisLine={false} width={yWidth} allowDecimals={false} tickFormatter={(v: number) => v.toLocaleString()} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => bucketTitle(String(p?.[0]?.payload?.t), step)} indicator="dot" />} />
        {keys.map((k) => (
          <Area key={k} dataKey={k} type="monotone" stroke={`var(--color-${k})`} strokeWidth={2} fill={`url(#fill-${k})`} dot={false} isAnimationActive={false} />
        ))}
        <ChartLegend content={<ChartLegendContent />} />
      </AreaChart>
    </ChartContainer>
  );
}

export function RatesChart({ bounce, complaint, spanHours }: { bounce: RatePoint[]; complaint: RatePoint[]; spanHours: number }) {
  const data = bounce.map((b, i) => ({
    t: b.timestamp,
    bounce: b.rate === null ? null : +(b.rate * 100).toFixed(3),
    complaint: complaint[i]?.rate === null || complaint[i] === undefined ? null : +(complaint[i].rate! * 100).toFixed(3),
    sent: b.sent,
  }));
  // With only a few non-empty points a line has nothing to connect, so draw markers.
  const sparse = data.filter((d) => d.bounce !== null).length < 3;
  const config: ChartConfig = {
    bounce: { label: "Hard bounce rate", color: "var(--chart-4)" },
    complaint: { label: "Complaint rate", color: "var(--chart-3)" },
  };
  return (
    <ChartContainer config={config} className="h-64 w-full">
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="t" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={tickTime(spanHours)} />
        <YAxis tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${v}%`} domain={[0, (max: number) => Math.max(THRESHOLDS.domainBouncePause * 100 + 1, Math.ceil(max))]} />
        {/* Where warnings start and where sending is paused, so a rising line has something to be measured against. */}
        <ReferenceLine y={THRESHOLDS.domainBounceWarn * 100} stroke="var(--chart-4)" strokeOpacity={0.45} strokeDasharray="4 4" label={{ value: "Warnings 3%", position: "insideTopLeft", fontSize: 10, fill: "var(--muted-foreground)" }} />
        <ReferenceLine y={THRESHOLDS.domainBouncePause * 100} stroke="var(--destructive)" strokeOpacity={0.7} strokeDasharray="4 4" label={{ value: "Domain paused 5%", position: "insideTopLeft", fontSize: 10, fill: "var(--muted-foreground)" }} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, p) => {
                const row = p?.[0]?.payload as { t: string; sent: number } | undefined;
                if (!row) return "";
                const at = new Date(row.t);
                return `24 hours to ${dayFmt(at)}, ${hourFmt(at, at.getMinutes() !== 0)} · ${row.sent.toLocaleString()} sent`;
              }}
              formatter={(value, name, item) => (
                <div className="flex w-full items-center justify-between gap-4">
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="size-2 rounded-[2px]" style={{ background: item.color }} />
                    {config[String(name)]?.label ?? name}
                  </span>
                  <span className="font-mono font-medium tabular-nums">{value === null || value === undefined ? "—" : `${Number(value).toFixed(2)}%`}</span>
                </div>
              )}
            />
          }
        />
        <Line dataKey="bounce" type="monotone" stroke="var(--color-bounce)" strokeWidth={2} dot={sparse ? { r: 3 } : false} connectNulls isAnimationActive={false} />
        <Line dataKey="complaint" type="monotone" stroke="var(--color-complaint)" strokeWidth={2} dot={sparse ? { r: 3 } : false} connectNulls isAnimationActive={false} />
        <ChartLegend content={<ChartLegendContent />} />
      </LineChart>
    </ChartContainer>
  );
}

/**
 * Outbound and inbound side by side per bucket. Outbound is one stacked bar (delivered, bounced,
 * and anything not yet confirmed either way), so its height is what was sent.
 */
export function VolumeBars({ series, spanHours, className = "h-64 w-full" }: { series: Series<Bucket>; spanHours: number; className?: string }) {
  const sent = series["message.sent"] ?? [];
  const data = sent.map((b, i) => {
    const delivered = series["message.delivered"]?.[i]?.count ?? 0;
    const bounced = series["message.bounced"]?.[i]?.count ?? 0;
    return {
      t: b.timestamp,
      sent: b.count,
      delivered,
      bounced,
      pending: Math.max(0, b.count - delivered - bounced),
      received: series["message.received"]?.[i]?.count ?? 0,
    };
  });
  const config: ChartConfig = {
    delivered: { label: "Delivered", color: "var(--chart-1)" },
    pending: { label: "Not confirmed yet", color: "color-mix(in oklch, var(--chart-1) 35%, transparent)" },
    bounced: { label: "Bounced", color: "var(--chart-4)" },
    received: { label: "Received", color: "var(--chart-5)" },
  };
  const max = Math.max(rowMax(data, ["delivered", "pending", "bounced"], true), rowMax(data, ["received"]));
  const step = stepOf(data);
  const total = data.reduce((n, d) => n + d.sent, 0);
  const totalIn = data.reduce((n, d) => n + d.received, 0);
  return (
    <ChartContainer
      config={config}
      className={className}
      role="img"
      aria-label={`${total.toLocaleString()} emails sent and ${totalIn.toLocaleString()} received in ${data.length} buckets`}
    >
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }} barGap={1} barCategoryGap={data.length > 40 ? "12%" : "22%"}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="t" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={tickTime(spanHours)} />
        <YAxis tickLine={false} axisLine={false} width={axisWidth(max)} allowDecimals={false} tickFormatter={(v: number) => v.toLocaleString()} />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.5 }}
          content={
            <ChartTooltipContent
              indicator="dot"
              labelFormatter={(_, p) => {
                const row = p?.[0]?.payload as { t: string; sent: number } | undefined;
                return row ? `${bucketTitle(row.t, step)} · ${row.sent.toLocaleString()} sent` : "";
              }}
            />
          }
        />
        <Bar dataKey="delivered" stackId="out" fill="var(--color-delivered)" isAnimationActive={false} />
        <Bar dataKey="bounced" stackId="out" fill="var(--color-bounced)" isAnimationActive={false} />
        <Bar dataKey="pending" stackId="out" fill="var(--color-pending)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
        <Bar dataKey="received" stackId="in" fill="var(--color-received)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
        <ChartLegend content={<ChartLegendContent />} />
      </BarChart>
    </ChartContainer>
  );
}

/** A small line for table rows and detail panels; no axes, just the shape. */
export function Sparkline({ values, className, label }: { values: number[]; className?: string; label: string }) {
  const w = 120;
  const h = 32;
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={cn("h-8 w-full overflow-visible", className)} role="img" aria-label={label}>
      {values.length > 1 ? (
        <>
          <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill="var(--chart-1)" fillOpacity={0.12} />
          <polyline points={pts.join(" ")} fill="none" stroke="var(--chart-1)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </>
      ) : null}
    </svg>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });

/** Weekday × hour grid. days[0] is Monday, each with 24 hourly counts. */
export function Heatmap({ days, noun = "sent" }: { days: number[][]; noun?: string }) {
  const max = Math.max(1, ...days.flat());
  let peak = { d: 0, h: 0, n: -1 };
  days.forEach((row, d) => row.forEach((n, h) => n > peak.n && (peak = { d, h, n })));
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <div className="grid min-w-[560px] grid-cols-[2.25rem_repeat(24,minmax(0,1fr))] gap-[3px]" role="grid" aria-label={`Emails ${noun} by weekday and hour`}>
          {days.map((row, d) => (
            <div key={d} role="row" className="contents">
              <span role="rowheader" className="pr-1 text-right text-[11px] leading-5 text-muted-foreground">{DAYS[d]}</span>
              {row.map((n, h) => (
                <span
                  key={h}
                  role="gridcell"
                  title={`${DAYS[d]} ${hourLabel(h)}: ${n.toLocaleString()} ${noun}`}
                  aria-label={`${DAYS[d]} ${hourLabel(h)}: ${n.toLocaleString()} ${noun}`}
                  className="h-5 rounded-[3px] transition-transform duration-150 hover:scale-125 hover:ring-1 hover:ring-foreground/40"
                  style={{ background: n ? `color-mix(in oklch, var(--chart-1) ${Math.round(12 + 88 * Math.sqrt(n / max))}%, transparent)` : "var(--muted)" }}
                />
              ))}
            </div>
          ))}
          <span />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="text-center text-[10px] text-muted-foreground">{h % 6 === 0 ? hourLabel(h) : ""}</span>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{peak.n > 0 ? `Busiest: ${DAYS[peak.d]} ${hourLabel(peak.h)}–${hourLabel((peak.h + 1) % 24)}, ${peak.n.toLocaleString()} ${noun}` : `Nothing ${noun} yet`}</span>
        <span className="flex items-center gap-1.5">
          Fewer
          {[12, 40, 70, 100].map((p) => (
            <span key={p} className="size-3 rounded-[3px]" style={{ background: `color-mix(in oklch, var(--chart-1) ${p}%, transparent)` }} />
          ))}
          More
        </span>
      </div>
    </div>
  );
}
