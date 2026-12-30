"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightIcon, Building2Icon, CrownIcon, Loader2Icon, PauseCircleIcon, PlayCircleIcon, PlusIcon, SearchIcon, Trash2Icon, UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDelete, EmptyState, PageHeader, toastError } from "@/components/common";
import { useApi, useApiData, useMe, useRole, useSession } from "@/components/session";
import type { AdminOrganization, AdminUser, PlanLimits } from "@/lib/types";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DateRangePicker, useDateRange } from "@/components/date-range-picker";

const NONE = "__none__";

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="px-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-heading text-3xl font-bold tracking-[-0.03em]">{value}</p>
      </CardContent>
    </Card>
  );
}

function CreateOrgDialog({ plans, onDone }: { plans: string[]; onDone: () => void }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [plan, setPlan] = useState("free");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon /> New organization
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/admin/organizations", { method: "POST", body: { name: name.trim(), plan, ...(email.trim() ? { email: email.trim() } : {}) } });
              toast.success(`Created ${name.trim()}`, { description: "Add an owner from the Users section, or open it and create an API key." });
              setOpen(false);
              setName("");
              setEmail("");
              onDone();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
            <DialogDescription>Each organization has its own domains, inboxes, API keys and webhooks.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="o-name">Name</Label>
            <Input id="o-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Plan</Label>
              <Select value={plan} onValueChange={setPlan}>
                <SelectTrigger className="w-full capitalize">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((p) => (
                    <SelectItem key={p} value={p} className="capitalize">
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="o-email">Main email</Label>
              <Input id="o-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="optional" />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CreateUserDialog({ orgs, onDone }: { orgs: AdminOrganization[]; onDone: () => void }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [org, setOrg] = useState(NONE);
  const [role, setRole] = useState("owner");
  const [superadmin, setSuperadmin] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <UserPlusIcon /> New user
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/admin/users", {
                method: "POST",
                body: {
                  username: username.trim(),
                  password,
                  ...(email.trim() ? { email: email.trim() } : {}),
                  is_superadmin: superadmin,
                  ...(org !== NONE ? { organization_id: org, role } : {}),
                },
              });
              toast.success(`Created ${username.trim()}`, { description: "Share the password privately and ask them to change it in Organization settings." });
              setOpen(false);
              setUsername("");
              setPassword("");
              setEmail("");
              onDone();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>New user</DialogTitle>
            <DialogDescription>Create a sign-in for someone and optionally put them in an organization.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="u-name">Username</Label>
              <Input id="u-name" value={username} onChange={(e) => setUsername(e.target.value)} required autoCapitalize="none" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="u-pass">Password</Label>
              <Input id="u-pass" type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="u-email">Email</Label>
            <Input id="u-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="optional" />
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <div className="space-y-1.5">
              <Label>Organization</Label>
              <Select value={org} onValueChange={setOrg}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>None</SelectItem>
                  {orgs.map((o) => (
                    <SelectItem key={o.organization_id} value={o.organization_id}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Role</Label>
              <Select value={role} onValueChange={setRole} disabled={org === NONE}>
                <SelectTrigger className="w-28 capitalize">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["owner", "admin", "member"].map((r) => (
                    <SelectItem key={r} value={r} className="capitalize">
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={superadmin} onCheckedChange={(v) => setSuperadmin(v === true)} />
            Superadmin (can open every organization and change plans and limits)
          </label>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : null}
              Create user
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminPage() {
  const api = useApi();
  const role = useRole();
  const router = useRouter();
  const { switchOrg } = useSession();
  const { mutate: refreshMe } = useMe();
  const allowed = role === "superadmin";
  const [range, r, setRange] = useDateRange();
  const orgs = useApiData<{ organizations: AdminOrganization[] }>(allowed && r ? `/admin/organizations?${r.query}` : null, {
    refreshInterval: r?.live ? 60_000 : 0,
    keepPreviousData: true,
  });
  const users = useApiData<{ users: AdminUser[] }>(allowed ? "/admin/users" : null);
  const limits = useApiData<{ plans: PlanLimits[] }>(allowed ? "/admin/limits" : null);
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    const all = orgs.data?.organizations ?? [];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((o) => o.name.toLowerCase().includes(needle) || o.owners.some((u) => u.includes(needle)) || o.organization_id.startsWith(needle)) : all;
  }, [orgs.data, q]);
  const totals = useMemo(() => {
    const all = orgs.data?.organizations ?? [];
    return {
      orgs: all.length,
      domains: all.reduce((n, o) => n + o.domain_count, 0),
      inboxes: all.reduce((n, o) => n + o.inbox_count, 0),
      sent: all.reduce((n, o) => n + o.sent, 0),
      received: all.reduce((n, o) => n + o.received, 0),
    };
  }, [orgs.data]);
  const planNames = limits.data?.plans.map((p) => p.plan) ?? ["free", "starter", "pro", "business", "startup", "enterprise"];
  const refresh = () => {
    orgs.mutate();
    users.mutate();
    refreshMe();
  };

  if (role !== null && !allowed) {
    return <EmptyState icon={<CrownIcon />} title="Superadmins only" description="This page lists every organization on the platform." />;
  }

  const open = (id: string) => {
    switchOrg(id);
    router.push("/overview");
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="All organizations"
        description="Every customer on the platform. Open one to see its mail, domains and keys as its owner would."
        actions={
          <>
            <CreateUserDialog orgs={orgs.data?.organizations ?? []} onDone={refresh} />
            <CreateOrgDialog plans={planNames} onDone={refresh} />
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat label="Organizations" value={totals.orgs} />
        <Stat label="Domains" value={totals.domains} />
        <Stat label="Inboxes" value={totals.inboxes} />
        <Stat label={`Sent · ${r?.short ?? "24h"}`} value={totals.sent} />
        <Stat label={`Received · ${r?.short ?? "24h"}`} value={totals.received} />
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">Organizations</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <DateRangePicker range={range} resolved={r} onChange={setRange} />
            <div className="relative w-full max-w-64">
              <SearchIcon className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, owner or id" className="h-9 pl-8" />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!orgs.data ? (
            <Skeleton className="h-48 w-full" />
          ) : !list.length ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No organizations match.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Organization</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead className="text-right">Domains</TableHead>
                    <TableHead className="text-right">Inboxes</TableHead>
                    <TableHead className="text-right">Sent</TableHead>
                    <TableHead className="text-right">Recv</TableHead>
                    <TableHead>Owners</TableHead>
                    <TableHead className="w-32" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.map((o) => {
                    const empty = o.domain_count === 0 && o.inbox_count === 0;
                    return (
                      <TableRow key={o.organization_id} className={cn(o.suspended_at && "bg-destructive/5")}>
                        <TableCell>
                          <button onClick={() => open(o.organization_id)} className="flex items-center gap-2 text-left font-medium hover:underline">
                            <Building2Icon className="size-4 shrink-0 text-muted-foreground" />
                            {o.name}
                          </button>
                          <p className="pl-6 text-xs text-muted-foreground">
                            {o.contact_email ?? "no main email"} · created {timeAgo(o.created_at)}
                            {o.suspended_at ? <span className="text-destructive"> · suspended ({o.suspended_reason})</span> : null}
                          </p>
                        </TableCell>
                        <TableCell>
                          <Select
                            value={o.plan}
                            onValueChange={async (plan) => {
                              try {
                                await api(`/admin/organizations/${o.organization_id}`, { method: "PATCH", body: { plan } });
                                toast.success(`${o.name} is now on ${plan}`);
                                orgs.mutate();
                              } catch (err) {
                                toastError(err);
                              }
                            }}
                          >
                            <SelectTrigger className="h-8 w-32 capitalize">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {planNames.map((p) => (
                                <SelectItem key={p} value={p} className="capitalize">
                                  {p}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{o.domain_count}</TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{o.inbox_count}</TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{o.sent}</TableCell>
                        <TableCell className="text-right font-mono tabular-nums">{o.received}</TableCell>
                        <TableCell className="text-sm">{o.owners.length ? o.owners.join(", ") : <span className="text-muted-foreground">none</span>}</TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1">
                            {o.suspended_at ? (
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Lift suspension"
                                title="Lift suspension"
                                onClick={async () => {
                                  try {
                                    await api(`/admin/organizations/${o.organization_id}/unsuspend`, { method: "POST" });
                                    orgs.mutate();
                                  } catch (err) {
                                    toastError(err);
                                  }
                                }}
                              >
                                <PlayCircleIcon />
                              </Button>
                            ) : (
                              <ConfirmDelete
                                title={`Suspend ${o.name}?`}
                                description="All sending from this organization stops until you lift it. Receiving keeps working."
                                confirmLabel="Suspend"
                                onConfirm={async () => {
                                  await api(`/admin/organizations/${o.organization_id}/suspend`, { method: "POST", body: { reason: "suspended by administrator" } });
                                  orgs.mutate();
                                }}
                                trigger={
                                  <Button variant="ghost" size="icon-sm" aria-label="Suspend sending" title="Suspend sending" className="text-muted-foreground">
                                    <PauseCircleIcon />
                                  </Button>
                                }
                              />
                            )}
                            {empty ? (
                              <ConfirmDelete
                                title={`Delete ${o.name}?`}
                                description="It has no domains or inboxes. Its API keys, webhooks and memberships are deleted too."
                                onConfirm={async () => {
                                  await api(`/admin/organizations/${o.organization_id}`, { method: "DELETE" });
                                  refresh();
                                }}
                                trigger={
                                  <Button variant="ghost" size="icon-sm" aria-label="Delete organization" title="Delete empty organization" className="text-muted-foreground hover:text-destructive">
                                    <Trash2Icon />
                                  </Button>
                                }
                              />
                            ) : null}
                            <Button variant="ghost" size="icon-sm" aria-label={`Open ${o.name}`} title="Open" onClick={() => open(o.organization_id)}>
                              <ArrowRightIcon />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Users</CardTitle>
        </CardHeader>
        <CardContent>
          {users.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Organizations</TableHead>
                  <TableHead>Last sign-in</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(users.data?.users ?? []).map((u) => (
                  <TableRow key={u.user_id}>
                    <TableCell>
                      <span className="font-medium">{u.username}</span>
                      {u.is_superadmin ? <Badge className="ml-2">superadmin</Badge> : null}
                      {u.email ? <p className="text-xs text-muted-foreground">{u.email}</p> : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      {u.organizations.length ? u.organizations.map((o) => `${o.name} (${o.role})`).join(", ") : <span className="text-muted-foreground">none</span>}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{u.last_login_at ? timeAgo(u.last_login_at) : "never"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
