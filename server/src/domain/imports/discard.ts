/**
 * Rolling an import back. Runs in the worker, in batches, so it can undo any amount of mail.
 *
 * Staged imports (the normal case): everything lives in the hidden staging organization, so the
 * whole staging organization goes: messages and their stored files, domains (and their registration
 * with the email provider), then the organization row, which cascades to everything left.
 *
 * Imports from before staging wrote straight into the organization. For those only what the import
 * itself created goes: rows it recorded in import_id_map that carry its AgentMail markers, and list
 * entries / suppressions it added. Anything the organization had before is never touched.
 */
import type { Services } from "../../lib/services";
import { deleteDomainRow } from "../domains";
import type { ImportRow } from "./engine";

const BATCH = 500;

export async function discardStep(s: Services, imp: ImportRow, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    const more = imp.staging_org_id ? await purgeStaging(s, imp.staging_org_id) : await purgeDirect(s, imp);
    if (!more) {
      await s.db.exec("DELETE FROM import_id_map WHERE import_id = $1::uuid", [imp.id]);
      // Nothing of the import is kept: its report and per-inbox counts describe data that no longer exists.
      await s.db.exec("DELETE FROM import_inboxes WHERE import_id = $1::uuid", [imp.id]);
      await s.db.exec(
        `UPDATE imports SET status = 'discarded', report = '{}'::jsonb, staging_org_id = NULL, secret_enc = NULL, error = NULL,
                finished_at = now(), updated_at = now() WHERE id = $1::uuid`,
        [imp.id],
      );
      return false;
    }
  }
  return true;
}

async function deleteMessages(s: Services, ids: string[]) {
  if (!ids.length) return;
  const keys = await s.db.query<{ k: string }>(
    `SELECT raw_key AS k FROM messages WHERE id = ANY($1::uuid[]) AND raw_key IS NOT NULL
     UNION ALL SELECT body_key FROM messages WHERE id = ANY($1::uuid[]) AND body_key IS NOT NULL
     UNION ALL SELECT s3_key FROM attachments WHERE message_id = ANY($1::uuid[])`,
    [ids],
  );
  for (let i = 0; i < keys.length; i += 1000) {
    await s.blob.delete(keys.slice(i, i + 1000).map((r) => r.k)).catch((e) => s.log("warn", "import discard: blob delete failed", { error: String(e) }));
  }
  await s.db.exec("DELETE FROM events WHERE message_id = ANY($1::uuid[])", [ids]);
  await s.db.exec("DELETE FROM messages WHERE id = ANY($1::uuid[])", [ids]);
}

/** One batch. Returns true while there is more to do. */
async function purgeStaging(s: Services, org: string): Promise<boolean> {
  const exists = await s.db.one("SELECT 1 AS ok FROM organizations WHERE id = $1::uuid AND staging_for IS NOT NULL", [org]);
  if (!exists) return false;
  const msgs = await s.db.query<{ id: string }>("SELECT id FROM messages WHERE org_id = $1::uuid LIMIT $2::int", [org, BATCH]);
  if (msgs.length) {
    await deleteMessages(s, msgs.map((m) => m.id));
    return true;
  }
  const domains = await s.db.query<any>("SELECT * FROM domains WHERE org_id = $1::uuid LIMIT 20", [org]);
  if (domains.length) {
    for (const d of domains) await deleteDomainRow(s, d);
    return true;
  }
  // Threads, inboxes, drafts, lists, suppressions, webhooks, events, pods, id map: all cascade.
  await s.db.exec("DELETE FROM organizations WHERE id = $1::uuid AND staging_for IS NOT NULL", [org]);
  return false;
}

async function purgeDirect(s: Services, imp: ImportRow): Promise<boolean> {
  const org = imp.org_id;
  const mapped = (kind: string) =>
    `SELECT target_id::uuid FROM import_id_map WHERE import_id = '${imp.id}'::uuid AND kind = '${kind}'`;
  const msgs = await s.db.query<{ id: string }>(
    `SELECT id FROM messages WHERE org_id = $1::uuid AND id IN (${mapped("message")}) AND metadata ? 'agentmail_message_id' LIMIT $2::int`,
    [org, BATCH],
  );
  if (msgs.length) {
    await deleteMessages(s, msgs.map((m) => m.id));
    return true;
  }
  await s.db.exec(
    `DELETE FROM threads t WHERE t.org_id = $1::uuid AND t.metadata ? 'agentmail_thread_id' AND t.id IN (${mapped("thread")})
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id)`,
    [org],
  );
  await s.db.exec(`DELETE FROM drafts WHERE org_id = $1::uuid AND client_id LIKE 'agentmail:%' AND id IN (${mapped("draft")})`, [org]);
  await s.db.exec(`DELETE FROM webhooks WHERE org_id = $1::uuid AND client_id LIKE 'agentmail:%' AND id IN (${mapped("webhook")})`, [org]);
  await s.db.exec(
    `DELETE FROM inboxes i WHERE i.org_id = $1::uuid AND i.metadata ? 'agentmail_inbox_id' AND i.id IN (${mapped("inbox")})
       AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.inbox_id = i.id)`,
    [org],
  );
  // Domains the import registered (created after it started), once nothing else lives on them.
  const domains = await s.db.query<any>(
    `SELECT d.* FROM domains d WHERE d.org_id = $1::uuid AND d.id IN (${mapped("domain")}) AND d.created_at >= $2::timestamptz
       AND NOT EXISTS (SELECT 1 FROM inboxes i WHERE i.domain_id = d.id)`,
    [org, imp.created_at],
  );
  for (const d of domains) await deleteDomainRow(s, d);
  await s.db.exec(
    `DELETE FROM pods p WHERE p.org_id = $1::uuid AND p.metadata ? 'agentmail_pod_id' AND p.id IN (${mapped("pod")})
       AND NOT EXISTS (SELECT 1 FROM domains d WHERE d.pod_id = p.id) AND NOT EXISTS (SELECT 1 FROM inboxes i WHERE i.pod_id = p.id)`,
    [org],
  );
  await s.db.exec("DELETE FROM suppressions WHERE org_id = $1::uuid AND detail = 'Imported from AgentMail' AND created_at >= $2::timestamptz", [org, imp.created_at]);
  // Lists carry AgentMail's own reasons, so they are matched on the import's time window and its default reason.
  await s.db.exec(
    `DELETE FROM list_entries WHERE org_id = $1::uuid AND pod_id IS NULL AND inbox_id IS NULL AND created_at >= $2::timestamptz
       AND created_at <= coalesce($3::timestamptz, now())`,
    [org, imp.created_at, imp.finished_at],
  );
  return false;
}
