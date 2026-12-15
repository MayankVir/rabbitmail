"use client";

import { useState } from "react";
import { BoxesIcon, Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDelete, CopyButton, EmptyState, Mono, PageHeader, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { Pod } from "@/lib/types";
import { timeAgo } from "@/lib/format";

export default function PodsPage() {
  const api = useApi();
  const { data, mutate } = useApiData<{ pods: Pod[] }>("/v0/pods?limit=100");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-6">
      <PageHeader title="Pods" description="Isolate each of your customers: a pod has its own inboxes, domains, webhooks, scoped API keys and metrics." />
      <form
        className="flex max-w-lg gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api("/v0/pods", { method: "POST", body: { name: name.trim() || undefined } });
            toast.success("Pod created");
            setName("");
            mutate();
          } catch (err) {
            toastError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Customer or environment name" aria-label="Pod name" />
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
          Create pod
        </Button>
      </form>
      {!data ? (
        <Skeleton className="h-32 w-full" />
      ) : !data.pods.length ? (
        <EmptyState icon={<BoxesIcon />} title="No pods" description="Create one pod per tenant, then give that tenant a pod-scoped API key." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Pod ID</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.pods.map((p) => (
                <TableRow key={p.pod_id}>
                  <TableCell className="font-medium">{p.name ?? "—"}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Mono className="text-muted-foreground">{p.pod_id}</Mono>
                      <CopyButton value={p.pod_id} label="Copy pod ID" />
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{timeAgo(p.created_at)}</TableCell>
                  <TableCell>
                    <ConfirmDelete
                      title={`Delete pod ${p.name ?? p.pod_id}?`}
                      description="Deletes the pod with all of its inboxes, mail and domains. This cannot be undone."
                      onConfirm={async () => {
                        await api(`/v0/pods/${p.pod_id}`, { method: "DELETE" });
                        mutate();
                      }}
                      trigger={
                        <Button variant="ghost" size="icon-sm" aria-label="Delete pod" className="text-muted-foreground hover:text-destructive">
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
      )}
    </div>
  );
}
