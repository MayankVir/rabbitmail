/**
 * The console's date filter: a preset (Today, Last 7 days ...) or a custom pair of dates, turned
 * into an API start/end. Days are the viewer's local days, so "Today" starts at local midnight.
 * Charts can look back 90 days (the API's limit).
 */

export const PRESETS = {
  today: { label: "Today", short: "today" },
  yesterday: { label: "Yesterday", short: "yesterday" },
  "24h": { label: "Last 24 hours", short: "24h" },
  "7d": { label: "Last 7 days", short: "7d" },
  "30d": { label: "Last 30 days", short: "30d" },
  this_month: { label: "This month", short: "this month" },
  last_month: { label: "Last month", short: "last month" },
  "90d": { label: "Last 90 days", short: "90d" },
  custom: { label: "Custom range", short: "custom" },
} as const;
export type Preset = keyof typeof PRESETS;

export interface DateRange {
  preset: Preset;
  /** Custom only: first and last day, inclusive, as yyyy-mm-dd. */
  from?: string;
  to?: string;
}

export interface ResolvedRange {
  start: Date;
  /** null: up to now (the chart keeps updating). */
  end: Date | null;
  /** Seconds per chart bucket: hourly up to 2 days, every 6 hours up to 14, then daily. */
  period: number;
  /** Rolling-rate grid step: the bucket, or 5 minutes when the range is under an hour. */
  ratePeriod: number;
  spanHours: number;
  /** For headings: "Today", "Last 7 days", "Dec 1 – Dec 5". */
  label: string;
  /** For stat labels: "today", "7d", "Dec 1 – 5". */
  short: string;
  /** Mid-sentence: "today", "the last 7 days", "Dec 1 – Dec 5". */
  phrase: string;
  /** "Hourly", "Every 6 hours", "Daily". */
  bucketLabel: string;
  /** start=...&end=... for the API (end left out when it is now). */
  query: string;
  live: boolean;
  /** false in the first 5 minutes of a range: too short for a rate point. */
  ratesReady: boolean;
}

export const DEFAULT_RANGE: DateRange = { preset: "24h" };
export const MAX_DAYS = 90;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** yyyy-mm-dd in local time, the format of <input type="date">. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function parseYmd(s: string | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The earliest day a custom range may start on. */
export function minDay(now: number): Date {
  return addDays(midnight(new Date(now)), -(MAX_DAYS - 1));
}

const fmtDay = (d: Date, withYear: boolean) =>
  d.toLocaleDateString(undefined, withYear ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });

function customLabel(from: Date, lastDay: Date, now: Date): string {
  const withYear = from.getFullYear() !== now.getFullYear() || lastDay.getFullYear() !== now.getFullYear();
  if (from.getTime() === lastDay.getTime()) return fmtDay(from, withYear);
  return `${fmtDay(from, withYear)} – ${fmtDay(lastDay, withYear)}`;
}

/** Turn a range into API dates. now is a timestamp; pass 0 before the page has mounted to get null. */
export function resolveRange(r: DateRange, now: number): ResolvedRange | null {
  if (!now) return null;
  const n = new Date(now);
  const today = midnight(n);
  let start: Date;
  let end: Date | null = null;
  let label: string = PRESETS[r.preset]?.label ?? PRESETS["24h"].label;
  let short: string = PRESETS[r.preset]?.short ?? PRESETS["24h"].short;

  switch (r.preset) {
    case "today":
      start = today;
      break;
    case "yesterday":
      start = addDays(today, -1);
      end = today;
      break;
    case "7d":
      start = addDays(today, -6);
      break;
    case "30d":
      start = addDays(today, -29);
      break;
    case "this_month":
      start = new Date(n.getFullYear(), n.getMonth(), 1);
      break;
    case "last_month":
      start = new Date(n.getFullYear(), n.getMonth() - 1, 1);
      end = new Date(n.getFullYear(), n.getMonth(), 1);
      break;
    case "90d":
      start = minDay(now);
      break;
    case "custom": {
      const min = minDay(now);
      let from = parseYmd(r.from) ?? today;
      let to = parseYmd(r.to) ?? from;
      if (to < from) [from, to] = [to, from];
      if (from < min) from = min;
      if (to < min) to = min; // a saved range can age past the limit
      if (to > today) to = today;
      if (from > to) from = to;
      start = from;
      const after = addDays(to, 1);
      end = after > n ? null : after;
      label = customLabel(from, to, n);
      short = label;
      break;
    }
    default: {
      // Last 24 hours, from the start of that local hour so the request stays the same for an hour.
      const t = new Date(now - DAY);
      start = new Date(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours());
    }
  }

  const spanMs = (end ?? n).getTime() - start.getTime();
  const period = spanMs <= 2 * DAY ? 3600 : spanMs <= 14 * DAY ? 6 * 3600 : 86400;
  const bucketLabel = period === 3600 ? "Hourly" : period === 86400 ? "Daily" : "Every 6 hours";
  const query = `start=${start.toISOString()}${end ? `&end=${end.toISOString()}` : ""}`;
  return {
    start,
    end,
    period,
    ratePeriod: spanMs < HOUR ? 300 : period,
    spanHours: Math.max(1, Math.round(spanMs / HOUR)),
    label,
    short,
    phrase: r.preset === "custom" ? label : /^Last \d/.test(label) ? `the ${label.toLowerCase()}` : label.toLowerCase(),
    bucketLabel,
    query,
    live: end === null,
    ratesReady: spanMs >= (spanMs < HOUR ? 300_000 : HOUR),
  };
}

const SHIFT_DAYS: Partial<Record<Preset, number>> = { today: 1, yesterday: 1, "24h": 1, "7d": 7, "30d": 30 };
const COMPARE_LABEL: Partial<Record<Preset, string>> = {
  today: "vs yesterday at this time",
  yesterday: "vs the day before",
  "24h": "vs the 24 hours before",
  "7d": "vs the 7 days before",
  "30d": "vs the 30 days before",
};

/**
 * The same stretch of time one period earlier, for "vs yesterday at this time" comparisons. A range
 * running to now compares with the same hours of the earlier period, so a half-finished today is
 * never set against a whole yesterday. null when the earlier period is past the 90-day limit.
 */
export function previousRange(r: DateRange, res: ResolvedRange | null, now: number): { query: string; label: string } | null {
  if (!res || !now) return null;
  const end = res.end ?? new Date(now);
  const shift = (SHIFT_DAYS[r.preset] ?? 0) * DAY || end.getTime() - res.start.getTime();
  const start = new Date(res.start.getTime() - shift);
  if (now - start.getTime() > MAX_DAYS * DAY - HOUR) return null;
  const prevEnd = new Date(end.getTime() - shift);
  return { query: `start=${start.toISOString()}&end=${prevEnd.toISOString()}`, label: COMPARE_LABEL[r.preset] ?? "vs the period before" };
}
