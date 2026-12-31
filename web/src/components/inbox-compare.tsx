"use client";

/* Every inbox side by side: a sortable table, or a grid of squares grouped by domain. */

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, LayoutGridIcon, TableIcon } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/common";
import { Sparkline } from "@/components/charts";
import { InboxDot } from "@/components/thread-list";
import { TableSkeleton } from "@/components/loading";
import { addTotals, domainOf, emptyTotals, type Breakdown, type Totals } from "@/components/dashboard";
import { useAllInboxes, useApiData } from "@/components/session";
import { THRESHOLDS } from "@/lib/thresholds";
import { percent, timeAgo } from "@/lib/format";
import { enc } from "@/lib/api";
import type { Bucket, Series } from "@/lib/types";
import { cn } from "@/lib/utils";

type SortKey = "key" | "sent" | "deliveredRate" | "received" | "replyRate" | "bounceRate" | "complaintRate" | "last";
type Row = Totals & { deliveredRate: number | null; replyRate: number | null };

const COLUMNS: { key: SortKey; label: string; hint?: string; align?: "right" }[] = [
  { key: "key", label: "Inbox" },
  { key: "sent", label: "Sent", align: "right" },
  { key: "deliveredRate", label: "Delivered", align: "right", hint: "share of sent" },
  { key: "received", label: "Received", align: "right" },
  { key: "replyRate", label: "Received per 100 sent", align: "right", hint: "a rough reply rate: counts all incoming mail" },
  { key: "bounceRate", label: "Hard bounces", align: "right" },
  { key: "complaintRate", label: "Complaints", align: "right" },
  { key: "last", label: "Last activity", align: "right" },
];

const rateTone = (r: number | null, warn: number) => (r === null ? "" : r >= warn ? "text-destructive font-medium" : r >= warn * 0.6 ? "text-warning" : "");

export function InboxCompare({ breakdown, loading, rangeLabel }: { breakdown: Breakdown | undefined; loading: boolean; rangeLabel: string }) {
  const [view, setView] = useState<"table" | "grid">("table");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "sent", desc: true });
  const [color, setColor] = useState<"volume" | "bounce">("volume");
  const [picked, setPicked] = useState<string | null>(null);
  const inboxes = useAllInboxes();

  const rows = useMemo<Row[]>(() => {
    const by = new Map<string, Totals>();
    // Inboxes with no mail in the range still get a row, so quiet ones are visible too.
    for (const i of inboxes.data ?? []) by.set(i.inbox_id, emptyTotals(i.inbox_id));
    for (const x of breakdown?.inboxes ?? []) by.set(x.inbox_id, addTotals(by.get(x.inbox_id) ?? emptyTotals(x.inbox_id), x));
    return [...by.values()].map((t) => ({ ...t, deliveredRate: t.sent ? t.delivered / t.sent : null, replyRate: t.sent ? t.received / t.sent : null }));
  }, [breakdown, inboxes.data]);

  const sorted = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (av === bv) return a.key.localeCompare(b.key);
      if (av === null) return 1;
      if (bv === null) return -1;
      return (av < bv ? -1 : 1) * dir;
    });
  }, [rows, sort]);

  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) {
      const d = domainOf(r.key);
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    for (const list of m.values()) list.sort((a, b) => b.sent - a.sent);
    return [...m.entries()].sort((a, b) => b[1].reduce((n, r) => n + r.sent, 0) - a[1].reduce((n, r) => n + r.sent, 0));
  }, [rows]);
  const maxSent = Math.max(1, ...rows.map((r) => r.sent));

  if (loading && !breakdown) return <TableSkeleton columns={COLUMNS.map((c) => c.label)} rows={4} />;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {rows.length.toLocaleString()} inbox{rows.length === 1 ? "" : "es"}, {rangeLabel}
        </p>
        <div className="flex items-center gap-2">
          {view === "grid" ? (
            <SegmentedTabs id="grid-color" label="Color by" value={color} onChange={setColor} options={[{ id: "volume", label: "By volume" }, { id: "bounce", label: "By bounces" }]} />
          ) : null}
          <SegmentedTabs
            id="compare-view"
            label="View"
            value={view}
            onChange={setView}
            options={[
              { id: "table", label: <><TableIcon className="size-3.5" /> Table</> },
              { id: "grid", label: <><LayoutGridIcon className="size-3.5" /> Grid</> },
            ]}
          />
        </div>
      </div>

      {view === "table" ? (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                {COLUMNS.map((c) => {
                  const active = sort.key === c.key;
                  return (
                    <TableHead key={c.key} className={cn(c.align === "right" && "text-right")} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
                      <button
                        type="button"
                        title={c.hint}
                        onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.key !== "key" }))}
                        className={cn("inline-flex items-center gap-1 whitespace-nowrap transition-colors hover:text-foreground", active && "text-foreground")}
                      >
                        {c.label}
                        {active ? sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" /> : null}
                      </button>
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((r) => (
                <TableRow key={r.key}>
                  <TableCell className="max-w-[18rem]">
                    <Link href={`/inboxes/${enc(r.key)}`} className="flex min-w-0 items-center gap-2 hover:underline">
                      <InboxDot address={r.key} />
                      <span className="truncate font-mono text-xs">{r.key}</span>
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.sent.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{percent(r.deliveredRate, 1)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.received.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.replyRate === null ? "—" : (r.replyRate * 100).toFixed(1)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", rateTone(r.bounceRate, THRESHOLDS.domainBounceWarn))} title={`${r.hard.toLocaleString()} hard bounces`}>
                    {percent(r.bounceRate, 2)}
                  </TableCell>
                  <TableCell className={cn("text-right tabular-nums", rateTone(r.complaintRate, THRESHOLDS.complaintPause))} title={`${r.complained.toLocaleString()} complaints`}>
                    {percent(r.complaintRate, 2)}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap text-muted-foreground">{r.last ? timeAgo(r.last) : "no mail"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
          <div className="space-y-4">
            {groups.map(([domain, list]) => (
              <section key={domain} aria-label={domain} className="space-y-1.5">
                <p className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="truncate font-mono font-medium">{domain}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {list.length} inbox{list.length === 1 ? "" : "es"} · {list.reduce((n, r) => n + r.sent, 0).toLocaleString()} sent
                  </span>
                </p>
                <div className="flex flex-wrap gap-1">
                  {list.map((r) => {
                    const fill =
                      color === "volume"
                        ? r.sent
                          ? `color-mix(in oklch, var(--chart-1) ${Math.round(15 + 85 * Math.sqrt(r.sent / maxSent))}%, transparent)`
                          : "var(--muted)"
                        : r.bounceRate === null
                          ? "var(--muted)"
                          : r.bounceRate >= THRESHOLDS.domainBounceWarn
                            ? "var(--destructive)"
                            : r.bounceRate >= THRESHOLDS.domainBounceWarn * 0.5
                              ? "var(--warning)"
                              : "var(--success)";
                    const text = `${r.key}: ${r.sent.toLocaleString()} sent, ${percent(r.bounceRate, 2)} hard bounces`;
                    return (
                      <button
                        key={r.key}
                        type="button"
                        title={text}
                        aria-label={text}
                        aria-pressed={picked === r.key}
                        onClick={() => setPicked((p) => (p === r.key ? null : r.key))}
                        className={cn("size-6 rounded-[5px] outline-none transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring", picked === r.key && "ring-2 ring-foreground ring-offset-1 ring-offset-card")}
                        style={{ background: fill, opacity: color === "bounce" && r.bounceRate !== null ? 0.85 : 1 }}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
            <p className="text-xs text-muted-foreground">
              {color === "volume" ? "Darker squares sent more mail. Grey sent nothing in this range." : `Green under 1.5%, amber from 1.5%, red from ${THRESHOLDS.domainBounceWarn * 100}% hard bounces (where warnings start). Grey sent nothing.`}
            </p>
          </div>
          <InboxDetail address={picked} row={rows.find((r) => r.key === picked) ?? null} />
        </div>
      )}
    </div>
  );
}

/** The picked square: its numbers and a 14-day line. */
function InboxDetail({ address, row }: { address: string | null; row: Row | null }) {
  const [start] = useState(() => new Date(Math.floor(Date.now() / 86400_000) * 86400_000 - 13 * 86400_000).toISOString());
  const { data } = useApiData<Series<Bucket>>(address ? `/v0/inboxes/${enc(address)}/metrics/events?event_types=message.sent,message.received&period=86400&start=${start}` : null);
  if (!address || !row) {
    return <div className="flex min-h-40 items-center justify-center rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted-foreground">Pick a square to see that inbox.</div>;
  }
  const sent = (data?.["message.sent"] ?? []).map((b) => b.count);
  const received = (data?.["message.received"] ?? []).map((b) => b.count);
  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex min-w-0 items-center gap-2">
        <InboxDot address={address} />
        <span className="truncate font-mono text-xs font-medium">{address}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {[
          ["Sent", row.sent.toLocaleString()],
          ["Received", row.received.toLocaleString()],
          ["Delivered", percent(row.deliveredRate, 1)],
          ["Hard bounces", percent(row.bounceRate, 2)],
        ].map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-muted-foreground">{k}</dt>
            <dd className="font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">Sent per day, last 14 days</p>
        <Sparkline values={sent} label={`Sent per day for ${address}: ${sent.join(", ")}`} className="h-12" />
        <p className="text-xs text-muted-foreground">
          {sent.reduce((a, b) => a + b, 0).toLocaleString()} sent · {received.reduce((a, b) => a + b, 0).toLocaleString()} received in 14 days
        </p>
      </div>
      <Button asChild size="sm" variant="outline" className="w-full">
        <Link href={`/inboxes/${enc(address)}`}>Open inbox</Link>
      </Button>
    </div>
  );
}
