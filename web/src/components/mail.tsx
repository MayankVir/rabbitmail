"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftIcon, BoxesIcon, BracesIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, ClockIcon, CodeIcon, CornerDownRightIcon, EllipsisIcon, ForwardIcon, InboxIcon, Loader2Icon, MailIcon, MessageSquareReplyIcon, MoonIcon, PaperclipIcon, PenSquareIcon, RepeatIcon, ReplyAllIcon, ReplyIcon, SendIcon, ShieldAlertIcon, ShieldCheckIcon, SunIcon, TextIcon, Trash2Icon } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDelete, StatusBadge, toastError } from "@/components/common";
import { useApi, useApiData } from "@/components/session";
import type { Message, Pod, Thread } from "@/lib/types";
import { enc } from "@/lib/api";
import { dateTime, displayName, initials, parseAddress, shortTime, span } from "@/lib/format";
import { conversationSteps, replyLatency, threadState, type Step, type StepKind } from "@/lib/conversation";
import { AnimatePresence, EASE, motion } from "@/components/motion";
import { AttachmentList, MailFrame, attachmentPath, useInlineLinks } from "@/components/mail-body";
import { buildMailDocument, mailTheme, normalizeCid, referencedCids } from "@/lib/mail-html";
import { cn } from "@/lib/utils";

const SYSTEM_LABELS = new Set(["sent", "received"]);
const splitAddrs = (v: string) => v.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const textToHtml = (t: string) =>
  t
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`)
    .join("");

const STEP_STYLES: Record<StepKind, { chip: string; node: string; icon: typeof MailIcon }> = {
  first: { chip: "border-info/30 bg-info/10 text-info", node: "bg-info/15 text-info", icon: MailIcon },
  followup: { chip: "border-warning/30 bg-warning/10 text-warning", node: "bg-warning/15 text-warning", icon: RepeatIcon },
  reply: { chip: "border-success/30 bg-success/10 text-success", node: "bg-success/15 text-success", icon: MessageSquareReplyIcon },
  answer: { chip: "border-brand/30 bg-brand/10 text-brand", node: "bg-brand/15 text-brand", icon: CornerDownRightIcon },
  received: { chip: "border-border bg-muted text-muted-foreground", node: "bg-muted text-muted-foreground", icon: InboxIcon },
};

export function StepChip({ step, className }: { step: Step; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-md border px-1.5 py-px text-[10.5px] font-medium", STEP_STYLES[step.kind].chip, className)}>{step.label}</span>;
}

/** The timeline node for one message: its step's icon in the step's colour. */
function StepNode({ step, unread }: { step: Step; unread?: boolean }) {
  const Icon = STEP_STYLES[step.kind].icon;
  return (
    <span className={cn("absolute left-0 top-3 z-10 flex size-7 items-center justify-center rounded-full ring-4 ring-background", STEP_STYLES[step.kind].node, unread && "animate-ping-soft")}>
      <Icon className="size-3.5" />
    </span>
  );
}

/** Collapsed one-line view of a message; click to expand. */
function MessageRow({ m, step, onOpen }: { m: Message; step: Step; onOpen: () => void }) {
  const outbound = m.direction === "outbound";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5 text-left transition-colors duration-150 hover:border-foreground/15 hover:bg-accent/40"
    >
      <span className="w-32 shrink-0 truncate text-sm font-medium">{outbound ? "You" : displayName(m.from)}</span>
      <StepChip step={step} className="hidden shrink-0 sm:inline-flex" />
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{m.preview ?? ""}</span>
      {m.has_attachments ? <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      <time className="shrink-0 text-xs text-muted-foreground" dateTime={m.timestamp}>
        {shortTime(m.timestamp)}
      </time>
    </button>
  );
}

/** SPF, DKIM and DMARC as one sign: a check when all pass, a warning (with the details) when not. */
function SenderCheck({ results }: { results: Record<string, string> }) {
  const entries = Object.entries(results);
  if (!entries.length) return null;
  const ok = entries.every(([, v]) => v === "pass");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-flex shrink-0", ok ? "text-success" : "text-warning")} aria-label={ok ? "Sender verified" : "Sender not fully verified"} tabIndex={0}>
          {ok ? <ShieldCheckIcon className="size-3.5" /> : <ShieldAlertIcon className="size-3.5" />}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <p className="font-medium">{ok ? "Sender verified" : "Sender not fully verified"}</p>
        <p className="font-mono text-[11px] opacity-80">{entries.map(([k, v]) => `${k}=${v}`).join("  ")}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function MessageCard({ m, inbox, step, onCollapse }: { m: Message; inbox: string; step?: Step; onCollapse?: () => void }) {
  const api = useApi();
  const { resolvedTheme } = useTheme();
  const [showFull, setShowFull] = useState(false);
  // In dark mode mail follows the theme; the reader can ask for the sender's original colours.
  const [original, setOriginal] = useState(false);
  const dark = resolvedTheme === "dark";
  const hasHtml = !!m.html?.trim();
  // HTML first, like a mail client; plain text when there is none or the reader asks for it.
  const [mode, setMode] = useState<"html" | "text">(hasHtml ? "html" : "text");
  const asHtml = mode === "html" && hasHtml;
  const shown = showFull ? m.text ?? m.extracted_text : m.extracted_text ?? m.text;
  const html = showFull ? m.html : m.extracted_html?.trim() ? m.extracted_html : m.html;
  const hasQuote = asHtml
    ? !!m.html && !!m.extracted_html?.trim() && m.html.trim() !== m.extracted_html.trim()
    : !!m.text && !!m.extracted_text && m.text.trim() !== m.extracted_text.trim();
  const outbound = m.direction === "outbound";
  const lightPage = asHtml && dark && original;

  // Inline images the HTML points at with cid: URLs, matched to attachments by Content-ID.
  const attachments = useMemo(() => m.attachments ?? [], [m.attachments]);
  const cids = useMemo(() => (hasHtml ? referencedCids(m.html) : new Set<string>()), [hasHtml, m.html]);
  const cidAttachments = useMemo(() => attachments.filter((a) => a.content_id && cids.has(normalizeCid(a.content_id))), [attachments, cids]);
  // Images already shown in the body are not listed again under it.
  const listed = asHtml ? attachments.filter((a) => !(a.inline && cidAttachments.includes(a))) : attachments;
  // Only images that are part of the body load with the mail; listed attachments load when clicked.
  const linkIds = asHtml ? cidAttachments.map((a) => a.attachment_id).sort() : [];
  const { data: links, error: linksError } = useInlineLinks(inbox, m.message_id, linkIds);
  const cidReady = !asHtml || !cidAttachments.length || !!links || !!linksError;
  const doc = useMemo(() => {
    if (!asHtml || !html || !cidReady) return null;
    const urls: Record<string, string> = {};
    for (const a of cidAttachments) if (a.content_id && links?.[a.attachment_id]) urls[normalizeCid(a.content_id)] = links[a.attachment_id];
    return buildMailDocument(html, urls, dark && !original ? mailTheme(true) : { ...mailTheme(false), padding: dark ? 16 : 0 });
  }, [asHtml, html, cidReady, cidAttachments, links, dark, original]);

  async function download(attId: string) {
    try {
      const r = await api<{ download_url: string }>(attachmentPath(inbox, m.message_id, attId));
      window.open(r.download_url, "_blank", "noopener");
    } catch (err) {
      toastError(err);
    }
  }

  // One status, the most useful: opened beats delivered beats sent.
  const status = m.opened_at ? "opened" : m.delivery_status ?? (outbound ? m.status : null);
  const from = parseAddress(m.from);
  const who = (
    <div className="min-w-0 text-sm">
      <p className="flex min-w-0 items-center gap-2">
        <span className="truncate font-semibold">{outbound && step ? "You" : displayName(m.from)}</span>
        {!step && from.name ? <span className="hidden truncate text-xs text-muted-foreground sm:inline">{from.address}</span> : null}
        {step ? <StepChip step={step} /> : null}
      </p>
      <p className="truncate text-xs text-muted-foreground">
        to {m.to.map(displayName).join(", ")}
        {m.cc.length ? ` · cc ${m.cc.map(displayName).join(", ")}` : ""}
      </p>
    </div>
  );

  return (
    <article className={cn("rounded-xl border bg-card", step?.kind === "reply" ? "border-success/35" : "border-border")}>
      <header className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="flex min-w-0 items-start gap-3">
          {step ? null : (
            <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-xs font-semibold", outbound ? "bg-brand/15 text-brand" : "bg-muted text-muted-foreground")}>
              {initials(from.address)}
            </span>
          )}
          {/* Clicking the sender line folds the message, as in a mail client. */}
          {onCollapse ? (
            <button type="button" onClick={onCollapse} className="min-w-0 text-left outline-none focus-visible:underline" aria-label={`Collapse message from ${displayName(m.from)}`}>
              {who}
            </button>
          ) : (
            who
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!outbound && m.authentication_results ? <SenderCheck results={m.authentication_results} /> : null}
          {status ? <StatusBadge status={status} className="hidden sm:inline-flex" /> : null}
          <time className="text-xs whitespace-nowrap text-muted-foreground" dateTime={m.timestamp} title={dateTime(m.timestamp)}>
            {shortTime(m.timestamp)}
          </time>
          {hasHtml || onCollapse ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label="Message options" className="-mr-1 text-muted-foreground">
                  <EllipsisIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {hasHtml ? (
                  <DropdownMenuItem onSelect={() => setMode((v) => (v === "html" ? "text" : "html"))}>
                    {asHtml ? <TextIcon /> : <CodeIcon />} {asHtml ? "Show plain text" : "Show formatted"}
                  </DropdownMenuItem>
                ) : null}
                {asHtml && dark ? (
                  <DropdownMenuItem onSelect={() => setOriginal((v) => !v)}>
                    {original ? <MoonIcon /> : <SunIcon />} {original ? "Match dark mode" : "Original colours"}
                  </DropdownMenuItem>
                ) : null}
                {onCollapse ? (
                  <DropdownMenuItem onSelect={onCollapse}>
                    <ChevronsDownUpIcon /> Collapse
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>
      <div className={cn("px-4 pt-3", !listed.length && !hasQuote && "pb-4")}>
        {asHtml && doc ? (
          <MailFrame doc={doc} framed={lightPage} />
        ) : asHtml && !cidReady ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <pre className="max-w-prose whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">{shown || <span className="text-muted-foreground">(no text body)</span>}</pre>
        )}
      </div>
      {listed.length || hasQuote ? (
        <div className="px-4 pb-3.5">
          <AttachmentList inbox={inbox} messageId={m.message_id} attachments={listed} onDownload={download} />
          {hasQuote ? (
            <Button variant="ghost" size="xs" className="mt-2 -ml-2 text-muted-foreground" onClick={() => setShowFull((v) => !v)}>
              <EllipsisIcon /> {showFull ? "Hide quoted text" : "Show quoted text"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

/** Answer the latest reply, or, when nobody has replied yet, send a follow-up in the same thread. */
export function ReplyBox({ inbox, message, followUp = false, onSent }: { inbox: string; message: Message; followUp?: boolean; onSent: () => void }) {
  const api = useApi();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"reply" | "reply-all" | null>(null);
  const canon = (a: string) => a.toLowerCase().replace(/\+[^@]*@/, "@");
  const others = (message.direction === "inbound" ? [...message.to, ...message.cc] : message.cc).filter((a) => canon(a) !== inbox);

  async function send(kind: "reply" | "reply-all") {
    if (!text.trim()) return;
    setBusy(kind);
    try {
      await api(`/v0/inboxes/${enc(inbox)}/messages/${message.message_id}/${kind}`, {
        method: "POST",
        body: { text },
        headers: { "idempotency-key": crypto.randomUUID() },
      });
      toast.success(followUp ? "Follow-up sent" : "Reply sent");
      setText("");
      onSent();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="relative rounded-lg border border-border bg-card p-3 transition-shadow duration-200 focus-within:border-ring/60 focus-within:shadow-[0_0_0_3px_color-mix(in_oklch,var(--ring)_15%,transparent)]">
      <Label htmlFor="reply" className="sr-only">
        {followUp ? "Follow-up" : "Reply"}
      </Label>
      <Textarea
        id="reply"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={followUp ? `Follow up with ${message.to.map(displayName).join(", ")}` : `Reply to ${message.direction === "inbound" ? displayName(message.from) : message.to.join(", ")}`}
        className="min-h-24 resize-y border-0 bg-transparent p-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send("reply");
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="hidden text-xs text-muted-foreground sm:inline">⌘/Ctrl + Enter to send</span>
        <div className="flex gap-2">
          {others.length && !followUp ? (
            <Button variant="outline" size="sm" disabled={!text.trim() || !!busy} onClick={() => send("reply-all")}>
              {busy === "reply-all" ? <Loader2Icon className="animate-spin" /> : <ReplyAllIcon />}
              Reply all
            </Button>
          ) : null}
          <Button size="sm" disabled={!text.trim() || !!busy} onClick={() => send("reply")}>
            {busy === "reply" ? <Loader2Icon className="animate-spin" /> : followUp ? <ForwardIcon /> : <ReplyIcon />}
            {followUp ? "Send follow-up" : "Reply"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ComposeDialog({ inbox, onDone }: { inbox: string; onDone: () => void }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [trackOpens, setTrackOpens] = useState(false);
  const [asDraft, setAsDraft] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const attachments = await Promise.all(
        files.map(async (f) => ({
          filename: f.name,
          content_type: f.type || "application/octet-stream",
          content: btoa(new Uint8Array(await f.arrayBuffer()).reduce((s, b) => s + String.fromCharCode(b), "")),
        })),
      );
      const body = {
        to: splitAddrs(to),
        cc: splitAddrs(cc),
        subject,
        text,
        ...(trackOpens ? { html: textToHtml(text), track_opens: true } : {}),
        ...(attachments.length ? { attachments } : {}),
      };
      if (asDraft) {
        const draft = { to: body.to, cc: body.cc, subject, text, ...(attachments.length ? { attachments } : {}) };
        await api(`/v0/inboxes/${enc(inbox)}/drafts`, { method: "POST", body: draft });
        toast.success("Draft saved for review");
      } else {
        await api(`/v0/inboxes/${enc(inbox)}/messages/send`, { method: "POST", body, headers: { "idempotency-key": crypto.randomUUID() } });
        toast.success("Message sent");
      }
      setOpen(false);
      setTo("");
      setCc("");
      setSubject("");
      setText("");
      setFiles([]);
      onDone();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PenSquareIcon /> Compose
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New message</DialogTitle>
            <DialogDescription>
              From <span className="font-mono">{inbox}</span>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="to">To</Label>
            <Input id="to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com, other@example.com" required className="font-mono text-sm" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cc">Cc</Label>
            <Input id="cc" value={cc} onChange={(e) => setCc(e.target.value)} className="font-mono text-sm" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="subject">Subject</Label>
            <Input id="subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="body">Message</Label>
            <Textarea id="body" value={text} onChange={(e) => setText(e.target.value)} className="min-h-40" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="files" className="flex items-center gap-1.5">
              <PaperclipIcon className="size-3.5" /> Attachments
            </Label>
            <Input id="files" type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
            <p className="text-xs text-muted-foreground">Up to about 4 MB per request through the API gateway.</p>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={trackOpens} onCheckedChange={(v) => setTrackOpens(v === true)} disabled={asDraft} /> Track opens
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={asDraft} onCheckedChange={(v) => setAsDraft(v === true)} /> Save as draft for review
            </label>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : <SendIcon />}
              {asDraft ? "Save draft" : "Send"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Everything about a thread on one quiet line: how many emails each way, how it stands (the one
 * coloured item), pod, campaign and labels, with the raw metadata one click away.
 */
function ThreadFacts({ t, messages }: { t: Thread; messages: Message[] }) {
  const { data } = useApiData<{ pods: Pod[] }>(t.pod_id ? "/v0/pods?limit=100" : null);
  const [open, setOpen] = useState(false);
  const state = threadState(t);
  const latency = replyLatency(t, messages);
  const meta = t.metadata ?? {};
  const hasMeta = Object.keys(meta).length > 0;
  const pod = data?.pods.find((p) => p.pod_id === t.pod_id);
  const sent = t.outbound_count ?? messages.filter((m) => m.direction === "outbound").length;
  const followups = t.followup_count ?? 0;
  const replies = t.inbound_count ?? messages.filter((m) => m.direction === "inbound").length;
  const labels = t.labels.filter((l) => l !== "unread" && !SYSTEM_LABELS.has(l));
  // Counts only help once there is a back-and-forth; mail nobody answered from here is just "received".
  const counts =
    messages.length < 2
      ? []
      : [
          sent ? `${sent} sent` : null,
          followups ? `${followups} follow-up${followups === 1 ? "" : "s"}` : null,
          replies ? (sent ? `${replies} repl${replies === 1 ? "y" : "ies"}` : `${replies} received`) : null,
        ].filter(Boolean);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        {counts.length ? <span className="tabular-nums">{counts.join(" · ")}</span> : null}
        {latency ? (
          <span className="inline-flex items-center gap-1 font-medium text-success">
            <ClockIcon className="size-3.5" /> {latency}
          </span>
        ) : state?.kind === "awaiting" ? (
          <span className="inline-flex items-center gap-1 font-medium text-warning">
            <ClockIcon className="size-3.5" /> {state.label}
          </span>
        ) : null}
        {t.pod_id ? (
          <span className="inline-flex items-center gap-1">
            <BoxesIcon className="size-3.5" />
            {pod?.name ?? pod?.source_id ?? "Pod"}
          </span>
        ) : null}
        {t.campaign_id ? (
          <span>
            Campaign <span className="font-mono text-foreground">{t.campaign_id}</span>
          </span>
        ) : null}
        {labels.map((l) => (
          <StatusBadge key={l} status={l} />
        ))}
        {hasMeta ? (
          <button
            type="button"
            onClick={() => setOpen((x) => !x)}
            aria-expanded={open}
            className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            <BracesIcon className="size-3.5" />
            {open ? "Hide metadata" : "Metadata"}
          </button>
        ) : null}
      </div>
      {open ? <pre className="max-h-60 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs">{JSON.stringify(meta, null, 2)}</pre> : null}
    </div>
  );
}

/** "3 days later" between two messages that are far apart. */
function Gap({ from, to }: { from: string; to: string }) {
  const ms = Date.parse(to) - Date.parse(from);
  if (ms < 3 * 3600_000) return null;
  return (
    <li className="relative flex items-center gap-2 py-0.5 pl-10 text-[11px] text-muted-foreground" aria-hidden>
      <ClockIcon className="size-3" /> {span(ms)} later
    </li>
  );
}

/** One thread as a conversation timeline (first email → follow-ups → replies) with a reply box. */
export function ThreadView({ inbox, threadId, onBack, onDeleted }: { inbox: string; threadId: string; onBack: () => void; onDeleted: () => void }) {
  const api = useApi();
  const { data: t, mutate, error } = useApiData<Thread>(`/v0/inboxes/${enc(inbox)}/threads/${threadId}`, { refreshInterval: 10_000 });
  // Message ids the reader expanded or collapsed by hand; everything else follows the default.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = useState(false);

  // Opening a thread marks its unread messages read.
  useEffect(() => {
    const unread = t?.messages?.filter((m) => m.labels.includes("unread")) ?? [];
    if (!unread.length) return;
    Promise.all(unread.map((m) => api(`/v0/inboxes/${enc(inbox)}/messages/${m.message_id}`, { method: "PATCH", body: { remove_labels: ["unread"] } })))
      .then(() => mutate())
      .catch(() => undefined);
  }, [t, api, inbox, mutate]);

  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!t) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="ml-10 h-20" />
        ))}
      </div>
    );
  }
  const messages = t.messages ?? [];
  const steps = conversationSteps(messages);
  const lastInbound = [...messages].reverse().find((m) => m.direction === "inbound" && !m.labels.includes("spam"));
  const lastOutbound = [...messages].reverse().find((m) => m.direction === "outbound");
  const replyTarget = lastInbound ?? lastOutbound ?? messages.at(-1);
  // Newest message, unread ones and every reply open by default; follow-ups stay one line.
  const isOpen = (m: Message, i: number) => toggled[m.message_id] ?? (i === messages.length - 1 || m.labels.includes("unread") || steps[i].kind === "reply");
  // Long threads hide the middle behind one "N earlier messages" row.
  const hideMiddle = !showAll && messages.length > 5;
  const people = Array.from(new Set(messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).map((a) => parseAddress(a).address))).filter((a) => a !== inbox);
  const allOpen = messages.every((m, i) => isOpen(m, i));

  return (
    <motion.div initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.22, ease: EASE }} className="space-y-4">
      <header className="space-y-2 border-b border-border pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <Button variant="ghost" size="icon-sm" className="-ml-1 lg:hidden" onClick={onBack} aria-label="Back to threads">
              <ArrowLeftIcon />
            </Button>
            <div className="min-w-0 space-y-1">
              <h2 className="text-lg leading-snug font-semibold tracking-[-0.02em] break-words">{t.subject || "(no subject)"}</h2>
              <p className="truncate text-xs text-muted-foreground">
                <span className="text-foreground/80">{inbox}</span>
                {people.length ? (
                  <>
                    {" "}
                    with {people.slice(0, 3).join(", ")}
                    {people.length > 3 ? ` +${people.length - 3}` : ""}
                  </>
                ) : null}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {messages.length > 1 ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={allOpen ? "Collapse all" : "Expand all"}
                    onClick={() => {
                      setShowAll(true);
                      setToggled(Object.fromEntries(messages.map((m) => [m.message_id, !allOpen])));
                    }}
                  >
                    {allOpen ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{allOpen ? "Collapse all" : "Expand all"}</TooltipContent>
              </Tooltip>
            ) : null}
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
        </div>
        <ThreadFacts t={t} messages={messages} />
      </header>

      <ol className="relative space-y-2.5">
        <span className="absolute top-4 bottom-4 left-[13.5px] w-px bg-gradient-to-b from-border via-border to-transparent" aria-hidden />
        {messages.map((m, i) => {
          if (hideMiddle && i > 0 && i < messages.length - 2) {
            if (i !== 1) return null;
            return (
              <li key="more" className="relative pl-10">
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className="w-full rounded-lg border border-dashed border-border py-1.5 text-center text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {messages.length - 3} earlier message{messages.length - 3 === 1 ? "" : "s"}
                </button>
              </li>
            );
          }
          const open = isOpen(m, i);
          const prev = messages[i - 1];
          return [
            prev && !(hideMiddle && i === messages.length - 2) ? <Gap key={`gap-${m.message_id}`} from={prev.timestamp} to={m.timestamp} /> : null,
            <motion.li
              key={m.message_id}
              layout="position"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: EASE, delay: Math.min(i, 6) * 0.03 }}
              className="relative pl-10"
            >
              <StepNode step={steps[i]} unread={m.labels.includes("unread")} />
              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={open ? "card" : "row"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
                  {open ? (
                    <MessageCard
                      m={m}
                      inbox={inbox}
                      step={steps[i]}
                      onCollapse={messages.length > 1 ? () => setToggled((x) => ({ ...x, [m.message_id]: false })) : undefined}
                    />
                  ) : (
                    <MessageRow m={m} step={steps[i]} onOpen={() => setToggled((x) => ({ ...x, [m.message_id]: true }))} />
                  )}
                </motion.div>
              </AnimatePresence>
            </motion.li>,
          ];
        })}
      </ol>
      {replyTarget ? (
        <div className="pl-10">
          <ReplyBox inbox={inbox} message={replyTarget} followUp={!lastInbound && !!lastOutbound} onSent={() => mutate()} />
        </div>
      ) : null}
    </motion.div>
  );
}
