/** Every RabbitMail HTTP route. Paths follow AgentMail's v0 API. */
import { Router, type Ctx } from "./router";
import { qBool, qDate, qInt, qList, qOptBool } from "../lib/validate";
import { badRequest, notFound } from "../lib/errors";
import { listLimits, updateLimits } from "../domain/limits";
import { getOrganization, createOrganization, suspendOrganization, unsuspendOrganization, updateOrganization } from "../domain/orgs";
import { requireOrgKey } from "../domain/auth";
import { createApiKey, deleteApiKey, listApiKeys, rotateApiKey } from "../domain/apiKeys";
import { applyImport, cancelImport, discardImport, finishImport, getImport, listImports, lookupIds, pauseImport, resumeImport, startImport, syncImport } from "../domain/imports";
import { autoAssign, createPod, deletePod, getPod, listPods, regroupThreads, resolvePod, updatePod } from "../domain/pods";
import { metadataFiltersFromQuery } from "../domain/metadata";
import { syncMetadata } from "../domain/metadataSync";
import {
  createDomain,
  createDomainsBulk,
  deleteDomain,
  ensureSharedDomain,
  getDomainRow,
  moveOrgToTenant,
  moveDomain,
  listDomains,
  updateDomain,
  serializeDomain,
  verifyDomain,
  zoneFile,
  type DomainFilters,
} from "../domain/domains";
import { getDomainReputation, unsuspendDomain } from "../domain/reputation";
import { createInbox, deleteInbox, findInbox, listInboxes, serializeInbox, updateInbox, type InboxFilters } from "../domain/inboxes";
import { mcpHandler } from "./mcp";
import {
  forwardMessage,
  getAttachment,
  getMessage,
  getRawMessage,
  listMessages,
  replyToMessage,
  searchMessages,
  sendBatch,
  sendMessage,
  updateMessage,
  type ListQuery,
} from "../domain/messages";
import { deleteThread, getThread, getThreadAttachment, listThreads, updateThread } from "../domain/threads";
import { createDraft, deleteDraft, getDraft, listDrafts, sendDraft, updateDraft } from "../domain/drafts";
import { createWebhook, deleteWebhook, getWebhook, listDeliveries, listWebhooks, updateWebhook } from "../domain/webhooks";
import { createEntry, deleteEntry, deleteSuppression, listEntries, listSuppressions } from "../domain/lists";
import { listDeadLetters, replayDeadLetters, sendQueueStats } from "../domain/sendQueue";
import { retentionStatus } from "../domain/retention";
import { importRawMessage } from "../inbound/importRaw";
import { listActivity, queryBreakdown, queryEvents, queryHeatmap, queryRates, querySummary, queryUsage, resolveScope } from "../domain/metrics";
import { withIdempotency } from "../domain/idempotency";
import { authForOrg } from "../domain/internalAuth";
import { handleSnsPost } from "../domain/sns";
import { rethreadOrphanReplies } from "../domain/rethread";
import { adminBilling, cancel, cancelScheduledChange, checkout, getBilling, handleDodoWebhook, portal, refresh, resume, syncCatalog } from "../domain/billing";
import { publishDomainDns } from "../domain/spaceship";
import { dbActivity, dbFailingForMs, enableStatementStats, probeDb } from "../lib/dbstats";
import {
  addMember,
  adminCreateUser,
  adminDeleteOrganization,
  adminListOrganizations,
  adminListUsers,
  changePassword,
  createOwnedOrganization,
  listMembers,
  login,
  logout,
  me,
  removeMember,
  requireManager,
  signup,
  signupEnabled,
  updateMember,
} from "../domain/users";

/** Routes a console user with the member role may not call. API keys are unaffected. */
const MANAGER_ONLY: [string, string][] = [
  ["GET", "/v0/api-keys"],
  ["POST", "/v0/api-keys"],
  ["POST", "/v0/api-keys/:id/rotate"],
  ["DELETE", "/v0/api-keys/:id"],
  ["POST", "/v0/pods"],
  ["POST", "/v0/pods/resolve"],
  ["POST", "/v0/pods/auto-assign"],
  ["POST", "/v0/pods/regroup"],
  ["POST", "/v0/imports"],
  ["POST", "/v0/imports/:id/pause"],
  ["POST", "/v0/imports/:id/resume"],
  ["POST", "/v0/imports/:id/sync"],
  ["POST", "/v0/imports/:id/finish"],
  ["POST", "/v0/imports/:id/cancel"],
  ["POST", "/v0/imports/:id/apply"],
  ["POST", "/v0/imports/:id/discard"],
  ["PATCH", "/v0/pods/:pod"],
  ["DELETE", "/v0/pods/:pod"],
  ["POST", "/v0/pods/:pod/domains"],
  ["POST", "/v0/domains"],
  ["POST", "/v0/domains/bulk"],
  ["PATCH", "/v0/domains/:id"],
  ["POST", "/v0/domains/:id/move"],
  ["DELETE", "/v0/domains/:id"],
  ["POST", "/v0/metadata/sync"],
  ["POST", "/v0/domains/:id/verify"],
  ["POST", "/v0/domains/:id/publish-dns"],
  ["POST", "/v0/inboxes"],
  ["DELETE", "/v0/inboxes/:inbox"],
  ["GET", "/v0/webhooks"],
  ["POST", "/v0/webhooks"],
  ["GET", "/v0/webhooks/:id"],
  ["PATCH", "/v0/webhooks/:id"],
  ["DELETE", "/v0/webhooks/:id"],
  ["POST", "/v0/lists"],
  ["DELETE", "/v0/lists/:id"],
  ["DELETE", "/v0/suppressions/:address"],
  ["PATCH", "/v0/organizations"],
  ["POST", "/v0/members"],
  ["PATCH", "/v0/members/:user"],
];

const listQuery = (q: Ctx["query"]): ListQuery => ({
  limit: qInt(q.limit, 20, 1, 100, "limit"),
  page_token: q.page_token,
  labels: qList(q.labels),
  before: qDate(q.before, "before"),
  after: qDate(q.after, "after"),
  ascending: qBool(q.ascending),
  include_spam: qBool(q.include_spam),
  pod_id: q.pod_id || undefined,
  meta: metadataFiltersFromQuery(q),
});

const inboxFilters = (q: Ctx["query"]): InboxFilters => ({
  limit: qInt(q.limit, 20, 1, 100, "limit"),
  page_token: q.page_token,
  pod_id: q.pod_id,
  domain: q.domain || undefined,
  domain_id: q.domain_id || undefined,
  dns_verified: qOptBool(q.dns_verified),
  domain_status: q.domain_status || undefined,
  suspended: qOptBool(q.suspended),
  after: qDate(q.after, "after"),
  before: qDate(q.before, "before"),
});

const domainFilters = (q: Ctx["query"], podId?: string): DomainFilters => ({
  pod_id: podId ?? (q.pod_id || undefined),
  status: q.status || undefined,
  dns_verified: qOptBool(q.dns_verified),
  suspended: qOptBool(q.suspended),
  limit: qInt(q.limit, 100, 1, 500, "limit"),
  page_token: q.page_token,
});

const threadFilters = (q: Ctx["query"]) => ({
  domain: q.domain || undefined,
  domain_id: q.domain_id || undefined,
  inbox_id: q.inbox_id || undefined,
  inbox_ids: qList(q.inbox_ids).slice(0, 100),
  pod_id: q.pod_id || undefined,
  replied: qOptBool(q.replied),
  followups: qOptBool(q.followups),
  meta: metadataFiltersFromQuery(q),
});

const metricsArgs = (q: Ctx["query"]) => ({
  start: qDate(q.start ?? q.start_timestamp, "start"),
  end: qDate(q.end ?? q.end_timestamp, "end"),
  period: q.period ? qInt(q.period, 0, 1, 86400, "period") : undefined,
  limit: q.limit ? qInt(q.limit, 1000, 1, 10000, "limit") : undefined,
  descending: qBool(q.descending),
});

/** Sends honor the Idempotency-Key header. */
/** Sends: 202 when the message was queued, 200 when it went out during the request (console sends). */
const idem = (c: Ctx, run: () => Promise<unknown>) =>
  withIdempotency(c.s, c.auth.orgId, c.req.headers["idempotency-key"], `${c.req.method} ${c.req.path} ${c.req.body ?? ""}`, async () => {
    const body = await run();
    return { status: (body as { status?: string } | null)?.status === "queued" ? 202 : 200, body };
  });

function metricsRoutes(r: Router, prefix: string, scope: (c: Ctx) => { podId?: string; inbox?: string }) {
  r.get(`${prefix}/metrics/events`, async (c) =>
    queryEvents(c.s, await resolveScope(c.s, c.auth, scope(c)), { event_types: qList(c.query.event_types), ...metricsArgs(c.query) }),
  );
  r.get(`${prefix}/metrics/summary`, async (c) =>
    querySummary(c.s, c.auth.orgId, await resolveScope(c.s, c.auth, scope(c)), { start: qDate(c.query.start, "start"), end: qDate(c.query.end, "end") }),
  );
  r.get(`${prefix}/metrics/breakdown`, async (c) =>
    queryBreakdown(c.s, c.auth.orgId, await resolveScope(c.s, c.auth, scope(c)), { start: qDate(c.query.start, "start"), end: qDate(c.query.end, "end") }),
  );
  r.get(`${prefix}/metrics/heatmap`, async (c) =>
    queryHeatmap(c.s, c.auth.orgId, await resolveScope(c.s, c.auth, scope(c)), {
      event_type: c.query.event_type || undefined,
      days: c.query.days ? qInt(c.query.days, 28, 1, 90, "days") : undefined,
      tz: c.query.tz || undefined,
    }),
  );
  r.get(`${prefix}/metrics/rates`, async (c) =>
    queryRates(c.s, await resolveScope(c.s, c.auth, scope(c)), {
      rate_types: qList(c.query.rate_types),
      ...metricsArgs(c.query),
      period: c.query.period ? qInt(c.query.period, 3600, 60, 86400, "period") : undefined,
      window: c.query.window ? qInt(c.query.window, 86400, 60, 2592000, "window") : undefined,
    }),
  );
  r.get(`${prefix}/metrics/usage`, async (c) =>
    queryUsage(c.s, await resolveScope(c.s, c.auth, scope(c)), { usage_types: qList(c.query.usage_types), ...metricsArgs(c.query) }),
  );
}

export function buildRouter(): Router {
  const r = new Router();

  // Lightsail replaces the container when this fails 3 times in a row. It fails only after the database
  // has failed every query for 90s (a quick probe runs at most every 10s), so a brief blip or a slow
  // query never restarts the server, but a server whose connections are all dead does get replaced.
  r.public("GET", "/health", async () => {
    probeDb();
    const failing = dbFailingForMs();
    if (failing > 90_000) return { status: 503, body: { ok: false, database: "unavailable", failing_for_s: Math.round(failing / 1000) } };
    return { ok: true };
  });
  r.public("POST", "/", async (c) => handleSnsPost(c.s, c.json));
  r.public("POST", "/webhooks/dodo", async (c) => handleDodoWebhook(c.s, c.req.headers, c.req.body));

  /* ---------------- MCP server (JSON-RPC over HTTP, same API key) ---------------- */
  r.post("/mcp", mcpHandler(() => r));

  /* ---------------- admin (platform operator) ---------------- */
  r.admin("GET", "/admin/organizations", async (c) =>
    adminListOrganizations(c.s, { start: qDate(c.query.start, "start"), end: qDate(c.query.end, "end") }),
  );
  r.admin("POST", "/admin/organizations", async (c) => {
    const b = (c.json ?? {}) as any;
    if (!b.name) throw badRequest("name is required");
    return { status: 201, body: await createOrganization(c.s, { name: b.name, plan: b.plan, email: b.email ?? b.contact_email }) };
  });
  r.admin("PATCH", "/admin/organizations/:org", async (c) => {
    const b = (c.json ?? {}) as any;
    return updateOrganization(c.s, c.params.org, { name: b.name, plan: b.plan, contact_email: b.email ?? b.contact_email });
  });
  r.admin("DELETE", "/admin/organizations/:org", async (c) => adminDeleteOrganization(c.s, c.params.org));
  r.admin("POST", "/admin/organizations/:org/suspend", async (c) => {
    const b = (c.json ?? {}) as any;
    await suspendOrganization(c.s, c.params.org, typeof b.reason === "string" && b.reason ? b.reason.slice(0, 200) : "suspended by administrator");
    return { suspended: true };
  });
  r.admin("POST", "/admin/organizations/:org/ses-tenant", async (c) => moveOrgToTenant(c.s, c.params.org));
  r.admin("GET", "/admin/users", async (c) => adminListUsers(c.s));
  // Copies one raw email (an .eml exported from another provider) into an existing inbox with its
  // original date. No events fire and nothing is marked unread; a Message-ID already in the inbox is skipped.
  r.admin("POST", "/admin/import-raw", async (c) => {
    const b = (c.json ?? {}) as any;
    if (typeof b.inbox !== "string" || typeof b.raw_base64 !== "string") throw badRequest("inbox and raw_base64 are required");
    const folder = b.folder ?? "inbox";
    if (!["inbox", "sent", "spam"].includes(folder)) throw badRequest("folder must be inbox, sent or spam");
    return importRawMessage(c.s, { inbox: b.inbox, folder, raw: Buffer.from(b.raw_base64, "base64") });
  });
  r.admin("POST", "/admin/users", async (c) => adminCreateUser(c.s, c.json));
  r.admin("POST", "/admin/domains/:id/unsuspend", async (c) => {
    if (!(await unsuspendDomain(c.s, c.params.id))) throw notFound("Domain");
    return { unsuspended: true };
  });
  r.admin("POST", "/admin/organizations/:org/unsuspend", async (c) => unsuspendOrganization(c.s, c.params.org));
  r.admin("POST", "/admin/organizations/:org/api-keys", async (c) => ({
    status: 201,
    body: await createApiKey(c.s, await authForOrg(c.s, c.params.org), c.json ?? { name: "admin-issued" }),
  }));
  r.admin("POST", "/admin/organizations/:org/rethread", async (c) => {
    const b = (c.json ?? {}) as { dry_run?: unknown };
    return rethreadOrphanReplies(c.s, c.params.org, { dryRun: b.dry_run !== false });
  });
  r.admin("POST", "/admin/shared-domain", async (c) => ensureSharedDomain(c.s));
  // Plan limits are platform settings, so they are admin-token only. An org key must never change its own limits.
  r.admin("GET", "/admin/limits", async (c) => listLimits(c.s));
  r.admin("PATCH", "/admin/limits", async (c) => updateLimits(c.s, c.json));
  // What the database connections are doing: slow statements, pool use, running queries. See lib/dbstats.ts.
  r.admin("GET", "/admin/send-queue", async (c) => sendQueueStats(c.s));
  r.admin("GET", "/admin/retention", async (c) => retentionStatus(c.s));
  r.admin("GET", "/admin/send-dead-letters", async (c) =>
    listDeadLetters(c.s, {
      org_id: c.query.org_id,
      error_code: c.query.error_code,
      include_replayed: c.query.include_replayed === "true",
      limit: c.query.limit ? Number(c.query.limit) : undefined,
    }),
  );
  r.admin("POST", "/admin/send-dead-letters/replay", async (c) => {
    const b = (c.json ?? {}) as { org_id?: string; error_code?: string };
    return replayDeadLetters(c.s, { org_id: b.org_id, error_code: b.error_code });
  });
  r.admin("POST", "/admin/send-dead-letters/:id/replay", async (c) => replayDeadLetters(c.s, { id: c.params.id }));
  r.admin("GET", "/admin/db/activity", async (c) => dbActivity({ top: Number(c.query.top) || undefined }));
  r.admin("POST", "/admin/db/query-stats", async () => enableStatementStats());
  r.admin("GET", "/admin/billing", async (c) => adminBilling(c.s));
  r.admin("POST", "/admin/billing/sync", async (c) => syncCatalog(c.s, { force: true }));

  /* ---------------- console sign-in ---------------- */
  r.public("GET", "/auth/config", async () => ({ signup: signupEnabled() }));
  r.public("POST", "/auth/signup", async (c) => signup(c.s, c.json));
  r.public("POST", "/auth/login", async (c) =>
    login(c.s, c.json, (c.req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || c.req.headers["x-real-ip"]),
  );
  r.public("POST", "/auth/logout", async (c) => logout(c.s, c.req.headers["authorization"]));
  r.public("GET", "/auth/me", async (c) => me(c.s, c.req.headers["authorization"]));
  r.public("POST", "/auth/password", async (c) => changePassword(c.s, c.req.headers["authorization"], c.json));
  r.public("POST", "/auth/organizations", async (c) => createOwnedOrganization(c.s, c.req.headers["authorization"], c.json));

  /* ---------------- organization & keys ---------------- */
  r.get("/v0/organizations", (c) => getOrganization(c.s, c.auth));
  r.patch("/v0/organizations", (c) => {
    requireOrgKey(c.auth);
    const b = (c.json ?? {}) as any;
    return updateOrganization(c.s, c.auth.orgId, { name: b.name, contact_email: b.contact_email });
  });
  r.get("/v0/billing", (c) => getBilling(c.s, c.auth));
  r.post("/v0/billing/checkout", (c) => checkout(c.s, c.auth, c.json));
  r.post("/v0/billing/cancel", (c) => cancel(c.s, c.auth));
  r.post("/v0/billing/resume", (c) => resume(c.s, c.auth));
  r.delete("/v0/billing/scheduled-change", (c) => cancelScheduledChange(c.s, c.auth));
  r.post("/v0/billing/portal", (c) => portal(c.s, c.auth));
  r.post("/v0/billing/refresh", (c) => refresh(c.s, c.auth, c.json));
  r.get("/v0/members", (c) => listMembers(c.s, c.auth));
  r.post("/v0/members", (c) => addMember(c.s, c.auth, c.json));
  r.patch("/v0/members/:user", (c) => updateMember(c.s, c.auth, c.params.user, c.json));
  r.delete("/v0/members/:user", (c) => removeMember(c.s, c.auth, c.params.user));
  r.get("/v0/api-keys", (c) => listApiKeys(c.s, c.auth));
  r.post("/v0/api-keys", async (c) => ({ status: 201, body: await createApiKey(c.s, c.auth, c.json) }));
  r.post("/v0/api-keys/:id/rotate", (c) => rotateApiKey(c.s, c.auth, c.params.id));
  r.delete("/v0/api-keys/:id", (c) => deleteApiKey(c.s, c.auth, c.params.id));

  /* ---------------- pods ---------------- */
  r.get("/v0/pods", (c) => listPods(c.s, c.auth, { limit: qInt(c.query.limit, 20, 1, 100, "limit"), page_token: c.query.page_token }));
  r.post("/v0/pods", (c) => createPod(c.s, c.auth, c.json));
  r.post("/v0/pods/resolve", (c) => resolvePod(c.s, c.auth, c.json));
  r.post("/v0/pods/auto-assign", (c) => autoAssign(c.s, c.auth));
  r.post("/v0/pods/regroup", (c) => regroupThreads(c.s, c.auth));

  /* ---------------- imports (AgentMail) ---------------- */
  r.post("/v0/imports", (c) => startImport(c.s, c.auth, c.json));
  r.get("/v0/imports", (c) => listImports(c.s, c.auth));
  r.post("/v0/imports/lookup", (c) => lookupIds(c.s, c.auth, c.json));
  r.get("/v0/imports/:id", (c) => getImport(c.s, c.auth, c.params.id));
  r.post("/v0/imports/:id/pause", (c) => pauseImport(c.s, c.auth, c.params.id));
  r.post("/v0/imports/:id/resume", (c) => resumeImport(c.s, c.auth, c.params.id, c.json));
  r.post("/v0/imports/:id/sync", (c) => syncImport(c.s, c.auth, c.params.id, c.json));
  r.post("/v0/imports/:id/finish", (c) => finishImport(c.s, c.auth, c.params.id));
  r.post("/v0/imports/:id/cancel", (c) => cancelImport(c.s, c.auth, c.params.id));
  r.post("/v0/imports/:id/apply", (c) => applyImport(c.s, c.auth, c.params.id));
  r.post("/v0/imports/:id/discard", (c) => discardImport(c.s, c.auth, c.params.id));
  r.get("/v0/pods/:pod", (c) => getPod(c.s, c.auth, c.params.pod));
  r.patch("/v0/pods/:pod", (c) => updatePod(c.s, c.auth, c.params.pod, c.json));
  r.delete("/v0/pods/:pod", (c) => deletePod(c.s, c.auth, c.params.pod));
  r.get("/v0/pods/:pod/inboxes", async (c) => {
    await getPod(c.s, c.auth, c.params.pod);
    return listInboxes(c.s, c.auth, { ...inboxFilters(c.query), pod_id: c.params.pod });
  });
  r.post("/v0/pods/:pod/inboxes", (c) => createInbox(c.s, c.auth, c.json, c.params.pod));
  r.get("/v0/pods/:pod/threads", (c) => listThreads(c.s, c.auth, { podId: c.params.pod }, listQuery(c.query), threadFilters(c.query)));
  r.get("/v0/pods/:pod/domains", async (c) => {
    await getPod(c.s, c.auth, c.params.pod);
    return listDomains(c.s, c.auth, domainFilters(c.query, c.params.pod));
  });
  r.post("/v0/pods/:pod/domains", async (c) => ({ status: 201, body: await createDomain(c.s, c.auth, c.json, c.params.pod) }));
  r.get("/v0/pods/:pod/drafts", (c) =>
    listDrafts(c.s, c.auth, { podId: c.params.pod }, { limit: qInt(c.query.limit, 20, 1, 100, "limit"), page_token: c.query.page_token, labels: qList(c.query.labels) }),
  );
  metricsRoutes(r, "/v0/pods/:pod", (c) => ({ podId: c.params.pod }));

  /* ---------------- domains ---------------- */
  r.get("/v0/domains", (c) => listDomains(c.s, c.auth, domainFilters(c.query)));
  r.post("/v0/domains", async (c) => ({ status: 201, body: await createDomain(c.s, c.auth, c.json) }));
  r.post("/v0/domains/bulk", async (c) => ({ status: 200, body: await createDomainsBulk(c.s, c.auth, c.json) }));
  r.get("/v0/domains/:id/reputation", async (c) => getDomainReputation(c.s, await getDomainRow(c.s, c.auth, c.params.id)));
  r.get("/v0/domains/:id", async (c) => serializeDomain(c.s, await getDomainRow(c.s, c.auth, c.params.id)));
  r.patch("/v0/domains/:id", (c) => updateDomain(c.s, c.auth, c.params.id, c.json));
  r.post("/v0/domains/:id/move", (c) => moveDomain(c.s, c.auth, c.params.id, c.json));
  r.delete("/v0/domains/:id", (c) => deleteDomain(c.s, c.auth, c.params.id));
  r.post("/v0/domains/:id/verify", (c) => verifyDomain(c.s, c.auth, c.params.id));
  r.post("/v0/domains/:id/publish-dns", (c) => publishDomainDns(c.s, c.auth, c.params.id));
  r.get("/v0/domains/:id/zone-file", async (c) => ({
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: zoneFile(c.s, await getDomainRow(c.s, c.auth, c.params.id)),
  }));

  /* ---------------- inboxes ---------------- */
  r.get("/v0/inboxes", (c) => listInboxes(c.s, c.auth, inboxFilters(c.query)));
  r.post("/v0/inboxes", (c) => createInbox(c.s, c.auth, c.json));
  r.get("/v0/inboxes/:inbox", async (c) => serializeInbox(await findInbox(c.s, c.auth, c.params.inbox)));
  r.patch("/v0/inboxes/:inbox", (c) => updateInbox(c.s, c.auth, c.params.inbox, c.json));
  r.delete("/v0/inboxes/:inbox", (c) => deleteInbox(c.s, c.auth, c.params.inbox));

  /* ---------------- messages ---------------- */
  r.get("/v0/messages", (c) => listMessages(c.s, c.auth, null, listQuery(c.query)));
  r.get("/v0/messages/search", (c) =>
    searchMessages(c.s, c.auth, null, { q: c.query.q ?? "", limit: qInt(c.query.limit, 20, 1, 100, "limit"), include_spam: qBool(c.query.include_spam) }),
  );
  r.get("/v0/inboxes/:inbox/messages", (c) => listMessages(c.s, c.auth, c.params.inbox, listQuery(c.query)));
  r.get("/v0/inboxes/:inbox/messages/search", (c) =>
    searchMessages(c.s, c.auth, c.params.inbox, { q: c.query.q ?? "", limit: qInt(c.query.limit, 20, 1, 100, "limit"), include_spam: qBool(c.query.include_spam) }),
  );
  r.post("/v0/inboxes/:inbox/messages/send", (c) => idem(c, () => sendMessage(c.s, c.auth, c.params.inbox, c.json)));
  r.post("/v0/messages/send-batch", (c) => idem(c, () => sendBatch(c.s, c.auth, c.json)));
  r.get("/v0/inboxes/:inbox/messages/:msg", (c) => getMessage(c.s, c.auth, c.params.inbox, c.params.msg));
  r.patch("/v0/inboxes/:inbox/messages/:msg", (c) => updateMessage(c.s, c.auth, c.params.inbox, c.params.msg, c.json));
  r.get("/v0/inboxes/:inbox/messages/:msg/raw", (c) => getRawMessage(c.s, c.auth, c.params.inbox, c.params.msg));
  r.get("/v0/inboxes/:inbox/messages/:msg/attachments/:att", (c) =>
    getAttachment(c.s, c.auth, c.params.inbox, c.params.msg, c.params.att, c.query.disposition === "inline"),
  );
  r.post("/v0/inboxes/:inbox/messages/:msg/reply", (c) => idem(c, () => replyToMessage(c.s, c.auth, c.params.inbox, c.params.msg, c.json)));
  r.post("/v0/inboxes/:inbox/messages/:msg/reply-all", (c) =>
    idem(c, () => replyToMessage(c.s, c.auth, c.params.inbox, c.params.msg, c.json, true)),
  );
  r.post("/v0/inboxes/:inbox/messages/:msg/forward", (c) => idem(c, () => forwardMessage(c.s, c.auth, c.params.inbox, c.params.msg, c.json)));

  /* ---------------- threads ---------------- */
  r.get("/v0/threads", (c) => listThreads(c.s, c.auth, {}, listQuery(c.query), threadFilters(c.query)));
  r.get("/v0/threads/:thread", (c) => getThread(c.s, c.auth, c.params.thread));
  r.patch("/v0/threads/:thread", (c) => updateThread(c.s, c.auth, c.params.thread, c.json));
  r.delete("/v0/threads/:thread", (c) => deleteThread(c.s, c.auth, c.params.thread));
  r.get("/v0/threads/:thread/attachments/:att", (c) =>
    getThreadAttachment(c.s, c.auth, c.params.thread, c.params.att, undefined, c.query.disposition === "inline"),
  );
  r.get("/v0/inboxes/:inbox/threads", (c) => listThreads(c.s, c.auth, { inbox: c.params.inbox }, listQuery(c.query), threadFilters(c.query)));
  r.get("/v0/inboxes/:inbox/threads/:thread", (c) => getThread(c.s, c.auth, c.params.thread, c.params.inbox, qBool(c.query.include_spam, true)));
  r.patch("/v0/inboxes/:inbox/threads/:thread", (c) => updateThread(c.s, c.auth, c.params.thread, c.json, c.params.inbox));
  r.delete("/v0/inboxes/:inbox/threads/:thread", (c) => deleteThread(c.s, c.auth, c.params.thread, c.params.inbox));
  r.get("/v0/inboxes/:inbox/threads/:thread/attachments/:att", (c) =>
    getThreadAttachment(c.s, c.auth, c.params.thread, c.params.att, c.params.inbox, c.query.disposition === "inline"),
  );

  /* ---------------- drafts ---------------- */
  const draftList = (c: Ctx) => ({ limit: qInt(c.query.limit, 20, 1, 100, "limit"), page_token: c.query.page_token, labels: qList(c.query.labels) });
  r.get("/v0/drafts", (c) => listDrafts(c.s, c.auth, {}, draftList(c)));
  r.get("/v0/drafts/:draft", (c) => getDraft(c.s, c.auth, c.params.draft));
  r.get("/v0/inboxes/:inbox/drafts", (c) => listDrafts(c.s, c.auth, { inbox: c.params.inbox }, draftList(c)));
  r.post("/v0/inboxes/:inbox/drafts", (c) => createDraft(c.s, c.auth, c.params.inbox, c.json));
  r.get("/v0/inboxes/:inbox/drafts/:draft", (c) => getDraft(c.s, c.auth, c.params.draft, c.params.inbox));
  r.patch("/v0/inboxes/:inbox/drafts/:draft", (c) => updateDraft(c.s, c.auth, c.params.draft, c.json, c.params.inbox));
  r.delete("/v0/inboxes/:inbox/drafts/:draft", (c) => deleteDraft(c.s, c.auth, c.params.draft, c.params.inbox));
  r.post("/v0/inboxes/:inbox/drafts/:draft/send", (c) => idem(c, () => sendDraft(c.s, c.auth, c.params.draft, c.json, c.params.inbox)));

  /* ---------------- metadata ---------------- */
  r.post("/v0/metadata/sync", (c) => syncMetadata(c.s, c.auth, c.json));

  /* ---------------- webhooks ---------------- */
  r.get("/v0/webhooks", (c) => listWebhooks(c.s, c.auth));
  r.post("/v0/webhooks", (c) => createWebhook(c.s, c.auth, c.json));
  r.get("/v0/webhooks/:id", (c) => getWebhook(c.s, c.auth, c.params.id));
  r.patch("/v0/webhooks/:id", (c) => updateWebhook(c.s, c.auth, c.params.id, c.json));
  r.delete("/v0/webhooks/:id", (c) => deleteWebhook(c.s, c.auth, c.params.id));
  r.get("/v0/webhook-deliveries", (c) =>
    listDeliveries(c.s, c.auth, { status: c.query.status || undefined, webhook_id: c.query.webhook_id || undefined, limit: qInt(c.query.limit, 50, 1, 200, "limit") }),
  );
  r.get("/v0/events", async (c) =>
    listActivity(c.s, await resolveScope(c.s, c.auth, {}), {
      event_type: c.query.event_type || undefined,
      limit: qInt(c.query.limit, 50, 1, 200, "limit"),
      start: qDate(c.query.start, "start"),
      end: qDate(c.query.end, "end"),
    }),
  );

  /* ---------------- lists & suppressions ---------------- */
  r.get("/v0/lists", (c) => listEntries(c.s, c.auth, { direction: c.query.direction, type: c.query.type }));
  r.post("/v0/lists", async (c) => ({ status: 201, body: await createEntry(c.s, c.auth, c.json) }));
  r.delete("/v0/lists/:id", (c) => deleteEntry(c.s, c.auth, c.params.id));
  r.get("/v0/suppressions", (c) => listSuppressions(c.s, c.auth, { limit: qInt(c.query.limit, 100, 1, 1000, "limit"), reason: c.query.reason }));
  r.delete("/v0/suppressions/:address", (c) => deleteSuppression(c.s, c.auth, c.params.address));

  /* ---------------- metrics ---------------- */
  metricsRoutes(r, "/v0", () => ({}));
  metricsRoutes(r, "/v0/inboxes/:inbox", (c) => ({ inbox: c.params.inbox }));

  for (const [method, path] of MANAGER_ONLY) r.guard(method, path, (c) => requireManager(c.auth));
  return r;
}
