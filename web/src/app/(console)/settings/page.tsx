"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2Icon, PlusIcon, Trash2Icon, UserPlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/loading";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDelete, PageHeader, toastError } from "@/components/common";
import { canManage, useApi, useApiData, useMe, useRole, useSession } from "@/components/session";
import { isUserSession, request } from "@/lib/api";
import type { Member, Organization } from "@/lib/types";
import { timeAgo } from "@/lib/format";

function OrgDetails({ org, editable, onSaved }: { org: Organization; editable: boolean; onSaved: () => void }) {
  const api = useApi();
  const [name, setName] = useState(org.name);
  const [email, setEmail] = useState(org.contact_email ?? "");
  const [busy, setBusy] = useState(false);
  const dirty = name.trim() !== org.name || email.trim().toLowerCase() !== (org.contact_email ?? "");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Organization</CardTitle>
        <CardDescription>
          The main email gets bounce-rate warnings and suspension notices for this organization&apos;s domains, unless the API key that registered a domain has its own email.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/v0/organizations", { method: "PATCH", body: { name: name.trim(), contact_email: email.trim() || null } });
              toast.success("Organization saved");
              onSaved();
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="org-name">Name</Label>
            <Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!editable} required maxLength={100} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="org-email">Main email</Label>
            <Input id="org-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!editable} placeholder="ops@company.com" />
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-muted-foreground sm:col-span-2">
            <span>
              Plan <span className="font-medium text-foreground capitalize">{org.plan}</span>
            </span>
            <span>
              Domains <span className="font-mono text-foreground">{org.domain_count}</span>
              {org.limits.domains !== null ? ` / ${org.limits.domains}` : ""}
            </span>
            <span>
              Inboxes <span className="font-mono text-foreground">{org.inbox_count}</span>
            </span>
            <span className="font-mono">{org.organization_id}</span>
          </div>
          {editable ? (
            <div className="sm:col-span-2">
              <Button type="submit" size="sm" disabled={!dirty || busy}>
                {busy ? <Loader2Icon className="animate-spin" /> : null}
                Save
              </Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

const ROLE_HELP: Record<string, string> = {
  owner: "Everything, including members and ownership",
  admin: "Everything except changing owners",
  member: "Reads and sends mail. Cannot manage keys, webhooks, domains or members",
};

function Members({ editable }: { editable: boolean }) {
  const api = useApi();
  const { session } = useSession();
  const { data, mutate, isLoading } = useApiData<{ members: Member[] }>("/v0/members");
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<Member["role"]>("member");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Members</CardTitle>
        <CardDescription>People who can sign in to this organization. Add someone by the username they signed up with.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {editable ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await api("/v0/members", { method: "POST", body: { username: username.trim(), role } });
                toast.success(`Added ${username.trim()}`);
                setUsername("");
                mutate();
              } catch (err) {
                toastError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="min-w-48 flex-1 space-y-1.5">
              <Label htmlFor="member-username">Username</Label>
              <Input id="member-username" value={username} onChange={(e) => setUsername(e.target.value)} required autoCapitalize="none" />
            </div>
            <div className="space-y-1.5">
              <Label>Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as Member["role"])}>
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["member", "admin", "owner"] as const).map((r) => (
                    <SelectItem key={r} value={r} className="capitalize">
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? <Loader2Icon className="animate-spin" /> : <UserPlusIcon />}
              Add
            </Button>
          </form>
        ) : null}
        {isLoading ? (
          <TableSkeleton columns={["User", "Role", "Joined", ""]} rows={3} bordered={false} />
        ) : !data?.members.length ? (
          <p className="text-sm text-muted-foreground">No members yet. This organization is only reached with API keys.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.members.map((m) => {
                const self = m.user_id === session?.user?.user_id;
                return (
                  <TableRow key={m.user_id}>
                    <TableCell>
                      <p className="font-medium">
                        {m.username}
                        {self ? <span className="ml-1.5 text-xs text-muted-foreground">(you)</span> : null}
                      </p>
                      {m.email ? <p className="text-xs text-muted-foreground">{m.email}</p> : null}
                    </TableCell>
                    <TableCell>
                      {editable ? (
                        <Select
                          value={m.role}
                          onValueChange={async (v) => {
                            try {
                              await api(`/v0/members/${m.user_id}`, { method: "PATCH", body: { role: v } });
                              mutate();
                            } catch (err) {
                              toastError(err);
                            }
                          }}
                        >
                          <SelectTrigger className="h-8 w-28" title={ROLE_HELP[m.role]}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(["owner", "admin", "member"] as const).map((r) => (
                              <SelectItem key={r} value={r} className="capitalize">
                                {r}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className="capitalize" title={ROLE_HELP[m.role]}>
                          {m.role}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{timeAgo(m.joined_at)}</TableCell>
                    <TableCell>
                      {editable || self ? (
                        <ConfirmDelete
                          title={self ? "Leave this organization?" : `Remove ${m.username}?`}
                          description={self ? "You lose access until someone adds you back." : "They lose access to this organization. Their account is kept."}
                          confirmLabel={self ? "Leave" : "Remove"}
                          onConfirm={async () => {
                            await api(`/v0/members/${m.user_id}`, { method: "DELETE" });
                            mutate();
                          }}
                          trigger={
                            <Button variant="ghost" size="icon-sm" aria-label={self ? "Leave" : `Remove ${m.username}`} className="text-muted-foreground hover:text-destructive">
                              <Trash2Icon />
                            </Button>
                          }
                        />
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function NewOrganization({ autoFocus }: { autoFocus: boolean }) {
  const { session, switchOrg } = useSession();
  const { mutate } = useMe();
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New organization</CardTitle>
        <CardDescription>A separate workspace with its own domains, inboxes, keys and webhooks. You become its owner. New organizations start on the free plan.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!session) return;
            setBusy(true);
            try {
              const o = await request<{ organization_id: string }>(session, "/auth/organizations", { method: "POST", body: { name: name.trim() } });
              await mutate();
              switchOrg(o.organization_id);
              toast.success(`Created ${name.trim()}`);
              setName("");
              router.push("/overview");
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="new-org">Name</Label>
            <Input id="new-org" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus={autoFocus} />
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? <Loader2Icon className="animate-spin" /> : <PlusIcon />}
            Create
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function ChangePassword() {
  const api = useApi();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Your password</CardTitle>
        <CardDescription>Changing it signs you out everywhere else.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await api("/auth/password", { method: "POST", body: { current_password: current, new_password: next } });
              toast.success("Password changed");
              setCurrent("");
              setNext("");
            } catch (err) {
              toastError(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="min-w-44 flex-1 space-y-1.5">
            <Label htmlFor="pw-current">Current password</Label>
            <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </div>
          <div className="min-w-44 flex-1 space-y-1.5">
            <Label htmlFor="pw-new">New password</Label>
            <Input id="pw-new" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? <Loader2Icon className="animate-spin" /> : null}
            Change
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Settings() {
  const { session } = useSession();
  const role = useRole();
  const search = useSearchParams();
  const { data: org, mutate } = useApiData<Organization>("/v0/organizations");
  const { mutate: refreshMe } = useMe();
  const user = isUserSession(session);
  const editable = canManage(role);
  return (
    <div className="space-y-6">
      <PageHeader title="Organization" description="Settings, members and your account." />
      {org ? (
        <OrgDetails
          key={`${org.organization_id}:${org.name}:${org.contact_email}`}
          org={org}
          editable={editable}
          onSaved={() => {
            mutate();
            refreshMe();
          }}
        />
      ) : (
        <Skeleton className="h-40 w-full" />
      )}
      {user ? <Members editable={editable} /> : null}
      {user ? <NewOrganization autoFocus={search.get("new") === "1"} /> : null}
      {user ? <ChangePassword /> : null}
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <Settings />
    </Suspense>
  );
}
