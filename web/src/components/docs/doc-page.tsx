import { DOC_PAGES, loadDoc } from "@/lib/docs";
import { DocsSidebar } from "./docs-sidebar";

/** One docs page: sidebar on the left, the rendered markdown on the right. */
export function DocPage({ file, href }: { file: string; href: string }) {
  const doc = loadDoc(file);
  const pages = DOC_PAGES.map((p) => ({ href: p.href, title: p.title }));
  const i = DOC_PAGES.findIndex((p) => p.href === href);
  const next = DOC_PAGES[i + 1];

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:flex lg:gap-12 lg:px-8">
      <DocsSidebar pages={pages} current={href} headings={doc.headings} />
      <article className="min-w-0 flex-1 py-10 lg:max-w-3xl lg:py-12">
        <div className="docs-prose" dangerouslySetInnerHTML={{ __html: doc.html }} />
        {next && (
          <a href={next.href} className="mt-16 flex items-center justify-between rounded-2xl border border-ink/10 bg-white px-6 py-5 transition-colors hover:border-air-blue/40">
            <span className="text-[13px] text-ink/50">Next</span>
            <span className="font-heading text-[17px] font-semibold text-ink">{next.title} →</span>
          </a>
        )}
      </article>
    </div>
  );
}
