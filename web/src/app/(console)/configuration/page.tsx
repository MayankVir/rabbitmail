"use client";

import { useCallback, useState } from "react";
import { LockKeyholeIcon, Loader2Icon, SaveIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader, toastError } from "@/components/common";
import { useApiData, useRole, useSession } from "@/components/session";
import { request } from "@/lib/api";
import type { Organization, PlanLimits } from "@/lib/types";
import { timeAgo } from "@/lib/format";

type Field = Exclude<keyof PlanLimits, "plan" | "updated_at">;
type Draft = Record<string, Record<Field, string>>;

const FIELDS: { key: Field; label: string; hint: string; required?: boolean }[] = [
  { key: "dailySend", label: "Emails / day", hint: "Per organization, rolling 24 hours" },
  { key: "monthlySend", label: "Emails / month", hint: "Per organization, calendar month" },
  { key: "sendPerSecond", label: "Emails / second", hint: "Per organization. Over it, sends get a 429" },
  { key: "domains", label: "Domains", hint: "Custom domains per organization" },
  { key: "inboxes", label: "Inboxes (total)", hint: "Across all domains" },
  { key: "inboxesPerDomain", label: "Inboxes / domain", hint: "On any single domain" },
  { key: "pods", label: "Pods", hint: "Per organization" },
  { key: "apiRps", label: "API requests / second", hint: "Per organization. Required", required: true },
  { key: "storageGb", label: "Storage (GB)", hint: "Stored mail. Over it, sends are refused" },
];

const toDraft = (plans: PlanLimits[]): Draft =>
  Object.fromEntries(plans.map((p) => [p.plan, Object.fromEntries(FIELDS.map((f) => [f.key, p[f.key] === null ? "" : String(p[f.key])]))])) as Draft;

export default function ConfigurationPage() {
  const { session } = useSession();
  const { data: org } = useApiData<Organization>("/v0/organizations");
  const [token, setToken] = useState("");
  const [input, setInput] = useState("");
  const role = useRole();
  // A signed-in superadmin's session works on admin routes, so no token is needed.
  const { data: saData, mutate: saMutate } = useApiData<{ plans: PlanLimits[] }>(role === "superadmin" ? "/admin/limits" : null);
  const [loaded, setPlans] = useState<PlanLimits[] | null>(null);
  const [edits, setDraft] = useState<Draft>({});
  const plans = loaded ?? saData?.plans ?? null;
  const draft: Draft = Object.keys(edits).length ? edits : plans ? toDraft(plans) : {};
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    async (t: string) => {
      if (!session) return;
      setLoading(true);
      try {
        const r = await request<{ plans: PlanLimits[] }>({ baseUrl: session.baseUrl, apiKey: t }, "/admin/limits");
        setPlans(r.plans);
        setDraft(toDraft(r.plans));
        setToken(t);
      } catch (err) {
        setToken("");
        setPlans(null);
        toastError(err);
      } finally {
        setLoading(false);
      }
    },
    [session],
  );

  const dirtyPlans = (plans ?? []).filter((p) => FIELDS.some((f) => draft[p.plan]?.[f.key] !== (p[f.key] === null ? "" : String(p[f.key]))));

  async function save() {
    if (!session) return;
    const body: Record<string, Record<string, number | null>> = {};
    for (const p of dirtyPlans) {
      body[p.plan] = {};
      for (const f of FIELDS) {
        const raw = draft[p.plan][f.key].trim();
        if (raw === "") {
          if (f.required) return toast.error(`${f.label} is required for ${p.plan}`);
          body[p.plan][f.key] = null;
        } else {
          const n = Number(raw);
          if (!Number.isInteger(n) || n < 0) return toast.error(`${f.label} for ${p.plan} must be a whole number`);
          body[p.plan][f.key] = n;
        }
      }
    }
    setSaving(true);
    try {
      const r = await request<{ plans: PlanLimits[] }>({ baseUrl: session.baseUrl, apiKey: token || session.apiKey }, "/admin/limits", { method: "PATCH", body: { plans: body } });
      setPlans(r.plans);
      setDraft(toDraft(r.plans));
      saMutate(r, { revalidate: false });
      toast.success("Limits saved. They apply immediately.");
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Configuration"
        description="Limits for each plan. Leave a box empty for no limit. These are our own limits, kept below the platform-wide sending quotas."
        actions={
          plans ? (
            <Button size="sm" disabled={!dirtyPlans.length || saving} onClick={save}>
              {saving ? <Loader2Icon className="animate-spin" /> : <SaveIcon />}
              Save changes
            </Button>
          ) : null
        }
      />

      {!plans ? (
        loading || role === "superadmin" ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <Card className="max-w-lg">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <LockKeyholeIcon className="size-4" /> Admin token
              </CardTitle>
              <CardDescription>
                Limits apply to every customer, so only the platform admin token can view or change them. It is held in memory only, so you enter it again after a reload.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void load(input.trim());
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="admin-token">RM_ADMIN_TOKEN</Label>
                  <Input id="admin-token" type="password" value={input} onChange={(e) => setInput(e.target.value)} className="font-mono" autoComplete="off" required />
                </div>
                <Button type="submit" size="sm">
                  Unlock
                </Button>
              </form>
            </CardContent>
          </Card>
        )
      ) : (
        <Card>
          <CardContent className="pt-6">
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Plan</TableHead>
                    {FIELDS.map((f) => (
                      <TableHead key={f.key} className="min-w-32 whitespace-normal align-bottom" title={f.hint}>
                        {f.label}
                      </TableHead>
                    ))}
                    <TableHead>Saved</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plans.map((p) => (
                    <TableRow key={p.plan}>
                      <TableCell className="whitespace-nowrap font-medium">
                        {p.plan}
                        {org?.plan === p.plan ? <Badge className="ml-2">your plan</Badge> : null}
                      </TableCell>
                      {FIELDS.map((f) => (
                        <TableCell key={f.key}>
                          <Input
                            type="number"
                            min={f.required ? 1 : 0}
                            inputMode="numeric"
                            aria-label={`${p.plan} ${f.label}`}
                            placeholder={f.required ? "" : "No limit"}
                            value={draft[p.plan]?.[f.key] ?? ""}
                            onChange={(e) => setDraft({ ...draft, [p.plan]: { ...draft[p.plan], [f.key]: e.target.value } })}
                            className="h-8 w-28 font-mono"
                          />
                        </TableCell>
                      ))}
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{p.updated_at ? timeAgo(p.updated_at) : "defaults"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
              <li>Changes apply immediately to new requests. Nothing already created is removed if you lower a limit.</li>
              <li>The platform has its own daily and per-second sending quotas, shared by every organization, whatever is set here.</li>
              <li>Move an organization between plans on the All organizations page.</li>
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
