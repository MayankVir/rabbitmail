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
