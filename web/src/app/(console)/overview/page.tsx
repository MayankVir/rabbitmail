"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { ArrowRightIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { NumberTicker } from "@/components/ui/number-ticker";
import { PageHeader } from "@/components/common";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { VolumeBars } from "@/components/charts";
import { useApiData, usePodFilter } from "@/components/session";
import type { Bucket, Organization, Series, Summary } from "@/lib/types";
import { useDateRange } from "@/components/date-range-picker";
import { Delta, Freshness, NeedsAttention, OutcomeBars, RangePills, RepliesFeed } from "@/components/dashboard";
import { previousRange } from "@/lib/date-range";
import { THRESHOLDS } from "@/lib/thresholds";
import { percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartSkeleton, Refreshing, refreshing } from "@/components/loading";

const TYPES = ["message.sent", "message.delivered", "message.received", "message.bounced"];
const REFRESH = 30_000;

const asPercent = (n: number) => percent(n, 2);

const subscribeMinute = (l: () => void) => {
  const id = setInterval(l, 60_000);
  return () => clearInterval(id);
};
const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

function Stat({
  label,
  value,
  hint,
  delta,
  tone,
  format = "number",
  updating = false,
}: {
  label: string;
  value: number | null | undefined;
  /** The denominator or limit behind the number, in words. */
  hint?: React.ReactNode;
  /** Change against the earlier period. */
  delta?: React.ReactNode;
  tone?: "good" | "bad";
  format?: "number" | "percent";
  /** A newer value is loading; the old one stays, dimmed, and counts to the new one when it lands. */
  updating?: boolean;
}) {
  return (
    <motion.div variants={staggerItem}>
      <Card className="hover-lift h-full gap-1.5 py-4 hover:ring-foreground/20">
        <CardHeader className="px-4">
          <CardDescription className="truncate text-[13px] font-medium">{label}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1 px-4">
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
          {delta}
          {hint ? <p className="truncate text-xs text-muted-foreground">{hint}</p> : null}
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
  const now = useSyncExternalStore(subscribeMinute, minuteNow, () => 0);
  const prev = previousRange(range, r, now);
  // Ranges that run up to now refresh; a finished range (Yesterday, a custom past range) does not change.
  const live = r?.live ? { refreshInterval: REFRESH } : undefined;
  // A new range keeps the last numbers and chart on screen until its own data arrives.
  const eventsQ = useApiData<Series<Bucket>>(r && `${metrics}/events?event_types=${TYPES.join(",")}&period=${r.period}&${r.query}`, { keepPreviousData: true, ...live });
  const summaryQ = useApiData<Summary>(r && `${metrics}/summary?${r.query}`, { keepPreviousData: true, ...live });
  const prevQ = useApiData<Summary>(prev && `${metrics}/summary?${prev.query}`, { keepPreviousData: true, ...(r?.live ? { refreshInterval: 5 * 60_000 } : {}) });
  const events = eventsQ.data;
  const summary = summaryQ.data;
  const before = prev ? prevQ.data : null;
  const updating = refreshing(summaryQ);
  // The daily limit always compares against the last 24 hours, whatever range is picked.
  const { data: day } = useApiData<Summary>(`${metrics}/summary`, { refreshInterval: REFRESH });

  const c = summary?.counts;
  const sent = c?.["message.sent"];
  const delivered = c?.["message.delivered"];
  const received = c?.["message.received"];
  const bounce = summary ? summary.bounce_rate : undefined;
  const complaint = summary ? summary.complaint_rate : undefined;
  const sent24h = day?.counts["message.sent"];
  const daily = org?.limits.dailySend ?? null;
  const when = r?.short ?? "24h";
  const cmp = prev?.label ?? "";
  const was = (k: string) => (before === null ? null : before?.counts[k]);
  const delta = (v: number | null | undefined, b: number | null | undefined, goodWhen: "up" | "down" = "up", rate = false) =>
    prev ? <Delta now={v} before={b} label={cmp} goodWhen={goodWhen} rate={rate} /> : null;
  const of = (n: number | undefined) => (sent ? `${(n ?? 0).toLocaleString()} of ${sent.toLocaleString()} sent` : "nothing sent yet");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={`${org?.name ?? "This organization"}: mail volume, what happened to it, and anything that needs attention.`}
        actions={
          <>
            <RangePills id="overview-range" range={range} resolved={r} onChange={setRange} />
            <Button asChild variant="outline" size="sm">
              <Link href="/analytics">
                Telemetry <ArrowRightIcon />
              </Link>
            </Button>
          </>
        }
      />
      <Freshness live={!!r?.live} updatedAt={summaryQ.updatedAt} every={REFRESH} compare={prev?.label} className="-mt-3" />

      <motion.div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" variants={staggerParent} initial="hidden" animate="show">
        <Stat label="Inboxes" value={org?.inbox_count} hint={org?.limits.inboxes ? `of ${org.limits.inboxes.toLocaleString()} on ${org.plan}` : "no inbox limit"} />
        <Stat label={`Sent · ${when}`} value={sent} updating={updating} delta={delta(sent, was("message.sent"))} hint={daily ? `daily limit ${daily.toLocaleString()}` : "no daily limit"} />
        <Stat
          label={`Delivered · ${when}`}
          value={delivered}
          updating={updating}
          delta={delta(delivered, was("message.delivered"))}
          hint={sent ? `${percent((delivered ?? 0) / sent, 1)} of ${sent.toLocaleString()} sent` : "nothing sent yet"}
        />
        <Stat label={`Received · ${when}`} value={received} updating={updating} delta={delta(received, was("message.received"))} hint="replies and new mail" />
        <Stat
          label={`Bounce rate · ${when}`}
          value={bounce}
          updating={updating}
          format="percent"
          tone={bounce && bounce >= THRESHOLDS.domainBounceWarn ? "bad" : "good"}
          delta={delta(bounce, before === null ? null : before?.bounce_rate, "down", true)}
          hint={`${of(summary?.hard_bounces)} (hard)`}
        />
        <Stat
          label={`Complaint rate · ${when}`}
          value={complaint}
          updating={updating}
          format="percent"
          tone={complaint && complaint >= THRESHOLDS.complaintPause * 0.8 ? "bad" : "good"}
          delta={delta(complaint, before === null ? null : before?.complaint_rate, "down", true)}
          hint={of(c?.["message.complained"])}
        />
      </motion.div>

      {daily && sent24h !== undefined ? (
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Daily sending used (last 24 hours)</span>
            <span className="font-mono tabular-nums">
              {sent24h.toLocaleString()} / {daily.toLocaleString()} · {percent(sent24h / daily, 0)}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={sent24h} aria-valuemax={daily} aria-label="Daily sending used">
            <div className={cn("h-full rounded-full transition-[width] duration-500", sent24h / daily > 0.9 ? "bg-destructive" : "bg-brand")} style={{ width: `${Math.min(100, (sent24h / daily) * 100)}%` }} />
          </div>
        </div>
      ) : null}

      {/* items-start: each column is as tall as its own cards, so a long conversation list never leaves a gap under the chart. */}
      <div className="grid items-start gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Mail volume</CardTitle>
              <CardDescription>{r ? `${r.bucketLabel}, ${r.phrase}. Each outbound bar is everything sent, split by what happened to it.` : "\u00a0"}</CardDescription>
            </CardHeader>
            <CardContent>
              {events ? (
                <Refreshing active={refreshing(eventsQ)}>
                  <VolumeBars series={events} spanHours={r?.spanHours ?? 24} className="h-72 w-full" />
                </Refreshing>
              ) : (
                <ChartSkeleton className="h-72" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-sm">What happened to them</CardTitle>
              <CardDescription>{sent ? `${sent.toLocaleString()} emails sent ${r?.phrase ?? ""}, each outcome as a share of that` : "Outcomes of the mail you sent"}</CardDescription>
            </CardHeader>
            <CardContent>
              <Refreshing active={updating}>
                <OutcomeBars
                  sent={sent}
                  rows={[
                    { key: "delivered", label: "Delivered", value: delivered ?? 0, color: "var(--chart-1)", note: "accepted by the receiving server" },
                    { key: "opened", label: "Opened", value: c?.["message.opened"] ?? 0, color: "var(--chart-2)", note: "tracked sends only" },
                    { key: "received", label: "Received", value: received ?? 0, color: "var(--chart-5)", note: "mail that came back in" },
                    { key: "bounced", label: "Bounced", value: c?.["message.bounced"] ?? 0, color: "var(--chart-4)", note: `${(summary?.hard_bounces ?? 0).toLocaleString()} hard` },
                    { key: "complained", label: "Marked as spam", value: c?.["message.complained"] ?? 0, color: "var(--destructive)", note: "by the person who got it" },
                  ]}
                  footnote={
                    <>
                      Delivered means the other server accepted it, not that it reached the inbox tab. Opens are counted only for sends with tracking on, and some mail apps block them.
                      Received counts everything that came in, so it can be higher than replies. <Link href="/analytics" className="underline underline-offset-2 hover:text-foreground">When sending pauses</Link>
                    </>
                  }
                />
              </Refreshing>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <NeedsAttention podId={podId} dailyUsed={sent24h} dailyLimit={daily} />
          <RepliesFeed podId={podId} />
        </div>
      </div>
    </div>
  );
}
