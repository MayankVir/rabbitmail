"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeftIcon, FileTextIcon, InboxIcon, Loader2Icon, MailOpenIcon, PaperclipIcon, SearchIcon, SendIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDelete, CopyButton, EmptyState, StatusBadge, toastError } from "@/components/common";
import { ComposeDialog, MessageCard, ReplyBox } from "@/components/mail";
import { useApi, useApiData } from "@/components/session";
import type { Draft, Inbox, Message, Thread } from "@/lib/types";
import { enc } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

const FILTERS = [
  { id: "all", label: "All", query: "" },
  { id: "unread", label: "Unread", query: "&labels=unread" },
  { id: "sent", label: "Sent", query: "&labels=sent" },
  { id: "spam", label: "Spam", query: "&labels=spam&include_spam=true" },
];

function ThreadList({ inbox, selected, onSelect }: { inbox: string; selected: string | null; onSelect: (id: string) => void }) {
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const f = FILTERS.find((x) => x.id === filter)!;
  const { data, isLoading } = useApiData<{ threads: Thread[] }>(search ? null : `/v0/inboxes/${enc(inbox)}/threads?limit=50${f.query}`, { refreshInterval: 10_000 });
  const { data: results } = useApiData<{ messages: Message[] }>(search ? `/v0/inboxes/${enc(inbox)}/messages/search?q=${enc(search)}` : null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(q.trim());
        }}
      >
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => (setQ(e.target.value), !e.target.value && setSearch(""))} placeholder="Search mail" className="pl-8" aria-label="Search mail" />
      </form>
      {!search ? (
        <div className="mt-2 flex gap-1" role="tablist" aria-label="Filter threads">
          {FILTERS.map((x) => (
            <button
              key={x.id}
              role="tab"
              aria-selected={filter === x.id}
              onClick={() => setFilter(x.id)}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground",
                filter === x.id && "bg-accent text-foreground",
              )}
            >
              {x.label}
            </button>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">Results for “{search}”</p>
      )}
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
        {search ? (
          !results ? (
            <Skeleton className="h-20 w-full" />
          ) : results.messages.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">No messages match.</p>
          ) : (
            <ul className="space-y-1">
              {results.messages.map((m) => (
                <li key={m.message_id}>
                  <button onClick={() => onSelect(m.thread_id)} className="w-full rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent">
                    <p className="truncate text-sm font-medium">{m.subject || "(no subject)"}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {m.from} · {m.preview}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : !data?.threads.length ? (
          <p className="px-2 py-10 text-center text-sm text-muted-foreground">No threads here.</p>
        ) : (
          <ul className="space-y-0.5">
            {data.threads.map((t) => {
              const unread = t.labels.includes("unread");
              return (
                <li key={t.thread_id}>
                  <button
                    onClick={() => onSelect(t.thread_id)}
                    aria-current={selected === t.thread_id ? "true" : undefined}
                    className={cn(
                      "w-full rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent",
                      selected === t.thread_id && "bg-accent",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className={cn("truncate text-sm", unread ? "font-semibold" : "text-foreground/90")}>
                        {unread ? <span className="mr-1.5 inline-block size-1.5 rounded-full bg-brand align-middle" aria-label="Unread" /> : null}
                        {t.senders.filter((s) => s !== t.inbox_id)[0] ?? t.recipients[0] ?? t.senders[0]}
                      </p>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(t.timestamp)}</span>
                    </div>
                    <p className="truncate text-[13px]">{t.subject || "(no subject)"}</p>
                    <div className="flex items-center gap-1.5">
                      <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t.preview}</p>
                      {t.has_attachments ? <PaperclipIcon className="size-3 shrink-0 text-muted-foreground" /> : null}
                      {t.message_count > 1 ? <span className="font-mono text-[11px] text-muted-foreground">{t.message_count}</span> : null}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function ThreadView({ inbox, threadId, onBack, onDeleted }: { inbox: string; threadId: string; onBack: () => void; onDeleted: () => void }) {
  const api = useApi();
  const { data: t, mutate, error } = useApiData<Thread>(`/v0/inboxes/${enc(inbox)}/threads/${threadId}`, { refreshInterval: 10_000 });

  // Opening a thread marks its unread messages read.
  useEffect(() => {
    const unread = t?.messages?.filter((m) => m.labels.includes("unread")) ?? [];
    if (!unread.length) return;
    Promise.all(unread.map((m) => api(`/v0/inboxes/${enc(inbox)}/messages/${m.message_id}`, { method: "PATCH", body: { remove_labels: ["unread"] } })))
      .then(() => mutate())
      .catch(() => undefined);
  }, [t, api, inbox, mutate]);

  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!t) return <Skeleton className="h-64 w-full" />;
  const last = t.messages?.at(-1);
  const lastInbound = [...(t.messages ?? [])].reverse().find((m) => m.direction === "inbound") ?? last;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onBack} aria-label="Back to threads">
            <ArrowLeftIcon />
          </Button>
          <div className="min-w-0">
            <h2 className="text-base font-semibold break-words">{t.subject || "(no subject)"}</h2>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {t.labels.filter((l) => l !== "unread").map((l) => (
                <StatusBadge key={l} status={l} />
              ))}
            </div>
          </div>
        </div>
        <ConfirmDelete
          title="Delete this thread?"
          description="Every message in the thread and its attachments are deleted permanently."
          onConfirm={async () => {
            await api(`/v0/inboxes/${enc(inbox)}/threads/${threadId}`, { method: "DELETE" });
            toast.success("Thread deleted");
            onDeleted();
          }}
          trigger={
            <Button variant="ghost" size="icon-sm" aria-label="Delete thread" className="text-muted-foreground hover:text-destructive">
              <Trash2Icon />
            </Button>
          }
        />
      </div>
      <div className="space-y-3">
        {t.messages?.map((m) => (
          <MessageCard key={m.message_id} m={m} inbox={inbox} />
        ))}
      </div>
      {lastInbound ? <ReplyBox inbox={inbox} message={lastInbound} onSent={() => mutate()} /> : null}
    </div>
  );
}

function DraftsTab({ inbox }: { inbox: string }) {
  const api = useApi();
  const { data, mutate } = useApiData<{ drafts: Draft[] }>(`/v0/inboxes/${enc(inbox)}/drafts?limit=50`);
  const [sending, setSending] = useState<string | null>(null);
  if (!data) return <Skeleton className="h-40 w-full" />;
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
        <div className="min-w-0">
          <Link href="/inboxes" className="text-xs text-muted-foreground hover:text-foreground">
            ← Inboxes
          </Link>
          <div className="mt-1 flex items-center gap-1">
            <h1 className="truncate font-mono text-lg font-semibold">{inbox}</h1>
            <CopyButton value={inbox} label="Copy address" />
          </div>
          <p className="text-sm text-muted-foreground">{info?.display_name ?? "No display name"}</p>
        </div>
        <ComposeDialog inbox={inbox} onDone={() => setRefresh((n) => n + 1)} />
      </div>
      <Tabs defaultValue="threads">
        <TabsList>
          <TabsTrigger value="threads">
            <MailOpenIcon /> Threads
          </TabsTrigger>
          <TabsTrigger value="drafts">
            <FileTextIcon /> Drafts
          </TabsTrigger>
        </TabsList>
        <TabsContent value="threads" className="mt-4 min-w-0">
          <div className="grid gap-6 lg:h-[calc(100vh-15rem)] lg:grid-cols-[320px_1fr]">
            <div className={cn("min-h-0 min-w-0 lg:block", selected ? "hidden" : "block")}>
              <ThreadList key={refresh} inbox={inbox} selected={selected} onSelect={select} />
            </div>
            <div className={cn("min-h-0 min-w-0 overflow-y-auto lg:block", selected ? "block" : "hidden")}>
              {selected ? (
                <ThreadView key={selected} inbox={inbox} threadId={selected} onBack={() => select(null)} onDeleted={() => (select(null), setRefresh((n) => n + 1))} />
              ) : (
                <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-border p-10 text-sm text-muted-foreground">Select a thread to read it.</div>
              )}
            </div>
          </div>
        </TabsContent>
        <TabsContent value="drafts" className="mt-4">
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
