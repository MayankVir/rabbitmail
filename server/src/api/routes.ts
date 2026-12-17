/** Every RabbitMail HTTP route. Paths follow AgentMail's v0 API. */
import { Router, type Ctx } from "./router";
import { qBool, qDate, qInt, qList, qOptBool } from "../lib/validate";
import { badRequest, notFound } from "../lib/errors";
import { listLimits, updateLimits } from "../domain/limits";
import { getOrganization, createOrganization, unsuspendOrganization, updateOrganization } from "../domain/orgs";
import { createApiKey, deleteApiKey, listApiKeys, rotateApiKey } from "../domain/apiKeys";
import { createPod, deletePod, getPod, listPods } from "../domain/pods";
import {
  createDomain,
  createDomainsBulk,
  deleteDomain,
  ensureSharedDomain,
  getDomainRow,
  listDomains,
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
  sendMessage,
  updateMessage,
  type ListQuery,
} from "../domain/messages";
import { deleteThread, getThread, getThreadAttachment, listThreads, updateThread } from "../domain/threads";
import { createDraft, deleteDraft, getDraft, listDrafts, sendDraft, updateDraft } from "../domain/drafts";
import { createWebhook, deleteWebhook, getWebhook, listDeliveries, listWebhooks, updateWebhook } from "../domain/webhooks";
import { createEntry, deleteEntry, deleteSuppression, listEntries, listSuppressions } from "../domain/lists";
import { listActivity, queryEvents, queryRates, queryUsage, resolveScope } from "../domain/metrics";
import { withIdempotency } from "../domain/idempotency";
import { authForOrg } from "../domain/internalAuth";
import { handleSnsPost } from "../domain/sns";
import { publishDomainDns } from "../domain/spaceship";

const listQuery = (q: Ctx["query"]): ListQuery => ({
  limit: qInt(q.limit, 20, 1, 100, "limit"),
  page_token: q.page_token,
  labels: qList(q.labels),
  before: qDate(q.before, "before"),
  after: qDate(q.after, "after"),
  ascending: qBool(q.ascending),
  include_spam: qBool(q.include_spam),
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
});

const metricsArgs = (q: Ctx["query"]) => ({
  start: qDate(q.start ?? q.start_timestamp, "start"),
  end: qDate(q.end ?? q.end_timestamp, "end"),
  period: q.period ? qInt(q.period, 0, 1, 86400, "period") : undefined,
  limit: q.limit ? qInt(q.limit, 1000, 1, 10000, "limit") : undefined,
  descending: qBool(q.descending),
});

/** Sends honor the Idempotency-Key header. */
const idem = (c: Ctx, run: () => Promise<unknown>) =>
  withIdempotency(c.s, c.auth.orgId, c.req.headers["idempotency-key"], `${c.req.method} ${c.req.path} ${c.req.body ?? ""}`, async () => ({
    status: 200,
    body: await run(),
  }));

function metricsRoutes(r: Router, prefix: string, scope: (c: Ctx) => { podId?: string; inbox?: string }) {
  r.get(`${prefix}/metrics/events`, async (c) =>
    queryEvents(c.s, await resolveScope(c.s, c.auth, scope(c)), { event_types: qList(c.query.event_types), ...metricsArgs(c.query) }),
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

  r.public("GET", "/health", async () => ({ ok: true }));
  r.public("POST", "/", async (c) => handleSnsPost(c.s, c.json));

  /* ---------------- MCP server (JSON-RPC over HTTP, same API key) ---------------- */
  r.post("/mcp", mcpHandler(() => r));

  /* ---------------- admin (platform operator) ---------------- */
  r.admin("POST", "/admin/organizations", async (c) => {
    const b = (c.json ?? {}) as any;
    if (!b.name) throw badRequest("name is required");
    return { status: 201, body: await createOrganization(c.s, { name: b.name, plan: b.plan, email: b.email ?? b.contact_email }) };
  });
  r.admin("PATCH", "/admin/organizations/:org", async (c) => {
    const b = (c.json ?? {}) as any;
    return updateOrganization(c.s, c.params.org, { plan: b.plan, contact_email: b.email ?? b.contact_email });
  });
  r.admin("POST", "/admin/domains/:id/unsuspend", async (c) => {
    if (!(await unsuspendDomain(c.s, c.params.id))) throw notFound("Domain");
    return { unsuspended: true };
  });
  r.admin("POST", "/admin/organizations/:org/unsuspend", async (c) => unsuspendOrganization(c.s, c.params.org));
  r.admin("POST", "/admin/organizations/:org/api-keys", async (c) => ({
    status: 201,
    body: await createApiKey(c.s, await authForOrg(c.s, c.params.org), c.json ?? { name: "admin-issued" }),
  }));
  r.admin("POST", "/admin/shared-domain", async (c) => ensureSharedDomain(c.s));
  // Plan limits are platform settings, so they are admin-token only. An org key must never change its own limits.
  r.admin("GET", "/admin/limits", async (c) => listLimits(c.s));
  r.admin("PATCH", "/admin/limits", async (c) => updateLimits(c.s, c.json));

  /* ---------------- organization & keys ---------------- */
  r.get("/v0/organizations", (c) => getOrganization(c.s, c.auth));
  r.get("/v0/api-keys", (c) => listApiKeys(c.s, c.auth));
  r.post("/v0/api-keys", async (c) => ({ status: 201, body: await createApiKey(c.s, c.auth, c.json) }));
  r.post("/v0/api-keys/:id/rotate", (c) => rotateApiKey(c.s, c.auth, c.params.id));
  r.delete("/v0/api-keys/:id", (c) => deleteApiKey(c.s, c.auth, c.params.id));

  /* ---------------- pods ---------------- */
  r.get("/v0/pods", (c) => listPods(c.s, c.auth, { limit: qInt(c.query.limit, 20, 1, 100, "limit"), page_token: c.query.page_token }));
  r.post("/v0/pods", (c) => createPod(c.s, c.auth, c.json));
  r.get("/v0/pods/:pod", (c) => getPod(c.s, c.auth, c.params.pod));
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
  r.get("/v0/inboxes/:inbox/messages/:msg", (c) => getMessage(c.s, c.auth, c.params.inbox, c.params.msg));
  r.patch("/v0/inboxes/:inbox/messages/:msg", (c) => updateMessage(c.s, c.auth, c.params.inbox, c.params.msg, c.json));
  r.get("/v0/inboxes/:inbox/messages/:msg/raw", (c) => getRawMessage(c.s, c.auth, c.params.inbox, c.params.msg));
  r.get("/v0/inboxes/:inbox/messages/:msg/attachments/:att", (c) => getAttachment(c.s, c.auth, c.params.inbox, c.params.msg, c.params.att));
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
  r.get("/v0/threads/:thread/attachments/:att", (c) => getThreadAttachment(c.s, c.auth, c.params.thread, c.params.att));
  r.get("/v0/inboxes/:inbox/threads", (c) => listThreads(c.s, c.auth, { inbox: c.params.inbox }, listQuery(c.query), threadFilters(c.query)));
  r.get("/v0/inboxes/:inbox/threads/:thread", (c) => getThread(c.s, c.auth, c.params.thread, c.params.inbox, qBool(c.query.include_spam, true)));
  r.patch("/v0/inboxes/:inbox/threads/:thread", (c) => updateThread(c.s, c.auth, c.params.thread, c.json, c.params.inbox));
  r.delete("/v0/inboxes/:inbox/threads/:thread", (c) => deleteThread(c.s, c.auth, c.params.thread, c.params.inbox));
  r.get("/v0/inboxes/:inbox/threads/:thread/attachments/:att", (c) =>
    getThreadAttachment(c.s, c.auth, c.params.thread, c.params.att, c.params.inbox),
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

  /* ---------------- webhooks ---------------- */
  r.get("/v0/webhooks", (c) => listWebhooks(c.s, c.auth));
  r.post("/v0/webhooks", (c) => createWebhook(c.s, c.auth, c.json));
  r.get("/v0/webhooks/:id", (c) => getWebhook(c.s, c.auth, c.params.id));
  r.patch("/v0/webhooks/:id", (c) => updateWebhook(c.s, c.auth, c.params.id, c.json));
  r.delete("/v0/webhooks/:id", (c) => deleteWebhook(c.s, c.auth, c.params.id));
  r.get("/v0/webhook-deliveries", (c) =>
    listDeliveries(c.s, c.auth, { status: c.query.status || undefined, limit: qInt(c.query.limit, 50, 1, 200, "limit") }),
  );
  r.get("/v0/events", async (c) =>
    listActivity(c.s, await resolveScope(c.s, c.auth, {}), {
      event_type: c.query.event_type || undefined,
      limit: qInt(c.query.limit, 50, 1, 200, "limit"),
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

  return r;
}
