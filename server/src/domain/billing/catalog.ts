/**
 * What can be bought. Limits for each plan live in plan_limits; this is the price list and the add-ons.
 * Free and enterprise are not sold here: free is where every organization starts, enterprise is arranged by us.
 */
import type { Plan } from "../../lib/services";

export interface PaidPlan {
  plan: string;
  name: string;
  priceCents: number;
}

/** Self-serve plans, cheapest first. */
export const PAID_PLANS: PaidPlan[] = [
  { plan: "starter", name: "Starter", priceCents: 1200 },
  { plan: "pro", name: "Pro", priceCents: 2400 },
  { plan: "business", name: "Business", priceCents: 4900 },
  { plan: "startup", name: "Startup", priceCents: 14900 },
];

export type AddonKey = "sends" | "domains" | "storage";

export interface Addon {
  key: AddonKey;
  name: string;
  description: string;
  priceCents: number;
  /** Most of one add-on a subscription can hold. */
  max: number;
}

export const ADDONS: Addon[] = [
  { key: "sends", name: "Extra sends", description: "1,000 more emails a month and 100 more a day", priceCents: 100, max: 500 },
  { key: "domains", name: "Extra domain", description: "One more custom domain", priceCents: 100, max: 500 },
  { key: "storage", name: "Extra storage", description: "50 GB more stored mail", priceCents: 200, max: 100 },
];

export const paidPlan = (plan: string) => PAID_PLANS.find((p) => p.plan === plan);
export const addonOf = (key: string) => ADDONS.find((a) => a.key === key);

/** Keep only known add-ons with a positive whole quantity. */
export function cleanAddons(raw: unknown): Partial<Record<AddonKey, number>> {
  const out: Partial<Record<AddonKey, number>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const a of ADDONS) {
    const n = Math.floor(Number((raw as Record<string, unknown>)[a.key] ?? 0));
    if (n > 0) out[a.key] = Math.min(n, a.max);
  }
  return out;
}

/** A plan's limits with add-ons on top. Unlimited stays unlimited. */
export function withAddons(p: Plan, raw: unknown): Plan {
  const a = cleanAddons(raw);
  if (!a.sends && !a.domains && !a.storage) return p;
  const plus = (v: number | null, n: number) => (v === null ? null : v + n);
  return {
    ...p,
    dailySend: plus(p.dailySend, 100 * (a.sends ?? 0)),
    monthlySend: plus(p.monthlySend, 1000 * (a.sends ?? 0)),
    domains: plus(p.domains, a.domains ?? 0),
    storageGb: plus(p.storageGb ?? null, 50 * (a.storage ?? 0)),
  };
}

/** Monthly price in cents for a plan with add-ons. */
export function monthlyCents(plan: string, raw: unknown): number {
  const a = cleanAddons(raw);
  return (paidPlan(plan)?.priceCents ?? 0) + ADDONS.reduce((sum, x) => sum + x.priceCents * (a[x.key] ?? 0), 0);
}
