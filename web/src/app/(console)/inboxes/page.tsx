"use client";

import Link from "next/link";
import { useState } from "react";
import { InboxIcon, Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDelete, CopyButton, EmptyState, Mono, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { Domain, Inbox, Pod } from "@/lib/types";
import { enc } from "@/lib/api";
import { timeAgo } from "@/lib/format";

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

export default function InboxesPage() {
  const api = useApi();
  const { data, mutate, isLoading } = useApiData<{ inboxes: Inbox[]; next_page_token: string | null }>("/v0/inboxes?limit=100");
  const [filter, setFilter] = useState("");
  const inboxes = (data?.inboxes ?? []).filter((i) => !filter || i.inbox_id.includes(filter.toLowerCase()) || (i.display_name ?? "").toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="space-y-6">
      <PageHeader title="Inboxes" description="Email addresses your agents own. Open one to read threads, reply and manage drafts." actions={<CreateInboxDialog onCreated={() => mutate()} />} />
      {isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : !data?.inboxes.length ? (
        <EmptyState icon={<InboxIcon />} title="No inboxes yet" description="Create an inbox to give an agent its own email address." action={<CreateInboxDialog onCreated={() => mutate()} />} />
      ) : (
        <div className="space-y-3">
          <Input placeholder="Filter by address or name" value={filter} onChange={(e) => setFilter(e.target.value)} className="max-w-xs" aria-label="Filter inboxes" />
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Address</TableHead>
                  <TableHead>Display name</TableHead>
                  <TableHead>Pod</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {inboxes.map((i) => (
                  <TableRow key={i.inbox_id} className="group">
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Link href={`/inboxes/${enc(i.inbox_id)}`} className="font-mono text-[13px] font-medium underline-offset-4 hover:underline">
                          {i.inbox_id}
                        </Link>
                        <CopyButton value={i.inbox_id} label="Copy address" className="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100" />
                        {i.suspended_at ? <StatusBadge status="suspended" /> : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{i.display_name ?? "—"}</TableCell>
                    <TableCell>{i.pod_id ? <Mono className="text-muted-foreground">{i.pod_id.slice(0, 8)}</Mono> : <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="text-muted-foreground">{timeAgo(i.created_at)}</TableCell>
                    <TableCell>
                      <ConfirmDelete
                        title={`Delete ${i.inbox_id}?`}
                        description="This permanently deletes the inbox with every thread, message and attachment in it. Mail sent to it afterwards is dropped."
                        onConfirm={async () => {
                          await api(`/v0/inboxes/${enc(i.inbox_id)}`, { method: "DELETE" });
                          toast.success(`Deleted ${i.inbox_id}`);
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
        </div>
      )}
    </div>
  );
}
