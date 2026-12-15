"use client";

import { Area, AreaChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import type { Bucket, RatePoint, Series } from "@/lib/types";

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
        <YAxis tickLine={false} axisLine={false} width={36} allowDecimals={false} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => new Date(String(p?.[0]?.payload?.t)).toLocaleString()} indicator="dot" />} />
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
    bounce: { label: "Bounce rate %", color: "var(--chart-4)" },
    complaint: { label: "Complaint rate %", color: "var(--chart-3)" },
  };
  return (
    <ChartContainer config={config} className="h-64 w-full">
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="t" tickLine={false} axisLine={false} tickMargin={8} minTickGap={32} tickFormatter={tickTime(spanHours)} />
        <YAxis tickLine={false} axisLine={false} width={40} tickFormatter={(v) => `${v}%`} domain={[0, (max: number) => Math.max(1, Math.ceil(max))]} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => `${new Date(String(p?.[0]?.payload?.t)).toLocaleString()} · ${p?.[0]?.payload?.sent ?? 0} sent in window`} />} />
        <Line dataKey="bounce" type="monotone" stroke="var(--color-bounce)" strokeWidth={2} dot={sparse ? { r: 3 } : false} connectNulls isAnimationActive={false} />
        <Line dataKey="complaint" type="monotone" stroke="var(--color-complaint)" strokeWidth={2} dot={sparse ? { r: 3 } : false} connectNulls isAnimationActive={false} />
        <ChartLegend content={<ChartLegendContent />} />
      </LineChart>
    </ChartContainer>
  );
}
