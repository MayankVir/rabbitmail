"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * Loading states shaped like what they stand in for, so a page keeps its layout while data arrives,
 * and a `Refreshing` wrapper that keeps the last data on screen while newer data loads.
 */

// Varied bar widths read as text; picked by position so they never change between renders.
const WIDTHS = ["w-24", "w-36", "w-16", "w-28", "w-44", "w-20", "w-32"];
const width = (row: number, col: number) => WIDTHS[(row * 5 + col * 3) % WIDTHS.length];
// Later rows shimmer slightly later, so the shimmer runs down the page as one wave.
const wave = (row: number, col = 0) => ({ animationDelay: `${row * 90 + col * 30}ms` });

/** True while a request for new data runs and older data is still shown (a query with keepPreviousData). */
export const refreshing = (r: { isLoading: boolean; data: unknown }) => r.isLoading && r.data !== undefined;

/** The table's real headings over shimmering rows. Columns with an empty heading get an action button. */
export function TableSkeleton({ columns, rows = 5, bordered = true }: { columns: string[]; rows?: number; bordered?: boolean }) {
  return (
    <div role="status" aria-label="Loading" className={cn("overflow-hidden", bordered && "rounded-lg border border-border")}>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((c, i) => (
              <TableHead key={i}>{c}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rows }).map((_, r) => (
            <TableRow key={r} className="hover:bg-transparent">
              {columns.map((c, i) => (
                <TableCell key={i} className="py-3">
                  {c ? <Skeleton className={cn("h-4", width(r, i))} style={wave(r, i)} /> : <Skeleton className="ml-auto size-6" style={wave(r, i)} />}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Rows of a list: an icon, a title with a time on the right, and a preview line. */
export function ListSkeleton({ rows = 5, icon = true, className }: { rows?: number; icon?: boolean; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn("divide-y divide-border", className)}>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="flex items-start gap-3 px-2 py-3">
          {icon ? <Skeleton className="mt-0.5 size-4 shrink-0 rounded" style={wave(r)} /> : null}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-4">
              <Skeleton className={cn("h-3.5", width(r, 1))} style={wave(r, 1)} />
              <Skeleton className="h-3 w-10 shrink-0" style={wave(r, 2)} />
            </div>
            <Skeleton className="h-3 w-4/5" style={wave(r, 3)} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** An area chart's frame: dashed grid, axis labels, a faint curve and the legend. */
export function ChartSkeleton({ className = "h-64", legend = 4 }: { className?: string; legend?: number }) {
  const curve = "M0 78 C 40 70, 70 42, 110 50 S 180 84, 220 60 S 300 22, 340 36 S 388 56, 400 46";
  return (
    <div role="status" aria-label="Loading chart" className={cn("flex w-full flex-col", className)}>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-y-0 left-0 flex w-7 flex-col justify-between pb-7">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-2.5 w-5" style={wave(i)} />
          ))}
        </div>
        <div className="absolute inset-0 left-10 flex flex-col justify-between pt-1 pb-8">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="border-t border-dashed border-border" />
          ))}
        </div>
        <svg viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden className="absolute top-1 right-0 bottom-8 left-10 h-[calc(100%-2.25rem)] w-[calc(100%-2.5rem)] animate-pulse">
          <path d={`${curve} L400 100 L0 100 Z`} className="fill-muted-foreground/10" />
          <path d={curve} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" className="stroke-muted-foreground/25" />
        </svg>
        <div className="absolute right-0 bottom-0 left-10 flex justify-between">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-2.5 w-10" style={wave(5, i)} />
          ))}
        </div>
      </div>
      <div className="mt-4 flex justify-center gap-4">
        {Array.from({ length: legend }).map((_, i) => (
          <span key={i} className="flex items-center gap-1.5">
            <Skeleton className="size-2.5 rounded-full" style={wave(6, i)} />
            <Skeleton className="h-2.5 w-12" style={wave(6, i)} />
          </span>
        ))}
      </div>
    </div>
  );
}

/** Label-over-value tiles, as in the Usage card. */
export function TilesSkeleton({ count = 6, className }: { count?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn("grid grid-cols-2 gap-x-6 gap-y-4", className)}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="space-y-2 border-b border-border pb-2">
          <Skeleton className="h-3 w-16" style={wave(i)} />
          <Skeleton className="h-6 w-20" style={wave(i, 1)} />
        </div>
      ))}
    </div>
  );
}

/** Stacked cards with a title and a few lines, for pages laid out as cards. */
export function CardsSkeleton({ count = 3, lines = 2, className }: { count?: number; lines?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn("space-y-3", className)}>
      {Array.from({ length: count }).map((_, r) => (
        <Card key={r} className="gap-3">
          <CardHeader className="space-y-2">
            <Skeleton className={cn("h-4", width(r, 4))} style={wave(r)} />
            <Skeleton className="h-3 w-40" style={wave(r, 1)} />
          </CardHeader>
          <CardContent className="space-y-2">
            {Array.from({ length: lines }).map((_, i) => (
              <Skeleton key={i} className={cn("h-3", i === lines - 1 ? "w-2/3" : "w-full")} style={wave(r, i + 2)} />
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/**
 * Keeps the last data visible while newer data loads (a new date range, scope or page): it dims a
 * little and a thin bar runs along the top. Both wait 150 ms, so quick answers cause no flicker.
 */
export function Refreshing({ active, children, className }: { active: boolean; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative", className)} aria-busy={active || undefined}>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 -top-2 z-10 h-0.5 overflow-hidden rounded-full transition-opacity duration-200",
          active ? "opacity-100 delay-150" : "opacity-0",
        )}
      >
        <div className="animate-indeterminate h-full w-1/3 rounded-full bg-brand" />
      </div>
      <div className={cn("transition-opacity duration-200", active ? "opacity-55 delay-150" : "opacity-100")}>{children}</div>
    </div>
  );
}
