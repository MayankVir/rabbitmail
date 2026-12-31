import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { signWebhook } from "../src/domain/billing/dodo";
import { billingSweep } from "../src/domain/billing";

let h: Harness;
let dodo: ReturnType<typeof fakeDodo>;
const SECRET = `whsec_${Buffer.from("a-test-signing-secret-32-bytes!!").toString("base64")}`;

/** Just enough of the Dodo API, holding subscriptions in memory. */
function fakeDodo() {
  let n = 0;
  const calls: { method: string; path: string; body: any }[] = [];
  const subs = new Map<string, any>();
  const checkouts: any[] = [];
  const fetch = (async (url: string, init: any) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: u.pathname, body });
    const ok = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    const p = u.pathname;
    let m: RegExpMatchArray | null;
    if (method === "POST" && p === "/addons") return ok({ id: `adn_${++n}` });
    if (method === "POST" && p === "/products") return ok({ product_id: `pdt_${++n}` });
    if (method === "PATCH" && /^\/(products|addons)\//.test(p)) return ok({});
    if (method === "POST" && p === "/webhooks") return ok({ id: "whk_1" });
    if (method === "GET" && p === "/webhooks/whk_1/secret") return ok({ secret: SECRET });
    if (method === "POST" && p === "/checkouts") {
      checkouts.push(body);
      return ok({ session_id: `cks_${++n}`, checkout_url: `https://checkout.test/cks_${n}` });
    }
    if ((m = p.match(/^\/subscriptions\/([^/]+)$/))) {
      const sub = subs.get(m[1]);
      if (!sub) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
      if (method === "PATCH") Object.assign(sub, body);
      return ok(sub);
    }
    if ((m = p.match(/^\/subscriptions\/([^/]+)\/change-plan$/)) && method === "POST") {
      const sub = subs.get(m[1]);
      if (body.effective_at === "next_billing_date") sub.scheduled_change = { product_id: body.product_id, addons: body.addons, effective_at: sub.next_billing_date };
      else Object.assign(sub, { product_id: body.product_id, addons: body.addons, scheduled_change: null });
      return ok({});
    }
    if ((m = p.match(/^\/subscriptions\/([^/]+)\/change-plan\/scheduled$/)) && method === "DELETE") {
      subs.get(m[1]).scheduled_change = null;
      return ok({});
    }
    if ((m = p.match(/^\/customers\/([^/]+)\/customer-portal\/session$/))) return ok({ link: `https://portal.test/${m[1]}` });
    return new Response(JSON.stringify({ message: `unhandled ${method} ${p}` }), { status: 500 });
  }) as unknown as typeof globalThis.fetch;

  /** What Dodo does when the customer pays the last checkout. */
  function pay(id = `sub_${++n}`) {
    const c = checkouts.at(-1);
    const item = c.product_cart[0];
    subs.set(id, {
      subscription_id: id,
      status: "active",
      product_id: item.product_id,
      addons: item.addons ?? [],
      customer: { customer_id: "cus_1", email: "owner@example.com" },
      next_billing_date: "2026-12-20T10:00:00Z",
      cancel_at_next_billing_date: false,
      metadata: c.metadata,
      scheduled_change: null,
    });
    return id;
  }
  return { fetch, calls, subs, checkouts, pay };
}

beforeEach(async () => {
  h = await harness();
  dodo = fakeDodo();
  h.s.fetch = dodo.fetch;
  h.s.config.billing = { apiKey: "dodo_test_x", mode: "test", webhookUrl: "https://api.test/webhooks/dodo", consoleUrl: "https://console.test" };
});
afterEach(async () => {
  await h.close();
});

let hookN = 0;
async function webhook(type: string, subscriptionId: string, opts: { secret?: string; id?: string } = {}) {
  const raw = JSON.stringify({ business_id: "bus_1", type, timestamp: new Date(h.clock.t).toISOString(), data: { payload_type: "Subscription", subscription_id: subscriptionId } });
  const id = opts.id ?? `msg_${++hookN}`;
  const ts = Math.floor(h.clock.t / 1000);
  return h.call("POST", "/webhooks/dodo", {
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": signWebhook(opts.secret ?? SECRET, id, ts, raw) },
    body: JSON.parse(raw), // the harness stringifies it back to exactly `raw`
  });
}

const billing = (key: string) => h.call("GET", "/v0/billing", { key });

describe("billing", () => {
  it("starts on free and lists the plans and add-ons", async () => {
    const { key } = await h.newOrg("Acme", "free");
    const b = await billing(key);
    expect(b.status).toBe(200);
    expect(b.body.plan).toBe("free");
    expect(b.body.subscription).toBeNull();
    expect(b.body.limits).toMatchObject({ inboxes: 5, domains: 1, storageGb: 3 });
    expect(b.body.plans.map((p: any) => [p.plan, p.price_cents])).toEqual([
      ["starter", 1200],
      ["pro", 2400],
      ["business", 4900],
      ["startup", 14900],
    ]);
    expect(b.body.addons.map((a: any) => a.key)).toEqual(["sends", "domains", "storage"]);
  });

  it("says billing is unavailable when it is not set up", async () => {
    h.s.config.billing = null;
    const { key } = await h.newOrg("Acme", "free");
    const r = await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter" } });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("billing_unavailable");
  });

  it("checks out, creates the catalog once, and applies the plan when Dodo confirms", async () => {
    const { key, orgId } = await h.newOrg("Acme", "free");
    const r = await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter", addons: { sends: 2 } } });
    expect(r.status).toBe(200);
    expect(r.body.checkout_url).toMatch(/^https:\/\/checkout\.test\//);
    expect(dodo.calls.filter((c) => c.path === "/addons")).toHaveLength(3);
    expect(dodo.calls.filter((c) => c.path === "/products")).toHaveLength(4);
    expect(dodo.calls.filter((c) => c.path === "/products")[0].body.price).toMatchObject({ price: 1200, payment_frequency_interval: "Month", subscription_period_interval: "Year" });
    expect(dodo.checkouts[0]).toMatchObject({ metadata: { org_id: orgId }, return_url: "https://console.test/billing?checkout=done" });
    expect(dodo.checkouts[0].product_cart[0].addons).toEqual([{ addon_id: expect.stringMatching(/^adn_/), quantity: 2 }]);

    // A second checkout reuses the catalog.
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter", addons: { sends: 2 } } });
    expect(dodo.calls.filter((c) => c.path === "/products")).toHaveLength(4);
    expect(dodo.calls.filter((c) => c.path === "/webhooks")).toHaveLength(1);

    const sub = dodo.pay();
    expect((await billing(key)).body.plan).toBe("free"); // nothing until Dodo tells us
    const w = await webhook("subscription.active", sub);
    expect(w.status).toBe(200);
    const b = (await billing(key)).body;
    expect(b.plan).toBe("starter");
    expect(b.limits).toMatchObject({ inboxes: 100, domains: 25, dailySend: 1200, monthlySend: 22000 });
    expect(b.subscription).toMatchObject({ status: "active", plan: "starter", addons: { sends: 2 }, monthly_cents: 1400, cancel_at_period_end: false });
    // The organization endpoint shows the same limits, add-ons included.
    expect((await h.call("GET", "/v0/organizations", { key })).body.limits.monthlySend).toBe(22000);
  });

  it("refuses bad signatures and handles each delivery once", async () => {
    const { key } = await h.newOrg("Acme", "free");
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "pro" } });
    const sub = dodo.pay();
    expect((await webhook("subscription.active", sub, { secret: `whsec_${Buffer.from("wrong").toString("base64")}` })).status).toBe(401);
    expect((await billing(key)).body.plan).toBe("free");
    expect((await webhook("subscription.active", sub, { id: "msg_same" })).status).toBe(200);
    const again = await webhook("subscription.active", sub, { id: "msg_same" });
    expect(again.body.duplicate).toBe(true);
    expect((await billing(key)).body.plan).toBe("pro");
  });

  it("the return from checkout applies the plan without waiting for the webhook, but only for this organization", async () => {
    const { key } = await h.newOrg("Acme", "free");
    const other = await h.newOrg("Other", "free");
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "business" } });
    const sub = dodo.pay();
    expect((await h.call("POST", "/v0/billing/refresh", { key: other.key, body: { subscription_id: sub } })).body.plan).toBe("free");
    expect((await h.call("POST", "/v0/billing/refresh", { key, body: { subscription_id: sub } })).body.plan).toBe("business");
  });

  it("upgrades at once, downgrades at the next bill, cancels and resumes", async () => {
    const { key } = await h.newOrg("Acme", "free");
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter" } });
    const sub = dodo.pay();
    await webhook("subscription.active", sub);

    const up = await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "pro", addons: { domains: 2, storage: 1 } } });
    expect(up.status).toBe(200);
    expect(up.body.checkout_url).toBeUndefined();
    const change = dodo.calls.find((c) => c.path.endsWith("/change-plan"))!;
    expect(change.body).toMatchObject({ proration_billing_mode: "prorated_immediately", effective_at: "immediately", on_payment_failure: "prevent_change" });
    expect(up.body.plan).toBe("pro");
    expect(up.body.limits).toMatchObject({ domains: 52, storageGb: 100 });

    const down = await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter", addons: {} } });
    expect(down.body.plan).toBe("pro"); // keeps what was paid for until the next bill
    expect(down.body.subscription.scheduled_change).toMatchObject({ plan: "starter" });
    expect(dodo.calls.filter((c) => c.path.endsWith("/change-plan")).at(-1)!.body).toMatchObject({ effective_at: "next_billing_date", proration_billing_mode: "do_not_bill" });

    const kept = await h.call("DELETE", "/v0/billing/scheduled-change", { key });
    expect(kept.body.subscription.scheduled_change).toBeNull();

    const stop = await h.call("POST", "/v0/billing/cancel", { key });
    expect(stop.body.subscription.cancel_at_period_end).toBe(true);
    expect(stop.body.plan).toBe("pro");
    const back = await h.call("POST", "/v0/billing/resume", { key });
    expect(back.body.subscription.cancel_at_period_end).toBe(false);

    expect((await h.call("POST", "/v0/billing/portal", { key })).body.url).toBe("https://portal.test/cus_1");

    // The paid month ends after a cancellation.
    dodo.subs.get(sub).status = "cancelled";
    await webhook("subscription.cancelled", sub);
    const after = (await billing(key)).body;
    expect(after.plan).toBe("free");
    expect(after.subscription.status).toBe("cancelled");
    expect(after.limits.domains).toBe(1);

    // A new checkout starts a fresh subscription, which replaces the ended one.
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "startup" } });
    const sub2 = dodo.pay();
    await webhook("subscription.active", sub2);
    expect((await billing(key)).body.plan).toBe("startup");
    // A late event for the old subscription changes nothing.
    await webhook("subscription.expired", sub);
    expect((await billing(key)).body.plan).toBe("startup");
  });

  it("keeps the plan through a failed renewal for the grace period, then moves to free", async () => {
    const { key } = await h.newOrg("Acme", "free");
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "pro" } });
    const sub = dodo.pay();
    await webhook("subscription.active", sub);
    dodo.subs.get(sub).status = "on_hold";
    await webhook("subscription.on_hold", sub);
    const held = (await billing(key)).body;
    expect(held.plan).toBe("pro");
    expect(held.subscription.grace_ends_at).toBeTruthy();

    h.advance(3 * 86400_000);
    expect(await billingSweep(h.s)).toBe(0);
    h.advance(5 * 86400_000);
    expect(await billingSweep(h.s)).toBe(1);
    expect((await billing(key)).body.plan).toBe("free");

    // Paying again brings the plan back.
    dodo.subs.get(sub).status = "active";
    await webhook("subscription.active", sub);
    expect((await billing(key)).body.plan).toBe("pro");
  });

  it("never moves an organization we manage by hand", async () => {
    const { key, orgId } = await h.newOrg("Big", "enterprise");
    const r = await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter" } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("billing_managed");
    // Even a subscription that names it does not change its plan.
    dodo.checkouts.push({ product_cart: [{ product_id: "pdt_x", addons: [] }], metadata: { org_id: orgId } });
    const sub = dodo.pay();
    await webhook("subscription.active", sub);
    expect((await billing(key)).body.plan).toBe("enterprise");
  });

  it("refuses unknown plans and add-ons above the maximum are capped", async () => {
    const { key } = await h.newOrg("Acme", "free");
    expect((await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "platinum" } })).status).toBe(400);
    expect((await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "free" } })).status).toBe(400);
    await h.call("POST", "/v0/billing/checkout", { key, body: { plan: "starter", addons: { storage: 1000, bogus: 3 } } });
    expect(dodo.checkouts.at(-1).product_cart[0].addons).toEqual([{ addon_id: expect.any(String), quantity: 100 }]);
  });

  it("admin can sync the catalog and see subscriptions", async () => {
    const admin = { authorization: `Bearer ${ADMIN}` };
    const s1 = await h.call("POST", "/admin/billing/sync", { headers: admin });
    expect(s1.status).toBe(200);
    expect(s1.body.created).toHaveLength(7);
    const s2 = await h.call("POST", "/admin/billing/sync", { headers: admin });
    expect(s2.body.created).toHaveLength(0);
    expect(s2.body.updated).toHaveLength(7); // force pushes prices again
    const st = await h.call("GET", "/admin/billing", { headers: admin });
    expect(st.body).toMatchObject({ configured: true, mode: "test", webhook_url: "https://api.test/webhooks/dodo" });
    expect(Object.keys(st.body.catalog)).toHaveLength(7);
  });
});

describe("storage limit", () => {
  it("refuses sends once stored mail is over the plan's storage", async () => {
    const { key, orgId } = await h.newOrg("Full", "free");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "full" } })).body.inbox_id as string;
    const send = () => h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: "x@example.com", subject: "Hi", text: "Hello" } });
    expect((await send()).status).toBe(202);
    await h.s.db.exec(
      "INSERT INTO usage_snapshots (scope_type, scope_id, metric, value, taken_at) VALUES ('org', $1::uuid, 'storage_bytes', $2::bigint, $3::timestamptz)",
      [orgId, 4 * 1024 ** 3, new Date(h.clock.t)],
    );
    // The stored-mail total is cached for 5 minutes (snapshots are hourly anyway).
    h.advance(5 * 60_000 + 1);
    const r = await send();
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("storage_limit_exceeded");
  });
});
