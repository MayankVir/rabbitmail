"use client";

import { useState } from "react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { ApiError } from "@/lib/api";
import { motion } from "@/components/motion";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-bold tracking-[-0.03em]">{title}</h1>
        {description ? <p className="max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function CopyButton({ value, label = "Copy", className }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className={cn("text-muted-foreground hover:text-foreground", className)}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setDone(true);
              setTimeout(() => setDone(false), 1500);
            } catch {
              toast.error("Copy failed. Select the text and copy it manually.");
            }
          }}
        >
          {done ? <CheckIcon className="text-brand" /> : <CopyIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{done ? "Copied" : label}</TooltipContent>
    </Tooltip>
  );
}

const STATUS_STYLES: Record<string, string> = {
  verified: "border-success/30 bg-success/10 text-success",
  delivered: "border-success/30 bg-success/10 text-success",
  sent: "border-info/30 bg-info/10 text-info",
  enabled: "border-success/30 bg-success/10 text-success",
  received: "border-info/30 bg-info/10 text-info",
  opened: "border-success/30 bg-success/10 text-success",
  pending: "border-warning/30 bg-warning/10 text-warning",
  verifying: "border-warning/30 bg-warning/10 text-warning",
  scheduled: "border-warning/30 bg-warning/10 text-warning",
  delayed: "border-warning/30 bg-warning/10 text-warning",
  unread: "border-brand/30 bg-brand/10 text-brand",
  suspended: "border-destructive/30 bg-destructive/10 text-destructive",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
  bounced: "border-destructive/30 bg-destructive/10 text-destructive",
  complained: "border-destructive/30 bg-destructive/10 text-destructive",
  rejected: "border-destructive/30 bg-destructive/10 text-destructive",
  disabled: "border-destructive/30 bg-destructive/10 text-destructive",
  spam: "border-destructive/30 bg-destructive/10 text-destructive",
  unauthenticated: "border-warning/30 bg-warning/10 text-warning",
  running: "border-info/30 bg-info/10 text-info",
  copying: "border-info/30 bg-info/10 text-info",
  drafts: "border-info/30 bg-info/10 text-info",
  paused: "border-warning/30 bg-warning/10 text-warning",
  completed: "border-success/30 bg-success/10 text-success",
  done: "border-success/30 bg-success/10 text-success",
  cancelled: "text-muted-foreground",
  "awaiting dns": "border-warning/30 bg-warning/10 text-warning",
  queued: "text-muted-foreground",
  ready: "border-brand/30 bg-brand/10 text-brand",
  discarding: "border-warning/30 bg-warning/10 text-warning",
  discarded: "text-muted-foreground",
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <Badge variant="outline" className={cn("font-mono text-[11px] font-medium lowercase", STATUS_STYLES[status] ?? "text-muted-foreground", className)}>
      {status}
    </Badge>
  );
}

export function EmptyState({ icon, title, description, action }: { icon: React.ReactNode; title: string; description: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border px-6 py-14 text-center">
      <div className="animate-float flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-5">{icon}</div>
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function ConfirmDelete({
  title,
  description,
  onConfirm,
  trigger,
  confirmLabel = "Delete",
  destructive = true,
}: {
  title: string;
  description: string;
  onConfirm: () => Promise<void>;
  trigger: React.ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className={destructive ? "bg-destructive text-white hover:bg-destructive/90" : undefined}
            disabled={busy}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
                setOpen(false);
              } catch (err) {
                toastError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2Icon className="animate-spin" /> : null}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function toastError(err: unknown) {
  if (err instanceof ApiError) toast.error(err.message, { description: err.fix });
  else toast.error(err instanceof Error ? err.message : String(err));
}

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[12.5px]", className)}>{children}</span>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof Error ? error.message : String(error);
  return <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{msg}</p>;
}

export const PAGE_SIZES = [10, 25, 50, 100];

/**
 * Previous / next controls with a page-size picker. Pass `total` when every row is known
 * (client-side paging); omit it for cursor paging, where only "is there a next page" is known.
 */
export function Pager({
  page,
  pageSize,
  shown,
  total,
  hasNext,
  loading,
  onPage,
  onPageSize,
}: {
  /** Zero-based. */
  page: number;
  pageSize: number;
  /** Rows on this page. */
  shown: number;
  total?: number;
  hasNext: boolean;
  loading?: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const from = shown ? page * pageSize + 1 : 0;
  const to = page * pageSize + shown;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p className="text-muted-foreground" aria-live="polite">
        {total !== undefined ? `${from}–${to} of ${total}` : `Page ${page + 1}${shown ? ` · ${from}–${to}` : ""}`}
      </p>
      <div className="flex items-center gap-2">
        <span className="hidden text-xs text-muted-foreground sm:inline">Rows per page</span>
        <Select value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v))}>
          <SelectTrigger size="sm" className="w-[72px]" aria-label="Rows per page">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="icon-sm" disabled={page === 0 || loading} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeftIcon />
        </Button>
        <Button variant="outline" size="icon-sm" disabled={!hasNext || loading} onClick={() => onPage(page + 1)} aria-label="Next page">
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  );
}

/**
 * A segmented control: options sit in one track and the selected one is raised, with the highlight
 * sliding between them. It never wraps; on a narrow screen it scrolls sideways. Keep it to a few
 * options (put the rest in a menu). `id` must be unique on the page (it names the layout animation).
 */
export function SegmentedTabs<T extends string>({
  id,
  options,
  value,
  onChange,
  label,
  className,
}: {
  id: string;
  options: { id: T; label: React.ReactNode; count?: number | string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn("inline-flex h-8 max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5 [scrollbar-width:none] dark:bg-background/70 dark:ring-1 dark:ring-border", className)}
    >
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(o.id)}
            className={cn(
              "relative h-7 shrink-0 rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60",
              active && "text-foreground",
            )}
          >
            {active ? (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 rounded-md bg-card shadow-[0_1px_2px_0_rgb(0_0_0/0.08)] ring-1 ring-border dark:bg-accent"
                transition={{ type: "spring", stiffness: 500, damping: 38 }}
              />
            ) : null}
            <span className="relative flex items-center gap-1.5">
              {o.label}
              {o.count !== undefined ? <span className="font-mono text-[10px] text-muted-foreground tabular-nums">{o.count}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
