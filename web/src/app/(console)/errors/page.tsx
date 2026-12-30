"use client";

import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ListSkeleton } from "@/components/loading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader, StatusBadge } from "@/components/common";
import { useApiData } from "@/components/session";
import type { Domain, WebhookDelivery } from "@/lib/types";
import { timeAgo } from "@/lib/format";

function Section({ title, description, loading, empty, children }: { title: string; description: string; loading: boolean; empty: boolean; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? <ListSkeleton rows={2} icon={false} /> : empty ? <p className="text-sm text-muted-foreground">None right now.</p> : children}
      </CardContent>
    </Card>
  );
}

export default function ErrorsPage() {
  const failed = useApiData<{ domains: Domain[] }>("/v0/domains?status=failed&limit=100", { refreshInterval: 30_000 });
  const suspended = useApiData<{ domains: Domain[] }>("/v0/domains?suspended=true&limit=100", { refreshInterval: 30_000 });
  const deliveries = useApiData<{ deliveries: WebhookDelivery[] }>("/v0/webhook-deliveries?status=failed&limit=50", { refreshInterval: 30_000 });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Errors"
        description="Domains that failed DNS checks, domains stopped for a high bounce rate, and webhooks that could not be delivered."
      />

      <Section
        title="Domains that failed verification"
        description="AWS could not see the DKIM record, or the identity is missing. Republish the DNS records, then verify again from Domains."
        loading={!failed.data}
        empty={failed.data?.domains.length === 0}
      >
        <DomainTable domains={failed.data?.domains ?? []} />
      </Section>

      <Section
        title="Suspended domains"
        description="Sending is stopped because the bounce rate reached 5%. Receiving still works. Other domains are unaffected."
        loading={!suspended.data}
        empty={suspended.data?.domains.length === 0}
      >
        <DomainTable domains={suspended.data?.domains ?? []} />
      </Section>

      <Section
        title="Webhook deliveries that failed"
        description="The endpoint returned an error or could not be reached. Deliveries retry on their own, then the webhook is disabled after 5 days of failure."
        loading={!deliveries.data}
        empty={deliveries.data?.deliveries.length === 0}
      >
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Event</TableHead>
                <TableHead>URL</TableHead>
                <TableHead>Error</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.data?.deliveries.map((d) => (
                <TableRow key={d.delivery_id}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{timeAgo(d.updated_at)}</TableCell>
                  <TableCell className="font-mono text-xs">{d.event_type ?? "—"}</TableCell>
                  <TableCell className="max-w-xs truncate font-mono text-xs">{d.url}</TableCell>
                  <TableCell className="max-w-sm truncate text-sm text-destructive">
                    {d.last_status_code ? `${d.last_status_code} ` : ""}
                    {d.last_error ?? "failed"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Section>
    </div>
  );
}

function DomainTable({ domains }: { domains: Domain[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Domain</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead>Checked</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {domains.map((d) => (
            <TableRow key={d.domain_id}>
              <TableCell>
                <Link href="/domains" className="font-mono text-sm hover:underline">
                  {d.domain}
                </Link>
              </TableCell>
              <TableCell>
                <StatusBadge status={d.reputation?.status === "suspended" ? "suspended" : d.status} />
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">{d.reputation?.suspended_reason ?? d.failure_reason ?? "—"}</TableCell>
              <TableCell className="text-muted-foreground">{timeAgo(d.verified_at ?? d.created_at)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
