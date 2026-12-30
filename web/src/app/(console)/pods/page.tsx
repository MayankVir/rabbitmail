"use client";

import { useState } from "react";
import { BoxesIcon, CheckIcon, ChevronRightIcon, Loader2Icon, PencilIcon, PlusIcon, Trash2Icon, WandSparklesIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableSkeleton } from "@/components/loading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDelete, CopyButton, EmptyState, Mono, PageHeader, toastError } from "@/components/common";
import { canManage, useApi, useApiData, usePodFilter, useRole } from "@/components/session";
import type { Pod } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

function RenameCell({ pod, onDone, editable }: { pod: Pod; onDone: () => void; editable: boolean }) {
  const api = useApi();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(pod.name ?? "");
  const [busy, setBusy] = useState(false);
  if (!editing) {
    return (
      <div className="flex items-center gap-1">
        <span className="font-medium">{pod.name ?? "—"}</span>
        {editable ? (
          <Button variant="ghost" size="icon-sm" aria-label="Rename pod" className="text-muted-foreground" onClick={() => setEditing(true)}>
            <PencilIcon />
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        setBusy(true);
        try {
          await api(`/v0/pods/${pod.pod_id}`, { method: "PATCH", body: { name: name.trim() } });
          setEditing(false);
          onDone();
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 w-48" autoFocus aria-label="Pod name" />
      <Button type="submit" variant="ghost" size="icon-sm" aria-label="Save name" disabled={busy}>
        {busy ? <Loader2Icon className="animate-spin" /> : <CheckIcon />}
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel" onClick={() => setEditing(false)}>
        <XIcon />
      </Button>
    </form>
  );
}

export default function PodsPage() {
  const api = useApi();
  const role = useRole();
  const manager = canManage(role);
  const { data, mutate } = useApiData<{ pods: Pod[] }>("/v0/pods?limit=100");
  const [podId, setPodId] = usePodFilter();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pods"
        description="One pod per lead source (website). Pods are created automatically from the source_id in the metadata your system sends; each holds its domains, inboxes and mail."
        actions={
          manager ? (
            <Button
              size="sm"
              variant="outline"
              disabled={assigning}
              onClick={async () => {
                setAssigning(true);
                try {
                  const r = await api<{ assigned: number; pods: { name: string; domains: number }[] }>("/v0/pods/auto-assign", { method: "POST" });
                  toast.success(r.assigned ? `Assigned ${r.assigned} domain${r.assigned === 1 ? "" : "s"} to ${r.pods.length} pod${r.pods.length === 1 ? "" : "s"}` : "Every domain already has a pod");
                  mutate();
                } catch (err) {
                  toastError(err);
                } finally {
                  setAssigning(false);
                }
              }}
            >
              {assigning ? <Loader2Icon className="animate-spin" /> : <WandSparklesIcon />}
              Group unassigned domains
            </Button>
          ) : null
        }
      />
      {manager ? (
        <form
          className="flex max-w-lg gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!source.trim()) return;
            setBusy(true);
            try {
              await api("/v0/pods/resolve", { method: "POST", body: { metadata: { source_id: source.trim() } } });
              toast.success("Pod ready");
              setSource("");
              mutate();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input value={source} onChange={(e) => setSource(e.target.value)} placeholder="Source id or website, e.g. myselfjenna.me" aria-label="Source id" />
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
            Add pod
          </Button>
        </form>
      ) : null}
      {!data ? (
        <TableSkeleton columns={["Name", "Source", "Domains", "Inboxes", "Threads", "Updated", ""]} rows={3} />
      ) : !data.pods.length ? (
        <EmptyState
          icon={<BoxesIcon />}
          title="No pods yet"
          description="Send metadata with a source_id when creating domains or sending mail, or group existing domains by their root domain."
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>Name</TableHead>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Domains</TableHead>
                <TableHead className="text-right">Inboxes</TableHead>
                <TableHead className="text-right">Threads</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="w-40" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.pods.map((p) => {
                const expanded = open === p.pod_id;
                const meta = p.metadata ?? {};
                return [
                  <TableRow key={p.pod_id} className={cn(p.pod_id === podId && "bg-brand/5")}>
                    <TableCell>
                      <Button variant="ghost" size="icon-sm" aria-label={expanded ? "Hide details" : "Show details"} onClick={() => setOpen(expanded ? null : p.pod_id)}>
                        <ChevronRightIcon className={cn("transition-transform", expanded && "rotate-90")} />
                      </Button>
                    </TableCell>
                    <TableCell>
                      <RenameCell pod={p} onDone={() => mutate()} editable={manager} />
                    </TableCell>
                    <TableCell>
                      <Mono className="text-muted-foreground">{p.source_id ?? "—"}</Mono>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.domain_count ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.inbox_count ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.thread_count ?? "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{timeAgo(p.updated_at ?? p.created_at)}</TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button size="sm" variant={p.pod_id === podId ? "secondary" : "ghost"} onClick={() => setPodId(p.pod_id === podId ? "" : p.pod_id)}>
                          {p.pod_id === podId ? "Viewing" : "View"}
                        </Button>
                        {manager ? (
                          <ConfirmDelete
                            title={`Delete pod ${p.name ?? p.pod_id}?`}
                            description="Deletes the pod with all of its domains, inboxes and mail. To keep the mail, move its domains out first. This cannot be undone."
                            onConfirm={async () => {
                              await api(`/v0/pods/${p.pod_id}`, { method: "DELETE" });
                              if (p.pod_id === podId) setPodId("");
                              mutate();
                            }}
                            trigger={
                              <Button variant="ghost" size="icon-sm" aria-label="Delete pod" className="text-muted-foreground hover:text-destructive">
                                <Trash2Icon />
                              </Button>
                            }
                          />
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>,
                  expanded ? (
                    <TableRow key={`${p.pod_id}-meta`} className="hover:bg-transparent">
                      <TableCell />
                      <TableCell colSpan={7} className="space-y-2 pb-4">
                        <div className="flex items-center gap-1 text-xs text-muted-foreground">
                          Pod ID <Mono>{p.pod_id}</Mono>
                          <CopyButton value={p.pod_id} label="Copy pod ID" />
                        </div>
                        {Object.keys(meta).length ? (
                          <pre className="max-h-64 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs">{JSON.stringify(meta, null, 2)}</pre>
                        ) : (
                          <p className="text-xs text-muted-foreground">No metadata.</p>
                        )}
                      </TableCell>
                    </TableRow>
                  ) : null,
                ];
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
