"use client";

import { useState } from "react";
import { ActivityIcon } from "lucide-react";
import { Refreshing, TableSkeleton, refreshing } from "@/components/loading";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageHeader, StatusBadge } from "@/components/common";
import { useApiData } from "@/components/session";
import type { ActivityEvent } from "@/lib/types";
import { WEBHOOK_EVENT_TYPES } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { DateRangePicker, useDateRange } from "@/components/date-range-picker";

const ALL = "__all__";
const LIMIT = 200;

export default function ActivityPage() {
  const [type, setType] = useState(ALL);
  const [range, r, setRange] = useDateRange();
  const query = type === ALL ? "" : `&event_type=${encodeURIComponent(type)}`;
  // A new range or event type keeps the last list on screen until its own events arrive.
  const q = useApiData<{ events: ActivityEvent[] }>(r && `/v0/events?limit=${LIMIT}&${r.query}${query}`, { keepPreviousData: true, ...(r?.live ? { refreshInterval: 15_000 } : {}) });
  const { data } = q;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Events"
        description={`Everything this organization did${r ? ` ${/^(the |[A-Z])/.test(r.phrase) ? `in ${r.phrase}` : r.phrase}` : ""}: sends, bounces, replies, domain checks, and reputation alerts.`}
        actions={
          <>
            <DateRangePicker range={range} resolved={r} onChange={setRange} />
            <Select value={type} onValueChange={setType}>
              <SelectTrigger className="w-64" aria-label="Event type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All events</SelectItem>
                {WEBHOOK_EVENT_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {t}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
      />
      {!data ? (
        <TableSkeleton columns={["When", "Event", "What"]} rows={8} />
      ) : data.events.length === 0 ? (
        <EmptyState icon={<ActivityIcon />} title="No events in this range" description="Sends, bounces and domain checks show up here as they happen. Try a wider date range." />
      ) : (
        <Refreshing active={refreshing(q)} className="space-y-2">
          {data.events.length >= LIMIT ? (
            <p className="text-xs text-muted-foreground">Showing the newest {LIMIT} events in this range. Pick a shorter range or one event type to see the rest.</p>
          ) : null}
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>What</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.events.map((e) => (
                  <TableRow key={e.event_id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground" title={timeAgo(e.created_at)}>
                      {new Date(e.created_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={e.event_type.split(".").at(-1) ?? e.event_type} />
                    </TableCell>
                    <TableCell className="max-w-xl truncate font-mono text-xs text-muted-foreground">{e.summary || e.event_type}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Refreshing>
      )}
    </div>
  );
}
