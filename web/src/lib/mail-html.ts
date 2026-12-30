/**
 * Turning a received email's HTML into a document that is safe to show in a sandboxed iframe,
 * and the attachment rules that go with it (which files may be previewed, which are cid: images).
 */
import DOMPurify from "dompurify";
import type { Attachment } from "@/lib/types";

/** Content-IDs compare without angle brackets, URL escapes or case. */
export function normalizeCid(v: string): string {
  let s = v.trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as is */
  }
  return s.replace(/^</, "").replace(/>$/, "").toLowerCase();
}

/** Every Content-ID the HTML points at with a cid: URL. */
export function referencedCids(html: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!html) return out;
  for (const m of html.matchAll(/cid:([^"'\s)>]+)/gi)) out.add(normalizeCid(m[1]));
  return out;
}

const PREVIEW_TYPES: Record<string, "image" | "pdf"> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/jpg": "image",
  "image/pjpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "application/pdf": "pdf",
};
const PREVIEW_EXTENSIONS: Record<string, "image" | "pdf"> = { png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", pdf: "pdf" };
const GENERIC_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream", "application/x-download"]);

/**
 * How an attachment can be previewed in the console, or null when it only downloads.
 * Mirrors the API's rule; the API has the final say (it returns `disposition`). SVG and HTML never preview.
 */
export function previewKind(a: Pick<Attachment, "content_type" | "filename">): "image" | "pdf" | null {
  const declared = (a.content_type ?? "").split(";")[0].trim().toLowerCase();
  if (PREVIEW_TYPES[declared]) return PREVIEW_TYPES[declared];
  if (!GENERIC_TYPES.has(declared)) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(a.filename ?? "")?.[1]?.toLowerCase();
  return (ext && PREVIEW_EXTENSIONS[ext]) || null;
}

// Defence in depth on top of the sandbox (which already has no allow-scripts): nothing in the
// message may run script, embed frames or plugins, or submit forms. Remote images and styles load.
const CSP =
  "default-src 'none'; img-src https: http: data: blob:; style-src 'unsafe-inline' https: http:; font-src https: http: data:; " +
  "script-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; form-action 'none'; media-src 'none'";

// Goes before the message's own styles, so anything the sender set wins.
const BASE_CSS = [
  ":root{color-scheme:light}",
  "html,body{margin:0;background:#fff}",
  'body{padding:16px;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1f2328;overflow-wrap:break-word}',
  "img{max-width:100%;height:auto}",
  "pre{white-space:pre-wrap}",
  "a{color:#0969da}",
  "blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid #d0d7de;color:#57606a}",
].join("");

const FORBID_TAGS = ["form", "input", "textarea", "select", "option", "button", "audio", "video", "source", "track", "dialog", "template"];

/**
 * A complete HTML document for an iframe `srcDoc`: the message sanitized with DOMPurify (no script,
 * event handlers, javascript: URLs, base, meta, link, iframe, object, embed, forms or media), then
 * given our own CSP, a no-referrer policy, `<base target="_blank">` and a white mail-client look.
 * `cid:` images are pointed at `cidUrls` (keyed by normalized Content-ID); unknown ones are dropped.
 * Returns null where DOMPurify cannot run (no DOM, e.g. on the server); callers then show the text.
 */
export function buildMailDocument(html: string, cidUrls: Record<string, string> = {}): string | null {
  if (typeof window === "undefined" || !DOMPurify.isSupported) return null;
  const root = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    FORBID_TAGS,
    FORBID_ATTR: ["srcset", "ping", "formaction", "action"],
  }) as HTMLElement;
  const doc = root.ownerDocument;

  let head = root.querySelector("head");
  if (!head) {
    head = doc.createElement("head");
    root.insertBefore(head, root.firstChild);
  }
  const meta = (attrs: Record<string, string>) => {
    const el = doc.createElement("meta");
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const base = doc.createElement("base");
  base.setAttribute("target", "_blank");
  const style = doc.createElement("style");
  style.textContent = BASE_CSS;
  head.prepend(
    meta({ charset: "utf-8" }),
    meta({ "http-equiv": "Content-Security-Policy", content: CSP }),
    meta({ name: "referrer", content: "no-referrer" }),
    meta({ name: "viewport", content: "width=device-width, initial-scale=1" }),
    base,
    style,
  );

  for (const img of Array.from(root.querySelectorAll("img"))) {
    const src = img.getAttribute("src") ?? "";
    if (!/^cid:/i.test(src)) continue;
    const url = cidUrls[normalizeCid(src.slice(4))];
    if (url) img.setAttribute("src", url);
    else img.removeAttribute("src");
  }
  for (const a of Array.from(root.querySelectorAll("a[href]"))) {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  }
  return `<!doctype html>${root.outerHTML}`;
}
