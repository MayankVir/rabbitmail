import Link from "next/link";
import { Logo } from "@/components/logo";

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="sticky top-0 z-40 border-b border-ink/10 bg-white/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link href="/" aria-label="RabbitMail home" className="rounded-lg">
              <Logo />
            </Link>
            <span className="h-5 w-px bg-ink/15" aria-hidden />
            <Link href="/docs" className="font-heading text-[16px] font-semibold text-ink/70 hover:text-ink">
              Docs
            </Link>
          </div>
          <div className="flex items-center gap-1 sm:gap-2">
            <Link href="/" className="hidden rounded-lg px-3 py-2 text-[15px] text-ink/70 hover:bg-ink/5 hover:text-ink sm:block">
              Home
            </Link>
            <Link href="/login" className="hidden whitespace-nowrap rounded-lg px-3 sm:block py-2 text-[15px] text-ink/70 hover:bg-ink/5 hover:text-ink">
              Log in
            </Link>
            <Link href="/signup" className="whitespace-nowrap rounded-xl bg-ink px-4 py-2 text-[15px] font-medium text-white transition-transform hover:-translate-y-px active:scale-[0.97]">
              Start free
            </Link>
          </div>
        </div>
        <div className="airmail h-[3px]" aria-hidden />
      </header>
      {children}
    </div>
  );
}
