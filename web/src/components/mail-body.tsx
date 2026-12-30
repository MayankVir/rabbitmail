"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { DownloadIcon, FileIcon, FileTextIcon, ImageIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useApiData, useSession } from "@/components/session";
import { enc, request, sessionScope } from "@/lib/api";
import { bytes } from "@/lib/format";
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
/** Larger images are listed as files instead of drawn as thumbnails. */
const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;

export const attachmentPath = (inbox: string, messageId: string, attachmentId: string) =>
  `/v0/inboxes/${enc(inbox)}/messages/${enc(messageId)}/attachments/${enc(attachmentId)}`;

export const canThumbnail = (a: Attachment) => previewKind(a) === "image" && a.size <= THUMBNAIL_MAX_BYTES;

/**
 * Viewable links for several attachments of one message, keyed by attachment id. Used as image
 * sources (cid: images in the HTML body and thumbnails), where a browser never runs or saves the file.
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
 * and popups may escape the sandbox so links open as ordinary tabs.
 */
export function MailFrame({ doc }: { doc: string }) {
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
      className="block w-full rounded-md border border-border bg-white"
    />
  );
}

/** Thumbnails for image attachments and chips for the rest. Previewable files open in a dialog. */
export function AttachmentList({
  inbox,
  messageId,
  attachments,
  links,
  onDownload,
}: {
  inbox: string;
  messageId: string;
  attachments: Attachment[];
  /** Inline links already fetched for thumbnails, keyed by attachment id. */
  links: Record<string, string> | undefined;
  onDownload: (attachmentId: string) => void;
}) {
  // The last previewed file stays set while the dialog animates closed.
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [open, setOpen] = useState(false);
  const show = (a: Attachment) => {
    setPreview(a);
    setOpen(true);
  };
  if (!attachments.length) return null;
  const thumbs = attachments.filter(canThumbnail);
  const files = attachments.filter((a) => !canThumbnail(a));

  return (
    <>
      {thumbs.length ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {thumbs.map((a) => (
            <li key={a.attachment_id}>
              <button
                type="button"
                onClick={() => show(a)}
                title={`Preview ${a.filename ?? "image"}`}
                className="group flex w-36 flex-col overflow-hidden rounded-md border border-border text-left text-xs transition-colors duration-150 hover:border-foreground/20"
              >
                <span className="flex h-24 items-center justify-center overflow-hidden bg-muted">
                  {links?.[a.attachment_id] ? (
                    // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, not a static asset
                    <img
                      src={links[a.attachment_id]}
                      alt={a.filename ?? "Image attachment"}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  ) : links ? (
                    <ImageIcon className="size-5 text-muted-foreground" />
                  ) : (
                    <Skeleton className="size-full rounded-none" />
                  )}
                </span>
                <span className="flex items-center gap-1.5 px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate">{a.filename ?? "image"}</span>
                  <span className="shrink-0 text-muted-foreground">{bytes(a.size)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {files.map((a) => {
            const kind = previewKind(a);
            const Icon = kind === "pdf" ? FileTextIcon : kind === "image" ? ImageIcon : FileIcon;
            return (
              <li key={a.attachment_id}>
                <button
                  type="button"
                  onClick={() => (kind ? show(a) : onDownload(a.attachment_id))}
                  title={kind ? `Preview ${a.filename ?? "attachment"}` : `Download ${a.filename ?? "attachment"}`}
                  className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs transition-colors duration-150 hover:bg-accent"
                >
                  <Icon className="size-3.5 text-muted-foreground" />
                  <span className="max-w-48 truncate">{a.filename ?? "attachment"}</span>
                  <span className="text-muted-foreground">{bytes(a.size)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <AttachmentPreview inbox={inbox} messageId={messageId} attachment={preview} open={open} onClose={() => setOpen(false)} onDownload={onDownload} />
    </>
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

  return (
    <Dialog open={open && !!a} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader className="pr-8">
          <DialogTitle className="truncate">{a?.filename ?? "Attachment"}</DialogTitle>
          <DialogDescription>
            {a ? `${kind === "pdf" ? "PDF" : a.content_type ?? "File"} · ${bytes(a.size)}` : null}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-48 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
          {error ? (
            <p className="p-6 text-sm text-destructive">{error.message}</p>
          ) : !data ? (
            <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
          ) : !url ? (
            <p className="p-6 text-sm text-muted-foreground">This file can&apos;t be previewed. Download it to open it.</p>
          ) : kind === "pdf" ? (
            <iframe src={url} title={a?.filename ?? "PDF attachment"} referrerPolicy="no-referrer" className="h-[70vh] w-full bg-white" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, not a static asset
            <img src={url} alt={a?.filename ?? "Image attachment"} referrerPolicy="no-referrer" className="max-h-[70vh] w-auto max-w-full object-contain" />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={() => a && onDownload(a.attachment_id)}>
            <DownloadIcon /> Download
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
