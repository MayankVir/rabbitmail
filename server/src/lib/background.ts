/**
 * Work that runs after the response is sent: publishing events to webhooks and WebSockets, and
 * saving a sent message whose database write failed on the first try.
 *
 * Tasks run a few at a time, so a burst of sends turns into a steady trickle of database work
 * instead of hundreds of queries at once. Nothing here is the only copy of anything: events sit in
 * the events table until published (the sweeper republishes stragglers), so a full queue or a
 * restart only delays delivery.
 */
import type { Services } from "./services";

type Task = { name: string; run: () => Promise<unknown> };

interface Queue {
  tasks: Task[];
  running: number;
  idle: Array<() => void>;
}

const queues = new WeakMap<Services, Queue>();
/** How many tasks run at once per process. */
const CONCURRENCY = 4;
/** Beyond this the oldest work is dropped; events are picked up again by the sweeper. */
const MAX_QUEUED = 5_000;

const stats = { queued: 0, done: 0, failed: 0, dropped: 0, maxDepth: 0 };

function queueFor(s: Services): Queue {
  let q = queues.get(s);
  if (!q) queues.set(s, (q = { tasks: [], running: 0, idle: [] }));
  return q;
}

/** Run `run` after the current request, at most CONCURRENCY at a time. Errors are logged, never thrown. */
export function defer(s: Services, name: string, run: () => Promise<unknown>) {
  const q = queueFor(s);
  if (q.tasks.length >= MAX_QUEUED) {
    q.tasks.shift();
    stats.dropped++;
    s.log("warn", "background queue full; dropped oldest task", { name });
  }
  q.tasks.push({ name, run });
  stats.queued++;
  stats.maxDepth = Math.max(stats.maxDepth, q.tasks.length);
  pump(s, q);
}

function pump(s: Services, q: Queue) {
  while (q.running < CONCURRENCY && q.tasks.length) {
    const t = q.tasks.shift()!;
    q.running++;
    // setImmediate: never start the work inside the caller's await chain (the request returns first).
    setImmediate(() => {
      t.run()
        .then(() => void stats.done++)
        .catch((e) => {
          stats.failed++;
          s.log("warn", "background task failed", { name: t.name, error: String((e as Error)?.message ?? e) });
        })
        .finally(() => {
          q.running--;
          if (q.tasks.length) pump(s, q);
          else if (q.running === 0) for (const r of q.idle.splice(0)) r();
        });
    });
  }
}

/** Resolves when every queued and running task has finished (tests, graceful shutdown). */
export async function drainBackground(s: Services): Promise<void> {
  const q = queues.get(s);
  while (q && (q.tasks.length || q.running)) await new Promise<void>((r) => q.idle.push(r));
}

export function backgroundStats(s?: Services) {
  const q = s ? queues.get(s) : undefined;
  return { ...stats, depth: q?.tasks.length ?? 0, running: q?.running ?? 0, concurrency: CONCURRENCY };
}
