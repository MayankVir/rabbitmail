import { RabbitIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The rabbit mark on an ink tile with the airmail stripe along its bottom edge. Used by the site and the console. */
/** `adaptive` flips to a light tile in dark mode (console); the marketing site is always light. */
export function LogoMark({ className, adaptive }: { className?: string; adaptive?: boolean }) {
  return (
    <span className={cn("relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[9px] bg-ink text-white", adaptive && "dark:bg-white dark:text-ink", className)}>
      <RabbitIcon className="size-[55%]" strokeWidth={2.2} />
      <span className="airmail absolute inset-x-0 bottom-0 h-[3px]" aria-hidden />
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
