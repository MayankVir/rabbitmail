/**
 * Plan limits live in the plan_limits table so they can be changed without a deploy.
 * They are soft limits enforced by this code; the Amazon SES account quotas sit above them.
 * `config.plans` is the in-memory copy every check reads. It is loaded at start and updated on save.
 */
import type { Db } from "../lib/db";
import type { Plan, Services } from "../lib/services";
import { DEFAULT_PLANS } from "../lib/services";
import { badRequest } from "../lib/errors";
import { parse, z } from "../lib/validate";

/** API field → table column, in the order the settings page shows them. */
export const LIMIT_FIELDS = [
  ["dailySend", "daily_send"],
  ["monthlySend", "monthly_send"],
  ["sendPerSecond", "send_per_second"],
  ["domains", "domains"],
  ["inboxes", "inboxes"],
  ["inboxesPerDomain", "inboxes_per_domain"],
  ["pods", "pods"],
  ["apiRps", "api_rps"],
  ["storageGb", "storage_gb"],
] as const satisfies readonly (readonly [keyof Plan, string])[];

const count = z.number().int().min(0).max(100_000_000).nullable();
const PlanInput = z.object({
  dailySend: count,
  monthlySend: count,
  sendPerSecond: count,
  domains: count,
  inboxes: count,
  inboxesPerDomain: count,
  pods: count,
  apiRps: z.number().int().min(1).max(100_000),
  storageGb: count,
});
const UpdateLimits = z.object({ plans: z.record(z.string(), PlanInput.partial()) });

type Row = Record<string, number | null>;

const fromRow = (r: Row): Plan => Object.fromEntries(LIMIT_FIELDS.map(([k, col]) => [k, r[col] ?? null])) as unknown as Plan;

async function upsert(db: Db, name: string, p: Plan, overwrite: boolean) {
  const cols = LIMIT_FIELDS.map(([, c]) => c);
  const vals = LIMIT_FIELDS.map(([k]) => p[k]);
  const conflict = overwrite
    ? `UPDATE SET ${cols.map((c, i) => `${c} = $${i + 2}::int`).join(", ")}, updated_at = now()`
    : "NOTHING";
  await db.exec(
    `INSERT INTO plan_limits (plan, ${cols.join(", ")})
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}::int`).join(", ")})
     ON CONFLICT (plan) DO ${conflict}`,
    [name, ...vals],
  );
}

/** Start-up: create rows for any plan that has none, then load every row into config.plans. */
export async function loadPlanLimits(s: Services): Promise<void> {
  for (const [name, p] of Object.entries(DEFAULT_PLANS)) await upsert(s.db, name, p, false);
  const rows = await s.db.query<Row & { plan: string }>("SELECT * FROM plan_limits");
  for (const r of rows) s.config.plans[r.plan as string] = fromRow(r);
}

export async function listLimits(s: Services) {
  const rows = await s.db.query<{ plan: string; updated_at: string }>("SELECT plan, updated_at FROM plan_limits");
  const updated = new Map(rows.map((r) => [r.plan, r.updated_at]));
  const order = Object.keys(DEFAULT_PLANS);
  const names = Object.keys(s.config.plans).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return { plans: names.map((name) => ({ plan: name, ...s.config.plans[name], updated_at: updated.get(name) ?? null })) };
}

/** Save the given fields for existing plans. Applies immediately to this process. */
export async function updateLimits(s: Services, body: unknown) {
  const input = parse(UpdateLimits, body);
  for (const name of Object.keys(input.plans)) {
    if (!s.config.plans[name]) throw badRequest(`Unknown plan: ${name}`, `Plans are: ${Object.keys(s.config.plans).join(", ")}.`);
  }
  const next: Record<string, Plan> = {};
  for (const [name, patch] of Object.entries(input.plans)) next[name] = { ...s.config.plans[name], ...patch } as Plan;
  await s.db.tx(async (db) => {
    for (const [name, p] of Object.entries(next)) await upsert(db, name, p, true);
  });
  Object.assign(s.config.plans, next);
  return listLimits(s);
}
