import { readFileSync } from "node:fs";
import path from "node:path";
import { Marked, type Tokens } from "marked";

/** The docs pages, in sidebar order. `file` is in web/content/docs; `href` is the site route. */
export const DOC_PAGES = [
  { slug: "", file: "api-and-mcp.md", href: "/docs", title: "API and MCP" },
  { slug: "agents", file: "metadata-for-agents.md", href: "/docs/agents", title: "Guide for agents" },
  { slug: "migrate-from-agentmail", file: "migrate-from-agentmail.md", href: "/docs/migrate-from-agentmail", title: "Migrate from AgentMail" },
] as const;

export interface DocHeading {
  id: string;
  text: string;
  depth: 2 | 3;
}

export interface Doc {
  title: string;
  description: string;
  html: string;
  headings: DocHeading[];
}

function slugify(text: string) {
  return text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function plain(text: string) {
  return text.replace(/[`*_]/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Links between the markdown files point at the .md names; send them to the site routes instead. */
function rewriteHref(href: string) {
  const [file, hash] = href.split("#");
  const page = DOC_PAGES.find((p) => p.file === file);
  if (page) return hash ? `${page.href}#${hash}` : page.href;
  return href;
}

/** Reads one docs page and renders it to HTML. Runs at build time only: the pages are static. */
export function loadDoc(file: string): Doc {
  const source = readFileSync(path.join(process.cwd(), "content", "docs", file), "utf8")
    // Sections for the platform operator stay in the repo but are not published.
    .replace(/<!-- internal -->[\s\S]*?<!-- \/internal -->\s*/g, "");

  const headings: DocHeading[] = [];
  const used = new Map<string, number>();
  let title = "";
  let description = "";

  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }: Tokens.Heading) {
        const inner = this.parser.parseInline(tokens);
        if (depth === 1) {
          title = plain(text);
          return `<h1>${inner}</h1>\n`;
        }
        let id = slugify(text);
        const n = used.get(id) ?? 0;
        used.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        if (depth === 2 || depth === 3) headings.push({ id, text: plain(text), depth });
        return `<h${depth} id="${id}"><a href="#${id}" class="anchor" aria-hidden="true" tabindex="-1">#</a>${inner}</h${depth}>\n`;
      },
      paragraph({ tokens }: Tokens.Paragraph) {
        const inner = this.parser.parseInline(tokens);
        if (!description) description = plain(inner.replace(/<[^>]+>/g, "")).slice(0, 180);
        return `<p>${inner}</p>\n`;
      },
      link({ href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens);
        const to = rewriteHref(href);
        const external = /^https?:\/\//.test(to);
        return `<a href="${escapeHtml(to)}"${external ? ' target="_blank" rel="noreferrer"' : ""}>${inner}</a>`;
      },
      code({ text, lang }: Tokens.Code) {
        const label = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "";
        return `<div class="code-block">${label}<pre><code>${escapeHtml(text)}</code></pre></div>\n`;
      },
      table(token: Tokens.Table) {
        const cell = (c: Tokens.TableCell) => this.parser.parseInline(c.tokens);
        const head = token.header.map((c) => `<th>${cell(c)}</th>`).join("");
        const body = token.rows.map((r) => `<tr>${r.map((c) => `<td>${cell(c)}</td>`).join("")}</tr>`).join("");
        return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>\n`;
      },
      html({ text }: Tokens.HTML | Tokens.Tag) {
        // The docs are plain markdown; drop comments and any stray HTML.
        return text.trim().startsWith("<!--") ? "" : escapeHtml(text);
      },
    },
  });

  const html = marked.parse(source, { async: false });
  return { title, description, html, headings };
}
