"use client";

import { useState } from "react";
import { ActivityIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageHeader, StatusBadge } from "@/components/common";
import { useApiData } from "@/components/session";
import type { ActivityEvent } from "@/lib/types";
import { WEBHOOK_EVENT_TYPES } from "@/lib/types";
import { timeAgo } from "@/lib/format";

const ALL = "__all__";

export default function ActivityPage() {
  const [type, setType] = useState(ALL);
  const query = type === ALL ? "" : `&event_type=${encodeURIComponent(type)}`;
  const { data, isLoading } = useApiData<{ events: ActivityEvent[] }>(`/v0/events?limit=100${query}`, { refreshInterval: 15_000 });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Events"
        description="Everything this organization did in the last 7 days: sends, bounces, replies, domain checks, and reputation alerts."
        actions={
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
        }
      />
      {isLoading || !data ? (
        <Skeleton className="h-40 w-full" />
      ) : data.events.length === 0 ? (
        <EmptyState icon={<ActivityIcon />} title="No events yet" description="Sends, bounces and domain checks show up here as they happen." />
      ) : (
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
                  <TableCell className="whitespace-nowrap text-muted-foreground">{timeAgo(e.created_at)}</TableCell>
                  <TableCell>
                    <StatusBadge status={e.event_type.split(".").at(-1) ?? e.event_type} />
                  </TableCell>
                  <TableCell className="max-w-xl truncate font-mono text-xs text-muted-foreground">{e.summary || e.event_type}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
