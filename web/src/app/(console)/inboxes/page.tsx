"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowDownLeftIcon, ArrowUpRightIcon, InboxIcon, Loader2Icon, MailOpenIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDelete, CopyButton, EmptyState, Mono, PageHeader, Pager, StatusBadge, toastError } from "@/components/common";
import { useAllInboxes, useApi, useApiData, usePodFilter } from "@/components/session";
import type { Domain, Inbox, Pod } from "@/lib/types";
import { enc } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

const SHARED = "__shared__";
const NO_POD = "__none__";

function CreateInboxDialog({ onCreated }: { onCreated: () => void }) {
  const api = useApi();
  const { data: domains } = useApiData<{ domains: Domain[] }>("/v0/domains");
  const { data: pods } = useApiData<{ pods: Pod[] }>("/v0/pods?limit=100");
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [domain, setDomain] = useState(SHARED);
  const [pod, setPod] = useState(NO_POD);
  const [busy, setBusy] = useState(false);
  const usable = (domains?.domains ?? []).filter((d) => d.status === "verified" || d.status === "verifying");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const inbox = await api<Inbox>("/v0/inboxes", {
        method: "POST",
        body: {
          ...(username ? { username } : {}),
          ...(displayName ? { display_name: displayName } : {}),
          ...(domain !== SHARED ? { domain } : {}),
          ...(pod !== NO_POD ? { pod_id: pod } : {}),
        },
      });
      toast.success(`Created ${inbox.inbox_id}`);
      setOpen(false);
      setUsername("");
      setDisplayName("");
      onCreated();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New inbox
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New inbox</DialogTitle>
            <DialogDescription>Each inbox is a real address your agent can send from and receive at.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="username">Username</Label>
              <Input id="username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} placeholder="random if empty" className="font-mono" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="domain">Domain</Label>
              <Select value={domain} onValueChange={setDomain}>
                <SelectTrigger id="domain" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SHARED}>Shared domain</SelectItem>
                  {usable.map((d) => (
                    <SelectItem key={d.domain_id} value={d.domain}>
                      {d.domain}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="display-name">Display name</Label>
            <Input id="display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Support Agent" />
            <p className="text-xs text-muted-foreground">Shown to recipients as &quot;Display name &lt;address&gt;&quot;.</p>
          </div>
          {pods && pods.pods.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="pod">Pod</Label>
              <Select value={pod} onValueChange={setPod}>
                <SelectTrigger id="pod" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_POD}>No pod</SelectItem>
                  {pods.pods.map((p) => (
                    <SelectItem key={p.pod_id} value={p.pod_id}>
                      {p.name ?? p.pod_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Create inbox
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Sort = "activity" | "created";
type Show = "all" | "replied" | "quiet";

/** Newest mail in either direction, falling back to creation time for inboxes that have no mail yet. */
const activityAt = (i: Inbox) => Math.max(...[i.last_sent_at, i.last_received_at].map((t) => (t ? Date.parse(t) : 0)));

function LastSent({ i }: { i: Inbox }) {
  if (!i.last_sent_at) return <span className="text-muted-foreground">Nothing sent yet</span>;
  return (
    <div className="flex min-w-0 max-w-72 items-start gap-1.5">
      <ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden />
      <div className="min-w-0">
        <p className="truncate text-[13px]">{i.last_sent_subject || "(no subject)"}</p>
        <p className="truncate text-xs text-muted-foreground">
          <time dateTime={i.last_sent_at} title={dateTime(i.last_sent_at)}>
            {dateTime(i.last_sent_at)}
          </time>
          {" · "}
          {timeAgo(i.last_sent_at)}
        </p>
        {i.last_sent_to?.length ? (
          <p className="truncate text-xs text-muted-foreground">
            to {i.last_sent_to[0]}
            {i.last_sent_to.length > 1 ? ` +${i.last_sent_to.length - 1}` : ""}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export default function InboxesPage() {
  const api = useApi();
  const { data, mutate, isLoading } = useAllInboxes({ refreshInterval: 15_000 });
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<Sort>("activity");
  const [show, setShow] = useState<Show>("all");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [podId] = usePodFilter();

  const inboxes = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const rows = (data ?? []).filter(
      (i) =>
        (!podId || i.pod_id === podId) &&
        (!q || i.inbox_id.includes(q) || (i.display_name ?? "").toLowerCase().includes(q)) &&
        (show === "all" || (show === "replied" ? !!i.last_received_at : !i.last_received_at)),
    );
    return sort === "activity" ? [...rows].sort((a, b) => activityAt(b) - activityAt(a) || Date.parse(b.created_at) - Date.parse(a.created_at)) : rows;
  }, [data, filter, sort, show, podId]);
  const pageCount = Math.max(1, Math.ceil(inboxes.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  const rows = inboxes.slice(current * pageSize, (current + 1) * pageSize);

  const shownSelected = rows.filter((i) => selected.has(i.inbox_id));
  const allShown = rows.length > 0 && shownSelected.length === rows.length;
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const toggleAll = (on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const i of rows) {
        if (on) next.add(i.inbox_id);
        else next.delete(i.inbox_id);
      }
      return next;
    });
  const mailHref = (ids: string[]) => (ids.length ? `/mail?inboxes=${ids.map(enc).join(",")}` : "/mail");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inboxes"
        description="Email addresses your agents own, newest activity first. Open one to read it, or tick several to read their mail merged into one list."
        actions={
          <>
            <Button asChild size="sm" variant="outline">
              <Link href="/mail">
                <MailOpenIcon /> All mail
              </Link>
            </Button>
            <CreateInboxDialog onCreated={() => mutate()} />
          </>
        }
      />
      {isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : !data?.length ? (
        <EmptyState icon={<InboxIcon />} title="No inboxes yet" description="Create an inbox to give an agent its own email address." action={<CreateInboxDialog onCreated={() => mutate()} />} />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input placeholder="Filter by address or name" value={filter} onChange={(e) => (setFilter(e.target.value), setPage(0))} className="max-w-xs" aria-label="Filter inboxes" />
            <div className="flex gap-1" role="tablist" aria-label="Sort inboxes">
              {(
                [
                  ["activity", "Latest activity"],
                  ["created", "Newest created"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={sort === id}
                  onClick={() => (setSort(id), setPage(0))}
                  className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground", sort === id && "bg-accent text-foreground")}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex gap-1" role="tablist" aria-label="Filter by replies">
              {(
                [
                  ["all", "All"],
                  ["replied", "Got replies"],
                  ["quiet", "No replies"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={show === id}
                  onClick={() => (setShow(id), setPage(0))}
                  className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground", show === id && "bg-accent text-foreground")}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {selected.size > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-accent/50 px-3 py-2" role="status">
              <span className="text-sm font-medium">{selected.size} selected</span>
              <Button asChild size="sm">
                <Link href={mailHref([...selected])}>
                  <MailOpenIcon /> Read merged mail
                </Link>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                <XIcon /> Clear
              </Button>
            </div>
          ) : null}
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allShown ? true : shownSelected.length ? "indeterminate" : false}
                      onCheckedChange={(v) => toggleAll(v === true)}
                      aria-label="Select all inboxes on this page"
                      disabled={!rows.length}
                    />
                  </TableHead>
                  <TableHead>Address</TableHead>
                  <TableHead>Last sent</TableHead>
                  <TableHead>Last received</TableHead>
                  <TableHead>Pod</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      No inboxes match.
                    </TableCell>
                  </TableRow>
                ) : null}
                {rows.map((i) => (
                  <TableRow key={i.inbox_id} className="group" data-state={selected.has(i.inbox_id) ? "selected" : undefined}>
                    <TableCell>
                      <Checkbox checked={selected.has(i.inbox_id)} onCheckedChange={(v) => toggle(i.inbox_id, v === true)} aria-label={`Select ${i.inbox_id}`} />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Link href={`/inboxes/${enc(i.inbox_id)}`} className="font-mono text-[13px] font-medium underline-offset-4 hover:underline">
                          {i.inbox_id}
                        </Link>
                        <CopyButton value={i.inbox_id} label="Copy address" className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" />
                        {i.suspended_at ? <StatusBadge status="suspended" /> : null}
                      </div>
                      {i.display_name ? <p className="text-xs text-muted-foreground">{i.display_name}</p> : null}
                    </TableCell>
                    <TableCell>
                      <LastSent i={i} />
                    </TableCell>
                    <TableCell>
                      {i.last_received_at ? (
                        <span className="flex items-center gap-1.5 text-[13px]">
                          <ArrowDownLeftIcon className="size-3.5 text-muted-foreground" aria-hidden />
                          {timeAgo(i.last_received_at)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">No replies yet</span>
                      )}
                    </TableCell>
                    <TableCell>{i.pod_id ? <Mono className="text-muted-foreground">{i.pod_id.slice(0, 8)}</Mono> : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>
                      <ConfirmDelete
                        title={`Delete ${i.inbox_id}?`}
                        description="This permanently deletes the inbox with every thread, message and attachment in it. Mail sent to it afterwards is dropped."
                        onConfirm={async () => {
                          await api(`/v0/inboxes/${enc(i.inbox_id)}`, { method: "DELETE" });
                          toast.success(`Deleted ${i.inbox_id}`);
                          setSelected((prev) => (prev.delete(i.inbox_id), new Set(prev)));
                          mutate();
                        }}
                        trigger={
                          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${i.inbox_id}`} className="text-muted-foreground hover:text-destructive">
                            <Trash2Icon />
                          </Button>
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pager
            page={current}
            pageSize={pageSize}
            shown={rows.length}
            total={inboxes.length}
            hasNext={current < pageCount - 1}
            onPage={setPage}
            onPageSize={(n) => (setPageSize(n), setPage(0))}
          />
        </div>
      )}
    </div>
  );
}
