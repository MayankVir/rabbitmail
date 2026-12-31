/**
 * Billing through Dodo Payments.
 *
 * - Every organization starts on free. Buying a plan goes through Dodo's hosted checkout.
 * - Dodo tells us about subscriptions by webhook. We never trust the payload's order: each event
 *   makes us fetch the subscription and apply its current state.
 * - organizations.plan is what every limit reads. Billing sets it only for self-serve plans, so an
 *   organization we put on enterprise by hand is never moved by a webhook.
 * - A failed renewal keeps the plan for GRACE_DAYS, then drops the organization to free.
 */
import type { Services } from "../../lib/services";
import type { Auth, OrgRow } from "../auth";
import { ApiError, badRequest, forbidden, notFound } from "../../lib/errors";
import { parse, z } from "../../lib/validate";
import { open, seal } from "../../lib/secretBox";
import { planOf } from "../orgs";
import { ADDONS, PAID_PLANS, cleanAddons, monthlyCents, paidPlan, type AddonKey } from "./catalog";
import { dodo, providerError, verifyWebhook, type DodoConfig } from "./dodo";
import { invalidateAuth } from "../auth";
import { cached, orgReadKey } from "../../lib/cache";

export const GRACE_DAYS = 7;
/** Statuses where the subscription still exists and can be changed. */
const LIVE = new Set(["active", "on_hold", "past_due", "paused"]);
/** Statuses that mean the subscription is over. */
const ENDED = new Set(["cancelled", "expired", "failed"]);
/** Plans billing may set or take away. */
const SELF_SERVE = new Set(["free", ...PAID_PLANS.map((p) => p.plan)]);

interface BillingOrg extends OrgRow {
  billing_customer_id: string | null;
  billing_subscription_id: string | null;
  billing_status: string | null;
  billing_status_at: string | null;
  billing_plan: string | null;
  billing_period_end: string | null;
  billing_cancel_at_period_end: boolean;
  billing_addons: Record<string, number>;
  billing_scheduled: { plan: string | null; addons: Record<string, number>; effective_at: string | null } | null;
  staging_for?: string | null;
}

function requireConfig(s: Services): DodoConfig {
  const cfg = s.config.billing;
  if (!cfg) throw new ApiError(503, "billing_unavailable", "Billing is not set up yet", "Contact support to change your plan.");
  return cfg;
}

async function loadOrg(s: Services, orgId: string) {
  const o = await s.db.one<BillingOrg>("SELECT * FROM organizations WHERE id = $1::uuid", [orgId]);
  if (!o) throw notFound("Organization");
  return o;
}

/* ---------------- catalog in Dodo ---------------- */

type Catalog = Map<string, { dodo_id: string; price_cents: number }>;

async function readCatalog(s: Services, mode: string): Promise<Catalog> {
  const rows = await s.db.query<{ key: string; dodo_id: string; price_cents: number }>("SELECT key, dodo_id, price_cents FROM billing_catalog WHERE mode = $1", [mode]);
  return new Map(rows.map((r) => [r.key, { dodo_id: r.dodo_id, price_cents: Number(r.price_cents) }]));
}

async function saveCatalog(s: Services, mode: string, key: string, id: string, cents: number) {
  await s.db.exec(
    `INSERT INTO billing_catalog (mode, key, dodo_id, price_cents) VALUES ($1, $2, $3, $4)
     ON CONFLICT (mode, key) DO UPDATE SET dodo_id = EXCLUDED.dodo_id, price_cents = EXCLUDED.price_cents, updated_at = now()`,
    [mode, key, id, cents],
  );
}

const recurringPrice = (cents: number) => ({
  type: "recurring_price",
  currency: "USD",
  price: cents,
  purchasing_power_parity: false,
  payment_frequency_count: 1,
  payment_frequency_interval: "Month",
  // How long a subscription lasts in total, not the billing period.
  subscription_period_count: 20,
  subscription_period_interval: "Year",
  trial_period_days: 0,
  tax_inclusive: false,
});

/**
 * Make sure every plan and add-on exists in Dodo, and the webhook is registered.
 * `force` also pushes current prices and add-on lists to products that already exist.
 */
export async function syncCatalog(s: Services, opts: { force?: boolean } = {}) {
  const cfg = requireConfig(s);
  const have = await readCatalog(s, cfg.mode);
  const created: string[] = [];
  const updated: string[] = [];
  for (const a of ADDONS) {
    const key = `addon:${a.key}`;
    const row = have.get(key);
    if (!row) {
      const r = await dodo<{ id: string }>(s, cfg, "POST", "/addons", {
        name: a.name,
        description: a.description,
        currency: "USD",
        tax_category: "saas",
        price: a.priceCents,
      });
      await saveCatalog(s, cfg.mode, key, r.id, a.priceCents);
      have.set(key, { dodo_id: r.id, price_cents: a.priceCents });
      created.push(key);
    } else if (opts.force || row.price_cents !== a.priceCents) {
      await dodo(s, cfg, "PATCH", `/addons/${row.dodo_id}`, { name: a.name, description: a.description, price: a.priceCents, currency: "USD" });
      await saveCatalog(s, cfg.mode, key, row.dodo_id, a.priceCents);
      updated.push(key);
    }
  }
  const addonIds = ADDONS.map((a) => have.get(`addon:${a.key}`)!.dodo_id);
  for (const p of PAID_PLANS) {
    const key = `plan:${p.plan}`;
    const row = have.get(key);
    const body = {
      name: `RabbitMail ${p.name}`,
      description: `RabbitMail ${p.name} plan, billed monthly.`,
      tax_category: "saas",
      price: recurringPrice(p.priceCents),
      addons: addonIds,
      metadata: { rabbitmail_plan: p.plan },
    };
    if (!row) {
      const r = await dodo<{ product_id: string }>(s, cfg, "POST", "/products", body);
      await saveCatalog(s, cfg.mode, key, r.product_id, p.priceCents);
      created.push(key);
    } else if (opts.force || row.price_cents !== p.priceCents) {
      await dodo(s, cfg, "PATCH", `/products/${row.dodo_id}`, body);
      await saveCatalog(s, cfg.mode, key, row.dodo_id, p.priceCents);
      updated.push(key);
    }
  }
  const webhook = await ensureWebhook(s, cfg);
  return { mode: cfg.mode, created, updated, webhook_url: webhook.url };
}

async function ensureWebhook(s: Services, cfg: DodoConfig) {
  const row = await s.db.one<{ webhook_id: string; webhook_url: string }>("SELECT webhook_id, webhook_url FROM billing_settings WHERE mode = $1", [cfg.mode]);
  if (row && row.webhook_url === cfg.webhookUrl) return { id: row.webhook_id, url: row.webhook_url };
  const w = await dodo<{ id: string }>(s, cfg, "POST", "/webhooks", { url: cfg.webhookUrl, description: "RabbitMail billing" });
  const { secret } = await dodo<{ secret: string }>(s, cfg, "GET", `/webhooks/${w.id}/secret`);
  await s.db.exec(
    `INSERT INTO billing_settings (mode, webhook_id, webhook_url, webhook_secret) VALUES ($1, $2, $3, $4)
     ON CONFLICT (mode) DO UPDATE SET webhook_id = EXCLUDED.webhook_id, webhook_url = EXCLUDED.webhook_url,
       webhook_secret = EXCLUDED.webhook_secret, updated_at = now()`,
    [cfg.mode, w.id, cfg.webhookUrl, seal(secret)],
  );
  if (row) await dodo(s, cfg, "DELETE", `/webhooks/${row.webhook_id}`).catch(() => undefined);
  return { id: w.id, url: cfg.webhookUrl };
}

/** Catalog ids for a checkout or plan change, creating anything missing first. */
async function catalogFor(s: Services, cfg: DodoConfig): Promise<Catalog> {
  let c = await readCatalog(s, cfg.mode);
  const complete = PAID_PLANS.every((p) => c.has(`plan:${p.plan}`)) && ADDONS.every((a) => c.has(`addon:${a.key}`));
  const hook = await s.db.one("SELECT 1 AS ok FROM billing_settings WHERE mode = $1 AND webhook_url = $2", [cfg.mode, cfg.webhookUrl]);
  if (!complete || !hook) {
    await syncCatalog(s);
    c = await readCatalog(s, cfg.mode);
  }
  return c;
}

const addonCart = (c: Catalog, addons: Partial<Record<AddonKey, number>>) =>
  ADDONS.filter((a) => (addons[a.key] ?? 0) > 0).map((a) => ({ addon_id: c.get(`addon:${a.key}`)!.dodo_id, quantity: addons[a.key]! }));

/* ---------------- reading state ---------------- */

/** Counts for the billing page and the sidebar's usage card; cached briefly (see lib/cache). */
function usage(s: Services, orgId: string) {
  return cached(s, orgReadKey(orgId, "billing-usage"), 30_000, () => loadUsage(s, orgId));
}

async function loadUsage(s: Services, orgId: string) {
  const now = s.now();
  const u = await s.db.one<any>(
    `SELECT (SELECT count(*) FROM inboxes WHERE org_id = $1::uuid)::int AS inboxes,
            (SELECT count(*) FROM domains WHERE org_id = $1::uuid)::int AS domains,
            (SELECT count(*) FROM pods WHERE org_id = $1::uuid)::int AS pods,
            (SELECT coalesce(sum(count) FILTER (WHERE created_at > $2::timestamptz - interval '1 day'), 0)::int
               FROM events WHERE org_id = $1::uuid AND event_type = 'message.sent'
                AND created_at >= least(date_trunc('month', $2::timestamptz), $2::timestamptz - interval '1 day')) AS sends_today,
            (SELECT coalesce(sum(count), 0)::int
               FROM events WHERE org_id = $1::uuid AND event_type = 'message.sent'
                AND created_at >= date_trunc('month', $2::timestamptz)) AS sends_month`,
    [orgId, now],
  );
  return { ...u, storage_bytes: await storageBytes(s, orgId) };
}

/** Stored mail for an organization, from the latest usage snapshot (counting live is slow for big ones). */
export async function storageBytes(s: Services, orgId: string): Promise<number> {
  const snap = await s.db.one<{ value: string }>(
    `SELECT value::text FROM usage_snapshots WHERE scope_type = 'org' AND scope_id = $1::uuid AND metric = 'storage_bytes'
      ORDER BY taken_at DESC LIMIT 1`,
    [orgId],
  );
  if (snap) return Number(snap.value);
  const live = await s.db.one<{ n: string }>("SELECT coalesce(sum(size_bytes), 0)::text AS n FROM messages WHERE org_id = $1::uuid", [orgId]);
  return Number(live?.n ?? 0);
}

function planCatalog(s: Services) {
  return PAID_PLANS.map((p) => ({ plan: p.plan, name: p.name, price_cents: p.priceCents, limits: planOf(s, p.plan) }));
}

/** GET /v0/billing: the plan, what it allows, what is used, and the subscription. */
export async function getBilling(s: Services, a: Auth) {
  const o = await loadOrg(s, a.orgId);
  const self = SELF_SERVE.has(o.plan);
  return {
    plan: o.plan,
    self_serve: self,
    available: !!s.config.billing,
    limits: planOf(s, o),
    usage: await usage(s, o.id),
    subscription: o.billing_subscription_id
      ? {
          status: o.billing_status,
          plan: o.billing_plan,
          addons: cleanAddons(o.billing_addons),
          monthly_cents: o.billing_plan ? monthlyCents(o.billing_plan, o.billing_addons) : null,
          current_period_end: o.billing_period_end,
          cancel_at_period_end: o.billing_cancel_at_period_end,
          scheduled_change: o.billing_scheduled,
          grace_ends_at:
            o.billing_status && ["on_hold", "past_due"].includes(o.billing_status) && o.billing_status_at
              ? new Date(new Date(o.billing_status_at).getTime() + GRACE_DAYS * 86400_000).toISOString()
              : null,
        }
      : null,
    plans: planCatalog(s),
    addons: ADDONS.map((x) => ({ key: x.key, name: x.name, description: x.description, price_cents: x.priceCents, max: x.max })),
    free_limits: planOf(s, "free"),
  };
}

/* ---------------- changing the subscription ---------------- */

const ChangeInput = z.object({
  plan: z.string(),
  addons: z.record(z.string(), z.number().int().min(0).max(1000)).optional(),
});

function managerOnly(a: Auth) {
  if (a.user && !a.user.isSuperadmin && a.user.role === "member") throw forbidden("forbidden", "Only owners and admins can change billing");
}

/**
 * POST /v0/billing/checkout: buy a plan, or change the plan / add-ons of the current subscription.
 * Returns { checkout_url } when the customer must pay on Dodo's page, else the new billing state.
 */
export async function checkout(s: Services, a: Auth, body: unknown) {
  managerOnly(a);
  const cfg = requireConfig(s);
  const input = parse(ChangeInput, body);
  const target = paidPlan(input.plan);
  if (!target) throw badRequest(`Unknown plan: ${input.plan}`, `Plans are: ${PAID_PLANS.map((p) => p.plan).join(", ")}.`);
  const o = await loadOrg(s, a.orgId);
  if (!SELF_SERVE.has(o.plan)) throw forbidden("billing_managed", "Your plan is managed by our team", "Email us to change it.");
  if (o.staging_for) throw forbidden("billing_managed", "This organization cannot be billed");
  const catalog = await catalogFor(s, cfg);
  const productId = catalog.get(`plan:${target.plan}`)!.dodo_id;
  const addons = input.addons === undefined && o.billing_plan ? cleanAddons(o.billing_addons) : cleanAddons(input.addons);

  if (o.billing_subscription_id && o.billing_status && LIVE.has(o.billing_status)) {
    return changePlan(s, cfg, o, target.plan, productId, addons, catalog);
  }

  const email = await billingEmail(s, a, o);
  try {
    const session = await dodo<{ session_id: string; checkout_url: string }>(s, cfg, "POST", "/checkouts", {
      product_cart: [{ product_id: productId, quantity: 1, addons: addonCart(catalog, addons) }],
      ...(o.billing_customer_id
        ? { customer: { customer_id: o.billing_customer_id } }
        : email
          ? { customer: { email, name: o.name } }
          : {}),
      // Prices are in dollars; the customer can still switch currency on the page.
      billing_currency: "USD",
      return_url: `${cfg.consoleUrl}/billing?checkout=done`,
      cancel_url: `${cfg.consoleUrl}/billing?checkout=cancelled`,
      metadata: { org_id: o.id, plan: target.plan },
    });
    return { checkout_url: session.checkout_url };
  } catch (e) {
    providerError(e);
  }
}

async function billingEmail(s: Services, a: Auth, o: BillingOrg): Promise<string | null> {
  if (a.user) {
    const u = await s.db.one<{ email: string | null }>("SELECT email FROM users WHERE id = $1::uuid", [a.user.id]);
    if (u?.email) return u.email;
  }
  return o.contact_email ?? null;
}

async function changePlan(
  s: Services,
  cfg: DodoConfig,
  o: BillingOrg,
  plan: string,
  productId: string,
  addons: Partial<Record<AddonKey, number>>,
  catalog: Catalog,
) {
  const current = o.billing_plan ? monthlyCents(o.billing_plan, o.billing_addons) : 0;
  const next = monthlyCents(plan, addons);
  if (o.billing_plan === plan && JSON.stringify(cleanAddons(o.billing_addons)) === JSON.stringify(addons) && !o.billing_scheduled) {
    // Nothing to change, but undo a pending cancellation if there is one.
    if (o.billing_cancel_at_period_end) return resume(s, { orgId: o.id } as Auth);
    return getBillingFor(s, o.id);
  }
  // Paying more applies now, charged for the rest of the month. Paying less waits for the next bill.
  const upgrade = next >= current;
  try {
    if (o.billing_scheduled) await dodo(s, cfg, "DELETE", `/subscriptions/${o.billing_subscription_id}/change-plan/scheduled`).catch(() => undefined);
    await dodo(s, cfg, "POST", `/subscriptions/${o.billing_subscription_id}/change-plan`, {
      product_id: productId,
      quantity: 1,
      addons: addonCart(catalog, addons),
      proration_billing_mode: upgrade ? "prorated_immediately" : "do_not_bill",
      effective_at: upgrade ? "immediately" : "next_billing_date",
      on_payment_failure: "prevent_change",
    });
    if (o.billing_cancel_at_period_end) {
      await dodo(s, cfg, "PATCH", `/subscriptions/${o.billing_subscription_id}`, { cancel_at_next_billing_date: false });
    }
  } catch (e) {
    providerError(e);
  }
  await refreshSubscription(s, o.billing_subscription_id!);
  return getBillingFor(s, o.id);
}

const getBillingFor = (s: Services, orgId: string) => getBilling(s, { orgId } as Auth);

/** POST /v0/billing/cancel: stop at the end of the paid month. */
export async function cancel(s: Services, a: Auth) {
  managerOnly(a);
  return setCancel(s, a, true);
}

/** POST /v0/billing/resume: keep a subscription that was set to stop. */
export async function resume(s: Services, a: Auth) {
  managerOnly(a);
  return setCancel(s, a, false);
}

async function setCancel(s: Services, a: Auth, stop: boolean) {
  const cfg = requireConfig(s);
  const o = await loadOrg(s, a.orgId);
  if (!o.billing_subscription_id || !o.billing_status || !LIVE.has(o.billing_status)) throw badRequest("There is no subscription to change");
  try {
    await dodo(s, cfg, "PATCH", `/subscriptions/${o.billing_subscription_id}`, { cancel_at_next_billing_date: stop });
    if (stop && o.billing_scheduled) await dodo(s, cfg, "DELETE", `/subscriptions/${o.billing_subscription_id}/change-plan/scheduled`).catch(() => undefined);
  } catch (e) {
    providerError(e);
  }
  await refreshSubscription(s, o.billing_subscription_id);
  return getBillingFor(s, o.id);
}

/** DELETE /v0/billing/scheduled-change: keep the current plan instead of the waiting downgrade. */
export async function cancelScheduledChange(s: Services, a: Auth) {
  managerOnly(a);
  const cfg = requireConfig(s);
  const o = await loadOrg(s, a.orgId);
  if (!o.billing_subscription_id || !o.billing_scheduled) throw badRequest("No plan change is waiting");
  try {
    await dodo(s, cfg, "DELETE", `/subscriptions/${o.billing_subscription_id}/change-plan/scheduled`);
  } catch (e) {
    providerError(e);
  }
  await refreshSubscription(s, o.billing_subscription_id);
  return getBillingFor(s, o.id);
}

/** POST /v0/billing/portal: a link to Dodo's customer portal (card, invoices). */
export async function portal(s: Services, a: Auth) {
  managerOnly(a);
  const cfg = requireConfig(s);
  const o = await loadOrg(s, a.orgId);
  if (!o.billing_customer_id) throw badRequest("There is no billing account yet", "Choose a plan first.");
  try {
    const r = await dodo<{ link: string }>(
      s,
      cfg,
      "POST",
      `/customers/${o.billing_customer_id}/customer-portal/session?return_url=${encodeURIComponent(`${cfg.consoleUrl}/billing`)}`,
    );
    return { url: r.link };
  } catch (e) {
    providerError(e);
  }
}

/**
 * POST /v0/billing/refresh: re-read the subscription from Dodo. The console calls it on return from
 * checkout with the subscription_id Dodo added to the URL, so the new plan shows without waiting for the webhook.
 */
export async function refresh(s: Services, a: Auth, body: unknown) {
  const input = parse(z.object({ subscription_id: z.string().max(100).optional() }), body ?? {});
  requireConfig(s);
  const o = await loadOrg(s, a.orgId);
  const id = input.subscription_id ?? o.billing_subscription_id;
  if (id) {
    const sub = await fetchSubscription(s, id);
    // Only take a subscription bought for this organization.
    if (sub && (sub.subscription_id === o.billing_subscription_id || sub.metadata?.org_id === o.id)) await applySubscription(s, sub);
  }
  return getBillingFor(s, o.id);
}

/* ---------------- applying Dodo's state ---------------- */

interface DodoSubscription {
  subscription_id: string;
  status: string;
  product_id: string;
  addons?: { addon_id: string; quantity: number }[];
  customer?: { customer_id: string; email?: string };
  next_billing_date?: string | null;
  cancel_at_next_billing_date?: boolean;
  metadata?: Record<string, string>;
  scheduled_change?: { product_id: string; addons?: { addon_id: string; quantity: number }[]; effective_at?: string } | null;
}

async function fetchSubscription(s: Services, id: string): Promise<DodoSubscription | null> {
  const cfg = requireConfig(s);
  try {
    return await dodo<DodoSubscription>(s, cfg, "GET", `/subscriptions/${encodeURIComponent(id)}`);
  } catch (e: any) {
    if (e?.status === 404) return null;
    throw e;
  }
}

export async function refreshSubscription(s: Services, id: string) {
  const sub = await fetchSubscription(s, id);
  if (sub) await applySubscription(s, sub);
  return sub;
}

/** Make the organization match a subscription. Returns the organization id, or null if none matched. */
export async function applySubscription(s: Services, sub: DodoSubscription): Promise<string | null> {
  const cfg = requireConfig(s);
  const catalog = await readCatalog(s, cfg.mode);
  const byId = new Map([...catalog].map(([k, v]) => [v.dodo_id, k]));
  const planFor = (productId: string) => byId.get(productId)?.replace(/^plan:/, "") ?? null;
  const addonsFor = (list: DodoSubscription["addons"]) => {
    const out: Record<string, number> = {};
    for (const x of list ?? []) {
      const key = byId.get(x.addon_id)?.replace(/^addon:/, "");
      if (key) out[key] = (out[key] ?? 0) + x.quantity;
    }
    return cleanAddons(out);
  };

  return s.db.tx(async (db) => {
    let o = await db.one<BillingOrg>("SELECT * FROM organizations WHERE billing_subscription_id = $1 FOR UPDATE", [sub.subscription_id]);
    if (!o && sub.metadata?.org_id && /^[0-9a-f-]{36}$/i.test(sub.metadata.org_id)) {
      o = await db.one<BillingOrg>("SELECT * FROM organizations WHERE id = $1::uuid FOR UPDATE", [sub.metadata.org_id]);
      if (o && o.billing_subscription_id && o.billing_subscription_id !== sub.subscription_id) {
        // The organization already has a subscription. Take the new one only if the old one is over
        // and the new one is not, so a stale event for an old subscription never wins.
        const oldOver = !o.billing_status || !LIVE.has(o.billing_status);
        if (!oldOver || ENDED.has(sub.status)) {
          s.log("warn", "billing: second subscription for organization ignored", { orgId: o.id, subscription: sub.subscription_id });
          return null;
        }
      }
    }
    if (!o) {
      s.log("warn", "billing: subscription for unknown organization", { subscription: sub.subscription_id });
      return null;
    }
    const plan = planFor(sub.product_id);
    const addons = addonsFor(sub.addons);
    let newPlan = o.plan;
    if (SELF_SERVE.has(o.plan)) {
      if (sub.status === "active" && plan) newPlan = plan;
      else if (ENDED.has(sub.status)) newPlan = "free";
      // on_hold / past_due keep the plan until the grace period ends (see billingSweep).
    }
    const scheduled = sub.scheduled_change
      ? { plan: planFor(sub.scheduled_change.product_id), addons: addonsFor(sub.scheduled_change.addons), effective_at: sub.scheduled_change.effective_at ?? null }
      : null;
    await db.exec(
      `UPDATE organizations
          SET plan = $2,
              billing_subscription_id = $3,
              billing_customer_id = coalesce($4, billing_customer_id),
              billing_status_at = CASE WHEN billing_status IS DISTINCT FROM $5 THEN $11::timestamptz ELSE billing_status_at END,
              billing_status = $5,
              billing_plan = coalesce($6, billing_plan),
              billing_period_end = $7::timestamptz,
              billing_cancel_at_period_end = $8,
              billing_addons = $9::jsonb,
              billing_scheduled = $10::jsonb,
              updated_at = now()
        WHERE id = $1::uuid`,
      [
        o.id,
        newPlan,
        sub.subscription_id,
        sub.customer?.customer_id ?? null,
        sub.status,
        plan,
        sub.next_billing_date ?? null,
        !!sub.cancel_at_next_billing_date,
        JSON.stringify(ENDED.has(sub.status) ? {} : addons),
        JSON.stringify(scheduled),
        s.now(),
      ],
    );
    invalidateAuth(s);
    if (newPlan !== o.plan) s.log("info", "billing: plan changed", { orgId: o.id, from: o.plan, to: newPlan, status: sub.status });
    return o.id;
  });
}

/** Periodic: organizations whose renewal has failed for longer than the grace period go back to free. */
export async function billingSweep(s: Services) {
  const rows = await s.db.query<{ id: string; plan: string }>(
    `UPDATE organizations SET plan = 'free', updated_at = now()
      WHERE billing_status IN ('on_hold', 'past_due')
        AND billing_status_at < $1::timestamptz - make_interval(days => $2::int)
        AND plan = billing_plan
      RETURNING id, plan`,
    [s.now(), GRACE_DAYS],
  );
  if (rows.length) invalidateAuth(s);
  for (const r of rows) s.log("warn", "billing: grace period over, moved to free", { orgId: r.id });
  return rows.length;
}

/* ---------------- webhook ---------------- */

/** POST /webhooks/dodo. Signature checked on the raw body; each webhook-id is handled once. */
export async function handleDodoWebhook(s: Services, headers: Record<string, string | undefined>, rawBody: string | undefined) {
  const cfg = s.config.billing;
  if (!cfg) throw new ApiError(503, "billing_unavailable", "Billing is not set up");
  const row = await s.db.one<{ webhook_secret: string }>("SELECT webhook_secret FROM billing_settings WHERE mode = $1", [cfg.mode]);
  if (!row || !rawBody || !verifyWebhook(open(row.webhook_secret), headers, rawBody, s.now())) throw new ApiError(401, "invalid_signature", "Invalid webhook signature");
  const id = headers["webhook-id"]!;
  const done = await s.db.one<{ error: string | null }>("SELECT error FROM billing_events WHERE id = $1", [id]);
  if (done && done.error === null) return { status: 200, body: { ok: true, duplicate: true } };

  const event = JSON.parse(rawBody) as { type?: string; data?: any };
  const data = event.data ?? {};
  const subscriptionId: string | undefined = data.payload_type === "Subscription" ? data.subscription_id : data.subscription_id ?? undefined;
  let orgId: string | null = null;
  let error: string | null = null;
  try {
    if (subscriptionId) {
      // Fetch rather than trust the payload: events can arrive out of order.
      const sub = (await fetchSubscription(s, subscriptionId)) ?? (data.payload_type === "Subscription" ? (data as DodoSubscription) : null);
      if (sub) orgId = await applySubscription(s, sub);
    }
  } catch (e: any) {
    error = String(e?.message ?? e).slice(0, 500);
  }
  await s.db.exec(
    `INSERT INTO billing_events (id, type, org_id, payload, error) VALUES ($1, $2, $3::uuid, $4::jsonb, $5)
     ON CONFLICT (id) DO UPDATE SET org_id = EXCLUDED.org_id, error = EXCLUDED.error, received_at = now()`,
    [id, String(event.type ?? "unknown"), orgId, rawBody, error],
  );
  // A failure answers 500 so Dodo retries; the retry is processed again because error is set.
  if (error) throw new ApiError(500, "webhook_failed", error);
  return { status: 200, body: { ok: true } };
}

/* ---------------- admin ---------------- */

export async function adminBilling(s: Services) {
  const cfg = s.config.billing;
  const orgs = await s.db.query(
    `SELECT id, name, plan, billing_status, billing_plan, billing_period_end, billing_cancel_at_period_end, billing_addons
       FROM organizations WHERE billing_subscription_id IS NOT NULL ORDER BY updated_at DESC`,
  );
  const events = await s.db.query("SELECT id, type, org_id, error, received_at FROM billing_events ORDER BY received_at DESC LIMIT 50");
  return {
    configured: !!cfg,
    mode: cfg?.mode ?? null,
    webhook_url: cfg?.webhookUrl ?? null,
    catalog: cfg ? Object.fromEntries(await readCatalog(s, cfg.mode)) : {},
    subscriptions: orgs,
    events,
  };
}
