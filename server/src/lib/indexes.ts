/**
 * Indexes for the queries that ran slowest in production (see GET /admin/db/activity). They are
 * built with CREATE INDEX CONCURRENTLY after the server starts, not in a migration: a plain CREATE
 * INDEX on the big messages and events tables would block every write until it finished, and a
 * migration runs before the server answers health checks.
 *
 * A concurrent build interrupted by a restart leaves an INVALID index behind; it is dropped and
 * built again. With PGlite (tests, local) there is no maintenance connection and the indexes are
 * created the plain way.
 */
import type { Services } from "./services";
import { maintenanceRunner } from "./maintenance";

export const INDEXES: { name: string; on: string; why: string }[] = [
  {
    name: "events_type_created_idx",
    on: "events (event_type, created_at)",
    why: "every minute the reputation sweeps look for bounces and complaints in the last hour across all orgs",
  },
  {
    name: "events_created_inbox_idx",
    on: "events (created_at) INCLUDE (inbox_id)",
    why: "the usage snapshot lists inboxes active in the last 2 hours",
  },
  {
    name: "events_org_type_count_idx",
    on: "events (org_id, event_type, created_at) INCLUDE (count)",
    why: "every send sums the org's sends for the day (and month) to check the plan limit",
  },
  {
    name: "messages_org_dir_idx",
    on: "messages (org_id, direction, created_at) INCLUDE (size_bytes)",
    why: "storage totals and sent/received counts per org had no index on org_id and read the whole table",
  },
  {
    name: "messages_inbox_dir_idx",
    on: "messages (inbox_id, direction, created_at DESC, id DESC)",
    why: "the inbox list shows each inbox's last sent and last received message",
  },
  // Usage totals (billing page, metrics, the usage snapshot): with size_bytes in the index the sums are
  // answered from the index alone instead of reading every message row (rows hold whole bodies).
  {
    name: "messages_inbox_size_idx",
    on: "messages (inbox_id) INCLUDE (size_bytes)",
    why: "storage and message count per inbox read every message of the inbox from the table",
  },
  {
    name: "messages_pod_size_idx",
    on: "messages (pod_id) INCLUDE (size_bytes) WHERE pod_id IS NOT NULL",
    why: "storage and message count per pod read every message of the pod from the table",
  },
  {
    name: "threads_org_live_idx",
    on: "threads (org_id) WHERE message_count > 0",
    why: "thread count per org checked message_count on every thread row",
  },
  {
    name: "threads_inbox_live_idx",
    on: "threads (inbox_id) WHERE message_count > 0",
    why: "thread count per inbox checked message_count on every thread row",
  },
  {
    name: "threads_pod_live_idx",
    on: "threads (pod_id) WHERE message_count > 0 AND pod_id IS NOT NULL",
    why: "thread count per pod checked message_count on every thread row",
  },
  // Metrics charts and summaries per inbox and pod (the org one already has count included).
  {
    name: "events_inbox_type_count_idx",
    on: "events (inbox_id, event_type, created_at) INCLUDE (count)",
    why: "inbox metrics, polled often by API clients, fetched every event row to add up count",
  },
  {
    name: "events_pod_type_count_idx",
    on: "events (pod_id, event_type, created_at) INCLUDE (count) WHERE pod_id IS NOT NULL",
    why: "pod metrics fetched every event row to add up count",
  },
  // Allow and block lists are read on every send and every received message.
  {
    name: "list_entries_org_dir_idx",
    on: "list_entries (org_id, direction) INCLUDE (pod_id, inbox_id, list_type, entry)",
    why: "the list check on each send and receive read the whole list_entries table",
  },
  // Hourly retention (domain/retention.ts) deletes old rows by age.
  {
    name: "webhook_deliveries_updated_idx",
    on: "webhook_deliveries (updated_at)",
    why: "the retention job removes delivery records older than 30 days",
  },
  {
    name: "idempotency_keys_created_idx",
    on: "idempotency_keys (created_at)",
    why: "the retention job removes idempotency keys older than 24 hours",
  },
  {
    name: "inboxes_domain_name_idx",
    on: "inboxes (split_part(address, '@', 2))",
    why: "domain pages and filters match inboxes by the domain part of the address",
  },
];

export async function ensureIndexes(s: Services, log: (msg: string) => void = (m) => console.log(m)) {
  const run = maintenanceRunner();
  const built: string[] = [];
  for (const ix of INDEXES) {
    const row = await s.db.one<{ valid: boolean }>(
      `SELECT i.indisvalid AS valid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = $1 AND c.relkind = 'i'`,
      [ix.name],
    );
    if (row?.valid) continue;
    if (!run) {
      await s.db.exec(`CREATE INDEX IF NOT EXISTS ${ix.name} ON ${ix.on}`);
      built.push(ix.name);
      continue;
    }
    if (row && !row.valid) await run(`DROP INDEX CONCURRENTLY IF EXISTS ${ix.name}`);
    const t0 = Date.now();
    log(JSON.stringify({ level: "info", msg: "building index", index: ix.name }));
    await run(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${ix.name} ON ${ix.on}`);
    log(JSON.stringify({ level: "info", msg: "index built", index: ix.name, seconds: Math.round((Date.now() - t0) / 1000) }));
    built.push(ix.name);
  }
  return built;
}
