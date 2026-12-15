"use client";

import { useState } from "react";
import { EyeIcon, EyeOffIcon, Loader2Icon, PlusIcon, Trash2Icon, WebhookIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmDelete, CopyButton, EmptyState, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import { WEBHOOK_EVENT_TYPES, type Inbox, type Webhook } from "@/lib/types";
import { timeAgo } from "@/lib/format";

function CreateWebhookDialog({ onCreated }: { onCreated: () => void }) {
  const api = useApi();
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [types, setTypes] = useState<string[]>(["message.received"]);
  const [inboxIds, setInboxIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> Add endpoint
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!types.length) return toast.error("Pick at least one event type");
            if (inboxIds.length > 10) return toast.error("A webhook can filter on at most 10 inboxes");
            setBusy(true);
            try {
              await api("/v0/webhooks", { method: "POST", body: { url: url.trim(), event_types: types, ...(inboxIds.length ? { inbox_ids: inboxIds } : {}) } });
              toast.success("Webhook endpoint added");
              setOpen(false);
              setUrl("");
              onCreated();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Add webhook endpoint</DialogTitle>
            <DialogDescription>We POST each event as JSON, signed with your endpoint secret, and retry for about 27 hours on failure.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="url">Endpoint URL</Label>
            <Input id="url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.com/webhooks/rabbitmail" required className="font-mono text-sm" />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Events</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {WEBHOOK_EVENT_TYPES.map((t) => (
                <label key={t} className="flex items-center gap-2 font-mono text-xs">
                  <Checkbox checked={types.includes(t)} onCheckedChange={() => setTypes((x) => toggle(x, t))} />
                  {t}
                </label>
              ))}
            </div>
          </fieldset>
          {inboxes?.inboxes.length ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Only these inboxes</legend>
              <p className="text-xs text-muted-foreground">Leave all unchecked to receive events from every inbox.</p>
              <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                {inboxes.inboxes.map((i) => (
                  <label key={i.inbox_id} className="flex items-center gap-2 font-mono text-xs">
                    <Checkbox checked={inboxIds.includes(i.inbox_id)} onCheckedChange={() => setInboxIds((x) => toggle(x, i.inbox_id))} />
                    {i.inbox_id}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Add endpoint
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Secret({ value }: { value: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-center gap-1">
      <code className="truncate rounded bg-muted px-2 py-1 font-mono text-xs">{shown ? value : "whsec_••••••••••••••••••••"}</code>
      <Button variant="ghost" size="icon-sm" aria-label={shown ? "Hide secret" : "Show secret"} onClick={() => setShown((v) => !v)} className="text-muted-foreground">
        {shown ? <EyeOffIcon /> : <EyeIcon />}
      </Button>
      <CopyButton value={value} label="Copy signing secret" />
    </div>
  );
}

export default function WebhooksPage() {
  const api = useApi();
  const { data, mutate, isLoading } = useApiData<{ webhooks: Webhook[] }>("/v0/webhooks");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Webhooks"
        description="Push events to your app. Deliveries are at least once: deduplicate on event_id. Verify signatures with any Standard Webhooks or Svix library."
        actions={<CreateWebhookDialog onCreated={() => mutate()} />}
      />
      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : !data?.webhooks.length ? (
        <EmptyState icon={<WebhookIcon />} title="No endpoints yet" description="Add an endpoint to react to new mail, deliveries and bounces as they happen." action={<CreateWebhookDialog onCreated={() => mutate()} />} />
      ) : (
        <div className="space-y-3">
          {data.webhooks.map((w) => (
            <Card key={w.webhook_id} className="gap-3">
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="font-mono text-sm font-medium break-all">{w.url}</p>
                  <p className="text-xs text-muted-foreground">
                    Added {timeAgo(w.created_at)} · {w.inbox_ids.length ? `${w.inbox_ids.length} inbox${w.inbox_ids.length > 1 ? "es" : ""}` : "all inboxes"}
                    {w.disabled_reason ? <span className="text-destructive"> · disabled: {w.disabled_reason.replace(/_/g, " ")}</span> : null}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Switch
                      checked={w.enabled}
                      aria-label={w.enabled ? "Disable endpoint" : "Enable endpoint"}
                      onCheckedChange={async (enabled) => {
                        try {
                          await api(`/v0/webhooks/${w.webhook_id}`, { method: "PATCH", body: { enabled } });
                          toast.success(enabled ? "Endpoint enabled" : "Endpoint disabled");
                          mutate();
                        } catch (err) {
                          toastError(err);
                        }
                      }}
                    />
                    {w.enabled ? "Enabled" : "Disabled"}
                  </label>
                  <ConfirmDelete
                    title="Delete this endpoint?"
                    description="Pending deliveries to it are dropped."
                    onConfirm={async () => {
                      await api(`/v0/webhooks/${w.webhook_id}`, { method: "DELETE" });
                      mutate();
                    }}
                    trigger={
                      <Button variant="ghost" size="icon-sm" aria-label="Delete endpoint" className="text-muted-foreground hover:text-destructive">
                        <Trash2Icon />
                      </Button>
                    }
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1.5">
                  {w.event_types.map((t) => (
                    <StatusBadge key={t} status={t} className="normal-case" />
                  ))}
                </div>
                {w.inbox_ids.length ? <p className="font-mono text-xs text-muted-foreground">{w.inbox_ids.join(", ")}</p> : null}
                <Secret value={w.secret} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
