/**
 * Strip quoted history and signatures so an agent sees only what the sender just wrote
 * (AgentMail's extracted_text / extracted_html).
 */

const TEXT_CUT_PATTERNS: RegExp[] = [
  /^On\s.{1,300}\bwrote:\s*$/m, // On Mon, 1 Jan 2026 at 10:00, Bob <b@x> wrote:
  /^On\s.{1,200}\n.{1,200}\bwrote:\s*$/m, // same, wrapped onto two lines
  /^Le\s.{1,300}\ba écrit\s*:\s*$/m,
  /^Am\s.{1,300}\bschrieb\s.{0,100}:\s*$/m,
  /^El\s.{1,300}\bescribió:\s*$/m,
  /^-{2,}\s*Original Message\s*-{2,}\s*$/im,
  /^-{2,}\s*Forwarded message\s*-{2,}\s*$/im,
  /^_{20,}\s*$/m, // Outlook separator
  /^From:\s.+\n(?:Sent|Date):\s.+$/m, // Outlook header block
];

export function extractReplyText(text: string | null | undefined): string {
  if (!text) return "";
  let body = text.replace(/\r\n/g, "\n");
  let cut = body.length;
  for (const re of TEXT_CUT_PATTERNS) {
    const m = re.exec(body);
    if (m && m.index < cut && m.index > 0) cut = m.index;
  }
  body = body.slice(0, cut);

  // Drop a trailing block of ">" quoted lines (bottom-posted quote with no header line).
  const lines = body.split("\n");
  let end = lines.length;
  while (end > 0 && (lines[end - 1].trim() === "" || lines[end - 1].startsWith(">"))) end--;
  const kept = lines.slice(0, end);

  // Signature delimiter "-- " (RFC 3676).
  const sig = kept.findIndex((l) => l === "-- " || l === "--");
  const final = sig > 0 ? kept.slice(0, sig) : kept;
  const out = final.join("\n").trim();
  // Never return empty for a message that was only a quote: fall back to the original.
  return out || text.trim();
}

const HTML_CUT_MARKERS: RegExp[] = [
  /<div[^>]+class="?[^">]*gmail_quote/i,
  /<blockquote[^>]+type="?cite/i,
  /<div[^>]+id="?appendonsend/i,
  /<div[^>]+id="?divRplyFwdMsg/i,
  /<div[^>]+class="?[^">]*yahoo_quoted/i,
  /<hr[^>]+id="?stopSpelling/i,
  /<div[^>]+class="?moz-cite-prefix/i,
];

export function extractReplyHtml(html: string | null | undefined): string {
  if (!html) return "";
  let cut = html.length;
  for (const re of HTML_CUT_MARKERS) {
    const m = re.exec(html);
    if (m && m.index < cut && m.index > 0) cut = m.index;
  }
  const out = html.slice(0, cut).trim();
  return out || html;
}
