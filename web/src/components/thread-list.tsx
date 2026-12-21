"use client";

/** Thread rows shared by the merged Mail view and a single inbox's page. */
import { MessageSquareReplyIcon, PaperclipIcon, RepeatIcon, SendIcon } from "lucide-react";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { threadState, type ThreadState } from "@/lib/conversation";
import type { Thread } from "@/lib/types";
import { displayName, shortTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

/** A stable colour per address so threads from the same inbox are recognisable in a merged list. */
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function InboxDot({ address }: { address: string }) {
  return <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: `hsl(${hue(address)} 65% 50%)` }} aria-hidden />;
}

const STATE_STYLES: Record<ThreadState["kind"], string> = {
  "new-reply": "border-success/40 bg-success/15 text-success",
  replied: "border-success/30 bg-success/10 text-success",
  received: "border-info/30 bg-info/10 text-info",
  answered: "border-brand/30 bg-brand/10 text-brand",
  awaiting: "border-border bg-muted text-muted-foreground",
};

export function StateChip({ state, className }: { state: ThreadState; className?: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-md border px-1.5 py-px text-[10.5px] font-medium", STATE_STYLES[state.kind], className)}>{state.label}</span>;
}

/** Sent / follow-ups / replies counters for a thread. */
export function ThreadCounters({ t }: { t: Thread }) {
  if (t.outbound_count === undefined) return t.message_count > 1 ? <span className="font-mono">{t.message_count}</span> : null;
  return (
    <>
      {(t.followup_count ?? 0) > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-warning" title={`${t.followup_count} follow-up${t.followup_count === 1 ? "" : "s"}`}>
          <RepeatIcon className="size-3" />
          <span className="font-mono">{t.followup_count}</span>
        </span>
      ) : null}
      <span className="inline-flex shrink-0 items-center gap-0.5" title={`${t.outbound_count} sent`}>
        <SendIcon className="size-3" />
        <span className="font-mono">{t.outbound_count}</span>
      </span>
      <span className={cn("inline-flex shrink-0 items-center gap-0.5", (t.inbound_count ?? 0) > 0 && "text-success")} title={`${t.inbound_count} repl${t.inbound_count === 1 ? "y" : "ies"}`}>
        <MessageSquareReplyIcon className="size-3" />
        <span className="font-mono">{t.inbound_count}</span>
      </span>
    </>
  );
}

function ThreadRow({ t, active, showInbox, group, onSelect }: { t: Thread; active: boolean; showInbox: boolean; group: string; onSelect: (t: Thread) => void }) {
  const unread = t.labels.includes("unread");
  const them = [...t.senders, ...t.recipients].filter((s) => !s.toLowerCase().includes(t.inbox_id));
  const who = displayName(them[0] ?? t.senders[0] ?? t.inbox_id);
  const state = threadState(t);
  return (
    <motion.li variants={staggerItem} layout="position">
      <button
        onClick={() => onSelect(t)}
        aria-current={active ? "true" : undefined}
        className="group relative w-full rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent/60"
      >
        {active ? <motion.span layoutId={`active-thread-${group}`} className="absolute inset-0 rounded-md bg-accent ring-1 ring-border" transition={{ type: "spring", stiffness: 500, damping: 40 }} /> : null}
        <span className="relative block">
          <span className="flex items-center justify-between gap-2">
            <span className={cn("flex min-w-0 items-center gap-1.5 text-sm", unread ? "font-semibold" : "text-foreground/90")}>
              {unread ? <span className="animate-ping-soft inline-block size-1.5 shrink-0 rounded-full bg-brand" aria-label="Unread" /> : null}
              <span className="truncate">{who}</span>
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground" title={timeAgo(t.timestamp)}>
              {shortTime(t.timestamp)}
            </span>
          </span>
          <span className={cn("block truncate text-[13px]", unread && "font-medium")}>{t.subject || "(no subject)"}</span>
          <span className="block truncate text-xs text-muted-foreground">{t.preview}</span>
          <span className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {state ? <StateChip state={state} /> : null}
            {showInbox ? (
              <>
                <InboxDot address={t.inbox_id} />
                <span className="min-w-0 flex-1 truncate font-mono">{t.inbox_id}</span>
              </>
            ) : (
              <span className="flex-1" />
            )}
            {t.has_attachments ? <PaperclipIcon className="size-3 shrink-0" /> : null}
            <ThreadCounters t={t} />
          </span>
        </span>
      </button>
    </motion.li>
  );
}

/**
 * Animated list of thread rows. Rows stagger in when `listKey` changes (a new filter), and the
 * selection highlight slides between rows.
 */
export function ThreadRows({
  threads,
  selected,
  onSelect,
  showInbox = true,
  listKey,
  group,
}: {
  threads: Thread[];
  selected: string | null;
  onSelect: (t: Thread) => void;
  showInbox?: boolean;
  listKey: string;
  group: string;
}) {
  return (
    <motion.ul key={listKey} className="space-y-0.5" variants={staggerParent} initial="hidden" animate="show">
      {threads.map((t) => (
        <ThreadRow key={t.thread_id} t={t} active={selected === t.thread_id} showInbox={showInbox} group={group} onSelect={onSelect} />
      ))}
    </motion.ul>
  );
}
