"use client";

import { useState } from "react";
import { CodeIcon, FileIcon, Loader2Icon, PaperclipIcon, PenSquareIcon, ReplyAllIcon, ReplyIcon, SendIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { StatusBadge, toastError } from "@/components/common";
import { useApi } from "@/components/session";
import type { Message } from "@/lib/types";
import { enc } from "@/lib/api";
import { bytes, dateTime, initials } from "@/lib/format";
import { cn } from "@/lib/utils";

const SYSTEM_LABELS = new Set(["sent", "received"]);
const splitAddrs = (v: string) => v.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const textToHtml = (t: string) =>
  t
    .split(/\n{2,}/)
    .map((p) => `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`)
    .join("");

/** HTML mail rendered in a sandboxed iframe with no scripts, forms or same-origin access. */
function HtmlBody({ html }: { html: string }) {
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{font:14px/1.55 system-ui,sans-serif;margin:0;padding:12px;color:#0f172a;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;
  return <iframe title="Message HTML" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={doc} className="h-96 w-full rounded-md border border-border bg-white" />;
}

export function MessageCard({ m, inbox }: { m: Message; inbox: string }) {
  const api = useApi();
  const [showFull, setShowFull] = useState(false);
  const [showHtml, setShowHtml] = useState(false);
  const shown = showFull ? m.text ?? m.extracted_text : m.extracted_text ?? m.text;
  const hasQuote = !!m.text && !!m.extracted_text && m.text.trim() !== m.extracted_text.trim();
  const outbound = m.direction === "outbound";

  async function download(attId: string) {
    try {
      const r = await api<{ download_url: string }>(`/v0/inboxes/${enc(inbox)}/messages/${m.message_id}/attachments/${attId}`);
      window.open(r.download_url, "_blank", "noopener");
    } catch (err) {
      toastError(err);
    }
  }

  return (
    <article className={cn("rounded-lg border border-border bg-card p-4", outbound && "border-l-2 border-l-brand")}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full font-mono text-xs font-semibold", outbound ? "bg-brand/15 text-brand" : "bg-muted text-muted-foreground")}>
            {initials(m.from)}
          </span>
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{m.from}</p>
            <p className="truncate text-xs text-muted-foreground">
              to {m.to.join(", ")}
              {m.cc.length ? ` · cc ${m.cc.join(", ")}` : ""}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {m.delivery_status ? <StatusBadge status={m.delivery_status} /> : outbound ? <StatusBadge status={m.status} /> : null}
          {m.opened_at ? <StatusBadge status="opened" /> : null}
          {m.labels.filter((l) => !SYSTEM_LABELS.has(l) && l !== "opened" && l !== "bounced").map((l) => (
            <StatusBadge key={l} status={l} />
          ))}
          <time className="text-xs text-muted-foreground" dateTime={m.timestamp}>
            {dateTime(m.timestamp)}
          </time>
        </div>
      </header>
      <div className="mt-3">
        {showHtml && m.html ? (
          <HtmlBody html={m.html} />
        ) : (
          <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">{shown || <span className="text-muted-foreground">(no text body)</span>}</pre>
        )}
      </div>
      {m.attachments?.length ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {m.attachments.map((a) => (
            <li key={a.attachment_id}>
              <button
                type="button"
                onClick={() => download(a.attachment_id)}
                className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs transition-colors duration-150 hover:bg-accent"
              >
                <FileIcon className="size-3.5 text-muted-foreground" />
                <span className="max-w-48 truncate">{a.filename ?? "attachment"}</span>
                <span className="text-muted-foreground">{bytes(a.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {hasQuote || m.html ? (
        <div className="mt-3 flex gap-2">
          {hasQuote && !showHtml ? (
            <Button variant="ghost" size="xs" onClick={() => setShowFull((v) => !v)}>
              {showFull ? "Hide quoted text" : "Show quoted text"}
            </Button>
          ) : null}
          {m.html ? (
            <Button variant="ghost" size="xs" onClick={() => setShowHtml((v) => !v)}>
              <CodeIcon /> {showHtml ? "Plain text" : "View HTML"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {!outbound && m.authentication_results && Object.keys(m.authentication_results).length ? (
        <p className="mt-3 font-mono text-[11px] text-muted-foreground">
          {Object.entries(m.authentication_results)
            .map(([k, v]) => `${k}=${v}`)
            .join("  ")}
        </p>
      ) : null}
    </article>
  );
}

export function ReplyBox({ inbox, message, onSent }: { inbox: string; message: Message; onSent: () => void }) {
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
      toast.success("Reply sent");
      setText("");
      onSent();
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <Label htmlFor="reply" className="sr-only">
        Reply
      </Label>
      <Textarea
        id="reply"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={`Reply to ${message.direction === "inbound" ? message.from : message.to.join(", ")}`}
        className="min-h-24 resize-y border-0 bg-transparent p-1 shadow-none focus-visible:ring-0"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send("reply");
        }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="hidden text-xs text-muted-foreground sm:inline">⌘/Ctrl + Enter to send</span>
        <div className="flex gap-2">
          {others.length ? (
            <Button variant="outline" size="sm" disabled={!text.trim() || !!busy} onClick={() => send("reply-all")}>
              {busy === "reply-all" ? <Loader2Icon className="animate-spin" /> : <ReplyAllIcon />}
              Reply all
            </Button>
          ) : null}
          <Button size="sm" disabled={!text.trim() || !!busy} onClick={() => send("reply")}>
            {busy === "reply" ? <Loader2Icon className="animate-spin" /> : <ReplyIcon />}
            Reply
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
