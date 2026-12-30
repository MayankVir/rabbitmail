"use client";

import { useState } from "react";
import { KeyRoundIcon, Loader2Icon, PlusIcon, RefreshCwIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableSkeleton } from "@/components/loading";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmDelete, CopyButton, EmptyState, Mono, PageHeader, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { ApiKey, Inbox, Pod } from "@/lib/types";
import { timeAgo } from "@/lib/format";

const ORG = "__org__";

function CreateKeyDialog({ onCreated }: { onCreated: () => void }) {
  const api = useApi();
  const { data: pods } = useApiData<{ pods: Pod[] }>("/v0/pods?limit=100");
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [scope, setScope] = useState(ORG);
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setCreated(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New key
        </Button>
      </DialogTrigger>
      <DialogContent>
        {created ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Copy your key now</DialogTitle>
              <DialogDescription>We store only a hash, so this is the only time the key is shown.</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-1 rounded-md border border-border bg-muted p-2">
              <code className="min-w-0 flex-1 font-mono text-xs break-all">{created}</code>
              <CopyButton value={created} label="Copy API key" />
            </div>
            <p className="flex items-start gap-2 text-xs text-warning">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" /> Keep it in a secret manager or environment variable, never in source code.
            </p>
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const body: Record<string, string> = { name };
                if (email.trim()) body.email = email.trim();
                if (scope.startsWith("pod:")) body.pod_id = scope.slice(4);
                if (scope.startsWith("inbox:")) body.inbox_id = scope.slice(6);
                const k = await api<ApiKey>("/v0/api-keys", { method: "POST", body });
                setCreated(k.api_key ?? null);
                setName("");
                setEmail("");
                onCreated();
              } catch (err) {
                toastError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>New API key</DialogTitle>
              <DialogDescription>Give this key to whoever will register domains. Bounce alerts for those domains go to the email below.</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="key-name">Name</Label>
              <Input id="key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="support-agent-prod" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="key-email">Alert email</Label>
              <Input id="key-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="kushal@example.com" />
              <p className="text-xs text-muted-foreground">Optional. Receives bounce-rate warnings for domains registered with this key.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="key-scope">Access</Label>
              <Select value={scope} onValueChange={setScope}>
                <SelectTrigger id="key-scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ORG}>Whole organization</SelectItem>
                  {pods?.pods.map((p) => (
                    <SelectItem key={p.pod_id} value={`pod:${p.pod_id}`}>
                      Pod: {p.name ?? p.pod_id.slice(0, 8)}
                    </SelectItem>
                  ))}
                  {inboxes?.inboxes.map((i) => (
                    <SelectItem key={i.inbox_id} value={`inbox:${i.inbox_id}`}>
                      Inbox: {i.inbox_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy ? <Loader2Icon className="animate-spin" /> : null}
                Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function ApiKeysPage() {
  const api = useApi();
  const { data, mutate } = useApiData<{ api_keys: ApiKey[] }>("/v0/api-keys");
  const [revealed, setRevealed] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <PageHeader title="API keys" description="Keys for this organization's agents and code, for the API and the MCP server. The secret is shown once; rotate replaces a lost one." actions={<CreateKeyDialog onCreated={() => mutate()} />} />
      <Dialog open={revealed !== null} onOpenChange={(o) => { if (!o) setRevealed(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy the new key now</DialogTitle>
            <DialogDescription>The previous secret stopped working. This replacement is shown only once.</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-1 rounded-md border border-border bg-muted p-2">
            <code className="min-w-0 flex-1 font-mono text-xs break-all">{revealed}</code>
            {revealed ? <CopyButton value={revealed} label="Copy API key" /> : null}
          </div>
          <DialogFooter>
            <Button onClick={() => setRevealed(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {!data ? (
        <TableSkeleton columns={["Name", "Key", "Alerts", "Access", "Last used", "Created", ""]} rows={3} />
      ) : !data.api_keys.length ? (
        <EmptyState icon={<KeyRoundIcon />} title="No keys" description="Create a key to call the API." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Alerts</TableHead>
                <TableHead>Access</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.api_keys.map((k) => (
                <TableRow key={k.api_key_id}>
                  <TableCell className="font-medium">{k.name}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <Mono className="text-muted-foreground">{k.prefix}_••••</Mono>
                      <CopyButton value={k.api_key_id} label={`Copy key id for ${k.name}`} />
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {k.email ? (
                      <div className="flex items-center gap-1">
                        <span>{k.email}</span>
                        <CopyButton value={k.email} label={`Copy alert email for ${k.name}`} />
                      </div>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{k.inbox_id ?? (k.pod_id ? `pod ${k.pod_id.slice(0, 8)}` : "organization")}</TableCell>
                  <TableCell className="text-muted-foreground">{timeAgo(k.last_used_at)}</TableCell>
                  <TableCell className="text-muted-foreground">{timeAgo(k.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Rotate ${k.name}`}
                      className="text-muted-foreground"
                      onClick={async () => {
                        try {
                          const next = await api<ApiKey>(`/v0/api-keys/${k.api_key_id}/rotate`, { method: "POST" });
                          setRevealed(next.api_key ?? null);
                          mutate();
                        } catch (err) {
                          toastError(err);
                        }
                      }}
                    >
                      <RefreshCwIcon />
                    </Button>
                    <ConfirmDelete
                      title={`Revoke ${k.name}?`}
                      description="Requests using this key will fail immediately. If this console is signed in with it, you will be signed out."
                      confirmLabel="Revoke"
                      onConfirm={async () => {
                        await api(`/v0/api-keys/${k.api_key_id}`, { method: "DELETE" });
                        toast.success(`Revoked ${k.name}`);
                        mutate();
                      }}
                      trigger={
                        <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${k.name}`} className="text-muted-foreground hover:text-destructive">
                          <Trash2Icon />
                        </Button>
                      }
                    />
                    </div>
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
