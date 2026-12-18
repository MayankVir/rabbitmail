import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";
import { checkPendingDomains } from "../src/domain/domains";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };

async function verifiedDomain(key: string, name: string) {
  const d = await h.call("POST", "/v0/domains", { key, body: { domain: name } });
  expect(d.status).toBe(201);
  h.mailer.verify(name);
  h.dns.mx.set(name, [{ exchange: "inbound-smtp.ap-south-1.amazonaws.com", priority: 10 }]);
  await checkPendingDomains(h.s);
  return d.body;
}

describe("SES tenants", () => {
  it("moves an org's domains into its tenant and sends with it", async () => {
    const { orgId, key } = await h.newOrg("Plix", "enterprise");
    const d = await verifiedDomain(key, "plix.test");
    const from = d.inboxes[0].inbox_id;

    await h.call("POST", `/v0/inboxes/${from}/messages/send`, { key, body: { to: ["a@x.test"], subject: "before", text: "hi" } });
    expect(h.mailer.sent.at(-1)!.tenant).toBeUndefined();

    const r = await h.call("POST", `/admin/organizations/${orgId}/ses-tenant`, { headers: admin });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tenant: `org-${orgId}`, domains: 1, moved: 1, failed: [] });
    expect(h.mailer.identities.get("plix.test")!.tenant).toBe(`org-${orgId}`);

    await h.call("POST", `/v0/inboxes/${from}/messages/send`, { key, body: { to: ["a@x.test"], subject: "after", text: "hi" } });
    expect(h.mailer.sent.at(-1)!.tenant).toBe(`org-${orgId}`);

    // New domains of an org already on a tenant join it.
    await h.call("POST", "/v0/domains", { key, body: { domain: "plix2.test" } });
    expect(h.mailer.identities.get("plix2.test")!.tenant).toBe(`org-${orgId}`);
  });

  it("falls back to a send without the tenant when SES rejects the tenant", async () => {
    const { orgId, key } = await h.newOrg("Plix", "enterprise");
    const d = await verifiedDomain(key, "plix.test");
    await h.call("POST", `/admin/organizations/${orgId}/ses-tenant`, { headers: admin });
    h.mailer.failNextSend = Object.assign(new Error("Tenant org-x is paused"), { name: "BadRequestException" });
    const r = await h.call("POST", `/v0/inboxes/${d.inboxes[0].inbox_id}/messages/send`, { key, body: { to: ["a@x.test"], subject: "s", text: "t" } });
    expect(r.status).toBe(200);
    expect(h.mailer.sent.at(-1)!.tenant).toBeUndefined();
  });
});
