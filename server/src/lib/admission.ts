/**
 * Admission control for accepting sends, checked before a send does any database work:
 *  - The database is busy or failing (lib/dbstats.ts dbPressure): wait for it to recover, checking
 *    every 200 ms, and refuse with 429 and Retry-After only if it has not within the wait. A burst
 *    that briefly fills the connection pool is then absorbed instead of bounced back to the client.
 *  - One organization already has many sends being accepted at once: wait for a slot (up to
 *    RM_SEND_ADMISSION_WAIT_MS, then 429). Accepting is quick (it only saves and queues), so a burst
 *    is taken in at the pace the database can write, and one busy org cannot fill the whole
 *    connection pool for everyone else.
 *
 * Both are per process. A refused send was never saved or sent, so the client can retry it safely.
 */
import type { Services } from "./services";
import { ApiError } from "./errors";
import { dbPressure } from "./dbstats";

/** Sends one organization may have being accepted at once in this process. */
const PER_ORG = Math.max(1, Number(process.env.RM_SEND_CONCURRENCY_PER_ORG ?? 10));
/** How long a send waits for a slot before it is refused. */
const MAX_WAIT_MS = Math.max(0, Number(process.env.RM_SEND_ADMISSION_WAIT_MS ?? 20_000));

const inflight = new WeakMap<Services, Map<string, number>>();
const waiting = new WeakMap<Services, Map<string, (() => void)[]>>();
const stats = { busy_refused: 0, busy_waited: 0, concurrency_refused: 0, in_progress: 0, waited: 0, waiting: 0 };

function waitersFor(s: Services, orgId: string) {
  let m = waiting.get(s);
  if (!m) waiting.set(s, (m = new Map()));
  let q = m.get(orgId);
  if (!q) m.set(orgId, (q = []));
  return q;
}

function countsFor(s: Services) {
  let m = inflight.get(s);
  if (!m) inflight.set(s, (m = new Map()));
  return m;
}

/**
 * Take a send slot for the org, waiting for one if all are taken (first come, first served).
 * Throws 429 when the database is failing or no slot frees up in time. Call the returned function
 * when the send has been accepted or has failed.
 */
export async function admitSend(s: Services, orgId: string, limit = PER_ORG, maxWaitMs = MAX_WAIT_MS): Promise<() => void> {
  const deadline = Date.now() + maxWaitMs;
  let busy = dbPressure();
  if (busy) {
    stats.busy_waited++;
    while (busy && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, Math.min(200, Math.max(1, deadline - Date.now()))));
      busy = dbPressure();
    }
  }
  if (busy) {
    stats.busy_refused++;
    throw new ApiError(429, "server_busy", "The service is under heavy load; this message was not accepted", "Retry after the number of seconds in the Retry-After header.", {
      retry_after_sec: 2,
      reason: busy,
    });
  }
  const m = countsFor(s);
  if ((m.get(orgId) ?? 0) >= limit) {
    stats.waited++;
    stats.waiting++;
    const q = waitersFor(s, orgId);
    const got = await new Promise<boolean>((resolve) => {
      const wake = () => (clearTimeout(timer), resolve(true));
      const timer = setTimeout(() => {
        const i = q.indexOf(wake);
        if (i >= 0) q.splice(i, 1);
        resolve(false);
      }, Math.max(0, deadline - Date.now()));
      q.push(wake);
    });
    stats.waiting--;
    if (!got) {
      stats.concurrency_refused++;
      throw new ApiError(429, "too_many_concurrent_sends", `More than ${limit} sends were already being accepted; this message was not accepted`, "Retry after Retry-After seconds.", {
        limit,
        retry_after_sec: 1,
      });
    }
    // The slot was handed over by the send that released it: the count already includes us.
  } else {
    m.set(orgId, (m.get(orgId) ?? 0) + 1);
  }
  stats.in_progress++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    stats.in_progress--;
    const next = waitersFor(s, orgId).shift();
    if (next) return next(); // hand the slot straight to the next waiting send
    const left = (m.get(orgId) ?? 1) - 1;
    if (left > 0) m.set(orgId, left);
    else m.delete(orgId);
  };
}

export function admissionStats() {
  return { ...stats, per_org_limit: PER_ORG, max_wait_ms: MAX_WAIT_MS };
}
