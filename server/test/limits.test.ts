import { createSender } from "../src/domain/sendQueue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { DEFAULT_PLANS } from "../src/lib/services";
import { loadPlanLimits } from "../src/domain/limits";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };
const patch = (plans: Record<string, Record<string, number | null>>) =>
  h.call("PATCH", "/admin/limits", { headers: admin, body: { plans } });

describe("configurable plan limits", () => {
  it("lists every plan with the new fields, and only to the admin token", async () => {
    expect((await h.call("GET", "/admin/limits")).status).toBe(401);
    const { key } = await h.newOrg();
    expect((await h.call("GET", "/admin/limits", { key })).status).toBe(401); // an org key cannot read or change limits
    expect((await h.call("PATCH", "/admin/limits", { key, body: { plans: {} } })).status).toBe(401);

    const r = await h.call("GET", "/admin/limits", { headers: admin });
    expect(r.status).toBe(200);
    expect(r.body.plans.map((p: any) => p.plan)).toEqual(["free", "starter", "pro", "business", "startup", "enterprise"]);
    expect(r.body.plans.find((p: any) => p.plan === "enterprise")).toMatchObject({
      dailySend: 40000,
      sendPerSecond: 10,
      domains: 100,
      inboxesPerDomain: 50,
      monthlySend: null,
    });
  });

  it("saves changes, applies them at once, and keeps them across a restart", async () => {
    const r = await patch({ startup: { dailySend: 123, sendPerSecond: 7, inboxesPerDomain: 9, domains: null } });
    expect(r.status).toBe(200);
    expect(r.body.plans.find((p: any) => p.plan === "startup")).toMatchObject({ dailySend: 123, sendPerSecond: 7, inboxesPerDomain: 9, domains: null, monthlySend: null });
    expect((await h.newOrg("Later", "startup")).key).toBeTruthy();
    const org = await h.call("GET", "/v0/organizations", { key: (await h.newOrg("Again", "startup")).key });
    expect(org.body.limits).toMatchObject({ dailySend: 123, sendPerSecond: 7, inboxesPerDomain: 9 });

    // A restart: memory is reset to the code defaults, then the table is loaded.
    h.s.config.plans = structuredClone(DEFAULT_PLANS);
    await loadPlanLimits(h.s);
    expect(h.s.config.plans.startup).toMatchObject({ dailySend: 123, sendPerSecond: 7, inboxesPerDomain: 9, domains: null });
    // The other plans are untouched.
    expect(h.s.config.plans.free).toEqual(DEFAULT_PLANS.free);
  });

  it("rejects unknown plans and bad values without saving anything", async () => {
    expect((await patch({ platinum: { dailySend: 1 } })).status).toBe(400);
    expect((await patch({ startup: { dailySend: -1 } })).status).toBe(400);
    expect((await patch({ startup: { apiRps: 0 } })).status).toBe(400);
    expect((await patch({ startup: { dailySend: 1.5 } })).status).toBe(400);
    expect((await patch({ startup: { nonsense: 1 } as any })).body.plans?.find((p: any) => p.plan === "startup")).toMatchObject({ dailySend: 10000 });
    expect(h.s.config.plans.startup).toEqual(DEFAULT_PLANS.startup);
  });
});

describe("send rate per second", () => {
  it("queues sends above the plan's emails per second and paces them out, instead of refusing", async () => {
    await patch({ startup: { sendPerSecond: 2 } });
    const { key } = await h.newOrg("Rate", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "rate" } })).body.inbox_id as string;
    h.autoSend = false;
    for (let n = 0; n < 5; n++) {
      const r = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: `lead${n}@example.com`, subject: "Hi", text: "Hello" } });
      expect(r.status).toBe(202);
      expect(r.body.status).toBe("queued");
    }
    const sender = createSender(h.s, { rate: 10 });
    const step = async () => {
      await sender.tick();
      await sender.settle();
      return h.mailer.sent.length;
    };
    expect(await step()).toBe(2); // two this second
    expect(await step()).toBe(2); // still the same second
    h.advance(1000);
    expect(await step()).toBe(4);
    h.advance(1000);
    expect(await step()).toBe(5);
  });

  it("does not limit a plan with no per-second cap", async () => {
    const { key } = await h.newOrg("Free-for-all", "startup");
    const inbox = (await h.call("POST", "/v0/inboxes", { key, body: { username: "fast" } })).body.inbox_id as string;
    for (let i = 0; i < 15; i++) {
      const r = await h.call("POST", `/v0/inboxes/${inbox}/messages/send`, { key, body: { to: `x${i}@example.com`, subject: "Hi", text: "Hello" } });
      expect(r.status).toBe(202);
    }
  });
});

describe("inboxes per domain", () => {
  it("follows the plan, at registration and when creating one more", async () => {
    await patch({ startup: { inboxesPerDomain: 2 } });
    const { key } = await h.newOrg("Dom", "startup");

    // Default count shrinks to the plan's limit instead of failing.
    const small = await h.call("POST", "/v0/domains", { key, body: { domain: "small.io" } });
    expect(small.status).toBe(201);
    expect(small.body.inboxes).toHaveLength(2);

    const tooMany = await h.call("POST", "/v0/domains", { key, body: { domain: "big.io", inbox_count: 3 } });
    expect(tooMany.status).toBe(403);
    expect(tooMany.body.code).toBe("limit_exceeded");
    const tooManyNames = await h.call("POST", "/v0/domains", { key, body: { domain: "big.io", inbox_usernames: ["a", "b", "c"] } });
    expect(tooManyNames.status).toBe(403);

    // Raising the limit allows more on a new domain.
    await patch({ startup: { inboxesPerDomain: 20 } });
    const big = await h.call("POST", "/v0/domains", { key, body: { domain: "big.io", inbox_count: 20 } });
    expect(big.status).toBe(201);
    expect(big.body.inboxes).toHaveLength(20);

    // null = unlimited per domain.
    await patch({ startup: { inboxesPerDomain: null } });
    const huge = await h.call("POST", "/v0/domains", { key, body: { domain: "huge.io", inbox_count: 30 } });
    expect(huge.status).toBe(201);
  });
});

describe("the new enterprise defaults", () => {
  it("allow 100 domains and refuse the 101st", async () => {
    await patch({ enterprise: { inboxes: null } });
    const { key } = await h.newOrg("Big", "enterprise");
    for (let i = 0; i < 100; i++) {
      const r = await h.call("POST", "/v0/domains/bulk", { key, body: { domains: [`d${i}.example.io`], inbox_count: 0 } });
      expect(r.status).toBe(200);
    }
    const over = await h.call("POST", "/v0/domains", { key, body: { domain: "d101.example.io", inbox_count: 0 } });
    expect(over.status).toBe(403);
    expect(over.body.code).toBe("limit_exceeded");
  });
});
