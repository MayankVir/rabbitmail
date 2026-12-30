/**
 * Join replies that started a thread of their own because the message they answer was not here
 * yet. Typical case: mail sent through AgentMail after the import copied history; the lead's
 * reply arrived here (MX already moved) with nothing to attach to. Once a catch-up brings the
 * original in, this moves the reply's thread into the original's thread.
 *
 * A thread is joined only when:
 * - it was started here (not copied from AgentMail, whose grouping we keep as is),
 * - its first message references (In-Reply-To / References) a message in another thread of the
 *   same inbox, and that message is older.
 * The whole thread moves: later messages in it (our replies to the reply) belong there too.
 */
import type { Services } from "../lib/services";

export interface RethreadMove {
  from_thread_id: string;
  to_thread_id: string;
  inbox_id: string;
  subject: string | null;
  messages: number;
}

const MAX_ROUNDS = 5;

async function candidates(s: Services, orgId: string): Promise<RethreadMove[]> {
  // Reads every thread's first message in the org: allow longer than the API's 25s statement limit.
  return s.db.tx(async (db) => {
    await db.exec("SET LOCAL statement_timeout = '5min'");
    return db.query<RethreadMove>(
    `WITH firsts AS (
       SELECT DISTINCT ON (m.thread_id) m.thread_id, m.inbox_id, m.created_at,
              array_remove(array_prepend(m.in_reply_to, m.references_ids), NULL) AS refs
         FROM messages m JOIN threads t ON t.id = m.thread_id
        WHERE m.org_id = $1::uuid AND NOT (coalesce(t.metadata, '{}'::jsonb) ? 'agentmail_thread_id')
        ORDER BY m.thread_id, m.created_at, m.id
     )
     SELECT f.thread_id AS from_thread_id, p.thread_id AS to_thread_id, f.inbox_id, t.subject,
            (SELECT count(*)::int FROM messages x WHERE x.thread_id = f.thread_id) AS messages
       FROM firsts f
       JOIN threads t ON t.id = f.thread_id
       JOIN LATERAL (
         SELECT p.thread_id FROM messages p
          WHERE p.inbox_id = f.inbox_id AND p.thread_id <> f.thread_id AND p.created_at <= f.created_at
            AND (p.rfc_message_id = ANY(f.refs) OR p.alt_message_id = ANY(f.refs))
          ORDER BY p.created_at DESC LIMIT 1
       ) p ON true
      WHERE cardinality(f.refs) > 0`,
      [orgId],
    );
  });
}

/** Find (dry run) or join orphaned reply threads in one organization. */
export async function rethreadOrphanReplies(s: Services, orgId: string, opts: { dryRun?: boolean } = {}) {
  const moved: RethreadMove[] = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const found = await candidates(s, orgId);
    if (opts.dryRun) return { dry_run: true, count: found.length, moves: found };
    // A thread that is itself about to move is not a target this round.
    const leaving = new Set(found.map((m) => m.from_thread_id));
    const now = found.filter((m) => !leaving.has(m.to_thread_id));
    if (!now.length) break;
    for (const m of now) {
      // Messages are only re-pointed, never deleted. The emptied thread row goes only once no
      // message refers to it (messages cascade on thread delete, so this guard matters).
      await s.db.tx(async (db) => {
        const before = (await db.one<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE thread_id = ANY($1::uuid[])", [[m.from_thread_id, m.to_thread_id]]))!.n;
        await db.exec(
          `UPDATE messages SET thread_id = $2::uuid, pod_id = (SELECT pod_id FROM threads WHERE id = $2::uuid)
            WHERE thread_id = $1::uuid`,
          [m.from_thread_id, m.to_thread_id],
        );
        const after = (await db.one<{ n: number }>("SELECT count(*)::int AS n FROM messages WHERE thread_id = $1::uuid", [m.to_thread_id]))!.n;
        if (after !== before) throw new Error(`rethread ${m.from_thread_id}: expected ${before} messages, found ${after}`);
        await db.exec("DELETE FROM threads t WHERE t.id = $1::uuid AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.thread_id = t.id)", [m.from_thread_id]);
        await db.exec("SELECT refresh_thread($1::uuid)", [m.to_thread_id]);
      });
      moved.push(m);
    }
  }
  return { dry_run: false, count: moved.length, moves: moved };
}
