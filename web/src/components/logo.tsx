import { cn } from "@/lib/utils";

/**
 * The RabbitMail mark: an envelope whose top corners rise into two ears.
 * The ears' inner edges run down to meet as the envelope flap.
 * Keep in sync with app/icon.svg, app/apple-icon.png and app/favicon.ico (scripts/logo-assets.mjs).
 */
export const MARK_PATH =
  "M3 24.2V16.8A3 3 0 0 1 6 13.8H7L5.63 4.43A3 3 0 0 1 11.51 3.29L16 21.6L20.49 3.29A3 3 0 0 1 26.37 4.43L25 13.8H26A3 3 0 0 1 29 16.8V24.2A4.6 4.6 0 0 1 24.4 28.8H7.6A4.6 4.6 0 0 1 3 24.2Z";

export function RabbitMailMark({ className, strokeWidth = 3 }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden className={className}>
      <path d={MARK_PATH} stroke="currentColor" strokeWidth={strokeWidth} strokeLinejoin="round" />
    </svg>
  );
}

/** The mark on an ink tile. Used by the site and the console. */
/** `adaptive` flips to a light tile in dark mode (console); the marketing site is always light. */
export function LogoMark({ className, adaptive }: { className?: string; adaptive?: boolean }) {
  return (
    <span className={cn("relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[9px] bg-ink text-white", adaptive && "dark:bg-white dark:text-ink", className)}>
      <RabbitMailMark className="size-[62%]" />
    </span>
  );
}

export function Logo({ className, markClassName, adaptive }: { className?: string; markClassName?: string; adaptive?: boolean }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <LogoMark className={markClassName} adaptive={adaptive} />
      <span className="font-heading text-[19px] font-bold tracking-[-0.03em]">rabbitmail</span>
    </span>
  );
}
