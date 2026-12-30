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

/** Colours the message is shown with, taken from the console theme so the mail sits on its card. */
export interface MailTheme {
  dark: boolean;
  background: string;
  text: string;
  muted: string;
  link: string;
  border: string;
  /** Space around the message, in px: none when it sits on the card, some when it is framed. */
  padding?: number;
}

const LIGHT: MailTheme = { dark: false, background: "#ffffff", text: "#1f2328", muted: "#57606a", link: "#0969da", border: "#d0d7de" };
const DARK: MailTheme = { dark: true, background: "#121929", text: "#eef1f6", muted: "#98a1b3", link: "#6f8cff", border: "#222b3e" };

/** The theme for a message: the console's card colours in dark mode, a plain white page otherwise. */
export function mailTheme(dark: boolean): MailTheme {
  if (!dark) return LIGHT;
  if (typeof window === "undefined") return DARK;
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => {
    const x = css.getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(x) ? x : fallback;
  };
  return { dark: true, background: v("--card", DARK.background), text: v("--card-foreground", DARK.text), muted: v("--muted-foreground", DARK.muted), link: v("--brand", DARK.link), border: v("--border", DARK.border) };
}

/**
 * Does the sender set its own colours? Plain mail (most replies) can simply be shown in dark
 * colours; designed mail (newsletters, receipts) would break that way, so it is inverted instead.
 */
function hasOwnColours(root: HTMLElement): boolean {
  if (root.querySelector("[bgcolor], [background], font[color], body[text]")) return true;
  for (const el of Array.from(root.querySelectorAll("[style]"))) if (/(^|[;\s])(background(-color)?|color)\s*:/i.test(el.getAttribute("style") ?? "")) return true;
  for (const st of Array.from(root.querySelectorAll("style"))) if (/(^|[;{\s])(background(-color)?|color)\s*:/i.test(st.textContent ?? "")) return true;
  return false;
}

/**
 * The colour that `invert(1) hue-rotate(180deg)` turns into `hex`, so an inverted message's page
 * comes out exactly the card colour. hue-rotate(180deg) is its own inverse, and so is invert.
 */
function invertedPreimage(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const rot = [-0.574 * r + 1.43 * g + 0.144 * b, 0.426 * r + 0.43 * g + 0.144 * b, 0.426 * r + 1.43 * g - 0.856 * b];
  return `#${rot.map((c) => (255 - Math.max(0, Math.min(255, Math.round(c)))).toString(16).padStart(2, "0")).join("")}`;
}

const FONT = 'font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
const INVERT = "filter:invert(1) hue-rotate(180deg)";

// Goes before the message's own styles, so anything the sender set wins.
function baseCss(t: MailTheme, inverted: boolean): string {
  const common = ["img{max-width:100%;height:auto}", "pre{white-space:pre-wrap}", "table{max-width:100%}"];
  if (inverted) {
    // Dark mode for designed mail: draw it as is, then flip lightness (hue kept); photos flip back.
    return [
      ":root{color-scheme:light}",
      `html{margin:0;background:${t.background}}`,
      `body{margin:0;padding:0;background:${invertedPreimage(t.background)};${FONT};color:#1f2328;overflow-wrap:break-word;${INVERT}}`,
      `img,picture,video,svg,[background],[style*="background-image"]{${INVERT}}`,
      "a{color:#0969da}",
      ...common,
    ].join("");
  }
  return [
    `:root{color-scheme:${t.dark ? "dark" : "light"}}`,
    `html,body{margin:0;background:${t.background}}`,
    `body{padding:${t.padding ?? 0}px;${FONT};color:${t.text};overflow-wrap:break-word}`,
    `a{color:${t.link}}`,
    `blockquote{margin:0 0 0 .6em;padding-left:.8em;border-left:2px solid ${t.border};color:${t.muted}}`,
    `hr{border:0;border-top:1px solid ${t.border}}`,
    ...common,
  ].join("");
}

const FORBID_TAGS = ["form", "input", "textarea", "select", "option", "button", "audio", "video", "source", "track", "dialog", "template"];

/**
 * A complete HTML document for an iframe `srcDoc`: the message sanitized with DOMPurify (no script,
 * event handlers, javascript: URLs, base, meta, link, iframe, object, embed, forms or media), then
 * given our own CSP, a no-referrer policy, `<base target="_blank">` and colours from `theme` (dark mode
 * shows plain mail in the console's colours and inverts mail that sets its own).
 * `cid:` images are pointed at `cidUrls` (keyed by normalized Content-ID); unknown ones are dropped.
 * Returns null where DOMPurify cannot run (no DOM, e.g. on the server); callers then show the text.
 */
export function buildMailDocument(html: string, cidUrls: Record<string, string> = {}, theme: MailTheme = LIGHT): string | null {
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
  style.textContent = baseCss(theme, theme.dark && hasOwnColours(root));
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
