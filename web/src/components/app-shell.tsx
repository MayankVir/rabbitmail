"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Logo } from "@/components/logo";
import {
  ActivityIcon,
  ArrowRightLeftIcon,
  BarChart3Icon,
  BoxesIcon,
  Building2Icon,
  CheckIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CreditCardIcon,
  CrownIcon,
  PlusIcon,
  UsersIcon,
  GlobeIcon,
  InboxIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  MailOpenIcon,
  MenuIcon,
  MoonIcon,
  SettingsIcon,
  ShieldBanIcon,
  SunIcon,
  TriangleAlertIcon,
  WebhookIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { canManage, useApiData, useMe, usePodFilter, useRole, useSession } from "@/components/session";
import { isUserSession } from "@/lib/api";
import type { Billing, Organization, Pod } from "@/lib/types";
import { cn } from "@/lib/utils";
import { motion } from "@/components/motion";

type Access = "all" | "manager" | "superadmin" | "user-manager";
const NAV: { href: string; label: string; icon: typeof MailOpenIcon; access: Access }[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboardIcon, access: "all" },
  { href: "/mail", label: "Mail", icon: MailOpenIcon, access: "all" },
  { href: "/inboxes", label: "Inboxes", icon: InboxIcon, access: "all" },
  { href: "/domains", label: "Domains", icon: GlobeIcon, access: "all" },
  { href: "/activity", label: "Events", icon: ActivityIcon, access: "all" },
  { href: "/errors", label: "Errors", icon: TriangleAlertIcon, access: "all" },
  { href: "/analytics", label: "Telemetry", icon: BarChart3Icon, access: "all" },
  { href: "/api-keys", label: "API keys", icon: KeyRoundIcon, access: "manager" },
  { href: "/webhooks", label: "Webhooks", icon: WebhookIcon, access: "manager" },
  { href: "/lists", label: "Lists & suppressions", icon: ShieldBanIcon, access: "all" },
  { href: "/pods", label: "Pods", icon: BoxesIcon, access: "all" },
  { href: "/migrate", label: "Migrate", icon: ArrowRightLeftIcon, access: "manager" },
  { href: "/settings", label: "Organization", icon: UsersIcon, access: "all" },
  { href: "/billing", label: "Billing", icon: CreditCardIcon, access: "manager" },
  { href: "/admin", label: "All organizations", icon: CrownIcon, access: "superadmin" },
  { href: "/configuration", label: "Plan limits", icon: SettingsIcon, access: "superadmin" },
];

function Brand() {
  return (
    <Link href="/overview" className="flex items-center gap-2 px-2 py-1">
      <Logo adaptive markClassName="size-7" className="[&>span:last-child]:text-[17px]" />
    </Link>
  );
}

function NavLinks({ onNavigate, scope = "side" }: { onNavigate?: () => void; scope?: string }) {
  const pathname = usePathname();
  const { session } = useSession();
  const role = useRole();
  const items = NAV.filter((n) => {
    if (n.access === "all") return true;
    if (n.access === "manager") return canManage(role);
    // Superadmin pages: signed-in superadmins, or API-key sessions (which can still paste the admin token).
    return role === "superadmin" || (!isUserSession(session) && n.href === "/configuration");
  });
  return (
    <nav className="flex flex-col gap-0.5" aria-label="Main">
      {items.map(({ href, label, icon: Icon }, i) => {
        const firstAdmin = items[i].access === "superadmin" && items[i - 1]?.access !== "superadmin";
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <div key={href}>
          {firstAdmin ? <p className="mt-3 mb-1 px-2.5 text-xs font-medium text-muted-foreground">Platform</p> : null}
          <Link
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-muted-foreground transition-colors duration-150 hover:bg-sidebar-accent/60 hover:text-foreground",
              active && "font-medium text-foreground",
            )}
          >
            {active ? (
              <motion.span layoutId={`nav-active-${scope}`} className="absolute inset-0 rounded-md bg-sidebar-accent" transition={{ type: "spring", stiffness: 500, damping: 40 }}>
                <span className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-brand" />
              </motion.span>
            ) : null}
            <Icon className={cn("relative size-4 shrink-0 transition-transform duration-200 group-hover:scale-110", active && "text-brand")} />
            <span className="relative">{label}</span>
          </Link>
          </div>
        );
      })}
    </nav>
  );
}

/** Top-left organization picker. Console users see every org they belong to (superadmins see all). */
function OrgSwitcher({ onSwitch }: { onSwitch?: () => void }) {
  const { session, switchOrg } = useSession();
  const { data: me } = useMe();
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const router = useRouter();
  const [q, setQ] = useState("");
  if (!isUserSession(session)) return null;
  const orgs = me?.organizations ?? [];
  const current = orgs.find((o) => o.organization_id === session?.orgId);
  const shown = q ? orgs.filter((o) => o.name.toLowerCase().includes(q.toLowerCase())) : orgs;
  const mine = shown.filter((o) => o.role !== "superadmin");
  const others = shown.filter((o) => o.role === "superadmin");
  const item = (o: (typeof orgs)[number]) => (
    <DropdownMenuItem
      key={o.organization_id}
      onSelect={() => {
        switchOrg(o.organization_id);
        try {
          localStorage.setItem("rabbitmail.lastOrg", o.organization_id);
        } catch {
          /* ignore */
        }
        onSwitch?.();
        router.push("/overview");
      }}
      className="gap-2"
    >
      <Building2Icon className="size-4 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{o.name}</span>
      {o.organization_id === session?.orgId ? <CheckIcon className="size-4 text-brand" /> : <span className="text-[11px] text-muted-foreground capitalize">{o.role === "superadmin" ? "" : o.role}</span>}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu onOpenChange={(open) => !open && setQ("")}>
      <DropdownMenuTrigger asChild>
        <button className="flex w-full items-center gap-2 rounded-md border border-sidebar-border bg-background px-2.5 py-2 text-left text-sm transition-colors hover:bg-sidebar-accent">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-heading text-xs font-bold uppercase">
            {(current?.name ?? org?.name ?? "?").slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{current?.name ?? org?.name ?? "Select organization"}</span>
            <span className="block truncate text-[11px] text-muted-foreground capitalize">
              {org?.plan ?? ""}
              {current?.role ? ` · ${current.role}` : ""}
            </span>
          </span>
          <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {orgs.length > 6 ? (
          <div className="p-1">
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Find organization…"
              className="h-8 w-full rounded-md border border-border bg-transparent px-2 text-sm outline-none focus:border-ring"
            />
          </div>
        ) : null}
        {mine.length ? <DropdownMenuLabel className="text-xs text-muted-foreground">Your organizations</DropdownMenuLabel> : null}
        {mine.map(item)}
        {others.length ? (
          <>
            {mine.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-xs text-muted-foreground">All organizations (superadmin)</DropdownMenuLabel>
            <div className="max-h-64 overflow-y-auto">{others.map(item)}</div>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => (onSwitch?.(), router.push("/settings?new=1"))} className="gap-2">
          <PlusIcon className="size-4" /> New organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Narrows Mail, Inboxes, Domains and Overview to one pod. Hidden until the org has pods. */
function PodSwitcher({ onSwitch }: { onSwitch?: () => void }) {
  const { data } = useApiData<{ pods: Pod[] }>("/v0/pods?limit=100");
  const [podId, setPodId] = usePodFilter();
  const pods = data?.pods ?? [];
  if (!pods.length) return null;
  const current = pods.find((p) => p.pod_id === podId);
  const pick = (id: string) => {
    setPodId(id);
    onSwitch?.();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground">
          <BoxesIcon className={cn("size-3.5 shrink-0", current && "text-brand")} />
          <span className="min-w-0 flex-1 truncate">{current ? (current.name ?? current.source_id ?? "Pod") : `All pods (${pods.length})`}</span>
          <ChevronsUpDownIcon className="size-3.5 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuItem onSelect={() => pick("")} className="gap-2">
          <span className="flex-1">All pods</span>
          {!current ? <CheckIcon className="size-4 text-brand" /> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <div className="max-h-72 overflow-y-auto">
          {pods.map((p) => (
            <DropdownMenuItem key={p.pod_id} onSelect={() => pick(p.pod_id)} className="gap-2">
              <span className="min-w-0 flex-1 truncate">{p.name ?? p.source_id ?? p.pod_id}</span>
              {p.pod_id === podId ? <CheckIcon className="size-4 text-brand" /> : <span className="text-[11px] text-muted-foreground">{p.domain_count ?? ""}</span>}
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One usage bar. Unlimited ones are not shown: there is nothing to run out of. */
function MiniMeter({ label, used, limit, format = (n: number) => n.toLocaleString("en-US") }: { label: string; used: number; limit: number | null; format?: (n: number) => string }) {
  if (limit === null) return null;
  const pct = limit ? Math.min(100, (used / limit) * 100) : 100;
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono">
          {format(used)}
          <span className="text-muted-foreground">/{format(limit)}</span>
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", used >= limit ? "bg-destructive" : pct > 80 ? "bg-amber-500" : "bg-brand")} style={{ width: `${Math.max(pct, used > 0 ? 3 : 0)}%` }} />
      </div>
    </div>
  );
}

const gb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)}G` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)}M` : `${Math.round(n / 1024)}K`);

const PLAN_OPEN_KEY = "rm.plan-card-open";

/**
 * The plan and how much of it is used, at the bottom of the sidebar. Folded, it shows only the
 * meter closest to its limit, so a limit about to run out is never hidden. Remembers the choice.
 */
function PlanCard({ onNavigate }: { onNavigate?: () => void }) {
  const { data: b } = useApiData<Billing>("/v0/billing", { refreshInterval: 60_000 });
  const role = useRole();
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(PLAN_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  if (!b) return null;
  const name = b.plans.find((p) => p.plan === b.plan)?.name ?? b.plan.charAt(0).toUpperCase() + b.plan.slice(1);
  const top = b.plans.at(-1)?.plan;
  const canUpgrade = canManage(role) && b.self_serve && b.plan !== top;
  const meters = [
    { label: "Inboxes", used: b.usage.inboxes, limit: b.limits.inboxes },
    { label: "Domains", used: b.usage.domains, limit: b.limits.domains },
    { label: "Emails today", used: b.usage.sends_today, limit: b.limits.dailySend },
    { label: "Emails this month", used: b.usage.sends_month, limit: b.limits.monthlySend },
    { label: "Storage", used: b.usage.storage_bytes, limit: b.limits.storageGb === null ? null : b.limits.storageGb * 1024 ** 3, format: gb },
  ].filter((m): m is typeof m & { limit: number } => m.limit !== null);
  const share = (m: { used: number; limit: number }) => (m.limit ? m.used / m.limit : 1);
  const fullest = [...meters].sort((x, y) => share(y) - share(x))[0];
  const shown = open ? meters : fullest ? [fullest] : [];
  const toggle = () => {
    setOpen((v) => {
      try {
        localStorage.setItem(PLAN_OPEN_KEY, v ? "0" : "1");
      } catch {
        /* ignore */
      }
      return !v;
    });
  };

  return (
    <div className="rounded-lg border border-sidebar-border bg-background">
      <div className="flex items-center gap-1 pr-2.5">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-2 pl-2.5 text-left text-xs font-semibold outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-90")} />
          <span className="truncate">{name} plan</span>
        </button>
        <Link href="/billing" onClick={onNavigate} className="shrink-0 text-[11px] font-medium text-brand hover:underline">
          {canUpgrade ? "Upgrade" : "Details"}
        </Link>
      </div>
      {shown.length ? (
        <div className="space-y-2 px-2.5 pb-2.5">
          {shown.map((m) => (
            <MiniMeter key={m.label} label={m.label} used={m.used} limit={m.limit} format={m.format} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Who is signed in, with the theme switch and sign out, in one card. */
function OrgFooter({ onNavigate }: { onNavigate?: () => void }) {
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const { data: me } = useMe();
  const { signOut, session } = useSession();
  const { resolvedTheme, setTheme } = useTheme();
  const router = useRouter();
  const user = me?.user ?? session?.user ?? null;
  const name = user ? user.username : org?.name;
  const sub = user ? (user.email ?? "") : "Signed in with an API key";
  const dark = resolvedTheme === "dark";

  return (
    <div className="space-y-2 border-t border-sidebar-border pt-3">
      <PlanCard onNavigate={onNavigate} />
      <div className="flex items-center gap-2.5 rounded-lg border border-sidebar-border bg-background p-2">
        {name ? (
          <>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand/15 text-xs font-semibold text-brand uppercase" aria-hidden>
              {name.slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-tight font-medium">{name}</p>
              {sub ? <p className="truncate text-[11px] text-muted-foreground" title={sub}>{sub}</p> : null}
            </div>
          </>
        ) : (
          <Skeleton className="h-8 flex-1" />
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} className="shrink-0 text-muted-foreground" onClick={() => setTheme(dark ? "light" : "dark")}>
              {dark ? <SunIcon /> : <MoonIcon />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{dark ? "Light mode" : "Dark mode"}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sign out"
              className="shrink-0 text-muted-foreground hover:text-destructive"
              onClick={() => {
                signOut();
                router.replace("/login");
              }}
            >
              <LogOutIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Sign out</TooltipContent>
        </Tooltip>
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
  const { session, ready, signOut, switchOrg } = useSession();
  const { data: me, error: meError } = useMe();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (ready && !session) router.replace("/login");
  }, [ready, session, router]);

  // An expired session signs out; a session whose org was removed falls back to the first one left.
  useEffect(() => {
    if ((meError as { status?: number } | undefined)?.status === 401) signOut();
  }, [meError, signOut]);
  useEffect(() => {
    if (!me || !session) return;
    const ids = me.organizations.map((o) => o.organization_id);
    if (ids.length && (!session.orgId || !ids.includes(session.orgId))) switchOrg(ids[0]);
  }, [me, session, switchOrg]);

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
        <div className="min-h-0 space-y-4 overflow-y-auto">
          <Brand />
          <div className="space-y-1">
            <OrgSwitcher />
            <PodSwitcher />
          </div>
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
              <div className="min-h-0 space-y-5 overflow-y-auto">
                <SheetTitle className="sr-only">Navigation</SheetTitle>
                <Brand />
                <div className="space-y-1">
                  <OrgSwitcher onSwitch={() => setMenuOpen(false)} />
                  <PodSwitcher onSwitch={() => setMenuOpen(false)} />
                </div>
                <NavLinks scope="sheet" onNavigate={() => setMenuOpen(false)} />
              </div>
              <OrgFooter onNavigate={() => setMenuOpen(false)} />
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
