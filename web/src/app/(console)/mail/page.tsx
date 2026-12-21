"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { ArrowDownLeftIcon, ArrowUpRightIcon, ChevronDownIcon, InboxIcon, Loader2Icon, MailOpenIcon, PaperclipIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, PageHeader } from "@/components/common";
import { ComposeDialog, ThreadView } from "@/components/mail";
import { podParam, useAllInboxes, useApiData, usePodFilter, useSession } from "@/components/session";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { enc, request, sessionScope } from "@/lib/api";
import type { Organization, Thread } from "@/lib/types";
import { displayName, shortTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

// "Inbox" is threads with at least one received message, so bulk outbound with no answer stays out of the way.
const FILTERS = [
  { id: "inbox", label: "Inbox", query: "&labels=received" },
  { id: "unread", label: "Unread", query: "&labels=unread" },
  { id: "replied", label: "Replies", query: "&replied=true" },
  { id: "sent", label: "Sent", query: "&labels=sent" },
  { id: "no-reply", label: "Awaiting reply", query: "&labels=sent&replied=false" },
  { id: "all", label: "All", query: "" },
  { id: "spam", label: "Spam", query: "&labels=spam&include_spam=true" },
];
const ALL_DOMAINS = "__all__";

interface Page {
  threads: Thread[];
  next_page_token: string | null;
}

/** A stable colour per address so threads from the same inbox are recognisable in a merged list. */
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

function InboxDot({ address }: { address: string }) {
  return <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: `hsl(${hue(address)} 65% 50%)` }} aria-hidden />;
}

function InboxPicker({
  inboxes,
  picked,
  onChange,
}: {
  inboxes: { inbox_id: string; last: number }[];
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const shown = inboxes.filter((i) => !q || i.inbox_id.includes(q.toLowerCase()));
  const set = new Set(picked);
  const label = picked.length === 0 ? `All inboxes (${inboxes.length})` : picked.length === 1 ? picked[0] : `${picked.length} inboxes merged`;

  return (
    <div className="rounded-lg border border-border">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-accent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <InboxIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{label}</span>
        </span>
        <ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border p-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter inboxes" aria-label="Filter inboxes" className="h-8" />
          <div className="flex gap-1">
            <Button size="xs" variant="ghost" onClick={() => onChange([...new Set([...picked, ...shown.map((i) => i.inbox_id)])])}>
              Select shown
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onChange([])} disabled={!picked.length}>
              Show all
            </Button>
          </div>
          <ul className="max-h-64 space-y-0.5 overflow-y-auto">
            {shown.map((i) => (
              <li key={i.inbox_id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors duration-150 hover:bg-accent">
                  <Checkbox
                    checked={set.has(i.inbox_id)}
                    onCheckedChange={(v) => onChange(v === true ? [...picked, i.inbox_id] : picked.filter((p) => p !== i.inbox_id))}
                  />
                  <InboxDot address={i.inbox_id} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{i.inbox_id}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{i.last ? timeAgo(new Date(i.last).toISOString()) : "no mail"}</span>
                </label>
              </li>
            ))}
            {!shown.length ? <li className="px-2 py-3 text-center text-xs text-muted-foreground">No inboxes match.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function MergedMail() {
  const { session } = useSession();
  const router = useRouter();
  const search = useSearchParams();
  const { data: everyInbox, isLoading: loadingInboxes } = useAllInboxes();
  const [podId] = usePodFilter();
  const all = useMemo(() => (everyInbox && podId ? everyInbox.filter((i) => i.pod_id === podId) : everyInbox), [everyInbox, podId]);
  const [filter, setFilter] = useState("inbox");
  const { data: org } = useApiData<Organization>("/v0/organizations");

  const known = useMemo(() => new Set((all ?? []).map((i) => i.inbox_id)), [all]);
  const picked = useMemo(() => (search.get("inboxes") ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).filter((x) => !all || known.has(x)), [search, all, known]);
  const domain = search.get("domain") ?? "";
  const domains = useMemo(() => Array.from(new Set((all ?? []).map((i) => i.inbox_id.split("@")[1]))).sort(), [all]);
  const selectedThread = search.get("thread");
  const selectedInbox = search.get("in");

  const go = (next: { inboxes?: string[]; thread?: { id: string; inbox: string } | null; domain?: string }) => {
    const ids = next.inboxes ?? picked;
    const d = next.domain ?? domain;
    const t = next.thread === undefined ? (selectedThread && selectedInbox ? { id: selectedThread, inbox: selectedInbox } : null) : next.thread;
    const qs = [d ? `domain=${enc(d)}` : "", ids.length ? `inboxes=${ids.map(enc).join(",")}` : "", t ? `thread=${t.id}&in=${enc(t.inbox)}` : ""].filter(Boolean).join("&");
    router.replace(`/mail${qs ? `?${qs}` : ""}`, { scroll: false });
  };

  const f = FILTERS.find((x) => x.id === filter)!;
  const base = `/v0/threads?limit=50${picked.length ? `&inbox_ids=${picked.map(enc).join(",")}` : domain ? `&domain=${enc(domain)}` : ""}${podParam(podId)}${f.query}`;
  const { data, size, setSize, isLoading, isValidating, mutate } = useSWRInfinite<Page>(
    (i, prev) => (!session || !all || (prev && !prev.next_page_token) ? null : [session.baseUrl, sessionScope(session), `${base}${prev ? `&page_token=${enc(prev.next_page_token!)}` : ""}`]),
    ([, , p]: [string, string, string]) => request<Page>(session!, p),
    { refreshInterval: 15_000, revalidateOnFocus: false },
  );
  const threads = data?.flatMap((p) => p.threads) ?? [];
  const more = data?.at(-1)?.next_page_token;

  const pickerRows = useMemo(
    () =>
      (all ?? [])
        .filter((i) => !domain || i.inbox_id.endsWith(`@${domain}`))
        .map((i) => ({ inbox_id: i.inbox_id, last: Math.max(i.last_sent_at ? Date.parse(i.last_sent_at) : 0, i.last_received_at ? Date.parse(i.last_received_at) : 0) }))
        .sort((a, b) => b.last - a.last),
    [all, domain],
  );

  const single = picked.length === 1 ? picked[0] : null;

  if (all && !all.length)
    return <EmptyState icon={<MailOpenIcon />} title="No inboxes yet" description="Create an inbox first, then its mail shows up here." action={<Button asChild size="sm"><Link href="/inboxes">Go to inboxes</Link></Button>} />;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Mail"
        description={
          org
            ? `${org.name}${org.contact_email ? ` · main email ${org.contact_email}` : ""} · ${all?.length ?? "…"} inboxes on ${domains.length} domain${domains.length === 1 ? "" : "s"}`
            : "Threads from every inbox, newest first."
        }
        actions={
          <>
            {single ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/inboxes/${enc(single)}`}>Open inbox page</Link>
              </Button>
            ) : null}
            {single ? <ComposeDialog inbox={single} onDone={() => mutate()} /> : null}
          </>
        }
      />
      <div className="grid gap-6 lg:h-[calc(100vh-14rem)] lg:grid-cols-[360px_1fr]">
        <div className={cn("flex min-h-0 min-w-0 flex-col gap-2 lg:flex", selectedThread ? "hidden" : "flex")}>
          {domains.length > 1 ? (
            <Select value={domain || ALL_DOMAINS} onValueChange={(v) => go({ domain: v === ALL_DOMAINS ? "" : v, inboxes: [], thread: null })}>
              <SelectTrigger className="w-full" aria-label="Domain">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-80">
                <SelectItem value={ALL_DOMAINS}>All domains ({domains.length})</SelectItem>
                {domains.map((d) => (
                  <SelectItem key={d} value={d} className="font-mono text-xs">
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          {loadingInboxes ? <Skeleton className="h-10 w-full" /> : <InboxPicker inboxes={pickerRows} picked={picked} onChange={(ids) => go({ inboxes: ids, thread: null })} />}
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter threads">
            {FILTERS.map((x) => (
              <button
                key={x.id}
                role="tab"
                aria-selected={filter === x.id}
                onClick={() => setFilter(x.id)}
                className={cn("rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground", filter === x.id && "bg-accent text-foreground")}
              >
                {x.label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {isLoading || loadingInboxes ? (
              <div className="space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-16 w-full" />
                ))}
              </div>
            ) : !threads.length ? (
              <p className="px-2 py-10 text-center text-sm text-muted-foreground">No threads here.</p>
            ) : (
              <ul className="space-y-0.5">
                {threads.map((t) => {
                  const unread = t.labels.includes("unread");
                  const active = selectedThread === t.thread_id;
                  const sent = t.last_direction === "outbound";
                  const them = [...t.senders, ...t.recipients].filter((s) => !s.toLowerCase().includes(t.inbox_id));
                  const who = displayName(them[0] ?? t.senders[0] ?? t.inbox_id);
                  return (
                    <li key={t.thread_id}>
                      <button
                        onClick={() => go({ thread: { id: t.thread_id, inbox: t.inbox_id } })}
                        aria-current={active ? "true" : undefined}
                        className={cn("w-full rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent", active && "bg-accent")}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className={cn("truncate text-sm", unread ? "font-semibold" : "text-foreground/90")}>
                            {unread ? <span className="mr-1.5 inline-block size-1.5 rounded-full bg-brand align-middle" aria-label="Unread" /> : null}
                            {who}
                          </p>
                          <span className="shrink-0 text-[11px] text-muted-foreground" title={timeAgo(t.timestamp)}>
                            {shortTime(t.timestamp)}
                          </span>
                        </div>
                        <p className={cn("truncate text-[13px]", unread && "font-medium")}>{t.subject || "(no subject)"}</p>
                        <p className="truncate text-xs text-muted-foreground">{t.preview}</p>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <InboxDot address={t.inbox_id} />
                          <span className="min-w-0 flex-1 truncate font-mono">{t.inbox_id}</span>
                          {sent ? <ArrowUpRightIcon className="size-3 shrink-0 text-brand" aria-label="Last message sent" /> : t.last_direction ? <ArrowDownLeftIcon className="size-3 shrink-0" aria-label="Last message received" /> : null}
                          {t.has_attachments ? <PaperclipIcon className="size-3 shrink-0" /> : null}
                          {t.message_count > 1 ? <span className="font-mono">{t.message_count}</span> : null}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {more ? (
              <div className="py-3 text-center">
                <Button size="sm" variant="outline" disabled={isValidating} onClick={() => setSize(size + 1)}>
                  {isValidating ? <Loader2Icon className="animate-spin" /> : null}
                  Load more
                </Button>
              </div>
            ) : null}
          </div>
        </div>
        <div className={cn("min-h-0 min-w-0 overflow-y-auto lg:block", selectedThread ? "block" : "hidden")}>
          {selectedThread && selectedInbox ? (
            <ThreadView
              key={selectedThread}
              inbox={selectedInbox}
              threadId={selectedThread}
              onBack={() => go({ thread: null })}
              onDeleted={() => (go({ thread: null }), mutate())}
            />
          ) : (
            <div className="flex h-full min-h-48 items-center justify-center rounded-lg border border-dashed border-border p-10 text-sm text-muted-foreground">Select a thread to read it.</div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function MailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <MergedMail />
    </Suspense>
  );
}
