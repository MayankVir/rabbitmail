"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import {
  ActivityIcon,
  BarChart3Icon,
  BoxesIcon,
  GlobeIcon,
  InboxIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MailOpenIcon,
  MenuIcon,
  MoonIcon,
  RabbitIcon,
  SettingsIcon,
  ShieldBanIcon,
  SunIcon,
  TriangleAlertIcon,
  WebhookIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useApiData, useSession } from "@/components/session";
import type { Organization } from "@/lib/types";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboardIcon },
  { href: "/api-keys", label: "API keys", icon: KeyRoundIcon },
  { href: "/domains", label: "Domains", icon: GlobeIcon },
  { href: "/activity", label: "Events", icon: ActivityIcon },
  { href: "/errors", label: "Errors", icon: TriangleAlertIcon },
  { href: "/analytics", label: "Telemetry", icon: BarChart3Icon },
  { href: "/inboxes", label: "Inboxes", icon: InboxIcon },
  { href: "/mail", label: "Mail", icon: MailOpenIcon },
  { href: "/webhooks", label: "Webhooks", icon: WebhookIcon },
  { href: "/lists", label: "Lists & suppressions", icon: ShieldBanIcon },
  { href: "/pods", label: "Pods", icon: BoxesIcon },
  { href: "/configuration", label: "Configuration", icon: SettingsIcon },
];

function Brand() {
  return (
    <Link href="/overview" className="flex items-center gap-2 px-2 py-1">
      <span className="flex size-7 items-center justify-center rounded-md bg-brand text-brand-foreground">
        <RabbitIcon className="size-4" />
      </span>
      <span className="font-mono text-sm font-semibold tracking-tight">rabbitmail</span>
    </Link>
  );
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent hover:text-foreground",
              active && "bg-sidebar-accent font-medium text-foreground",
            )}
          >
            <Icon className={cn("size-4 shrink-0", active && "text-brand")} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function OrgFooter() {
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const { signOut, session } = useSession();
  const { resolvedTheme, setTheme } = useTheme();
  const router = useRouter();
  return (
    <div className="space-y-3 border-t border-sidebar-border pt-3">
      <div className="px-2">
        {org ? (
          <>
            <p className="truncate text-sm font-medium">{org.name}</p>
            <div className="mt-1 flex items-center gap-2">
              <Badge variant="outline" className="font-mono text-[11px] capitalize">
                {org.plan}
              </Badge>
              <span className="truncate font-mono text-[11px] text-muted-foreground">{session?.baseUrl.replace(/^https?:\/\//, "")}</span>
            </div>
          </>
        ) : (
          <Skeleton className="h-9 w-full" />
        )}
      </div>
      <div className="flex gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="flex-1 justify-start text-muted-foreground"
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        >
          {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
          {resolvedTheme === "dark" ? "Light mode" : "Dark mode"}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Sign out"
          className="text-muted-foreground"
          onClick={() => {
            signOut();
            router.replace("/login");
          }}
        >
          <LogOutIcon />
        </Button>
      </div>
    </div>
  );
}

function SuspensionBanner() {
  const { data: org } = useApiData<Organization>("/v0/organizations");
  if (!org?.suspended_at) return null;
  const why = org.suspended_reason === "message.bounced" ? "a high bounce rate" : org.suspended_reason === "message.complained" ? "a high spam complaint rate" : org.suspended_reason;
  return (
    <div role="alert" className="flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-6 py-2.5 text-sm text-destructive">
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
      <span>
        Sending is suspended because of {why}. You can still receive and read mail. Fix the cause, then contact support to lift it.
      </span>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { session, ready } = useSession();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (ready && !session) router.replace("/login");
  }, [ready, session, router]);

  if (!ready || !session) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Skeleton className="h-8 w-40" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col justify-between border-r border-sidebar-border bg-sidebar p-3 lg:flex">
        <div className="space-y-5">
          <Brand />
          <NavLinks />
        </div>
        <OrgFooter />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b border-border bg-background/90 px-4 backdrop-blur lg:hidden">
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Open menu">
                <MenuIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="flex w-64 flex-col justify-between bg-sidebar p-3">
              <div className="space-y-5">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <Brand />
                <NavLinks onNavigate={() => setMenuOpen(false)} />
              </div>
              <OrgFooter />
            </SheetContent>
          </Sheet>
          <Brand />
        </header>
        <SuspensionBanner />
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
