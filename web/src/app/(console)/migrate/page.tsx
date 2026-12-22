"use client";

import Link from "next/link";
import { useState } from "react";
import {
  ArrowRightLeftIcon,
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleDashedIcon,
  Loader2Icon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDelete, EmptyState, Mono, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import { bytes, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ImportInbox {
  source_inbox_id: string;
  inbox_id: string | null;
  status: string;
  listed: number;
  imported: number;
  existing: number;
  failed: number;
  drafts: number;
  bytes: number;
  failures: { source_id: string; error: string }[];
  error: string | null;
}

interface ImportJob {
  import_id: string;
  source: string;
  region: "us" | "eu";
  key_hint: string | null;
  key_stored: boolean;
  status: "running" | "paused" | "ready" | "completed" | "failed" | "cancelled" | "discarding" | "discarded";
  staged: boolean;
  applied_at: string | null;
  phase: "setup" | "history" | "verify" | "done";
  sync_count: number;
  error: string | null;
  next_run_at: string | null;
  eta_seconds?: number | null;
  messages_per_minute?: number | null;
  totals?: {
    inboxes: number;
    inboxes_done: number;
    messages_listed: number;
    messages_imported: number;
    messages_existing: number;
    messages_failed: number;
    drafts: number;
    bytes: number;
  };
  report: {
    domains?: { domain: string; ok: boolean; domain_id?: string; status?: string; error?: string }[];
    inboxes?: { total: number; created: number; readdressed: { from: string; to: string }[]; failed: { inbox: string; error: string }[] };
    list_entries_copied?: number;
    webhooks?: { url: string; ok: boolean; webhook_id?: string; was_enabled?: boolean; dropped_event_types?: string[]; error?: string }[];
    api_keys_to_recreate?: { name: string | null; prefix: string | null }[];
    notes?: string[];
    verification?: {
      ok: boolean;
      inboxes: number;
      inboxes_ok: number;
      listed: number;
      imported: number;
      existing: number;
      failed: number;
      drafts: number;
      domains_failed?: number;
      inboxes_failed?: number;
      checked_at: string;
    };
    source_counts?: { domains: number; inboxes: number };
  };
  inboxes?: ImportInbox[];
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

const PHASES: { key: ImportJob["phase"]; label: string; hint: string }[] = [
  { key: "setup", label: "Setup", hint: "Pods, domains, inboxes, lists, webhooks" },
  { key: "history", label: "History", hint: "Every message, attachment and draft" },
  { key: "verify", label: "Verify", hint: "Retry failures, compare counts" },
  { key: "done", label: "Review", hint: "Apply it, or discard it" },
];

function StartForm({ onStarted }: { onStarted: (id: string) => void }) {
  const api = useApi();
  const [key, setKey] = useState("");
  const [region, setRegion] = useState<"us" | "eu">("us");
  const [drafts, setDrafts] = useState(true);
  const [webhooks, setWebhooks] = useState(true);
  const [lists, setLists] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4 rounded-lg border border-border bg-card p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await api<ImportJob>("/v0/imports", { method: "POST", body: { api_key: key.trim(), region, options: { drafts, webhooks, lists } } });
          setKey("");
          toast.success("Import started. It runs in the background, you can leave this page.");
          onStarted(r.import_id);
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div>
        <p className="font-medium">Start an import</p>
        <p className="text-sm text-muted-foreground">
          Paste an AgentMail API key. We read your account with it, store it encrypted, and delete it when you finish the migration.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-72 flex-1 space-y-1.5">
          <Label htmlFor="am-key">AgentMail API key</Label>
          <Input id="am-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="am_…" required className="font-mono text-sm" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="am-region">Region</Label>
          <Select value={region} onValueChange={(v) => setRegion(v as "us" | "eu")}>
            <SelectTrigger id="am-region" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="us">US (agentmail.to)</SelectItem>
              <SelectItem value="eu">EU (agentmail.eu)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap gap-5 text-sm">
        {(
          [
            ["Drafts and scheduled sends", drafts, setDrafts],
            ["Webhooks (created switched off)", webhooks, setWebhooks],
            ["Allow and block lists", lists, setLists],
          ] as const
        ).map(([label, value, set]) => (
          <label key={label} className="flex items-center gap-2">
            <Switch checked={value} onCheckedChange={(v) => set(v)} />
            {label}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Always copied: pods, domains, inboxes, every message with attachments (sent, received, spam and trash), threads, bounce suppressions and
        metrics history. Nothing is sent and no webhook fires for imported mail.
      </p>
      <Button type="submit" disabled={busy || key.trim().length < 8}>
        {busy ? <Loader2Icon className="animate-spin" /> : <ArrowRightLeftIcon />}
        Start import
      </Button>
    </form>
  );
}

function Phases({ job }: { job: ImportJob }) {
  const at = PHASES.findIndex((p) => p.key === job.phase);
  return (
    <ol className="grid gap-2 sm:grid-cols-4">
      {PHASES.map((p, i) => {
        const done = i < at || job.phase === "done";
        const active = i === at && job.phase !== "done";
        return (
          <li key={p.key} className={cn("rounded-md border border-border p-3", active && "border-brand/40 bg-brand/5")}>
            <div className="flex items-center gap-1.5 text-sm font-medium">
              {done ? (
                <CheckCircle2Icon className="size-4 text-success" />
              ) : active && job.status === "running" ? (
                <Loader2Icon className="size-4 animate-spin text-brand" />
              ) : (
                <CircleDashedIcon className="size-4 text-muted-foreground" />
              )}
              {p.label}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{p.hint}</p>
          </li>
        );
      })}
    </ol>
  );
}

/** A real failure: a small red "failed" tag, with the reason in plain text next to it. */
function Problem({ reason }: { reason?: string | null }) {
  return (
    <span className="flex min-w-0 items-center justify-end gap-2 text-right text-xs">
      {reason && <span className="text-muted-foreground">{reason}</span>}
      <StatusBadge status="failed" className="shrink-0" />
    </span>
  );
}

/** Inboxes that weren't created. Most just wait on a domain that wasn't added: those are grouped per domain, not listed as errors. */
function NotCreated({ failed }: { failed: { inbox: string; error: string }[] }) {
  const byDomain = new Map<string, string[]>();
  const other: { inbox: string; error: string }[] = [];
  for (const x of failed) {
    const m = /^Not created: (\S+) wasn't added/.exec(x.error);
    if (m) byDomain.set(m[1], [...(byDomain.get(m[1]) ?? []), x.inbox]);
    else other.push(x);
  }
  return (
    <Section title={`Inboxes not created (${failed.length})`} empty="">
      {[...byDomain].map(([domain, inboxes]) => (
        <li key={domain} className="text-xs">
          <span className="text-muted-foreground">
            {inboxes.length} inbox{inboxes.length > 1 ? "es" : ""} on <Mono>{domain}</Mono>, waiting for that domain to be added:
          </span>{" "}
          <span className="font-mono text-[11px]">{inboxes.map((i) => i.split("@")[0]).join(", ")}</span>
        </li>
      ))}
      {other.slice(0, 200).map((x) => (
        <li key={x.inbox} className="flex justify-between gap-3 text-xs">
          <Mono>{x.inbox}</Mono>
          <Problem reason={x.error} />
        </li>
      ))}
      {other.length > 200 && <li className="text-xs text-muted-foreground">…and {other.length - 200} more</li>}
    </Section>
  );
}

function duration(sec: number) {
  if (sec < 90) return "a minute";
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-mono text-lg tabular-nums">{value}</p>
    </div>
  );
}

function KeyPrompt({ label, icon, onSubmit }: { label: string; icon: React.ReactNode; onSubmit: (key: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {icon}
        {label}
      </Button>
    );
  }
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await onSubmit(key.trim());
          setOpen(false);
          setKey("");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input type="password" autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="AgentMail API key" className="h-8 w-56 font-mono text-xs" />
      <Button type="submit" size="sm" disabled={busy || key.length < 8}>
        {busy ? <Loader2Icon className="animate-spin" /> : icon}
        {label}
      </Button>
    </form>
  );
}

function JobView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const api = useApi();
  const { data: job, mutate } = useApiData<ImportJob>(`/v0/imports/${id}`, {
    refreshInterval: (j) => (j?.status === "running" || j?.status === "discarding" ? 4000 : 0),
  });
  const [busy, setBusy] = useState<string | null>(null);
  if (!job) return <Skeleton className="h-96 w-full" />;
  const t = job.totals!;
  const act = async (name: string, body?: unknown) => {
    setBusy(name);
    try {
      await api(`/v0/imports/${id}/${name}`, { method: "POST", body });
      await mutate();
      onChanged();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  };
  if (job.status === "discarded") {
    return (
      <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
        Import discarded. Everything it copied was removed, and you can start a new import above.
      </p>
    );
  }
  const pct = t.inboxes ? Math.round((100 * t.inboxes_done) / t.inboxes) : job.phase === "setup" ? 0 : 100;
  const r = job.report;
  const pendingDomains = (r.domains ?? []).filter((d) => d.ok && d.status !== "verified");
  const v = r.verification;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge status={job.status} />
        <span className="text-sm text-muted-foreground">
          AgentMail {job.region.toUpperCase()} · key …{job.key_hint} {job.key_stored ? "" : "(deleted)"} · started {timeAgo(job.created_at)}
          {job.sync_count ? ` · ${job.sync_count} catch-up run${job.sync_count > 1 ? "s" : ""}` : ""}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {job.status === "running" && (
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act("pause")}>
              <PauseIcon /> Pause
            </Button>
          )}
          {(job.status === "paused" || job.status === "failed") &&
            (job.key_stored ? (
              <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act("resume")}>
                <PlayIcon /> Resume
              </Button>
            ) : (
              <KeyPrompt label="Resume" icon={<PlayIcon />} onSubmit={(k) => act("resume", { api_key: k })} />
            ))}
          {job.status === "completed" &&
            (job.key_stored ? (
              <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act("sync")}>
                {busy === "sync" ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} Catch up
              </Button>
            ) : (
              <KeyPrompt label="Catch up" icon={<RefreshCwIcon />} onSubmit={(k) => act("sync", { api_key: k })} />
            ))}
          {job.status === "completed" && job.key_stored && (
            <ConfirmDelete
              title="Finish the migration?"
              description="This deletes the stored AgentMail key. Everything imported stays. You can still run a catch-up later by entering the key again."
              confirmLabel="Finish"
              onConfirm={() => act("finish")}
              trigger={
                <Button size="sm" disabled={!!busy}>
                  <ShieldCheckIcon /> Finish
                </Button>
              }
            />
          )}
          {job.status === "ready" && (
            <ConfirmDelete
              title="Apply this import?"
              description="Everything copied from AgentMail (domains, inboxes, mail, lists, webhooks) moves into this organization in one step. Nothing is sent and webhooks stay switched off."
              confirmLabel="Apply"
              destructive={false}
              onConfirm={() => act("apply")}
              trigger={
                <Button size="sm" disabled={!!busy}>
                  {busy === "apply" ? <Loader2Icon className="animate-spin" /> : <CheckCircle2Icon />} Apply
                </Button>
              }
            />
          )}
          {(job.status === "running" || job.status === "paused" || job.status === "failed" || job.status === "ready") && !job.applied_at && (
            <ConfirmDelete
              title="Discard this import?"
              description={
                job.staged
                  ? "The import stops and everything it copied is removed. Your organization is left exactly as it was. The AgentMail key is deleted."
                  : "The import stops and everything it copied into this organization (its domains, inboxes, mail, lists and webhooks) is removed. What you had before stays. The AgentMail key is deleted."
              }
              confirmLabel="Discard import"
              onConfirm={() => act("discard")}
              trigger={
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={!!busy}>
                  <Undo2Icon /> Discard
                </Button>
              }
            />
          )}
        </div>
      </div>

      {job.error && (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            {job.error}
            {job.next_run_at && job.status === "running" ? ` Next try ${timeAgo(job.next_run_at)}.` : ""}
          </span>
        </div>
      )}

      {job.status === "ready" && (
        <div className="flex items-start gap-2 rounded-md border border-brand/30 bg-brand/5 p-3 text-sm">
          <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-brand" />
          <span>
            Copied and checked, but not in your organization yet. Review the report below, then <span className="font-medium">Apply</span> to move it all
            in at once, or <span className="font-medium">Discard</span> to throw it away.
          </span>
        </div>
      )}
      {job.status === "running" && job.staged && (
        <p className="text-xs text-muted-foreground">Copying into a holding area. Nothing shows up in your organization until you apply the import at the end.</p>
      )}
      {job.status === "discarding" && (
        <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          <Loader2Icon className="size-4 animate-spin" /> Removing everything this import copied…
        </div>
      )}

      <Phases job={job} />

      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {t.inboxes_done} of {t.inboxes} inboxes copied
            {job.status === "running" && job.messages_per_minute ? ` · ${job.messages_per_minute.toLocaleString()} messages/min` : ""}
          </span>
          <span>
            {job.status === "running" && job.eta_seconds != null ? (
              <span title="Estimated from recent speed and the size of the inboxes copied so far">About {duration(job.eta_seconds)} left · </span>
            ) : null}
            {pct}%
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-brand transition-[width] duration-700" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Messages found" value={t.messages_listed.toLocaleString()} />
        <Stat label="Copied" value={t.messages_imported.toLocaleString()} />
        <Stat label="Already here" value={t.messages_existing.toLocaleString()} />
        <Stat label="Failed" value={<span className={t.messages_failed ? "text-destructive" : ""}>{t.messages_failed.toLocaleString()}</span>} />
        <Stat label="Drafts" value={t.drafts.toLocaleString()} />
        <Stat label="Data" value={bytes(t.bytes)} />
      </div>

      {v && (
        <div className={cn("flex items-start gap-2 rounded-md border p-3 text-sm", v.ok ? "border-success/30 bg-success/10 text-success" : "border-warning/30 bg-warning/10 text-warning")}>
          {v.ok ? <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" /> : <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />}
          <span>
            {v.ok
              ? `Verified: all ${v.listed.toLocaleString()} messages across ${v.inboxes} inboxes are here.`
              : [
                  v.domains_failed ? `${v.domains_failed} domain${v.domains_failed > 1 ? "s" : ""} and ${v.inboxes_failed ?? 0} inbox${v.inboxes_failed === 1 ? "" : "es"} could not be added, so their mail was not copied.` : v.inboxes_failed ? `${v.inboxes_failed} inbox${v.inboxes_failed > 1 ? "es" : ""} could not be added, so their mail was not copied.` : "",
                  v.failed ? `${v.failed} messages could not be copied.` : "",
                  `${v.inboxes_ok} of ${v.inboxes} copied inboxes match exactly. Fix the causes below (often the plan limits), then click Catch up: it adds what is missing, with full history.`,
                ]
                  .filter(Boolean)
                  .join(" ")}
          </span>
        </div>
      )}

      {job.phase !== "setup" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="Domains to verify" empty="No custom domains.">
            {(r.domains ?? []).map((d) => (
              <li key={d.domain} className="flex items-center justify-between gap-2">
                <Mono>{d.domain}</Mono>
                {d.ok ? (
                  <StatusBadge status={d.status === "verified" ? "verified" : "awaiting dns"} />
                ) : (
                  <Problem reason={d.error} />
                )}
              </li>
            ))}
            {pendingDomains.length > 0 && (
              <li className="pt-1 text-xs text-muted-foreground">
                Publish their DNS records on the <Link href="/domains" className="underline">Domains</Link> page. They send and receive here once verified.
              </li>
            )}
          </Section>
          <Section title="New addresses" empty="Every inbox kept its address.">
            {(r.inboxes?.readdressed ?? []).map((x) => (
              <li key={x.from} className="text-xs">
                <Mono>{x.from}</Mono> → <Mono>{x.to}</Mono>
              </li>
            ))}
            {(r.inboxes?.readdressed ?? []).length > 0 && (
              <li className="pt-1 text-xs text-muted-foreground">AgentMail owns its own domain, so these inboxes moved to ours with their full history.</li>
            )}
          </Section>
          {(r.inboxes?.failed ?? []).length > 0 && <NotCreated failed={r.inboxes!.failed} />}
          <Section title="Webhooks (switched off)" empty="No webhooks.">
            {(r.webhooks ?? []).map((w) => (
              <li key={w.url} className="text-xs">
                <Mono className="break-all">{w.url}</Mono>
                {w.ok ? (
                  w.dropped_event_types?.length ? <span className="text-muted-foreground"> · not available here: {w.dropped_event_types.join(", ")}</span> : null
                ) : (
                  <span className="ml-2 inline-flex"><Problem reason={w.error} /></span>
                )}
              </li>
            ))}
            {(r.webhooks ?? []).length > 0 && (
              <li className="pt-1 text-xs text-muted-foreground">
                They have new signing secrets. Update your endpoint, then switch them on in <Link href="/webhooks" className="underline">Webhooks</Link>.
              </li>
            )}
          </Section>
          <Section title="API keys to recreate" empty="None found.">
            {(r.api_keys_to_recreate ?? []).map((k, i) => (
              <li key={i} className="text-xs">
                <Mono>{k.name ?? k.prefix ?? "unnamed"}</Mono>
              </li>
            ))}
            {(r.api_keys_to_recreate ?? []).length > 0 && (
              <li className="pt-1 text-xs text-muted-foreground">
                AgentMail never shows a key twice, so create matching keys in <Link href="/api-keys" className="underline">API keys</Link>.
              </li>
            )}
          </Section>
        </div>
      )}
      {(r.notes ?? []).length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          {r.notes!.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      {job.inboxes && job.inboxes.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Inbox</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Found</TableHead>
                <TableHead className="text-right">Copied</TableHead>
                <TableHead className="text-right">Already here</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Drafts</TableHead>
                <TableHead className="text-right">Size</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {job.inboxes.map((i) => (
                <TableRow key={i.source_inbox_id}>
                  <TableCell className="font-mono text-[13px]">
                    {i.inbox_id ?? i.source_inbox_id}
                    {i.failures.length > 0 && (
                      <details className="mt-1 font-sans text-xs">
                        <summary className="cursor-pointer text-destructive">{i.failures.length} failed</summary>
                        <ul className="mt-1 space-y-0.5 text-muted-foreground">
                          {i.failures.slice(0, 20).map((f) => (
                            <li key={f.source_id}>
                              <Mono>{f.source_id}</Mono>: {f.error}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={i.status === "messages" ? "copying" : i.status === "pending" ? "queued" : i.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{i.listed.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{i.imported.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{i.existing.toLocaleString()}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", i.failed && "text-destructive")}>{i.failed}</TableCell>
                  <TableCell className="text-right tabular-nums">{i.drafts}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{bytes(i.bytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty: string; children: React.ReactNode }) {
  const items = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return (
    <div className="rounded-lg border border-border p-4">
      <p className="mb-2 text-sm font-medium">{title}</p>
      {items.length ? <ul className="space-y-1.5">{children}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
  );
}

function Cutover() {
  const steps = [
    ["Import", "Start the import above. It copies into a holding area; when it's ready, review the report and click Apply. Your agents keep running on AgentMail meanwhile."],
    ["Verify domains", "Publish the DNS records for each custom domain. Keep AgentMail's records until the switch."],
    ["Switch MX", "Point your domains' MX records at RabbitMail. New mail now arrives here."],
    ["Catch up", "Click Catch up, then Apply: anything that reached AgentMail during the DNS change is copied over."],
    ["Switch your code", "Change the base URL to https://api.rabbitmail.cc and use a RabbitMail API key. The API paths are the same."],
    ["Webhooks", "Update your endpoint's signing secret, then switch the imported webhooks on."],
    ["Finish", "Click Finish to delete the AgentMail key. Keep the AgentMail account for a couple of weeks as a fallback."],
  ];
  return (
    <div className="rounded-lg border border-border p-5">
      <p className="mb-3 font-medium">Cutover checklist</p>
      <ol className="space-y-2.5">
        {steps.map(([title, body], i) => (
          <li key={title} className="flex gap-3 text-sm">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[11px]">{i + 1}</span>
            <span>
              <span className="font-medium">{title}.</span> <span className="text-muted-foreground">{body}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-xs text-muted-foreground">
        Need old AgentMail ids in your database? <Mono>POST /v0/imports/lookup</Mono> translates them, and every imported message and thread keeps
        its AgentMail id in <Mono>metadata</Mono>. See the <Link href="/docs/migrate-from-agentmail" className="underline">migration guide</Link>.
      </p>
    </div>
  );
}

export default function MigratePage() {
  const { data, mutate } = useApiData<{ imports: ImportJob[] }>("/v0/imports");
  const [picked, setPicked] = useState<string | null>(null);
  const imports = data?.imports ?? [];
  const active = imports.find((i) => ["running", "paused", "ready", "discarding"].includes(i.status));
  const current = picked ?? active?.import_id ?? imports[0]?.import_id ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Migrate from AgentMail"
        description="Bring your whole AgentMail account over, with every conversation since day one. Your agents keep working on AgentMail until you switch."
      />
      {!data ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <>
          {!active && <StartForm onStarted={(id) => { setPicked(id); mutate(); }} />}
          {imports.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {imports.map((i) => (
                <Button key={i.import_id} variant={i.import_id === current ? "secondary" : "ghost"} size="sm" onClick={() => setPicked(i.import_id)}>
                  {new Date(i.created_at).toLocaleDateString()} · {i.status}
                </Button>
              ))}
            </div>
          )}
          {current ? (
            <JobView key={current} id={current} onChanged={() => mutate()} />
          ) : (
            <EmptyState icon={<ArrowRightLeftIcon />} title="No imports yet" description="Start one above. It copies in the background and you can close this page." />
          )}
          <Cutover />
        </>
      )}
    </div>
  );
}
