"use client";

import { useState } from "react";
import { Loader2Icon, PlusIcon, ShieldBanIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableSkeleton } from "@/components/loading";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDelete, EmptyState, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { ListEntry, Suppression } from "@/lib/types";
import { enc } from "@/lib/api";
import { timeAgo } from "@/lib/format";

function AddEntry({ onAdded }: { onAdded: () => void }) {
  const api = useApi();
  const [direction, setDirection] = useState<"send" | "receive">("send");
  const [type, setType] = useState<"block" | "allow">("block");
  const [entry, setEntry] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-card p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api("/v0/lists", { method: "POST", body: { direction, type, entry: entry.trim() } });
          toast.success(`Added ${entry}`);
          setEntry("");
          onAdded();
        } catch (err) {
          toastError(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="list-type">Rule</Label>
        <Select value={type} onValueChange={(v) => setType(v as "block" | "allow")}>
          <SelectTrigger id="list-type" className="w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="block">Block</SelectItem>
            <SelectItem value="allow">Allow only</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="list-direction">When</Label>
        <Select value={direction} onValueChange={(v) => setDirection(v as "send" | "receive")}>
          <SelectTrigger id="list-direction" className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="send">Sending to</SelectItem>
            <SelectItem value="receive">Receiving from</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="min-w-56 flex-1 space-y-1.5">
        <Label htmlFor="list-entry">Address or domain</Label>
        <Input id="list-entry" value={entry} onChange={(e) => setEntry(e.target.value)} placeholder="competitor.com or person@example.com" required className="font-mono text-sm" />
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
        Add rule
      </Button>
    </form>
  );
}

export default function ListsPage() {
  const api = useApi();
  const { data: lists, mutate: refreshLists } = useApiData<{ entries: ListEntry[] }>("/v0/lists");
  const { data: sup, mutate: refreshSup } = useApiData<{ suppressions: Suppression[] }>("/v0/suppressions?limit=500");

  return (
    <div className="space-y-6">
      <PageHeader title="Lists & suppressions" description="Control who your agents can email and hear from. Addresses that hard-bounce or complain are suppressed automatically." />
      <Tabs defaultValue="lists">
        <TabsList>
          <TabsTrigger value="lists">Allow & block lists</TabsTrigger>
          <TabsTrigger value="suppressions">Suppressions {sup ? `(${sup.suppressions.length})` : ""}</TabsTrigger>
        </TabsList>
        <TabsContent value="lists" className="mt-4 space-y-4">
          <AddEntry onAdded={() => refreshLists()} />
          {!lists ? (
            <TableSkeleton columns={["Entry", "Rule", "Applies to", "Added", ""]} rows={3} />
          ) : !lists.entries.length ? (
            <EmptyState icon={<ShieldBanIcon />} title="No rules" description="An allow rule limits sending or receiving to the listed addresses and domains. A block rule always wins." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Entry</TableHead>
                    <TableHead>Rule</TableHead>
                    <TableHead>Applies to</TableHead>
                    <TableHead>Added</TableHead>
                    <TableHead className="w-12" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lists.entries.map((e) => (
                    <TableRow key={e.entry_id}>
                      <TableCell className="font-mono text-[13px]">{e.entry}</TableCell>
                      <TableCell>
                        <span className="text-sm">{e.type === "block" ? "Block" : "Allow only"} · {e.direction === "send" ? "sending" : "receiving"}</span>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">{e.inbox_id ?? (e.pod_id ? `pod ${e.pod_id.slice(0, 8)}` : "organization")}</TableCell>
                      <TableCell className="text-muted-foreground">{timeAgo(e.created_at)}</TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove ${e.entry}`}
                          className="text-muted-foreground hover:text-destructive"
                          onClick={async () => {
                            try {
                              await api(`/v0/lists/${e.entry_id}`, { method: "DELETE" });
                              refreshLists();
                            } catch (err) {
                              toastError(err);
                            }
                          }}
                        >
                          <Trash2Icon />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
        <TabsContent value="suppressions" className="mt-4">
          {!sup ? (
            <TableSkeleton columns={["Address", "Reason", "Detail", "Since", ""]} rows={3} />
          ) : !sup.suppressions.length ? (
            <EmptyState icon={<ShieldBanIcon />} title="Nothing suppressed" description="Addresses appear here after a permanent bounce or a spam complaint. Sends to them are rejected." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Address</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Detail</TableHead>
                    <TableHead>Since</TableHead>
                    <TableHead className="w-12" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sup.suppressions.map((s) => (
                    <TableRow key={s.address}>
                      <TableCell className="font-mono text-[13px]">{s.address}</TableCell>
                      <TableCell>
                        <StatusBadge status={s.reason === "bounce" ? "bounced" : s.reason === "complaint" ? "complained" : s.reason} />
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={s.detail ?? ""}>
                        {s.detail ?? "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{timeAgo(s.created_at)}</TableCell>
                      <TableCell>
                        <ConfirmDelete
                          title={`Unsuppress ${s.address}?`}
                          description="Sending to an address that bounced or complained hurts your reputation and can get sending suspended. Only remove it if you are sure the problem is fixed."
                          confirmLabel="Unsuppress"
                          onConfirm={async () => {
                            await api(`/v0/suppressions/${enc(s.address)}`, { method: "DELETE" });
                            refreshSup();
                          }}
                          trigger={
                            <Button variant="ghost" size="icon-sm" aria-label={`Unsuppress ${s.address}`} className="text-muted-foreground hover:text-destructive">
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
        </TabsContent>
      </Tabs>
    </div>
  );
}
