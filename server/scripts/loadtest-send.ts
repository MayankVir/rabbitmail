/**
 * Send load test: fires sends at a steady rate and reports how the API and the database held up.
 *
 *   RM_API_URL=https://api.rabbitmail.cc \
 *   RM_API_KEY=rm_...            # a key of the org to test with (its own org only)
 *   RM_ADMIN_TOKEN=...           # optional: adds database numbers from /admin/db/activity
 *   npm run loadtest:send -- --inbox you@yourdomain.com --rate 10 --seconds 60
 *
 * Mail goes to the SES mailbox simulator (success@simulator.amazonses.com) unless --to is given:
 * SES accepts it and reports it delivered, but nobody receives it and reputation is not affected.
 *
 * Sends are fired on a fixed schedule whether or not earlier ones have answered (like real clients),
 * so a slow API shows up as rising latency and errors, not as a slower test.
 */
const args = Object.fromEntries(
  process.argv.slice(2).reduce<[string, string][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const api = (process.env.RM_API_URL ?? "https://api.rabbitmail.cc").replace(/\/$/, "");
const key = process.env.RM_API_KEY;
const admin = process.env.RM_ADMIN_TOKEN;
const inbox = args.inbox;
const rate = Number(args.rate ?? 5);
const seconds = Number(args.seconds ?? 30);
const to = args.to ?? "success@simulator.amazonses.com";
const timeoutMs = Number(args.timeout ?? 30_000);

if (!key || !inbox || !(rate > 0) || !(seconds > 0)) {
  console.error("Set RM_API_KEY and pass --inbox <address> [--rate 5] [--seconds 30] [--to address]. See the top of this file.");
  process.exit(1);
}
if (rate * seconds > 5000) {
  console.error(`That is ${rate * seconds} emails; keep a run under 5000 (SES daily quota and your plan's daily limit).`);
  process.exit(1);
}

type Shape = { sql: string; count: number };
async function dbActivity(): Promise<any | null> {
  if (!admin) return null;
  try {
    const r = await fetch(`${api}/admin/db/activity?top=500`, { headers: { authorization: `Bearer ${admin}` }, signal: AbortSignal.timeout(30_000) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

const results: { ms: number; status: number; code?: string }[] = [];
async function sendOne(i: number) {
  const t0 = performance.now();
  try {
    const r = await fetch(`${api}/v0/inboxes/${encodeURIComponent(inbox)}/messages/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ to, subject: `Load test ${new Date().toISOString()} #${i}`, text: `Load test message ${i}.`, labels: ["loadtest"] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body: any = await r.json().catch(() => ({}));
    results.push({ ms: performance.now() - t0, status: r.status, code: r.ok ? undefined : body?.code });
  } catch (e: any) {
    results.push({ ms: performance.now() - t0, status: 0, code: e?.name === "TimeoutError" ? "client_timeout" : "network_error" });
  }
}

const pct = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : 0);

async function main() {
  const total = Math.round(rate * seconds);
  console.log(`Sending ${total} emails from ${inbox} to ${to} at ${rate}/s for ${seconds}s via ${api}`);
  const before = await dbActivity();
  const started = performance.now();
  const inflight: Promise<void>[] = [];
  for (let i = 0; i < total; i++) {
    const due = started + (i * 1000) / rate;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    inflight.push(sendOne(i + 1));
    if ((i + 1) % Math.max(1, Math.round(rate * 10)) === 0) {
      const ok = results.filter((r) => r.status === 200).length;
      console.log(`  ${i + 1}/${total} fired, ${results.length} answered, ${ok} ok`);
    }
  }
  await Promise.all(inflight);
  const elapsed = (performance.now() - started) / 1000;
  // Give background work (webhooks, SES delivery notifications) a moment before reading the database numbers.
  await new Promise((r) => setTimeout(r, 15_000));
  const after = await dbActivity();

  const ok = results.filter((r) => r.status === 200);
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  const byCode = new Map<string, number>();
  for (const r of results) byCode.set(r.status === 200 ? "200" : `${r.status} ${r.code ?? ""}`.trim(), (byCode.get(r.status === 200 ? "200" : `${r.status} ${r.code ?? ""}`.trim()) ?? 0) + 1);

  console.log(`\nAnswered ${results.length} in ${elapsed.toFixed(1)}s (${(results.length / elapsed).toFixed(1)}/s); ${ok.length} sent`);
  console.log(`Responses: ${[...byCode].map(([k, v]) => `${k} × ${v}`).join(", ")}`);
  console.log(`Latency of successful sends (ms): p50 ${pct(lat, 50).toFixed(0)}, p95 ${pct(lat, 95).toFixed(0)}, p99 ${pct(lat, 99).toFixed(0)}, max ${(lat.at(-1) ?? 0).toFixed(0)}`);

  if (before && after && before.since === after.since && ok.length) {
    const prev = new Map<string, number>((before.busiest_statements ?? []).map((s: Shape) => [s.sql, s.count]));
    const diff = (after.busiest_statements ?? [])
      .map((s: Shape) => ({ sql: s.sql, n: s.count - (prev.get(s.sql) ?? 0) }))
      .filter((d: { n: number }) => d.n > 0)
      .sort((a: { n: number }, b: { n: number }) => b.n - a.n);
    const queries = diff.reduce((n: number, d: { n: number }) => n + d.n, 0);
    console.log(`\nDatabase during the run (whole API, other traffic included):`);
    console.log(`  ${queries} statements, ${(queries / ok.length).toFixed(1)} per email sent`);
    for (const d of diff.slice(0, 12)) console.log(`  ${String(d.n).padStart(7)}  ${d.sql.replace(/\s+/g, " ").slice(0, 110)}`);
    console.log(`  pool: ${JSON.stringify(after.pool)}`);
    console.log(`  connect timeouts during run: ${(after.pool?.connect_timeouts ?? 0) - (before.pool?.connect_timeouts ?? 0)}`);
    console.log(`  background queue: ${JSON.stringify(after.background)}`);
  } else if (admin) {
    console.log("\n(Database numbers unavailable: no admin access, or the API restarted during the run.)");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
