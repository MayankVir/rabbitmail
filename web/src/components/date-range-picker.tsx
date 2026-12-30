"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { CalendarIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { DEFAULT_RANGE, PRESETS, minDay, resolveRange, ymd, type DateRange, type Preset, type ResolvedRange } from "@/lib/date-range";

/* The chosen range is shared by every page and kept across reloads (localStorage). */
const KEY = "rm.date-range";
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const read = () => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};

/* The current minute. 0 while prerendering, so nothing is fetched until the page runs in a browser. */
const subscribeMinute = (l: () => void) => {
  const id = setInterval(l, 60_000);
  return () => clearInterval(id);
};
const minuteNow = () => Math.floor(Date.now() / 60_000) * 60_000;

export function useDateRange(): [DateRange, ResolvedRange | null, (r: DateRange) => void] {
  const raw = useSyncExternalStore(subscribe, read, () => "");
  const now = useSyncExternalStore(subscribeMinute, minuteNow, () => 0);
  const range = useMemo<DateRange>(() => {
    try {
      const r = raw ? (JSON.parse(raw) as DateRange) : DEFAULT_RANGE;
      return r && r.preset in PRESETS ? r : DEFAULT_RANGE;
    } catch {
      return DEFAULT_RANGE;
    }
  }, [raw]);
  const resolved = useMemo(() => resolveRange(range, now), [range, now]);
  const set = useCallback((r: DateRange) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(r));
    } catch {
      /* storage blocked: the choice lasts until the page reloads */
    }
    listeners.forEach((l) => l());
  }, []);
  return [range, resolved, set];
}

const ORDER: Preset[] = ["today", "yesterday", "24h", "7d", "30d", "this_month", "last_month", "90d"];

/** Preset menu, plus two date fields for a custom range. */
export function DateRangePicker({ range, resolved, onChange }: { range: DateRange; resolved: ResolvedRange | null; onChange: (r: DateRange) => void }) {
  const now = useSyncExternalStore(subscribeMinute, minuteNow, () => 0);
  const min = now ? ymd(minDay(now)) : undefined;
  const max = now ? ymd(new Date(now)) : undefined;
  const lastDay = (r: ResolvedRange) => ymd(new Date((r.end ?? new Date(now)).getTime() - 1));

  const choose = (p: Preset) => {
    // Start a custom range from the dates on screen, so it can be adjusted from there.
    if (p === "custom" && resolved) onChange({ preset: "custom", from: ymd(resolved.start), to: lastDay(resolved) });
    else onChange({ preset: p });
  };
  const from = range.preset === "custom" && resolved ? ymd(resolved.start) : "";
  const to = range.preset === "custom" && resolved ? lastDay(resolved) : "";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={range.preset} onValueChange={(v) => choose(v as Preset)}>
        <SelectTrigger className="w-44" aria-label="Date range">
          <CalendarIcon className="text-muted-foreground" />
          <SelectValue />
        </SelectTrigger>
        {/* Opens below the button: centred on the selected item, the top options went off screen. */}
        <SelectContent position="popper" align="end">
          {ORDER.map((p) => (
            <SelectItem key={p} value={p}>
              {PRESETS[p].label}
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value="custom">Custom range…</SelectItem>
        </SelectContent>
      </Select>
      {range.preset === "custom" ? (
        <div className="flex items-center gap-1.5">
          <Input
            type="date"
            aria-label="From"
            className="h-9 w-36"
            min={min}
            max={max}
            value={from}
            onChange={(e) => e.target.value && onChange({ preset: "custom", from: e.target.value, to: e.target.value > to ? e.target.value : to })}
          />
          <span className="text-xs text-muted-foreground">to</span>
          <Input
            type="date"
            aria-label="To"
            className="h-9 w-36"
            min={min}
            max={max}
            value={to}
            onChange={(e) => e.target.value && onChange({ preset: "custom", from: e.target.value < from ? e.target.value : from, to: e.target.value })}
          />
        </div>
      ) : null}
    </div>
  );
}

/** The picker wired to the shared range: drop it into a page header. */
export function SharedDateRangePicker() {
  const [range, resolved, set] = useDateRange();
  return <DateRangePicker range={range} resolved={resolved} onChange={set} />;
}
