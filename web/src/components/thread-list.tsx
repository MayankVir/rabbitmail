"use client";

/** Thread rows shared by the merged Mail view and a single inbox's page. */
import { CheckIcon, ChevronDownIcon, PaperclipIcon } from "lucide-react";
import { motion, staggerItem, staggerParent } from "@/components/motion";
import { SegmentedTabs } from "@/components/common";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { threadState, type ThreadState } from "@/lib/conversation";
import type { Thread } from "@/lib/types";
import { displayName, shortTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";

/** A stable colour per address so threads from the same inbox are recognisable in a merged list. */
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function InboxDot({ address, className }: { address: string; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", className)} style={{ backgroundColor: `hsl(${hue(address)} 65% 50%)` }} aria-hidden />;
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

/** Only the states worth a glance in a list: someone answered, or we are still waiting. */
function rowState(t: Thread): ThreadState | null {
  const s = threadState(t);
  if (!s) return null;
  if (s.kind === "new-reply" || s.kind === "replied") return s;
  if (s.kind === "awaiting") return { kind: "awaiting", label: "Awaiting reply" };
  return null;
}

function ThreadRow({ t, active, showInbox, group, onSelect }: { t: Thread; active: boolean; showInbox: boolean; group: string; onSelect: (t: Thread) => void }) {
  const unread = t.labels.includes("unread");
  const them = [...t.senders, ...t.recipients].filter((s) => !s.toLowerCase().includes(t.inbox_id));
  const who = displayName(them[0] ?? t.senders[0] ?? t.inbox_id);
  const state = rowState(t);
  return (
    <motion.li variants={staggerItem} layout="position">
      <button
        onClick={() => onSelect(t)}
        aria-current={active ? "true" : undefined}
        className="group relative block w-full px-3 py-2.5 text-left outline-none transition-colors duration-150 hover:bg-accent/50 focus-visible:bg-accent/60"
      >
        {active ? (
          <motion.span layoutId={`active-thread-${group}`} className="absolute inset-0 bg-accent" transition={{ type: "spring", stiffness: 500, damping: 40 }}>
            <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand" />
          </motion.span>
        ) : null}
        <span className="relative grid min-w-0 grid-cols-1 gap-0.5">
          {/* Who and when */}
          <span className="flex items-center gap-2">
            <span className={cn("size-1.5 shrink-0 rounded-full", unread ? "bg-brand" : "bg-transparent")} aria-label={unread ? "Unread" : undefined} />
            <span className={cn("min-w-0 flex-1 truncate text-sm", unread ? "font-semibold" : "font-medium text-foreground/85")}>{who}</span>
            {t.message_count > 1 ? <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{t.message_count}</span> : null}
            <time className={cn("shrink-0 text-xs tabular-nums", unread ? "font-medium text-foreground" : "text-muted-foreground")} dateTime={t.timestamp} title={timeAgo(t.timestamp)}>
              {shortTime(t.timestamp)}
            </time>
          </span>
          {/* What */}
          <span className="flex items-center gap-2 pl-3.5">
            <span className={cn("min-w-0 flex-1 truncate text-[13px]", unread ? "font-medium" : "text-foreground/85")}>{t.subject || "(no subject)"}</span>
            {t.has_attachments ? <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" /> : null}
          </span>
          {/* Preview, then where it is and how it stands */}
          <span className="flex items-center gap-2 pl-3.5">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t.preview}</span>
            {state ? <StateChip state={state} /> : null}
            {showInbox ? <InboxDot address={t.inbox_id} className="size-2" /> : null}
          </span>
          {showInbox ? <span className="sr-only">in {t.inbox_id}</span> : null}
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
    <motion.ul key={listKey} className="divide-y divide-border/70" variants={staggerParent} initial="hidden" animate="show">
      {threads.map((t) => (
        <ThreadRow key={t.thread_id} t={t} active={selected === t.thread_id} showInbox={showInbox} group={group} onSelect={onSelect} />
      ))}
    </motion.ul>
  );
}

export interface ThreadFilterOption<T extends string> {
  id: T;
  label: string;
  hint?: string;
}

/**
 * The thread filter: the few views people use most as tabs, the rest one click away in "More".
 * Picking from "More" shows that view's name on the button, so the current view is always visible.
 */
export function ThreadFilter<T extends string>({
  id,
  primary,
  more,
  value,
  onChange,
}: {
  id: string;
  primary: ThreadFilterOption<T>[];
  more: ThreadFilterOption<T>[];
  value: T;
  onChange: (v: T) => void;
}) {
  const inMore = more.find((o) => o.id === value);
  return (
    <div className="flex items-center gap-1.5">
      <SegmentedTabs id={id} label="Filter threads" options={primary.map((o) => ({ id: o.id, label: o.label }))} value={(inMore ? "" : value) as T} onChange={onChange} />
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent",
            inMore ? "bg-brand/10 text-brand hover:bg-brand/15" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {inMore?.label ?? "More"}
          <ChevronDownIcon className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {more.map((o) => (
            <DropdownMenuItem key={o.id} onSelect={() => onChange(o.id)} className="items-start gap-2 py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block">{o.label}</span>
                {o.hint ? <span className="block text-xs text-muted-foreground">{o.hint}</span> : null}
              </span>
              {o.id === value ? <CheckIcon className="mt-0.5 size-4 text-brand" /> : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
