"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CalendarIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { filterTrigger } from "@/components/filters";
import { DEFAULT_RANGE, MAX_DAYS, PRESETS, minDay, parseYmd, resolveRange, ymd, type DateRange, type Preset, type ResolvedRange } from "@/lib/date-range";
import { cn } from "@/lib/utils";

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

/* ---------- calendar helpers (local days) ---------- */

const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const sameDay = (a: Date | null, b: Date | null) => !!a && !!b && a.getTime() === b.getTime();
const daysBetween = (a: Date, b: Date) => Math.round((day0(b).getTime() - day0(a).getTime()) / 86400_000);
const clamp = (d: Date, lo: Date, hi: Date) => (d < lo ? lo : d > hi ? hi : d);

/** First day of the week for the viewer's locale: 0 Sunday, 1 Monday. */
function weekStart(): number {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay ?? 7;
    return first % 7;
  } catch {
    return 0;
  }
}

/** "Dec 25 – 31", "Nov 28 – Dec 4", "Dec 31". */
function spanText(a: Date, b: Date, now: Date): string {
  const yr = a.getFullYear() !== now.getFullYear() || b.getFullYear() !== now.getFullYear();
  const md = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(yr ? { year: "numeric" } : {}) });
  if (sameDay(a, b)) return md(a);
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() && !yr) return `${md(a)} – ${b.getDate()}`;
  return `${md(a)} – ${md(b)}`;
}

/** First and last day a resolved range covers. */
function daysOf(r: ResolvedRange, now: number): [Date, Date] {
  const last = new Date((r.end ?? new Date(now)).getTime() - 1);
  return [day0(r.start), day0(last)];
}

const PRESET_GROUPS: Preset[][] = [
  ["today", "yesterday", "24h"],
  ["7d", "30d", "90d"],
  ["this_month", "last_month"],
];

/* ---------- one month ---------- */

function Month({
  month,
  first,
  min,
  max,
  today,
  from,
  to,
  focus,
  onPick,
  onHover,
  onFocusDay,
}: {
  month: Date;
  first: number;
  min: Date;
  max: Date;
  today: Date;
  from: Date | null;
  to: Date | null;
  focus: Date;
  onPick: (d: Date) => void;
  onHover: (d: Date | null) => void;
  onFocusDay: (d: Date) => void;
}) {
  const lead = (month.getDay() - first + 7) % 7;
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  // Always six rows, so the popover keeps its size while paging through months.
  const cells = Array.from({ length: 42 }, (_, i) => (i < lead || i >= lead + count ? null : new Date(month.getFullYear(), month.getMonth(), i - lead + 1)));
  const names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + ((first + i) % 7)).toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2));
  const lo = from && to ? (from < to ? from : to) : from;
  const hi = from && to ? (from < to ? to : from) : from;

  return (
    <div className="w-[252px]">
      <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted-foreground" aria-hidden>
        {names.map((n, i) => (
          <span key={i} className="flex h-8 items-center justify-center">
            {n}
          </span>
        ))}
      </div>
      <div role="grid" aria-label={month.toLocaleDateString(undefined, { month: "long", year: "numeric" })} className="grid grid-cols-7" onMouseLeave={() => onHover(null)}>
        {cells.map((d, i) => {
          if (!d) return <span key={i} className="h-9" aria-hidden />;
          const disabled = d < min || d > max;
          const start = sameDay(d, lo);
          const end = sameDay(d, hi);
          const inside = !!lo && !!hi && d > lo && d < hi;
          const edge = start || end;
          const col = i % 7;
          return (
            <span
              key={i}
              role="gridcell"
              className={cn(
                "relative flex h-9 items-center justify-center",
                (inside || (edge && lo && hi && !sameDay(lo, hi))) && "bg-brand/10",
                start && "rounded-l-lg",
                end && "rounded-r-lg",
                inside && col === 0 && "rounded-l-lg",
                inside && col === 6 && "rounded-r-lg",
              )}
            >
              <button
                type="button"
                data-day={ymd(d)}
                disabled={disabled}
                tabIndex={sameDay(d, focus) ? 0 : -1}
                aria-pressed={edge || inside}
                aria-label={d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                onClick={() => onPick(d)}
                onMouseEnter={() => !disabled && onHover(d)}
                onFocus={() => onFocusDay(d)}
                className={cn(
                  "relative flex size-9 items-center justify-center rounded-lg text-sm tabular-nums outline-none transition-colors duration-100",
                  "focus-visible:ring-2 focus-visible:ring-ring",
                  disabled ? "cursor-not-allowed text-muted-foreground/35" : "hover:bg-accent",
                  inside && "text-foreground hover:bg-brand/15",
                  edge && "bg-brand font-semibold text-brand-foreground hover:bg-brand",
                  sameDay(d, today) && !edge && "font-semibold text-brand",
                )}
              >
                {d.getDate()}
                {sameDay(d, today) ? <span className={cn("absolute bottom-1 size-1 rounded-full", edge ? "bg-brand-foreground" : "bg-brand")} aria-hidden /> : null}
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- the picker ---------- */

/**
 * A button that shows the range ("Last 7 days · Dec 25 – 31") and opens presets next to a calendar.
 * A preset applies at once; a custom range is two clicks on the calendar, then Apply. Hovering a
 * preset previews its days on the calendar. Arrow keys move between days, Page Up/Down between months.
 */
export function DateRangePicker({ range, resolved, onChange, align = "end" }: { range: DateRange; resolved: ResolvedRange | null; onChange: (r: DateRange) => void; align?: "start" | "end" }) {
  const now = useSyncExternalStore(subscribeMinute, minuteNow, () => 0);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<Date | null>(null);
  const [to, setTo] = useState<Date | null>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const [preview, setPreview] = useState<Preset | null>(null);
  const [view, setView] = useState<Date>(() => new Date());
  const [focusDay, setFocus] = useState<Date>(() => new Date());
  const [first, setFirst] = useState(0);
  const keyboard = useRef(false);
  const gridRef = useRef<HTMLDivElement>(null);

  const today = now ? day0(new Date(now)) : day0(new Date());
  const min = now ? minDay(now) : today;

  // Start from what is on screen each time the popover opens.
  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (!o || !resolved || !now) return;
    const [a, b] = daysOf(resolved, now);
    setFrom(a);
    setTo(b);
    setHover(null);
    setPreview(null);
    setView(new Date(b.getFullYear(), b.getMonth(), 1));
    setFocus(b);
    setFirst(weekStart());
  };

  useEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${ymd(focusDay)}"]`)?.focus();
  }, [focusDay, view]);

  if (!resolved || !now) {
    return (
      <button type="button" disabled className={filterTrigger(false, "w-40 opacity-60")}>
        <CalendarIcon className="text-muted-foreground" />
        <span className="text-muted-foreground">Loading…</span>
      </button>
    );
  }

  const [curFrom, curTo] = daysOf(resolved, now);
  const nowDate = new Date(now);
  const isPreset = range.preset !== "custom";
  const showSpan = isPreset && range.preset !== "24h";

  // What the calendar shows: a hovered preset, a range being picked, or the draft.
  const pv = preview ? resolveRange({ preset: preview }, now) : null;
  const [shownFrom, shownTo] = pv ? daysOf(pv, now) : [from, to ?? (from && hover ? hover : null)];

  const left = addMonths(view, -1);
  const canBack = view > new Date(min.getFullYear(), min.getMonth(), 1);
  const canForward = view < new Date(today.getFullYear(), today.getMonth(), 1);

  const pick = (d: Date) => {
    setPreview(null);
    if (!from || to) {
      setFrom(d);
      setTo(null);
    } else if (d < from) {
      setTo(from);
      setFrom(d);
    } else {
      setTo(d);
    }
  };

  const moveFocus = (d: Date) => {
    const next = clamp(d, min, today);
    keyboard.current = true;
    setFocus(next);
    const m = new Date(next.getFullYear(), next.getMonth(), 1);
    if (m > view) setView(m);
    else if (m < addMonths(view, -1)) setView(addMonths(m, 1));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Move from the day the key was pressed on (the focus state may not have caught up yet).
    const focus = parseYmd((e.target as HTMLElement).dataset.day) ?? focusDay;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in step) moveFocus(addDays(focus, step[e.key]));
    else if (e.key === "PageUp") moveFocus(new Date(focus.getFullYear(), focus.getMonth() - 1, focus.getDate()));
    else if (e.key === "PageDown") moveFocus(new Date(focus.getFullYear(), focus.getMonth() + 1, focus.getDate()));
    else if (e.key === "Home") moveFocus(addDays(focus, -((focus.getDay() - first + 7) % 7)));
    else if (e.key === "End") moveFocus(addDays(focus, 6 - ((focus.getDay() - first + 7) % 7)));
    else return;
    e.preventDefault();
  };

  const footer = pv
    ? `${spanText(shownFrom!, shownTo!, nowDate)} · ${daysBetween(shownFrom!, shownTo!) + 1} day${daysBetween(shownFrom!, shownTo!) ? "s" : ""}`
    : from && to
      ? `${spanText(from, to, nowDate)} · ${daysBetween(from, to) + 1} day${daysBetween(from, to) ? "s" : ""}`
      : from
        ? "Now pick the last day"
        : "Pick the first day";
  const changed = !!from && !!to && (isPreset || !sameDay(from, curFrom) || !sameDay(to, curTo));

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger className={filterTrigger(false)} aria-label={`Date range: ${resolved.label}`}>
        <CalendarIcon className="text-muted-foreground" />
        <span className="font-medium">{resolved.label}</span>
        {showSpan ? <span className="hidden text-muted-foreground md:inline">{spanText(curFrom, curTo, nowDate)}</span> : null}
        <ChevronDownIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className="w-auto max-w-[calc(100vw-1rem)] p-0"
        // Focus the last day of the range rather than the first preset (which would preview "Today").
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          requestAnimationFrame(() => gridRef.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true }));
        }}
      >
        <div className="flex flex-col sm:flex-row">
          {/* Presets: grouped by kind, so the list reads as three short choices rather than eight. */}
          <div className="border-b border-border p-2 sm:w-44 sm:border-r sm:border-b-0" onMouseLeave={() => setPreview(null)}>
            <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Quick ranges</p>
            <div className="grid grid-cols-2 gap-0.5 sm:grid-cols-1">
              {PRESET_GROUPS.map((g, gi) => (
                <div key={gi} className={cn("contents sm:block", gi > 0 && "sm:mt-1 sm:border-t sm:border-border sm:pt-1")}>
                  {g.map((p) => {
                    const on = range.preset === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        onMouseEnter={() => setPreview(p)}
                        onFocus={() => setPreview(p)}
                        onBlur={() => setPreview(null)}
                        onClick={() => {
                          onChange({ preset: p });
                          setOpen(false);
                        }}
                        className={cn(
                          "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-sm transition-colors duration-100 hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                          on && "font-medium text-brand",
                        )}
                      >
                        {PRESETS[p].label}
                        {on ? <CheckIcon className="size-3.5" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="p-3">
            <div className="mb-1 flex items-center justify-between">
              <Button variant="ghost" size="icon-sm" aria-label="Previous month" disabled={!canBack} onClick={() => setView(addMonths(view, -1))}>
                <ChevronLeftIcon />
              </Button>
              <div className="flex flex-1 justify-around text-sm font-semibold">
                <span className="hidden sm:inline">{left.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
                <span>{view.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</span>
              </div>
              <Button variant="ghost" size="icon-sm" aria-label="Next month" disabled={!canForward} onClick={() => setView(addMonths(view, 1))}>
                <ChevronRightIcon />
              </Button>
            </div>
            <div ref={gridRef} className="flex gap-5" onKeyDown={onKeyDown}>
              {[left, view].map((m, i) => (
                <div key={m.getTime()} className={cn(i === 0 && "hidden sm:block")}>
                  <Month
                    month={m}
                    first={first}
                    min={min}
                    max={today}
                    today={today}
                    from={shownFrom}
                    to={shownTo}
                    focus={focusDay}
                    onPick={pick}
                    onHover={setHover}
                    onFocusDay={setFocus}
                  />
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div className="min-w-0 text-xs">
                <p className="font-medium" aria-live="polite">
                  {footer}
                </p>
                <p className="text-muted-foreground">Up to {MAX_DAYS} days back</p>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={!changed}
                  onClick={() => {
                    if (!from || !to) return;
                    onChange({ preset: "custom", from: ymd(from), to: ymd(to) });
                    setOpen(false);
                  }}
                >
                  Apply
                </Button>
              </div>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The picker wired to the shared range: drop it into a page header. */
export function SharedDateRangePicker() {
  const [range, resolved, set] = useDateRange();
  return <DateRangePicker range={range} resolved={resolved} onChange={set} />;
}
