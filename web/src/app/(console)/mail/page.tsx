"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronDownIcon, InboxIcon, Loader2Icon, MailOpenIcon, MousePointerClickIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { ListSkeleton } from "@/components/loading";
import { EmptyState, PageHeader } from "@/components/common";
import { FilterSelect, SearchField, filterTrigger } from "@/components/filters";
import { InboxDot, ThreadFilter, ThreadRows } from "@/components/thread-list";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ComposeDialog, ThreadView } from "@/components/mail";
import { podParam, useAllInboxes, usePodFilter, usePollInterval, useSession } from "@/components/session";
import { enc, request, sessionScope } from "@/lib/api";
import type { Thread } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

// "Inbox" is threads with at least one received message, so bulk outbound with no answer stays out of the way.
// The first three are tabs; the rest sit in "More" (fewer choices on screen, none out of reach).
const FILTERS = [
  { id: "inbox", label: "Inbox", query: "&labels=received", hint: "Threads with mail from someone else" },
  { id: "unread", label: "Unread", query: "&labels=unread" },
  { id: "replied", label: "Replies", query: "&replied=true" },
  { id: "no-reply", label: "Awaiting reply", query: "&labels=sent&replied=false", hint: "You wrote, nobody answered yet" },
  { id: "followups", label: "Follow-ups", query: "&followups=true", hint: "Threads where you followed up" },
  { id: "sent", label: "Sent", query: "&labels=sent", hint: "Everything you sent" },
  { id: "all", label: "All mail", query: "" },
  { id: "spam", label: "Spam", query: "&labels=spam&include_spam=true" },
] as const;
const PRIMARY = 3;
type FilterId = (typeof FILTERS)[number]["id"];

const ALL_DOMAINS = "__all__";

interface Page {
  threads: Thread[];
  next_page_token: string | null;
}

/** Which inboxes to read: all of them, one, or several merged. A popover, so the list never pushes the mail down. */
function InboxPicker({
  inboxes,
  picked,
  onChange,
}: {
  inboxes: { inbox_id: string; last: number }[];
  picked: string[];
  onChange: (next: string[]) => void;
}) {
  const [q, setQ] = useState("");
  const shown = inboxes.filter((i) => !q || i.inbox_id.includes(q.toLowerCase()));
  const set = new Set(picked);
  const value = picked.length === 0 ? `All (${inboxes.length})` : picked.length === 1 ? picked[0] : `${picked.length} merged`;

  return (
    <div className="relative min-w-0 flex-1">
      <Popover onOpenChange={(o) => !o && setQ("")}>
        <PopoverTrigger className={filterTrigger(picked.length > 0, cn("w-full", picked.length > 0 && "pr-8"))} aria-label={`Inboxes: ${value}`}>
          {picked.length === 1 ? <InboxDot address={picked[0]} /> : <InboxIcon className="text-muted-foreground" />}
          <span className="text-muted-foreground">Inboxes</span>
          <span className={cn("min-w-0 flex-1 truncate text-left font-medium", picked.length === 1 && "font-mono text-[12.5px]")}>{value}</span>
          {picked.length ? null : <ChevronDownIcon className="text-muted-foreground" />}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-0">
          <div className="space-y-2 border-b border-border p-2">
            <SearchField value={q} onChange={setQ} placeholder="Find an inbox" className="sm:w-full" />
            <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span>{picked.length ? `${picked.length} selected` : "Showing all inboxes"}</span>
              <span className="flex gap-1">
                <Button size="xs" variant="ghost" onClick={() => onChange([...new Set([...picked, ...shown.map((i) => i.inbox_id)])])} disabled={!shown.length}>
                  Select {q ? "matches" : "all"}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => onChange([])} disabled={!picked.length}>
                  Clear
                </Button>
              </span>
            </div>
          </div>
          <ul className="max-h-72 overflow-y-auto p-1">
            {shown.map((i) => (
              <li key={i.inbox_id}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors duration-150 hover:bg-accent">
                  <Checkbox
                    checked={set.has(i.inbox_id)}
                    onCheckedChange={(v) => onChange(v === true ? [...picked, i.inbox_id] : picked.filter((p) => p !== i.inbox_id))}
                  />
                  <InboxDot address={i.inbox_id} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{i.inbox_id}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{i.last ? timeAgo(new Date(i.last).toISOString()) : "no mail"}</span>
                </label>
              </li>
            ))}
            {!shown.length ? <li className="px-2 py-6 text-center text-xs text-muted-foreground">No inboxes match.</li> : null}
          </ul>
        </PopoverContent>
      </Popover>
      {picked.length ? (
        <button
          type="button"
          onClick={() => onChange([])}
          aria-label="Show all inboxes"
          className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-brand/15 hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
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
  const [filter, setFilter] = useState<FilterId>("inbox");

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
  const poll = usePollInterval<unknown>(15_000);
  const pages = useInfiniteQuery({
    queryKey: [session?.baseUrl ?? "", session ? sessionScope(session) : "", base, "pages"],
    queryFn: ({ pageParam, signal }) => request<Page>(session!, `${base}${pageParam ? `&page_token=${enc(pageParam)}` : ""}`, { signal }),
    initialPageParam: "",
    getNextPageParam: (last: Page) => last.next_page_token ?? undefined,
    enabled: !!session && !!all,
    refetchInterval: poll === false ? false : 15_000,
  });
  const { isLoading } = pages;
  const mutate = () => pages.refetch();
  const threads = pages.data?.pages.flatMap((p) => p.threads) ?? [];
  const more = pages.hasNextPage;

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

  const empty = filter === "followups" ? "No threads with follow-ups." : filter === "replied" ? "No replies yet." : filter === "unread" ? "You're all caught up." : "No threads here.";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Mail"
        description={all ? `Conversations from ${all.length} inbox${all.length === 1 ? "" : "es"}${domains.length > 1 ? ` on ${domains.length} domains` : ""}, newest first.` : "Conversations from every inbox, newest first."}
        actions={
          single ? (
            <>
              <Button asChild size="sm" variant="outline">
                <Link href={`/inboxes/${enc(single)}`}>Inbox details</Link>
              </Button>
              <ComposeDialog inbox={single} onDone={() => mutate()} />
            </>
          ) : null
        }
      />
      {/* Two panes like any mail client: the list on the left, the open conversation on the right. */}
      <div className="grid gap-5 lg:h-[calc(100dvh-10rem)] lg:min-h-[32rem] lg:grid-cols-[minmax(320px,380px)_1fr]">
        <section aria-label="Threads" className={cn("min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:flex", selectedThread ? "hidden" : "flex")}>
          <div className="space-y-2 border-b border-border p-3">
            <div className="flex items-center gap-2">
              {loadingInboxes ? <Skeleton className="h-8 flex-1" /> : <InboxPicker inboxes={pickerRows} picked={picked} onChange={(ids) => go({ inboxes: ids, thread: null })} />}
              {domains.length > 1 ? (
                <FilterSelect
                  label="Domain"
                  value={domain || ALL_DOMAINS}
                  defaultValue={ALL_DOMAINS}
                  align="end"
                  mono
                  className="max-w-[45%]"
                  options={[{ value: ALL_DOMAINS, label: "All" }, ...domains.map((d) => ({ value: d, label: d }))]}
                  onChange={(v) => go({ domain: v === ALL_DOMAINS ? "" : v, inboxes: [], thread: null })}
                />
              ) : null}
            </div>
            <ThreadFilter
              id="mail-filter"
              primary={FILTERS.slice(0, PRIMARY).map((x) => ({ id: x.id, label: x.label }))}
              more={FILTERS.slice(PRIMARY).map((x) => ({ id: x.id, label: x.label, hint: "hint" in x ? x.hint : undefined }))}
              value={filter}
              onChange={setFilter}
            />
          </div>
          <div className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
            {isLoading || loadingInboxes ? (
              <ListSkeleton rows={7} icon={false} className="p-3" />
            ) : !threads.length ? (
              <p className="flex flex-col items-center gap-2 px-4 py-16 text-center text-sm text-muted-foreground">
                <MailOpenIcon className="animate-float size-5" />
                {empty}
              </p>
            ) : (
              <ThreadRows
                threads={threads}
                selected={selectedThread}
                onSelect={(t) => go({ thread: { id: t.thread_id, inbox: t.inbox_id } })}
                showInbox={picked.length !== 1 && pickerRows.length > 1}
                listKey={`${filter}|${base}`}
                group="mail"
              />
            )}
            {more ? (
              <div className="border-t border-border/70 py-3 text-center">
                <Button size="sm" variant="ghost" disabled={pages.isFetchingNextPage} onClick={() => pages.fetchNextPage()}>
                  {pages.isFetchingNextPage ? <Loader2Icon className="animate-spin" /> : null}
                  Load older threads
                </Button>
              </div>
            ) : null}
          </div>
        </section>
        <section aria-label="Conversation" className={cn("relative min-h-0 min-w-0 overflow-y-auto lg:block", selectedThread ? "block" : "hidden")}>
          {selectedThread && selectedInbox ? (
            <ThreadView
              key={selectedThread}
              inbox={selectedInbox}
              threadId={selectedThread}
              onBack={() => go({ thread: null })}
              onDeleted={() => (go({ thread: null }), mutate())}
            />
          ) : (
            <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border p-10 text-sm text-muted-foreground">
              <MousePointerClickIcon className="animate-float size-5" />
              Pick a conversation to read it here.
            </div>
          )}
        </section>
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
