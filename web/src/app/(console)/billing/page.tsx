"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckIcon, CreditCardIcon, ExternalLinkIcon, Loader2Icon, MinusIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { CardsSkeleton } from "@/components/loading";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDelete, PageHeader, toastError } from "@/components/common";
import { canManage, useApi, useApiData, useRole } from "@/components/session";
import type { AddonKey, Billing, PlanLimitValues } from "@/lib/types";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;
const num = (n: number | null) => (n === null ? "Unlimited" : n.toLocaleString("en-US"));
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
const planName = (b: Billing, plan: string | null) =>
  plan ? (b.plans.find((p) => p.plan === plan)?.name ?? plan.charAt(0).toUpperCase() + plan.slice(1)) : "—";

/** One usage bar. Unlimited ones are not shown: there is nothing to run out of. */
function Meter({ label, used, limit, format = (n: number) => n.toLocaleString("en-US") }: { label: string; used: number; limit: number | null; format?: (n: number) => string }) {
  if (limit === null) return null;
  const pct = limit ? Math.min(100, (used / limit) * 100) : 100;
  const full = used >= limit;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono text-[12.5px]">
          {format(used)} <span className="text-muted-foreground">/ {format(limit)}</span>
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full transition-[width]", full ? "bg-destructive" : pct > 80 ? "bg-amber-500" : "bg-brand")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function PlanFeatures({ l }: { l: PlanLimitValues }) {
  const rows = [
    `${num(l.inboxes)} inboxes`,
    `${num(l.domains)} custom domains`,
    l.monthlySend === null ? `${num(l.dailySend)} emails a day` : `${num(l.monthlySend)} emails a month`,
    l.monthlySend === null ? "No monthly cap" : `Up to ${num(l.dailySend)} a day`,
    `${l.storageGb === null ? "Unlimited" : `${l.storageGb} GB`} storage`,
    "Unlimited receiving",
  ];
  return (
    <ul className="space-y-1.5 text-sm">
      {rows.map((r) => (
        <li key={r} className="flex items-start gap-2">
          <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-brand" />
          <span>{r}</span>
        </li>
      ))}
    </ul>
  );
}

function Stepper({ value, max, onChange, disabled }: { value: number; max: number; onChange: (n: number) => void; disabled?: boolean }) {
  return (
    <div className="inline-flex items-center rounded-md border">
      <Button type="button" variant="ghost" size="icon" className="size-8" disabled={disabled || value <= 0} onClick={() => onChange(value - 1)} aria-label="Fewer">
        <MinusIcon />
      </Button>
      <span className="w-10 text-center font-mono text-sm">{value}</span>
      <Button type="button" variant="ghost" size="icon" className="size-8" disabled={disabled || value >= max} onClick={() => onChange(value + 1)} aria-label="More">
        <PlusIcon />
      </Button>
    </div>
  );
}

function BillingView() {
  const api = useApi();
  const router = useRouter();
  const search = useSearchParams();
  const role = useRole();
  const editable = canManage(role);
  const { data: b, mutate, error } = useApiData<Billing>("/v0/billing");
  const [busy, setBusy] = useState<string | null>(null);
  const [addons, setAddons] = useState<Partial<Record<AddonKey, number>> | null>(null);
  const returned = useRef(false);

  // Back from Dodo's checkout: apply the new plan now rather than waiting for the webhook.
  useEffect(() => {
    if (returned.current) return;
    const state = search.get("checkout");
    if (!state) return;
    returned.current = true;
    const subscriptionId = search.get("subscription_id");
    router.replace("/billing");
    if (state === "cancelled") {
      toast("Checkout cancelled. Nothing was charged.");
      return;
    }
    if (search.get("status") === "failed") {
      toast.error("The payment did not go through", { description: "Nothing changed. Try again or use another card." });
      return;
    }
    api<Billing>("/v0/billing/refresh", { method: "POST", body: subscriptionId ? { subscription_id: subscriptionId } : {} })
      .then((next) => {
        mutate(next, { revalidate: false });
        toast.success(next.plan === "free" ? "Payment received. Your plan updates in a moment." : `You're on ${planName(next, next.plan)}`);
        // The webhook may land a few seconds later.
        if (next.plan === "free") setTimeout(() => mutate(), 5000);
      })
      .catch(toastError);
  }, [search, router, api, mutate]);

  // From the pricing page: start the checkout for the plan that was picked.
  const wanted = search.get("plan");
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || started.current || !b || !editable) return;
    started.current = true;
    router.replace("/billing");
    const live = !!b.subscription && ["active", "on_hold", "past_due", "paused"].includes(b.subscription.status ?? "");
    if (!b.self_serve || !b.available || live || b.subscription?.plan === wanted || !b.plans.some((p) => p.plan === wanted)) return;
    const t = toast.loading("Opening checkout…");
    api<{ checkout_url?: string }>("/v0/billing/checkout", { method: "POST", body: { plan: wanted } })
      .then((r) => {
        if (r.checkout_url) window.location.href = r.checkout_url;
        else mutate();
      })
      .catch((e) => {
        toast.dismiss(t);
        toastError(e);
      });
  }, [wanted, b, editable, router, api, mutate]);

  if (error) return <p className="text-sm text-destructive">{error instanceof Error ? error.message : String(error)}</p>;
  if (!b) return <CardsSkeleton count={3} lines={3} />;

  const sub = b.subscription;
  const live = !!sub && ["active", "on_hold", "past_due", "paused"].includes(sub.status ?? "");
  const current = live ? sub!.addons : {};
  const chosen = addons ?? current;
  const addonsDirty = JSON.stringify(chosen) !== JSON.stringify(current);
  const currentPlan = b.plans.find((p) => p.plan === b.plan);

  const run = async (label: string, f: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await f();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const choose = (plan: string) =>
    run(plan, async () => {
      const r = await api<Billing & { checkout_url?: string }>("/v0/billing/checkout", { method: "POST", body: { plan, addons: cleanAddons(chosen) } });
      if (r.checkout_url) {
        window.location.href = r.checkout_url;
        return;
      }
      mutate(r, { revalidate: false });
      setAddons(null);
      toast.success(r.subscription?.scheduled_change ? `Switches to ${planName(r, r.subscription.scheduled_change.plan)} on ${day(r.subscription.scheduled_change.effective_at)}` : `You're on ${planName(r, r.plan)}`);
    });

  const saveAddons = () =>
    run("addons", async () => {
      const r = await api<Billing>("/v0/billing/checkout", { method: "POST", body: { plan: sub!.plan, addons: cleanAddons(chosen) } });
      mutate(r, { revalidate: false });
      setAddons(null);
      toast.success("Add-ons updated");
    });

  const portal = () =>
    run("portal", async () => {
      const r = await api<{ url: string }>("/v0/billing/portal", { method: "POST" });
      window.location.href = r.url;
    });

  const post = (label: string, path: string, method = "POST", done?: string) =>
    run(label, async () => {
      const r = await api<Billing>(path, { method });
      mutate(r, { revalidate: false });
      if (done) toast.success(done);
    });

  const addonTotal = b.addons.reduce((n, a) => n + a.price_cents * (chosen[a.key] ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Billing" description="Your plan, what it allows, and what you've used." />

      {sub && ["on_hold", "past_due"].includes(sub.status ?? "") ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          <p className="font-medium text-destructive">Your last payment failed.</p>
          <p className="mt-0.5 text-muted-foreground">
            Update your card to keep {planName(b, sub.plan)}. {sub.grace_ends_at ? `After ${day(sub.grace_ends_at)} the organization moves to the free limits.` : ""}
          </p>
          {editable ? (
            <Button size="sm" className="mt-2" onClick={portal} disabled={busy !== null}>
              {busy === "portal" ? <Loader2Icon className="animate-spin" /> : <CreditCardIcon />}
              Update card
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <Card>
          <CardHeader>
            <CardDescription>Current plan</CardDescription>
            <CardTitle className="flex items-center gap-2 text-2xl">
              {b.plan === "free" ? "Free" : planName(b, b.plan)}
              {sub?.cancel_at_period_end && live ? <Badge variant="outline">Ends {day(sub.current_period_end)}</Badge> : null}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {live && sub ? (
              <div className="space-y-1 text-muted-foreground">
                <p>
                  <span className="font-mono text-foreground">{money(sub.monthly_cents ?? 0)}</span> a month
                  {sub.current_period_end ? (sub.cancel_at_period_end ? `, paid until ${day(sub.current_period_end)}` : `, renews ${day(sub.current_period_end)}`) : ""}
                </p>
                {sub.scheduled_change ? (
                  <p>
                    Switches to <span className="text-foreground">{planName(b, sub.scheduled_change.plan)}</span> on {day(sub.scheduled_change.effective_at ?? sub.current_period_end)}.{" "}
                    {editable ? (
                      <button className="text-brand underline-offset-2 hover:underline" disabled={busy !== null} onClick={() => post("keep", "/v0/billing/scheduled-change", "DELETE", "Change cancelled")}>
                        Keep {planName(b, sub.plan)}
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </div>
            ) : b.self_serve ? (
              <p className="text-muted-foreground">Pick a plan below to raise your limits. Paid plans are billed monthly and you can cancel any time.</p>
            ) : (
              <p className="text-muted-foreground">
                Your plan is managed by our team. To change it, write to <a className="text-brand hover:underline" href="mailto:hello@rabbitmail.cc">hello@rabbitmail.cc</a>.
              </p>
            )}
            {editable && sub?.status && sub.status !== "pending" && b.available ? (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={portal} disabled={busy !== null}>
                  {busy === "portal" ? <Loader2Icon className="animate-spin" /> : <ExternalLinkIcon />}
                  Invoices and card
                </Button>
                {live && sub.cancel_at_period_end ? (
                  <Button size="sm" onClick={() => post("resume", "/v0/billing/resume", "POST", "Your plan will renew")} disabled={busy !== null}>
                    {busy === "resume" ? <Loader2Icon className="animate-spin" /> : null}
                    Keep my plan
                  </Button>
                ) : live ? (
                  <ConfirmDelete
                    title="Cancel your plan?"
                    description={`You keep ${planName(b, sub.plan)} until ${day(sub.current_period_end)}. After that the organization moves to the free limits: ${num(b.free_limits.inboxes)} inboxes, ${num(b.free_limits.domains)} domain and ${num(b.free_limits.dailySend)} emails a day. Nothing is deleted.`}
                    confirmLabel="Cancel plan"
                    onConfirm={() => post("cancel", "/v0/billing/cancel", "POST", "Your plan will end at the end of the paid month")}
                    trigger={
                      <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy !== null}>
                        Cancel plan
                      </Button>
                    }
                  />
                ) : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Usage</CardTitle>
            <CardDescription>Sends reset on a rolling day and on the 1st of each month. Receiving is unlimited.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Meter label="Inboxes" used={b.usage.inboxes} limit={b.limits.inboxes} />
            <Meter label="Custom domains" used={b.usage.domains} limit={b.limits.domains} />
            <Meter label="Emails today" used={b.usage.sends_today} limit={b.limits.dailySend} />
            <Meter label="Emails this month" used={b.usage.sends_month} limit={b.limits.monthlySend} />
            <Meter
              label="Storage"
              used={b.usage.storage_bytes}
              limit={b.limits.storageGb === null ? null : b.limits.storageGb * 1024 ** 3}
              format={(n) => bytes(n)}
            />
          </CardContent>
        </Card>
      </div>

      {b.self_serve ? (
        <>
          <div>
            <h2 className="mb-3 text-base font-semibold">Plans</h2>
            {!b.available ? (
              <p className="mb-3 text-sm text-muted-foreground">
                Online payments are being set up. To change your plan now, write to <a className="text-brand hover:underline" href="mailto:hello@rabbitmail.cc">hello@rabbitmail.cc</a>.
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              {b.plans.map((p) => {
                const isCurrent = live && sub?.plan === p.plan;
                const cheaper = live && currentPlan ? p.price_cents < currentPlan.price_cents : false;
                return (
                  <Card key={p.plan} className={cn("flex flex-col", isCurrent && "ring-2 ring-brand")}>
                    <CardHeader>
                      <CardTitle className="flex items-center justify-between text-base">
                        {p.name}
                        {isCurrent ? <Badge>Current</Badge> : p.plan === "pro" ? <Badge variant="outline">Popular</Badge> : null}
                      </CardTitle>
                      <p className="font-heading text-3xl font-bold tracking-tight">
                        {money(p.price_cents)}
                        <span className="text-sm font-normal text-muted-foreground"> / month</span>
                      </p>
                    </CardHeader>
                    <CardContent className="flex flex-1 flex-col justify-between gap-4">
                      <PlanFeatures l={p.limits} />
                      {editable ? (
                        <Button
                          variant={isCurrent ? "outline" : cheaper ? "outline" : "default"}
                          disabled={isCurrent || busy !== null || !b.available}
                          onClick={() => choose(p.plan)}
                        >
                          {busy === p.plan ? <Loader2Icon className="animate-spin" /> : null}
                          {isCurrent ? "Current plan" : !live ? "Choose" : cheaper ? "Downgrade" : "Upgrade"}
                        </Button>
                      ) : null}
                    </CardContent>
                  </Card>
                );
              })}
              <Card className="flex flex-col">
                <CardHeader>
                  <CardTitle className="text-base">Enterprise</CardTitle>
                  <p className="font-heading text-3xl font-bold tracking-tight">Custom</p>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col justify-between gap-4">
                  <ul className="space-y-1.5 text-sm">
                    {["Volume you agree with us", "Dedicated sending IP", "Higher sending rates", "Priority support"].map((r) => (
                      <li key={r} className="flex items-start gap-2">
                        <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-brand" />
                        <span>{r}</span>
                      </li>
                    ))}
                  </ul>
                  <Button variant="outline" asChild>
                    <a href="mailto:hello@rabbitmail.cc?subject=RabbitMail%20Enterprise">Talk to us</a>
                  </Button>
                </CardContent>
              </Card>
            </div>
            {live ? <p className="mt-2 text-xs text-muted-foreground">Upgrades apply now and you pay the difference for the rest of the month. Downgrades apply at your next bill.</p> : null}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Add-ons</CardTitle>
              <CardDescription>
                {live ? "Add to your plan any time. Changes apply now, charged for the rest of the month." : "Pick add-ons, then choose a plan. They're added to the same monthly bill."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {b.addons.map((a) => (
                <div key={a.key} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3 last:border-0 last:pb-0">
                  <div>
                    <p className="text-sm font-medium">{a.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {a.description}. {money(a.price_cents)} a month each.
                    </p>
                  </div>
                  <Stepper
                    value={chosen[a.key] ?? 0}
                    max={a.max}
                    disabled={!editable || busy !== null || !b.available}
                    onChange={(n) => setAddons({ ...chosen, [a.key]: n })}
                  />
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-sm text-muted-foreground">
                  Add-ons: <span className="font-mono text-foreground">{money(addonTotal)}</span> a month
                </p>
                {live && editable ? (
                  <div className="flex gap-2">
                    {addonsDirty ? (
                      <Button variant="ghost" size="sm" onClick={() => setAddons(null)} disabled={busy !== null}>
                        Reset
                      </Button>
                    ) : null}
                    <Button size="sm" onClick={saveAddons} disabled={!addonsDirty || busy !== null}>
                      {busy === "addons" ? <Loader2Icon className="animate-spin" /> : null}
                      Update add-ons
                    </Button>
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function cleanAddons(a: Partial<Record<AddonKey, number>>) {
  return Object.fromEntries(Object.entries(a).filter(([, n]) => (n ?? 0) > 0));
}

export default function BillingPage() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <BillingView />
    </Suspense>
  );
}
