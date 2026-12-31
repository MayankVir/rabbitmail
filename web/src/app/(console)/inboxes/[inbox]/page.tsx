"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { FileTextIcon, InboxIcon, Loader2Icon, MailOpenIcon, MousePointerClickIcon, SendIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CardsSkeleton, ListSkeleton } from "@/components/loading";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDelete, CopyButton, EmptyState, StatusBadge, toastError } from "@/components/common";
import { SearchField } from "@/components/filters";
import { ThreadFilter, ThreadRows } from "@/components/thread-list";
import { ComposeDialog, ThreadView } from "@/components/mail";
import { useApi, useApiData } from "@/components/session";
import type { Draft, Inbox, Message, Thread } from "@/lib/types";
import { enc } from "@/lib/api";
import { dateTime, displayName } from "@/lib/format";
import { cn } from "@/lib/utils";

// The first three are tabs, the rest are under "More" (the same split as the Mail page).
const FILTERS = [
  { id: "all", label: "All", query: "" },
  { id: "unread", label: "Unread", query: "&labels=unread" },
  { id: "replied", label: "Replies", query: "&replied=true" },
  { id: "no-reply", label: "Awaiting reply", query: "&labels=sent&replied=false", hint: "You wrote, nobody answered yet" },
  { id: "followups", label: "Follow-ups", query: "&followups=true", hint: "Threads where you followed up" },
  { id: "sent", label: "Sent", query: "&labels=sent", hint: "Everything this inbox sent" },
  { id: "spam", label: "Spam", query: "&labels=spam&include_spam=true" },
] as const;
const PRIMARY = 3;
type FilterId = (typeof FILTERS)[number]["id"];

function ThreadList({ inbox, selected, onSelect }: { inbox: string; selected: string | null; onSelect: (id: string) => void }) {
  const [filter, setFilter] = useState<FilterId>("all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const f = FILTERS.find((x) => x.id === filter)!;
  const { data, isLoading } = useApiData<{ threads: Thread[] }>(search ? null : `/v0/inboxes/${enc(inbox)}/threads?limit=50${f.query}`, { refreshInterval: 10_000 });
  const { data: results } = useApiData<{ messages: Message[] }>(search ? `/v0/inboxes/${enc(inbox)}/messages/search?q=${enc(search)}` : null);

  return (
    <section aria-label="Threads" className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
      <div className="space-y-2 border-b border-border p-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <SearchField value={q} onChange={(v) => (setQ(v), !v && setSearch(""))} placeholder="Search this inbox (press Enter)" label="Search mail" className="sm:w-full" />
        </form>
        {!search ? (
          <ThreadFilter
            id="inbox-filter"
            primary={FILTERS.slice(0, PRIMARY).map((x) => ({ id: x.id, label: x.label }))}
            more={FILTERS.slice(PRIMARY).map((x) => ({ id: x.id, label: x.label, hint: "hint" in x ? x.hint : undefined }))}
            value={filter}
            onChange={setFilter}
          />
        ) : (
          <p className="flex h-8 items-center text-xs text-muted-foreground">Results for “{search}”</p>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {search ? (
          !results ? (
            <ListSkeleton rows={3} icon={false} className="p-3" />
          ) : results.messages.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-muted-foreground">No messages match.</p>
          ) : (
            <ul className="divide-y divide-border/70">
              {results.messages.map((m) => (
                <li key={m.message_id}>
                  <button onClick={() => onSelect(m.thread_id)} className="w-full px-3 py-2.5 text-left transition-colors duration-150 hover:bg-accent/50">
                    <p className="truncate text-sm font-medium">{m.subject || "(no subject)"}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {displayName(m.from)} · {m.preview}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : isLoading ? (
          <ListSkeleton rows={7} icon={false} className="p-3" />
        ) : !data?.threads.length ? (
          <p className="px-4 py-16 text-center text-sm text-muted-foreground">{filter === "unread" ? "You're all caught up." : "No threads here."}</p>
        ) : (
          <ThreadRows threads={data.threads} selected={selected} onSelect={(t) => onSelect(t.thread_id)} showInbox={false} listKey={filter} group="inbox" />
        )}
      </div>
    </section>
  );
}

function DraftsTab({ inbox }: { inbox: string }) {
  const api = useApi();
  const { data, mutate } = useApiData<{ drafts: Draft[] }>(`/v0/inboxes/${enc(inbox)}/drafts?limit=50`);
  const [sending, setSending] = useState<string | null>(null);
  if (!data) return <CardsSkeleton count={2} />;
  if (!data.drafts.length)
    return <EmptyState icon={<FileTextIcon />} title="No drafts" description="Agents can save drafts for a person to review. Approved drafts are sent from here." />;
  return (
    <ul className="space-y-2">
      {data.drafts.map((d) => (
        <li key={d.draft_id} className="rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{d.subject || "(no subject)"}</p>
              <p className="font-mono text-xs text-muted-foreground">to {d.to.join(", ") || "—"}</p>
              <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">{d.text}</p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {d.send_status ? <StatusBadge status={d.send_status} /> : null}
                {d.send_at ? <span className="text-xs text-muted-foreground">sends {dateTime(d.send_at)}</span> : null}
                {d.send_error ? <span className="text-xs text-destructive">{d.send_error}</span> : null}
              </div>
            </div>
            <div className="flex gap-2">
              <ConfirmDelete
                title="Discard this draft?"
                description="The draft is deleted and will not be sent."
                confirmLabel="Discard"
                onConfirm={async () => {
                  await api(`/v0/inboxes/${enc(inbox)}/drafts/${d.draft_id}`, { method: "DELETE" });
                  mutate();
                }}
                trigger={
                  <Button variant="outline" size="sm">
                    Discard
                  </Button>
                }
              />
              <Button
                size="sm"
                disabled={sending === d.draft_id || !d.to.length}
                onClick={async () => {
                  setSending(d.draft_id);
                  try {
                    await api(`/v0/inboxes/${enc(inbox)}/drafts/${d.draft_id}/send`, { method: "POST", body: {}, headers: { "idempotency-key": `draft-${d.draft_id}` } });
                    toast.success("Draft approved and sent");
                    mutate();
                  } catch (err) {
                    toastError(err);
                  } finally {
                    setSending(null);
                  }
                }}
              >
                {sending === d.draft_id ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
                Approve & send
              </Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Mailbox() {
  const params = useParams<{ inbox: string }>();
  const inbox = decodeURIComponent(params.inbox);
  const search = useSearchParams();
  const router = useRouter();
  const selected = search.get("thread");
  const { data: info, error } = useApiData<Inbox>(`/v0/inboxes/${enc(inbox)}`);
  const [refresh, setRefresh] = useState(0);
  const select = (id: string | null) => router.replace(`/inboxes/${enc(inbox)}${id ? `?thread=${id}` : ""}`, { scroll: false });

  if (error) return <EmptyState icon={<InboxIcon />} title="Inbox not found" description={error.message} action={<Button asChild size="sm"><Link href="/inboxes">Back to inboxes</Link></Button>} />;

  return (
    // On large screens the mailbox fills the viewport (minus main's padding) and only its panes scroll.
    <div className="flex flex-col gap-5 lg:h-[calc(100dvh-3rem)] lg:min-h-[38rem]">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
        <div className="min-w-0 space-y-1">
          <Link href="/inboxes" className="text-xs text-muted-foreground transition-colors hover:text-foreground">
            ← Inboxes
          </Link>
          <div className="flex items-center gap-1">
            <h1 className="truncate text-2xl font-bold tracking-[-0.03em]">{inbox}</h1>
            <CopyButton value={inbox} label="Copy address" />
          </div>
          <p className="text-sm text-muted-foreground">{info ? (info.display_name ?? "No display name") : "\u00a0"}</p>
        </div>
        <ComposeDialog inbox={inbox} onDone={() => setRefresh((n) => n + 1)} />
      </div>
      <Tabs defaultValue="threads" className="min-h-0 flex-1">
        <TabsList>
          <TabsTrigger value="threads">
            <MailOpenIcon /> Threads
          </TabsTrigger>
          <TabsTrigger value="drafts">
            <FileTextIcon /> Drafts
          </TabsTrigger>
        </TabsList>
        <TabsContent value="threads" className="mt-4 min-h-0 min-w-0">
          <div className="grid gap-5 lg:h-full lg:grid-cols-[minmax(320px,380px)_1fr]">
            <div className={cn("min-h-0 min-w-0 lg:block", selected ? "hidden" : "block")}>
              <ThreadList key={refresh} inbox={inbox} selected={selected} onSelect={select} />
            </div>
            <div className={cn("relative min-h-0 min-w-0 overflow-y-auto lg:block", selected ? "block" : "hidden")}>
              {selected ? (
                <ThreadView key={selected} inbox={inbox} threadId={selected} onBack={() => select(null)} onDeleted={() => (select(null), setRefresh((n) => n + 1))} />
              ) : (
                <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-10 text-sm text-muted-foreground">
                  <MousePointerClickIcon className="animate-float size-5" />
                  Pick a conversation to read it here.
                </div>
              )}
            </div>
          </div>
        </TabsContent>
        <TabsContent value="drafts" className="mt-4 min-h-0 lg:overflow-y-auto">
          <DraftsTab key={refresh} inbox={inbox} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Mailbox />
    </Suspense>
  );
}
