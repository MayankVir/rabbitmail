"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { DownloadIcon, FileIcon, FileTextIcon, ImageIcon, Loader2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useApiData, useSession } from "@/components/session";
import { enc, request, sessionScope } from "@/lib/api";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { previewKind } from "@/lib/mail-html";
import type { Attachment } from "@/lib/types";

/** What the API returns for an attachment link. */
interface AttachmentLink {
  download_url: string;
  /** "inline" only for images and PDFs the browser may show; absent from older API versions. */
  disposition?: "inline" | "attachment";
}

/** Links are valid for an hour; reuse one for half of that before asking again. */
const LINK_REUSE_MS = 30 * 60_000;

export const attachmentPath = (inbox: string, messageId: string, attachmentId: string) =>
  `/v0/inboxes/${enc(inbox)}/messages/${enc(messageId)}/attachments/${enc(attachmentId)}`;

/**
 * Viewable links for several attachments of one message, keyed by attachment id. Used as image
 * sources for cid: images in the HTML body, where a browser never runs or saves the file.
 */
export function useInlineLinks(inbox: string, messageId: string, ids: string[]) {
  const { session } = useSession();
  const key = session && ids.length ? [session.baseUrl, sessionScope(session), "inline-links", inbox, messageId, ids.join(",")] : null;
  return useSWR<Record<string, string>>(
    key,
    async () => {
      const entries = await Promise.all(
        ids.map(async (id) => {
          try {
            const r = await request<AttachmentLink>(session!, `${attachmentPath(inbox, messageId, id)}?disposition=inline`);
            return [id, r.download_url] as const;
          } catch {
            return null;
          }
        }),
      );
      return Object.fromEntries(entries.filter((e): e is readonly [string, string] => !!e));
    },
    { revalidateOnFocus: false, refreshInterval: 0, dedupingInterval: LINK_REUSE_MS },
  );
}

/**
 * Sanitized HTML mail in a sandboxed iframe, sized to its content. The sandbox has no allow-scripts,
 * so nothing in the message can run; allow-same-origin only lets this page measure the content height,
 * and popups may escape the sandbox so links open as ordinary tabs. The document paints the card's
 * own colour, so the mail sits on the card with no box around it; `framed` outlines it when it is a
 * light page inside the dark theme (the sender's original colours).
 */
export function MailFrame({ doc, framed = false }: { doc: string; framed?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const [height, setHeight] = useState(120);

  useEffect(() => () => observer.current?.disconnect(), []);

  function onLoad() {
    const d = ref.current?.contentDocument;
    if (!d?.documentElement) return;
    const root = d.documentElement;
    const fit = () => {
      // The html element's own height is the content's, so the frame can shrink as well as grow.
      const scrollbar = root.scrollWidth > root.clientWidth + 1 ? 18 : 0;
      const h = Math.ceil(root.getBoundingClientRect().height) + scrollbar;
      if (h > 0) setHeight(Math.max(h, 40));
    };
    fit();
    observer.current?.disconnect();
    if (typeof ResizeObserver !== "undefined") {
      observer.current = new ResizeObserver(fit);
      observer.current.observe(root);
      if (d.body) observer.current.observe(d.body);
    }
  }

  return (
    <iframe
      ref={ref}
      title="Message"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      onLoad={onLoad}
      style={{ height }}
      className={framed ? "block w-full rounded-lg bg-white ring-1 ring-border" : "block w-full bg-transparent"}
    />
  );
}

/**
 * Attachments as cards. Nothing is fetched until the user clicks one: then it is shown as a preview
 * here in the mail and opened full screen. Files the browser cannot show are downloaded on click.
 */
export function AttachmentList({
  inbox,
  messageId,
  attachments,
  onDownload,
}: {
  inbox: string;
  messageId: string;
  attachments: Attachment[];
  onDownload: (attachmentId: string) => void;
}) {
  // The last previewed file stays set while the dialog animates closed.
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [open, setOpen] = useState(false);
  // Attachments the user has opened in this mail; only these are loaded and drawn.
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set());
  const show = (a: Attachment) => {
    setLoaded((prev) => (prev.has(a.attachment_id) ? prev : new Set(prev).add(a.attachment_id)));
    setPreview(a);
    setOpen(true);
  };
  if (!attachments.length) return null;

  return (
    <>
      <ul className="mt-3 flex flex-wrap items-start gap-2">
        {attachments.map((a) => (
          <li key={a.attachment_id}>
            <AttachmentCard
              inbox={inbox}
              messageId={messageId}
              attachment={a}
              loaded={loaded.has(a.attachment_id)}
              onOpen={() => show(a)}
              onDownload={() => onDownload(a.attachment_id)}
            />
          </li>
        ))}
      </ul>
      <AttachmentPreview inbox={inbox} messageId={messageId} attachment={preview} open={open} onClose={() => setOpen(false)} onDownload={onDownload} />
    </>
  );
}

/** One attachment: a name card until opened, then a small preview of the image or PDF. */
function AttachmentCard({
  inbox,
  messageId,
  attachment: a,
  loaded,
  onOpen,
  onDownload,
}: {
  inbox: string;
  messageId: string;
  attachment: Attachment;
  loaded: boolean;
  onOpen: () => void;
  onDownload: () => void;
}) {
  const kind = previewKind(a);
  const Icon = kind === "pdf" ? FileTextIcon : kind === "image" ? ImageIcon : FileIcon;
  const name = a.filename ?? (kind === "image" ? "image" : "attachment");
  // Same key as the full-screen viewer, so opening a file fetches its link once.
  const { data, error } = useApiData<AttachmentLink>(loaded && kind ? `${attachmentPath(inbox, messageId, a.attachment_id)}?disposition=inline` : null, {
    refreshInterval: 0,
    dedupingInterval: LINK_REUSE_MS,
  });
  const url = data?.disposition === "inline" ? data.download_url : null;
  const showPreview = loaded && !!kind && !error && !(data && !url);

  return (
    <div
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-md border border-border bg-card text-xs transition-colors duration-150 hover:border-foreground/20",
        showPreview ? (kind === "pdf" ? "w-56" : "w-48") : "w-56",
      )}
    >
      {showPreview ? (
        <button type="button" onClick={onOpen} title={`Open ${name}`} className="relative block bg-muted">
          {!url ? (
            <Skeleton className={cn("w-full rounded-none", kind === "pdf" ? "h-64" : "h-32")} />
          ) : kind === "pdf" ? (
            <>
              <iframe
                src={`${url}#toolbar=0&navpanes=0&view=FitH`}
                title={name}
                referrerPolicy="no-referrer"
                tabIndex={-1}
                className="pointer-events-none block h-64 w-full bg-white"
              />
              {/* The PDF viewer would take the click; this layer opens the full-screen view instead. */}
              <span className="absolute inset-0" />
            </>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, not a static asset
            <img
              src={url}
              alt={name}
              referrerPolicy="no-referrer"
              className="block h-32 w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
            />
          )}
        </button>
      ) : null}
      <div className="flex items-center gap-2 py-1.5 pr-1 pl-2.5">
        <button
          type="button"
          onClick={kind ? onOpen : onDownload}
          title={kind ? `Preview ${name}` : `Download ${name}`}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{name}</span>
            <span className="block text-[11px] text-muted-foreground">
              {bytes(a.size)}
              {kind && !loaded ? " · Click to preview" : error ? " · Preview unavailable" : ""}
            </span>
          </span>
        </button>
        <Button variant="ghost" size="icon-sm" aria-label={`Download ${name}`} title="Download" onClick={onDownload}>
          <DownloadIcon />
        </Button>
      </div>
    </div>
  );
}

/** An image or PDF attachment shown in a dialog, with a Download button. */
function AttachmentPreview({
  inbox,
  messageId,
  attachment: a,
  open,
  onClose,
  onDownload,
}: {
  inbox: string;
  messageId: string;
  attachment: Attachment | null;
  open: boolean;
  onClose: () => void;
  onDownload: (attachmentId: string) => void;
}) {
  const kind = a ? previewKind(a) : null;
  const { data, error } = useApiData<AttachmentLink>(a && kind ? `${attachmentPath(inbox, messageId, a.attachment_id)}?disposition=inline` : null, {
    refreshInterval: 0,
    dedupingInterval: LINK_REUSE_MS,
  });
  // The API decides: anything it will not serve inline is offered as a download only.
  const url = data?.disposition === "inline" ? data.download_url : null;
  const Icon = kind === "pdf" ? FileTextIcon : kind === "image" ? ImageIcon : FileIcon;

  return (
    <Dialog open={open && !!a} onOpenChange={(next) => (next ? undefined : onClose())}>
      {/* Full-screen viewer, like a mail client's: a dark backdrop, a slim top bar, the file filling the rest. */}
      <DialogContent
        showCloseButton={false}
        // Focus the viewer itself rather than ringing the Download button; Escape still closes it.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        className="inset-0 top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-neutral-950/95 p-0 text-white ring-0 sm:max-w-none"
      >
        <header className="flex h-14 shrink-0 items-center gap-3 px-4">
          <Icon className="size-4 shrink-0 text-white/70" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-sm font-medium text-white">{a?.filename ?? "Attachment"}</DialogTitle>
            <DialogDescription className="text-xs text-white/60">
              {a ? `${kind === "pdf" ? "PDF" : a.content_type ?? "File"} · ${bytes(a.size)}` : null}
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Download"
            title="Download"
            className="text-white hover:bg-white/10 hover:text-white"
            onClick={() => a && onDownload(a.attachment_id)}
          >
            <DownloadIcon />
          </Button>
          <DialogClose asChild>
            <Button variant="ghost" size="icon" aria-label="Close" title="Close" className="text-white hover:bg-white/10 hover:text-white">
              <XIcon />
            </Button>
          </DialogClose>
        </header>
        {/* Clicking the dark area around the file closes the viewer. */}
        <div
          className="flex min-h-0 flex-1 items-center justify-center px-4 pb-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          {error ? (
            <p className="rounded-md bg-white/10 p-6 text-sm text-red-300">{error.message}</p>
          ) : !data ? (
            <Loader2Icon className="size-6 animate-spin text-white/70" />
          ) : !url ? (
            <div className="flex flex-col items-center gap-3 rounded-md bg-white/10 p-6 text-sm text-white/80">
              <p>This file can&apos;t be previewed. Download it to open it.</p>
              <Button variant="secondary" onClick={() => a && onDownload(a.attachment_id)}>
                <DownloadIcon /> Download
              </Button>
            </div>
          ) : kind === "pdf" ? (
            <iframe
              src={url}
              title={a?.filename ?? "PDF attachment"}
              referrerPolicy="no-referrer"
              className="h-full w-full max-w-6xl rounded-md bg-white shadow-2xl"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, not a static asset
            <img src={url} alt={a?.filename ?? "Image attachment"} referrerPolicy="no-referrer" className="max-h-full max-w-full rounded-sm object-contain shadow-2xl" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
