"use client";

import { Fragment, useState } from "react";
import { ChevronRightIcon, GlobeIcon, Loader2Icon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { byDomain, domainOf, useBreakdown, weekQuery, type Totals } from "@/components/dashboard";
import { InboxDot } from "@/components/thread-list";
import { THRESHOLDS } from "@/lib/thresholds";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { TableSkeleton } from "@/components/loading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmDelete, CopyButton, EmptyState, PageHeader, Pager, StatusBadge, toastError, SegmentedTabs } from "@/components/common";
import { FilterBar } from "@/components/filters";
import { podParam, useApi, useApiData, usePodFilter } from "@/components/session";
import type { Domain, Organization } from "@/lib/types";
import { enc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { dateTime, percent, timeAgo } from "@/lib/format";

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

/** Records that must be live for the domain to verify; DMARC is only a recommendation. */
const required = (d: Domain) => d.records.filter((r) => r.status !== "recommended");

function DomainDetails({ d, onClose, onChange }: { d: Domain | null; onClose: () => void; onChange: () => void }) {
  const api = useApi();
  const [checking, setChecking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  return (
    <Dialog open={!!d} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        {d ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2 pr-8 font-mono text-base">
                {d.domain} <StatusBadge status={d.status} />
              </DialogTitle>
              <DialogDescription>
                {d.status === "verified"
                  ? `Verified ${timeAgo(d.verified_at)}. Inboxes can use this domain.`
                  : "Publish the records below at your DNS provider. We check automatically every few minutes."}
                {d.failure_reason ? <span className={cn("ml-1", d.status === "failed" ? "text-destructive" : "text-warning")}>{reasonText(d.failure_reason, d.domain)}</span> : null}
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">Inboxes</dt>
                <dd>{d.inbox_count ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Receiving mail</dt>
                <dd>{d.inbound_enabled ? "Enabled" : "Off"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Reputation</dt>
                <dd className="flex items-center gap-1.5">
                  <StatusBadge status={d.reputation?.status ?? "ok"} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Added</dt>
                <dd>{dateTime(d.created_at)}</dd>
              </div>
            </dl>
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
            <p className="text-xs text-muted-foreground">
              The DKIM key is 1024-bit, so its record fits in a single TXT string on every DNS host. Proxied records (such as Cloudflare&apos;s orange cloud) must be set to DNS only.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ConfirmDelete
                title={`Remove ${d.domain}?`}
                description="The domain is removed from RabbitMail and its sending identity is deleted. Delete its inboxes first."
                confirmLabel="Remove"
                onConfirm={async () => {
                  await api(`/v0/domains/${d.domain_id}`, { method: "DELETE" });
                  toast.success(`Removed ${d.domain}`);
                  onClose();
                  onChange();
                }}
                trigger={
                  <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
                    <Trash2Icon /> Remove domain
                  </Button>
                }
              />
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
              </div>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

const STATUS_TABS = [
  { id: "", label: "All" },
  { id: "verified", label: "Verified" },
  { id: "verifying", label: "Verifying" },
  { id: "pending", label: "Pending" },
  { id: "failed", label: "Failed" },
];

/** Plain wording for a domain's check result. Red only when the domain actually failed; otherwise it's still waiting on DNS. */
function reasonText(reason: string, domain: string) {
  switch (reason) {
    case "identity_missing":
      return "Registration missing. Delete the domain and add it again.";
    case "dkim_failed":
      return "DKIM records weren't found. Check the CNAME records below, then add the domain again.";
    case "ses_mail_from_failed":
    case "mail_from_failed":
      return `Waiting for the MAIL FROM records (MX and TXT on mail.${domain}).`;
    default:
      return reason.replace(/_/g, " ");
  }
}

/** Hard bounce rate as a number and a short bar measured against the pause line. */
function BounceCell({ t }: { t: Totals | undefined }) {
  if (!t?.sent) return <span className="text-muted-foreground">—</span>;
  const r = t.bounceRate ?? 0;
  const tone = r >= THRESHOLDS.domainBounceWarn ? "bg-destructive" : r >= THRESHOLDS.domainBounceWarn * 0.5 ? "bg-warning" : "bg-success";
  return (
    <div className="flex items-center justify-end gap-2" title={`${t.hard.toLocaleString()} hard bounces of ${t.sent.toLocaleString()} sent. Paused at ${THRESHOLDS.domainBouncePause * 100}%.`}>
      <span className={cn("tabular-nums", r >= THRESHOLDS.domainBounceWarn && "font-medium text-destructive")}>{percent(r, 2)}</span>
      <span className="relative h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className={cn("absolute inset-y-0 left-0 rounded-full", tone)} style={{ width: `${Math.min(100, (r / THRESHOLDS.domainBouncePause) * 100)}%` }} />
      </span>
    </div>
  );
}

export default function DomainsPage() {
  const [pageSize, setPageSize] = useState(25);
  const [status, setStatus] = useState("");
  const [podId] = usePodFilter();
  // Cursor paging: tokens[n] is the token that fetches page n. Tokens belong to one pod filter,
  // so a pod switch starts again from page 0.
  const [paging, setPaging] = useState<{ pod: string; tokens: (string | null)[] }>({ pod: podId, tokens: [null] });
  const tokens = paging.pod === podId ? paging.tokens : [null];
  const setTokens = (f: (string | null)[] | ((t: (string | null)[]) => (string | null)[])) =>
    setPaging({ pod: podId, tokens: typeof f === "function" ? f(tokens) : f });
  const [openId, setOpenId] = useState<string | null>(null);
  const page = tokens.length - 1;
  const path = `/v0/domains?limit=${pageSize}${status ? `&status=${status}` : ""}${podParam(podId)}${tokens[page] ? `&page_token=${enc(tokens[page]!)}` : ""}`;
  const { data, mutate, isLoading, isValidating } = useApiData<{ domains: Domain[]; next_page_token: string | null }>(path, { refreshInterval: 30_000, keepPreviousData: true });
  const domains = data?.domains ?? [];
  const open = domains.find((d) => d.domain_id === openId) ?? null;
  const reset = () => setTokens([null]);
  const [week] = useState(() => weekQuery());
  const breakdown = useBreakdown(`${podId ? `/v0/pods/${podId}` : "/v0"}/metrics/breakdown?${week}`);
  const totals = byDomain(breakdown.data);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Domains" description="Custom domains for sending and receiving. Each gets DKIM signing, a bounce subdomain and a DMARC policy." actions={<AddDomainDialog onAdded={() => (reset(), mutate())} />} />
      {isLoading ? (
        <TableSkeleton columns={["Domain", "Status", "DNS records", "Inboxes", "Sent · 7d", "Received · 7d", "Hard bounces · 7d", ""]} />
      ) : !domains.length && !status && page === 0 ? (
        <EmptyState icon={<GlobeIcon />} title="No custom domains" description="Inboxes use the shared domain until you add your own." action={<AddDomainDialog onAdded={() => (reset(), mutate())} />} />
      ) : (
        <div className="space-y-3">
          <FilterBar>
            <SegmentedTabs id="domain-status" label="Filter by status" options={STATUS_TABS} value={status} onChange={(v) => (setStatus(v), reset())} />
          </FilterBar>
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Domain</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>DNS records</TableHead>
                  <TableHead>Inboxes</TableHead>
                  <TableHead className="text-right">Sent · 7d</TableHead>
                  <TableHead className="text-right">Delivered</TableHead>
                  <TableHead className="text-right">Received · 7d</TableHead>
                  <TableHead className="text-right" title={`Paused at ${THRESHOLDS.domainBouncePause * 100}%`}>Hard bounces · 7d</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!domains.length ? (
                  <TableRow>
                    <TableCell colSpan={9} className="py-8 text-center text-muted-foreground">
                      No domains with this status.
                    </TableCell>
                  </TableRow>
                ) : null}
                {domains.map((d) => {
                  const req = required(d);
                  const live = req.filter((r) => r.status === "verified").length;
                  const t = totals.get(d.domain);
                  const isOpen = expanded.has(d.domain_id);
                  const rows = (breakdown.data?.inboxes ?? []).filter((x) => domainOf(x.inbox_id) === d.domain);
                  return (
                    <Fragment key={d.domain_id}>
                    <TableRow className="group cursor-pointer" onClick={() => setOpenId(d.domain_id)}>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} inboxes on ${d.domain}`}
                            className="-ml-1 flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggle(d.domain_id);
                            }}
                          >
                            <ChevronRightIcon className={cn("size-4 transition-transform duration-200", isOpen && "rotate-90")} />
                          </button>
                          <span className="font-mono text-[13px] font-medium">{d.domain}</span>
                          <span onClick={(e) => e.stopPropagation()}>
                            <CopyButton value={d.domain} label="Copy domain" className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" />
                          </span>
                        </div>
                        {d.failure_reason ? (
                          <p className={cn("text-xs", d.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{reasonText(d.failure_reason, d.domain)}</p>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={d.status} />
                      </TableCell>
                      <TableCell className={cn("font-mono text-xs", live === req.length ? "text-foreground" : "text-muted-foreground")}>
                        {live}/{req.length} live
                      </TableCell>
                      <TableCell>{d.inbox_count ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{t ? t.sent.toLocaleString() : breakdown.data ? "0" : "…"}</TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">{t?.sent ? percent(t.delivered / t.sent, 1) : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{t ? t.received.toLocaleString() : breakdown.data ? "0" : "…"}</TableCell>
                      <TableCell className="text-right">
                        <BounceCell t={t} />
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenId(d.domain_id);
                          }}
                        >
                          Details
                        </Button>
                      </TableCell>
                    </TableRow>
                    {isOpen
                      ? rows.map((x) => {
                          const sent = x.counts["message.sent"] ?? 0;
                          const it = { ...t!, sent, hard: x.hard_bounces, bounceRate: x.bounce_rate } as Totals;
                          return (
                            <TableRow key={x.inbox_id} className="bg-muted/30 text-[13px] hover:bg-muted/50">
                              <TableCell colSpan={4} className="py-2 pl-11">
                                <Link href={`/inboxes/${enc(x.inbox_id)}`} className="flex min-w-0 items-center gap-2 hover:underline">
                                  <InboxDot address={x.inbox_id} />
                                  <span className="truncate font-mono text-xs">{x.inbox_id}</span>
                                </Link>
                              </TableCell>
                              <TableCell className="py-2 text-right tabular-nums">{sent.toLocaleString()}</TableCell>
                              <TableCell className="py-2 text-right tabular-nums text-muted-foreground">{sent ? percent((x.counts["message.delivered"] ?? 0) / sent, 1) : "—"}</TableCell>
                              <TableCell className="py-2 text-right tabular-nums">{(x.counts["message.received"] ?? 0).toLocaleString()}</TableCell>
                              <TableCell className="py-2 text-right">
                                <BounceCell t={it} />
                              </TableCell>
                              <TableCell className="py-2" />
                            </TableRow>
                          );
                        })
                      : null}
                    {isOpen ? (
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableCell colSpan={9} className="py-2 pl-11 text-xs text-muted-foreground">
                          {!rows.length
                            ? "No mail on this domain in the last 7 days."
                            : (d.inbox_count ?? 0) > rows.length
                              ? `${(d.inbox_count ?? 0) - rows.length} more inbox${(d.inbox_count ?? 0) - rows.length === 1 ? "" : "es"} had no mail in the last 7 days.`
                              : `All ${rows.length} inbox${rows.length === 1 ? "" : "es"} sent or received mail in the last 7 days.`}
                        </TableCell>
                      </TableRow>
                    ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <Pager
            page={page}
            pageSize={pageSize}
            shown={domains.length}
            hasNext={!!data?.next_page_token}
            loading={isValidating && !data}
            onPage={(n) => setTokens((t) => (n > page ? [...t, data?.next_page_token ?? null] : t.slice(0, n + 1)))}
            onPageSize={(n) => (setPageSize(n), reset())}
          />
        </div>
      )}
      <DomainDetails d={open} onClose={() => setOpenId(null)} onChange={() => mutate()} />
    </div>
  );
}
