"use client";

/**
 * One look for every filter in the console. A filter is a small button that says what it filters
 * and its current value ("Event · All"). When it is narrowing the results it turns brand-tinted and
 * gets a clear button, so it is easy to see which filters are on and to undo them.
 */
import { useState } from "react";
import { ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** The trigger style shared by filter menus, the date picker and the inbox picker. */
export function filterTrigger(active = false, className?: string) {
  return cn(
    "inline-flex h-8 max-w-full shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm whitespace-nowrap outline-none transition-colors duration-150",
    "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:bg-accent [&_svg]:size-4 [&_svg]:shrink-0",
    active ? "border-brand/40 bg-brand/[0.06] text-foreground hover:bg-brand/10" : "border-input bg-card hover:bg-accent dark:bg-input/30 dark:hover:bg-input/50",
    className,
  );
}

/** A row of filters above the content they narrow. `end` sits on the right (counts, secondary actions). */
export function FilterBar({ children, end, className }: { children: React.ReactNode; end?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {children}
      {end ? <div className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">{end}</div> : null}
    </div>
  );
}

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  /** Shown before the label in the menu (a colour dot, an icon). */
  icon?: React.ReactNode;
  hint?: string;
}

/**
 * A single-choice filter. `defaultValue` is the "everything" choice: picking anything else marks
 * the filter as on. Long lists get a search box.
 */
export function FilterSelect<T extends string>({
  label,
  icon,
  value,
  options,
  onChange,
  defaultValue,
  align = "start",
  heading,
  mono,
  className,
}: {
  label: string;
  icon?: React.ReactNode;
  value: T;
  options: FilterOption<T>[];
  onChange: (v: T) => void;
  defaultValue?: T;
  align?: "start" | "end";
  heading?: string;
  /** Values are addresses or ids: show them in the mono font. */
  mono?: boolean;
  className?: string;
}) {
  const [q, setQ] = useState("");
  const current = options.find((o) => o.value === value);
  const active = defaultValue !== undefined && value !== defaultValue;
  const searchable = options.length > 8;
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options;

  return (
    <div className={cn("relative inline-flex max-w-full", className)}>
      <DropdownMenu onOpenChange={(o) => !o && setQ("")}>
        <DropdownMenuTrigger className={filterTrigger(active, cn("min-w-0", active && "pr-8"))} aria-label={`${label}: ${current?.label ?? value}`}>
          {icon ? <span className="text-muted-foreground">{icon}</span> : null}
          <span className="text-muted-foreground">{label}</span>
          <span className={cn("min-w-0 truncate font-medium", mono && "font-mono text-[12.5px]")}>{current?.label ?? value}</span>
          {active ? null : <ChevronDownIcon className="text-muted-foreground" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-auto max-w-80 min-w-52">
          {searchable ? (
            <div className="relative p-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => e.key !== "Escape" && e.key !== "ArrowDown" && e.stopPropagation()}
                placeholder={`Find ${label.toLowerCase()}…`}
                aria-label={`Find ${label.toLowerCase()}`}
                className="h-8 w-full rounded-md border border-border bg-transparent pr-2 pl-7 text-sm outline-none focus:border-ring"
              />
            </div>
          ) : null}
          {heading ? <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{heading}</DropdownMenuLabel> : null}
          <div className={cn(searchable && "max-h-72 overflow-y-auto")}>
            <DropdownMenuRadioGroup value={value} onValueChange={(v) => onChange(v as T)}>
              {shown.map((o, i) => (
                <div key={o.value}>
                  {/* The "everything" choice is set apart from the specific ones. */}
                  {i === 1 && shown[0]?.value === defaultValue ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuRadioItem value={o.value} className="gap-2 py-1.5">
                    {o.icon}
                    <span className={cn("min-w-0 flex-1 truncate", mono && o.value !== defaultValue && "font-mono text-[12.5px]")}>{o.label}</span>
                    {o.hint ? <span className="text-xs text-muted-foreground">{o.hint}</span> : null}
                  </DropdownMenuRadioItem>
                </div>
              ))}
            </DropdownMenuRadioGroup>
            {!shown.length ? <p className="px-2 py-4 text-center text-xs text-muted-foreground">Nothing matches.</p> : null}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      {active ? (
        <button
          type="button"
          onClick={() => onChange(defaultValue as T)}
          aria-label={`Clear ${label.toLowerCase()} filter`}
          className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-brand/15 hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/** A search box the same height as the filters next to it. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative w-full sm:w-64", className)}>
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        className="h-8 w-full min-w-0 rounded-lg border border-input bg-card pr-8 pl-8 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
