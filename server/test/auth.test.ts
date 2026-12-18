import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN, harness, type Harness } from "./helpers";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

const admin = { authorization: `Bearer ${ADMIN}` };
const as = (token: string, orgId?: string) => ({ authorization: `Bearer ${token}`, ...(orgId ? { "x-org-id": orgId } : {}) });

async function createUser(body: Record<string, unknown>) {
  const r = await h.call("POST", "/admin/users", { headers: admin, body });
  expect(r.status).toBe(201);
  return r.body;
}
async function signIn(username: string, password: string) {
  const r = await h.call("POST", "/auth/login", { body: { username, password } });
  expect(r.status).toBe(200);
  return r.body.token as string;
}

describe("console users", () => {
  it("signs up, creates an owned org, and scopes data to it", async () => {
    const r = await h.call("POST", "/auth/signup", { body: { username: "Alice", password: "correct horse", organization_name: "Alice Co" } });
    expect(r.status).toBe(201);
    expect(r.body.token).toMatch(/^rms_/);
    expect(r.body.user).toMatchObject({ username: "alice", is_superadmin: false });
    expect(r.body).not.toHaveProperty("user.password_hash");
    expect(r.body.organizations).toEqual([expect.objectContaining({ name: "Alice Co", role: "owner", plan: "free" })]);

    const org = await h.call("GET", "/v0/organizations", { headers: as(r.body.token) });
    expect(org.status).toBe(200);
    expect(org.body.name).toBe("Alice Co");

    expect((await h.call("POST", "/auth/signup", { body: { username: "alice", password: "another one" } })).status).toBe(409);
    expect((await h.call("POST", "/auth/signup", { body: { username: "bob", password: "short" } })).status).toBe(400);
  });

  it("rejects wrong passwords, rate limits, and logs out", async () => {
    await createUser({ username: "carol", password: "carol-password" });
    expect((await h.call("POST", "/auth/login", { body: { username: "carol", password: "nope-nope" } })).status).toBe(401);
    expect((await h.call("POST", "/auth/login", { body: { username: "nobody", password: "nope-nope" } })).status).toBe(401);
    const token = await signIn("carol", "carol-password");
    expect((await h.call("GET", "/auth/me", { headers: as(token) })).body.user.username).toBe("carol");
    expect((await h.call("POST", "/auth/logout", { headers: as(token) })).status).toBe(204);
    expect((await h.call("GET", "/auth/me", { headers: as(token) })).status).toBe(401);

    for (let i = 0; i < 8; i++) await h.call("POST", "/auth/login", { body: { username: "carol", password: "x-wrong-x" } });
    const limited = await h.call("POST", "/auth/login", { body: { username: "carol", password: "carol-password" } });
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  });

  it("keeps each user inside the orgs they belong to", async () => {
    const plix = await h.newOrg("Plix");
    const other = await h.newOrg("Other");
    await createUser({ username: "kushal", password: "kushal-password", organization_id: plix.orgId, role: "owner" });
    const token = await signIn("kushal", "kushal-password");

    const me = await h.call("GET", "/auth/me", { headers: as(token) });
    expect(me.body.organizations.map((o: any) => o.name)).toEqual(["Plix"]);
    expect((await h.call("GET", "/v0/organizations", { headers: as(token, plix.orgId) })).body.name).toBe("Plix");
    // Another org's id is "not found", not forbidden, so ids don't leak.
    expect((await h.call("GET", "/v0/organizations", { headers: as(token, other.orgId) })).status).toBe(404);
    // Sessions cannot use admin routes unless superadmin.
    expect((await h.call("GET", "/admin/organizations", { headers: as(token) })).status).toBe(401);

    // Keys made in the console belong to the selected org.
    const key = await h.call("POST", "/v0/api-keys", { headers: as(token, plix.orgId), body: { name: "agent" } });
    expect(key.status).toBe(201);
    const list = await h.call("GET", "/v0/api-keys", { key: plix.key });
    expect(list.body.api_keys.map((k: any) => k.name)).toContain("agent");
    expect((await h.call("GET", "/v0/api-keys", { key: other.key })).body.api_keys.map((k: any) => k.name)).not.toContain("agent");
  });

  it("lets a superadmin open any org and use admin routes", async () => {
    const plix = await h.newOrg("Plix");
    await createUser({ username: "root", password: "root-password", is_superadmin: true });
    const token = await signIn("root", "root-password");

    const me = await h.call("GET", "/auth/me", { headers: as(token) });
    expect(me.body.user.is_superadmin).toBe(true);
    expect(me.body.organizations.map((o: any) => o.name)).toContain("Plix");
    expect((await h.call("GET", "/v0/organizations", { headers: as(token, plix.orgId) })).body.name).toBe("Plix");

    const orgs = await h.call("GET", "/admin/organizations", { headers: as(token) });
    expect(orgs.status).toBe(200);
    expect(orgs.body.organizations.find((o: any) => o.name === "Plix")).toMatchObject({ inbox_count: 0, domain_count: 0 });
    expect((await h.call("GET", "/admin/limits", { headers: as(token) })).status).toBe(200);

    const renamed = await h.call("PATCH", `/admin/organizations/${plix.orgId}`, { headers: as(token), body: { name: "Plix Inc", plan: "enterprise" } });
    expect(renamed.body).toMatchObject({ name: "Plix Inc", plan: "enterprise" });
  });

  it("deletes only empty orgs", async () => {
    const empty = await h.newOrg("Empty");
    const busy = await h.newOrg("Busy");
    await h.call("POST", "/v0/inboxes", { key: busy.key, body: { username: "x" } });
    expect((await h.call("DELETE", `/admin/organizations/${busy.orgId}`, { headers: admin })).status).toBe(409);
    expect((await h.call("DELETE", `/admin/organizations/${empty.orgId}`, { headers: admin })).status).toBe(204);
    expect((await h.call("GET", "/v0/organizations", { key: empty.key })).status).toBe(401);
  });

  it("enforces roles for members", async () => {
    const org = await h.newOrg("Team");
    await createUser({ username: "owner1", password: "owner-password", organization_id: org.orgId, role: "owner" });
    await createUser({ username: "dev1", password: "dev1-password" });
    const owner = await signIn("owner1", "owner-password");

    const add = await h.call("POST", "/v0/members", { headers: as(owner, org.orgId), body: { username: "dev1", role: "member" } });
    expect(add.status).toBe(201);
    const dev = await signIn("dev1", "dev1-password");

    // A member can read mail but not manage keys, webhooks or members.
    expect((await h.call("GET", "/v0/inboxes", { headers: as(dev, org.orgId) })).status).toBe(200);
    expect((await h.call("GET", "/v0/api-keys", { headers: as(dev, org.orgId) })).status).toBe(403);
    expect((await h.call("POST", "/v0/webhooks", { headers: as(dev, org.orgId), body: { url: "https://x.test/h" } })).status).toBe(403);
    expect((await h.call("POST", "/v0/members", { headers: as(dev, org.orgId), body: { username: "owner1" } })).status).toBe(403);
    expect((await h.call("PATCH", "/v0/organizations", { headers: as(dev, org.orgId), body: { name: "x" } })).status).toBe(403);

    // The owner can rename the org and set its main email, but not its plan.
    const upd = await h.call("PATCH", "/v0/organizations", { headers: as(owner, org.orgId), body: { name: "Team 2", contact_email: "Ops@Team.io", plan: "enterprise" } });
    expect(upd.body).toMatchObject({ name: "Team 2", contact_email: "ops@team.io", plan: "startup" });

    // The last owner cannot be removed or demoted.
    const ownerId = (await h.call("GET", "/auth/me", { headers: as(owner) })).body.user.user_id;
    expect((await h.call("PATCH", `/v0/members/${ownerId}`, { headers: as(owner, org.orgId), body: { role: "member" } })).status).toBe(409);
    expect((await h.call("DELETE", `/v0/members/${ownerId}`, { headers: as(owner, org.orgId) })).status).toBe(409);
    expect((await h.call("GET", "/v0/members", { headers: as(owner, org.orgId) })).body.members).toHaveLength(2);
  });

  it("changes the password and signs out other sessions", async () => {
    await createUser({ username: "dana", password: "first-password" });
    const a = await signIn("dana", "first-password");
    const b = await signIn("dana", "first-password");
    expect((await h.call("POST", "/auth/password", { headers: as(a), body: { current_password: "wrong", new_password: "second-password" } })).status).toBe(401);
    expect((await h.call("POST", "/auth/password", { headers: as(a), body: { current_password: "first-password", new_password: "second-password" } })).status).toBe(204);
    expect((await h.call("GET", "/auth/me", { headers: as(a) })).status).toBe(200);
    expect((await h.call("GET", "/auth/me", { headers: as(b) })).status).toBe(401);
    await signIn("dana", "second-password");
  });
});
