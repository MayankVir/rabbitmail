"use client";

import { useState } from "react";
import { GlobeIcon, Loader2Icon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmDelete, CopyButton, EmptyState, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { Domain, Organization } from "@/lib/types";
import { timeAgo } from "@/lib/format";

const PURPOSE: Record<string, string> = {
  receiving: "Receive mail",
  mail_from: "Bounces (MAIL FROM)",
  spf: "SPF",
  dkim: "DKIM signature",
  dmarc: "DMARC policy",
};

function AddDomainDialog({ onAdded }: { onAdded: () => void }) {
  const api = useApi();
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const perDomain = org?.limits.inboxesPerDomain ?? undefined;
  const [open, setOpen] = useState(false);
  const [domain, setDomain] = useState("");
  const [names, setNames] = useState("");
  const [count, setCount] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> Add domain
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              const usernames = [...new Set(names.split(/[\s,]+/).map((n) => n.trim().toLowerCase()).filter(Boolean))];
              // Named inboxes only, unless a total is given: any extra inboxes get random names.
              const total = count.trim() ? Number(count) : usernames.length || undefined;
              await api("/v0/domains", {
                method: "POST",
                body: {
                  domain: domain.trim(),
                  inbound_enabled: true,
                  ...(usernames.length ? { inbox_usernames: usernames } : {}),
                  ...(total !== undefined ? { inbox_count: total } : {}),
                },
              });
              toast.success(`${domain} added. Publish its DNS records next.`);
              setOpen(false);
              setDomain("");
              setNames("");
              setCount("");
              onAdded();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Add a custom domain</DialogTitle>
            <DialogDescription>Send and receive as your own domain. A subdomain such as agents.yourcompany.com keeps your existing mail untouched.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="domain">Domain</Label>
            <Input id="domain" value={domain} onChange={(e) => setDomain(e.target.value.toLowerCase())} placeholder="agents.yourcompany.com" required className="font-mono" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="names">Inbox names (optional)</Label>
            <Textarea id="names" value={names} onChange={(e) => setNames(e.target.value)} placeholder={"hello\nsales\nsupport"} rows={3} className="font-mono" />
            <p className="text-xs text-muted-foreground">One per line or comma separated. Each becomes name@your-domain.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="count">Total inboxes (optional)</Label>
            <Input id="count" type="number" min={0} max={perDomain} value={count} onChange={(e) => setCount(e.target.value)} placeholder="Defaults to the number of names, or 5 if none" />
            <p className="text-xs text-muted-foreground">Inboxes beyond your names get random names. Use 0 to create none.{perDomain !== undefined ? ` Your plan allows up to ${perDomain} per domain.` : ""}</p>
          </div>
          <p className="text-xs text-muted-foreground">
            Replies need an MX record on the domain itself, pointing at Amazon&apos;s inbound server. That record is listed on the domain and sent by Publish DNS.
          </p>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Add domain
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DomainCard({ d, onChange }: { d: Domain; onChange: () => void }) {
  const api = useApi();
  const [checking, setChecking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2 font-mono text-base">
            {d.domain} <StatusBadge status={d.status} />
          </CardTitle>
          <CardDescription>
            {d.status === "verified"
              ? `Verified ${timeAgo(d.verified_at)}. Inboxes can use this domain.`
              : "Publish the records below at your DNS provider. We check automatically every few minutes."}
            {d.failure_reason ? <span className="ml-1 text-destructive">({d.failure_reason})</span> : null}
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={publishing}
            onClick={async () => {
              setPublishing(true);
              try {
                const r = await api<{ zone: string; count: number }>(`/v0/domains/${d.domain_id}/publish-dns`, { method: "POST" });
                toast.success(`Published ${r.count} records to ${r.zone}. Verify in a minute.`);
              } catch (err) {
                toastError(err);
              } finally {
                setPublishing(false);
              }
            }}
          >
            {publishing ? <Loader2Icon className="animate-spin" /> : null}
            Publish DNS
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                const r = await api<Domain>(`/v0/domains/${d.domain_id}/verify`, { method: "POST" });
                toast(r.status === "verified" ? `${d.domain} is verified` : `${d.domain} is ${r.status}. Some records are not live yet.`);
                onChange();
              } catch (err) {
                toastError(err);
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
            Verify
          </Button>
          <ConfirmDelete
            title={`Remove ${d.domain}?`}
            description="The domain is removed from RabbitMail and its sending identity is deleted. Delete its inboxes first."
            confirmLabel="Remove"
            onConfirm={async () => {
              await api(`/v0/domains/${d.domain_id}`, { method: "DELETE" });
              toast.success(`Removed ${d.domain}`);
              onChange();
            }}
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${d.domain}`} className="text-muted-foreground hover:text-destructive">
                <Trash2Icon />
              </Button>
            }
          />
        </div>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto rounded-md border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Purpose</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {d.records.map((r) => (
                <TableRow key={`${r.purpose}-${r.name}`}>
                  <TableCell className="text-muted-foreground whitespace-nowrap">{PURPOSE[r.purpose] ?? r.purpose}</TableCell>
                  <TableCell className="font-mono text-xs">{r.type}</TableCell>
                  <TableCell className="whitespace-normal">
                    <div className="flex items-center gap-1">
                      <span className="font-mono text-xs break-all">{r.name}</span>
                      <CopyButton value={r.name} label="Copy name" />
                    </div>
                  </TableCell>
                  <TableCell className="max-w-md min-w-64 whitespace-normal">
                    <div className="flex items-center gap-1">
                      <span className="font-mono text-xs break-all">
                        {r.priority !== undefined ? `${r.priority} ` : ""}
                        {r.value}
                      </span>
                      <CopyButton value={r.priority !== undefined ? `${r.priority} ${r.value}` : r.value} label="Copy value" />
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={r.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          The DKIM key is 1024-bit, so its record fits in a single TXT string on every DNS host. Proxied records (such as Cloudflare&apos;s orange cloud) must be set to DNS only.
        </p>
      </CardContent>
    </Card>
  );
}

export default function DomainsPage() {
  const { data, mutate, isLoading } = useApiData<{ domains: Domain[] }>("/v0/domains", { refreshInterval: 30_000 });
  return (
    <div className="space-y-6">
      <PageHeader title="Domains" description="Custom domains for sending and receiving. Each gets DKIM signing, a bounce subdomain and a DMARC policy." actions={<AddDomainDialog onAdded={() => mutate()} />} />
      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : !data?.domains.length ? (
        <EmptyState icon={<GlobeIcon />} title="No custom domains" description="Inboxes use the shared domain until you add your own." action={<AddDomainDialog onAdded={() => mutate()} />} />
      ) : (
        <div className="space-y-4">
          {data.domains.map((d) => (
            <DomainCard key={d.domain_id} d={d} onChange={() => mutate()} />
          ))}
        </div>
      )}
    </div>
  );
}
