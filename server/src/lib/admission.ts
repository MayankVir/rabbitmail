/**
 * Admission control for sends, checked before a send does any database work:
 *  - The database is falling behind (lib/dbstats.ts dbPressure): refuse with 429 and Retry-After,
 *    instead of queueing more work until every request times out.
 *  - One organization already has too many sends in progress: refuse with 429. A burst then
 *    proceeds at the pace the API can actually finish, and one busy org cannot fill the whole
 *    connection pool for everyone else.
 *
 * Both are per process. A refused send never reached SES, so the client can retry it safely.
 */
import type { Services } from "./services";
import { ApiError } from "./errors";
import { dbPressure } from "./dbstats";

/** Sends one organization may have in progress at once in this process. */
const PER_ORG = Math.max(1, Number(process.env.RM_SEND_CONCURRENCY_PER_ORG ?? 10));

const inflight = new WeakMap<Services, Map<string, number>>();
const stats = { busy_refused: 0, concurrency_refused: 0, in_progress: 0 };

function countsFor(s: Services) {
  let m = inflight.get(s);
  if (!m) inflight.set(s, (m = new Map()));
  return m;
}

/** Take a send slot for the org, or throw 429. Call the returned function when the send is done. */
export function admitSend(s: Services, orgId: string, limit = PER_ORG): () => void {
  const busy = dbPressure();
  if (busy) {
    stats.busy_refused++;
    throw new ApiError(429, "server_busy", "The service is under heavy load; this message was not sent", "Retry after the number of seconds in the Retry-After header.", {
      retry_after_sec: 2,
      reason: busy,
    });
  }
  const m = countsFor(s);
  const n = m.get(orgId) ?? 0;
  if (n >= limit) {
    stats.concurrency_refused++;
    throw new ApiError(429, "too_many_concurrent_sends", `At most ${limit} sends can be in progress at once; this message was not sent`, "Wait for earlier sends to finish, then retry after Retry-After seconds.", {
      limit,
      retry_after_sec: 1,
    });
  }
  m.set(orgId, n + 1);
  stats.in_progress++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    stats.in_progress--;
    const left = (m.get(orgId) ?? 1) - 1;
    if (left > 0) m.set(orgId, left);
    else m.delete(orgId);
  };
}

export function admissionStats() {
  return { ...stats, per_org_limit: PER_ORG };
}
