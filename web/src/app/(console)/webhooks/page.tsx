"use client";

import { useState } from "react";
import { ChevronDownIcon, EyeIcon, EyeOffIcon, Loader2Icon, PencilIcon, PlusIcon, Trash2Icon, WebhookIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { CardsSkeleton, ListSkeleton } from "@/components/loading";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ConfirmDelete, CopyButton, EmptyState, PageHeader, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import { WEBHOOK_EVENT_TYPES, type Inbox, type Webhook, type WebhookDelivery } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

function EditWebhookDialog({ webhook, onSaved }: { webhook: Webhook; onSaved: () => void }) {
  const api = useApi();
  const { data: inboxes } = useApiData<{ inboxes: Inbox[] }>("/v0/inboxes?limit=100");
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(webhook.url);
  const [types, setTypes] = useState<string[]>(webhook.event_types);
  const [inboxIds, setInboxIds] = useState<string[]>(webhook.inbox_ids);
  const [busy, setBusy] = useState(false);
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const options = Array.from(new Set([...(inboxes?.inboxes.map((i) => i.inbox_id) ?? []), ...webhook.inbox_ids]));

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setUrl(webhook.url);
          setTypes(webhook.event_types);
          setInboxIds(webhook.inbox_ids);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Edit endpoint" className="text-muted-foreground">
          <PencilIcon />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!types.length) return toast.error("Pick at least one event type");
            if (inboxIds.length > 10) return toast.error("A webhook can filter on at most 10 inboxes");
            const add = inboxIds.filter((i) => !webhook.inbox_ids.includes(i));
            const remove = webhook.inbox_ids.filter((i) => !inboxIds.includes(i));
            setBusy(true);
            try {
              await api(`/v0/webhooks/${webhook.webhook_id}`, {
                method: "PATCH",
                body: {
                  ...(url.trim() !== webhook.url ? { url: url.trim() } : {}),
                  event_types: types,
                  ...(add.length ? { add_inbox_ids: add } : {}),
                  ...(remove.length ? { remove_inbox_ids: remove } : {}),
                },
              });
              toast.success("Endpoint updated");
              setOpen(false);
              onSaved();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit endpoint</DialogTitle>
            <DialogDescription>The signing secret stays the same.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={`url-${webhook.webhook_id}`}>Endpoint URL</Label>
            <Input id={`url-${webhook.webhook_id}`} type="url" value={url} onChange={(e) => setUrl(e.target.value)} required className="font-mono text-sm" />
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
          {options.length ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Only these inboxes</legend>
              <p className="text-xs text-muted-foreground">Leave all unchecked to receive events from every inbox.</p>
              <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
                {options.map((i) => (
                  <label key={i} className="flex items-center gap-2 font-mono text-xs">
                    <Checkbox checked={inboxIds.includes(i)} onCheckedChange={() => setInboxIds((x) => toggle(x, i))} />
                    {i}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Deliveries({ webhookId }: { webhookId: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useApiData<{ deliveries: WebhookDelivery[] }>(open ? `/v0/webhook-deliveries?webhook_id=${webhookId}&limit=25` : null, { refreshInterval: open ? 15_000 : 0 });
  return (
    <div>
      <button onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronDownIcon className={cn("size-3.5 transition-transform", open && "rotate-180")} /> Recent deliveries
      </button>
      {open ? (
        isLoading ? (
          <ListSkeleton rows={3} icon={false} className="mt-2 rounded-md border border-border" />
        ) : !data?.deliveries.length ? (
          <p className="mt-2 text-xs text-muted-foreground">No deliveries yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border rounded-md border border-border text-xs">
            {data.deliveries.map((d) => (
              <li key={d.delivery_id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
                <StatusBadge status={d.status} />
                <span className="font-mono">{d.event_type ?? "event"}</span>
                <span className="text-muted-foreground">attempt {d.attempt}</span>
                {d.last_status_code ? <span className="font-mono text-muted-foreground">HTTP {d.last_status_code}</span> : null}
                {d.last_error ? <span className="min-w-0 truncate text-destructive">{d.last_error}</span> : null}
                <span className="ml-auto text-muted-foreground">{timeAgo(d.updated_at)}</span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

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
        <CardsSkeleton count={2} />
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
                  <EditWebhookDialog webhook={w} onSaved={() => mutate()} />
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
                <Deliveries webhookId={w.webhook_id} />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
